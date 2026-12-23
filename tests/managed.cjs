'use strict';
// Actual TeamStudio jobs, stage seals, trace and process restarts. The adapter
// is local and deterministic. No user accounts, model calls or activation.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:pause}=require('node:timers/promises'),{randomUUID}=require('node:crypto');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-managed-'));
for(const name of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[name]=home;
const deny=()=>{throw Error('no external actions in this suite')};
global.fetch=deny;
for(const op of ['exec','execFile','execFileSync','spawn','spawnSync','fork'])require('node:child_process')[op]=deny;
const api=require('../app/server/jobs'),receipts=require('../app/server/handoffs'),guard=require('../app/server/guard');
const {sha}=receipts,runId=()=>randomUUID();
const role=(node,task,gate=false)=>({name:node,node,task,gate,model:'local-v1',access:'只读'});
const team={id:'studio-local',name:'双工位接力',goal:'验证最小交接',stages:[
 {name:'并行工作',roles:[role('local_prepare','仅处理自己的素材'),role('local_edit','仅处理汇总格式')]},
 {name:'独立复核',roles:[role('local_check','核对上游已签收的摘要',true)]}
]};
async function terminal(id){
 let item;
 for(let i=0;i<300;i++){
   item=api.jobStatus({id});
   if(!['running','queued'].includes(item.status))return item;await pause(20);
 }
 throw Error('local test timeout');
}
function build({revise=false,hold=false,fail=false,bad=false,unavailable=false,cancel=false,secret=false,invalidate=false}={}){
 const calls=[],reviews=[],prepared=[],scope=sha(runId()),timeline=[],inputs=[];
 let late,cancelled=false,revoked=false;
 const workflow={mode:'rehearsal',scope,bind({node,model,gate,index,stage,run}){
   const ids=gate?[node]:[node,'local_backup'];
   const policy={scope,boundary:'local',capability:gate?'review':'text',protocol:'local',model,
      maxCost:0,maxRetries:1,maxCorrections:gate?0:1,priority:ids,avoid:['monitor'],targetQuality:75,
      bindings:ids.map(id=>({id,resource:id,model,protocol:'local'}))};
   return {policy,candidates:()=>ids.map(id=>({
     id,resource:id,authorized:true,health:'ready',model,capabilities:[policy.capability],protocol:'local',scope,boundary:'local',
     quality:80,reliability:99,quota:'local',cost:0,latencyMs:1,observedAt:Date.now(),expiresAt:Date.now()+30000})),
     valid:()=>!revoked,prepare:async candidate=>{
       prepared.push(candidate.id);if(invalidate&&candidate.id==='local_prepare')revoked=true;
       if(unavailable&&candidate.id==='local_prepare')return {ready:false,reason:'unavailable'};
       return {ready:true,send:async({input,attempt,correction,onReply})=>{
         const id=candidate.id;
         calls.push(id);timeline.push('enter:'+id);inputs.push({id,data:JSON.parse(input)});
         assert.equal(attempt.source,id);assert.equal(attempt.scope,scope);assert.equal(attempt.model,model);
         if(hold&&id==='local_prepare')throw Error('temporary send status unknown');
         if(cancel&&!cancelled&&id==='local_prepare'){api.cancelJob({id:run});cancelled=true}
         await pause(35);
         const result={attempt:attempt.id,scope:attempt.scope,provider:id,model:bad&&id==='local_edit'?'costly':model,status:'complete',
           text:gate?JSON.stringify({decision:'approve',reason:'已核对两条指纹'}):
             secret?'password=never_transfer_synthetic':(correction?'修正后':'原始')+'只属于'+id+'的受限内容'};
         if(id==='local_prepare')late=()=>onReply(result);
         onReply(result);timeline.push('leave:'+id);return result;
       }};
     },reviewer:{resource:'monitor',check:({text,source,digest,revision})=>{
        reviews.push(source);assert.equal(digest,sha(text));
        if(!gate&&source==='local_prepare'&&(fail||revise&&!revision))return {decision:'repair',reason:'incomplete',digest};
        return {decision:'approve',digest};
     }}};
 }};
 async function go(){
   const {id}=api.startJob({team,task:'仅处理公开摘要',workflow});
   const job=await terminal(id),dir=api.jobDir(id);
   const audit=()=>receipts.inspect(dir,api.jobStatus({id}));
   return {job,dir,audit,trace:audit(),late:()=>late?.(),id};
 }
 return {go,calls,inputs,reviews,prepared,timeline,workflow};
}
(async()=>{
 const rows=[],check=(name,flag)=>{assert.ok(flag,name);rows.push(name)};
 const a=build({revise:true}),ok=await a.go();
 check('真实调度器两工位与独立收件',ok.job.status==='succeeded'&&ok.trace.verified===2&&!ok.trace.missing.length);
 check('并行先开两个独立工位',a.timeline.slice(0,2).every(x=>x.startsWith('enter:')));
 check('自动退修一次、原人修正后才交接',a.calls.join(',')==='local_prepare,local_edit,local_prepare,local_check');
 const final=a.inputs.at(-1).data;
 check('下游只收两份摘要指纹，未获取上游正文',final.accepted.length===2&&final.accepted.every(x=>x.digest.length===64)&&!JSON.stringify(final).includes('受限内容'));
 check('每岗一个监护结果',ok.job.stages.flatMap(s=>s.roles).every(r=>r.monitor.state==='approved'));
 check('时间线有退修与成功依据',ok.trace.rows.some(x=>x.type==='monitor'&&x.message.includes('修正')));
 check('原件可独立核验',receipts.verify(ok.dir,ok.job,0).digest===ok.job.stages[0].receipt.digest);
 check('独立内容岗给出裁决',ok.job.stages[1].roles[0].verdict==='approve');
 const failed=build({fail:true}),denied=await failed.go();
 check('退修仍错时不给下一岗',denied.job.status==='failed'&&!failed.calls.includes('local_check')&&failed.calls.length===3);
 const sub=build({unavailable:true}),switched=await sub.go();
 check('故障时主动改派，实际通道落在回执',switched.job.status==='succeeded'&&!sub.calls.includes('local_prepare')&&sub.calls.includes('local_backup')&&switched.job.stages[0].roles[0].monitor.provider==='local_backup');
 const unknown=build({hold:true}),stopped=await unknown.go();
 check('送达不明冻结',stopped.job.status==='failed'&&stopped.trace.reconciliation.some(r=>r.hold));
 check('不重放、不继续后序',!unknown.calls.some(v=>['local_backup','local_check'].includes(v)));
 const bad=build({bad:true}),blocked=await bad.go();
 check('型号不匹配停止且不能升档',blocked.job.status==='failed'&&!bad.calls.includes('local_check'));
 const sec=build({secret:true}),redacted=await sec.go();
 check('凭据不作成果、不传复核',redacted.job.status==='failed'&&!sec.reviews.length&&!JSON.stringify(redacted.job).includes('never_transfer'));
 const cancel=build({cancel:true}),can=await cancel.go();await pause(70);can.late();
 check('取消后不得复活下游',can.job.status==='cancelled'&&!cancel.calls.includes('local_check'));
 const rev=build({invalidate:true}),stale=await rev.go();
 check('排队后授权撤销不发送',stale.job.status==='failed'&&!rev.calls.includes('local_prepare'));
 const c=build(),first=await c.go(),second=await c.go();
 check('再次使用相同模板生成独立工单',first.job.id!==second.job.id&&first.job.stages[0].receipt.digest!==second.job.stages[0].receipt.digest&&second.job.status==='succeeded');
 const altered=p.join(ok.dir,'guard-0-0','000.json'),orig=JSON.parse(fs.readFileSync(altered,'utf8'));
 fs.writeFileSync(altered,JSON.stringify({...orig,scope:sha('tampered')}));
 check('落盘凭证损坏后不得显示全部核对',ok.audit().verified<2&&ok.audit().missing.length>0);
 assert.throws(()=>api.startJob({team,task:'无工作流的直接调用'}));
 check('本机角色不可从原运行入口绕过监护',true);
 const doc={passed:rows.length,checks:rows,synthetic:true,externalRequests:0,trace:switched.trace.rows.filter(x=>x.type==='monitor').map(x=>x.message),
  hashes:Object.fromEntries(['guard.js','guard-ledger.js','managed.js','handoffs.js','jobs.js'].map(f=>[f,sha(fs.readFileSync(p.join(__dirname,'../app/server',f),'utf8'))]))};
 fs.writeFileSync(p.join(__dirname,'../evidence/managed.json'),JSON.stringify(doc,null,2));
 console.log('PASS',rows.length,'integrated guarded jobs');
})().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,640))}).finally(async()=>{
 await pause(100);
 assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^ts-managed-[A-Za-z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
