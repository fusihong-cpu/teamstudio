'use strict';
// Full local projection: real Studio project job and receipts, substitute
// only two model replies. No real accounts, private documents, subscriptions
// or user app directories. Actual CLI process talks to the pending window.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const {createInterface}=require('node:readline'),{randomUUID}=require('node:crypto');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-dot-test-'));
const store=p.join(home,'TeamStudioLocal'),source=p.join(home,'code'),reg=p.join(store,'projects.json');
const root=p.resolve(__dirname,'../app/server');
for(const key of ['LOCALAPPDATA','APPDATA','USERPROFILE','STUDIO_STORAGE_ROOT','HOME'])process.env[key]=home;
process.env.STUDIO_TEST_NO_OPEN='1';process.env.TEAMSTUDIO_DESKTOP='1';
const runners=require('../app/server/runners'),synthetic=[];
let outbound=0;
const deny=()=>{outbound++;throw Error('forbidden')};
runners.subscribed=deny;
runners.runNode=async({node,model,onReply})=>{
  synthetic.push(node);
  const result={model,text:node==='codebuddy'?'module.exports = 42;\n':JSON.stringify({decision:'approve',reason:'PrivateReviewString'})};
  onReply(result);return result;
};
const api=require('../app/server/index'),jobs=require('../app/server/jobs'),projects=require('../app/server/projects');
const {serve}=require('../app/server/dot-review'),{ask}=require('../app/server/dot.cjs');
const wire=require('../app/server/dot-wire.cjs');
const checks=[],test=(ok,msg)=>{assert.ok(ok,msg);checks.push(msg)};
const rejected=async(fn,msg)=>{try{await fn()}catch{return test(true,msg)}throw Error(msg)};
const item={id:'PrivateProject',name:'PrivateProjectName',root:source,teamId:'PrivateTeam',
 files:[{path:'PrivateModule.js',roleId:'writer',spec:'stage private example'}],
 tests:[{name:'PrivateAcceptance',code:'return mods["PrivateModule.js"]',expected:42}]};
const role=(id,node,gate)=>({id,node,model:'offline',name:id,task:'PrivateGoal',access:'只读',gate});
const team={id:item.teamId,name:'PrivateTitle',goal:'PrivatePurpose',stages:[
 {name:'PrivateDev',roles:[role('writer','codebuddy',false)]},{name:'PrivateAudit',roles:[role('reviewer','doubao',true)]}]};
