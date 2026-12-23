'use strict';
// Confirm real preflight across all selected teams before any adapter receives
// text. Production models, web slots and process launchers are never used.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {setTimeout:pause}=require('node:timers/promises');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-gates-'));
for(const name of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[name]=home;
let network=0,revision=0;
const deny=()=>{network++;throw Error('external effects disallowed')};
global.fetch=require('node:net').Socket.prototype.connect=deny;
for(const k of ['spawn','spawnSync','fork','exec','execSync','execFile','execFileSync'])require('node:child_process')[k]=deny;
const log=[],calls=[],runners=require('../app/server/runners');
runners.subscribed=()=>true;
runners.runNode=async({node,prompt,model,onReply})=>{
 const {role}=JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));calls.push(node);
 const result={model,text:role==='核验'?JSON.stringify({decision:'approve',reason:'仅合成验收'}):'仅合成资料'};
 onReply?.(result);return result;
};
const jobs=require('../app/server/jobs'),api=require('../app/server/index');
const rpc=(name,args)=>api.call({name,arguments:args},true);
const team=(id,nodes,gate=true)=>({name:id,id,goal:'整理本地示例',stages:nodes.map((entry,i)=>{
 const review=gate&&i===nodes.length-1;
 return {name:'阶段'+i,roles:[{name:review?'核验':'执行'+i,model:'fixture',access:'只读',task:'核对步骤',gate:review,...(typeof entry==='string'?{node:entry}:entry)}]};
})});
async function run(label,teams,allow=false){
 const nodes=[...new Set(teams.flatMap(t=>t.stages.flatMap(s=>s.roles.map(r=>r.node))))].map(id=>({id,name:id,models:[],note:''}));
 const result=await rpc('save_studio',{revision,data:{version:1,active:teams[0].id,nodes,teams}});
 assert.equal(result.structuredContent?.revision,++revision,label);
 const before=calls.length,reply=await rpc('run_teams',{revision,task:'仅示例文本',teams:teams.map(t=>t.id)});
 if(allow){
  assert(!reply.isError,reply.content?.[0]?.text);
  for(const {id} of reply.structuredContent.jobs){
   let job;
   for(let i=0;i<300;i++){
    job=jobs.jobStatus({id});if(job.endedAt)break;await pause(15);
   }
   assert.equal(job.status,'succeeded',label);
   const last=job.stages.at(-1).roles[0];
   if(last.gate)assert.equal(last.verdict,'approve');
  }
  assert.equal(calls.length-before,teams.reduce((n,t)=>n+t.stages.length,0));
 }else{
  assert.equal(reply.isError,true,label);
  assert.match(reply.content[0].text,/独立验收|结构化验收/,label);
  assert.equal(calls.length,before,label);
 }
 log.push(label);
}
async function main(){
 const independent=team('approved',['codebuddy','doubao']);
 const repeats=team('repeat',['codebuddy','doubao','codebuddy']);
 await run('同一账号不能自审',[team('same',['codebuddy','codebuddy'])]);
 await run('跨阶段祖先同账号不能自审',[repeats]);
 await run('Codex 两个名称属于同一账号组',[team('profiles',['codex_main','codex_acc1'])]);
 await run('AGY 账号组按保守边界拦截',[team('alias',['agy_acc1','agy_acc3'])]);
 await run('AGY 桌面与 CLI 别名不可互审',[team('desk',['agydesk2','agy_acc1'])]);
 await run('不可用没有独立输入的首岗作结构化验收',[team('first',['codebuddy'])]);
 await run('一队冲突则整组不先发送',[independent,repeats]);
 await run('独立账号仍可验收',[independent],true);
 await run('非验收岗位仍可正常接力',[team('serial',['codebuddy','codebuddy'],false)],true);
 const bridge=team('bridge',[{node:'gemini_web2',model:'gemini-ego'},'codex_acc1']);
 assert(!jobs.independentGates(bridge));log.push('网页默认派单员与订阅同组不可互审');
 bridge.stages[0].roles[0].dispatchNode='doubao';
 assert(jobs.independentGates(bridge));log.push('独立派单员不被误阻');
 assert.throws(()=>jobs.startJob({team:repeats,task:'不准直接略过预检'}),/独立验收/);
 log.push('底层执行也拒绝多阶段自审');
 assert.equal(network,0);
 fs.writeFileSync(p.join(__dirname,'../evidence/ordinary-gates.json'),JSON.stringify({passed:log.length,checks:log,localAdapterCalls:calls.length,external:network},null,2)+'\n');
 console.log(log.length,'PASS, local adapter calls:',calls.length);
}
main().catch(e=>{console.error(e.stack.slice(0,700));process.exitCode=1}).finally(()=>{
 const real=fs.realpathSync.native(home);assert.equal(p.dirname(real),temp);assert.match(p.basename(real),/^ts-gates-[a-zA-Z0-9]{6}$/);
 fs.rmSync(real,{recursive:true,maxRetries:2});
});
