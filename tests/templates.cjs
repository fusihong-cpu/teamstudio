'use strict';
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-templates-'));
const {randomUUID}=require('node:crypto'),{setTimeout:pause}=require('node:timers/promises');
for(const k of ['STUDIO_STORAGE_ROOT','APPDATA','LOCALAPPDATA','USERPROFILE','HOME'])process.env[k]=home;
const reject=()=>{throw Error('no outside operations')};global.fetch=reject;
for(const n of ['exec','execFile','spawn','fork','execFileSync','spawnSync'])require('node:child_process')[n]=reject;
const core=require('../app/server/workflow-core.cjs'),app=require('../app/server/index'),{sha}=require('../app/server/handoffs');
const checks=[],check=(n,v)=>{assert.ok(v,n);checks.push(n)},rejects=(n,fn)=>{assert.throws(fn);checks.push(n)};
const rpc=(name,args={})=>app.call({name,arguments:args},true);
const context=core.example();
const source=core.generate({kind:'video',goal:'制作四镜老城短片，配乐，旧项目专名',
  edits:{music:{task:'旧配乐指令',resources:{persona:'producer',skill:'evidence',knowledge:'media'}},
   shots:{resources:{knowledge:'receipt'}}}},context);
const video=core.toTemplate(source,'短片与配乐');
const replan=(recipe,goal,env=context,edits={})=>core.generate({goal,template:recipe,edits},env);
const oldProject=core.toTemplate(core.generate({kind:'code',goal:'在指定文件上完成旧任务'},context),'代码改进');
const all={revision:1,nodes:['codex_main','codebuddy','doubao','gemini_web1','flow_video','flow_music']};
async function run(template,goal){
 const input={kind:template.kind,mode:template.mode,policy:template.policy,template,goal,edits:{}};
 const outline=core.outline(core.generate(input,all));
 const request=randomUUID(),args={request,revision:all.revision,example:false,project:'',input,outline};
 const result=await rpc('workflow_trial',args);
 assert.equal(result.isError,undefined,result.content[0].text);
 const {id}=result.structuredContent;
 for(let i=0;i<700;i++){
   const j=(await rpc('team_status',{id})).structuredContent;
   if(!['queued','running'].includes(j.status)){
    assert.equal(j.status,'succeeded');
    const trace=(await rpc('team_trace',{id})).structuredContent;
    assert.equal(trace.verified,j.stages.length);
    return {j,trace,request,outline};
   }
   await pause(20);
 }
 throw Error('local worker timeout');
}
(async()=>{
 check('保存仅含流程关系与逻辑资源',!/(旧配乐指令|旧项目专名|task"|files|apikey|scope"|permissions|accepted|digest|revision|attempt|grant|gemini_web1|codex_main|jobId)/i.test(JSON.stringify(video)));
 check('只保存容量选择，不含登记项目与受权路径',!/(stage\.js|next\.js|codex_main|原文件|teamId|角色编号|目标)/i.test(JSON.stringify(oldProject)));
 const changedCtx=structuredClone(context);changedCtx.project={...context.project,
   files:[{path:'new-one.js',node:'doubao'},{path:'new-two.js',node:'codebuddy'}]};
 const newCode=replan(oldProject,'改新项目中的加载提示',changedCtx);
 check('重新按项目登记分配文件和角色',newCode.steps[1].node==='doubao'&&newCode.steps[1].writes[0]==='new-one.js'&&
     !JSON.stringify(newCode).includes('stage.js'));
 const empty=replan(oldProject,'处理新目标',{});
 check('空环境没有继承已登记文件和写入权限',empty.steps.every(s=>!s.writes.length)&&empty.blocks.some(x=>x.includes('没有文件写权')));
 const replanned=replan(video,'生成 4 个山谷镜头');
 check('新目标继承配乐分工但不继承旧目标或指令',replanned.steps.some(s=>s.id==='music')&&!JSON.stringify(replanned).includes('旧'));
 check('继承逻辑资源规则，不带旧签收',replanned.steps.find(s=>s.id==='music').resources.knowledge==='media'&&!JSON.stringify(replanned).includes('attempt'));
 const muted=replan(video,'四个海边镜头，不要配乐');
 check('新目标明确静音时不强加旧音乐步骤',!muted.steps.some(s=>s.id==='music')&&muted.blocks.some(b=>b.includes('岗位')));
 const noSite=replan(video,'做4个镜头和配乐',{revision:1,nodes:['gemini_web1']});
 check('模板优先的 Flow 未登记时不偷换服务',noSite.steps.find(s=>s.id==='shots').node==='owner'&&noSite.blocks.some(b=>b.includes('未就绪')));
 const blocked=replan(video,'做4个镜头和配乐，禁止上传');
 check('新目标收紧到仅限本机不能被原偏好覆盖',blocked.policy==='local'&&blocked.steps.every(s=>!s.external));
 const local=core.toTemplate(core.generate({goal:'仅限本机处理原摘要'},context),'本地核对');
 check('本地模板不因下一次目标升级权限',core.generate({goal:'新摘要',policy:'review',template:local},all).policy==='local');
 const only=core.toTemplate(core.generate({goal:'简化这段说明',edits:{task1:{node:'codex_main'}}},all),'文字处理');
 check('保存的是逻辑节点类别，不是原账号成员',only.slots[0].prefer==='codex');
 check('新环境重新解析显式已登记身份',replan(only,'另一段说明',{revision:2,nodes:['codex_acc1']}).steps[0].node==='codex_acc1');
 check('新环境无可用额度时待配而非换站',replan(only,'另一段说明',{revision:2,nodes:['codex_main'],facts:{codex_main:{quota:'empty'}}}).steps[0].node==='owner');
 check('撤下某一步资源不修改模板原件',Object.keys(replan(video,'四个镜头和音乐',all,{music:{resources:{}}}).steps.find(s=>s.id==='music').resources).length===0&&!!video.slots.find(s=>s.id==='music').resources.skill);
 for(const [label,modify] of Object.entries({
   '任务指令':v=>v.slots[0].task='old','目标':v=>v.goal='old','旧授权':v=>v.grant=true,
   '账号槽位':v=>v.slots[1].prefer='gemini_web1','密钥路径':v=>v.slots[1].resources.mcp='../../foo',
   '原文件路径':v=>v.slots[0].writes=['local.txt'],'注入身份':v=>v.slots[0].id='owner',
   '反向依赖':v=>v.slots[0].needs=['shots'],'空步骤':v=>v.slots=[],'未知角色':v=>v.slots[0].role='hidden',
   '越过登记类型':v=>v.slots[0].prefer='flow_video','空资源容器':v=>v.slots[0].resources=null,
   '把路径当名称':v=>v.name='D:/work','把旧号当名称':v=>v.name=randomUUID(),'空名称':v=>v.name='  ',
   '资料权限':v=>v.policy='grant','指纹':v=>v.slots[1].sha256=sha('old')
 })){
   const v=structuredClone(video);modify(v);rejects('拒绝导入'+label,()=>core.template(v));
 }
 rejects('同名模板不覆盖',()=>core.templates([video,video]));
 rejects('影子同名拒绝',()=>core.templates([{...video,name:'XYZ'},{...video,name:'ＸｙＺ'}]));
 const changed=structuredClone(video);changed.slots[3].needs=[];
 check('手写模板删掉依赖也不能绕过默认必要输入',replan(changed,'4个镜头').steps.find(s=>s.id==='assemble').needs.length===2);
 const copy=core.template({...video,name:'另一套影片'});
 const data={version:1,active:'t1',teams:[{id:'t1',name:'隔离演示',goal:'',stages:[]}],nodes:all.nodes.map(id=>({id,name:id,note:'',models:[]})),workflowTemplates:[video,copy]};
 check('原 save_studio 拒绝夹带旧结果的模板',(await rpc('save_studio',{revision:0,data:{...data,workflowTemplates:[{...video,result:'old'}]}})).isError);
 const save=await rpc('save_studio',{revision:0,data});
 check('复用原存储和版本控制保存模板副本',save.structuredContent?.revision===1);
 check('旧版本不会覆盖新模板',(await rpc('save_studio',{revision:0,data})).isError);
 const loaded=(await rpc('load_studio')).structuredContent.data;
 check('读取原配置，团队不变且两份配方独立',sha(loaded)===sha(data)&&loaded.workflowTemplates[0].slots!==loaded.workflowTemplates[1].slots);
 const a=await run(loaded.workflowTemplates[0],'制作 4 个雨后镜头并配乐');
 const b=await run(loaded.workflowTemplates[0],'制作 5 个日出镜头并配乐');
 check('同一模板生成两份可编辑目标',a.outline.goal!==b.outline.goal&&a.outline.steps[1].id===b.outline.steps[1].id);
 check('两个运行没有共享请求、任务、授权或阶段签收',a.request!==b.request&&a.j.id!==b.j.id&&a.j.workflow.scope!==b.j.workflow.scope&&
   a.j.stages.every((s,i)=>s.receipt.digest!==b.j.stages[i].receipt.digest));
 const uses=j=>j.stages.flatMap(s=>s.roles.flatMap(r=>r.monitor.resources||[]));
 check('两次各取四项资源且无复用凭据',uses(a.j).length===4&&uses(b.j).length===4&&uses(a.j).every((r,i)=>r.digest!==uses(b.j)[i].digest));
 check('两次完成后模板仍无任何运行结果',sha((await rpc('load_studio')).structuredContent.data)===sha(data));
 const files=[['Gemini-FlowMusic-1-3','f221a717b921af2de728323f9d843b98aa75ef7c1dd5467a7bb484db8902a7f1'],
   ['Flow-FlowMusic-4-plus','86652205dfe7152a2dfdb053684a62704aeada91207da9aa7e5e77770b4b59fd']];
 const imported=files.map(([name,digest])=>{
   const payload=fs.readFileSync(p.join(__dirname,'../examples/templates',name+'.json'),'utf8');
   check('媒体配方与原件逐字节一致 '+name,sha(payload)===digest);return core.template(JSON.parse(payload));
 });
 const saved=await rpc('save_studio',{revision:1,data:{...data,workflowTemplates:[...data.workflowTemplates,...imported]}});
 check('原版配置服务可导入两份媒体配方',saved.structuredContent?.revision===2);
 const fresh=(await rpc('load_studio')).structuredContent;
 all.revision=fresh.revision;
 const [small,large]=fresh.data.workflowTemplates.slice(-2);
 const shortRun=await run(small,'拍摄两镜山水短片，配乐');
 const longRun=await run(large,'制作 4 个走廊镜头，配乐');
 check('1–3 镜配方绑定本次登记的 Gemini；试跑未实际生成',shortRun.outline.steps[1].node==='gemini_web1'&&uses(shortRun.j).length===7);
 check('4 镜及以上绑定 Flow；试跑未实际上传',longRun.outline.steps[1].node==='flow_video'&&uses(longRun.j).length===7);
 check('两份配方按需调用配乐规则',shortRun.outline.steps[2].node==='flow_music'&&longRun.outline.steps[2].node==='flow_music');
 check('少镜头模板不锁定账号',replan(small,'两镜短片',{revision:8,nodes:['gemini_web2']}).steps[1].node==='gemini_web2');
 check('复用配方不复制同一岗位旧材料',!JSON.stringify(longRun.j).includes('山水短片'));
 const doc={passed:checks.length,checks,realPanelRpc:true,externalRequests:0,sourceHash:sha(fs.readFileSync(p.join(__dirname,'../app/server/workflow-core.cjs'),'utf8'))};
 doc.imported=files;
 fs.writeFileSync(p.join(__dirname,'../evidence/templates.json'),JSON.stringify(doc,null,2));
 console.log('PASS',checks.length,'workflow templates + independent panel trials');
})().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,600))}).finally(async()=>{
 await pause(120);assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^ts-templates-[A-Za-z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
