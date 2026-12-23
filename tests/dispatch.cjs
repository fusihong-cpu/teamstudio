'use strict';
// Real grant, scheduler, journal, independent gate and project publisher.
// Synthetic providers only. Deny child-process and network access.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto'),{setTimeout:pause}=require('node:timers/promises');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'dispatch-test-'));
for(const k of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[k]=home;
const denied=()=>{throw Error('network or subprocess not allowed')};
global.fetch=denied;require('node:net').Socket.prototype.connect=denied;
for(const op of ['exec','spawn','execFile','spawnSync','execFileSync'])require('node:child_process')[op]=denied;
const cli=require('../app/server/runners'),calls=[],checks=[],offline=new Set();
let active=0,max=0,behavior='ok';
cli.subscribed=()=>true;cli.available=node=>!offline.has(node);
cli.runNode=async opts=>{
 const {node,model,prompt,onReply}=opts;
 calls.push({node,model,prompt,effort:opts.effort});max=Math.max(max,++active);
 await pause(18);active--;
 if(behavior==='timeout')throw Error('fake failure after send');
 const review=node.startsWith('codex');
 let text=review?JSON.stringify({decision:behavior==='reject'?'reject':'approve',reason:'结构及两份交付已核对'}):'合成回件-'+node;
 if(behavior==='badgate'&&review)text='通过';
 if(behavior==='long')text='大'.repeat(2401);
 if(behavior==='private')text='password'+'=placeholder-test';
 if(behavior==='project'&&!review)text='module.exports=()=>'+(node==='codebuddy'?1:2);
 const out={provider:behavior==='spoof'?'other':node,model:behavior==='model'?'wrong':model,text};
 if(behavior!=='noreply')onReply?.(out);
 return out;
};
const {create}=require('../app/server/dispatch'),runtime=require('../app/server/index');
const core=require('../app/server/workflow-core.cjs'),jobs=require('../app/server/jobs'),receipts=require('../app/server/handoffs');
const state={revision:2,data:{teams:[],nodes:['codebuddy','doubao','codex_main','codex_acc1','relay'].map(id=>({id,models:['catalog-v1']}))}};
const service=()=>create(()=>structuredClone(state),runtime.credentialText);
const grant=service(),take=(g,k)=>g.panel({action:'start',request:k.request,token:k.token,approved:true});
const preview=(v,g=grant)=>g.panel({action:'preview',input:v});
function build(goal='分别写天气摘要、写列车提示',mode='review',edits={},project=null){
 const input={goal,mode,kind:project?'code':'general',policy:'review',edits};
 const outline=core.outline(core.generate(input,{nodes:state.data.nodes.map(n=>n.id),revision:state.revision,project}));
 const choices=project?{}:Object.fromEntries(outline.steps.map(r=>[r.id,{model:r.role==='review'?'catalog-v1':'',effort:r.role==='review'?'low':'',backup:''}]));
 return {draft:{input,request:randomUUID(),revision:state.revision,project:project?.id||'',example:false,outline},choices,projectSeal:project?.confirmation||''};
}
function ok(name,test){assert(test,name);checks.push(name)}
async function refuse(name,fn){
 const before=calls.length;await assert.rejects(fn);ok(name,calls.length===before);
}
async function done({id}){
 for(let i=0;i<400;i++){
   const j=jobs.jobStatus({id});
   if(!['queued','running'].includes(j.status))return {j,t:receipts.inspect(jobs.jobDir(id),j)};
   await pause(20);
 }
 throw Error('deadline');
}
const execute=async v=>done(await take(grant,await preview(v)));
(async()=>{
 const user=cli.buddyInput('天气\n文案');ok('one framed message only',user.split('\n').length===2&&JSON.parse(user).message.content==='天气\n文案');
 const rec=JSON.stringify({type:'result',subtype:'success',is_error:false,result:'实单回件'});
 ok('ignore intermediate output',cli.buddyResult('{"type":"assistant","result":"draft"}\n'+rec)==='实单回件');
 for(const [key,bad] of Object.entries({duplicate:rec+'\n'+rec,cut:rec.slice(0,-2),missing:'',failed:rec.replace('false','true'),partial:rec.replace('success','partial')})){
    assert.throws(()=>cli.buddyResult(bad));checks.push('buddy refused '+key)
 }
 const x=build(undefined,'review',{task1:{resources:{persona:'planner',knowledge:'receipt',skill:'evidence'}}});
 const k=await preview(x);
 ok('preview has the three pinned excerpts',k.summary.rows[0].notes.length===3&&!calls.length);
 ok('no file reservation or dispatch from preview',!fs.existsSync(p.join(home,'TeamStudioLocal','workflow-requests')));
 await refuse('other window refused',()=>take(service(),k));
 await refuse('no approval refused',()=>grant.panel({action:'start',request:k.request,token:k.token,approved:false}));
 await refuse('standalone only',async()=>assert(!(await runtime.call({name:'workflow_dispatch',arguments:{}},false)).isError));
 const two=service(),alt=await preview(x,two);
 const first=await take(grant,k);
 await refuse('same ticket refused',()=>take(grant,k));
 await refuse('same request refused across owner processes',()=>take(two,alt));
 const {j,t}=await done(first);
 if(j.status!=='succeeded')console.log(j.stages.flatMap(s=>s.roles.map(r=>[r.node,r.status,r.reason,r.monitor?.reason])));
 ok('three confirmed outputs in two waves',j.status==='succeeded'&&calls.length===3&&t.verified===2&&t.accepted===3&&!t.missing.length);
 ok('parallel producer overlap',max===2);
 ok('parallel siblings do not receive each other’s task',!calls[0].prompt.includes('列车提示')&&!calls[1].prompt.includes('天气摘要'));
 ok('only the designated recipient gets the excerpts',calls[0].prompt.includes('签收只证明')&&!calls[1].prompt.includes('签收只证明'));
 ok('review receives both actual results',calls[2].prompt.includes('合成回件-codebuddy')&&calls[2].prompt.includes('合成回件-doubao'));
 ok('model and reasoning effort preserved',calls[2].model==='catalog-v1'&&calls[2].effort==='low');
 ok('independent structured gate',j.stages[1].roles[0].verdict==='approve');
 const wrong=structuredClone(j);wrong.stages[1].roles[0].reviewJSON='{}';
 assert.throws(()=>receipts.verify(jobs.jobDir(j.id),wrong,1));checks.push('gate evidence is verified');
 for(const [name,edit] of [
   ['example',x=>x.draft.example=true],['outline tampering',x=>x.draft.outline.goal='other'],
   ['revision',x=>x.draft.revision++],['unknown model',x=>x.choices.task1.model='unlisted'],
   ['unknown field',x=>x.allowPaid=true],['unapproved provider',x=>x.choices.task1.backup='relay'],
   ['same family',x=>x.choices.review.backup='codex_acc1'],['gate backup is writer',x=>x.choices.review.backup='doubao'],
   ['producer backup is reviewer',x=>x.choices.task1.backup='codex_main'],['unregistered effort',x=>x.choices.task1.effort='max']
 ]){const v=build();edit(v);await refuse(name,()=>preview(v))}
 await refuse('local-only draft',()=>preview(build('仅限本机整理','auto')));
 await refuse('MCP grant not exported',()=>preview(build('写文案','auto',{task1:{resources:{mcp:'bridge'}}})));
 const drift=await preview(build());state.data.nodes[0].models.push('added');
 await refuse('same revision different data',()=>take(grant,drift));state.data.nodes[0].models.pop();
 const expire=await preview(build()),clock=Date.now;
 try{Date.now=()=>expire.until;await refuse('expired ticket',()=>take(grant,expire))}finally{Date.now=clock}
 const old=await preview(build());grant.close();await refuse('closed window',()=>take(grant,old));
 const seq=await execute(build('写一句话然后缩成标题','sequence'));
 ok('only declared dependency is passed',seq.j.status==='succeeded'&&calls.at(-1).prompt.includes('合成回件-codebuddy'));
 let v=build('写一行','auto');v.choices.task1.backup='doubao';offline.add('codebuddy');
 const replaced=await execute(v);offline.clear();
 ok('explicit alternate before any send',replaced.j.status==='succeeded'&&replaced.j.stages[0].roles[0].monitor.provider==='doubao');
 for(behavior of ['timeout','spoof','model','noreply','long','private']){
   const count=calls.length;v=build('写一句话然后缩成标题','sequence');v.choices.task1.backup='doubao';
   const result=await execute(v);
   ok('no reissue after '+behavior,result.j.status==='failed'&&result.j.stages[1].status==='blocked'&&calls.length===count+1);
   if(behavior==='timeout')ok('unclear delivery is held',result.t.reconciliation.some(r=>r.hold));
 }
 for(behavior of ['reject','badgate'])ok('no acceptance on '+behavior,(await execute(build())).j.status==='failed');
 behavior='project';
 const root=p.join(home,'fixture');fs.mkdirSync(root);
 const member=(id,node,gate=false)=>({id,node,model:'',task:'核对本文件',access:'只读',gate,name:id});
 const team={id:'receipt-dev',name:'样例开发',goal:'核对项目',stages:[
    {name:'开发',roles:[member('left','codebuddy'),member('right','doubao')]},
    {name:'复核',roles:[member('audit','codex_main',true)]}]};
 state.data.teams=[team];
 const item={id:'receipt01',name:'开发验收',root,teamId:team.id,
   files:['left','right'].map(n=>({path:n+'.js',spec:'定义模块',roleId:n})),
   tests:[{name:'相加',code:'return mods["left.js"]()+mods["right.js"]()',expected:3}]};
 fs.writeFileSync(p.join(home,'TeamStudioLocal','projects.json'),JSON.stringify([item]));
 for(const f of item.files)fs.writeFileSync(p.join(root,f.path),'module.exports=()=>0');
 const draft=()=>build('修改两个函数','auto',{},require('../app/server/projects').make(item.id,state,runtime.credentialText).summary);
 const oldProject=await preview(draft());fs.writeFileSync(p.join(root,'left.js'),'module.exports=()=>4');
 await refuse('project changed after preview',()=>take(grant,oldProject));
 const invalid=draft();invalid.projectSeal='a'.repeat(64);await refuse('stale project enrollment',()=>preview(invalid));
 const accepted=await execute(draft());
 ok('registered project wrote exactly the two candidates',accepted.j.project.published&&accepted.t.verified===2&&
    item.files.every((f,i)=>fs.readFileSync(p.join(root,f.path),'utf8').trim()==='module.exports=()=>'+(i+1)));
 ok('real QuickJS checks and backups',accepted.j.project.checks[0].status==='succeeded'&&accepted.j.project.recovery.length===2);
 const report={scope:'Temporary files and synthetic adapters only',network:0,external:0,passed:checks.length,checks};
 fs.writeFileSync(p.join(__dirname,'../evidence/dispatch.json'),JSON.stringify(report,null,2));
 console.log('PASS dispatch',checks.length);
})().catch(err=>{process.exitCode=1;console.error(err.stack.slice(0,750))}).finally(async()=>{
 await pause(100);
 assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^dispatch-test-[a-zA-Z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
