'use strict';
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {randomUUID:uuid,webcrypto}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const delay=require('node:timers/promises').setTimeout;
const {inbox,spec,tsv,sum}=require('./b-inbox.cjs');
const src=p.resolve(__dirname,'..'), B=p.join(src,'evidence');
const vars=['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','STUDIO_STORAGE_ROOT'];
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const write=(f,d)=>fs.writeFileSync(f,JSON.stringify(d),{flag:'wx'});
function raw(f){
 const st=fs.lstatSync(f);
 assert(st.isFile()&&st.nlink===1&&fs.realpathSync.native(f)===f,'input not isolated');
 return fs.readFileSync(f);
}
function inputs(variant){
 assert.equal(variant,'integrated');
 const pins={},drivers={};
 function visit(dir){
   const actual=p.join(src,dir),st=fs.lstatSync(actual);
   assert(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(actual)===actual);
   for(const name of fs.readdirSync(actual).sort()){
     const rel=dir+'/'+name,file=p.join(src,rel);
     if(fs.lstatSync(file).isDirectory())visit(rel);
     else pins[rel]=sum(raw(file));
   }
 }
 visit('app');
 for(const f of fs.readdirSync(__dirname).filter(f=>/^b-.*[.]m?cjs$/.test(f)).sort())drivers[f]=sum(raw(p.join(__dirname,f)));
 return {baseline:sum(JSON.stringify(pins)),variant,pins,edits:{},drivers};
}
function stage(root,info){
 const app=p.join(root,'app');
 for(const [k,h] of Object.entries(info.pins)){
   if(!k.startsWith('app/'))continue;
   const from=p.join(src,k);
   const file=p.join(root,k);fs.mkdirSync(p.dirname(file),{recursive:true});
   fs.writeFileSync(file,raw(from),{flag:'wx'});
   assert.equal(sum(raw(file)),h);
 }
 return app;
}
function checked(dir){
 assert(p.dirname(dir)===B&&/^b-run-[a-zA-Z0-9]{6}$/.test(p.basename(dir))&&fs.realpathSync.native(dir)===dir);
 return dir;
}
function clean(dir){
 checked(dir);
 const inspect=d=>{for(const e of fs.readdirSync(d)){
   const f=p.join(d,e),st=fs.lstatSync(f);
   assert(!st.isSymbolicLink()&&fs.realpathSync.native(f)===f&&p.dirname(f)===d);
   if(st.isDirectory())inspect(f);else assert(st.isFile()&&st.nlink===1);
 }};
 inspect(dir);fs.rmSync(dir,{recursive:true,maxRetries:3});
 assert(!fs.existsSync(dir));
}
const role=(node,props={})=>({node,name:node,task:'检查离线样本',access:'只读',model:'',...props});
const museRole=(attachment=spec)=>role('muse_web1',{model:'muse-drive',...(attachment?{artifactSpec:attachment}:{})});
const team=(id,rows)=>({id,name:id,goal:'独立接力核对',stages:rows.map((roles,i)=>({name:'阶段'+i,roles}))});
const synthetic='请对合成样本进行两段时轴核验。';
const driveTeam=(attachment=spec,peer=false)=>team('sample',[[role('codebuddy')],[...(peer?[role('doubao')]:[]),museRole(attachment)],[role('codex_main')]]);
const webTeam=()=>team('web',[[role('gemini_web1',{model:'gemini-ego',dispatchNode:'codebuddy'})],[role('codex_main')]]);
const cloudTeam=(attachment,id='mobile')=>team(id,[[museRole(attachment)],[role('agy_acc1')]]);
const config=teams=>({version:1,active:teams[0].id,teams,nodes:[...new Set(teams.flatMap(t=>t.stages.flatMap(s=>s.roles.map(r=>r.node))))].map(id=>({id,name:id,note:'',models:[]}))});
const count=()=>({up:0,peer:0,down:0,review:0,creative:0,webStart:0,webRead:0,remoteRead:0,remoteWrite:0,upload:0,poll:0,reconcile:0,blockedExternal:0});
const launcher=cp.spawn;
function envOf(d){
 const env={};for(const k of ['SystemRoot','WINDIR','COMSPEC'])if(process.env[k])env[k]=process.env[k];
 for(const k of vars)env[k]=d;
 return env;
}
const uuidDir=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function children(d){return fs.existsSync(d)?fs.readdirSync(d).filter(x=>uuidDir.test(x)):[]}
function isolate(root,variant){
 checked(root);
 let c,seq=0,attempts=0;
 function event(name){assert(Object.hasOwn(c.log,name));c.log[name]++}
 function fresh(dir){
   if(!dir){dir=p.join(root,'f'+(++seq));fs.mkdirSync(dir)}
   assert(p.dirname(dir)===root&&fs.realpathSync.native(dir)===dir);
   for(const k of vars)process.env[k]=dir;
   const local=p.join(dir,'TeamStudioLocal'),runs=p.join(local,'jobs'),cloud=p.join(local,'cloud-orders');
   c={dir,local,runs,cloud,log:count(),mode:'ok',inject:'',seen:[],remote:inbox(event)};
   return c;
 }
 function deny(){attempts++;event('blockedExternal');throw Error('external action blocked in synthetic test')}
 fresh(p.join(root,'home'));
 for(const op of ['spawn','spawnSync','exec','execSync','fork','execFile','execFileSync'])cp[op]=deny;
 require('node:net').Socket.prototype.connect=deny;
 require('node:net').Server.prototype.listen=deny;
 require('node:dgram').createSocket=global.fetch=global.WebSocket=deny;
 for(const n of ['node:http','node:https'])require(n).get=require(n).request=deny;
 require('node:dns').lookup=deny;
 for(const k of ['NODE_OPTIONS','NODE_PATH','OPENAI_API_KEY','CODEX_HOME','TEAMSTUDIO_WORKER','TEAMSTUDIO_DESKTOP'])delete process.env[k];
 const load=k=>require(p.join(root,'app/server',k));
 const runners=load('runners.js');
 runners.available=()=>true;runners.subscribed=deny;
 runners.runNode=async({node,prompt,onReply,signal})=>{
   signal?.throwIfAborted();
   const who={codebuddy:'up',doubao:'peer',codex_main:'down',agy_acc1:'review'}[node];
   assert(who,'unexpected runner');event(who);
   c.seen.push({who,body:JSON.parse(prompt.split('\n').at(-1))});
   if(c.inject===who+'-fail')throw Error('synthetic interrupted text station');
   const result={provider:node,text:who==='review'?'{"decision":"approve","reason":"已核对合成证据"}':'离线结果-'+who};
   onReply?.(result);return result;
 };
 const dq=load('drive-queue'),muse=load('muse-task'),art=load('cloud-artifact');
 const original={enqueue:dq.enqueue,reconcile:dq.reconcile,poll:dq.poll,muse:muse.run};
 dq.openCodexClient=deny;
 for(const k of ['enqueue','reconcile','poll'])dq[k]=async opt=>{
   if(k!=='enqueue')event(k);
   if(k==='enqueue'){
     c.queued=opt;
     const seen=p.join(opt.folder,opt.role.slot+'.drive-enqueue.intent.json');
     try{
       const reply=await original[k]({...opt,client:c.remote.client});
       c.durable=fs.existsSync(seen);
       if(c.crash==='queued')c.crashNow();
       if(c.inject==='after-queue')throw Error('local state lost');
       if(!c.defer)c.remote.seed(c.remote.packet,c.mode);
       return reply;
     }catch(e){c.durable=fs.existsSync(seen);throw e}
   }
   const answer=await original[k]({...opt,client:c.remote.client});
   if(k==='poll'&&c.crash==='poll')c.crashNow();
   if(k==='poll'&&answer.found&&c.inject==='adapter-ref')answer.receipt.ref+='x';
   if(k==='poll'&&answer.found&&c.inject==='adapter-text')answer.receipt.text='实际结果、验证方法、文件名和必要的摘要';
   return answer;
 };
 muse.run=async opt=>{
   assert.equal(opt.role.model,'muse-drive');
   const res=await original.muse({...opt,dq,wait:async()=>{throw Error('fixture stopped at pending')}});
   if(c.inject==='omit-receipt')delete res.cloudReceipt;
   if(c.inject==='receipt-slot')res.cloudReceipt.slot=2;
   if(c.inject==='receipt-sha')res.cloudReceipt.sha256='1'.repeat(64);
   if(c.inject==='receipt-order')res.cloudReceipt.orderId=uuid();
   if(c.inject==='drift-pair')res.artifact.ref=res.cloudReceipt.ref=uuid();
   if(c.inject==='drift-summary')res.artifact.bytes++;
   if(c.inject==='drift-disk')fs.appendFileSync(p.join(opt.dir,'1.artifact.bin'),'extra');
   if(c.inject==='drift-after')c.later=p.join(opt.dir,'1.artifact.bin');
   return res;
 };
 const web=load('web-director'),drive=load('drive-inbox'),ego=load('ego-task');
 drive.open=async()=>({close(){}});
 drive.receive=async({a,pinDocument})=>{
   event('webRead');pinDocument('synthetic-same-document');
   if(c.inject==='web-pending')throw Error('not returned');
   const text='模拟网页只读回件';
   return {text,revision:'1',sha:sum(text)};
 };
 const getWeb=ego.run;
 ego.run=async opt=>{
   if(opt.previous)return getWeb(opt);
   event('webStart');
   const job='TSA-'+uuid(),a={slot:1,target:opt.role.node,job,proof:'af'.repeat(8),provider:web.director(opt.role),
     title:'TeamStudio '+job,brief:'独立核验',material:opt.material};
   web.put(opt.dir,'director-order',a);
   web.put(opt.dir,'attempt',{job,target:a.target,channel:'web-task',count:1,hash:web.digest(web.instruction(a)),model:'fixture'});
   opt.progress('retrieving',job);
   if(c.inject==='web-ok')return {text:'网页回件',webReceipt:{job},artifact:{kind:'note',filename:'summary.txt',format:'text',bytes:2,sha256:sum('ok')}};
   throw Error('fixture interrupted after web handoff');
 };
 load('creative').waitForArtifact=async({dir})=>{
   event('creative');
   const file=p.join(dir,'local.html'),body='<main>fixture</main>';fs.writeFileSync(file,body,{flag:'wx'});
   return {text:'创作完成',artifact:{kind:'prototype',format:'html',path:file,bytes:body.length,sha256:sum(body)}};
 };
 const jobs=load('jobs'),api=load('index.js'),handoff=load('handoffs'),fmt=load('portable-muse.cjs')(webcrypto);
 const call=async (name,args)=>(await api.call({name,arguments:args},true));
 const cloud=(action,id='',slot=0,obj='')=>call('cloud_order',{action,id,slot,text:typeof obj==='string'?obj:JSON.stringify(obj)});
 const ok=v=>{assert(!v?.isError&&v?.structuredContent,'fixture expected successful API call');return v.structuredContent};
 const setup=async(...teams)=>ok(await call('save_studio',{revision:0,data:config(teams)})).revision;
 const runTeam=async t=>{
   const revision=await setup(t),request=uuid();
   const routes=t.stages.flatMap(s=>s.roles.filter(r=>r.model==='muse-drive'||r.model==='gemini-ego').map(r=>r.node+'/'+(r.model==='gemini-ego'?r.dispatchNode+'/':r.model))).sort();
   const args={revision,teams:[t.id],task:synthetic,routes,request};
   c.args=args;
   const ret=ok(await call('run_relay_teams',args)).jobs[0];
   assert(uuidDir.test(ret.id),'relay not created');return ret.id;
 };
 const done=async id=>{
   for(let i=0;i<1000;i++){
     const j=ok(await call('team_status',{id}));
     if(!['running','queued'].includes(j.status)){
       await new Promise(resolve=>setImmediate(resolve));
       const disk=read(p.join(c.runs,id,'status.json')).job;
       assert.equal(disk.status,j.status,'final status not persisted');
       return disk;
     }
     await delay(12);
   }
   throw Error('synthetic job did not settle');
 };
 const restore=async(id,stage,index,order)=>{
   const result=order?await call('recover_ego',{id,order}):await call('recover_relay',{id,stage,index});
   if(result.isError)return null;
   return done(ok(result).id);
 };
 return {fresh,get now(){return c},get attempts(){return attempts},jobs,api,handoff,fmt,muse,art,dq,original,call,cloud,setup,runTeam,ok,done,restore};
}

