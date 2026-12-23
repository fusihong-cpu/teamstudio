'use strict';
const fs=require('node:fs'),p=require('node:path'),{isDeepStrictEqual:same}=require('node:util'),{randomUUID}=require('node:crypto');
const {sha,regular,publish}=require('./handoffs'),core=require('./workflow-core.cjs');
const check=v=>{if(!v)throw Error('计划与本机登记不符，或无法确认授权。')};
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const record=x=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const only=(x,keys)=>record(x)&&Object.keys(x).every(k=>keys.includes(k));
const revision=x=>Number.isSafeInteger(x)&&x>=0;
function directory(dest){
 try{fs.mkdirSync(dest,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
 const st=fs.lstatSync(dest);
 check(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(dest)===dest);
 return dest;
}
function reserve(request,scope,kind='local-checklist'){
 const root=process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA;
 check(uuid(request)&&typeof root==='string'&&p.isAbsolute(root));
 const base=directory(p.join(root,'TeamStudioLocal')),folder=directory(p.join(base,'workflow-requests'));
 const file=p.join(folder,request+'.json'),row={request,scope,kind,at:new Date().toISOString()};
 publish(file,row);check(same(regular(file,1024),row));
 return id=>{
   check(uuid(id)&&same(regular(file,1024),row));
   const link={request,scope,id},target=p.join(folder,request+'.job.json');
   publish(target,link);check(same(regular(target,1024),link));
 };
}
function reconstruct(args,read,pattern){
 check(only(args,['request','revision','example','project','input','outline'])&&uuid(args.request)&&revision(args.revision)&&
   typeof args.example==='boolean'&&typeof args.project==='string'&&args.project.length<=80&&!(args.example&&args.project));
 const input=args.input;
 check(only(input,['goal','kind','policy','mode','edits','template'])&&typeof input.goal==='string'&&typeof input.kind==='string'&&
   typeof input.policy==='string'&&typeof input.mode==='string'&&record(input.edits)&&Object.keys(input.edits).length<=32&&
   Buffer.byteLength(JSON.stringify(args))<=96000&&!pattern.test(JSON.stringify(input)));
 for(const [key,row] of Object.entries(input.edits)){
   check(/^[a-z][a-z0-9-]{0,30}$/.test(key)&&only(row,['node','task','resources'])&&
     (row.node===undefined||typeof row.node==='string')&&(row.task===undefined||typeof row.task==='string')&&
     (row.resources===undefined||record(row.resources)));
 }
 const state=read();
 check(state.revision===args.revision);
 const registry=args.example?core.example():{revision:state.revision,nodes:(state.data?.nodes||[]).map(n=>n.id)};
 if(args.project)registry.project=require('./projects').make(args.project,state,pattern).summary;
 const plan=core.generate(input,registry),shape=core.outline(plan);
 check(plan.strategy!=='reconcile'&&same(args.outline,shape)&&Object.keys(input.edits).every(id=>plan.steps.some(s=>s.id===id)));
 return plan;
}
function trial(args,read,pattern){
 const plan=reconstruct(args,read,pattern);
 // Only server-selected offline drivers are callable; the preview's chosen
 // external roles are never passed through as the worker identities.
 const scope=sha([args.request,args.revision,args.project,args.example,args.outline,randomUUID()]);
 const until=Date.now()+5*60*1000;
 const valid=()=>Date.now()<until&&read().revision===args.revision;
 const defaults=require('./settings-core.cjs').settings(read().data?.settings).workflow;
 const work=require('./local-station').compile(plan,scope,valid,defaults);
 const link=reserve(args.request,scope);
 check(valid());
 const {id}=require('./jobs').startJob(work);
 link(id);
 return {id,mode:'rehearsal'};
}
module.exports={trial,reconstruct,reserve};
