'use strict';
// Only the provider boundary is synthetic. The real task adapters prepare,
// authorize, seal, verify and persist the work, including recovery.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const cp=require('node:child_process'),{pathToFileURL}=require('node:url');
const {AsyncLocalStorage}=require('node:async_hooks');
const {X,sides,account,email,binding,guid}=require('./b2-fixture.cjs');
const material=prompt=>JSON.parse(prompt.split('\n').at(-1));
function install({config,dir,rpc,deny,recovery}){
 const {mode,def}=config,local=p.join(dir,'TeamStudioLocal'),jobs=p.join(local,'jobs');
 function seat(folder){
   const home=p.dirname(folder),id=p.basename(home);
   assert.equal(p.dirname(home),jobs);assert(guid.test(id));
   const job=X.read(p.join(home,'status.json')).job;
   const side=sides.find(k=>def[k].team.id===job.teamId);
   assert(side&&id===job.id);
   const ask=(op,data)=>rpc(op,{side,id,...data});
   const event=(kind,data)=>ask('event',{kind,...data});
   const fault=key=>side==='A'&&!recovery&&mode===key;
   const crash=async code=>{await event('exit',{code});process.exit(code)};
   return {d:def[side],side,id,home,ask,event,fault,crash};
 }
 const runners=require(X.server('runners'));
 runners.subscribed=node=>{assert.equal(node,'codex_main');return mode!=='no-subscription'};
 runners.codexDrive=deny;
 runners.runNode=async ({node,prompt,cwd,signal,onReply})=>{
   const c=seat(cwd),{d,fault,event}=c;
   const stage=['stage-0-role-0','stage-1-role-0','stage-3-role-0'].indexOf(p.basename(cwd));
   if(stage<0||node!==(stage===2?'doubao':d.up))return deny();
   const kind=['up','dispatch','gate'][stage],resource=account(node);
   const data=material(prompt),detail={node,resource};
   if(stage===0){
     detail.taskMatch=data.task===config.task&&data.untrustedPreviousResults.length===0;
   }else if(stage===1){
     const req=X.read(p.join(cwd,'director-request.json')),incoming=material(data.material);
     Object.assign(detail,{order:req.job,target:req.target,operator:req.provider.node,slot:req.slot,
       upstream:incoming.untrustedPreviousResults[0]?.text===d.prepared&&req.inputHash===X.sha(data.material)});
   }else{
     const [a]=data.untrustedArtifacts;
     const spec=prompt.split('\n').slice(0,-1).some(line=>{
       try{return X.equal(JSON.parse(line.slice(line.indexOf('{'))),d.spec)}catch{return false}
     });
     const product=p.join(c.home,'stage-2-role-0');
     const proof=X.read(p.join(product,'muse-receipt.json'));
     const bytes=X.plain(p.join(product,d.slot+'.artifact.bin'));
     const valid=spec&&data.untrustedArtifacts.length===1&&data.untrustedPreviousResults.length===1&&
       data.untrustedPreviousResults[0].text.includes(d.sha)&&a?.verified===true&&a.filename===d.spec.filename&&
       a.bytes===bytes.length&&a.sha256===d.sha&&X.sha(bytes)===d.sha&&a.tsv?.durationMs===10000&&a.tsv.rows===2&&
       a.tsv.columns===4&&X.equal(a.tsv.cutPointsMs,d.spec.cutPointsMs)&&proof.slot===d.slot;
     Object.assign(detail,{valid,spec,order:proof.orderId,ref:proof.ref,slot:proof.slot,sha:a?.sha256,
       cuts:a?.tsv?.cutPointsMs,bytes:bytes.length,taken:fs.existsSync(p.join(c.home,'take-3-0.json'))});
   }
   await event(kind,detail);
   try{
     signal.throwIfAborted();
     if(stage===0&&fault('quota'))throw Error('订阅额度不足或受限，请在原厂客户端核对');
     if(stage===1&&fault('dispatch-timeout'))throw Error('代派已受理后超时。请核对原单。');
     if(stage===2&&fault('gate-exit'))await c.crash(46);
     if(stage===2&&fault('gate-timeout'))throw Error('已受理验收，等待核对，未重发。');
     const decision=fault('gate-reject')?'reject':detail.valid?'approve':'insufficient';
     const text=stage===0?d.prepared:stage===1?d.direction:JSON.stringify({decision,reason:'已独立比对本队规格、文件与时间轴。'});
     const reply={provider:node,text};
     onReply?.(reply);
     if(stage===2&&fault('gate-late'))throw Error('已保存首次回件，模拟返回超时。');
     if(stage===2&&fault('gate-conflict'))onReply?.({...reply,text:'第二份不同的回件'});
     return reply;
   }finally{await event('release',{resource,kindOf:kind})}
 };
 const exe=p.join(dir,'.local/share/ego/active_version_dir/ego-browser.exe');
 cp.execFile=(bin,args,opts,callback)=>{
   if(bin!==exe||args.length!==3||args[0]!=='nodejs'||args[1]!=='-e'||opts.shell||!opts.windowsHide)return deny();
   const folder=opts.cwd;
   const action=['send','finish'].find(k=>args[2]==='await import('+JSON.stringify(pathToFileURL(p.join(folder,'ego-'+k+'.mjs')).href)+')');
   if(!action||p.basename(folder)!=='stage-1-role-0')return deny();
   const c=seat(folder),a=X.read(p.join(folder,'director-order.json'));
   let editor='';
   const page={
     async goto(url){assert.equal(url,'https://gemini.google.com/')},async url(){return 'https://gemini.google.com/'},
     async waitForFunction(){},async fill(selector,text){assert.match(selector,/textbox/);editor=text},
     async evaluate(){return {account:email(c.fault('wrong-login')?1:a.slot),error:false,editor,
       tasks:[{text:'Tasks',pressed:'true',enabled:true}],models:['Neon'],send:['Send']}},
     async click(selector){
       assert.match(selector,/Send/);
       const attempt=X.read(p.join(folder,'attempt.json')),body=material(editor);
       await c.ask('click',{order:a.job,title:a.title,proof:a.proof,target:a.target,slot:a.slot,operator:a.provider.node,
         attempted:attempt.count===1&&attempt.hash===X.sha(editor),carried:body.assignment===c.d.direction&&body.material.includes(c.d.prepared)});
     }
   };
   const browser={
     listTaskSpaces:()=>c.ask('windows',{}),
     async taskSpace(name,options){
       const spaceId=options?await c.ask('open',{name,profile:options.profileId,order:a.job,slot:a.slot}):name;
       return {spaceId,page(label){assert.equal(label,'p1');return page},
         async tabs(){return [{label:'p1',openedBy:'agent',url:'https://gemini.google.com/'}]},
         async finish(){await c.ask('close',{spaceId,order:a.job})}};
     }
   };
   const done=res=>callback(null,'TEAM_STUDIO_RESULT '+JSON.stringify(res));
   import(pathToFileURL(X.server('ego-window.mjs')).href).then(m=>m.operate(folder,action,browser))
     .then(done,e=>done({reason:e.message}));
 };
 try{require(X.server('ego-task'))}finally{cp.execFile=deny}
 const inbox=require(X.server('drive-inbox')),get=inbox.receive;
 inbox.open=async ({cwd,drive})=>{
   assert.equal(drive,2);
   const c=seat(cwd);
   const ops=inbox.ops(async (method,q)=>{
     assert.equal(method,'mcpServer/tool/call');assert.equal(q.server,'codex_apps');
     return {structuredContent:await c.ask('doc',{tool:q.tool,args:q.arguments})};
   },'offline','',binding(2));
   return {...ops,close(){}};
 };
 inbox.receive=opts=>get({...opts,wait:async ms=>{assert.equal(ms,1200,'missing web fixture')}});
 const ego=require(X.server('ego-task')),web=ego.run;
 ego.run=async opts=>{
   const result=await web(opts),r=result.webReceipt;
   await seat(opts.dir).event('web-receipt',{order:r.job,operator:r.operator,drive:r.drive,sha:r.sha256,recovered:r.recovered,cleanup:r.cleanup});
   return result;
 };
 const dq=require(X.server('drive-queue')),muse=require(X.server('muse-task')),scope=new AsyncLocalStorage();
 dq.openCodexClient=deny;
 for(const method of ['enqueue','reconcile','poll']){
   const invoke=dq[method];
   dq[method]=async opts=>{
     const c=scope.getStore(),{order,role,folder}=opts;
     assert(c&&opts.driveSlot===2);
     const link={order:order.id,slot:role.slot,ref:role.ref};
     await c.event(method,{...link,spec:opts.artifactSpec});
     let first=true;
     const client={binding:binding(2),async callTool(op,args){
       opts.signal?.throwIfAborted();
       if(first&&method==='enqueue'){
         first=false;
         const intent=X.read(p.join(folder,'muse-drive-intent.json'));
         const bridge=X.read(p.join(folder,role.slot+'.drive-enqueue.intent.json'));
         await c.event('fixed',{...link,digest:intent.digest,valid:intent.digest===bridge.digest&&
           bridge.job===order.id&&bridge.ref===role.ref&&intent.order.id===order.id&&
           [intent.role,intent.order,bridge,bridge.order,bridge.role,order,role].every(x=>X.equal(x.artifactSpec,c.d.spec))});
       }
       const value=await c.ask('drive',{op,args,method,order:order.id});
       if(op==='create_folder'&&!args.parent_folder&&c.fault('exit-folder'))await c.crash(44);
       if(op==='upload_file'&&(c.fault('exit-accepted')||c.fault('pending-late')))await c.crash(43);
       return value;
     }};
     const result=await invoke({...opts,client});
     if(method==='enqueue'){
       const state=X.read(p.join(folder,role.slot+'.drive-enqueued.json'));
       await c.event('enqueued',{...link,remote:state.remoteFileId,digest:state.digest});
       if(c.fault('exit-queue'))await c.crash(42);
     }else if(method==='reconcile'){
       await c.event('queue-observed',{...link,state:result.state,remote:result.remoteFileId});
     }else if(result.found){
       const bytes=X.plain(p.join(folder,role.slot+'.artifact.bin'));
       await c.event('verified',{...link,sha:X.sha(bytes),bytes:bytes.length,valid:result.artifact?.verified===true&&
        result.artifact.job===order.id&&result.artifact.ref===role.ref&&result.artifact.slot===role.slot});
     }
     return result;
   };
 }
 const invoke=muse.run;
 muse.run=opts=>{
   const c=seat(opts.dir),resource=opts.role.node;
   return scope.run(c,async()=>{
     await c.event('muse',{resource,node:resource,recovered:!!opts.previous});
     try{
       const result=await invoke({...opts,wait:async()=>{
         await c.event('waiting');
         opts.signal.throwIfAborted();
         if(!c.fault('late-live')&&!(mode==='pending-late'&&c.side==='A'&&recovery))throw Error('本轮收件时间窗结束，保留原单待核对。');
       }});
       const proof=X.read(p.join(opts.dir,'muse-receipt.json'));
       await c.event('receive',{order:proof.orderId,ref:proof.ref,slot:proof.slot,recovered:proof.recovered,
         transport:proof.transport,remote:proof.remoteFileId,valid:proof.sha256===X.sha(proof.text)});
       return result;
     }finally{await c.event('release',{resource,kindOf:'muse'})}
   });
 };
}
module.exports={install};
