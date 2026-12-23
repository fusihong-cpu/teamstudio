'use strict';
const assert = require('node:assert/strict');
const plan = require('../ui/workflow-core.cjs');
const nodes=['codebuddy','doubao','codex_main','codex_acc1','agy_acc1','agydesk1','gemini_web1','flow_video','flow_music','relay'];
const project={id:'sample',name:'交接示例',ready:true,files:[
  {path:'stage.js',node:'codebuddy'},{path:'next.js',node:'doubao'}],checks:['核对交接状态','取消不重发'],
  reviewers:[{node:'codex_main'}]};
const env={nodes,project,revision:7};
const draft=(goal,options={},ctx=env)=>plan.generate({goal,...options},ctx);
const rows=[];
const check=(name,test)=>{test();rows.push(name)};
const one=(p,id)=>{const value=p.steps.find(s=>s.id===id);assert.ok(value,id);return value};
const code=(options={},context=env)=>draft('为两份模块补齐取消和退回状态的处理', {kind:'code',...options},context);
check('小任务自动直做',()=>{
 const p=draft('总结这段文字');assert.equal(p.strategy,'direct');assert.equal(p.steps.length,1);
 assert.equal(p.previewOnly,true);assert.equal(p.canExecute,false);
});
check('有先后要求才接力',()=>{
 const p=draft('整理访谈，然后归纳观点，最后列出三条待办');
 assert.equal(p.strategy,'sequence');assert.equal(p.steps.length,3);
 assert.deepEqual(p.steps.map(s=>s.wave),[1,2,3]);
});
check('代码项目取登记文件而非目标内的路径',()=>{
 const p=draft('修改 D:\\未登记\\login.js，跑测试',{kind:'code'});
 assert.equal(p.strategy,'parallel');assert.equal(one(p,'write1').wave,one(p,'write2').wave);
 assert.deepEqual(p.steps.flatMap(s=>s.writes),['stage.js','next.js']);
 assert.deepEqual(one(p,'tests').needs,['write1','write2']);
 assert.ok(one(p,'review').wave>one(p,'tests').wave);
 assert.ok(one(p,'publish').wave>one(p,'review').wave);
 assert.equal(p.maxRevisions,1);assert.ok(p.blocks.some(x=>x.includes('路径')));
 assert.equal(one(p,'write1').node,'codebuddy');assert.equal(one(p,'review').node,'codex_main');
});
check('强制顺序仍保留验收',()=>{
 const p=code({mode:'sequence'});assert.ok(one(p,'write2').wave>one(p,'write1').wave);
 assert.ok(one(p,'review'));assert.equal(p.strategy,'sequence');
});
check('同账号两分身按同一资源排队',()=>{
 const tied={...project,files:project.files.map((f,i)=>({...f,node:i?'codex_main':'codex_acc1'})),reviewers:[{node:'doubao'}]};
 const p=code({mode:'parallel'},{...env,project:tied});
 assert.notEqual(one(p,'write1').wave,one(p,'write2').wave);assert.notEqual(p.strategy,'parallel');
 assert.ok(p.notices.some(x=>/资源|账号|并行/.test(x)));
});
check('大小写相同的文件拒绝重叠写入',()=>{
 const bad={...project,files:[project.files[0],{path:'STAGE.js',node:'doubao'}]};
 const p=code({},{...env,project:bad});assert.ok(p.blocks.some(x=>x.includes('文件')));
 assert.notEqual(one(p,'write1').wave,one(p,'write2').wave);
});
check('缺登记不替用户授予文件权限',()=>{
 const p=code({files:['a.js','b.js']},{nodes:[],revision:0});assert.ok(p.blocks.length);
 assert.ok(p.steps.every(s=>s.writes.length===0));assert.equal(p.canExecute,false);
});
check('同组不能自己复核',()=>{
 const p=code({edits:{review:{node:'codebuddy'}}});assert.ok(p.blocks.some(x=>x.includes('独立复核')));
});
check('改动岗位与登记不符则阻断',()=>{
 const p=code({edits:{write1:{node:'doubao',task:'只校验摘要'}}});assert.equal(one(p,'write1').task,'只校验摘要');
 assert.ok(p.blocks.some(x=>x.includes('登记分工')));assert.equal(p.canExecute,false);
});
check('四个视频走 Flow，原声配乐走 Flow Music',()=>{
 const p=draft('做四个视频镜头，配一段原创配乐，合成 30 秒宣传片');
 assert.equal(one(p,'shots').node,'flow_video');assert.equal(one(p,'music').node,'flow_music');
 assert.equal(p.shots,4);assert.ok(one(p,'assemble').needs.includes('music'));assert.ok(one(p,'review'));
 assert.ok(p.blocks.some(x=>/额度/.test(x)));
});
check('时长不当成镜头数，否定配乐时不生成工单',()=>{
 const p=draft('制作 30 秒视频，不要背景音乐');assert.equal(p.shots,1);
 assert.equal(one(p,'shots').node,'gemini_web1');assert.ok(!p.steps.some(s=>s.id==='music'));
});
check('单独配乐不是视频任务',()=>{
 const p=draft('给已有短片创作一首无歌词纯音乐');assert.equal(p.kind,'audio');
 assert.equal(one(p,'music').node,'flow_music');assert.ok(!p.steps.some(s=>s.id==='shots'));
});
check('未知执行状态和额度不会由登记信息推断为可用',()=>{
 const p=draft('写代码并测试');assert.ok(p.steps.filter(s=>s.external).every(s=>s.quota==='unknown'));
 assert.equal(p.canExecute,false);assert.ok(p.blocks.length);assert.ok(!JSON.stringify(p).includes('已登录'));
});
check('用户要求本机处理时不能建议外发',()=>{
 const p=draft('只在本机制作视频，不外发');assert.ok(!p.steps.some(s=>s.external));assert.ok(p.blocks.length);
});
check('送达不明时只核对原件',()=>{
 const p=draft('再试一遍',{},{...env,hold:true});assert.ok(p.blocks.some(x=>x.includes('对账')));
 assert.equal(p.steps.length,1);assert.equal(p.steps[0].id,'reconcile');assert.equal(p.steps[0].external,false);
});
check('非文本目标和意外输入安全拒绝',()=>{
 for(const goal of ['',null,{},'a'.repeat(1601),'AA\u0000BB','api_key='+'sample'.repeat(4)])assert.throws(()=>draft(goal));
 assert.throws(()=>draft('生成总结',{mode:'auto-run'}));
});
check('计划不序列化账号、原路径、凭据、上下文及确认值',()=>{
 const p=code({},{...env,project:{...project,path:'D:\\fixture-parent',confirmation:'dummy-approval',secret:'test-key'}});
 assert.ok(!/fixture-parent|dummy-approval|test-key/.test(JSON.stringify(p)));
 assert.ok(p.steps.every(s=>s.output&&s.verify&&s.input&&s.handoff&&!s.handoff.includes(p.goal)));
});
check('重复生成稳定，无远程动作',()=>{
 const p=code(),q=code();assert.deepEqual(p,q);assert.ok(p.steps.length<20);
});
console.log(JSON.stringify({passed:rows.length,checks:rows,dispatches:0,kind:'offline planner units'}));
