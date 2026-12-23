'use strict';
(async()=>{
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const file=p.join(__dirname,'..','connectors','command-broker.mjs');
const {serve,sha}=await import(pathToFileURL(file).href);
const root=fs.mkdtempSync(p.join(os.tmpdir(),'teamstudio-broker-'));
const db=p.join(root,'commands.sqlite');
const producer='producer-test-token-'.padEnd(43,'p');
const a='muse-account-1-token'.padEnd(43,'a');
const c='muse-account-2-token'.padEnd(43,'b');
const config={producer:sha('tsb_'+producer),workers:{'muse-1':sha('tsb_'+a),'muse-2':sha('tsb_'+c)}};
const one=await serve({file:db,config,port:0});
const two=await serve({file:db,config,port:0});
const job=crypto.randomUUID(),job2=crypto.randomUUID(),expires=Date.now()+120000;
const headers=t=>({authorization:'Bearer tsb_'+t,'content-type':'application/json'});
const checks=[];
const ok=(name,cond)=>{assert.ok(cond,name);checks.push(name)};
async function call(base,op,token,body,status){
 const r=await fetch(base+'/v1/'+op,{method:'POST',headers:headers(token),body:JSON.stringify(body)});
 assert.equal(r.status,status,op+' expected '+status+' got '+r.status);
 return r.json();
}
function rawPost(port,hostHeader,op,token,body){
 return new Promise((resolve,reject)=>{
  const data=Buffer.from(JSON.stringify(body),'utf8');
  const req=http.request({host:'127.0.0.1',port,path:'/v1/'+op,method:'POST',headers:{
   host:hostHeader,authorization:'Bearer tsb_'+token,'content-type':'application/json','content-length':data.length
  }},res=>{
   const chunks=[];res.on('data',d=>chunks.push(d));
   res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString('utf8'))}));
  });
  req.on('error',reject);req.end(data);
 });
}
const digest=(target,id,until,command)=>sha(JSON.stringify([target,id,until,command]));
const command='TSM-BROKER-1 '+job+' deliver the checked artifact to Drive';
let out=await call(one.url,'dispatch',producer,{target:'muse-1',job,command,expires,digest:digest('muse-1',job,expires,command)},200);
ok('dispatch queued',out.state==='queued'&&out.target==='muse-1');
await call(one.url,'dispatch',producer,{target:'muse-1',job,command,expires,digest:digest('muse-1',job,expires,command)},409);
ok('duplicate dispatch 409',true);
const out2=await call(one.url,'dispatch',producer,{target:'muse-2',job:job2,command:'secondary',expires,digest:digest('muse-2',job2,expires,'secondary')},200);
ok('secondary target dispatch',out2.state==='queued'&&out2.target==='muse-2');
await call(one.url,'dispatch',a,{target:'muse-2',job:crypto.randomUUID(),command:'bad',expires,digest:''},403);
ok('worker dispatch rejected 403',true);
out=await call(two.url,'poll',a,{target:'muse-1',waitMs:2000},200);
ok('poll offers queued job',out.offer?.job===job&&out.target==='muse-1');
const taken=await call(one.url,'take',a,{target:'muse-1',job},200);
ok('take claims once with ticket',taken.state==='claimed'&&taken.command===command&&Boolean(taken.ticket));
out=await call(two.url,'poll',a,{target:'muse-1',waitMs:20},200);
ok('poll suppressed while active',out.offer===null);
await call(one.url,'take',a,{target:'muse-1',job},409);
ok('duplicate take rejected 409',true);
await call(one.url,'progress',a,{target:'muse-1',job,ticket:taken.ticket,event:'running'},200);
await call(two.url,'progress',a,{target:'muse-1',job,ticket:taken.ticket,event:'running'},200);
ok('progress running idempotent',true);
out=await call(one.url,'state',producer,{target:'muse-1',job},200);
const outW=await call(one.url,'state',a,{target:'muse-1',job},200);
ok('state readable by producer and worker',out.state==='running'&&outW.state==='running');
await call(one.url,'verify',a,{target:'muse-1',job,digest:taken.digest},403);
ok('worker verify rejected 403',true);
const v1=await call(one.url,'verify',producer,{target:'muse-1',job,digest:taken.digest},200);
const v2=await call(one.url,'verify',producer,{target:'muse-1',job,digest:taken.digest},200);
ok('producer verify idempotent',v1.state==='verified'&&v2.state==='verified');
out=await call(one.url,'poll',c,{target:'muse-2',waitMs:20},200);assert.equal(out.offer.job,job2);
const take2=await call(two.url,'take',c,{target:'muse-2',job:job2},200);assert.equal(take2.state,'claimed');
const race=crypto.randomUUID(),raceCmd='race',raceExp=Date.now()+120000;
await call(one.url,'dispatch',producer,{target:'muse-1',job:race,command:raceCmd,expires:raceExp,digest:digest('muse-1',race,raceExp,raceCmd)},200);
const rr=await Promise.all([one,two].map(async server=>(await fetch(server.url+'/v1/take',{method:'POST',headers:headers(a),body:JSON.stringify({target:'muse-1',job:race})})).status));
ok('two-connection sqlite take race single winner',rr.filter(x=>x===200).length===1&&rr.filter(x=>x===409).length===1);
const expired=crypto.randomUUID(),short=Date.now()+800;
await call(one.url,'dispatch',producer,{target:'muse-1',job:expired,command:'expire',expires:short,digest:digest('muse-1',expired,short,'expire')},200);
await new Promise(r=>setTimeout(r,920));
out=await call(one.url,'poll',a,{target:'muse-1',waitMs:20},200);
ok('job expiry clears offer',out.offer===null);
await call(one.url,'cancel',producer,{target:'muse-1',job:job2,digest:sha('wrong')},404);
ok('cross-target cancel rejected 404',true);
await call(one.url,'state',producer,{target:'muse-1',job:'not-a-uuid'},400);
ok('state rejects non-uuid job 400',true);
await call(one.url,'state',producer,{target:'muse-1',job:{bad:1}},400);
await call(one.url,'state',producer,{target:'muse-1',job,digest:taken.digest},400);
ok('state rejects object job and extra field 400',true);
const three=await serve({file:db,config,port:0,allowedHost:'bot.example.ts.net'});
const port3=Number(new URL(three.url).port);
const goodHost=await rawPost(port3,'bot.example.ts.net','ready',producer,{target:'muse-1'});
const badHost=await rawPost(port3,'evil.example.test','ready',producer,{target:'muse-1'});
await three.close();
ok('allowedHost accepts configured host and rejects spoofed host 403',goodHost.status===200&&badHost.status===403);
await call(one.url,'poll',a,{target:'muse-1',waitMs:0},200);
await one.close();await two.close();
assert.equal(fs.realpathSync.native(root),root);assert.equal(p.dirname(root),os.tmpdir());assert.ok(p.basename(root).startsWith('teamstudio-broker-'));
assert.ok(fs.readdirSync(root).every(n=>['commands.sqlite','commands.sqlite-wal','commands.sqlite-shm'].includes(n)));
fs.rmSync(root,{recursive:true,force:true});
assert.equal(checks.length,18);
const report={at:new Date().toISOString(),passed:checks.length,checks,external:0,modelCalls:0,realHostWrites:0};
fs.writeFileSync(p.join(__dirname,'..','evidence','rc42-command-broker.json'),JSON.stringify(report,null,2)+'\n',{flag:'w',mode:0o600});
console.log('rc42-command-broker 18/18 passed, two-connection SQLite take race one winner, no external calls');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
