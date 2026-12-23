// The only write the other side can request is one pending, fixed suggestion.
// Closing this dialog requests revocation; the owner also enforces its own TTL.
function makeDotHandoff({enabled,dock,call,modal,fieldView,btn,names,current,inspect}){
 if(!enabled)return {entry:()=>'',click:()=>{}};
 const actions={review_result:'复核已交付的成果',reconcile_only:'仅核对原单和回执',inspect_blocker:'检查阻塞原因',check_dependencies:'核对排队依赖'};
 const entry=job=>job?.projectJob===true&&job.project?'<div class="dot-line"><span>仅共享这条项目记录的状态摘要</span>'+btn('dot-preview','与 Dot 交接','ds-secondary')+'</div>':'';
 const q=id=>dock.querySelector('#dot'+id);
 let session=null,timer,expiry;
 function rpc(x,command,extra={}){
   return call('dot_review',{command,id:x.id,...(x.view?{view:x.view}:{}),...extra});
 }
 function active(x){return x===session&&current()===x.id&&dock.open&&q('Section')}
 function discard(x){
   if(x.view)rpc(x,'revoke').catch(()=>{});
 }
 function reset(){
   clearTimeout(timer);clearTimeout(expiry);
   const x=session;session=null;
   if(x)discard(x);
 }
 dock.addEventListener('close',reset);
 window.addEventListener('pagehide',reset);
 function render(title,body,controls){
   modal(title,'<div id="dotSection">'+body+'<div class="ds-controls">'+controls+'</div></div>','Dot · 本机交接');
 }
 function summary(c){
   const job=c.queue[0],receipt=c.receipts[0];
   return fieldView('将共享的内容',[
    '项目 P1 · '+c.project.files+' 个登记文件，'+c.project.checks+' 项验收',
    '流程 W1 · '+c.workflow.steps.map(s=>s.roles+' 岗').join(' → '),
    '原单 Q01 · '+names[job.state]+'，已完成 '+job.completedStages+' 个阶段',
    '本机接单 '+receipt.localIntakes+' 份，核实 '+receipt.verifiedStages+' 个阶段，缺失 '+receipt.gaps+' 项',
    receipt.disposition==='reconcile_only'?'送达或结果待核，只能对账。':'签收和复核分别记录。'
   ].join('\n'));
 }
 function unavailable(x){
   if(!active(x))return;
   reset();
   render('本次交接已停止','<p>未确认当前授权或原单已有变化。请返回原记录核对，不要重复提交。没有派发任务。</p>',btn('dismiss','返回运行台','ds-secondary'));
 }
 function display(x,c){
   if(!active(x))return;
   const a=c.queue[0].proposal;
   const end=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(c.expiresAt);
   const instruction='请在连接本机后读取 TeamStudio 交接码 '+x.view+'（dot.cjs read）'+(a?'，可留一条“'+actions[a]+'”待审建议。':'，只读，不提交建议。');
   render(a?'等待一条建议':'只读交接已打开',
     '<p class="ds-subtle">将下句发给已连接这台电脑的 Dot。请保留此窗口，最迟北京时间 '+end+' 失效。已读内容不能收回。</p>'+
     '<div id="dotInvitation">'+fieldView('发给 Dot 的说明',instruction)+'</div>'+
     btn('dot-select','选中说明','ds-secondary')+
     '<p role="status" aria-live="polite" id="dotStatus">等待本机工具读取</p>'+
     '<div id="dotAction"></div>'+summary(c),
     btn('dot-status','查看状态','ds-secondary')+btn('dot-revoke','撤销交接','ds-secondary'));
   expiry=setTimeout(()=>unavailable(x),Math.max(1,c.expiresAt-Date.now()));
   q('Status').setAttribute('tabindex','-1');q('Status').focus();
   watch(x);
 }
 function watch(x){
   clearTimeout(timer);
   if(active(x)&&!x.confirmation)timer=setTimeout(()=>document.hidden?watch(x):status(x),5000);
 }
 async function status(x){
   if(!active(x)||!x.view||x.busy)return;
   x.busy=true;
   try{
     const r=await rpc(x,'status');
     if(!active(x))return;
     if(r.state==='pending_local_review'&&r.confirmation&&r.receipt?.action===x.allowed){
       clearTimeout(timer);
       q('Status').textContent='本机工具建议：'+actions[x.allowed]+'。确认只打开这条原单，不派发或验收。';
       if(x.confirmation!==r.confirmation){
         x.confirmation=r.confirmation;
         q('Action').innerHTML=btn('dot-take','确认接手 · 打开原单','ds-primary');
       }
     }else if(['read','waiting'].includes(r.state)&&!x.confirmation){
       q('Status').textContent=r.state==='read'?'本机工具已请求读取，不代表 Dot 已确认。':'等待本机工具读取';
       watch(x);
     }else unavailable(x);
   }catch{unavailable(x)}finally{x.busy=false}
 }
 async function click(op){
   if(op==='dot-preview'){
     reset();
     const x=session={id:current()};
     const t=await rpc(x,'preview');
     if(session!==x||current()!==x.id)return;
     if(t.view){
       x.view=t.view;x.allowed=t.card.queue[0].proposal;
       render('核对已有交接','正在读取…','');
       return display(x,t.card);
     }
     x.preview=t.preview;
     const permit=t.availableAction?'<label class="dot-option"><input type="checkbox" id="dotAllow">允许一条待审建议：'+actions[t.availableAction]+'</label>':'<p class="ds-subtle">按当前状态仅可只读交接。</p>';
     render('预览项目摘要',summary(t)+
       '<p>开放后，同一电脑、同一用户下的本机工具可在 5 分钟内读取这份摘要。不含文件名、正文、路径、账号或密钥。</p>'+
       '<p class="ds-subtle">这不是 Dot 身份配对或自动通知。交接不允许修改原件、调用模型或派发任务。</p>'+permit,
       btn('dismiss','取消','ds-secondary')+btn('dot-grant','开放 5 分钟','ds-primary'));
     return;
   }
   const x=session;
   if(!x||!active(x))return;
   if(op==='dot-grant'&&x.preview&&!x.view&&!x.busy){
     const mayPropose=q('Allow')?.checked===true;
     x.busy=true;
     if(q('Allow'))q('Allow').disabled=true;
     try{
       const t=await rpc(x,'grant',{preview:x.preview,mayPropose});
       x.view=t.view;x.allowed=t.card.queue[0].proposal;
       if(!active(x))return discard(x);
       display(x,t.card);
     }catch{unavailable(x)}finally{x.busy=false}
   }
   if(op==='dot-status')return status(x);
   if(op==='dot-select'&&x.view){
     const text=q('Invitation')?.querySelector('pre');
     if(text){const range=document.createRange(),selection=window.getSelection();range.selectNodeContents(text);selection.removeAllRanges();selection.addRange(range)}
   }
   if(op==='dot-revoke'&&x.view&&!x.taking){
     x.taking=true;clearTimeout(timer);
     let receipt;
     try{receipt=await rpc(x,'revoke')}catch{}
     if(!active(x))return;
     const ok=receipt?.state==='revoked'&&receipt.dispatched===false;
     x.view=null;reset();
     render(ok?'已撤销交接':'未确认撤销',ok?'<p>新的读取和建议已停止。已经读过的摘要不能收回。</p>':'<p>请核对本机窗口。本次交接最迟会在原定时间自动失效。</p>',btn('dismiss','关闭','ds-secondary'));
   }
   if(op==='dot-take'&&x.view&&x.confirmation&&!x.taking){
     x.taking=true;
     let r;
     try{r=await rpc(x,'take',{confirmation:x.confirmation})}catch{return unavailable(x)}
     if(!active(x))return;
     if(r.state!=='open_original'||r.dispatched!==false||r.id!==x.id||r.action!==x.allowed)return unavailable(x);
     x.view=null;reset();
     await inspect(x.id);
   }
 }
 return {entry,click};
}
