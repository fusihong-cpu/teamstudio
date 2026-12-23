function mountSettings(host,{snapshot,write,checkLocal,roomSupport=false}){
  const q=s=>host.querySelector(s),core=studioSettings;
  const button=(id,text,primary=false)=>'<button type="button" id="'+id+'" class="ds-'+(primary?'primary':'secondary')+'">'+text+'</button>';
  const options=rows=>rows.map(([id,name])=>'<option value="'+esc(id)+'">'+esc(name)+'</option>').join('');
  const group=(n,title,text,html)=>'<section class="set-section"><div><span>'+n+'</span><h2>'+title+'</h2><p>'+text+'</p></div><div class="set-fields">'+html+'</div></section>';
  const input=(id,title,placeholder,max)=>
    '<label>'+title+'<input type="text" autocomplete="off" spellcheck="false" id="'+id+'" maxlength="'+max+'" placeholder="'+placeholder+'"></label>';
  const select=(id,title,rows)=>'<label>'+title+'<select id="'+id+'">'+options(rows)+'</select></label>';
  host.innerHTML=
    '<header class="set-title"><div><h1>设置</h1><p id="setVersion"></p></div><div class="set-buttons">'+
       button('setCancel','放弃修改')+button('setSave','保存设置',true)+'</div></header>'+
    '<p class="set-status" id="setStatus" role="status" aria-live="polite"></p>'+
    '<fieldset id="setEditable"><legend class="set-hidden">工作流和连接设置</legend>'+
    group('01','工作流默认值','用于新计划。单次改动不会改写默认设置。已有运行保持原样。',
      '<div class="set-grid">'+select('setMode','推进方式',workflowCore.modes.map(m=>[m.id,m.name]))+
      select('setPolicy','资料边界',[['review','外发前须另行核准'],['local','仅限本机']])+
      select('setRetries','入口忙时重试',[['0','不重试'],['1','最多 1 次'],['2','最多 2 次']])+
      select('setFallback','备用岗位',[['yes','可换同能力、同权限的岗位'],['no','只用原岗位']])+
      '</div><p>重试和替补只用于工作流中已确认未发送的步骤。送达不明时先核对原回件，不能再发一遍。</p>'+
      '<div class="set-buttons">'+button('setDefault','恢复工作流初始值')+'</div>')+
    group('02','本地模型','仅登记一个当前连接，不扫描设备。只连接你信任的本机服务；本机地址不保证服务离线。',
      '<label class="set-toggle"><input type="checkbox" id="setUse">登记本地模型</label>'+
      '<div id="setLocalFields"><div class="set-grid">'+select('setEngine','服务',Object.entries(core.engines).map(([k,v])=>[k,v.name]))+
      input('setLabel','显示名称','本机模型',48)+input('setOrigin','本机地址','http://127.0.0.1:11434',42)+
      input('setModel','模型 ID','可先留空，保存后读取目录',140)+'</div>'+
      '<p>只允许 127.0.0.1 或 [::1]，不含路径和密钥。保存不会联网或加载模型。自带鉴权的服务暂不支持。</p>'+
      '<label id="setModelPick" hidden>目录中的文本模型<select id="setAvailable"></select></label>'+
      '<div class="set-buttons">'+button('setInventory','读取模型目录')+button('setSample','测试固定短回复')+'</div>'+
      '<p>测试只向已加载的本地模型请求一句固定回复，不传目标、文件或历史。不会开通自动派单。</p>'+
      '<p id="setLocalState" role="status" aria-live="polite"></p></div>')+
    '</fieldset>'+
    group('03','节点和团队','首次保存会承接 4.0 的团队与节点。之后两个版本分别保存，不互相覆盖。登记不等于已授权。',
      '<dl id="setRoster"></dl><div class="set-buttons"><button class="ds-secondary" type="button" data-desk="models">管理节点与模型</button>'+
      '<button class="ds-secondary" type="button" data-desk="editor">编辑团队</button></div>')+
    group('04','文件与权限','新目标不沿用旧任务的文件、授权或签收。副本和归档分别核对。',
      '<dl><dt>项目文件</dt><dd>只允许登记范围；试跑不能修改项目。</dd><dt>资源</dt><dd>每个岗位只拿到自己本次选择的指令或摘录。</dd>'+
      '<dt>中转与桌面</dt><dd>只读登记状态，不读取密钥、不自动切号。</dd></dl>'+
      '<div class="set-buttons"><button type="button" class="ds-secondary" data-do="projects">已登记项目</button>'+
      '<button type="button" class="ds-secondary" data-desk="connections">查看连接与归档</button></div>')+
    group('05','迁移设置','只带走工作流默认值。团队与模板另行导出，目标电脑需重新登记连接。',
      '<div class="set-buttons">'+button('setExport','查看脱敏设置')+button('setImport','载入到本页')+'</div>'+
      '<label class="set-area">迁移用 JSON<textarea id="setJson" rows="5" spellcheck="false" maxlength="1200" placeholder="粘贴来自另一台工作室的脱敏设置"></textarea></label>')+
    (roomSupport?group('06','协作房间','可选功能，默认关闭。单独保存到这台电脑，不随上方设置导出。',
      '<div class="set-buttons"><button type="button" id="setRoomToggle" class="ds-secondary" role="switch" aria-checked="false" aria-label="协作房间" disabled>读取中…</button>'+
      '<button type="button" data-desk="rooms" class="ds-primary" id="setRoomOpen" hidden>进入房间</button></div>'+
      '<p id="setRoomInfo" role="status"></p><p>开关立即生效。开启不建群、不连模型。关闭保留本机记录，清空共识并阻止后续发送；已交给模型的内容无法撤回。</p>'):'');
  const save=q('#setSave'),discard=q('#setCancel'),use=q('#setUse'),engine=q('#setEngine'),alias=q('#setLabel'),
        mode=q('#setMode'),policy=q('#setPolicy'),retries=q('#setRetries'),fallback=q('#setFallback'),
        origin=q('#setOrigin'),model=q('#setModel'),inventory=q('#setInventory'),sample=q('#setSample'),
        status=q('#setStatus'),health=q('#setLocalState'),available=q('#setAvailable'),models=q('#setModelPick');
  let original=null,revision=-1,dirty=false,busy=false,sequence=0,expiry=null,editable=false;
  const message=(text,error=false)=>{status.textContent=text;status.classList.toggle('set-issue',error)};
  const workflow=()=>({mode:mode.value,policy:policy.value,retries:Number(retries.value),fallback:fallback.value==='yes'});
  const local=()=>use.checked?{engine:engine.value,label:alias.value.trim(),origin:origin.value.trim(),model:model.value.trim()}:null;
  function controls(){
    q('#setEditable').disabled=!editable||busy;
    save.disabled=!editable||busy||!dirty;
    discard.disabled=busy||!dirty;
    q('#setImport').disabled=!editable||busy;
    inventory.disabled=!editable||busy||dirty||!original?.local;
    sample.disabled=inventory.disabled||!original?.local?.model;
    q('#setLocalFields').hidden=!use.checked;
    for(const option of mode.options)option.disabled=policy.value==='local'&&['parallel','review'].includes(option.value);
  }
  function clear(){
    sequence++;clearTimeout(expiry);health.textContent=dirty?'先保存修改，再核对连接。':'尚未检查。';
    health.classList.remove('set-issue');models.hidden=true;available.replaceChildren();
  }
  function fill(w){mode.value=w.mode;policy.value=w.policy;retries.value=String(w.retries);fallback.value=w.fallback?'yes':'no'}
  function open(){
    const view=snapshot();
    if(original&&dirty&&!view.editable){editable=false;message('保存未确认。已保留草稿，请重新打开工作室核对。',true);controls();return}
    if(original&&dirty&&revision===view.revision){message('保留了此页尚未保存的修改。');controls();return}
    if(dirty&&revision!==view.revision){message('配置已变更。保留了本页草稿；请先复制修改，再放弃修改并重新核对。',true);controls();return}
    else message(view.editable?'修改后点保存。连接检查只在你点击时执行。':'安全设置只能在工作室本机独立窗口修改。');
    editable=view.editable;revision=view.revision;original=core.settings(view.settings);
    q('#setVersion').textContent=(revision?'配置版本 '+revision:'使用初始设置')+' · '+view.teams+' 支团队 · '+view.nodes.length+' 个登记节点';
    const count=re=>view.nodes.filter(id=>re.test(id)).length;
    const rows=[['桌面岗位',count(/^agydesk[123]$/)+' 个登记，须核实本次身份'],
      ['订阅与工具',count(/^(codex_main|codex_acc1|codebuddy|doubao|agy_acc[123])$/)+' 个登记，当前额度未核实'],
      ['中转站',count(/^relay$/)?'已有入口；未确认本次余额和授权':'未登记'],
      ['网页与创作',count(/^(gemini_web[1-4]|muse_web(?:[1-9]|10)|flow_music|flow_video|stitch_ui|pomelli)$/)+' 个登记，需逐项核实']];
    q('#setRoster').innerHTML=rows.map(([k,v])=>'<dt>'+k+'</dt><dd>'+v+'</dd>').join('');
    fill(original.workflow);const connection=original.local;
    use.checked=!!connection;engine.value=connection?.engine||'ollama';alias.value=connection?.label||core.engines[engine.value].name;
    origin.value=connection?.origin||core.engines[engine.value].origin;model.value=connection?.model||'';
    dirty=false;clear();controls();
  }
  function update(){
    if(busy||!editable)return;
    if(policy.value==='local'&&['parallel','review'].includes(mode.value))mode.value='auto';
    dirty=JSON.stringify({version:1,workflow:workflow(),local:local()})!==JSON.stringify(original);
    clear();controls();message(dirty?'有未保存的修改。':'没有未保存的修改。');
  }
  host.querySelector('#setEditable').addEventListener('input',event=>{
    if(event.target!==available&&event.target!==engine)update();
  });
  engine.onchange=()=>{
    origin.value=core.engines[engine.value].origin;alias.value=core.engines[engine.value].name;
    model.value='';update();
  };
  available.onchange=()=>{if(available.value){model.value=available.value;update();model.focus()}};
  q('#setDefault').onclick=()=>{fill(core.settings().workflow);update()};
  discard.onclick=()=>{dirty=false;open();message('已放弃本页修改。')};
  save.onclick=async()=>{
    if(!editable||busy||!dirty)return;
    busy=true;controls();message('正在保存并回读…');
    try{
      const data=core.settings({version:1,workflow:workflow(),local:local()});
      await write(data,revision);
      dirty=false;open();message('已保存并回读配置版本 '+revision+'。没有发起连接。');
    }catch(e){editable=snapshot().editable;message(e.message||'未能保存当前设置，请核对版本。',true)}
    finally{busy=false;controls()}
  };
  async function read(action){
    if(!editable||busy||dirty||!original.local)return;
    busy=true;clear();const ticket=sequence;controls();health.textContent='正在核对已登记的本机服务…';
    try{
      const view=await checkLocal({revision,request:crypto.randomUUID(),action});
      if(ticket!==sequence||revision!==snapshot().revision)return;
      const meta=[core.labels[view.state]||core.labels.invalid];
      if(view.reachable)meta.push('接口可达');
      if(view.visible)meta.push('已找到模型');
      if(view.loaded)meta.push('已加载');
      meta.push('本次检查 '+new Date(view.at).toLocaleTimeString());
      health.textContent=meta.join(' · ');
      health.classList.toggle('set-issue',!['ready','tested','catalog'].includes(view.state));
      const values=view.models.filter(core.modelId);
      if(values.length){
        available.innerHTML=options([['','选择后仍须保存'],...values.map(v=>[v,v])]);
        models.hidden=false;
      }
      expiry=setTimeout(()=>{if(sequence===ticket){clear();health.textContent=core.labels.stale}},180000);
    }catch{health.textContent='检查没有得到完整结果；请核对本机服务，未自动重试。';health.classList.add('set-issue')}
    finally{busy=false;controls()}
  }
  inventory.onclick=()=>read('inventory');sample.onclick=()=>read('sample');
  q('#setExport').onclick=()=>{
    const out=q('#setJson');out.value=JSON.stringify(core.portable(original),null,2);out.focus();out.select();
    message('只复制了已保存的默认值。按 Ctrl+C 可带到另一台电脑。');
  };
  q('#setImport').onclick=()=>{
    try{
      const value=JSON.parse(q('#setJson').value);
      fill(core.restore(value,original).workflow);update();message('默认值已载入本页，不改变本机连接。请核对后保存。');
    }catch{message('无法载入，请粘贴工作室导出的脱敏设置。',true)}
  };
  return {open,unsaved:()=>dirty};
}
