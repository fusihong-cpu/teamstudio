'use strict';
// A scheduled run is a fresh managed text job, never a trial, RPC replay or
// desktop gesture. Public team_status gets proofs, not the local text or model.
const path=require('node:path');
const {sha,regular,publish,inspect}=require('./handoffs');
const core=require('./workflow-core.cjs'),adapter=require('./local-model'),jobs=require('./jobs');
const node='local_ollama',model='pinned-text-v1',supervisor='local_text_receipt';
const validHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const check=v=>{if(!v)throw Error('未能核实本机文本工作流。')};
const clean=(s,limit)=>typeof s==='string'&&s.trim().length>0&&s===s.trim()&&s.length<=limit&&
 !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s)&&!require('./projects').sensitiveData(s,require('./index').credentialText);
function supported(t){
 return t.kind==='general'&&['auto','sequence'].includes(t.mode)&&t.slots.length<=3&&
   t.slots.every(s=>s.role==='text'&&s.prefer==='auto'&&!Object.keys(s.resources).length);
}
function resolve(state,name,goal){
 const t=core.templates(state.data?.workflowTemplates||[]).find(v=>v.name===name);
 check(t&&supported(t)&&clean(goal,800));
 const plan=core.generate({goal,template:t,policy:'local',edits:{}},{nodes:[]});
 // Approval explicitly binds every auto slot to the single local text engine.
 // No external fallback, hidden step, self-review, file write or role resource.
 check(plan.steps.length===t.slots.length&&plan.steps.every((s,i)=>
   t.slots[i].id===s.id&&s.role==='text'&&!s.writes.length&&!s.external&&!Object.keys(s.resources).length&&
   sha([...s.needs].sort())===sha([...t.slots[i].needs].sort())));
 const steps=plan.steps.map((s,i)=>{
   const parents=s.needs.map(v=>plan.steps.findIndex(s=>s.id===v));
   check(parents.every(v=>v>=0&&v<i)&&clean(s.task,800));
   return {task:s.task,parents};
 });
 const {local}=require('./settings-core.cjs').settings(state.data.settings);
 return {steps,local,templateHash:sha(t),flow:sha(['scheduled-text-v1',steps])};
}
function proofFile(dir,scope,i){
 check(validHash(scope)&&Number.isInteger(i)&&i>=0&&i<3);
 return path.join(dir,scope+'-'+i+'.result.json');
}
const marker=o=>'本机文本回执 · SHA256 '+sha(o);
function text(dir,scope,stage,run,receipt){
 const data=regular(proofFile(dir,scope,stage),16384);
 check(data.scope===scope&&data.run===run&&data.stage===stage&&clean(data.text,2000)&&marker(data)===receipt);
 return data.text;
}
function compile({dir,scope,steps,local,pin,authorized,commit}){
 const stages=steps.map((s,i)=>({name:'第 '+(i+1)+' 步',roles:[{node,model,name:'本机文本',
   task:'只按本次本机许可处理文本 · '+sha([scope,i,s]),access:'文本输入 · 不调用工具'}]}));
 const sources=steps.map(s=>[s.parents.map(p=>[p,0])]);
 const team={id:'scheduled-text',name:'定时 · 本机文本',goal:'仅按本次授权生成文本。原文请在定时页查看。',stages};
 const workflow={mode:'granted',scope,sources,bind({stage,index,run}){
   check(index===0);
   const step=steps[stage],valid=()=>authorized(run,stage);
   const policy={scope,boundary:'local',protocol:'local',capability:'text',model,maxAgeMs:15000,
     targetQuality:0,maxCost:0,maxRetries:0,maxCorrections:0,priority:[node],avoid:[supervisor],
     bindings:[{id:node,resource:node,model,protocol:'local'}]};
   return {policy,valid,candidates:async signal=>{
     const started=Date.now();
     if(!valid()||await adapter.identify(local,valid,signal)!==pin||!valid())return [];
     const observedAt=Date.now();
     // There is no comparative score or usage estimate: one eligible local
     // model. No provider account alias, model key or personal label in the log.
     return [{id:node,resource:node,model,protocol:'local',scope,boundary:'local',authorized:true,
       capabilities:['text'],health:'ready',cost:0,quota:'local',quality:0,reliability:0,
       observedAt,expiresAt:observedAt+15000,latencyMs:observedAt-started}];
   },prepare:()=>({ready:true,send:async({attempt,signal,onReply})=>{
     // Every step runs on the very same approved artifact. Accept data only
     // from the explicitly listed parents of this occurrence, with receipts.
     const previous=step.parents.map(parent=>{
       const job=jobs.jobStatus({id:run}),r=job.stages[parent].roles[0];
       check(job.workflow.scope===scope&&r.status==='succeeded'&&r.monitor.state==='approved');
       require('./handoffs').verify(jobs.jobDir(run),job,parent);
       return text(dir,scope,parent,run,r.text);
     });
     const brief=JSON.stringify({task:step.task,previous});
     // Pin again after the cross-process queue. commit() serializes the
     // transition to POST with pause/revoke; no lock is held over network I/O.
     const output=await commit(run,stage,signal,()=>adapter.generate(local,brief,signal));
     check(!signal.aborted&&clean(output,2000));
     const data={scope,run,stage,text:output},receipt=marker(data);
     publish(proofFile(dir,scope,stage),data);
     check(text(dir,scope,stage,run,receipt)===output);
     const value={attempt:attempt.id,provider:node,model,scope,status:'complete',text:receipt};
     check(onReply(value)===true);
     return value;
   }}),reviewer:{resource:supervisor,check:a=>{
      check(sha(a.text)===a.digest&&text(dir,scope,stage,run,a.text));
      return {digest:a.digest,decision:'approve'};
   }}};
 }};
 return {team,workflow,task:'按已批准的本机流程生成文本。仅核实回件与存储完整性，不代替内容审阅。'};
}
// The immutable link cannot itself prove completion. On each read verify
// the original run, controller, stage seals and stored result bytes.
function receipt(dir,last,include=false){
 if(!last)return null;
 const {at,kind}=last;
 if(kind!=='attempt')return {at,state:kind};
 const {scope,count}=last;
 let linked=null;
 try{
   check(validHash(scope)&&Number.isInteger(count)&&count>0&&count<=3);
   const claim=regular(path.join(dir,scope+'.claim.json'),2048);
   check(sha(claim)===sha(last));
   const link=regular(path.join(dir,scope+'.job.json'),1024);
   check(link.scope===scope&&link.claim===sha(claim)&&typeof link.id==='string');
   const job=jobs.jobStatus({id:link.id});
   check(job.id===link.id&&job.teamId==='scheduled-text'&&job.workflow?.scope===scope&&job.workflow.mode==='granted'&&
      !job.parent&&job.stages.length===count&&
      job.stages.every(s=>s.roles.length===1&&s.roles[0].node===node&&s.roles[0].model===model&&!s.roles[0].carried));
   const info={at,id:job.id};
   linked=info;
   check(!job.persistenceError&&!job.ownerExited&&!job.startupFailure);
   if(['queued','running'].includes(job.status))return {...info,state:'running'};
   const audit=inspect(jobs.jobDir(job.id),job);
   check(audit.id===job.id&&audit.format===4&&!audit.continuation&&!audit.reconciliation.length&&!audit.missing.length);
   if(['failed','blocked','cancelled'].includes(job.status))return {...info,state:'failed'};
   check(job.status==='succeeded'&&audit.verified===count&&audit.accepted===count);
   const outputs=job.stages.map((s,i)=>{
     const r=s.roles[0];
     check(s.status==='succeeded'&&r.status==='succeeded'&&r.monitor?.state==='approved'&&r.monitor.provider===node);
     return text(dir,scope,i,job.id,r.text);
   });
   return {...info,state:'complete',...(include?{outputs}:{})};
 }catch{return {...(linked||{at}),state:'unknown'}}
}
module.exports={supported,resolve,compile,receipt};
