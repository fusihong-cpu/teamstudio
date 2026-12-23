'use strict';
// Deterministic proposal only. No filesystem, credentials, network, storage,
// dispatch tools or child processes are available inside this module.
const modes = Object.freeze([
  {id:'auto',name:'自动编排',hint:'按目标和可用资源推荐'},
  {id:'sequence',name:'顺序接力',hint:'逐步交接，前一步未通过就停'},
  {id:'parallel',name:'并行协作',hint:'只并行互不冲突的任务'},
  {id:'review',name:'独立复核',hint:'交给不同资源复评，最多退修一轮'}
]);
const kinds={auto:'自动识别',code:'代码项目',video:'视频制作',audio:'音乐配乐',research:'资料整理',image:'图像设计',general:'通用任务'};
const strategies={direct:'直接处理',sequence:'顺序接力',parallel:'并行协作',review:'独立复核',reconcile:'只读对账'};
const tools=typeof catalogData==='undefined'?require('./tool-catalog.json'):catalogData;
const profiles=typeof profileOptions==='undefined'?require('./role-options.json'):profileOptions;
function profile(input={}){
  need(input&&typeof input==='object'&&!Array.isArray(input),'岗位资源选项错误。');
  const selected={};
  for(const [key,id] of Object.entries(input)){
    need(own(profiles,key)&&typeof id==='string'&&own(profiles[key],id),'资源未登记，请重新选择。');
    selected[key]=id;
  }
  return selected;
}
const channels={
  owner:{name:'待人工核对',resource:'owner',roles:['*'],local:true},
  core:{name:'工作室 · 本机',resource:'core',roles:['test','publish','receipt','scope'],local:true},
  codebuddy:{name:'WorkBuddy',resource:'codebuddy',roles:['write','review','text','script']},
  doubao:{name:'豆包',resource:'doubao',roles:['write','review','text','script']},
  codex_main:{name:'Codex 主号',resource:'codex',roles:['write','review','text','script']},
  codex_acc1:{name:'Codex 分身',resource:'codex',roles:['write','review','text','script']},
  flow_video:{name:'Flow',resource:'google-space',roles:['video']},
  flow_music:{name:'Flow Music',resource:'google-space',roles:['music']},
  stitch_ui:{name:'Stitch',resource:'google-space',roles:['ui']},
  pomelli:{name:'Pomelli',resource:'google-space',roles:['poster']},
  relay:{name:'中转站',resource:'relay',roles:['text']},
};
for (let i=1;i<=3;i++) {
  channels['gemini_web'+i]={name:'Gemini 网页 '+i,resource:'google-space',roles:['research','image','video','media-review','text']};
  channels['agy_acc'+i]={name:'Antigravity CLI '+i,resource:'agy',roles:['write','review','text']};
  channels['agydesk'+i]={name:'Antigravity 桌面 '+i,resource:'agy',roles:['text'],manual:true};
}
channels.gemini_web4={name:'Gemini 网页 4（Ester）',resource:'google-space',roles:['research','image','video','media-review','text']};
const names=Object.keys(channels);
const known=s=>typeof s==='string'&&names.includes(s);
const need=(value,why)=>{if(!value)throw Error(why)};
const own=(obj,key)=>Object.hasOwn(obj,key);
const clean=(v,n=1600)=>{
  need(typeof v==='string'&&v.trim()&&v.length<=n&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(v),'请输入有效目标，最多 '+n+' 字。');
  need(!/(?:\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|pk-|ts[bj]_|cf[au]t_)[\w-]{12,}|\bya29\.[\w.-]{12,}|Bearer\s+\S{8,}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|cookie|password|secret|authorization)\s*["']?\s*[:=]\s*["']?[^\s&]{6,}|https?:\/\/[^\s/@]+:[^\s/@]+@)/i.test(v),'请移除密钥、访问令牌和登录信息。');
  return v.trim();
};
const unique=a=>[...new Set(a)];
const safeFile=s=>typeof s==='string'&&s.length<=220&&s.split('/').every(part=>
  /^[a-zA-Z0-9_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff.\-]{0,85}$/.test(part)&&!part.endsWith('.')&&!/^(?:nul|aux|con|prn|lpt\d|com\d)(?:\.|$)/i.test(part));
const mediaQuestion=s=>/(?:分析|查证|概括|提取|总结|识别|审阅|比较|核对|解读|检查).{0,15}(?:图片|图像|照片|截图|画面|视频|音频|文档|附件|表格|PDF|录音)|(?:图片|视频|录音|照片|截图|文档|附件).{0,4}(?:内容|分析|解读|是什么)/i.test(s);
function classify(goal){
  if(/(?:修复|调试|修改|实现|优化|测试).{0,42}(?:代码|单元测试|接口|函数|\.(?:js|py|ts|tsx|cjs)\b)/i.test(goal))return 'code';
  if(mediaQuestion(goal)&&(/(?:不|无需|禁止|勿)(?:要|用|必)?(?:生成|制作|剪辑)/.test(goal)||!/(?:制作|剪辑|生成).{0,7}(?:视频|短片|海报|插画)/.test(goal)))return 'research';
  if(/(?:给|为|替|用于|已有).{0,22}(?:视频|短片|影片).{0,16}(?:配乐|纯音乐|作曲|BGM)/i.test(goal)&&!/(?:生成|制作|做|剪辑).{0,10}(?:视频|短片|镜头|素材)/.test(goal))return 'audio';
  if(/视频|短片|宣传片|剪辑|拍摄|分镜|镜头|video\b|storyboard/i.test(goal))return 'video';
  if(/作曲|音乐|配乐|歌曲|音频|伴奏|\bbgm\b|soundtrack/i.test(goal))return 'audio';
  if(/代码|脚本|编程|单元测试|回归测试|实现.{0,16}(?:接口|函数|功能)|修复.{0,16}(?:问题|缺陷|故障|bug)|修改.{0,32}文件|\.(?:js|py|ts|tsx|cjs)\b/i.test(goal))return 'code';
  if(/海报|配图|图片|作图|插画|生成图|界面设计|原型|设计稿|图像/i.test(goal))return 'image';
  if(/资料|调研|查证|研究|检索|文献|多模态|分析.{0,5}(?:附件|音频|图片|视频|文档)/.test(goal))return 'research';
  return 'general';
}
function shotCount(goal){
  const digits='零一二三四五六七八九';
  const value=s=>digits.indexOf(s.replace('两','二'));
  const matches=goal.matchAll(/(?<![0-9第.：:/])([0-9]{1,4}|[一二三四五六七八九十两]{1,3})\s*(?:(组|个|条|支|段|部|款|版)\s*[^0-9\s，。！？,.;]{0,8}?|(?:原创|竖屏|横屏)?短?)(视频|镜头|分镜|短片|片段|镜(?!子|面|像|框|片|头))/g);
  const candidates=[...matches];
  const found=candidates.find(x=>['镜头','分镜','片段','镜'].includes(x[3]))||candidates[0];
  if(!found)return 1;
  const s=found[1];
  if(/^\d+$/.test(s))return Math.max(1,Number(s));
  const [a,b]=s.split('十');
  return Math.max(1,b===undefined?value(a):(a?value(a):1)*10+(b?value(b):0));
}
const localOnly=s=>/(?:只|仅|限)(?:用|在|限|限于|允许|能|走|可在|能在)?\s*(?:本地|本机|内网)|纯离线|离线处理|(?:不|严禁|禁止|禁用|拒绝|切勿|勿|不可|不得|无需)[^。；，,\n]{0,25}(?:外发|联网|上传|出网|外传|对外|向外|发往|发送至|发给外|云端|远程)|(?:local[- ]only|offline only|do not (?:send|upload))/i.test(s);
function groupName(id){
  if(/^gemini_web[1-4]$/.test(id))return 'gemini_web';
  if(/^agy_acc[123]$/.test(id))return 'antigravity_cli';
  if(/^agydesk[123]$/.test(id))return 'antigravity_desktop';
  return id;
}
// A template is a closed logical recipe, not a snapshot of a run. Only the
// host may resolve these groups to an instance and consider a new grant.
const pref=id=>id==='core'||id==='owner'?'auto':id.startsWith('codex_')?'codex':groupName(id);
function template(value){
  const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
    Object.keys(v).length===keys.length&&keys.every(k=>own(v,k));
  need(exact(value,['version','name','kind','mode','policy','slots'])&&value.version===1,'仅支持工作流模板 v1，不接受任务记录或授权。');
  const {kind,mode,policy,slots}=value,name=clean(value.name,48);
  need(name===value.name&&/^[\p{L}\p{N}][\p{L}\p{N} ·()（）_–-]*$/u.test(name)&&
    !/(?:\d{9}|[0-9a-z_-]{26}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}|\b(?:key|password|token|cookie|secret)\b)/i.test(name),
    '请用简短的通用名称，不含文件、账号、链接或凭据。');
  need(typeof kind==='string'&&own(kinds,kind)&&kind!=='auto'&&modes.some(m=>m.id===mode)&&
    ['local','review'].includes(policy)&&Array.isArray(slots)&&slots.length&&slots.length<=32,'模板类型或推进方式无效。');
  const legal={scope:['scope'],tests:['test'],publish:['publish'],script:['script'],shots:['video'],music:['music'],
    assemble:['assemble'],draft:kind==='image'?['image','poster','ui']:['research'],review:['review','media-review']};
  const ids=new Set(),out=[];
  for(const row of slots){
    need(exact(row,['id','role','needs','prefer','resources']),'只允许步骤、分工、依赖、能力偏好和资源种类。');
    const {id,role,needs,prefer,resources}=row;
    const roles=typeof id!=='string'?[]:own(legal,id)?legal[id]:
      /^write(?:[1-9]|1[0-2])$/.test(id)?['write']:/^review(?:[2-9]|1[0-2])$/.test(id)?['review']:/^task[1-6]$/.test(id)?['text']:[];
    need(roles.includes(role)&&!ids.has(id)&&Array.isArray(needs)&&unique(needs).length===needs.length&&needs.every(k=>ids.has(k)),
      '模板分工或依赖次序不正确。');
    need(prefer==='auto'||names.some(k=>pref(k)===prefer&&channels[k].roles.includes(role)),'模板含未支持的节点或指定账号。');
    need(resources&&typeof resources==='object'&&!Array.isArray(resources),'模板资源无效。');
    out.push({id,role,needs:[...needs],prefer,resources:profile(resources)});ids.add(id);
  }
  const keys=out.map(s=>s.id),sequence=keys.join(' ');
  const numbered=(prefix,first)=>keys.filter(id=>id.startsWith(prefix)).every((id,i)=>id===prefix+(i||first?i+1:''));
  const matches=kind==='code'?/^scope (?:write\d+ )+tests review(?: review\d+)* publish$/.test(sequence)&&
    numbered('write',true)&&numbered('review',false):
    kind==='video'?/^script shots(?: music)? assemble review$/.test(sequence):
    kind==='audio'?/^music(?: review)?$/.test(sequence):
    kind==='general'?/^task1(?: task\d+)*(?: review)?$/.test(sequence)&&numbered('task',true):/^draft(?: review)?$/.test(sequence);
  need(matches&&out.every(s=>s.id!=='review'||s.role===(kind==='video'?'media-review':'review')),'模板步骤不符合目标类型。');
  // Recompile and retain all mandatory edges, even for a hand-written recipe.
  return {version:1,name,kind,mode,policy,slots:out};
}
function templates(values){
  need(Array.isArray(values)&&values.length<=32,'本机最多保存 32 个工作流模板。');
  const rows=values.map(template);
  need(unique(rows.map(r=>r.name.normalize('NFKC').toLowerCase())).length===rows.length,'模板名称已存在，请另取一个名称。');
  return rows;
}
function toTemplate(plan,name){
  need(plan?.schema===1&&plan.strategy!=='reconcile'&&Array.isArray(plan.steps),'请先生成可核对的计划。');
  return template({version:1,name,kind:plan.kind,mode:plan.mode,policy:plan.policy,
    slots:plan.steps.map(s=>({id:s.id,role:s.role,needs:s.needs,prefer:plan.kind==='code'?'auto':pref(s.node),resources:s.resources}))});
}
// Only the run already displayed in this window contributes history. No
// account queries or prompts. A verified old receipt is not a live permission.
function observations(job,trace){
  if(!job||!trace||!job.id||job.id!==trace.id||job.status!=='succeeded'||job.persistenceError||job.workflow?.mode==='rehearsal'||
      trace.format!==4||!Array.isArray(trace.missing)||trace.missing.length||
      !Array.isArray(job.stages)||trace.verified!==job.stages.length)return {};
  const seen={};
  for(const stage of job.stages)if(stage.status==='succeeded'&&Array.isArray(stage.roles))for(const r of stage.roles){
    const actual=job.workflow?r?.monitor?.provider:r?.node;
    if(known(actual)&&r.status==='succeeded'&&!r.carried&&/^[0-9a-f]{64}$/.test(r.resultDigest||'')&&
       (!job.workflow||r.monitor.state==='approved'))seen[actual]={status:'verified'};
  }
  return seen;
}
function operation(node,role,goal){
  const group=groupName(node),catalog=own(tools,group)?tools[group].tools:[];
  if(catalog.length<2)return catalog[0];
  let id;
  if(group==='flow_music')id=/纯(?:音乐|器乐)|无人声|不要人声|伴奏/.test(goal)?'compose_instrumental':/歌曲|歌词|演唱|人声|副歌/.test(goal)?'compose_song':'compose_instrumental';
  if(group==='flow_video')id=/拼接|微调|调整已有|延长|场景编辑/.test(goal)?'scene_builder':'shot_generation';
  if(group==='gemini_web')id=role==='video'?'generate_video':role==='image'?'generate_image':
    role==='media-review'||mediaQuestion(goal)?'analyze_media':/深度研究|deep research/i.test(goal)?'deep_research':'google_search';
  return catalog.find(t=>t.id===id);
}
function guide(env={}){
  const list=inventory(env);
  return Object.values(tools).map(row=>{
    const members=list.filter(x=>groupName(x.id)===row.id&&x.registered);
    const hasProof=members.some(x=>x.status==='verified');
    const unbound=['gemini_connector','muse_bridge'].includes(row.id);
    const missing=unbound||members.length&&members.every(x=>x.blocked)||row.id==='relay'&&!env.relayReady;
    const status=missing?'unavailable':hasProof?'verified':'candidate';
    return {...row,status,registered:members.length>0,nodes:members.map(m=>m.name),
      reason:unbound?'未确认远端身份与授权':row.id==='relay'&&!env.relayReady?'暂无本次授权与最新额度':missing?'当前状态不允许使用':
        hasProof?'所选运行有已核验的节点回件；不证明所有操作已验证或当前在线':
        row.id==='local_ticket'?'须在本机另行指定一张工单':members.length?'已有节点，执行前仍需核对账号、授权和额度':'本机尚未登记'};
  });
}
function inventory(env={}){
  const saved=Number.isSafeInteger(env.revision)&&env.revision>0;
  const registered=new Set(saved&&Array.isArray(env.nodes)?env.nodes.filter(known):[]);
  return names.map(id=>{
    const info=channels[id],local=!!info.local;
    const record=env.facts&&own(env.facts,id)?env.facts[id]:null;
    const disabled=!local&&(record?.status==='unavailable'||record?.quota==='empty'||record?.allowed===false||id==='relay'&&!env.relayReady);
    const verified=id==='core'||registered.has(id)&&record?.status==='verified';
    return {id,...info,registered:local||registered.has(id),status:disabled?'unavailable':verified?'verified':'candidate',
      quota:local?'local':record?.quota==='empty'?'empty':'unknown',blocked:disabled,local};
  });
}
function generate(input,env={}){
  need(input&&typeof input==='object','请先输入目标。');
  const recipe=input.template===undefined?null:template(input.template);
  const goal=clean(input.goal),mode=input.mode||recipe?.mode||'auto',kind=input.kind&&input.kind!=='auto'?input.kind:recipe?.kind||classify(goal);
  need(!recipe||recipe.kind===kind,'新目标类型与模板不符，请换用合适模板或从空白流程开始。');
  need(modes.some(m=>m.id===mode)&&own(kinds,kind)&&kind!=='auto','无法识别推进方式或项目类型。');
  need(/[\p{L}\p{N}]/u.test(goal),'请填写包含具体内容的目标。');
  const policy=(localOnly(goal)||input.policy==='local'||recipe?.policy==='local'||Object.values(input.edits||{}).some(e=>typeof e?.task==='string'&&localOnly(e.task)))?'local':'review';
  need([undefined,'local','review'].includes(input.policy),'无法识别资料边界。');
  const catalog=inventory(env),nodeById=Object.fromEntries(catalog.map(x=>[x.id,x]));
  const steps=[],blocks=[],notices=[],reserved=new Set(),edits=input.edits||{};
  const selected=new Set(),shots=kind==='video'?shotCount(goal):0;
  let allowReview=true;
  const ordered=mode==='sequence';
  const group=id=>nodeById[id].resource;
  function add(id,title,role,prefer,needs,task,material,output,verify,config={}){
    const edit=own(edits,id)?edits[id]:{};
    need(edit&&typeof edit==='object','无效步骤修改。');
    const slot=recipe?.slots.find(x=>x.id===id&&x.role===role);
    const eligible=catalog.filter(c=>c.roles.includes(role)||c.roles.includes('*'));
    const selectable=c=>c.registered&&!c.blocked&&(policy!=='local'||c.local);
    const independent=c=>!(role==='review'||role==='media-review')||!reserved.has(c.resource);
    const ids=unique([...prefer,...eligible.filter(c=>c.id!=='owner').map(c=>c.id),'owner']);
    const choices=ids.map(k=>eligible.find(c=>c.id===k)).filter(Boolean);
    const available=choices.filter(c=>selectable(c)&&independent(c));
    let chosen=available[0]||nodeById.owner;
    if(config.bound&&(!known(config.bound)||config.bound!==chosen.id)){
      blocks.push(title+'：登记节点与当前可用分配不符，需人工核对。');chosen=nodeById.owner;
    }
    if(slot&&slot.prefer!=='auto'&&!own(edit,'node')){
      const member=available.find(c=>pref(c.id)===slot.prefer);
      if(member&&(!config.bound||member.id===config.bound))chosen=member;
      else{
        blocks.push(title+'：模板偏好的能力在当前环境未就绪，待重新指定。');
        chosen=nodeById.owner;
      }
    }
    if(own(edit,'node')){
      const found=choices.find(c=>c.id===edit.node);
      if(!found||!selectable(found)){blocks.push(title+'：此节点未登记、暂不可用或不符合资料边界。');chosen=nodeById.owner}
      else chosen=found;
    }
    if(config.bound&&chosen.id!==config.bound)blocks.push(title+'：修改后的节点与登记分工不符。');
    if(!independent(chosen)){
      blocks.push(title+'：独立复核不能交给产出者或同一账号组。');
      chosen=nodeById.owner;
    }
    if(!chosen.local) {
      blocks.push('外部节点的资料范围和本次调用权限尚未批准。');
      blocks.push('外部账号在线状态及可用额度需要在执行前核对。');
      if(chosen.manual)blocks.push('桌面节点需要单工单领取和人工核对回件。');
    } else if(chosen.id==='owner')blocks.push(title+'：尚需人工核对或指定可用节点。');
    if(!chosen.local&&['write','script','text','image','video','music','research','poster','ui'].includes(role))reserved.add(chosen.resource);
    const writes=config.writes||[],files=writes.map(f=>f.toLowerCase());
    if(files.some(f=>selected.has(f)))blocks.push('文件写权冲突：同一个文件不能分给多个岗位。');
    files.forEach(f=>selected.add(f));
    const extra=(slot?.needs||[]).filter(k=>steps.some(s=>s.id===k));
    const deps=unique([...needs,...extra,...(ordered&&steps.length?[steps.at(-1).id]:[])]);
    const earliest=deps.reduce((w,dep)=>{
      const parent=steps.find(s=>s.id===dep);need(parent,'缺少前一步交付。');return Math.max(w,parent.wave+1);
    },1);
    let wave=earliest;
    while(steps.some(s=>s.wave===wave&&(group(s.node)===chosen.resource||s.writes.some(f=>files.includes(f.toLowerCase())))))wave++;
    if(wave>earliest)notices.push('同一账号组、浏览器或文件资源不能同时使用，已分开安排。');
    const options=choices.map(c=>({id:c.id,name:c.name,disabled:!selectable(c)||!independent(c),
      reason:!c.registered?'未登记':c.blocked?'暂不可用':policy==='local'&&!c.local?'仅限本机':!independent(c)?'与产出方同组':''}));
    const work=own(edit,'task')?clean(edit.task,800):task;
    if(policy!=='local'&&localOnly(work)&&!chosen.local)blocks.push(title+'：岗位要求仅限本机，不能交给外部节点。');
    const op=operation(chosen.id,role,goal);
    const required=profile(own(edit,'resources')?edit.resources:slot?.resources);
    if(Object.keys(required).length&&!chosen.local&&(required.mcp||kind!=='general'||!['codebuddy','doubao','codex_main','codex_acc1'].includes(chosen.id)))
      blocks.push(title+'：此岗位要求本机资源，外部节点尚未核准接入。');
    const item={id,title,role,task:work,input:material,output,verify,writes,needs:deps,wave,node:chosen.id,nodeName:chosen.name,
      resources:required,
      ...(op?{operation:op}:{}),
      external:!chosen.local,quota:chosen.quota,status:chosen.status,options,
      handoff:'仅传必要摘要、产物编号和 SHA-256；'+(writes.length?'限登记文件的隔离副本':'不附带源文件写权')+'。'};
    steps.push(item);return item;
  }
  const review=(deps,media=false)=>add('review','独立复核',media?'media-review':'review',
    media?['gemini_web1']:['codex_main','doubao','codebuddy'],deps,
    '按验收项独立检查，不直接改原件。退回时列一轮修订意见。','候选摘要、工件指纹、验收记录','通过或退回及理由','与产出方独立；退修后仍不通过则停止');
  if(env.hold===true){
    add('reconcile','核对原交接','receipt',['core'],[],'查原工单和现有回执，不重新派发。','原运行编号','对账结果','回件、岗位与原编号一致');
    blocks.push('送达状态不明，先对账，不新建或重发。');allowReview=false;
  } else if(kind==='code'){
    const project=env.project?.ready===true&&env.revision>0?env.project:null;
    const files=Array.isArray(project?.files)?project.files:[];
    need(files.length<=12,'一次最多核对十二个登记文件。');
    if(!files.length)blocks.push('未选择已登记项目，没有文件写权。');
    if(/(?:[a-zA-Z]:[\\/]|(?:^|\s)\/\w|\.{2}[\\/]|\\\\[^\\])/.test(goal))blocks.push('目标含路径，只有登记清单能够授予文件操作范围。');
    const tests=Array.isArray(project?.checks)?project.checks.length:0;
    if(!tests)blocks.push('尚未核对本机登记的验收项。');
    add('scope','核对修改范围','scope',['core'],[],'对照项目登记和版本，只确认要改的文件及验收项。','目标与本机登记','范围清单','提交前复查登记确认值');
    const ids=[];
    for(const [index,file] of (files.length?files:[{}]).entries()){
      const name=safeFile(file.path)?file.path:'';
      if(!name&&files.length)blocks.push('文件路径异常或不在已登记范围，不能写入。');
      const id='write'+(index+1);ids.push(id);
      add(id,name?'修改 '+name:'拟定代码改动','write',file.node?[file.node]:['codebuddy','doubao'],['scope'],
        '按目标提出最小改动，只交付所分配文件的候选内容。',name?'登记副本 · '+name:'待核对文件范围',
        '候选文本和摘要指纹','无额外文件、无凭据，候选可回退',{writes:name?[name]:[],bound:file.node});
    }
    add('tests','运行登记测试','test',['core'],ids,'在隔离副本上运行项目预先登记的验收项。','候选文件及期望值','逐项验收记录',tests?tests+' 项全部通过；失败不写回':'先登记测试及期望值');
    const reviewers=Array.isArray(project?.reviewers)?project.reviewers:[];
    if(files.length&&!reviewers.length)blocks.push('当前项目没有可核实的独立复核岗。');
    if(reviewers.length){
      const ids=[];
      for(const [i,r] of reviewers.entries()){
        const id=i?'review'+(i+1):'review';ids.push(id);
        add(id,i?'独立复核 '+(i+1):'独立复核','review',[r.node],['tests'],'检查改动、测试和授权边界；退回时给出具体原因。',
          '候选指纹、差异摘要与测试结果','核准或退回意见','复核者与开发者不共用账号组',{bound:r.node});
      }
      add('publish','核验后写回','publish',['core'],ids,'仅在全部通过后按原文件哈希复查；保留回退副本。','核准结论和登记指纹','逐文件回读结果','用户编辑优先；有冲突就停止');
    }else{
      review(['tests']);add('publish','核验后写回','publish',['core'],['review'],'核对授权与文件哈希后才能逐项写回。','验收结论','回读结果','保留原文件和回退记录');
    }
  } else if(kind==='video'||kind==='audio'){
    const video=kind==='video';
    const sound=!video||(!/(?:不|无|勿|取消)(?:要|需|加|用|需要)?(?:添加|插入|生成)?\s*(?:背景|原创)?(?:音乐|配乐|伴奏|BGM|纯器乐)|静音|(?:音乐|配乐|伴奏|BGM)(?:不要|不需要|取消)/i.test(goal)&&
      (/配乐|音乐|伴奏|纯器乐|BGM/i.test(goal)||recipe?.slots.some(s=>s.id==='music')));
    if(video){
      add('script','拆解分镜','script',['codebuddy','doubao'],[],'按受众、时长与风格拆分镜头，标明连续性与禁用素材。','目标和获准参考','分镜与时长表','画幅、时长、数量与目标一致');
      const flow=shots>3||/\bflow\b/i.test(goal);
      const route=flow?['flow_video','gemini_web1']:['gemini_web1','flow_video'];
      add('shots',shots+' 个视频片段','video',route,['script'],'按分镜逐条核对生成条件、输入素材和所需额度。','分镜和已获准的参考素材','编号视频文件及参数记录','回读真实文件并核对时长与分辨率');
      notices.push(flow?'超过三个片段或明确指定 Flow，优先规划 Flow。':'不超过三个片段，优先规划 Gemini 视频。');
    }
    if(sound)add('music','制作原创配乐','music',['flow_music'],video?['script']:[],
      '确认使用场景、长度、节奏和人声要求；不得擅自上传未获授权的参考音乐。','文字音乐简报与授权范围','可试听音频文件',
      '核对时长、音频流和授权记录');
    if(video){
      add('assemble','剪辑与导出','assemble',['owner'],sound?['shots','music']:['shots'],
        '本机检查素材并按分镜剪辑，导出到约定的新文件。','已核对的视频'+(sound?'和配乐':''),'候选成片','检查画面、时长、音轨和导出位置');
      review(['assemble'],true);
    }else if(mode==='review')review(['music']);
    blocks.push('素材授权、导出目录和任何外部上传必须逐项核实。');
  } else if(kind==='research'||kind==='image'){
    const image=kind==='image',ui=image&&/界面|原型|网页|UI/i.test(goal),poster=image&&!ui&&/品牌|海报|广告|营销/.test(goal);
    add('draft',ui?'拟定界面原型':poster?'设计宣传海报':image?'制作图像':'核对资料来源',
      ui?'ui':poster?'poster':image?'image':'research',[ui?'stitch_ui':poster?'pomelli':'gemini_web1'],[],
      image?'按用途和尺寸准备一份待核对的原创设计。':'按目标逐项查证并注明出处。','目标及获准资料',image?'图像或原型':'来源摘要和引用清单',image?'检查尺寸、文件与授权':'可回到原始出处，区分事实与推测');
    if(mode==='review')review(['draft']);
  } else {
    let parts=goal.split(/[，,；;。\n]?\s*(?:然后|接着|最后|再将|再把)\s*/).map(s=>s.replace(/[，,；;。]$/,'').trim()).filter(Boolean);
    if(!parts.length)parts=[goal];
    const separate=parts.length===1&&(/分别|并行/.test(goal)||mode==='parallel'||recipe?.slots.filter(s=>s.role==='text').length>1);
    if(separate)parts=goal.split(/(?:[，,；;、]|以及|并行处理|同时处理)/).map(s=>s.trim()).filter(Boolean);
    need(parts.length,'没有找到能独立交付的任务，请补充具体目标。');
    if(parts.length>6){parts=parts.slice(0,5).concat(parts.slice(5).join('，'));notices.push('较长目标合并成六段，请核对最后一段。')}
    const ids=[];
    for(const [i,part] of parts.entries()){
      const id='task'+(i+1);ids.push(id);
      add(id,parts.length===1?'完成目标':'任务 '+(i+1),'text',[i%2?'doubao':'codebuddy','codex_main'],i&&!separate?[ids[i-1]]:[],
        clean(part,800),i&&!separate?'前序摘要与工件指纹':'目标及已批准材料','可核对的结果摘要','满足约定范围，未附加额外操作');
    }
    if(mode==='review')review(separate?ids:[ids.at(-1)]);
  }
  const parallel=steps.some((s,i)=>steps.slice(0,i).some(p=>s.wave===p.wave));
  if(recipe){
    notices.push('使用模板「'+recipe.name+'」：只重用分工、依赖和资源规则；所有资料与权限须在当前环境重新核对。');
    if(recipe.slots.length!==steps.length||steps.some(s=>!recipe.slots.some(x=>x.id===s.id&&x.role===s.role)))
      blocks.push('新目标与模板的步骤不同，请核对新增或未沿用的岗位；不会带入旧任务。');
  }
  if(mode==='parallel'&&!parallel)notices.push('没有满足边界的独立分工，不强制并行。');
  const strategy=env.hold?'reconcile':mode==='review'?'review':parallel?'parallel':steps.length>1?'sequence':'direct';
  const reason={direct:'一个明确交付，不增加协调岗位。',sequence:ordered?'按指定顺序交接，前一步未通过就停。':'存在交付依赖或共用资源，按顺序交接。',
    parallel:'独立交付不占用相同文件和账号组。汇合后统一核对。',review:'关键产物由不同资源复核，只允许一轮退修。',reconcile:'先核对原回件，不能以无响应作为重发依据。'}[strategy];
  return {schema:1,previewOnly:true,canExecute:false,goal,kind,mode,strategy,policy,shots,
    maxRevisions:allowReview&&steps.some(s=>s.role==='review'||s.role==='media-review')?1:0,
    reason,steps,blocks:unique(blocks),notices:unique(notices),waves:Math.max(...steps.map(s=>s.wave))};
}
function example(){
  return {revision:1,nodes:['codebuddy','doubao','codex_main','gemini_web1','flow_video','flow_music'],
    project:{ready:true,files:[{path:'stage.js',node:'codebuddy'},{path:'next.js',node:'doubao'}],
      checks:['确认存盘','恢复交接'],reviewers:[{node:'codex_main'}]}};
}
// Only for comparing the preview and a server reconstruction. Never executed
// or treated as approval. Including tasks prevents an edit from being ignored.
function outline(plan){
  return {kind:plan.kind,mode:plan.mode,policy:plan.policy,goal:plan.goal,steps:plan.steps.map(
    ({id,role,node,wave,task,needs,writes,resources})=>({id,role,node,wave,task,needs,writes,resources}))};
}
module.exports={modes,kinds,strategies,inventory,generate,classify,shotCount,observations,guide,profiles,profile,example,outline,template,templates,toTemplate};
