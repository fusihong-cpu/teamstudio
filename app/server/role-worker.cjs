'use strict';
// Fixed, deterministic checklist worker. It has no code loader for plans, no
// commands from the user and no model/network calls. A worker is not a sandbox.
const {parentPort:port,workerData:data}=require('node:worker_threads');
const {createHash}=require('node:crypto');
const sha=s=>createHash('sha256').update(typeof s==='string'?s:JSON.stringify(s)).digest('hex');
const check=v=>{if(!v)throw Error('invalid local checklist')};
const {identity,requested,intake,brief}=data,queue=[...requested];
const receipts=[],notes=[];
const fields=JSON.parse(brief);
check(fields.goal==='本机核对岗位输入与交接规则'&&typeof fields.assignment==='string'&&fields.assignment.trim()&&
  fields.accepted.length===intake.length&&fields.accepted.every((x,i)=>x.stage===intake[i][0]&&x.index===intake[i][1]&&
    /^[0-9a-f]{64}$/.test(x.digest)));
const consumed={
  knowledge:{receipt:['签收只证明','签收不等于验收'],project:['保留原指纹','写回前比对登记指纹'],media:['可解码性','媒体须能解码']},
  persona:{producer:['素材授权','复查素材授权'],planner:['输入范围','先核对范围与依赖'],proofreader:['证据','区分事实与待查']},
  mcp:{bridge:['stdio','本机桥回应 stdio']},
  skill:{evidence:['输入、交付、验收','列出输入、交付、验收']}
};
function next(){
 if(queue.length){
   const {kind,id}=queue[0];
   port.postMessage({type:'get',identity,kind,id});
   return;
 }
 const result={kind:'local-checklist',assignment:sha(fields.assignment),inputs:fields.accepted.map(x=>x.digest),
    checks:notes,issued:false};
 port.postMessage({type:'finish',identity,receipts,text:JSON.stringify(result)});
 port.close();
}
port.on('message',reply=>{
 const {kind,id}=queue.shift(),{content}=reply;
 check(reply.kind===kind&&reply.id===id&&typeof content==='string'&&content.length>0&&content.length<500);
 const [term,action]=consumed[kind][id];
 check(content.includes(term));notes.push(action);
 receipts.push(sha([identity,kind,id,sha(content)]));
 next();
});
next();
