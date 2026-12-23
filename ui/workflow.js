function mountWorkflow(host,{registry,projects,trial,catalog,defaults,dispatch}){
  const query=sel=>host.querySelector(sel),{modes,kinds,strategies}=workflowCore;
  const selectRows=map=>Object.entries(map).map(([key,label])=>`<option value="${esc(key)}">${esc(label)}</option>`).join('');
  host.innerHTML=`
    <header class="wf-heading">
      <div><h1>编排工作流</h1><p>从目标到分工，先看清每一步。</p></div>
      <span class="wf-private">${ic('check')} 本机预览 · 不自动派发</span>
    </header>
    <section class="wf-composer" aria-label="生成工作流">
      <div class="wf-line">
        <label class="wf-caption" for="workflowGoal">工作目标</label>
        <div class="wf-samples"><button id="wfCode" type="button">代码示例</button>
        <button id="wfVideo" type="button">视频示例</button></div>
      </div>
      <div id="wfPrompt">
        <textarea rows="2" id="workflowGoal" maxlength="1600" placeholder="输入你想完成的事，或键入 / 选择推进方式"
          aria-describedby="wfHint" aria-controls="wfModes" aria-haspopup="listbox" aria-autocomplete="list"
          spellcheck="false" autocomplete="off"></textarea>
        <div id="wfModes" role="listbox" aria-label="推进方式" hidden></div>
        <div class="wf-toolrow">
          <button type="button" id="wfMode" aria-controls="wfModes" aria-expanded="false" aria-haspopup="listbox"></button>
          <select id="wfKind" aria-label="目标类型">${selectRows(kinds)}</select>
          <select id="wfPolicy" aria-label="资料边界"><option value="review">外发前须核准</option><option value="local">仅限本机</option></select>
          <button class="ds-primary" type="button" id="wfGenerate">生成工作流 ${ic('next')}</button>
        </div>
      </div>
      <div class="wf-scope">
        <p id="wfHint">键入 / 选模式。预览不联网、不写项目、不消耗额度。</p>
        <button id="wfDefaults" type="button">恢复默认</button>
        <button id="wfRead" type="button">读取已登记项目</button>
        <select id="wfProject" hidden aria-label="已登记项目"></select>
      </div>
      <div id="wfDemo" hidden><span>演示数据 · 不代表本机已接入</span><button type="button" id="wfExit">退出示例</button></div>
      <div id="wfStatus" role="status" aria-live="polite" aria-atomic="true"></div>
    </section>
    <details id="wfTemplatesBox"></details>
    <details id="wfGuide"><summary>工具能力与连接边界</summary><div></div></details>
    <section id="wfPreview" aria-label="工作流预览" hidden>
      <div id="wfSummary"></div>
      <div id="wfRun"><p>本机核对岗按分工试跑，记录每步实际取用的资源。<br>不调用外部模型，不生成媒体或修改项目。</p>
        <button type="button" class="ds-secondary" id="wfTrial">本机试跑</button></div>
      <section id="wfDispatch" hidden aria-label="核对正式派单"></section>
      <div class="wf-board"><div id="wfMap" role="group" aria-label="工作流步骤"></div>
      <section id="wfDetail" aria-label="调整当前步骤"></section></div>
      <details id="wfCheck"><summary></summary><div></div></details>
    </section>
    <div id="wfIntro"><b>先判断，再分工</b><p>简单目标直接处理。能独立完成且不共用文件与账号的任务才安排并行；有依赖的按顺序交接。</p></div>`;
  const goal=query('#workflowGoal'),modeBtn=query('#wfMode'),menu=query('#wfModes');
  const kind=query('#wfKind'),policy=query('#wfPolicy'),picker=query('#wfProject'),read=query('#wfRead');
  const preview=query('#wfPreview'),status=query('#wfStatus'),detail=query('#wfDetail');
  let mode='auto',cursor=0,composing=false,demo=false,list=[],selected='',request=0,stamp='',plan=null,edits={},changed=false;
  let used=false,waiting=false,trialRequest='',snapshot=null,recipes;
  let explicit=false,parked=null;
  const start=query('#wfTrial');
  const liveRun=dispatch?mountDispatch(query('#wfDispatch'),dispatch,()=>({
    plan,snapshot,changed,waiting,valid:!!plan&&!changed&&stamp===JSON.stringify(source())&&snapshot?.revision===registry().revision,
    projectSeal:source().project?.confirmation||''
  })):null;
  function syncActions(){
    liveRun?.sync();
    recipes?.sync();
    start.disabled=!plan||changed||used||waiting||plan.strategy==='reconcile'||!trialRequest;
    start.textContent=waiting?'正在提交…':used?'请先核对运行记录':'本机试跑';
  }
  function say(message,error=false){status.textContent=message;status.classList.toggle('wf-error',error)}
  function modeName(){return modes.find(m=>m.id===mode).name}
  function label(){
    modeBtn.textContent='/  '+modeName()+'  ▾';modeBtn.setAttribute('aria-label','选择推进方式，当前为'+modeName());
  }
  function disabled(m){
    return policy.value==='local'&&['parallel','review'].includes(m.id)?'仅限本机，没有独立的外部岗位':'';
  }
  function highlight(){
    for(const [i,item] of [...menu.children].entries())item.setAttribute('aria-selected',String(i===cursor));
    const active=menu.children[cursor];
    if(active){goal.setAttribute('aria-activedescendant',active.id);active.scrollIntoView({block:'nearest'})}
  }
  function closeMenu(){
    menu.hidden=true;goal.removeAttribute('aria-activedescendant');modeBtn.setAttribute('aria-expanded','false');
  }
  function openMenu(){
    if(composing)return;
    menu.innerHTML=modes.map(m=>`<div id="wfOpt-${m.id}" role="option" aria-disabled="${!!disabled(m)}">
      <strong>${esc(m.name)}</strong><small>${esc(disabled(m)||m.hint)}</small></div>`).join('');
    cursor=modes.findIndex(m=>m.id===mode);
    if(disabled(modes[cursor]))cursor=0;
    menu.hidden=false;modeBtn.setAttribute('aria-expanded','true');
    goal.focus({preventScroll:true});highlight();
  }
  function reset(message=''){
    plan=null;changed=false;selected='';edits={};stamp='';
    snapshot=null;trialRequest='';liveRun?.clear();syncActions();
    preview.hidden=true;query('#wfIntro').hidden=false;
    query('#wfMap').replaceChildren();detail.replaceChildren();say(message);
  }
  function pick(i){
    const m=modes[i];
    if(!m||disabled(m))return;
    const diff=mode!==m.id;explicit=true;mode=m.id;label();closeMenu();
    if(goal.value==='/')goal.value='';
    if(diff)reset();
    say('已选择'+modeName()+'。');goal.focus();
  }
  goal.addEventListener('compositionstart',()=>{composing=true;closeMenu()});
  goal.addEventListener('compositionend',()=>{composing=false});
  goal.addEventListener('input',e=>{
    reset();
    if(goal.value==='/'&&!composing&&!e.isComposing&&e.inputType==='insertText'&&e.data==='/')openMenu();
    else closeMenu();
  });
  goal.addEventListener('keydown',e=>{
    if(e.isComposing||composing||e.keyCode===229||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    if(menu.hidden)return;
    if(['ArrowDown','ArrowUp'].includes(e.key)){
      e.preventDefault();
      const d=e.key==='ArrowDown'?1:-1;
      do{cursor=(cursor+d+modes.length)%modes.length}while(disabled(modes[cursor]));
      highlight();
    }else if(e.key==='Enter'){e.preventDefault();pick(cursor)}
    else if(e.key==='Escape'){e.preventDefault();closeMenu()}
    else if(e.key==='Tab'||e.key==='ArrowRight'||e.key==='ArrowLeft')closeMenu();
  });
  menu.addEventListener('mousedown',e=>e.preventDefault());
  menu.addEventListener('click',e=>{
    const target=e.target.closest('[role=option]');
    if(target)pick([...menu.children].indexOf(target));
  });
  modeBtn.addEventListener('click',()=>menu.hidden?openMenu():closeMenu());
  const outside=e=>{if(e.target!==goal&&!menu.contains(e.target)&&!modeBtn.contains(e.target))closeMenu()};
  document.addEventListener('pointerdown',outside);document.addEventListener('focusin',outside);
  function demoMode(value){
    demo=value;query('#wfDemo').hidden=!demo;read.disabled=demo;picker.hidden=demo||!list.length;picker.value='';
    showGuide();
    request++;
  }
  function source(){
    if(demo)return workflowCore.example();
    const live=registry();return {...live,project:list.find(p=>p.id===picker.value)||null};
  }
  const badges={verified:'回件已验证',unavailable:'暂不可用',candidate:'候选'};
  function describe(tool){
    const rows=[['适用',tool.when],['输入',tool.inputs],['输出',tool.outputs],['验收',tool.checks],['限制',tool.limits]];
    return '<dl>'+rows.map(([label,values])=>'<dt>'+label+'</dt><dd>'+values.map(esc).join('；')+'</dd>').join('')+'</dl>';
  }
  function showGuide(){
    const rows=workflowCore.guide(source());
    query('#wfGuide>div').innerHTML='<p>'+(demo?'示例登记，不代表当前环境。':'按已保存配置和所选运行的可核验回件标记。')+
      '有历史回件不等于当前已授权。展开查看具体操作。</p>'+
      rows.map(n=>'<details data-capability="'+esc(n.id)+'"><summary>'+esc(n.name)+'<span>'+badges[n.status]+
        ' · '+n.tools.length+' 项</span></summary><p>'+esc(n.reason)+(n.nodes.length?'。登记：'+n.nodes.map(esc).join('、'):'')+
        '</p>'+n.tools.map(tool=>'<h4>'+esc(tool.name)+'</h4>'+describe(tool)).join('')+'</details>').join('');
  }
  function sample(which){
    if(changed){say('请先应用或放弃当前步骤的修改。',true);return}
    if(!demo)parked={goal:goal.value,kind:kind.value,mode,policy:policy.value,explicit,edits,
      template:recipes.get(),project:picker.value,revision:registry().revision};
    closeMenu();recipes.forget();reset();demoMode(true);mode='auto';label();kind.value='auto';policy.value='review';policy.disabled=false;
    goal.value=which==='code'?'修复代码中的保存提示和断点恢复，运行登记测试后交独立复核。':'制作 4 个雨后城市镜头，剪成 30 秒短片，配一段原创钢琴配乐。';
    generate();
  }
  query('#wfCode').onclick=()=>sample('code');query('#wfVideo').onclick=()=>sample('video');
  query('#wfExit').onclick=()=>{
    if(!demo)return;
    const draft=parked;parked=null;
    closeMenu();demoMode(false);reset();policy.disabled=false;
    goal.value=draft?.goal||'';kind.value=draft?.kind||'auto';
    const same=draft?.revision===registry().revision;
    if(!same){list=[];picker.hidden=true;picker.replaceChildren()}
    if(draft&&(draft.goal||draft.explicit||draft.template||draft.project)){
      mode=draft.mode;policy.value=draft.policy;explicit=draft.explicit;
      if(same){
        recipes.restore(draft.template);policy.disabled=recipes.get()?.policy==='local';
        if(draft.project&&list.some(p=>p.id===draft.project&&p.ready))picker.value=draft.project;
        if(!draft.template||recipes.get())edits=draft.edits;
      }
      label();
    }else applyDefaults();
    say(same?'已退出示例，示例内容不会进入当前流程。':'本机登记已变化，请重新选择模板与项目。');
    goal.focus();
  };
  read.onclick=async()=>{
    const now=registry(),id=++request;
    if(demo||!now.revision){say('请先保存团队配置，再读取本机登记项目。',true);return}
    read.disabled=true;list=[];picker.hidden=true;reset('正在核对本机登记项目…');
    try{
      const result=await projects();
      if(id!==request||demo)return;
      if(now.revision!==registry().revision){say('团队配置已变化，请重新读取。',true);return}
      list=result.map(p=>({id:p.id,name:p.name,ready:p.ready===true,confirmation:p.confirmation||'',checks:(p.checks||[]).map(()=>true),
        files:(p.files||[]).map(f=>({path:f.path,node:f.node})),reviewers:(p.reviewers||[]).map(r=>({node:r.node}))}));
      picker.innerHTML='<option value="">不关联项目</option>'+list.map(p=>`<option value="${esc(p.id)}" ${p.ready?'':'disabled'}>${esc(p.name)}${p.ready?'':' · 未就绪'}</option>`).join('');
      picker.hidden=!list.length;
      say(list.length?'已读取登记范围。选择项目后重新生成；不会执行任务。':'尚未登记代码项目。');
    }catch{if(id===request)say('无法读取登记范围，未授予任何文件写权。',true)}
    finally{if(id===request)read.disabled=false}
  };
  for(const el of [kind,policy,picker])el.onchange=()=>{
    if(el===policy)explicit=true;
    closeMenu();reset();if(disabled(modes.find(m=>m.id===mode))){mode='auto';label();say('已按资料边界切回自动编排。')}
    if(el===picker&&el.value)kind.value='code';
    if(recipes.get()&&kind.value!==recipes.get().kind){
      recipes.forget();policy.disabled=false;say('类型已变更，重新从空白流程开始。');
    }
  };
  function generate(nextEdits=edits){
    closeMenu();
    if(changed&&nextEdits===edits){say('请先应用或放弃当前步骤的修改。',true);return}
    const env=source();
    try{
      if(!goal.value.trim()||goal.value.trim()==='/')throw Error('请先填写具体目标。');
      const input={goal:goal.value,mode,kind:kind.value,policy:policy.value,edits:nextEdits};
      if(recipes.get())input.template=recipes.get();
      const next=workflowCore.generate(input,env);
      plan=next;stamp=JSON.stringify(env);edits=nextEdits;changed=false;
      snapshot={revision:registry().revision,example:demo,project:picker.value,input,outline:workflowCore.outline(plan)};
      trialRequest=globalThis.crypto?.randomUUID?.()||'';used=false;syncActions();
      if(!plan.steps.some(s=>s.id===selected))selected=plan.steps[0].id;
      render();liveRun?.build();say('已生成 '+plan.steps.length+' 步。当前仅为预览，不会启动任务。');
    }catch(e){say(e.message||'未能生成预览。',true)}
  }
  query('#wfGenerate').onclick=()=>generate();
  start.onclick=async()=>{
    if(start.disabled||waiting||used||!plan||changed)return;
    if(stamp!==JSON.stringify(source())||snapshot.revision!==registry().revision){reset('登记信息已变化，请重新生成。');return}
    const ticket=trialRequest;waiting=true;used=true;syncActions();
    try{
      await trial({...snapshot,request:ticket});
      if(ticket===trialRequest&&plan)say('本机试跑已建立，可在运行记录中核对岗位回件。');
    }catch(e){if(ticket===trialRequest)say(e.message||'请先核对运行记录，勿重复提交。',true)}
    finally{waiting=false;syncActions()}
  };
  function render(){
    preview.hidden=false;query('#wfIntro').hidden=true;
    const title=strategies[plan.strategy];
    query('#wfSummary').innerHTML=`<div><h2>${esc(title)} <span>${esc(kinds[plan.kind])} · ${plan.steps.length} 步</span></h2>
      <p>${esc(plan.reason)}</p></div><a href="#wfCheck">${plan.blocks.length?'待核对 '+plan.blocks.length+' 项':'查看核验条件'}</a>`;
    const groups=[];
    for(let i=1;i<=plan.waves;i++){
      const steps=plan.steps.filter(s=>s.wave===i);
      groups.push(`<div class="wf-wave"><span>${String(i).padStart(2,'0')}</span><div>
        ${steps.map(s=>`<button type="button" data-step="${esc(s.id)}" aria-pressed="${s.id===selected}">
          <span>${esc(s.title)}</span><small>${esc(s.nodeName)}</small></button>`).join('')}
      </div></div>`);
    }
    query('#wfMap').innerHTML=groups.join('');
    const checks=query('#wfCheck');checks.querySelector('summary').textContent='执行前核对 · '+plan.blocks.length+' 项';
    checks.querySelector('div').innerHTML='<ul>'+[...plan.blocks,...plan.notices].map(n=>`<li>${esc(n)}</li>`).join('')+
      `<li>${plan.policy==='local'?'仅限本机；不上传材料。':'未核准之前不得外发。'}确认前不会提交任务。</li></ul>`;
    query('#wfSummary a').onclick=e=>{e.preventDefault();checks.open=true;checks.querySelector('summary').focus()};
    inspect();
  }
  function inspect(){
    const step=plan.steps.find(s=>s.id===selected),allowed=step.options;
    const rows=[['输入',step.input],['输出',step.output],['验收',step.verify],['交接',step.handoff]];
    const labels={persona:'人设',skill:'Skill',mcp:'MCP',knowledge:'知识库'};
    const selectors=Object.entries(labels).map(([key,label])=>'<label>'+esc(label)+
      '<select data-resource="'+key+'"><option value="">不使用</option>'+selectRows(workflowCore.profiles[key])+'</select></label>').join('');
    detail.innerHTML=`<h3>${esc(step.title)}</h3>
      <label for="wfAgent">负责节点</label><select id="wfAgent">${allowed.map(o=>`<option value="${esc(o.id)}"${o.disabled?' disabled':''}${o.id===step.node?' selected':''}>${esc(o.name)}${o.reason?' · '+esc(o.reason):''}</option>`).join('')}</select>
      <p class="wf-note">${step.external?'候选 · 账号和额度待核对':step.node==='owner'?'尚需指定可用节点或人工核对':'本机处理 · 不授予外部写权'}</p>
      <label for="wfTask">具体任务</label><textarea id="wfTask" rows="3" maxlength="800">${esc(step.task)}</textarea>
      <fieldset id="wfResources"><legend>本步资源</legend><div>${selectors}</div>
        <p class="wf-note">试跑可使用固定只读工具。正式文本派单仅带核准的人设、Skill 与知识摘录，发送前可逐项查看。</p></fieldset>
      <div id="wfChanges" hidden><button type="button" id="wfApply" class="ds-primary">应用修改</button><button type="button" id="wfCancel">放弃修改</button></div>
      <dl>${rows.map(([name,value])=>`<dt>${name}</dt><dd>${esc(value)}</dd>`).join('')}</dl>`;
    if(step.status==='verified'&&step.external)query('.wf-note').textContent='历史节点回件已验证 · 当次授权和额度仍待核对';
    if(step.operation){
      const operation=document.createElement('details');
      operation.id='wfAction';operation.open=true;
      operation.innerHTML='<summary>'+esc(step.operation.name)+'</summary>'+describe(step.operation);
      detail.append(operation);
    }
    const agent=query('#wfAgent'),task=query('#wfTask');
    const controls=[...detail.querySelectorAll('select[data-resource]')];
    const choices=()=>Object.fromEntries(controls.filter(s=>s.value).map(s=>[s.dataset.resource,s.value]));
    const mark=()=>{changed=task.value!==step.task||agent.value!==step.node||controls.some(s=>(step.resources[s.dataset.resource]||'')!==s.value);
      query('#wfChanges').hidden=!changed;syncActions()};
    for(const s of controls){s.value=step.resources[s.dataset.resource]||'';s.onchange=mark}
    syncActions();
    task.oninput=mark;agent.onchange=mark;
    query('#wfCancel').onclick=()=>{changed=false;inspect();say('已放弃未应用的修改。');query('#wfTask').focus()};
    query('#wfApply').onclick=()=>{
      const next={...edits,[step.id]:{node:agent.value,task:task.value,resources:choices()}};
      generate(next);
      if(!changed){say('已重新核对节点分工和交接顺序。');query('#wfTask').focus()}
    };
  }
  query('#wfMap').onclick=e=>{
    const button=e.target.closest('button[data-step]');
    if(!button||!plan)return;
    if(changed){say('请先应用或放弃当前步骤的修改。',true);query('#wfApply').focus();return}
    selected=button.dataset.step;
    for(const b of query('#wfMap').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===button));
    inspect();say('当前步骤：'+detail.querySelector('h3').textContent);
    if(host.clientWidth<720)detail.querySelector('select').focus({preventScroll:false});
  };
  function applyDefaults(){
    explicit=false;
    const next=defaults();
    mode=next.mode;policy.value=recipes?.get()?.policy==='local'?'local':next.policy;
    if(disabled(modes.find(m=>m.id===mode)))mode='auto';
    label();
  }
  applyDefaults();
  query('#wfDefaults').onclick=()=>{
    if(changed){say('请先应用或放弃当前修改。',true);return}
    closeMenu();applyDefaults();reset('已按工作流默认值重置方式和资料边界；未改变设置。');
  };
  let revision=registry().revision,initial=JSON.stringify(defaults());
  recipes=mountRecipes(query('#wfTemplatesBox'),{catalog,current:()=>plan,changed:()=>changed,
    choose:row=>{
      closeMenu();reset();demoMode(false);parked=null;goal.value='';kind.value=row?.kind||'auto';
      policy.disabled=row?.policy==='local';
      if(row){
        explicit=true;mode=row.mode;policy.value=row.policy;
        if(disabled(modes.find(m=>m.id===mode)))mode='auto';
        label();
      }else applyDefaults();
      goal.focus();
      say(row?'正在使用「'+row.name+'」。请输入新目标。':'请填写新目标。');
    },saved:()=>{
      revision=registry().revision;
      if(plan&&!used&&!waiting&&!changed)generate();
    }
  });
  return { stageRoom(text){
    if(typeof text!=='string'||!text.trim()||text.length>800||demo||waiting||goal.value||plan||changed||recipes.get()||picker.value)return false;
    closeMenu();reset();explicit=true;mode='auto';kind.value='general';policy.value='local';label();
    goal.value=text;
    say('已带入一条公开讨论，当前仅限本机。先核对文字，再生成预览。');
    return true;
  }, enter(){
    closeMenu();const next=registry().revision;
    if(!demo&&(next!==revision||plan&&stamp!==JSON.stringify(source()))){
      list=[];picker.hidden=true;picker.replaceChildren();reset('登记信息已变化，请重新生成。');
    }
    if(initial!==JSON.stringify(defaults())){
      initial=JSON.stringify(defaults());
      if(!explicit&&!goal.value&&!picker.value&&!recipes.get()&&!demo)applyDefaults();
      else say('默认值已更新。当前草稿保留原选择，可点“恢复默认”。');
    }
    revision=next;recipes.refresh();showGuide();
    if(!goal.value)goal.focus({preventScroll:true});
  }};
}
