'use strict';
// One isolated engine host. No user-selected entry point or command.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {X,guid,sides}=require('./b2-fixture.cjs');
async function main(){
 const [dir,worker]=process.argv.slice(2);
 assert(process.connected&&dir===process.cwd()&&/^(?:L|R)[12]$/.test(worker));
 X.safeRoot(p.dirname(dir));X.folder(dir);
 assert(/^b2-[a-z0-9-]+$/.test(p.basename(dir)));
 for(const [key,val] of Object.entries(X.env(dir)))assert.equal(process.env[key],val);
 const config=X.read(p.join(dir,'case.json')),recovery=worker.startsWith('R');
 let external=0,seq=0;
 const deny=()=>{external++;process.send({denied:true});throw Error('external call blocked')};
 X.isolate(dir,deny);
 const pending=new Map();
 let proceed;
 const start=new Promise(resolve=>{proceed=resolve});
 process.on('message',m=>{
   if(m.launch)return proceed(m.launch);
   const fn=pending.get(m.reply);assert(fn,'unknown message');
   pending.delete(m.reply);
   if(m.error)fn.reject(Error(m.error));else fn.resolve(m.result);
 });
 const rpc=(op,data)=>new Promise((resolve,reject)=>{
   const key=++seq;
   pending.set(key,{resolve,reject});
   process.send({key,op,data,at:performance.timeOrigin+performance.now()});
 });
 require('./b2-adapters.cjs').install({config,dir,rpc,deny,recovery});
 const {call,ok,terminal}=X.client();
 const saved=ok(await call('load_studio',{})),list=ok(await call('list_teams',{}));
 assert.deepEqual(saved.data.teams,sides.map(k=>config.def[k].team));
 assert.equal(saved.revision,list.revision);
 process.send({ready:true,revision:saved.revision,teams:X.hash(saved.data.teams),listed:X.hash(list.teams)});
 const args=await start;
 const method=recovery?'recover_relay':'run_relay_teams';
 if(recovery)assert(guid.test(args.id)&&args.stage===2&&args.index===0);
 await rpc('submit',{method,request:args.request,parent:args.id});
 const mkdir=fs.mkdirSync;
 let failedStart=false;
 if(config.mode==='startup'){
   // The first team's job directory cannot be created. Leave the batch and
   // the second team's filesystem calls in the real production path.
   fs.mkdirSync=(f,...rest)=>{
     if(!failedStart&&p.dirname(f)===p.join(dir,'TeamStudioLocal','jobs')&&guid.test(p.basename(f))){
       failedStart=true;throw Object.assign(Error('synthetic start failure'),{code:'EACCES'});
     }
     return mkdir(f,...rest);
   };
 }
 let out;
 try{out=await call(method,args)}finally{fs.mkdirSync=mkdir}
 let result;
 if(out.isError){
   result={refused:true,reason:out.content?.[0]?.text||'refused'};
   await rpc('refused',{method});
 }else{
   const data=ok(out);
   const ids=recovery?[{id:data.id}]:data.jobs;
   const launched=ids.map((j,i)=>{
     const side=recovery?'A':sides.find(k=>config.def[k].team.id===args.teams[i]);
     assert(side&&(!j.id||guid.test(j.id)));
     return {side,id:j.id,status:j.status,attempt:data.attempt,parent:data.source};
   });
   await rpc('launched',{launched,failedStart});
   const finished=await Promise.all(launched.filter(j=>j.id).map(async j=>{
     const job=await terminal(j.id);
     const info={side:j.side,id:j.id,status:job.status,verdict:job.stages[3].roles[0].verdict};
     await rpc('terminal',info);
     return info;
   }));
   result={launched,finished,failedStart};
 }
 assert.equal(external,0);assert.equal(pending.size,0);
 process.send({done:true,result,external},()=>process.exit(0));
}
main().catch(err=>{console.error(err.stack);process.exitCode=2;if(process.connected)process.disconnect()});
