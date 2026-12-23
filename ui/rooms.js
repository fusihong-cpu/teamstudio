// Standalone owner surface. A read can refresh a receipt, never submit a turn.
function mountRooms(host,{call,field,stage}){
 const q=id=>host.querySelector('#'+id),e=esc;
 const toggle=field('setRoomToggle'),info=field('setRoomInfo'),nav=field('roomNav'),open=field('setRoomOpen');
 const options=(rows,selected='')=>Object.entries(rows).map(([key,v])=>`<option value="${e(key)}"${key===selected?' selected':''}>${e(v)}</option>`).join('');
 const button=(op,label,id='',css='ds-secondary',params='')=>
  `<button type="button" class="${css}" data-rm="${op}" data-id="${e(id)}"${params}>${e(label)}</button>`;
 const sub=(op,label,id,pressed=false)=>button(op,label,id,'rm-link',' aria-pressed="'+pressed+'"');
 const stateLabels={waiting:'已发，等回复',queued:'等候中',unknown:'未核实，请核对原单。未重发。',unsent:'未发出，请核对配置与模型。'};
 const when=v=>new Date(v).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 let data=null,feed=null,selected=[],approval=null,editing=null,verified=null,uncertain=null;
 let alive=false,busy=false,toggling=false,generation=0,sequence=0,readSeq=0,timer,activeId='',page='';
 const drafts=new Map(),expired={};
 host.innerHTML=`<div class="rm-top"><div><h1>协作房间</h1><p>本机文本讨论 · 点名才回答，回复不会继续派单。</p></div>
   <div class="rm-row">${button('refresh','刷新')}<button type="button" class="ds-secondary" data-desk="settings">设置</button></div></div>
   <p id="rmNotice" role="status" aria-live="polite" hidden></p>
   <fieldset id="rmControls"><legend class="rm-hidden">房间与成员</legend>
   <div class="rm-layout">
    <aside class="rm-side">
      <div class="rm-row rm-between"><h2>我的房间</h2>${button('new','新建房间','','rm-link')}</div>
      <div id="rmCreate" hidden><label>房间名称<input type="text" id="rmName" autocomplete="off" maxlength="32" placeholder="给讨论起个名字"></label>
      <div class="rm-row">${button('create','建立','','ds-primary')}${button('cancel-new','取消','','rm-link')}</div></div>
      <nav id="rmIndex" aria-label="选择房间"></nav>
      <div id="rmRoster" hidden></div>
    </aside>
    <div class="rm-main">
      <section id="rmEmpty"><h2>开一个本机讨论</h2><p>新建房间可直接记笔记。需要成员回答时，先在设置中登记本机 Ollama，并自行加载模型。</p></section>
      <section id="rmEdit" aria-labelledby="rmEditorTitle" hidden></section>
      <div id="rmMeeting" hidden>
       <div id="rmAudience"></div>
       <section id="rmPins" aria-label="允许分享的群内摘录" hidden></section>
       <div id="rmTranscript" role="log" tabindex="0" aria-label="当前对话记录" aria-live="polite" aria-relevant="additions text"></div>
       <div class="rm-compose">
        <div id="rmTargets" role="group" aria-label="从当前成员点名"></div>
        <label for="rmText" id="rmTo"></label><textarea rows="3" id="rmText" autocomplete="off" spellcheck="false" maxlength="1600" aria-describedby="rmTip"></textarea>
        <div class="rm-row rm-between"><p id="rmTip"></p>${button('preview','核对消息','','ds-primary')}</div>
        <div id="rmApproval" hidden></div>
       </div>
      </div>
    </div>
   </div></fieldset>
   <p class="rm-foot">记录只保存在本机，不是加密保险箱。本机地址不保证模型服务离线。请勿粘贴凭据或未获准使用的材料。</p>`;
 const input=q('rmText'),editor=q('rmEdit'),controls=q('rmControls');
 const note=(s,bad=false)=>{
   const n=q('rmNotice');n.textContent=s;n.hidden=!s;n.classList.toggle('rm-bad',bad);
 };
 function cancel(){
   approval=null;q('rmApproval').hidden=true;q('rmApproval').replaceChildren();
   input.readOnly=false;
   const b=host.querySelector('[data-rm="preview"]');if(b)b.hidden=false;
 }
 function clear(){
   clearTimeout(timer);drafts.clear();selected=[];cancel();feed=null;input.value='';editing=verified=uncertain=null;
   controls.disabled=busy;
   for(const id of ['rmEdit','rmRoster','rmIndex','rmAudience','rmTranscript','rmPins','rmTargets'])q(id).replaceChildren();
   q('rmRoster').hidden=editor.hidden=q('rmCreate').hidden=q('rmMeeting').hidden=true;
   q('rmTo').textContent=q('rmTip').textContent=q('rmName').value='';
   q('rmEmpty').hidden=false;
 }
 function indicator(value){
   data=value;
   nav.hidden=open.hidden=!value?.enabled;
   toggle.disabled=!value||toggling;
   toggle.setAttribute('aria-checked',String(!!value?.enabled));
   toggle.textContent=value?.enabled?'已开启 · 关闭房间':'未开启 · 开启房间';
   info.textContent=value?.enabled?'已在本机开启。只把核准的问题和群内摘录给选中的模型。':'关闭时不显示导航入口。';
   if(!value?.enabled){
     clear();activeId='';controls.hidden=true;
     if(alive)note('协作房间已关闭。可在设置中重新开启。');
   }
 }
 async function sync(){
   if(toggling)return;
   const seq=++sequence;
   toggle.disabled=true;
   try{
     const value=await call({command:'state'});
     if(seq===sequence)indicator(value);
   }catch{
     if(seq!==sequence)return;
     indicator(null);info.textContent='未能核实开关。请重新打开设置。';
   }
 }
 toggle.onclick=async()=>{
   if(toggling||toggle.disabled||!data)return;
   const before=data;
   toggling=true;toggle.disabled=true;++sequence;
   let failed=false;
   try{await call({command:'toggle',key:before.key,enabled:!before.enabled})}catch{failed=true}
   finally{toggling=false;await sync()}
   if(failed&&data)info.textContent='已重新读取实际开关状态，请以当前显示为准。';
 };
 const desc=m=>[data.agents[m.agent],m.model,data.efforts[m.effort],data.personas[m.persona]].join(' · ');
 const composeKey=()=>[feed.id,feed.audience,feed.channel].join(':');
 function remember(){
   if(!feed)return;
   if(input.value||selected.length)drafts.set(composeKey(),{text:input.value,selected:selected.slice()});
   else drafts.delete(composeKey());
 }
 function index(){
   q('rmIndex').innerHTML=data.rooms.map(r=>button('choose',r.name,r.id,'rm-room',' aria-current="'+(activeId===r.id?'true':'false')+'"')).join('')||
    '<p>尚无房间</p>';
 }
 function roster(){
   const people=feed.members;
   q('rmRoster').hidden=false;
   q('rmRoster').innerHTML=`<div class="rm-row rm-between"><h2>成员 · ${people.length}</h2>${button('add','添加成员','','rm-link',people.length>=8?' disabled':'')}</div>
    ${sub('public','群内讨论','',!feed.channel)}
    ${people.map(m=>`<div class="rm-seat">
      <div class="rm-row rm-between"><strong>${e(m.name)}</strong>${button('edit','编辑',m.id,'rm-link',' aria-label="编辑 '+e(m.name)+'"')}</div>
      <p>${e(desc(m))}</p>${sub('dm','单聊 · '+m.name,m.id,m.id===feed.channel)}
     </div>`).join('')||'<p>先加成员，或在群里记下第一条想法。</p>'}`;
 }
 function renderAudience(){
   const direct=feed.members.find(m=>m.id===feed.channel);
   q('rmAudience').innerHTML=`<div class="rm-row rm-between"><h2>${e(direct?'与 '+direct.name+' 单聊':feed.name)}</h2>
     <span class="rm-kind">${direct?'仅此席位':'群内讨论'}</span></div>
     <p>${direct?'只发送当前私信，不附群记录、共识或早先私聊。':'本群可见。选中的成员收到本条问题和你置顶的摘录，不会收到全部历史。'}</p>`;
   q('rmPins').hidden=!!direct||!feed.pins.length;
   q('rmPins').innerHTML=feed.pins.length?'<strong>共享摘录 · '+feed.pins.length+'/3</strong>'+feed.pins.map(pin=>
    `<div class="rm-row rm-between"><span>${e(pin.invalid?'原件无法核对，请撤下。':pin.text)}</span>${button('unpin','撤下',pin.reference,'rm-link')}</div>`).join(''):'';
   input.placeholder=direct?'只向 '+direct.name+' 提问':'写下问题，或不点名存为群内笔记';
   q('rmTargets').hidden=!!direct||!feed.members.length;
   q('rmTargets').innerHTML=direct?'':feed.members.map(m=>sub('mention','@'+m.name,m.id,selected.includes(m.id))).join('');
   const names=selected.map(k=>feed.members.find(m=>m.id===k)?.name).filter(Boolean);
   q('rmTo').textContent=direct?'私信 · '+direct.name:names.length?'请 '+names.join('、')+' 回答':'仅存本群 · 无人回答';
   q('rmTip').textContent=direct?'按 Ctrl + Enter 预览。':'点击上方成员点名，最多 4 位。仅输入 @ 不发送。';
 }
 function actions(text,ref,old){
   if(old||feed.channel||!text)return '';
   const shared=feed.pins.some(p=>p.reference===ref);
   return '<div class="rm-row rm-tools">'+(text.length<=160?button(shared?'unpin':'pin',shared?'撤下摘录':'设为共享摘录',ref,'rm-link'):'')+
    (text.length<=800?button('draft','带到工作流',ref,'rm-link'):'')+'</div>';
 }
 function transcript(force=false){
   const el=q('rmTranscript'),nearBottom=el.scrollHeight-el.clientHeight-el.scrollTop<60;
   const line=(author,text,meta,actions,mine=false)=>`<article class="rm-line${mine?' rm-own':''}">
     <div><strong>${e(author)}</strong> <span>${e(meta)}</span></div><div class="rm-body">${e(text)}</div>${actions}</article>`;
   let html=feed.older?button('older','较早的消息',feed.older,'rm-link'):'';
   for(const t of feed.turns){
     if(t.unavailable){html+='<p>一条记录无法核对，已禁止分享。</p>';continue}
     const recipients=feed.channel?'私信':t.replies.map(r=>'@'+r.seat.name).join(' ')||'笔记';
     html+=line('你',t.body,when(t.at)+' · '+recipients+(t.old?' · 旧名单':''),actions(t.body,t.id+':u',t.old),true);
     t.replies.forEach((r,i)=>{
       const status=r.state==='answered'?'已收件':stateLabels[r.state]||'待核对';
       html+=line(r.seat.name,r.text||status,desc(r.seat),actions(r.text,t.id+':'+i,t.old));
     });
   }
   if(page)html+=button('latest','回到最新','','rm-link');
   if(!html)html='<p class="rm-first">这里还没有发言。</p>';
   if(el.innerHTML!==html)el.innerHTML=html;
   if(force||nearBottom)el.scrollTop=el.scrollHeight;
 }
 function paint(frame,newPage='',force=false){
   // Drafts belong to one exact roster. A quick re-enable must not restore
   // a message, preselected recipient or form from the previous audience.
   if(feed&&frame.id===feed.id&&frame.audience!==feed.audience)clear();
   const moved=!feed||frame.id!==feed.id||frame.channel!==feed.channel||frame.audience!==feed.audience;
   if(moved||frame.stamp!==feed.stamp)cancel();
   if(moved){remember();editor.hidden=true;editing=verified=null;editor.replaceChildren()}
   feed=frame;activeId=feed.id;page=newPage;
   if(moved){
     const entry=drafts.get(composeKey());input.value=entry?.text||'';selected=entry?.selected||[];
   }
   index();roster();renderAudience();transcript(force||moved);
   q('rmEmpty').hidden=true;q('rmMeeting').hidden=!editor.hidden;
 }
 const read=(ask,id,channel='',before='')=>ask({command:'read',id,channel,before});
 async function refresh(ask,id=activeId,channel=feed?.channel||''){
   const value=await ask({command:'state'});
   indicator(value);if(!value.enabled)return;
   controls.hidden=false;index();q('rmCreate').hidden=!!value.rooms.length;
   const target=value.rooms.find(r=>r.id===id)||value.rooms[0];if(!target)return;
   const current=await read(ask,target.id);
   if(channel&&current.members.some(m=>m.id===channel))paint(await read(ask,target.id,channel));
   else paint(current);
 }
 function tick(){
   clearTimeout(timer);if(!alive||!data?.enabled||busy||!feed)return;
   const waiting=!uncertain&&editor.hidden&&!page&&feed.turns.some(t=>t.replies.some(r=>['queued','waiting'].includes(r.state)));
   timer=setTimeout(async()=>{
     if(document.hidden){tick();return}
     // Do not blur the composer while waiting on a receipt. New user actions
     // invalidate older polls, including pending responses from private seats.
     const seq=++readSeq,frame=feed,gen=generation;
     const current=()=>alive&&!busy&&gen===generation&&seq===readSeq&&feed===frame;
     try{
       const value=await call({command:'state'});
       if(!current())return;
       if(!value.enabled){indicator(value);return}
       if(value.rooms.find(r=>r.id===frame.id)?.audience!==frame.audience){
         clear();indicator(value);index();
         note('成员或开关已变化，已清除原名单的草稿和确认。请重新选择房间。');return;
       }
       if(value.key!==data.key){indicator(value);index()}
       if(waiting){
         const fresh=await read(call,frame.id,frame.channel);
         if(!current())return;
         if(fresh.stamp!==frame.stamp)paint(fresh);
         else if(JSON.stringify(fresh.turns)!==JSON.stringify(frame.turns)){feed=fresh;transcript()}
       }
     }catch{if(current()&&!uncertain)note('自动刷新未成功，请手动刷新回件。',true)}
     finally{if(gen===generation&&seq===readSeq)tick()}
   },waiting?1250:9000);
 }
 async function run(fn,op=''){
   if(!alive||busy||(uncertain&&op!=='refresh'))return;
   const token=generation;
   busy=true;++readSeq;clearTimeout(timer);controls.disabled=true;note('');
   const ask=async args=>{
     if(!alive||generation!==token)throw expired;
     const value=await call(args);
     if(!alive||generation!==token)throw expired;
     return value;
   };
   try{await fn(ask)}
   catch(err){
     if(err!==expired&&alive&&token===generation){
       cancel();
       if(op==='post'&&feed)uncertain=feed.stamp;
       if(uncertain)note('提交结果尚未核实。请先点上方“刷新”查看原记录，勿重复发送。',true);
       else note(err?.message||'请重新核对本机记录。',true);
     }
   }finally{
     if(alive&&generation===token){
       busy=false;controls.disabled=!!uncertain;
       if(op==='new')q('rmName').focus();
       if((op==='add'||op==='edit')&&!editor.hidden)q('rmAlias').focus();
       if(op==='preview'&&approval)q('rmApproval').focus();
       if(['cancel','mention','dm','public'].includes(op)&&!q('rmMeeting').hidden)input.focus();
       tick();
     }
   }
 }
 function edit(m){
   cancel();verified=null;editing=m||{id:''};
   editor.hidden=false;q('rmMeeting').hidden=true;
   editor.innerHTML=`<h2 id="rmEditorTitle">${m?'更换成员':'添加本机成员'}</h2>
    <p>仅从设置中登记的 Ollama 读取已加载模型。成员变更会清空本群摘录。${m?'更换后是新席位，不会继承私聊。':''}</p>
    <div class="rm-grid"><label>称呼<input id="rmAlias" value="${e(m?.name||'')}" maxlength="32" autocomplete="off"></label>
     <label>本机 Agent<select id="rmAgent">${options(data.agents,m?.agent)}</select></label>
     <label>人设<select id="rmPersona">${options(data.personas,m?.persona)}</select></label>
     <div class="rm-read">${button('models','读取本机模型')}</div>
     <label>已加载模型<select id="rmModel" disabled><option value="">请先读取</option></select></label>
     <label>思考请求<select id="rmEffort" disabled><option value="default">模型默认</option></select></label>
    </div>
    <p id="rmLevels">选择模型后核对原生档位；没有元数据时不指定强度。</p>
    <div class="rm-row">${button('save-seat',m?'确认更换':'加入讨论','','ds-primary',' disabled')}${button('finish-edit','取消')}
      ${m?button('remove','移出房间',m.id,'rm-link'):''}</div>
    <div id="rmRemove" hidden></div>`;
 }
 async function verify(ask){
   const model=q('rmModel').value;
   verified=null;q('rmEffort').disabled=true;host.querySelector('[data-rm="save-seat"]').disabled=true;
   if(!model)return;
   const receipt=await ask({command:'verify',id:feed.id,audience:feed.audience,model});
   verified=receipt;
   const levels=receipt.levels;
   q('rmEffort').innerHTML=options(Object.fromEntries(levels.map(k=>[k,data.efforts[k]])),editing.model===model?editing.effort:'default');
   q('rmEffort').disabled=levels.length===1;
   q('rmLevels').textContent=levels.length>1?'选项来自本机服务。实际请求将带所选参数，不能据此断言内部强度。':'服务没有可核实的可调档位，按模型默认执行。';
   host.querySelector('[data-rm="save-seat"]').disabled=false;
 }
 function confirmation(v){
   approval=v;input.readOnly=true;
   host.querySelector('[data-rm="preview"]').hidden=true;
   const count=v.recipients.length,panel=q('rmApproval');panel.hidden=false;panel.tabIndex=-1;
   panel.innerHTML=`<h3>${count?(v.channel?'确认单聊':'确认点名'):'保存笔记'}</h3>
     <p>${count?'仅发给下列本机成员，各一次。':'只在本机房间中记录，不发给模型。'}</p>
     ${v.recipients.map(m=>`<div><strong>${e(m.name)}</strong> · ${e(desc(m))}</div>`).join('')}
     <div class="rm-body">${e(v.body)}</div>
     ${v.reference.length?'<p>一并发送的参考资料</p>'+v.reference.map(t=>'<div class="rm-body">'+e(t)+'</div>').join(''):''}
     <div class="rm-row">${button('post',count?'确认发送给 '+count+' 位':'确认保存','','ds-primary')}${button('cancel','继续修改')}</div>`;
   panel.scrollIntoView({block:'nearest'});
 }
 async function command(op,key,ask){
   const id=feed?.id,audience=feed?.audience,channel=feed?.channel||'',stamp=feed?.stamp;
   if(op==='refresh'){
     await refresh(ask);
     if(uncertain&&feed){
       if(uncertain!==feed.stamp){
         input.value='';selected=[];drafts.delete(composeKey());renderAudience();
         note('对话有新记录，请先核对最后一条的内容和状态。');
       }else note('尚未看到新增记录。确认上一条未送达后再操作。');
       uncertain=null;
     }
     return;
   }
   if(op==='new'){q('rmCreate').hidden=false;return}
   if(op==='cancel-new'){q('rmName').value='';q('rmCreate').hidden=true;return}
   if(op==='create'){
     const created=await ask({command:'create',key:data.key,name:q('rmName').value.trim()});
     q('rmName').value='';await refresh(ask,created.id,'');note('已建立本机房间。');return;
   }
   if(op==='choose'||op==='dm'||op==='public'){
     cancel();editor.hidden=true;editing=verified=null;
     const frame=await read(ask,op==='choose'?key:id,op==='dm'?key:'');
     paint(frame,'',true);return;
   }
   if(op==='older'||op==='latest'){
     const before=op==='older'?key:'';
     paint(await read(ask,id,channel,before),before,true);return;
   }
   if(op==='add'||op==='edit'){edit(op==='edit'?feed.members.find(m=>m.id===key):null);return}
   if(op==='finish-edit'){
     editor.hidden=true;editor.replaceChildren();editing=verified=null;q('rmMeeting').hidden=false;return;
   }
   if(op==='models'){
     verified=null;host.querySelector('[data-rm="save-seat"]').disabled=true;
     const result=await ask({command:'models',id,audience});
     if(!result.models.length)throw Error('没有已加载的本机文本模型。请检查设置和本地服务。');
     const choice=result.models.includes(editing.model)?editing.model:result.models.length===1?result.models[0]:'';
     q('rmModel').innerHTML=options(Object.fromEntries([['','选择模型'],...result.models.map(x=>[x,x])]),choice);
     q('rmModel').disabled=false;await verify(ask);return;
   }
   if(op==='verify')return verify(ask);
   if(op==='save-seat'){
     if(!verified||verified.model!==q('rmModel').value)throw Error('请重新选择模型。');
     await ask({command:'seat',id,audience,replace:editing.id,token:verified.token,name:q('rmAlias').value.trim(),
       agent:q('rmAgent').value,persona:q('rmPersona').value,effort:q('rmEffort').value});
     await refresh(ask,id,'');note('已更新成员。旧名单的共识不再分享。');return;
   }
   if(op==='remove'){
     const box=q('rmRemove');box.hidden=false;
     box.innerHTML='<p>移出后旧席位的私聊不会转给新席位，也不再从此页打开。记录仍留本机。</p>'+button('confirm-remove','确认移出',key);
     return;
   }
   if(op==='confirm-remove'&&key===editing?.id){
     await ask({command:'remove',id,audience,replace:key});await refresh(ask,id,'');note('此席位已移出。');return;
   }
   if(op==='mention'&&!channel){
     cancel();
     if(selected.includes(key))selected=selected.filter(k=>k!==key);
     else if(selected.length>=4)throw Error('一条发言最多选择 4 位。');
     else selected.push(key);
     renderAudience();return;
   }
   if(op==='pin'||op==='unpin'){
     await ask({command:'pin',id,stamp,reference:key,keep:op==='pin'});
     paint(await read(ask,id));note(op==='pin'?'已置顶。从下一条群内点名开始分享。':'已撤下。');return;
   }
   if(op==='draft'){
     const item=await ask({command:'draft',id,stamp,reference:key});
     if(!stage(item.text))throw Error('工作流已有目标、模板或未确认的修改。请先处理原草稿，不会覆盖。');
     return;
   }
   if(op==='cancel'){cancel();return}
   if(op==='preview'){
     const text=input.value.trim();if(!text)throw Error('请先输入内容。');
     const value=await ask({command:'preview',id,channel,stamp,text,to:channel?[channel]:selected.slice()});
     confirmation(value);return;
   }
   if(op==='post'&&approval){
     const token=approval.token;
     cancel();
     const result=await ask({command:'post',token});
     input.value='';selected=[];drafts.delete(composeKey());
     paint(await read(ask,id,channel),'',true);
     note(result.requested?'已登记 '+result.requested+' 个席位，以下方回件为准。':'笔记已保存，未请求模型。');
   }
 }
 host.addEventListener('click',event=>{
   const b=event.target.closest('[data-rm]');if(!b||!host.contains(b)||b.disabled)return;
   event.preventDefault();
   run(ask=>command(b.dataset.rm,b.dataset.id,ask),b.dataset.rm);
 });
 host.addEventListener('change',ev=>{if(ev.target.id==='rmModel')run(ask=>command('verify','',ask))});
 input.addEventListener('keydown',ev=>{
   if(ev.key==='Enter'&&(ev.ctrlKey||ev.metaKey)&&!ev.isComposing&&!approval&&!ev.repeat){ev.preventDefault();run(ask=>command('preview','',ask),'preview')}
 });
 function enter(){
   if(alive)return;
   ++generation;alive=true;busy=false;controls.hidden=false;note('');
   return run(ask=>refresh(ask,activeId,''));
 }
 function leave(){++generation;alive=false;busy=false;clear();note('')}
 return {sync,enter,leave};
}