const data={version:1,nodes:[],active:team.id,teams:[team]};
const save=(revision,data)=>api.call({name:'save_studio',arguments:{revision,data}},true);
const fn=p.join(source,item.files[0].path),register=x=>fs.writeFileSync(reg,JSON.stringify(x));
const put=(file,obj)=>fs.writeFileSync(file,JSON.stringify(obj));
const noLeak=value=>!/(?:Private|codebuddy|doubao|TeamStudioLocal|\.source|\.js|stage private|offline|SHA256|[a-f0-9]{64})/i.test(JSON.stringify(value));
function multibyteSnapshot(){
  // Use the production writer and permitted enrollment maxima, without
  // running more jobs or generating any additional model output.
  const root=p.join(home,'p'),dir=p.join(home,'r'),original=fs.readFileSync(reg);
  fs.mkdirSync(root);fs.mkdirSync(dir);
  const writers=Array.from({length:12},(_,i)=>role('r'+i,'codebuddy',false));
  const group=structuredClone(team);group.stages[0].roles=writers;
  const files=writers.map(({id},i)=>({roleId:id,spec:'ok',
   path:'甲'.repeat(80)+'/'+'乙'.repeat(80)+'/'+String.fromCharCode(0x4e00+i)+'丙'.repeat(23)+'.js'}));
  fs.mkdirSync(p.dirname(p.join(root,files[0].path)),{recursive:true});
  for(const f of files)fs.writeFileSync(p.join(root,f.path),'ok',{flag:'wx'});
  const project={...item,id:'页'.repeat(86),root,files,tests:[{name:'one',code:'return 1',expected:1}]};
  const state={revision:Number.MAX_SAFE_INTEGER,data:{...data,teams:[group]}};
  const job={teamId:group.id,projectJob:true,stages:structuredClone(group.stages)};
  try{
    register([project]);
    projects.snapshot({job,dir},projects.make(project.id,state,api.credentialText));
    const file=p.join(dir,'development','snapshot.json'),size=fs.statSync(file).size;
    test(files.every(f=>f.path.length===189)&&size>8192,'legal twelve-file CJK snapshot exceeds eight KiB');
    const check=()=>projects.receiptScope(state,job,dir,api.credentialText);
    test(check().files===12,'long UTF-8 snapshots stay eligible under the same registration');
    fs.appendFileSync(file,' '.repeat(9217-size));
    assert.throws(check);
    test(fs.statSync(file).size===9217,'one extra byte beyond the per-snapshot bound is rejected');
  }finally{fs.writeFileSync(reg,original)}
}
async function fixture(){
  fs.mkdirSync(source);
  fs.writeFileSync(fn,'module.exports = 0;\n');
  test((await save(0,data)).structuredContent?.revision===1,'isolated studio persistence');
  register([item]);
  const plan=projects.make(item.id,api.readStudio(),api.credentialText);
  const {id}=jobs.startJob({team,task:'PrivateTask',plan});
  for(let i=0;i<500;i++){
    const j=jobs.jobStatus({id});
    if(j.endedAt){
      test(j.status==='succeeded'&&j.project.published,'real project publication on synthetic file');
      test(jobs.jobStatus({id}).project.confirmation!==projects.make(item.id,api.readStudio(),api.credentialText).summary.confirmation,'posted hash differs from the historical approval');
      return id;
    }
    await sleep(20);
  }
  throw Error('fixture timeout');
}
function child(file,args=[]){
  assert.ok(['local.js','dot.cjs'].includes(file));
  const env={};
  for(const k of ['SystemRoot','SYSTEMROOT','WINDIR','TMP','TEMP','APPDATA','USERPROFILE','LOCALAPPDATA','STUDIO_TEST_NO_OPEN','TEAMSTUDIO_DESKTOP','STUDIO_STORAGE_ROOT','HOME'])if(process.env[k])env[k]=process.env[k];
  const c=spawn(process.execPath,['--max-old-space-size=32',p.join(root,file),...args],{cwd:home,windowsHide:true,stdio:'pipe',env});
  const done=new Promise((ok,err)=>{c.once('error',err);c.once('close',ok)});
  return {c,done};
}
async function cli(...args){
  const {c,done}=child('dot.cjs',args);
  let body='',err='';
  c.stdout.on('data',v=>body+=v);c.stderr.on('data',v=>err+=v);c.stdin.end();
  const code=await done;
  assert.ok(!err&&noLeak(body)&&[0,2].includes(code));
  return {code,value:JSON.parse(body)};
}
async function local(id){
 const {c,done}=child('local.js');
 try{
   const line=createInterface({input:c.stdout});
   const url=await new Promise((ok,bad)=>{line.once('line',ok);c.once('exit',()=>bad(Error('no endpoint')))});
   assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/studio\/[0-9a-f]{64}$/);
   const origin=new URL(url).origin;
   const doc=await (await fetch(url,{redirect:'error'})).text();
   const nonce=doc.match(/window\.__studioNonce="([0-9a-f]{64})"/)[1];
   test(doc.includes('window.__studioReview=true;'),'local owner marker');
   async function post(args,pass=true){
     const res=await fetch(origin+'/rpc',{method:'POST',redirect:'error',
       headers:{'Content-Type':'application/json','X-Studio-Nonce':pass?nonce:'0'.repeat(64),Origin:origin},
       body:JSON.stringify({name:'dot_review',arguments:{id,...args}})});
     if(!pass)return res.status;
     const result=await res.json();assert.equal(res.status,200);
     return result.structuredContent||null;
   }
   test(await post({command:'preview'},false)===403,'missing owner nonce refused');
   test(!await post({command:'preview',path:home}),'no path argument');
   const t=await post({command:'preview'});
   test(t&&t.project.files===1&&t.project.checks===1&&t.receipts[0].verifiedStages===2&&t.availableAction==='review_result'&&noLeak(t),'one selected completed project');
   const go={command:'grant',preview:t.preview,mayPropose:true};
   const {view,card}=await post(go);
   test(!await post(go),'one preview one grant');
   const args=['suggest',view,''+card.revision,'Q01','review_result'];
   test((await cli(...args)).code===2,'no proposal before inspection');
   const delivered=await cli('read',view);assert.deepEqual(delivered.value,card);
   test(delivered.code===0&&!JSON.stringify(card).includes(id),'independent process received exact projected card');
   test((await cli(...args.slice(0,-1),'reconcile_only')).code===2,'cannot replace expected action');
   test((await cli(...args,'extra')).code===2,'no unstructured payload');
   test((await cli('lookup',view)).value.state==='not_observed','empty lookup is not a retry hint');
   const proposed=await cli(...args);
   test(proposed.code===0&&proposed.value.dispatched===false&&proposed.value.state==='pending_local_review','one suggestion pending owner');
   test((await cli(...args)).code===2,'duplicate suggestion refused');
   test((await cli('lookup',view)).value.action==='review_result','lost response recoverable by lookup');
   test(!await post({command:'take',view,confirmation:randomUUID()}),'unguarded take refused');
   const status=await post({command:'status',view});
   test(status.confirmation&&status.receipt.action==='review_result','owner reads pending receipt');
   const action={command:'take',view,confirmation:status.confirmation};
   test(!await post({...action,id:randomUUID()}),'pending receipt bound to original job');
   const ack=await post(action);
   test(ack.state==='open_original'&&!ack.dispatched&&ack.id===id,'confirmation returns only selected navigation');
   test(!await post(action),'cannot confirm a consumed proposal twice');
   test((await cli('read',view)).code===2,'grant closed after takeover');
   const another=await post({command:'preview'});
   const r=await post({command:'grant',preview:another.preview,mayPropose:false});
   test(r.card.queue[0].proposal===null,'separate explicit read-only grant');
   return r.view;
 }finally{c.stdin.end();assert.equal(await done,0)}
}
async function main(){
 const id=await fixture();
 const proto={name:'dot_review',arguments:{command:'preview',id}};
 test((await api.call(proto,false)).isError===true,'not an MCP tool');
 test((await api.call(proto,true)).isError===true,'not a general panel tool');
 const lost=await local(id);
 test((await cli('read',lost)).code===2,'closing the native parent closes the local channel');
 await require('./dot-ui-driver.cjs')(id,test);
 const tag=jobs.jobDir(id),file=p.join(tag,'status.json'),raw=fs.readFileSync(file);
 let now=Date.now(),mono=1;
 const owner=serve({clock:()=>now,steady:()=>mono}),panel=(command,fields={})=>owner.panel({command,id,...fields});
 const start=(mayPropose=true)=>panel('grant',{preview:panel('preview').preview,mayPropose});
 let trial,view;
 try{
   const preview=panel('preview').preview;
   await rejected(()=>panel('grant',{preview,mayPropose:'false'}),'require strict permission type');
   now+=60000;await rejected(()=>panel('grant',{preview,mayPropose:true}),'preview timeout');
   now=Date.now();
   trial=start(false);view=trial.view;
   process.env.TEAMSTUDIO_WORKER='1';
   try{await rejected(()=>ask(['read',view]),'a delegated Studio subprocess cannot consume the handoff')}finally{delete process.env.TEAMSTUDIO_WORKER}
   test((await ask(['read',view])).queue[0].proposal===null,'read-only projection');
   await rejected(()=>ask(['suggest',view,'1','Q01','review_result']),'read-only may not propose');
   await rejected(()=>ask(['lookup',view]),'read-only may not query receipt');
   panel('revoke',{view});await rejected(()=>ask(['read',view]),'explicit revocation');
   trial=start();view=trial.view;
   const [one,two]=await Promise.all([ask(['read',view]),ask(['read',view])]);
   test(one.view===two.view,'concurrent reads share one scope');
   const requests=await Promise.allSettled([1,2].map(()=>ask(['suggest',view,'1','Q01','review_result'])));
   test(requests.filter(v=>v.status==='fulfilled').length===1,'one winner for simultaneous suggestions');
   const confirmation=panel('status',{view}).confirmation;
   register([]);await rejected(()=>panel('take',{view,confirmation}),'revoked registration blocks takeover');register([item]);
   await rejected(()=>panel('status',{view}),'no revival after registration returns');
   view=start().view;
   fs.writeFileSync(fn,'module.exports = 44;\n');await rejected(()=>ask(['read',view]),'changed registered output invalidates grant');fs.writeFileSync(fn,'module.exports = 42;\n');
   await rejected(()=>panel('status',{view}),'restored bytes do not revive observed change');
   view=start().view;
   const old=now;now-=10;await rejected(()=>panel('status',{view}),'clock rollback');now=old;
   view=start().view;now+=300000;await rejected(()=>panel('status',{view}),'wall clock expiry');now=Date.now();
   view=start().view;mono+=300000;await rejected(()=>panel('status',{view}),'monotonic expiry');
   const record=JSON.parse(raw);
   const marker=p.join(tag,'continuation.child.json');
   put(marker,{id:randomUUID()});
   test(panel('preview').availableAction==='reconcile_only','a dangling continuation does not expand the selected scope');
   fs.unlinkSync(marker);
   const copy=record.job.project.recovery[0].backup;
   assert.ok(p.resolve(copy).startsWith(source+p.sep));
   const previous=fs.readFileSync(copy);
   fs.writeFileSync(copy,'not the original bytes');
   test(panel('preview').availableAction==='reconcile_only','changed local backup requires reconciliation');
   fs.writeFileSync(copy,previous);
   test(panel('preview').availableAction==='review_result','matching retained backup is normal');
   record.job.project.recovery[0].status='planned';put(file,record);
   test(panel('preview').availableAction==='reconcile_only','incomplete backup cannot advance');
   record.job.project.recovery[0].status='stored';record.job.persistenceError=true;put(file,record);
   trial=start();view=trial.view;
   const card=await ask(['read',view]);
   test(card.queue[0].proposal==='reconcile_only'&&card.receipts[0].disposition==='reconcile_only','uncertain delivery only permits reconciliation');
   await rejected(()=>ask(['suggest',view,'1','Q01','review_result']),'no upgrade from reconciliation');
   fs.writeFileSync(file,raw);await rejected(()=>panel('status',{view}),'a changed status invalidates outstanding lease');
   view=start().view;
   await save(1,{...data,active:''});
   await rejected(()=>panel('status',{view}),'configuration revision invalidation');
   trial=start();view=trial.view;
   test(trial.card.revision===2,'fresh permission may use unchanged historical enrollment');
   const fileScope=p.join(tag,'development','snapshot.json'),snap=fs.readFileSync(fileScope);
   const wrong=JSON.parse(snap);wrong.id='OtherProject';put(fileScope,wrong);
   await rejected(()=>panel('status',{view}),'different enrollment ID');fs.writeFileSync(fileScope,snap);
   await rejected(()=>ask(['read','../outside']),'no arbitrary local paths');
   const q=structuredClone(trial.card);q.queue[0].note='unknown';
   await rejected(()=>wire.validateCard(q,view,Date.now()),'reject extra side-channel fields');
   test(noLeak(trial.card)&&synthetic.length===2,'no provider identity and no additional adapter calls');
   const ids=fs.readdirSync(p.dirname(tag)).filter(wire.uuid);
   test(ids.length===1&&ids[0]===id,'no new job');
   test(fs.readFileSync(file).equals(raw)&&fs.readFileSync(fn,'utf8')==='module.exports = 42;\n','original unchanged');
 }finally{owner.close()}
 multibyteSnapshot();
 const out={scope:'Synthetic one-project job and a separate CJK metadata boundary; real protected panel RPC, real local CLI and original trace. No Dot account, model or remote listener.',passed:checks.length,checks,outbound};
 const name=p.resolve(__dirname,'../evidence/dot.json');assert.equal(fs.realpathSync.native(p.dirname(name)),p.dirname(name));
 if(fs.existsSync(name))assert.equal(fs.lstatSync(name).nlink,1);
 fs.writeFileSync(name,JSON.stringify(out,null,2)+'\n');console.log('PASS',checks.length,'isolated local Dot handoff checks');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 assert.equal(p.dirname(home),temp);assert.ok(p.basename(home).startsWith('ts-dot-test-'));assert.equal(fs.realpathSync.native(home),home);
 fs.rmSync(home,{recursive:true,force:true,maxRetries:4});
});