function launch(root,variant,dir,action,extra={}){
 checked(root);
 assert(p.dirname(dir)===root&&fs.realpathSync.native(dir)===dir);
 const args=['--max-old-space-size=48',__filename,'worker',variant,dir,action];
 const child=launcher(process.execPath,args,{cwd:root,env:envOf(dir),stdio:['ignore','pipe','pipe','ipc'],shell:false,windowsHide:true});
 let readyResolve,readyReject,hasReady=false,result=null,unexpected=false,detail='';
 const ready=new Promise((yes,no)=>{readyResolve=yes;readyReject=no});
 const guard=setTimeout(()=>{if(child.exitCode===null)child.kill()},32000);
 child.stdout.on('data',()=>{unexpected=true});
 child.stderr.on('data',s=>{unexpected=true;detail=(detail+s).slice(0,480)});
 child.on('message',v=>{
   if(v.ready){hasReady=true;readyResolve()}
   else result=v;
 });
 const end=new Promise((resolve,reject)=>{
   child.once('error',reject);
   child.once('close',code=>{
     clearTimeout(guard);
     if(!hasReady)readyReject(Error('worker failed to start '+detail));
     resolve({code,result,unexpected,...(detail?{detail:detail.replaceAll(root,'<tmp>')}:{})});
   });
 });
 const go=()=>child.send({go:true,...extra});
 return {ready,go,end};
}
async function worker(){
 const [variant,dir,action]=process.argv.slice(3),root=checked(p.dirname(dir));
 assert(process.connected&&p.dirname(dir)===root&&fs.realpathSync.native(dir)===dir&&process.cwd()===root);
 for(const k of vars)assert.equal(process.env[k],dir);
 assert(['interrupt','recover','relay','ego'].includes(action));
 const h=isolate(root,variant),c=h.fresh(dir);
 const m=await new Promise(r=>{process.once('message',r);process.send({ready:true})});
 assert(m.go);
 const send=(v,code=0)=>process.send(v,()=>process.exit(code));
 if(action==='interrupt'){
   c.defer=true;c.crash='queued';
   c.crashNow=()=>{
     const [id]=children(c.runs);
     const packet=c.remote.packet;
     assert(packet?.job&&id&&c.log.upload===1&&!c.log.peer&&!c.log.down);
     write(p.join(dir,'snapshot.json'),{id,packet,counts:c.log});
     process.exit(42);
   };
   await h.runTeam(driveTeam(spec,true));
   return;
 }
 if(action==='recover')c.remote.seed(m.packet,m.mode||'ok');
 const j=await h.restore(m.id,m.stage,m.index,action==='ego'?m.order:undefined);
 assert.equal(h.attempts,0);
 send({outcome:j?j.status:'refused',child:j?.id||null,log:c.log});
}
async function pair(root,variant,dir,actions,extra){
 const procs=actions.map(name=>launch(root,variant,dir,name,extra));
 try{await Promise.all(procs.map(x=>x.ready));for(const x of procs)x.go()}
 finally{await Promise.all(procs.map(x=>x.end))}
 const results=await Promise.all(procs.map(x=>x.end));
 for(const x of results)assert(!x.unexpected&&x.code===0&&x.result,'concurrent worker managed exit '+JSON.stringify(x).slice(0,600));
 return results;
}
async function interrupt(root,variant){
 const dir=p.join(root,'seed');fs.mkdirSync(dir);
 const q=p.join(dir,'TeamStudioLocal/jobs/queue-doubao');fs.mkdirSync(q,{recursive:true});
 const hold=p.join(q,'000000000001-'+process.pid+'-'+uuid());fs.writeFileSync(hold,'',{flag:'wx'});
 const w=launch(root,variant,dir,'interrupt');
 try{await w.ready;w.go();const r=await w.end;assert(!r.unexpected&&r.code===42,'unexpected interrupt '+JSON.stringify(r).slice(0,500))}
 finally{if(fs.existsSync(hold))fs.unlinkSync(hold)}
 const st=read(p.join(dir,'snapshot.json'));
 const parent=read(p.join(dir,'TeamStudioLocal/jobs',st.id,'status.json')).job;
 assert.equal(parent.stages[0].status,'succeeded');
 assert.equal(parent.stages[1].roles[0].startedAt,undefined);
 assert.equal(parent.stages[1].roles[1].status,'running');
 assert(!st.counts.peer&&!st.counts.down&&st.counts.up===1);
 return {dir,...st};
}
function combine(rows){
 const totals=count();for(const r of rows)for(const k of Object.keys(totals))totals[k]+=r.result.log[k];return totals;
}
function recorder(){
 const rows=[];
 const check=(group,name,expected,actual,detail={})=>{
   const received=Object.fromEntries(Object.keys(expected).map(k=>[k,Object.hasOwn(actual,k)?actual[k]:'missing']));
   rows.push({group,name,pass:same(expected,received),expected,actual:received,detail});
 };
 function finish(){
   const groups={};
   for(const r of rows){
     const g=(groups[r.group]??={passed:0,total:0});g.total++;g.passed+=+r.pass;
   }
   const failures=rows.filter(r=>!r.pass).map(r=>r.name);
   const plan=rows.map(r=>[r.group,r.name,r.expected]);
   assert(new Set(rows.map(r=>r.name)).size===rows.length);
   return {passed:rows.length-failures.length,total:rows.length,groups,failures,skipped:[],plan:sum(JSON.stringify(plan)),rows};
 }
 return {check,finish};
}
module.exports={B,src,uuid,inputs,stage,checked,clean,isolate,role,museRole,team,synthetic,driveTeam,webTeam,cloudTeam,config,
 count,envOf,children,raw,read,write,pair,interrupt,combine,recorder,tsv,sum,spec,same,delay};
if(require.main===module&&process.argv[2]==='worker')worker().catch(e=>{console.error(e.stack);process.exit(3)});
