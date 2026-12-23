// One display for all Studio views. It cannot start a provider check, write
// preferences, select a route, or pass amounts into a model conversation.
function makeQuotaView({read,core,enabled}) {
  if(!enabled)return {start(){},trigger(){return ''}};
  let view=core.blank('loading'),panel,active=false,sequence=0,busy=false,wake,expiry,opener,page=0,latest=0;
  const perPage=14;
  const names={live:'实时',cached:'缓存',unavailable:'未读到'};
  const fmt=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const q=id=>panel.querySelector('#qv'+id);
  function badge(){
    const live=core.primary(view),amount=live?core.amount(live):'—';
    const label='额度详情，Codex 5 小时'+(live?'剩余 '+amount:'暂无实时读数');
    return {html:'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 15a8 8 0 1 1 14 0M10 12l4-5"/><circle cx="10" cy="12" r="1"/></svg>'+
      '<span class="qv-label">额度</span><b>'+esc(amount)+'</b>',label,mode:live?'live':'none'};
  }
  function trigger(){
    const b=badge();
    return '<button type="button" class="qv-trigger" aria-controls="quotaPanel" aria-expanded="false" aria-haspopup="dialog" data-qv="'+b.mode+'" aria-label="'+esc(b.label)+'" title="'+esc(b.label)+'">'+b.html+'</button>';
  }
  function paint(){
    const b=badge();
    for(const element of document.querySelectorAll('.qv-trigger')){
      if(element.title!==b.label){
        element.title=b.label;element.setAttribute('aria-label',b.label);
        element.innerHTML=b.html;element.dataset.qv=b.mode;
      }
      element.setAttribute('aria-expanded',String(panel.open));
    }
    if(!panel.open)return;
    const usable=view.rows.filter(row=>row.state!=='unavailable'),hidden=view.rows.length-usable.length;
    const order=Object.keys(core.products);
    usable.sort((a,b)=>order.indexOf(a.product)-order.indexOf(b.product)||a.slot.localeCompare(b.slot)||(a.minutes||0)-(b.minutes||0));
    const count=usable.length,total=Math.max(1,Math.ceil(count/perPage));
    page=Math.min(Math.max(0,page),total-1);
    const rows=usable.slice(page*perPage,(page+1)*perPage);
    const head=view.generatedAt?'本机摘要 · '+fmt.format(view.generatedAt):core.messages[view.reason];
    q('Stamp').textContent=head;
    const hiddenByProduct={};
    for(const r of view.rows)if(r.state==='unavailable')hiddenByProduct[r.product]=(hiddenByProduct[r.product]||0)+1;
    const liveCount=usable.filter(r=>r.state==='live').length;
    q('State').textContent=busy?'正在读取本机摘要…':count?
      [liveCount?'实时 '+liveCount+' 项':'',count-liveCount?'缓存 '+(count-liveCount)+' 项':'',hidden?'未读到 '+hidden+' 项':''].filter(Boolean).join(' · '):
      (view.generatedAt?core.messages[view.reason]:'没有可展示的额度');
    // Keep keyboard focus while the one outstanding read suppresses activation.
    q('Refresh').setAttribute('aria-disabled',String(busy));
    let list='',last='';
    for(const row of rows){
      if(last!==row.product){
        last=row.product;
        list+='<h3>'+core.products[last]+'</h3>';
      }
      const meter=row.unit==='%'?'<meter min="0" max="100" value="'+row.value+'" aria-label="剩余百分比"></meter>':'';
      list+='<div class="qv-row" data-state="'+row.state+'"><div class="qv-row-head"><span>'+esc(core.label(row))+'</span><b>'+esc(core.amount(row))+'</b></div>'+
        meter+'<div class="qv-sub"><span>'+names[row.state]+'</span><time>'+fmt.format(row.sampledAt)+' 采样</time>'+
        (row.resetAt?'<time>'+fmt.format(row.resetAt)+' 重置</time>':'')+'</div></div>';
    }
    if(!count)list='<div class="qv-none"><b>'+esc(core.messages[view.reason])+'</b><p>只读取正在运行、已开启共享的 QuotaView 摘要。不启动应用，也不代查账号。</p></div>';
    q('List').innerHTML=list;
    q('Walker').hidden=total===1;
    q('Prev').disabled=page===0;q('Next').disabled=page===total-1;
    q('Page').textContent=(page+1)+' / '+total;
    q('Missing').textContent=hidden?'未读到：'+Object.entries(hiddenByProduct).map(([id,n])=>core.products[id]+' '+n+' 项').join('、')+'。':'';
    q('Missing').hidden=!hidden;
  }
  function display(next){
    clearTimeout(expiry);
    const now=Date.now();view=core.select(next,now);
    paint();
    const instant=core.nextChange(view,now);
    if(active&&Number.isFinite(instant))expiry=setTimeout(()=>display(view),Math.max(1,instant-now));
  }
  async function refresh(){
    if(!active||busy)return;
    clearTimeout(wake);
    const request=++sequence;busy=true;paint();
    let next;
    try{next=await read()}catch{next=core.blank('missing')}
    if(!active||request!==sequence)return;
    busy=false;
    next=core.select(next,Date.now());
    if(next.generatedAt&&next.generatedAt<latest)next=core.blank('invalid_time');
    else if(next.generatedAt)latest=next.generatedAt;
    display(next);
    wake=setTimeout(refresh,30000);
  }
  function visibility(visible=!document.hidden){
    if(visible===active)return;
    active=visible;sequence++;busy=false;latest=0;
    clearTimeout(wake);clearTimeout(expiry);
    display(core.blank('loading'));
    if(active)refresh();
  }
  function start(){
    if(panel)return;
    panel=document.createElement('dialog');panel.id='quotaPanel';
    panel.setAttribute('aria-labelledby','qvTitle');
    panel.innerHTML='<div class="qv-head"><div><h2 id="qvTitle">额度</h2><p id="qvStamp"></p></div>'+
      '<button type="button" id="qvRefresh" title="重新读取本机摘要">刷新</button>'+
      '<button type="button" id="qvClose" aria-label="收起额度详情" autofocus>收起</button></div>'+
      '<div id="qvState" role="status" aria-live="polite"></div>'+
      '<div id="qvScroll" tabindex="0" aria-label="用量摘要"><div id="qvList"></div>'+
      '<div id="qvWalker" hidden><button id="qvPrev" type="button">上一页</button><span id="qvPage"></span><button id="qvNext" type="button">下一页</button></div>'+
      '<p id="qvMissing"></p><div class="qv-dot"><b>Dot token 用量</b><span>暂无数据</span></div>'+
      '<p class="qv-note">时间为北京时间。气泡只显示 Codex 5 小时实时剩余；缓存不是当前可用量。通道按本次摘要编号，余额、积分和用量分别显示，不合计。</p></div>';
    document.body.append(panel);
    document.addEventListener('click',ev=>{
      const button=ev.target.closest?.('.qv-trigger');
      if(!button||panel.open)return;
      opener=button;page=0;
      panel.showModal();display(view);q('Scroll').scrollTop=0;q('Close').focus();refresh();
    });
    panel.addEventListener('close',()=>{
      q('List').replaceChildren();q('Missing').textContent='';q('State').textContent='';
      paint();
      if(opener?.isConnected)opener.focus({preventScroll:true});
      opener=null;
    });
    q('Close').onclick=()=>panel.close();q('Refresh').onclick=refresh;
    for(const [key,delta] of [['Prev',-1],['Next',1]])q(key).onclick=()=>{
      page+=delta;paint();q('Scroll').scrollTop=0;q('Scroll').focus();
    };
    document.addEventListener('visibilitychange',()=>visibility());
    window.addEventListener('pagehide',()=>visibility(false));
    window.addEventListener('pageshow',()=>visibility());
    visibility();
  }
  return {start,trigger};
}
const quotaView=makeQuotaView({core:quotaCore,enabled:localPanel&&window.__studioQuota===true,read:()=>call('quota_view',{})});
