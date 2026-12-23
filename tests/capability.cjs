'use strict';
const assert=require('node:assert/strict');
const planner=require('../ui/workflow-core.cjs');
const all=['gemini_web1','gemini_web2','flow_music','flow_video','pomelli','stitch_ui','codex_main','codebuddy','doubao','agydesk1','agy_acc1','relay'];
const env={revision:2,nodes:all};
const make=(goal,options={},context=env)=>planner.generate({goal,...options},context);
const rows=[];const test=(name,fn)=>{fn();rows.push(name)};
const expect=(goal,step,id)=>test(goal,()=>assert.equal(make(goal).steps.find(s=>s.id===step)?.operation?.id,id));
expect('制作一段 30 秒视频，4 个镜头，带配乐','shots','shot_generation');
expect('制作四个短视频，配一段纯器乐','music','compose_instrumental');
expect('制作两条短片','shots','generate_video');
expect('给歌曲写一段人声副歌','music','compose_song');
expect('为已有视频配乐，要轻柔的 BGM','music','compose_instrumental');
expect('请用 Flow 拼接已有镜头，微调场景','shots','scene_builder');
expect('分析这段视频的镜头运动','draft','analyze_media');
expect('分析附件的视频，给文字摘要，不要生成视频','draft','analyze_media');
test('视频项目代码不等于制作视频',()=>assert.equal(make('修复 preview.js 中视频时间轴代码的缺陷').kind,'code'));
expect('查证图片里的文字','draft','analyze_media');
expect('帮我调研主页布局','draft','google_search');
expect('深度研究公开的桥梁资料','draft','deep_research');
expect('做一张光影插画','draft','generate_image');
expect('设计一份产品营销海报','draft','brand_campaign');
expect('做一个网站界面原型','draft','ui_prototype');
test('仅限本机不建议外部操作',()=>{
 const plan=make('仅限本机分析视频，不能上传');assert.ok(plan.steps.every(s=>!s.external&&!s.operation));
});
test('仅限本地、禁止外发、步骤变更都收紧全局外发',()=>{
 for(const goal of ['仅限本地的进度报告，不得将任何资料上传','仅本地处理记录，禁止向外部发送','限在本地整理目录','不得将敏感部分上传','Do not upload a draft.']){
  const plan=make(goal);assert.equal(plan.policy,'local');assert.ok(plan.steps.every(s=>!s.external));
 }
 const plan=make('做四条视频',{edits:{shots:{node:'flow_video',task:'不得向外部发送目录。'}}});
 assert.equal(plan.policy,'local');assert.ok(plan.steps.every(s=>!s.external));
});
test('不截掉后文限制或生成零步骤',()=>{
 assert.throws(()=>make('请将下列描述改成一句话：'+'甲'.repeat(789)+'，保留末尾这行：不带人名。'),/800/);
 assert.throws(()=>make('；，；；',{mode:'parallel'}),/具体/);
});
test('多镜头优先于前面的时长和总部数',()=>{
 for(const goal of ['做 30 秒视频，四个镜头，带原创音乐','制作一部30秒视频，分4个镜头']){
  const p=make(goal);assert.equal(p.shots,4);assert.equal(p.steps.find(s=>s.id==='shots').node,'flow_video');
 }
});
test('同一模型组不能复核自己',()=>{
 const plan=make('修复代码并验证',{kind:'code'},{...env,project:{ready:true,files:[{path:'one.js',node:'agy_acc1'}],reviewers:[{node:'agy_acc1'}],checks:['ok']}});
 assert.ok(plan.blocks.length&&plan.steps.find(s=>s.id==='review').node!=='agy_acc1');
});
test('不依赖任务标题误判完成状态',()=>{
 const history={id:'t',status:'succeeded',stages:[{status:'succeeded',roles:[{node:'flow_music',status:'succeeded',resultDigest:'a'.repeat(64)}]}]};
 const trace={id:'t',format:4,missing:[],verified:1};
 assert.deepEqual(planner.observations(history,{...trace,id:'u'}),{});
 assert.deepEqual(planner.observations(history,{...trace,missing:[{}]}),{});
 const facts=planner.observations(history,trace);
 const info=planner.inventory({...env,facts}).find(c=>c.id==='flow_music');
 assert.equal(info.status,'verified');assert.equal(info.quota,'unknown');
 assert.equal(planner.inventory({...env,revision:0,facts}).find(c=>c.id==='flow_music').status,'candidate');
});
test('未接入桥不可交付',()=>{
 const entries=planner.guide(env);assert.equal(entries.length,11);
 assert.ok(entries.every(n=>n.tools.every(t=>['when','inputs','outputs','checks','limits'].every(k=>t[k]?.length))));
 assert.ok(entries.filter(n=>['muse_bridge','gemini_connector','relay'].includes(n.id)).every(n=>n.status==='unavailable'));
 assert.ok(entries.find(n=>n.id==='antigravity_desktop').registered);
});
test('禁用或空额度不放行，改派也不允许同组自审',()=>{
 const p=make('做 5 个视频片段',{}, {...env,facts:{flow_video:{quota:'empty'}}});
 assert.notEqual(p.steps.find(s=>s.id==='shots').node,'flow_video');
 const draft=make('生成三条视频',{edits:{review:{node:'gemini_web2'}}});
 assert.notEqual(draft.steps.find(s=>s.role==='media-review').node,'gemini_web2');
});
test('以零外发为默认，登记本身不证明外部在线',()=>{
 const infos=planner.guide(env);
 assert.ok(!infos.some(n=>n.status==='verified'));
 const plan=make('做好短视频和音乐');assert.equal(plan.canExecute,false);assert.ok(plan.steps.filter(s=>s.external).every(s=>s.quota==='unknown'));
});
test('未指明配乐或明确不要时不附带音乐',()=>{
 for(const text of ['制作4个视频，不配乐','做视频，音乐不要','剪辑成片，无需 BGM','做两个视频，不要配音'])assert.ok(!make(text).steps.some(s=>s.id==='music'));
});
test('秒数、日期与比例不作片段数',()=>{
 for(const [goal,n] of [['30秒4个镜头',4],['15 秒，做四个镜头',4],['16:9视频',1],['2026年视频',1],['15秒 2个片段',2],['制作 8 秒的短片',1],['4K视频',1],['20个片段',20],['二十五条分镜',25]])assert.equal(planner.shotCount(goal),n,goal);
});
console.log(JSON.stringify({passed:rows.length,checks:rows,dispatches:0}));
