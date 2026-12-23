// Private desktop panel only. It owns no timer capable of starting a job:
// the clock here is for display; the host issues a separate single-use preview.
function mountSchedule(root,{call,revision,inspect}){
 const q=s=>root.querySelector(s),e=esc;
 const repeats={once:'只运行一次',daily:'每天',weekly:'每周'};
 const labels={paused:'未启用',armed:'本窗口已启用',other:'另一窗口已启用',closed:'原窗口已关闭',
  clock:'时钟变化，已停止',changed:'设置或模型已变，已停止',expired:'授权已到期',offline:'模型未就绪，已停止',
  unknown:'待核对原单',failed:'未交付',finished:'已按约定结束',missed:'已错过',busy:'前一笔未结束，已停止',
  running:'处理中',complete:'已收到完整回件'};
 const theDay=v=>new Date(v+8*3600000).toISOString();
 const when=v=>v?theDay(v).slice(0,16).replace('T',' '):'—';
 const note=(t,bad=false)=>{
   const el=q('.sc-status');el.hidden=!t;el.textContent=t;el.classList.toggle('sc-warn',bad);
 };
 const button=(op,t,id='',strong=false,disabled=false)=>`<button type="button" class="${strong?'ds-primary':'ds-secondary'}" data-sc="${op}" data-id="${e(id)}"${disabled?' disabled':''}>${e(t)}</button>`;
 const ids=({id,revision})=>({id,revision});
 let data=null,editing=null,approval=null,generation=0,visible=false,readTicket=0,busy=false,timer;
 root.innerHTML=`<div class="sc-head"><div>
   <h1>定时运行</h1><p>北京时间 · 仅在启用它的工作室窗口打开时运行。错过这一分钟不补跑。</p>
   </div><div class="sc-actions">${button('refresh','刷新')}${button('new','新建定时','',true,true)}</div></div>
   <p class="sc-status" role="status" hidden></p>
   <section class="sc-pane" aria-labelledby="scHeading" hidden></section>
   <div class="sc-list"></div>
   <div class="sc-tail">
    <h2>首次使用</h2>
    <p>先在「工作流」里选通用任务、仅限本机，使用自动编排或顺序接力，保存一至三步的文本模板。不要指定外部节点、岗位资源、文件或独立复核。再在「设置」里保存本机 Ollama 连接，手动加载目标模型。</p>
    <p>只给已核对的这一个本机模型发文本，不调用外部节点。每步最多生成 512 个词元。请仅使用你信任的本机服务，目标和回件会保存在此电脑上，不要填凭据。</p>
    <div class="sc-actions"><button data-desk="workflow" class="ds-secondary">工作流</button><button data-desk="settings" class="ds-secondary">设置</button></div>
   </div>`;
 const pane=q('.sc-pane'),container=q('.sc-list');
 function panel(title,html){
   pane.hidden=false;
   pane.innerHTML=`<h2 id="scHeading" tabindex="-1">${e(title)}</h2>`+html;
   q('#scHeading').focus();
 }
 function dismiss(){
   editing=approval=null;pane.hidden=true;pane.innerHTML='';
 }
 function stamp(row){
   const last=row.last,held=last?.state==='unknown'||last?.state==='running';
   const cycle=`${repeats[row.rule.repeat]} · ${row.rule.time}`;
   const before=last?`${when(last.at)} · ${labels[last.state]||'未核实'}`:'还没有运行';
   const actions=row.enabled?button('pause','暂停',row.id):
      held?'':button('edit','编辑',row.id)+button('preview','核对并启用',row.id,true,!data.configured);
   return `<article class="sc-item" aria-label="${e(row.template)} 定时">
     <div class="sc-line"><h2>${e(row.template)}</h2><span class="sc-badge${row.enabled?' on':''}">${e(labels[row.state]||'待核对')}</span></div>
     <p class="sc-goal">${e(row.goal)}</p>
     <dl><div><dt>计划 · ${cycle}</dt><dd>${row.rule.date}${row.rule.repeat==='once'?'':' 起'}</dd></div>
      <div><dt>下次运行</dt><dd>${row.enabled&&!row.nextAt?'本轮最后一次':when(row.nextAt)}</dd></div>
      <div><dt>上次回执</dt><dd>${e(before)}</dd></div></dl>
     ${row.enabled?`<p>截至 ${when(row.until)}，还可运行 ${row.remaining} 次。暂停会阻止下一步，不能撤回已经发给模型的内容。</p>`:''}
     ${last?.state==='unknown'?'<p class="sc-warn">没有完整签收。请核对原单，不要重复提交。</p>':''}
     <div class="sc-actions">${actions}${last?.state==='complete'?button('result','查看回件',row.id):''}${last?.id?button('inspect','运行记录',row.id):''}</div>
    </article>`;
 }
 function paint(){
   const templates=data.templates.filter(x=>x.available);
   q('[data-sc=new]').disabled=busy||!templates.length;
   const msg=!templates.length?'还没有可定时的模板。请先按下方说明保存一个通用文本工作流。':
     !data.configured?'可以先保存时间和目标。启用前，请在设置中指定本机 Ollama 模型。':'';
   const markup=(msg?'<p class="sc-help">'+e(msg)+'</p>':'')+
     (data.rows.length?data.rows.map(stamp).join(''):'<p class="sc-empty">没有定时。新建后会先保存草稿，核对并启用才会运行。</p>');
   if(container._markup===markup)return;
   const focus=container.contains(document.activeElement)?document.activeElement.dataset:null;
   container.innerHTML=markup;container._markup=markup;
   if(focus)for(const b of container.querySelectorAll('[data-sc]'))if(b.dataset.sc===focus.sc&&b.dataset.id===focus.id)b.focus({preventScroll:true});
 }
 async function refresh(gen=generation,quiet=false){
   if(!visible||gen!==generation)return;
   const ticket=++readTicket;
   try{
     const value=await call({command:'list'});
     if(!visible||gen!==generation||ticket!==readTicket)return;
     data=value;paint();
     if(!quiet)note('');
   }catch{
     if(gen===generation&&visible&&ticket===readTicket)note('没有读到最新定时状态。请刷新核对，不要重复启用。',true);
   }
 }
 function edit(row){
   const whenNew=theDay(data.now+10*60000);
   const r=row?.rule||{repeat:'once',date:whenNew.slice(0,10),time:whenNew.slice(11,16)};
   approval=null;editing={...ids(row||{id:'',revision:0}),studioRevision:data.studioRevision};
   const choices=data.templates.map(t=>`<option value="${e(t.name)}"${t.available?'':' disabled'}${t.name===row?.template?' selected':''}>${e(t.name)} · ${t.steps} 步${t.available?'':'（不适用）'}</option>`).join('');
   panel(row?'编辑定时':'新建定时',`<div class="sc-grid">
     <label>保存过的工作流<select id="scTemplate"><option value="">请选择模板</option>${choices}</select></label>
     <label>重复方式<select id="scRepeat">${Object.entries(repeats).map(([k,v])=>`<option value="${k}"${r.repeat===k?' selected':''}>${v}</option>`).join('')}</select></label>
     <label>起始日期<input type="date" id="scDate" min="2020-01-01" max="2099-12-31" value="${r.date}"></label>
     <label>北京时间<input type="time" id="scTime" value="${r.time}" step="60"></label></div>
     <label>本次目标<textarea id="scGoal" rows="3" maxlength="800" placeholder="例如：写一段开场白，然后压缩成一句话">${e(row?.goal||'')}</textarea></label>
     <p>步骤数需与模板一致。每周计划沿用起始日的星期。保存不会启用，也不会向模型发送目标。</p>
     <div class="sc-actions">${button('save','保存草稿','',true)}${button('cancel','取消')}</div>`);
 }
 function confirmPlan(r,a){
   editing=null;approval={...ids(a),preview:a.preview};
   const steps=a.steps.map((s,i)=>`<li><b>第 ${i+1} 步</b> · ${s.parents.length?'附上第 '+s.parents.map(x=>x+1).join('、')+' 步的完整回件':'无前序资料'}<pre>${e(s.task)}</pre></li>`).join('');
   panel('启用前核对',`<p>${e(r.template)} · ${repeats[r.rule.repeat]}。首次 ${when(a.nextAt)}，最多 ${a.limit} 次，有效期至 ${when(a.until)} 或本窗口关闭，以先到为准。</p>
     <p>所有步骤依次交给同一已加载的本机模型：${e(a.label)} · ${e(a.model)} · 指纹 ${e(a.fingerprint)}</p>
     <ol>${steps}</ol><p>到点会自动发送上述文本。关闭窗口后不会续发；重新打开需再次授权。模型变更、未就绪、回件不明时停止。</p>
     <p>本次核对单 60 秒内有效，且须在首次运行前确认。</p>
     <div class="sc-actions">${button('grant','仅在本窗口启用','',true)}${button('cancel','取消')}</div>`);
 }
 async function act(op,id){
   if(!visible||busy)return;
   if(op==='cancel'){dismiss();note('');return}
   if(op==='refresh'){await refresh();return}
   if(!data)return;
   const r=data.rows.find(v=>v.id===id);
   if(op==='inspect'&&r?.last?.id)return inspect(r.last.id);
   if(!['new','edit','save','preview','grant','pause','result'].includes(op))return;
   const gen=generation;
   const current=()=>visible&&gen===generation;
   ++readTicket;busy=true;note('');root.setAttribute('aria-busy','true');
   try{
     if(!['pause','result'].includes(op)&&data.studioRevision!==revision())throw Error('工作流版本已变化。请重新打开工作室再核对。');
     if(op==='new'||op==='edit'){edit(r);return}
     if(op==='preview'){
       note('正在核对本机模型，不发送目标…');
       const a=await call({command:op,...ids(r)});
       if(current()){confirmPlan(r,a);note('')}
       return;
     }
     if(op==='result'){
       const a=await call({command:op,...ids(r)});
       if(current()){
         editing=approval=null;
         panel('本机回件 · '+when(a.at),`<p>已核对步骤和回件完整性，内容质量仍需你判断。</p>
         ${a.outputs.map((t,i)=>`<h3>第 ${i+1} 步</h3><pre>${e(t)}</pre>`).join('')}${button('cancel','关闭')}`);
       }
       return;
     }
     if(op==='save'){
       if(!editing)return;
       const value=k=>q('#sc'+k).value;
       if(!value('Template')||q('#scTemplate').selectedOptions[0]?.disabled)throw Error('请选择适用的工作流。');
       await call({command:op,...editing,template:value('Template'),goal:value('Goal').trim(),
        rule:{date:value('Date'),time:value('Time'),repeat:value('Repeat')}});
     }else if(op==='grant'){
       if(!approval)return;
       const a=approval;approval=null;
       await call({command:op,...a});
     }else await call({command:op,...ids(r)});
     if(current()){
       dismiss();note(({save:'已保存草稿，尚未启用。',grant:'已在本窗口启用。',pause:'已暂停，后续步骤不再发送。'})[op]);
       await refresh(gen,true);
     }
   }catch(err){
     if(!current())return;
     if(op==='grant')dismiss();
     note(err?.message||'请先刷新核对原记录。',true);
     if(['pause','grant','save'].includes(op))await refresh(gen,true);
   }finally{if(current()){busy=false;root.setAttribute('aria-busy','false');if(data)paint()}}
 }
 root.addEventListener('click',event=>{
   const b=event.target.closest('[data-sc]');
   if(b&&!b.disabled)act(b.dataset.sc,b.dataset.id);
 });
 root.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.isComposing&&!pane.hidden)act('cancel','')});
 function leave(){
   visible=false;generation++;busy=false;clearInterval(timer);dismiss();note('');
   root.setAttribute('aria-busy','false');
   container.innerHTML='';container._markup=null;data=null;q('[data-sc=new]').disabled=true;
 }
 function enter(){
   if(visible)return;
   visible=true;generation++;note('正在读取定时记录…');
   refresh();timer=setInterval(()=>{if(!document.hidden&&!busy)refresh(generation,true)},12000);
 }
 return {enter,leave};
}
