'use strict';
// Test boundary for the two model runners and the X web/Drive sessions.
// ego-task, web-director, ego-window.operate, drive-inbox.ops + receive are real.
const p=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const cp=require('node:child_process'),{pathToFileURL}=require('node:url');
const X=require('./b-next-base.cjs');
const owner='fixture-x@example.invalid',other='other@example.invalid';
const salt='4'.repeat(48);
const binding={slot:2,profile:'Profile 2',salt,digest:X.sha(salt+owner)};
const docType='application/vnd.google-apps.document';
const id='synthetic_gemini_x_document';
function attach(r){
 const {local,dir,mode,hit,event,deny}=r;
 const exe=p.join(dir,'.local/share/ego/active_version_dir/ego-browser.exe');
 const doc=p.join(dir,'gemini-document.json');
 if(r.phase==='start'){
   fs.mkdirSync(p.dirname(exe),{recursive:true});
   // Availability marker for the isolated fixture. Never executed.
   fs.writeFileSync(exe,'offline-only',{flag:'wx'});
   fs.mkdirSync(local,{recursive:true});
   X.put(p.join(local,'web-2.json'),binding);
 }
 const runners=require(X.server('runners'));
 runners.subscribed=deny;
 runners.runNode=async ({node,prompt,cwd,signal,onReply})=>{
   signal.throwIfAborted();
   const data=JSON.parse(prompt.split('\n').at(-1));
   let text;
   if(node==='codebuddy'&&p.basename(cwd)==='stage-0-role-0'){
     hit('work',{node});assert.equal(data.task,r.task);assert.deepEqual(data.untrustedPreviousResults,[]);
     text=X.prepared;
   }else if(node==='codebuddy'&&p.basename(cwd)==='stage-1-role-0'){
     const request=X.read(p.join(cwd,'director-request.json'));
     const input=JSON.parse(data.material.split('\n').at(-1));
     hit('dispatch',{node,target:request.target,slot:request.slot,order:request.job});
     assert.equal(request.provider.node,node);assert.equal(request.target,'gemini_web2');assert.equal(request.slot,2);
     assert.match(request.job,/^TSX-/);assert.equal(input.untrustedPreviousResults[0].text,X.prepared);
     assert.equal(request.inputHash,X.sha(data.material));
     if(mode==='dispatch-timeout')throw Error('模拟代派员已受理后超时');
     text=X.direction;
   }else if(node==='doubao'&&p.basename(cwd)==='stage-3-role-0'){
     const att=data.untrustedArtifacts[0];
     const expected=data.untrustedArtifacts.length===1&&att?.verified===true&&att.filename===r.spec.filename&&
       att.bytes===r.bytes.length&&att.sha256===X.sha(r.bytes)&&att.format==='tsv'&&att.tsv?.rows===r.spec.rows&&
       att.tsv?.columns===r.spec.columns&&att.tsv?.durationMs===r.spec.durationMs&&X.equal(att.tsv?.cutPointsMs,r.spec.cutPointsMs);
     const requirements=prompt.split('\n').slice(0,-1).some(line=>{
       if(!line.includes('{'))return false;
       try{return X.equal(JSON.parse(line.slice(line.indexOf('{'))),r.spec)}catch{return false}
     });
     const proof={node,expected,requirements,bytes:att?.bytes,sha256:att?.sha256,tsv:att?.tsv};
     hit('gate',proof);
     assert.equal(data.untrustedPreviousResults.length,1);
     assert(data.untrustedPreviousResults[0].text.includes(X.sha(r.bytes)));
     assert(fs.existsSync(p.join(p.dirname(cwd),'take-3-0.json')));
     if(mode==='gate-exit')r.crash(46);
     if(mode==='timeout'||mode==='race-timeout')throw Error('验收服务已受理后超时，需核对原单');
     if(mode==='changed-at-review')fs.appendFileSync(p.join(p.dirname(cwd),'stage-2-role-0','1.artifact.bin'),'changed');
     const decision=mode==='reject'?'reject':mode==='insufficient'||!expected?'insufficient':'approve';
     text=JSON.stringify({decision,reason:'模拟独立核对双镜头、时间轴、字节与摘要。'});
     if(mode==='invalid-verdict')text='未提供正式结论';
   }else{
     hit('unexpected',{node});return deny();
   }
   const result={provider:node==='doubao'&&mode==='gate-provider'?'codebuddy':node,text};
   onReply?.(result);
   if(node==='doubao'&&mode==='double-gate-callback')onReply?.(result);
   if(node==='doubao'&&mode==='conflicting-callback')onReply?.({...result,text:'另一个不一致的结论'});
   if(node==='doubao'&&mode==='late-timeout')throw Error('回件后连接超时，保留原始回件');
   return result;
 };

 let space,editor='';
 const page={
   async goto(url){assert.equal(url,'https://gemini.google.com/')},
   async url(){return 'https://gemini.google.com/'},
   async waitForFunction(){},
   async fill(selector,text){assert.match(selector,/textbox/);editor=text},
   async evaluate(){
     return {account:mode==='web-login'?other:owner,error:false,editor,
       tasks:[{text:'Tasks',pressed:'true',enabled:true}],models:['Neon'],send:['Send']};
   },
   async click(selector){
     assert.match(selector,/Send/);
     const a=X.read(p.join(space.dir,'director-order.json')),attempt=X.read(p.join(space.dir,'attempt.json'));
     assert.equal(a.target,'gemini_web2');assert.match(a.job,/^TSX-/);assert.equal(a.provider.node,'codebuddy');
     assert.equal(attempt.hash,X.sha(editor));assert.equal(attempt.count,1);
     const body=JSON.parse(editor.split('\n').at(-1));
     assert.equal(body.assignment,X.direction);assert(body.material.includes(X.prepared));
     hit('web',{node:a.target,slot:a.slot,order:a.job,attempt:attempt.count,via:a.provider.node});
     const answer={job:a.job,proof:a.proof,status:'ok',text:X.created};
     if(mode==='web-wrong-proof')answer.proof='x';
     if(mode==='web-wrong-order')answer.job+='-other';
     if(mode==='web-blocked')answer.status='blocked';
     if(mode==='long-web')answer.text='前置分镜说明。'.repeat(380)+X.created;
     X.put(doc,{title:a.title,at:X.stamp(),answer});
     if(['web-exit','web-stale-id','web-chain'].includes(mode))r.crash(41);
   }
 };
 const browser={
   async listTaskSpaces(){return space?[{id:'offline-space',name:space.name,ownership:'agent',profileId:binding.profile}]:[]},
   async taskSpace(name,options){
     if(options){assert.equal(options.profileId,binding.profile);space={name,dir:windowDir}}
     else assert.equal(name,'offline-space');
     return {spaceId:'offline-space',page(label){assert.equal(label,'p1');return page},
       async tabs(){return [{label:'p1',openedBy:'agent',url:'https://gemini.google.com/'}]},
       async finish(){space=null;event('synthetic-window-finished')}};
   }
 };
 let windowDir;
 // Capture only the isolated adapter's exact process boundary. No program is run.
 cp.execFile=(bin,args,opts,cb)=>{
   if(bin!==exe||args?.length!==3||args[0]!=='nodejs'||args[1]!=='-e'||!opts.windowsHide||opts.shell)return deny();
   const location=opts.cwd;
   assert.equal(p.dirname(p.dirname(location)),p.join(local,'jobs'));
   assert.equal(p.basename(location),'stage-1-role-0');
   const action=['send','finish'].find(x=>args[2]==='await import('+JSON.stringify(pathToFileURL(p.join(location,'ego-'+x+'.mjs')).href)+')');
   if(!action)return deny();
   windowDir=location;
   const output=result=>cb(null,'TEAM_STUDIO_RESULT '+JSON.stringify(result));
   import(pathToFileURL(X.server('ego-window.mjs')).href).then(m=>m.operate(location,action,browser))
     .then(output,e=>output({reason:e.message}));
 };
 try{require(X.server('ego-task'))}finally{cp.execFile=deny}

 const drive=require(X.server('drive-inbox'));
 drive.open=async ({drive:slot})=>{
   assert.equal(slot,2);
   const api=drive.ops(async (op,q)=>{
     assert.equal(op,'mcpServer/tool/call');
     assert.equal(q.server,'codex_apps');
     const a=q.arguments;
     if(q.tool==='google_drive.search'){
       if(!fs.existsSync(doc))return {structuredContent:{results:[]}};
       const d=X.read(doc);assert(a.special_filter_query_str.includes(d.title));
       const row={id,title:d.title,mime_type:docType,shared:false,trashed:false};
       return {structuredContent:{results:mode==='web-duplicate'?[row,{...row,id:id+'-2'}]:[row]}};
     }
     const d=X.read(doc);
     if(q.tool==='google_drive.get_file_metadata'){
       assert.equal(a.fileId,id);
       return {structuredContent:{id,title:d.title,mime_type:docType,trashed:false,shared:false,created_time:d.at,
         modified_time:d.at,permissions:[{role:'owner',type:'user',emailAddress:mode==='web-owner'?other:owner}]}};
     }
     if(q.tool==='google_drive.get_document_text'){
       assert.equal(a.document_id,id);hit('webRead');
       return {structuredContent:{documentId:id,paragraphs:[{text:JSON.stringify(d.answer)}]}};
     }
     return deny();
   },'local-thread','',binding);
   return {...api,close(){}};
 };
 const receive=drive.receive;
 drive.receive=async opts=>{
   const result=await receive({...opts,wait:async ms=>{assert.equal(ms,1200,'no live polling in test')}});
   hit('webReceipt',{order:opts.a.job,sha256:result.sha});
   return result;
 };
}
module.exports={attach,owner,other,binding};
