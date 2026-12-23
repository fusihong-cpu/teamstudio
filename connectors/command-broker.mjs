// Self-hosted command mailbox. No model clients, Drive tokens, attachment upload or shell.
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {credentials,need,ops,Refused,max,sqlStore} from './command-core.mjs';
export {sha} from './command-core.mjs';
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
export function startStore(file){
 const db=new DatabaseSync(file,{enableDoubleQuotedStringLiterals:false,allowExtension:false});
 db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;");
 db.tx=fn=>{
  db.exec('BEGIN IMMEDIATE');
  try{const out=fn();db.exec('COMMIT');return out}
  catch(e){db.exec('ROLLBACK');throw e}
 };
 return sqlStore(db);
}
export async function serve({file,config,port=0,allowedHost=null,onEvent=()=>{}}){
 const auth=credentials(config),db=startStore(file);
 const abort=new AbortController();
 const extraHost=allowedHost==null?null:(need(typeof allowedHost==='string'&&/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/i.test(allowedHost)),allowedHost.toLowerCase());
 let address,polls=0;
 const http=createServer({maxHeaderSize:4096,requestTimeout:15000,headersTimeout:8000},async(req,res)=>{
  const finish=(code,obj)=>{
   if(res.destroyed)return;
   const data=JSON.stringify(obj);
   res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store',
    'x-content-type-options':'nosniff','content-length':Buffer.byteLength(data),'connection':'close'});
   res.end(data);
  };
  try{
   const host=typeof req.headers.host==='string'?req.headers.host.toLowerCase():'';
   need(req.method==='POST'&&(host===address||(extraHost&&host===extraHost))&&!req.headers.origin&&!req.headers.cookie&&
        !req.headers['content-encoding']&&req.headersDistinct.authorization?.length===1,403);
   const op=/^\/v1\/([a-z]+)$/.exec(req.url)?.[1];
   need(ops.has(op),404);
   need(/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']||''),415);
   need(!req.headers['content-length']||Number(req.headers['content-length'])<=max,413);
   const chunks=[];let length=0;
   for await(const c of req){length+=c.length;need(length<=max,413);chunks.push(c)}
   let b;
   try{b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}catch{throw new Refused(400)}
   auth(req.headers.authorization,b?.target,ops.get(op),op==='state'||op==='ready');
   let result;
   if(op==='poll'){
    const ms=Object.hasOwn(b,'waitMs')?b.waitMs:0;
    need(Number.isInteger(ms)&&ms>=0&&ms<=20000);
    need(polls<64,429);polls++;
    try{
     const end=Date.now()+ms;
     for(;;){
      result=db.step(op,b);
      if(result.offer||Date.now()>=end||res.destroyed||abort.signal.aborted)break;
      await pause(Math.min(350,end-Date.now()),undefined,{signal:abort.signal});
     }
    }finally{polls--}
   }else result=db.step(op,b);
   onEvent({at:Date.now(),op,target:b.target,job:b.job??null,state:result.state??null});
   finish(200,result);
  }catch(e){finish(e instanceof Refused?e.code:500,{error:'request_rejected'})}
 });
 http.maxConnections=100;http.setTimeout(30000,s=>s.destroy());
 await new Promise((yes,no)=>{http.once('error',no);http.listen(port,'127.0.0.1',yes)}).catch(e=>{db.close();throw e});
 address='127.0.0.1:'+http.address().port;
 return {url:'http://'+address,async close(){
  abort.abort();await new Promise(yes=>{http.close(yes);http.closeAllConnections()});db.close();
 }};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const file=resolve(process.argv[2]||''),dir=dirname(file),port=Number(process.argv[3]||18457),allowedHost=process.argv[4]||null;
 const plain=p=>realpathSync.native(p)===p&&lstatSync(p).isFile()&&lstatSync(p).nlink===1;
 need(plain(file)&&realpathSync.native(dir)===dir&&lstatSync(file).size<=16384&&Number.isInteger(port)&&port>1023&&port<65536);
 const db=join(dir,'commands.sqlite');
 for(const path of [db,db+'-wal',db+'-shm',db+'-journal'])if(lstatSync(path,{throwIfNoEntry:false}))need(plain(path));
 const broker=await serve({file:db,config:JSON.parse(readFileSync(file,'utf8')),port,allowedHost});
 console.log('TeamStudio command inbox ready on '+broker.url+(allowedHost?' (loopback + allowedHost)':' (loopback only)'));
 for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>broker.close());
}
