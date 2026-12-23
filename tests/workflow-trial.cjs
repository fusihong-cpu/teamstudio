'use strict';
// Original App RPC, actual worker threads, receipt store and isolated stdio.
// No real providers, outside file paths, media generation or model calls.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {setTimeout:pause}=require('node:timers/promises');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-flow-'));
for(const key of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[key]=home;
const rejectNetwork=()=>{throw Error('unexpected network')};
global.fetch=rejectNetwork;require('node:http').request=rejectNetwork;require('node:https').request=rejectNetwork;
const native=require('node:child_process'),execFile=native.execFile;let localCalls=0;
native.execFile=(program,args,opts,fn)=>{
 assert.equal(program,process.execPath);assert.equal(args[1],p.resolve(__dirname,'../app/server/index.js'));
 assert.ok(opts.cwd.startsWith(home+p.sep));assert.equal(opts.env.LOCALAPPDATA,opts.cwd);
 assert.equal(opts.env.STUDIO_STORAGE_ROOT,opts.cwd);assert.equal(opts.shell,false);
 localCalls++;return execFile(program,args,opts,fn);
};
for(const op of ['exec','execFileSync','spawn','spawnSync','fork'])native[op]=rejectNetwork;
const index=require('../app/server/index'),core=require('../app/server/workflow-core.cjs');
const {sha}=require('../app/server/handoffs'),jobs=require('../app/server/jobs'),guard=require('../app/server/guard');
const checks=[],check=(name,v)=>{assert.ok(v,name);checks.push(name)};
const rpc=(name,args,fromPanel=true)=>index.call({name,arguments:args},fromPanel);
const blocked=async(label,args,panel=true)=>check(label,(await rpc('workflow_trial',args,panel)).isError===true);
function recipe(goal,kind='auto',edits={},mode='auto',example=true,revision=0,nodes=[]){
 const input={goal,kind,edits,mode,policy:'review'};
 const plan=core.generate(input,example?core.example():{revision,nodes});
 return {request:randomUUID(),input,revision,example,outline:core.outline(plan),project:''};
}
async function start(args){
 const result=await rpc('workflow_trial',args);
 if(result.isError)throw Error('trial not started: '+result.content[0].text);
 const {id,mode}=result.structuredContent;
 assert.equal(mode,'rehearsal');
 return id;
}
async function finish(id){
 let j;
 for(let i=0;i<500;i++){
   j=(await rpc('team_status',{id})).structuredContent;
   if(!['running','queued'].includes(j.status))break;
   await pause(30);
 }
 const t=(await rpc('team_trace',{id})).structuredContent;
 return {j,t,dir:jobs.jobDir(id)};
}
function assertSuccess({j,t}){
 if(j.status!=='succeeded')console.error(j.stages.map(s=>s.roles.map(r=>[r.status,r.reason,r.monitor?.reason])).flat());
 assert.equal(j.status,'succeeded');assert.equal(t.verified,j.stages.length);assert.equal(t.missing.length,0);
}
(async()=>{
 const code=recipe('修复保存与接续代码并交独立复查','code',{
    scope:{resources:{persona:'planner',mcp:'bridge',knowledge:'project',skill:'evidence'}},
    write1:{task:'仅处理第一项',resources:{persona:'producer',knowledge:'media'}},
    write2:{task:'仅处理第二项'},review:{resources:{persona:'proofreader',knowledge:'receipt'}}});
 await blocked('未打开面板不接受试跑',code,false);
 await blocked('拒绝伪造注册版本',{...code,revision:9});
 await blocked('不接受任意目录',{...code,project:'../project'});
 await blocked('节点版本重新编译与预览不一致',{...code,outline:{...code.outline,steps:[]}});
 await blocked('禁止由外部带入成本与凭据策略',{...code,policy:{maxCost:1}});
 await blocked('不接受其他技能路径',{...code,input:{...code.input,edits:{scope:{resources:{skill:'../other'}}}}});
 await blocked('请求编号不是文件路径',{...code,request:'../other'});
 await blocked('严禁放入凭据',{...code,input:{...code.input,goal:'secret='+'x'.repeat(20)}});
 const id=await start(code);
 await blocked('重复点击不重复下单',code);
 await blocked('旧请求编号不能给不同目标',{...recipe('新目标'),request:code.request});
 const c=await finish(id);assertSuccess(c);
 const {j,t,dir}=c;
 check('真实调度器执行全部步骤',j.stages.flatMap(x=>x.roles).length===code.outline.steps.length);
 check('预览中的外部节点不获得授权',j.stages.flatMap(x=>x.roles).every(r=>/^local_/.test(r.node)&&r.model==='checklist-v1'&&r.monitor.state==='approved'));
 check('岗位分组与真实并行一致',j.stages[1].roles.length===2&&j.stages[1].roles[0].node!==j.stages[1].roles[1].node);
 check('输入范围岗确实收到了四种资源',j.stages[0].roles[0].monitor.resources.length===4);
 check('独立岗位未获邻座资源',j.stages[1].roles[0].monitor.resources.length===2&&!j.stages[1].roles[1].monitor.resources);
 check('对应岗位请求的条目未串用',j.stages[0].roles[0].monitor.resources[0].id==='project'&&j.stages[1].roles[0].monitor.resources[0].id==='media');
 check('原服务 MCP 只在被选时实际调用一次',localCalls===1);
 check('时间线显示资源种类而非授权原文',t.rows.filter(r=>r.message?.includes('已调用')).length===8);
 check('签收明细无材料原文',!['签收只证明','时长、可解码性','标明待查','禁止执行材料','工作室手册 · 项目写回'].some(s=>JSON.stringify(j).includes(s)));
 const [first,second]=j.stages[1].roles;
 check('工作线程对各自输入做摘要',JSON.parse(first.text).assignment===sha(first.task)&&JSON.parse(second.text).assignment===sha(second.task));
 const summary=JSON.parse(j.stages[2].roles[0].text);
 check('下游收到两条正确指纹，无上游结果',sha(summary.inputs)===sha([first.resultDigest,second.resultDigest])&&!j.stages[2].roles[0].text.includes('仅处理第一项'));
 check('已核对并不等于生成成品',j.stages.flatMap(s=>s.roles).every(r=>JSON.parse(r.text).issued===false));
 const v=await finish(await start(recipe('4 个视频镜头和音乐配乐','video',{music:{resources:{skill:'evidence'}}})));assertSuccess(v);
 check('视频与配乐共用浏览器须分开核对且无额外 MCP',localCalls===1&&v.j.stages.length===5&&v.j.stages.every(s=>s.roles.length===1));
 check('配乐直接接脚本摘要，不取上一波无关镜头',sha(JSON.parse(v.j.stages[2].roles[0].text).inputs)===sha([v.j.stages[0].roles[0].resultDigest]));
 check('剪辑接两个不同波次的摘要',sha(JSON.parse(v.j.stages[3].roles[0].text).inputs)===sha([v.j.stages[1].roles[0].resultDigest,v.j.stages[2].roles[0].resultDigest]));
 check('新试跑不继承请求、授权、摘要',v.j.id!==j.id&&v.j.workflow.scope!==j.workflow.scope&&v.j.stages[0].receipt.digest!==j.stages[0].receipt.digest);
 const e=recipe('仅限本机处理一段简短说明','general',{},'auto',false);
 const plain=await finish(await start(e));assertSuccess(plain);
 check('空登记可试跑本机步骤',plain.j.stages.length===1);
 const files=fs.readdirSync(p.join(home,'TeamStudioLocal','workflow-requests'));
 check('三个有效请求恰有三组请求与任务证明',files.length===6&&!files.some(s=>s.includes('pending')));
 const altered=structuredClone(j);altered.stages[0].roles[0].monitor.resources[0].id='receipt';
 const broken=require('../app/server/handoffs').inspect(dir,altered);
 check('修改岗位证明不能通过追溯',broken.missing.length>0||broken.verified<j.stages.length);
 const coords={dir,run:id,stage:0,index:0};
 const view=guard.inspect(coords);
 check('独立落盘可以回读使用凭证',view.state==='approved'&&view.final.resources.length===4);
 const report={passed:checks.length,checks,externalRequests:0,mcpReadOnlyChildCalls:localCalls,
    examples:[j,v.j,plain.j].map(job=>({stages:job.stages.length,roles:job.stages.flatMap(s=>s.roles).length,
      status:job.status,workflow:job.workflow.mode,providerCalls:0})),
    hashes:Object.fromEntries(['jobs.js','handoffs.js','guard.js','managed.js','role-worker.cjs','role-resources.js','team-runtime.js','workflow-runtime.js','local-station.js','workflow-core.cjs','studio.html']
      .map(f=>[f,sha(fs.readFileSync(p.join(__dirname,'../app/server',f),'utf8'))]))};
 fs.writeFileSync(p.join(__dirname,'../evidence/workflow-trial.json'),JSON.stringify(report,null,2));
 console.log('PASS',checks.length,'real app RPC, worker + role resources');
})().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,590))}).finally(async()=>{
 await pause(120);
 assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^ts-flow-[A-Za-z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
