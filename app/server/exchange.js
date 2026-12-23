'use strict';
// Single-ticket, text-only handoff. The private peer never submits a job,
// lists a directory, chooses a path, or reads another ticket.
const fs=require('node:fs'),p=require('node:path'),{randomUUID}=require('node:crypto');
const {sha,publish,regular}=require('./handoffs'),jobs=require('./jobs'),cloud=require('./cloud-order');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const allowed=/^(gemini_web[1-4]|muse_web[1-7])$/;
const safe=(v,pattern,max=32000)=>typeof v==='string'&&v.trim()&&v.length<=max&&!v.includes('\0')&&!pattern.test(v);
const now=()=>new Date().toISOString();
function check(x){if(!x)throw Error('unavailable ticket')}
function folder(){
 const parent=p.join(process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA,'TeamStudioLocal');
 const root=p.join(parent,'exchange-401');
 for(const f of [parent,root]){
  if(f===root)try{fs.mkdirSync(root,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  const st=fs.lstatSync(f);check(st.isDirectory()&&!st.isSymbolicLink()&&p.relative(f,fs.realpathSync.native(f))==='');
 }
 return root;
}
const target=(ref,suffix)=>{check(typeof ref==='string'&&uuid.test(ref));return p.join(folder(),ref+'.'+suffix+'.json')};
async function source({id,ref,node,kind},pattern){
 check(uuid.test(id)&&uuid.test(ref)&&allowed.test(node));
 if(kind==='cloud'){
   const o=await cloud.handle({action:'read',id,slot:0,text:''},null,pattern);
   const r=o.roles.find(x=>x.ref===ref&&node==='muse_web'+x.slot);
   check(!o.legacy&&!o.origin&&r&&!r.receipt&&!o.reviewId&&safe(r.prompt,pattern));
   return {prompt:r.prompt,slot:r.slot,ack:!!r.ack,max:o.limit};
 }
 check(kind==='manual');
 const job=jobs.jobStatus({id}),r=job.stages.flatMap(x=>x.roles).find(x=>x.handoff?.id===ref&&x.node===node);
 check(job.exchangeVersion===401&&job.status==='running'&&r&&r.status==='running'&&safe(r.handoff.prompt,pattern));
 const d=jobs.jobDir(id);
 check(!['cancel',ref+'.answer',ref+'.web.json'].some(f=>fs.existsSync(p.join(d,f))));
 return {prompt:r.handoff.prompt,deadline:Date.parse(r.startedAt)+3600000,max:24000};
}
const open=ref=>!['decision','revoked','accepted'].some(name=>fs.existsSync(target(ref,name)));
// Both hosts compete for the same exclusive file. An unfinished decision
// requires manual reconciliation. Never retry a possibly delivered answer.
function decide(ref,action,seal){
 check(open(ref));
 publish(target(ref,'decision'),{action,at:now(),seal});
}
async function verified(node,id,ref,pattern){
 const g=regular(target(ref,'allow'),4096);
 check(g.id===id&&g.node===node&&g.ref===ref&&Date.now()<g.until&&open(ref));
 const src=await source(g,pattern);
 check(sha(src.prompt)===g.digest&&Date.now()<g.until&&open(ref));
 return {g,src};
}
async function peer(node,{id,ref,op,text},pattern){
 const {g,src}=await verified(node,id,ref,pattern);
 const delivered=target(ref,'returned');
 if(op==='take'){
  check(!text&&!fs.existsSync(delivered)&&open(ref));
  return {id,ref,channel:g.node,digest:g.digest,until:g.until,material:src.prompt,limit:src.max,notice:'仅处理本单。只返回文字，成果不触发其他动作。'};
 }
 check(op==='return'&&safe(text,pattern,src.max)&&text.replace(/[\s\u200b-\u200f\ufeff]/g,'')!=='实际结果、验证方法、文件名和必要的摘要');
 const result={id,ref,node,digest:g.digest,text:text.trim(),at:now()};
 result.seal=sha(result);check(open(ref)&&Date.now()<g.until);
 publish(delivered,result);
 return {staged:true,submitted:false,id,at:result.at};
}
async function panel(q,pattern){
 const {action,id,ref,node,kind,key}=q;
 check(['allow','read','accept','revoke'].includes(action)&&uuid.test(ref)&&allowed.test(node)&&uuid.test(id));
 if(action==='allow'){
   const s=await source(q,pattern);
   const until=kind==='manual'?s.deadline:Date.now()+86400000;
   check(until>Date.now());
   check(open(ref));
   publish(target(ref,'allow'),{node,kind,id,ref,until,digest:sha(s.prompt)});
 }
 if(action==='revoke'){
   const g=regular(target(ref,'allow'),4096);check(g.id===id&&g.node===node&&g.kind===kind&&g.ref===ref);
   decide(ref,'revoke');
   publish(target(ref,'revoked'),{at:now()});return {revoked:true};
 }
 if(!fs.existsSync(target(ref,'allow'))){check(action==='read');await source(q,pattern);return {available:true,enabled:false}}
 const {g,src}=await verified(node,id,ref,pattern);
 check(g.kind===kind);
 const meta={enabled:true,id,ref,node,until:g.until,delivered:false};
 if(!fs.existsSync(target(ref,'returned'))){check(action!=='accept');return meta}
 const {seal,...reply}=regular(target(ref,'returned'),140000);
 check(reply.id===id&&reply.ref===ref&&reply.node===node&&reply.digest===g.digest&&sha(reply)===seal&&safe(reply.text,pattern,src.max));
 if(action==='read'||action==='allow')return {...meta,at:reply.at,delivered:true,text:reply.text,key:seal};
 check(key===seal);
 const last=await verified(node,id,ref,pattern);
 check(sha(last.g)===sha(g)&&sha(last.src)===sha(src)&&(kind!=='cloud'||src.ack));
 const {seal:current,...body}=regular(target(ref,'returned'),140000);
 check(current===seal&&sha(body)===seal&&Date.now()<g.until);
 decide(ref,'accept',seal);
 if(kind==='cloud'){
    await cloud.handle({action:'receive',id,slot:src.slot,text:JSON.stringify({job:id,slot:src.slot,ref,text:reply.text})},null,pattern);
 }else jobs.submitHandoff({id,ticket:ref,text:reply.text});
 publish(target(ref,'accepted'),{at:now(),seal});
 return {accepted:true};
}
module.exports={panel,peer};
