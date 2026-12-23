'use strict';
const {Worker}=require('node:worker_threads'),p=require('node:path');
const {sha}=require('./handoffs'),{makeLease}=require('./role-resources');
const check=v=>{if(!v)throw Error('未能完成本机核对。')};
const model='checklist-v1';
const goal='本机核对岗位输入与交接规则';
const primary=(step,index)=>['review','media-review'].includes(step.role)?'local_check':index%2?'local_edit':'local_prepare';
const required=selection=>Object.keys(selection).sort().map(key=>key+'.'+selection[key]);
const authorizedActions={
 'knowledge.receipt':'签收不等于验收','knowledge.media':'媒体须能解码','knowledge.project':'写回前比对登记指纹',
 'mcp.bridge':'本机桥回应 stdio','skill.evidence':'列出输入、交付、验收',
 'persona.producer':'复查素材授权','persona.planner':'先核对范围与依赖','persona.proofreader':'区分事实与待查'
};
async function processStep(ctx,info){
 const {attempt,signal,input,onReply}=ctx;
 signal.throwIfAborted();
 const lease=makeLease({...info,node:attempt.source,attempt,signal});
 const worker=new Worker(p.join(__dirname,'role-worker.cjs'),{
   workerData:{identity:lease.identity,requested:lease.requested,intake:info.intake,brief:input},
   env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:20,maxYoungGenerationSizeMb:2,stackSizeMb:2}
 });
 let cancel;
 try{
  const result=await new Promise((resolve,reject)=>{
   let busy=false;
   cancel=()=>reject(Error('本机试跑已取消。'));
   signal.addEventListener('abort',cancel,{once:true});
   if(signal.aborted){cancel();return}
   worker.once('error',reject);
   worker.once('exit',()=>reject(Error('本机岗位未给出受托回件。')));
   worker.on('message',async m=>{
     try{
       check(!busy);busy=true;signal.throwIfAborted();
       if(m.type==='get'){
         const selected=await lease.use(m.identity,m.kind,m.id);
         signal.throwIfAborted();
         worker.postMessage(selected);busy=false;return;
       }
       check(m.type==='finish'&&typeof m.text==='string'&&m.text.length<8192);
       const answer={attempt:attempt.id,provider:attempt.source,model,scope:attempt.scope,status:'complete',text:m.text};
       resolve(lease.finish(m.identity,m.receipts,answer));
     }catch(e){reject(e)}
   });
  });
  signal.throwIfAborted();
  check(onReply(result)===true);
  return result;
 }finally{
  lease.revoke();signal.removeEventListener('abort',cancel);await worker.terminate();
 }
}
function independent({text,digest},step,inputs){
 // This check never receives a lease. It approves the local checklist only,
 // not the actual model, media, code, external delivery or writeback.
 try{
   const body=JSON.parse(text),expected=required(step.resources).map(key=>authorizedActions[key]);
   check(sha(text)===digest&&body.kind==='local-checklist'&&body.assignment===sha(step.task)&&body.issued===false&&
    sha(body.checks)===sha(expected)&&body.inputs.length===inputs.length&&body.inputs.every((v,i)=>v===inputs[i]));
   return {digest,decision:'approve'};
 }catch{return {digest,decision:'reject',reason:'mismatched'}}
}
function compile(plan,scope,valid,options={}){
 const map=new Map();
 const waves=Array.from({length:plan.waves},(_,i)=>plan.steps.filter(s=>s.wave===i+1));
 for(const [stage,steps] of waves.entries())steps.forEach((s,i)=>map.set(s.id,[stage,i]));
 const sources=waves.map(steps=>steps.map(s=>s.needs.map(key=>map.get(key))));
 const team={id:'workflow-trial',name:'本机试跑 · '+require('./workflow-core.cjs').kinds[plan.kind],
    goal:'只检查分工、资源与交接，不派发模型、不处理真实文件。',
    stages:waves.map((steps,i)=>({name:'第 '+(i+1)+' 组 · 试跑',roles:steps.map((s,index)=>({
      node:primary(s,index),name:s.title.slice(0,80),access:'仅限本机核对',model,task:s.task
    }))}))};
 const workflow={mode:'rehearsal',scope,sources,bind({stage,index,run,node,scope}){
   const step=waves[stage][index],intake=sources[stage][index],ids=options.fallback===false||node==='local_check'?[node]:[node,'local_backup'];
   const api=require('./jobs'),dir=api.jobDir(run);
   const policy={boundary:'local',scope,capability:'checklist',protocol:'local',model,maxCost:0,priority:ids,
     avoid:['local_supervisor'],require:required(step.resources),maxRetries:options.retries??0,maxCorrections:0,
     bindings:ids.map(id=>({id,model,resource:id,protocol:'local'}))};
   return {policy,valid,candidates:()=>{
     const now=Date.now();
     // Deterministic local checklist seats only. These scores are not telemetry
     // or declarations of availability for the external nodes in the preview.
     return ids.map(id=>({id,model,resource:id,protocol:'local',scope,boundary:'local',capabilities:['checklist'],
       authorized:valid(),expiresAt:now+30000,observedAt:now,health:'ready',quality:70,reliability:100,
       latencyMs:0,cost:0,quota:'local'}));
   },prepare:candidate=>api.localBusy(candidate.id)?{ready:false,reason:'busy'}:
     {ready:true,send:ctx=>processStep(ctx,{run,stage,index,dir,intake,selection:step.resources,authorized:valid})},
   reviewer:{resource:'local_supervisor',check:answer=>{
      const job=api.jobStatus({id:run});
      return independent(answer,step,intake.map(([i,j])=>job.stages[i].roles[j].resultDigest));
   }}};
 }};
 return {team,workflow,task:goal};
}
module.exports={compile,independent};
