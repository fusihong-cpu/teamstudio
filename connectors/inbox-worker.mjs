// Only the command plane runs on the public host. It has no access to Drive or client credentials.
import {DurableObject} from 'cloudflare:workers';
import {sqlStore,credentials,ops,need,Refused,max,sha} from './command-core.mjs';
const answer=(code,data)=>Response.json(data,{status:code,headers:{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
function adapter(store){
 const sql=store.sql;
 return {
  exec(script){for(const st of script.split(';').filter(s=>s.trim())) sql.exec(st)},
  prepare(statement){
   return {
    get:(...values)=>sql.exec(statement,...values).toArray()[0],
    run:(...values)=>{sql.exec(statement,...values).toArray();return {changes:sql.exec('SELECT changes() AS n').one().n}}
   };
  },
  tx:fn=>store.transactionSync(fn),close(){}
 };
}
const isEnrolled=w=>typeof w==='string'&&/^[a-f0-9]{64}$/.test(w);
const isRevoked=w=>typeof w==='string'&&w.startsWith('revoked:');
export class Mailbox extends DurableObject{
 constructor(ctx,env){
  super(ctx,env);
  this.db=adapter(ctx.storage);
  this.db.exec("CREATE TABLE IF NOT EXISTS links(target TEXT PRIMARY KEY, worker TEXT UNIQUE, invitation TEXT UNIQUE,deadline INTEGER)");
  this.store=sqlStore(this.db);
  this.waiting=0;
 }
 handle(op,b,auth){
  const config=JSON.parse(this.env.INBOX_HASHES);
  const target=b.target;
  const knownTarget=typeof target==='string'&&Object.hasOwn(config.workers,target);
  const bound=knownTarget?this.db.prepare("SELECT * FROM links WHERE target=?").get(target):null;
  const enrolled=isEnrolled(bound?.worker);
  const revoked=isRevoked(bound?.worker);
  if(enrolled)config.workers[target]=bound.worker;
  const allowed=credentials(config);
  if(op==='revoke'){
   allowed(auth,target,true);
   need(Object.keys(b).length===1&&Object.hasOwn(b,'target'));
   this.db.prepare("INSERT INTO links(target,worker,invitation,deadline) VALUES(?,?,NULL,NULL) ON CONFLICT(target) DO UPDATE SET worker=excluded.worker,invitation=NULL,deadline=NULL").run(target,'revoked:'+target);
   return {target,revoked:true,registered:false};
  }
  if(op==='invite'){
   allowed(auth,target,true);
   need(Object.keys(b).sort().join(',')==='deadline,hash,target'&&typeof b.hash==='string'&&/^[a-f0-9]{64}$/.test(b.hash)&&
    Number.isSafeInteger(b.deadline)&&b.deadline>Date.now()&&b.deadline<=Date.now()+3600000);
   need(!enrolled,409);
   need(!this.db.prepare("SELECT 1 FROM links WHERE invitation=? AND target<>?").get(b.hash,target),409);
   this.db.prepare("INSERT INTO links(target,invitation,deadline) VALUES(?,?,?) ON CONFLICT(target) DO UPDATE SET invitation=excluded.invitation,deadline=excluded.deadline WHERE links.worker IS NULL OR links.worker LIKE 'revoked:%'").run(target,b.hash,b.deadline);
   return {target,expires:b.deadline};
  }
  if(op==='enroll'){
   need(Object.keys(b).sort().join(',')==='keyHash,target'&&typeof b.keyHash==='string'&&/^[0-9a-f]{64}$/.test(b.keyHash));
   need(knownTarget&&/^Bearer tsj_[A-Za-z0-9_-]{43}$/.test(auth)&&bound&&!enrolled&&Date.now()<bound.deadline&&sha(auth.slice(7))===bound.invitation,403);
   need(b.keyHash!==config.producer&&!Object.values(config.workers).includes(b.keyHash)&&
    !this.db.prepare("SELECT 1 FROM links WHERE worker=?").get(b.keyHash),409);
   const win=this.db.prepare("UPDATE links SET worker=?,invitation=NULL,deadline=NULL WHERE target=? AND (worker IS NULL OR worker LIKE 'revoked:%') AND invitation=?").run(b.keyHash,target,bound.invitation);
   need(win.changes===1,409);
   return {target,registered:true,fingerprint:b.keyHash.slice(0,16)};
  }
  if(!ops.get(op))need(!revoked,401);
  allowed(auth,target,ops.get(op));
  const result=this.store.step(op,b);
  if(op==='ready')return {...result,registered:enrolled,fingerprint:enrolled?bound.worker.slice(0,16):null,...(revoked?{revoked:true}:{})};
  return result;
 }
 async request(op,b,auth){
  try{
   if(op!=='poll')return {code:200,data:this.handle(op,b,auth)};
   const ms=Object.hasOwn(b,'waitMs')?b.waitMs:0;
   need(Number.isInteger(ms)&&ms>=0&&ms<=20000);
   const until=Date.now()+ms;
   need(this.waiting<64,429);this.waiting++;
   try{
    for(;;){
     const data=this.handle('poll',b,auth);
     if(data.offer||Date.now()>=until)return {code:200,data};
     await new Promise(r=>setTimeout(r,Math.min(1700,until-Date.now())));
    }
   }finally{this.waiting--}
  }catch(e){return {code:e instanceof Refused?e.code:500,data:{error:'request_rejected'}}}
 }
}
export default {
 async fetch(req,env){
  try{
   const u=new URL(req.url),op=/^\/v1\/([a-z]+)$/.exec(u.pathname)?.[1];
   need(req.method==='POST'&&u.protocol==='https:'&&u.search===''&&!req.headers.has('origin')&&!req.headers.has('cookie')&&!req.headers.has('content-encoding'),403);
   need(ops.has(op)||op==='invite'||op==='enroll'||op==='revoke',404);
   const auth=req.headers.get('authorization');
   need(typeof auth==='string'&&/^Bearer ts[bj]_[A-Za-z0-9_-]{43}$/.test(auth),401);
   need(/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')||''),415);
   need(req.body&&Number(req.headers.get('content-length')||0)<=max,413);
   const chunks=[];let n=0;
   for await(const chunk of req.body){n+=chunk.byteLength;need(n<=max,413);chunks.push(chunk)}
   let payload;
   try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await new Blob(chunks).arrayBuffer()))}catch{throw new Refused(400)}
   need(payload&&typeof payload==='object'&&!Array.isArray(payload));
   // Reject unauthenticated traffic before touching storage. Worker keys rotate on enrollment.
   if(ops.get(op)||op==='invite'||op==='revoke')credentials(JSON.parse(env.INBOX_HASHES))(auth,payload.target,true);
   const box=env.MAILBOX.getByName('teamstudio-commands-v1');
   const {code,data}=await box.request(op,payload,auth);
   return answer(code,data);
  }catch(e){return answer(e instanceof Refused?e.code:500,{error:'request_rejected'})}
 }
};
