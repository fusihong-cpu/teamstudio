'use strict';
// No model, subscription or existing project is consulted. The real host
// validates CommonJS in QuickJS and applies or restores synthetic files.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path');
const assert=require('node:assert/strict'),{setTimeout:wait}=require('node:timers/promises');
const {createHash,randomUUID}=require('node:crypto');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-proj-'));
for(const name of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[name]=home;
const storage=p.join(home,'TeamStudioLocal'),root=p.join(home,'单据 示例');
fs.mkdirSync(storage);fs.mkdirSync(root);
let attempts=0;
const deny=()=>{attempts++;throw Error('service not available during isolated checks')};
global.fetch=deny;
for(const op of ['exec','execFile','execFileSync','spawn','spawnSync','fork'])require('node:child_process')[op]=deny;
for(const name of ['http','https','net','tls'])for(const op of ['connect','request','get','createConnection'])
 if(typeof require('node:'+name)[op]==='function')require('node:'+name)[op]=deny;
const runners=require('../app/server/runners');
runners.runNode=deny;runners.subscribed=()=>true; // only for the synthetic identity-conflict check
const api=require('../app/server/jobs'),receipts=require('../app/server/handoffs'),projects=require('../app/server/projects');
const {credentialText}=require('../app/server/index'),{sha}=receipts;
const data=d=>fs.readFileSync(d,'utf8'),file=n=>p.join(root,n),hash=b=>createHash('sha256').update(b).digest('hex');
const names=['stage.js','next.js'],old=["module.exports = () => '待分级';\n","module.exports = () => '待提示';\n"];
const source=names.map(n=>data(p.join(__dirname,'../examples/receipt-project',n)));
const paths=names.map(file),read=()=>paths.map(data);
const saved={stored:true},taken={...saved,taken:true},reply={...taken,reply:true};
const rows=[
 ['留存',saved,'本机已保存','核对本机接单'],
 ['未回',taken,'送达待核','仅对账，不重发'],
 ['回件',reply,'回件待验','核对原件并复核'],
 ['退修',{...reply,review:'reject'},'复核退回','按退回意见修订'],
 ['验收',{...reply,review:'approve'},'验收通过','核对落盘结果'],
 ['迟到',{...reply,review:'approve',cancelled:true},'已取消','保持取消'],
 ['冲突',{...reply,conflict:true},'记录待核','核对原始记录'],
 ['无据',{review:'approve'},'未落盘','核对保存'],
 ['无效',null,'记录待核','核对原始记录']
];
const item={id:'receipt01',name:'本机交付',root,teamId:'receipt-dev',
 files:[{path:names[1],spec:'按状态生成一句动作提示',roleId:'guide'},{path:names[0],spec:'对签收记录分类',roleId:'status'}],
 tests:rows.map(([name,v,status,next])=>({name,code:'const s=mods["stage.js"]('+JSON.stringify(v)+');return [s,mods["next.js"](s)]',expected:[status,next]}))};
const register=(x=item)=>fs.writeFileSync(p.join(storage,'projects.json'),JSON.stringify([x]));
const role=(id,node,gate=false)=>({id,node,name:id,model:'offline-v1',task:'只核对已登记的合成材料',access:gate?'只读':'隔离副本可写',gate});
const team={id:item.teamId,name:'双文件开发与复核',goal:'交付签收进度和下一步建议',stages:[
 {name:'并行开发',roles:[role('status','codebuddy'),role('guide','doubao')]},
 {name:'独立复核',roles:[role('check','agy_acc3',true)]}]};
const make=t=>projects.make(item.id,{data:{teams:[t]},revision:1},credentialText);
const checks=[],logs={};
const check=(name,ok)=>{assert.ok(ok,name);checks.push(name)};
const edit='// 独立编辑，请保留\n';
const link=fs.linkSync;
async function terminal(id){
 for(let i=0;i<1000;i++){
   const job=api.jobStatus({id});
   if(!['running','queued'].includes(job.status))return job;
   await wait(25);
 }
 throw Error('test not complete');
}
async function run(test){
 paths.forEach((f,i)=>fs.writeFileSync(f,old[i]));register();
 let active=0,peak=0,edited=false;
 const plan=make(team),calls=[],inputs=[],errors=[];
 plan.currentTeam=()=>team;
 const scope=sha([randomUUID(),plan.summary.confirmation]);
 const workflow={mode:'rehearsal',scope,bind({node,model,index,stage,run}){
   const resource=test==='shared-review'&&stage===1?'codebuddy':node;
   const boundary='project-copy',protocol='local';
   const policy={scope,boundary,protocol,capability:stage?'review':'write',model,maxCost:0,maxRetries:2,maxCorrections:0,
     priority:[node],bindings:[{id:node,resource,model,protocol}],avoid:['monitor']};
   return {policy,candidates:()=>[{id:node,model,resource,protocol,scope,boundary,quality:80,reliability:99,authorized:true,
     health:'ready',capabilities:[policy.capability],quota:'local',cost:0,latencyMs:1,observedAt:Date.now(),expiresAt:Date.now()+60000}],
     prepare:async()=>({ready:true,send:async({input,attempt,onReply})=>{
       calls.push(node);active++;peak=Math.max(active,peak);
       try{
         const body=JSON.parse(input.split('\n').at(-1));inputs.push(body);
         let text=source[index];
         if(stage===0){
           assert.equal(names[index],body.file);assert.equal(body.source,old[index]);
           assert.equal(input.includes(old[1-index].trim()),false);
           assert.equal(input.includes(root),false);assert.equal(Object.hasOwn(body,'files'),false);
           if(!index&&test==='bad-output')text='module.exports = () => "失配";\n';
           if(!index&&test==='unknown')throw Error('delivery unknown');
           await wait(45);
         }else{
           assert.deepEqual(body.files.map(f=>f.source),source);
           assert.equal(body.checks.length,9);
           assert.ok(body.checks.every(c=>c.status==='succeeded'));
           assert.deepEqual(read(),old);
           assert.ok(!body.files.some(f=>Object.hasOwn(f,'before')));
           if(test==='conflict')fs.writeFileSync(paths[1],edit);
           if(test==='revoked')register({...item,teamId:'revoked'});
           text=JSON.stringify({decision:test==='reject'?'reject':'approve',reason:'检查完两份合成候选与九条断言'});
         }
         const value={attempt:attempt.id,scope:attempt.scope,provider:node,status:'complete',
           model:test==='model'&&stage===0&&!index?'different':model,text};
         onReply(value);return value;
       }catch(e){if(e.message!=='delivery unknown')errors.push(e);throw e}finally{active--}
     }}),
     reviewer:{resource:'monitor',check:({digest,text})=>({digest,decision:digest===sha(text)?'approve':'reject'})}};
 }};
 if(test==='race'){
   fs.linkSync=(a,b,...rest)=>{
     const value=link(a,b,...rest);
     // Write exactly one other file, under this test's own fresh directory.
     if(b===paths[0]&&!edited){edited=true;fs.writeFileSync(paths[1],edit)}
     return value;
   };
 }
 let id,job;
 try{
   id=api.startJob({team,task:'从两份受限合成文件生成签收状态和动作建议',plan,workflow}).id;
   job=await terminal(id);
 }finally{fs.linkSync=link}
 if(errors.length)throw errors[0];
 const audit=receipts.inspect(api.jobDir(id),job);
 const result=read();
 logs[test]={status:job.status,checks:job.project?.checks.filter(c=>c.status==='succeeded').length,
  published:job.project?.published,rollback:job.project?.rollback,attempts:calls.length,peak,accepted:audit.accepted,verified:audit.verified,
  hold:audit.reconciliation.some(x=>x.hold),digests:result.map(hash)};
 if(test==='success'&&job.status!=='succeeded')console.error(JSON.stringify({reason:job.reason,
  project:job.project?.reason,roles:job.stages.flatMap(s=>s.roles.map(r=>[r.node,r.status,r.reason,r.monitor?.reason]))}));
 return {job,calls,peak,inputs,audit,result,edited};
}
(async()=>{
 const pass=await run('success');
 check('实际项目事务在独立目录写回两份文件',pass.job.status==='succeeded'&&pass.job.project.published);
 check('并行开发、独立复核，没有额外调用',pass.peak===2&&pass.calls.length===3&&pass.calls.at(-1)==='agy_acc3');
 check('两岗各自只读获派文件，复核岗收到两份候选和九条结果',pass.inputs.length===3&&pass.inputs[2].checks.length===9);
 check('QuickJS 九条模块组合行为均通过',pass.job.project.checks.every(c=>c.status==='succeeded'));
 check('发布内容逐字节一致',pass.result.every((b,i)=>b===source[i]));
 check('两份原件均有完整回退证据',pass.job.project.recovery.length===2&&pass.job.project.recovery.every((r,i)=>data(r.backup)===old[i]));
 check('每岗有签收，两阶段印章和三份监护记录均可重读',pass.audit.accepted===3&&pass.audit.verified===2&&!pass.audit.missing.length);
 check('无送达待确认或自动补发',pass.audit.reconciliation.length===0);
 for(const test of ['bad-output','reject','model','unknown','revoked','conflict','race','shared-review']){
   const r=await run(test),changed=['conflict','race'].includes(test);
   check(test+'：未提交任何候选',r.job.status==='failed'&&!r.job.project.published&&r.result[0]===old[0]&&r.result[1]===(changed?edit:old[1]));
   if(['bad-output','model','unknown','shared-review'].includes(test))check(test+'：禁止进入独立复核',!r.calls.includes('agy_acc3'));
   if(['unknown','model'].includes(test))check(test+'：按原尝试对账且不重放',r.calls.filter(n=>n==='codebuddy').length===1&&r.audit.reconciliation.some(e=>e.hold));
   if(test==='race')check('第二文件冲突，第一份原样恢复，未覆盖独立编辑',r.edited&&r.job.project.rollback&&!r.job.project.rollbackFailed);
 }
 const same=structuredClone(team);same.stages[0].roles[0].node='codex_main';same.stages[1].roles[0].node='codex_acc1';
 register();check('同一订阅组的两个配置不能互相复核',!projects.list({revision:1,data:{teams:[same]}},credentialText)[0].ready);
 check('无服务、进程或外部调用',attempts===0);
 const evidence={synthetic:true,adapters:'in-process fixtures',actualHost:true,externalRequests:0,passed:checks.length,checks,logs,
  hashes:Object.fromEntries(['jobs.js','managed.js','guard.js','projects.js','handoffs.js','vendor/quick-check.cjs'].map(f=>[f,hash(fs.readFileSync(p.join(__dirname,'../app/server',f)))]))};
 fs.writeFileSync(p.join(__dirname,'../evidence/project-guard.json'),JSON.stringify(evidence,null,2)+'\n');
 console.log('PASS',checks.length,'guarded project assertions;',Object.keys(logs).length,'isolated transactions');
})().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,510));console.error(JSON.stringify(logs).slice(-420))}).finally(async()=>{
 await wait(120);assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);
 assert.match(p.basename(home),/^ts-proj-[a-zA-Z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
