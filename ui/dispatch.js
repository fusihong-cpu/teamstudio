function mountDispatch(host,api,current){
 const names={codebuddy:'WorkBuddy',doubao:'豆包',codex_main:'Codex 主号',codex_acc1:'Codex 分身'};
 const q=s=>host.querySelector(s);
 const target=t=>t.name+' · '+(t.model||'客户端默认')+(t.effort?' · '+({low:'低',medium:'中',high:'高'})[t.effort]:'');
 const list=(entries,selected)=>entries.map(([id,name])=>'<option value="'+esc(id)+'"'+(id===selected?' selected':'')+'>'+esc(name)+'</option>').join('');
 const supported=s=>Object.hasOwn(names,s.node)&&['text','review'].includes(s.role)&&!s.resources.mcp;
 const same=(a,b)=>a===b||a.startsWith('codex_')&&b.startsWith('codex_');
 let generation=0,config={},request='',busy=false,sent=false,approval=null,expiry=0,version='';
 function clear(){
   generation++;approval=null;request='';sent=false;busy=false;clearTimeout(expiry);config={};version='';
   host.hidden=true;host.replaceChildren();
 }
 function message(text,fail=false){
   const info=q('#wfDispatchStatus');if(!info)return;
   info.textContent=text;info.classList.toggle('wf-issue',fail);
 }
 function discard(){
   clearTimeout(expiry);approval=null;
   const area=q('#wfConfirm');if(area){area.hidden=true;area.replaceChildren()}
   if(q('#wfInspect'))q('#wfInspect').hidden=false;
 }
 function sync(){
   if(host.hidden||!q('#wfInspect'))return;
   const ctx=current();
   if(!ctx.valid&&!sent){discard();message('分工或登记有改动，请先应用并重新核对。')}
   const disabled=busy||sent||ctx.waiting||!ctx.valid||!request;
   q('#wfInspect').disabled=disabled;
   for(const el of host.querySelectorAll('select'))el.disabled=disabled;
   if(q('#wfSubmit'))q('#wfSubmit').disabled=disabled||!approval||!q('#wfAllow').checked;
   if(q('#wfBack'))q('#wfBack').disabled=busy||sent;
   if(q('#wfAllow'))q('#wfAllow').disabled=disabled;
 }
 function build(){
   const {plan,snapshot}=current(),previous=config,stamp=version;
   clear();
   if(!plan||snapshot.example||!snapshot.revision)return;
   host.hidden=false;
   const project=plan.kind==='code',eligible=plan.policy==='review'&&(project?!!snapshot.project:
      plan.kind==='general'&&!snapshot.project&&plan.steps.every(supported));
   if(!eligible){
     const note=plan.policy==='local'?'仅限本机，已关闭外发。':project?'读取并选择登记项目后，可核对开发与写回。':
       plan.kind==='general'?'正式文本派单支持 WorkBuddy、豆包、Codex 主号和分身。请移除 MCP 工具、浏览器节点或项目选择。':
       '媒体和网页任务需在专用团队中逐项核准。此处可试跑交接。';
     host.innerHTML='<p class="wf-boundary">'+esc(note)+'</p>';return;
   }
   const id=generation;
   version=JSON.stringify([plan.goal,snapshot.revision]);
   request=globalThis.crypto?.randomUUID?.()||'';
   const rows=project?'':plan.steps.map(step=>{
     const key=step.id,prev=previous[key],sameChoice=version===stamp&&prev?.node===step.node;
     const choice=config[key]=sameChoice?prev:{node:step.node,model:'',effort:'',backup:''};
     const options=[['','客户端默认'],...api.models(step.node).filter(m=>typeof m==='string'&&/^[a-z0-9][a-z0-9_.:-]{0,115}$/i.test(m)).map(m=>[m,m])];
     const backups=[['','无候补'],...Object.entries(names).filter(([node])=>step.options.some(o=>o.id===node&&!o.disabled)&&!same(node,step.node)).map(([node,label])=>[node,label+' · 默认'])];
     return `<div class="wf-recipient" data-seat="${esc(key)}">
       <div><b>${esc(step.title)}</b><small>${esc(step.nodeName)}</small></div>
       <label>模型<select data-choice="model">${list(options,choice.model)}</select></label>
       ${step.node.startsWith('codex_')?'<label>推理强度<select data-choice="effort">'+list([['','客户端默认'],['low','低'],['medium','中'],['high','高']],choice.effort)+'</select></label>':''}
       <label>发送前不可用时<select data-choice="backup">${list(backups,choice.backup)}</select></label>
     </div>`;
   }).join('');
   host.innerHTML=`<div class="wf-live-head"><div><h3>${project?'开发与写回':'正式派单'}</h3>
     <p>${project?'仅使用登记的文件、验收项和团队。修改分工需重新登记。':'每岗最多调用一次。候补仅用于发送前确认主程序不可用的情况。'}</p></div>
     <button id="wfInspect" class="ds-primary" type="button">${project?'核对文件与写入':'核对派单'} ${ic('next')}</button></div>
     ${rows?'<details id="wfRecipients"><summary>选择模型、强度和候补 · '+plan.steps.length+' 岗</summary>'+rows+'</details>':''}
     <div id="wfDispatchStatus" aria-live="polite" role="status"></div>
     <div id="wfConfirm" hidden></div>`;
   host.onchange=e=>{
     if(id!==generation)return;
     const el=e.target,key=el.dataset.choice;
     if(key){config[el.closest('[data-seat]').dataset.seat][key]=el.value;discard();message('选项已修改，请重新核对。')}
     sync();
   };
   q('#wfInspect').onclick=async()=>{
     const ctx=current();
     if(busy||sent||!ctx.valid||ctx.waiting||!request||id!==generation)return;
     busy=true;sync();message('正在本机核对登记信息…');
     try{
       const choices=Object.fromEntries(Object.entries(config).map(([key,{node,...pick}])=>[key,pick]));
       const input={draft:{...ctx.snapshot,request},choices,projectSeal:project?ctx.projectSeal:''};
       const ticket=await api.send({action:'preview',input},ctx.snapshot.revision);
       if(id!==generation||!current().valid)return;
       if(!ticket?.token||ticket.request!==request||!ticket.summary?.rows?.length)throw Error('派单清单不完整，未发送。');
       approval=ticket;show(ticket,id);
     }catch(e){if(id===generation)message(e.message||'无法核对，未发送。',true)}
     finally{if(id===generation){busy=false;sync()}}
   };
   sync();
 }
 function show(ticket,id){
   const {rows,project,goal}=ticket.summary,area=q('#wfConfirm');
   q('#wfInspect').hidden=true;message('');
   if(q('#wfRecipients'))q('#wfRecipients').open=false;
   const recipients=rows.map(r=>`<li>
       <b>${r.wave} · ${esc(r.title)} → ${esc(target(r.target))}</b>
       ${r.backups.length?'<p>发送前候补 · '+esc(target(r.backups[0]))+(!r.target.installed?'（主程序不可用，将使用候补）':!r.backups[0].installed?'（当前不可用）':'')+'</p>':''}
       <p>${esc(r.task)}</p>
       <small>${r.gate?'独立复核 · 接收目标与交付':project?'接收目标及指定文件':'只接收本岗要求'+(r.receives.length?'及直接上游交付':'')}${r.receives.length?' · '+esc(r.receives.join('、')):''}</small>
       ${r.notes.map(n=>'<p class="wf-excerpt">'+esc(workflowCore.profiles[n.kind][n.id])+' · '+esc(n.content)+'</p>').join('')}
     </li>`).join('');
   area.innerHTML=`<h3 tabindex="-1">本次提交 · 最多 ${rows.length} 次调用</h3>
     <p class="wf-dispatch-goal">${esc(goal)}</p>
     ${project?'<div class="wf-scope-note"><b>'+esc(project.path)+'</b><p>写回文件 · '+esc(project.files.join('、'))+'</p><p>本机验收 · '+esc(project.checks.join('、'))+'</p><small>登记指纹 '+esc(project.confirmation.slice(0,16))+'…</small></div>':''}
     <ol>${recipients}</ol>
     <p>核对有效期 5 分钟。使用所列订阅，消耗对应额度。型号是请求选项，额度与实际响应以客户端为准。送达不明时停止，不重发。</p>
     <label class="wf-consent"><input id="wfAllow" type="checkbox">${project?'同意向上述客户端提交目标和登记代码，测试与独立复核均通过后写回所列文件并保留备份。':'同意把所列资料发给指定客户端，按依赖传递每份最多 2400 字符的交付。'}</label>
     <div class="wf-buttons"><button class="ds-secondary" type="button" id="wfBack">返回调整</button>
       <button type="button" id="wfSubmit" class="ds-primary" disabled>${project?'确认开发与写回':'确认并派单'}</button></div>`;
   area.hidden=false;area.querySelector('h3').focus();
   expiry=setTimeout(()=>{if(generation===id&&approval===ticket&&!sent){discard();message('本次核对已过期，未发送。请重新核对。');sync()}},Math.max(0,ticket.until-Date.now()));
   q('#wfBack').onclick=()=>{if(busy||sent)return;discard();sync();q('#wfInspect').focus()};
   q('#wfSubmit').onclick=async()=>{
     const ctx=current();
     if(id!==generation||sent||busy||ctx.waiting||!ctx.valid||ticket!==approval||!q('#wfAllow').checked)return;
     sent=true;busy=true;clearTimeout(expiry);sync();message('正在提交。请勿重复派单。');
     try{
       const result=await api.send({action:'start',request,token:ticket.token,approved:true},ctx.snapshot.revision);
       if(id===generation)message('已提交 · '+result.id.slice(0,8)+'。在运行台查看交付。');
     }catch(e){if(id===generation)message(e.message||'请核对原运行，勿重复提交。',true)}
     finally{if(id===generation){busy=false;sync()}}
   };
 }
 return {build,clear,sync};
}
