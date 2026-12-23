import {createHash,randomUUID} from 'node:crypto';
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const slug=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const hex=/^[a-f0-9]{64}$/;
export const sha=v=>createHash('sha256').update(v).digest('hex');
const exact=(v,...k)=>v && typeof v==='object' && !Array.isArray(v) &&
 Object.keys(v).length===k.length && k.every(n=>Object.hasOwn(v,n));
class Refused extends Error{constructor(code){super('refused');this.code=code}}
function need(x,code=400){if(!x)throw new Refused(code)}
function credentials(config){
 const keys=new Map();
 need(exact(config,'producer','workers') && hex.test(config.producer) && config.workers &&
      typeof config.workers==='object'&&!Array.isArray(config.workers));
 const slots=Object.entries(config.workers);
 need(slots.length>=1&&slots.length<=100);
 keys.set(config.producer,'@producer');
 for(const [name,key] of slots){
  need(name.length<=48&&slug.test(name)&&typeof key==='string'&&hex.test(key)&&!keys.has(key));
  keys.set(key,name);
 }
 return (bearer,target,producer,readBoth=false)=>{
  need(typeof bearer==='string'&&/^Bearer tsb_[A-Za-z0-9_-]{43}$/.test(bearer),401);
  const actor=keys.get(sha(bearer.slice(7)));
  need(actor,401);
  need(typeof target==='string'&&Object.hasOwn(config.workers,target)&&
       (readBoth ? (actor==='@producer'||actor===target) : (producer?actor==='@producer':actor===target)),403);
 };
}
const ops=new Map([
 ['ready',true],['dispatch',true],['state',true],['cancel',true],['verify',true],
 ['poll',false],['take',false],['progress',false],['check',false]
]);
// All decisions that can change ownership are made inside a SQLite write transaction.
// A lost take response cannot turn into a second delivery, even on another process.
export function sqlStore(db){
 db.exec("CREATE TABLE IF NOT EXISTS queue (job TEXT PRIMARY KEY,target TEXT NOT NULL,digest TEXT NOT NULL,command TEXT,expires INTEGER NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,taken INTEGER,ticket TEXT,updated INTEGER NOT NULL);"+
   "CREATE INDEX IF NOT EXISTS by_target ON queue(target,state,created);"+
   "CREATE TABLE IF NOT EXISTS workers (target TEXT PRIMARY KEY,seen INTEGER NOT NULL);");
 const q=sql=>db.prepare(sql);
 const expire=q("UPDATE queue SET state='expired',command=NULL,updated=? WHERE target=? AND expires<=? AND state IN ('queued','claimed','running')");
 const beat=q("INSERT INTO workers(target,seen) VALUES(?,?) ON CONFLICT(target) DO UPDATE SET seen=excluded.seen WHERE workers.seen<excluded.seen-60000");
 const ready=q("SELECT seen FROM workers WHERE target=?");
 const push=q("INSERT INTO queue(job,target,digest,command,expires,state,created,updated) VALUES(?,?,?,?,?,'queued',?,?)");
 const active=q("SELECT 1 FROM queue WHERE target=? AND state IN ('claimed','running') LIMIT 1");
 const head=q("SELECT job,expires FROM queue WHERE target=? AND state='queued' ORDER BY created,rowid LIMIT 1");
 const read=q("SELECT * FROM queue WHERE job=? AND target=?");
 const known=q("SELECT 1 FROM queue WHERE job=?");
 const take=q("UPDATE queue SET command=NULL,state='claimed',taken=?,ticket=?,updated=? WHERE job=? AND state='queued'");
 const advance=q("UPDATE queue SET command=NULL,state=?,updated=? WHERE job=?");
 const summary=row=>({job:row.job,target:row.target,digest:row.digest,state:row.state,claimedAt:row.taken,expires:row.expires});
 function step(op,b,now){
  const {target,job}=b;
  if(op==='ready'){
   need(exact(b,'target'));
   return {target,lastPoll:ready.get(target)?.seen??null};
  }
  expire.run(now,target,now);
  if(op==='dispatch'){
   need(exact(b,'target','job','command','expires','digest')&&typeof job==='string'&&uuid.test(job)&&
      Number.isSafeInteger(b.expires)&&b.expires>now&&b.expires-now<=86400000&&
      typeof b.command==='string'&&b.command.trim()&&!b.command.includes('\0')&&Buffer.byteLength(b.command)<=98000&&
      b.digest===sha(JSON.stringify([target,job,b.expires,b.command])));
   need(!known.get(job),409);
   push.run(job,target,b.digest,b.command,b.expires,now,now);
   return summary(read.get(job,target));
  }
  if(op==='poll'){
   need(exact(b,'target')||exact(b,'target','waitMs'));
   beat.run(target,now);
   return {target,offer:active.get(target)?null:head.get(target)??null};
  }
  need(typeof job==='string'&&uuid.test(job));
  if(op==='state')need(exact(b,'target','job'));
  const row=read.get(job,target);
  need(row,404);
  if(op==='state')return summary(row);
  if(op==='take'){
   need(exact(b,'target','job'));
   need(row.state==='queued'&&!active.get(target)&&head.get(target)?.job===job,409);
   const ticket=randomUUID();
   need(take.run(now,ticket,now,job).changes===1,409);
   return {...summary(read.get(job,target)),ticket,command:row.command};
  }
  if(op==='progress'||op==='check'){
   need(exact(b,'target','job','ticket',...(op==='progress'?['event']:[])));
   need(typeof b.ticket==='string'&&row.ticket===b.ticket,403);
   if(op==='progress'){
    need(['running','uploaded','blocked'].includes(b.event));
    if(row.state!==b.event){
     need(['claimed','running'].includes(row.state),409);
     advance.run(b.event,now,job);
    }
   }
  }else{
   need(exact(b,'target','job','digest')&&row.digest===b.digest,409);
   if(op==='cancel'&&row.state!=='cancelled'){
    need(!['verified','expired','blocked'].includes(row.state),409);
    advance.run('cancelled',now,job);
   }
   if(op==='verify'&&row.state!=='verified'){
    need(row.taken&&['claimed','running','uploaded','expired'].includes(row.state),409);
    advance.run('verified',now,job);
   }
  }
  return summary(read.get(job,target));
 }
 return {
  step(op,b){
   return db.tx(()=>step(op,b,Date.now()));
  },
  close:()=>db.close()
 };
}
const max=128*1024;

export {credentials,need,ops,Refused,max};
