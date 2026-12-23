const desk=(()=>{
 const shell=document.createElement('div'),dock=document.createElement('dialog');
 shell.id='desk';dock.id='inspector';shell.hidden=true;
 document.body.insertBefore(shell,root);document.body.append(dock);
 const q=x=>shell.querySelector(x),e=esc;
 const ui={id:'',jobs:[],job:null,trace:null,filter:'all',loading:false,find:'',active:null,epoch:0,error:'',view:'home',plan:null,refreshing:false,unreadable:0,link:null};
 const fmt=(v,opt={})=>!v||!Number.isFinite(Date.parse(v))?'—':new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Singapore',hourCycle:'h23',...opt}).format(new Date(v));
 const clock=v=>fmt(v,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
 const day=v=>fmt(v,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
 const nice=nodeId=>({local_prepare:'核对岗甲',local_edit:'核对岗乙',local_check:'独立复查岗',local_backup:'备用核对岗',codex_main:'Codex 主号',codex_acc1:'Codex 分身',codebuddy:'WorkBuddy',doubao:'豆包',...Object.fromEntries(Object.entries(egoProfiles).map(([key,v])=>[key,'Gemini 网页 '+v]))})[nodeId]||node(nodeId)?.name||nodeId;
 const live=j=>j&&['queued','running'].includes(j.status);
 const names={queued:'排队中',running:'处理中',failed:'需核对',blocked:'受阻',succeeded:'已完成',cancelled:'已取消'};
 const tone=x=>({succeeded:'good',running:'active',failed:'fail',blocked:'hold',cancelled:'dim',queued:'dim',good:'good',active:'active',fail:'fail',hold:'hold',dim:'dim'})[x]||'dim';
 const tag=(status,label)=>`<span class="ds-tag ${tone(status)}"><u></u>${e(label||names[status]||'待核对')}</span>`;
 const small=(x,k=9)=>e(String(x||'').slice(0,k));
 const icon=(d,v=24)=>`<svg aria-hidden="true" viewBox="0 0 ${v} ${v}"><path d="${d}"/></svg>`;
 const symbol={
  flow:icon('M4 7h5c4 0 3 10 8 10h3m-4-4 4 4-4 4M4 17h2c5 0 4-10 9-10h5m-4-4 4 4-4 4'),
  time:icon('M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2'),
  refresh:icon('M21 5v6h-6M3 19v-6h6M20 10a8 8 0 0 0-14-4m-2 8a8 8 0 0 0 14 4'),
  dots:icon('M5 12h.2M12 12h.2M19 12h.2'),
  cloud:icon('M7 18h11a4 4 0 1 0-1-8 6 6 0 1 0-12 1 3.6 3.6 0 0 0 2 7Z'),
  arrow:icon('M5 12h14m-6-6 6 6-6 6'),
  pulse:icon('M2 13h5l3-8 4 14 3-6h5'),grid:icon('M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z'),
  port:icon('M4 3h7v6H4zM13 15h7v6h-7zM8 9v4a5 5 0 0 0 5 5M16 15v-4a5 5 0 0 0-5-5')
 };
 function mark(){return `<svg class="ds-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="10" fill="#165d50" stroke="none"/><path stroke="#ffffff" stroke-width="2.2" d="M7 10h6c6 0 1 12 9 12h3M7 22h3c7 0 4-12 11-12h4"/><circle cx="7" cy="10" r="2" fill="#fff" stroke="none"/><circle cx="25" cy="22" r="2.6" fill="#ecca86" stroke="none"/></svg>`}
 const btn=(key,html,cl='',val='',title='')=>`<button class="${cl}" data-desk="${key}" data-value="${e(val)}"${title?' aria-label="'+e(title)+'" title="'+e(title)+'"':''}>${html}</button>`;
 const nav=(k,svg,t)=>btn(k,svg+'<span>'+t+'</span>','ds-nav');
 const allRoles=j=>j?.stages?.flatMap(s=>s.roles)||[];
 const canSchedule=localPanel&&window.__studioSchedule===true;
 const canRooms=localPanel&&window.__studioRooms===true;
 let workflow,preferences,schedule,rooms;
 function app(){
  shell.innerHTML=`<div class="ds-top">
    <div class="ds-brand">${mark()}<strong>团队工作室</strong></div>
    <div class="ds-navigation">
      ${nav('home',symbol.pulse,'运行台')}${nav('workflow',symbol.flow,'工作流')}${canSchedule?nav('schedule',symbol.time,'定时'):''}${canRooms?'<button class="ds-nav" id="roomNav" data-desk="rooms" hidden>'+icon('M4 4h16v12H9l-5 4zM8 9h8M8 12h5')+'<span>协作</span></button>':''}${nav('editor',ic('team'),'团队编排')}${nav('models',ic('node'),'节点与模型')}${nav('settings',symbol.port,'设置')}
    </div><div class="fill"></div>
    ${embedded&&full?b('fullscreen','full','切换全屏'):''}
    <span class="ds-live" id="deskLive" role="status"></span>
    ${quotaView.trigger()}
    ${b('dispatch','plus','运行新任务','','ds-primary','新任务')}
   </div>
   <div class="ds-layout"><div class="ds-rail">
    <div class="ds-railhead">运行记录<span id="deskCount"></span><div class="fill"></div>${btn('refresh',symbol.refresh,'ds-ico','','刷新记录')}</div>
    <label class="ds-find">${ic('search')}<input id="deskSearch" type="search" placeholder="搜索团队或编号" aria-label="搜索运行记录" autocomplete="off"></label>
    <div id="deskHistory"></div>
    <div class="ds-links">${b('projects','code','开发项目','','ds-railbtn','开发项目')}${b('cloud','book','Muse 云端工单','','ds-railbtn','Muse 云端工单')}
     ${btn('connections',symbol.port+'连接与归档','ds-railbtn')}
    </div></div>
    <div class="ds-main"><div class="ds-mobilebar">${btn('rail',ic('menu')+'运行记录')}${b('projects','code','开发项目','','','项目')}${b('cloud','book','云端工单','','','云工单')}${btn('connections',symbol.port,'','','连接与归档')}${btn('refresh',symbol.refresh,'','','刷新')}</div>
    <div id="deskContent" aria-live="off"><p class="ds-empty">正在读取本机记录…</p></div></div>
    <button class="ds-curtain" data-desk="rail" aria-label="收起历史记录"></button></div>
    <section id="workflow" aria-label="工作流编排" hidden></section>
    <section id="deskSettings" aria-label="工作室设置" hidden></section>
    <section id="deskSchedule" aria-label="定时运行工作流" hidden></section>
    <section id="deskRooms" aria-label="协作房间" hidden></section>`;
  preferences=mountSettings(q('#deskSettings'),{
    roomSupport:canRooms,
    snapshot:()=>({editable:localPanel&&connected&&!blocked,revision:rev,teams:db.teams.length,
      nodes:db.nodes.map(n=>n.id),settings:db.settings}),
    write:(settings,revision)=>commitSection('settings',settings,revision),
    checkLocal:async args=>{
      if(!localPanel||!connected||blocked||dirty||activeSave||args.revision!==rev)throw Error('请先保存设置。');
      return call('local_model_status',args);
    }
  });
  window.addEventListener('beforeunload',event=>{if(preferences.unsaved()){event.preventDefault();event.returnValue=''}});
  if(canSchedule)schedule=mountSchedule(q('#deskSchedule'),{
    call:a=>{
     if(!['list','result','pause'].includes(a.command)&&(!connected||blocked||dirty||activeSave||preferences.unsaved()))
       throw Error('请先保存设置和团队改动，再核对定时。');
     return call('schedule',a);
    },
    revision:()=>rev,
    inspect:id=>{show('home');return pick(id)}
  });
  workflow=mountWorkflow(q('#workflow'),{
    defaults:()=>studioSettings.settings(db.settings).workflow,
    registry:()=>({nodes:db.nodes.map(n=>n.id),revision:!blocked&&!dirty&&!activeSave?rev:0,
      facts:workflowCore.observations(ui.job,ui.trace)}),
    projects:readProjects,
    catalog:{
      list:()=>structuredClone(db.workflowTemplates||[]),
      append:recipe=>commitSection('workflowTemplates',[...(db.workflowTemplates||[]),recipe],rev)
    },
    dispatch:localPanel&&globalThis.__studioDispatch===true?{
      models:id=>db.nodes.find(n=>n.id===id)?.models||[],
      send:async (args,revision)=>{
        if(!connected||dirty||blocked||activeSave||revision!==rev||preferences.unsaved())
           throw Error('团队或设置已修改，请保存后重新生成。');
        const result=await call('workflow_dispatch',args);
        if(args.action==='start'){
          if(!result?.id||!['text','project'].includes(result.mode))throw Error('执行回执不完整，请先查运行台。');
          if(ui.view==='workflow'){show('home');await pick(result.id)}
        }
        return result;
      }
    }:null,
    trial:async args=>{
      if(!connected||dirty||blocked||activeSave||args.revision!==rev)throw Error('请先保存团队配置，核对本机连接后重新生成。');
      const result=await call('workflow_trial',args);
      if(result?.mode!=='rehearsal'||!result.id)throw Error('试跑回执不完整，请先查运行记录。');
      if(ui.view==='workflow'){show('home');await pick(result.id)}
      return result;
    }
  });
  if(canRooms){
    rooms=mountRooms(q('#deskRooms'),{
      field:id=>q('#'+id),
      call:a=>{
        if(['models','verify','seat','preview','post','draft'].includes(a.command)&&
           (!connected||blocked||dirty||activeSave||preferences.unsaved()))
          throw Error('请先保存或放弃工作室设置和团队修改，再核对本次操作。');
        return call('rooms',a);
      },
      stage:text=>{
        if(!workflow.stageRoom(text))return false;
        show('workflow');q('#workflowGoal').focus();return true;
      }
    });
    rooms.sync();
  }
  q('#deskSearch').value=ui.find;
  q('#deskSearch').addEventListener('input',a=>{ui.find=a.target.value;rail()});
 }
 function rail(){
  const rows=ui.jobs.filter(j=>(j.teamName+' '+j.id).toLowerCase().includes(ui.find.trim().toLowerCase()));
  q('#deskCount').textContent=String(ui.jobs.length);
  const history=q('#deskHistory'),html=rows.map(j=>btn('pick',`<span class="ds-bullet ${tone(j.status)}"></span><span class="ds-recordline"><strong>${e(j.teamName)}</strong><span>${day(j.createdAt)}<em>${names[j.status]||'待核对'}</em></span></span>`,'ds-record'+(ui.id===j.id?' chosen':''),j.id,j.teamName+' · '+j.id)).join('')||'<p class="ds-empty">'+(ui.find.trim()?'没有匹配的运行':'还没有运行记录')+'</p>';
  if(history._markup!==html){history.innerHTML=html;history._markup=html}
  q('#deskLive').innerHTML=ui.error?'<i class="offline"></i>未同步':'<i></i>本机 · '+clock(new Date().toISOString());
 }
 function badge(id){
  const [cl,art]=/^codex/.test(id)?['ink',icon('M6 5 2 12l4 7h6l-4-7 4-7Zm6 0h6l4 7-4 7h-6m-4-7h14')]:
  id==='codebuddy'?['blue',icon('M2 6l4 12 6-9 6 9 4-12M10 4h4')]:
  id==='doubao'?['iris',icon('M6 5a4 4 0 0 1 4-2h4a7 7 0 0 1 7 7v2a7 7 0 0 1-7 7H9l-5 3 1-5a8 8 0 0 1-2-6 7 7 0 0 1 3-6ZM9 11v2m6-2v2')]:
  id.startsWith('gemini')?['iris',icon('M12 1C13 8 16 11 23 12 16 13 13 16 12 23 11 16 8 13 1 12 8 11 11 8 12 1Z')]:
  id.startsWith('agy')?['blue',icon('m2 19 9-15h2l9 15m-17-2 7-5 7 5')]:
  id.startsWith('muse')?['sand',symbol.cloud]:isLab(id)?['sand',ic('pen')]:['ink',symbol.port];
  return `<span class="ds-badge ${cl}">${art}</span>`;
 }
 const channel=r=>r.monitor?.provider||r.node;
 const requestName=r=>!r.model||r.model==='client-default'?'客户端默认':r.model;
 function station(r,i,k){
  const am=artifactMeta(ui.job,r);
  const subtitle=r.carried?'沿用原件':am?am.label:r.verdict==='reject'?'复核退回':r.verdict==='insufficient'?'证据不足':r.handoff?'等待交接':r.taskPhase==='creativeWait'?'等待文件':r.gate&&r.verdict==='approve'?'通过验收':'';
  const stTone=am?.code==='insufficient'?'hold':r.status;
  return btn('node',`${badge(channel(r))}<span class="ds-actor"><strong>${e(r.name)}</strong><span>${e(nice(channel(r)))}</span><span>${e(requestName(r))}</span></span>${tag(stTone,subtitle)}`,
  'ds-station '+tone(stTone),i+'.'+k,'查看岗位 · '+r.name);
 }
 function graph(j){
  return `<div class="ds-graphscroll"><div class="ds-graph" style="--n:${j.stages.length}"><svg class="ds-lines" aria-hidden="true"></svg>${j.stages.map((s,i)=>`<div class="ds-column">
     <div class="ds-colhead"><span>${String(i+1).padStart(2,'0')}</span><b>${e(s.name)}</b>${s.roles.length>1?'<small>'+s.roles.length+' 岗</small>':''}</div>
     <div class="ds-stack">${s.roles.map((r,k)=>station(r,i,k)).join('')}</div></div>`).join('')}</div></div>`;
 }
 function lines(){
   const graph=q('.ds-graph'),svg=q('.ds-lines');
   if(!graph||!graph.offsetWidth)return;
   const {left,top,width,height}=graph.getBoundingClientRect();
   const cols=[...graph.querySelectorAll('.ds-stack')].map(box=>[...box.children].map(a=>{
    const r=a.getBoundingClientRect();return {x:r.x-left,ex:r.right-left,y:r.y-top+r.height/2,on:a.classList.contains('good')};
   }));
   let html='';
   for(let i=1;i<cols.length;i++){
    const a=cols[i-1],z=cols[i],x=(a[0].ex+z[0].x)/2;
    const y=(a[0].y+a.at(-1).y+z[0].y+z.at(-1).y)/4,done=a.every(o=>o.on);
    const edge=(d,good)=>`<path d="${d}" class="${good?'passed':''}"/>`;
    for(const m of a)html+=edge('M'+m.ex+' '+m.y+' C'+x+' '+m.y+' '+(x-12)+' '+y+' '+x+' '+y,m.on);
    for(const m of z)html+=edge('M'+x+' '+y+' C'+(x+12)+' '+y+' '+x+' '+m.y+' '+m.x+' '+m.y,done);
    html+=`<circle cx="${x}" cy="${y}" r="4" class="${done?'passed':''}"/>`;
   }
   svg.setAttribute('viewBox','0 0 '+width+' '+height);svg.innerHTML=html;
 }

 const filters=[['all','全部'],['transfer','交接'],['errors','异常']];
 const transferred=['accepted','sealed','carried','issued','published','approved','reconciled'],bad=['failed','blocked','cancelled','unconfirmed'];
 const held=t=>(t?.reconciliation||[]).filter(x=>x.hold);
 const uncertain=t=>held(t).some(x=>x.state==='unconfirmed');
 const receiptLabel=x=>x.state==='confirmed'?'执行端已回件，原运行未改':'本地提交已记录，外部送达尚未确认';
 function timeline(j,t){
  const events=t.rows.filter(x=>ui.filter==='all'||(ui.filter==='transfer'?transferred:bad).includes(x.type)).slice().reverse();
  return `<div class="ds-timeline"><div class="ds-row ds-timehead"><h2>运行时间线</h2><span class="ds-number">${events.length}</span><div class="fill"></div><div class="ds-tabs">${filters.map(([v,n])=>btn('filter',n,ui.filter===v?'chosen':'',v)).join('')}</div></div>
  <div class="ds-events">${events.map(x=>{
   const s=j.stages[x.stage],r=s?.roles[x.index],type=bad.includes(x.type)?'fail':transferred.includes(x.type)||['result','done'].includes(x.type)?'good':'dim';
   return `<div class="ds-event ${type}"><span class="ds-pin"></span><time title="${e(day(x.at))}">${clock(x.at)}</time><b>${e(r?.name||s?.name||'总控')}</b><span class="ds-text">${e(redactUiText(x.message))}</span>${r?btn('node',ic('next'),'ds-ico',x.stage+'.'+x.index,'查看 '+r.name):'<i></i>'}</div>`;
  }).join('')||'<p class="ds-empty">此筛选下没有记录。</p>'}</div></div>`;
 }
 function diagnostic(j,t){
   const rr=allRoles(j),risk=rr.filter(r=>r.status==='failed'),quota=risk.some(r=>r.reason?.includes('额度不足')),isOld=t.format<4;
   const frozen=held(t),warning=j.persistenceError||j.project?.cleanupWarning||j.project?.journalWarning||j.project?.recovery||t.missing.length||frozen.length;
   const checks=t.missing.length?t.missing[0].message:j.persistenceError?'最终状态落盘异常，请核对发布决议':frozen.length?frozen.length+' 项需对照原运行核验':warning?'存在发布或恢复记录，请核对项目':isOld?'历史运行，未记录逐岗签收':t.accepted+' 份本机接单 · '+t.verified+' 个阶段已校验';
   const next=t.continuation;
   const stats=frozen.length?(uncertain(t)?'本地提交已记录，外部送达尚未确认':'已核对执行端回件，原运行未改'):next?'已复用 '+next.carried+' 份原件 · '+next.id.slice(0,8):t.missing.length?'原件需核对，已暂停接力':rr.some(r=>r.verdict==='reject')?'复核退回，已阻止后续派发':quota?'额度受限，恢复后可核对断点':j.parent?'已关联原运行 '+j.parent.id.slice(0,8):
    j.status==='succeeded'?'本次运行结束，查看岗位交付':live(j)?'等待在岗节点，按阶段自动接力':j.status==='cancelled'?'取消已记录，不再继续派发':'核对原始回件，勿重复提交';
   const eligible=!warning&&bad.includes(j.status)&&j.status!=='cancelled'&&rr.every(r=>['codex_main','codex_acc1','codebuddy','doubao'].includes(r.node))&&rr.some(r=>r.status==='succeeded')&&!j.projectJob&&!j.project&&!j.teamId.startsWith('cloud_')&&!rr.some(r=>r.verdict==='reject');
   return `<div class="ds-diagnostics">
    ${btn('check',`<span class="ds-round ${warning?'warn':''}">${ic('shield')}</span><span><b>交接核验</b><small>${e(checks)}</small></span>${ic('next')}`,'ds-diagnostic')}
    ${btn(frozen.length?'reconcile':next?'pick':eligible?'resume':j.parent?'pick':'original',`<span class="ds-round sand">${symbol.flow}</span><span><b>${frozen.length?'查看对账':next?'查看接续任务':eligible?'核对断点':j.parent?'查看原运行':'调度与验收'}</b><small>${e(stats)}</small></span>${ic('next')}`,'ds-diagnostic',next?.id||j.parent?.id||j.id)}
   </div>`;
 }
 function draw(){
  const j=ui.job,t=ui.trace,box=q('#deskContent');
  if(!box)return;
  const warn=ui.error?`<div class="ds-alert">${e(ui.error)} ${btn('refresh','重新读取')}</div>`:ui.unreadable?`<div class="ds-alert">有 ${ui.unreadable} 条记录暂不可读，原件已保留。</div>`:'';
  if(!j||!t){box.innerHTML=warn+`<div class="ds-empty ds-welcome">${mark()}<h1>${ui.loading?'正在读取运行记录':'从一个目标开始'}</h1><p>${ui.loading?'核对本机记录和交接凭据…':'输入目标生成工作流，或直接编排已有团队。'}</p><div class="wf-welcome">${btn('workflow','生成工作流','ds-primary')}${btn('editor','进入团队编排','ds-secondary')}</div></div>`;return}
  const rr=allRoles(j),done=rr.filter(r=>r.status==='succeeded').length;
  const dis=j.project?.published?'已写回':j.status==='cancelled'?'已取消':uncertain(t)?'待对账':rr.some(r=>r.verdict==='reject')?'复核退回':rr.some(r=>r.verdict==='insufficient')?'证据不足':j.status==='failed'&&rr.some(r=>r.reason?.includes('额度不足'))?'额度受限':'';
  const intro=`<div class="ds-banner"><div class="ds-row ds-crumb"><span>运行台</span>${ic('next')}<span class="ds-code">${small(j.id,8)}</span><span class="ds-sep">/</span><span>${day(j.createdAt)}</span><div class="fill"></div>${btn('original',ic('book')+'完整记录','ds-quiet')}</div>
   <div class="ds-row ds-title"><h1>${e(j.teamName)}</h1>${tag(j.status,dis)}</div>
   <p title="${e(redactUiText(j.task))}">${e(redactUiText(j.task))}</p></div>`;
  const html=warn+intro+`<div class="ds-stagebox">
   <div class="ds-row ds-stagehead">${symbol.flow}<b>任务接力</b><span class="ds-caption">${j.stages.length} 个阶段</span><div class="fill"></div>
    <span class="ds-caption">已交付 ${done} / ${rr.length} 岗</span><meter min="0" max="${rr.length}" value="${done}" aria-label="已交付的岗位数"></meter>
   </div>${graph(j)}${diagnostic(j,t)}${dot.entry(j)}</div>${timeline(j,t)}`;
  if(box._markup!==html){
   const oldScroll=q('.ds-graphscroll')?.scrollLeft||0,focused=document.activeElement;
   const focusKey=box.contains(focused)?[focused.dataset.desk,focused.dataset.value]:null;
   box.innerHTML=html;box._markup=html;
   const sc=q('.ds-graphscroll');if(sc)sc.scrollLeft=oldScroll;
   if(focusKey)[...box.querySelectorAll('button')].find(b=>b.dataset.desk===focusKey[0]&&b.dataset.value===focusKey[1])?.focus({preventScroll:true});
   requestAnimationFrame(lines);
  }
 }
 function modal(title,content,eyebrow='工作室'){
   dock.innerHTML=`<div class="ds-row"><span class="ds-caption">${e(eyebrow)}</span><div class="fill"></div>${btn('dismiss',ic('x'),'ds-ico','','关闭')}</div><h2 id="inspectHeading">${e(title)}</h2>${content}<div id="inspectError" role="alert"></div>`;
   dock.setAttribute('aria-labelledby','inspectHeading');
   if(!dock.open)dock.showModal();dock.scrollTop=0;
 }
 const fieldView=(label,value)=>`<div class="ds-block"><b>${e(label)}</b><pre>${e(redactUiText(value||'尚无记录'))}</pre></div>`;
 function detail(ref,tab='result'){
  const [i,k]=ref.split('.').map(Number),j=ui.job,r=j.stages[i].roles[k];
  ui.active={job:j.id,stage:i,index:k};
  const tabs=[['result','输出'],['brief','指令'],['proof','交接凭据']];
  const am=artifactMeta(j,r);
  const proofArtifact=r.artifact?fieldView('交付文件摘要',[safeArtifactName(r.artifact)||'已记录文件',typeof r.artifact.format==='string'?r.artifact.format.toUpperCase():'',fmtBytes(r.artifact.bytes),r.artifact.sha256?'SHA-256 '+r.artifact.sha256:''].filter(Boolean).join('\n')):'';
  const verdictLabel=r.verdict==='approve'?'通过':r.verdict==='insufficient'?'证据不足':'退回';
  const body=tab==='brief'?fieldView('任务',redactUiText(j.task))+fieldView('岗位要求',redactUiText(r.task))+fieldView('权限',r.access)+(webRole(r)?fieldView('网页派单员',opLabel(r)+(r.dispatchModel?' / '+r.dispatchModel:'')+' → '+geminiSlotLabel(r.node)):'')+(r.artifactSpec?fieldView('附件交付规格',specSummary(r.artifactSpec)):''):
   tab==='proof'?fieldView('接单时间',r.intake?day(r.intake.at):r.carried?'本次沿用已核验原件':'缺少逐岗记录')+
    fieldView('交接来源',redactUiText(r.carried?.source||r.intake?.previous||(i?'待核对':'任务起点')))+
    (j.workflow?.approvedText?fieldView('订阅客户端',nice(channel(r))+' · '+requestName(r)+'（请求选项，客户端未回报实际型号）')+fieldView('获准接收的前序交付',j.workflow.sources[i][k].map(([a,b])=>j.stages[a].roles[b].name).join('、')||'无'): '')+
    fieldView('岗位回件 SHA-256',r.resultDigest||'未留存摘要')+
    proofArtifact+
    ((r.monitor?.resources||[]).map(u=>fieldView('本次已用 · '+(workflowCore.profiles[u.kind]?.[u.id]||'待核对'),u.digest))).join('')+
    fieldView('上游材料与岗位指令 SHA-256',r.intake?.input)+
    (r.webReceipt?fieldView('网页回执',redactUiText(JSON.stringify(r.webReceipt,null,2))):'')+
    (r.cloudReceipt?fieldView('云端回执',redactUiText(JSON.stringify(r.cloudReceipt,null,2))):''):
    (r.carried?fieldView('原件来自',r.carried.source):'')+fieldView('岗位回件',redactUiText(r.text||r.reason||(live(r)?'正在处理，等待回件。':'未收到结果')))+
    renderArtifactCard(j,r)+(r.verdict?fieldView('验收',verdictLabel):'');
  const follow=!j.workflow&&j.status!=='cancelled'&&!held(ui.trace).length&&!ui.trace.missing.length&&!j.projectJob&&!j.project&&!live(j)&&!j.teamId.startsWith('cloud_')&&r.status==='succeeded'&&!r.gate&&allRoles(j).every(a=>['codex_main','codex_acc1','codebuddy','doubao'].includes(a.node));
  const headTag=am?.code==='insufficient'?tag('hold','证据不足'):tag(r.status,am?.label);
  modal(r.name,`<div class="ds-profile">${badge(channel(r))}<span><b>${e(nice(channel(r)))}</b><small>${e(requestName(r))} · ${r.carried?'原件复用':clock(r.startedAt)+' — '+clock(r.endedAt)}</small></span>${headTag}</div>
    <div class="ds-tabs">${tabs.map(([v,n])=>btn('tab',n,tab===v?'chosen':'',ref+':'+v)).join('')}</div>
    ${body}<div class="ds-controls">${btn('original','完整记录','ds-secondary')}${follow?btn('compose','追加任务','ds-primary'):''}
    ${r.artifact&&r.artifact.format!=='html'&&j.status==='succeeded'&&j.recordFormat===4?btn('archive','归档到 Drive','ds-primary',ref):''}</div>`,j.stages[i].name);
 }
 function reconcile(){
   const t=ui.trace,j=ui.job;
   const parts=held(t).map(x=>{
     const role=j.stages[x.stage]?.roles[x.index];
     const line=[receiptLabel(x),'本机接单：'+day(x.submitted),'对账编号：'+x.attempt];
     if(x.state==='confirmed')line.push('回件时间：'+day(x.at),'回件 SHA-256：'+x.digest);
     return fieldView((x.stage+1)+' · '+(role?.name||'原岗位')+' / '+nice(role?.node),line.join('\n'));
   }).join('');
   modal('交接对账',fieldView('运行编号',j.id)+(j.status==='cancelled'?'<p class="ds-subtle">原运行已取消。只核对回件，不恢复任务，也不向下游转发。</p>':'')+parts+
    '<p class="ds-subtle">请在原节点核对同一份任务。没有回执不代表没有送达；收到回件也不等于验收通过。本页只读取原记录，不重发、不切换账号。</p>'+
    '<div class="ds-controls">'+btn('dismiss','关闭','ds-secondary')+'</div>','只读核对');
 }
 function audit(){
   const t=ui.trace,j=ui.job;
   const warnings=[j.persistenceError?'运行最终状态未能正常保存':'',j.project?.journalWarning?'检查项目发布日志':'',j.project?.cleanupWarning?'发布已完成，请核对临时文件':'',j.project?.recovery?JSON.stringify(j.project.recovery):''].filter(Boolean);
   modal('交接核验',fieldView('运行编号',j.id)+fieldView('记录范围',t.format<4?'旧版只能还原事件顺序，没有逐岗签收记录。':'签收表示本地运行器拿到了符合摘要的材料。厂商是否回件、复核是否通过分别记录。')+
    fieldView('需要核对',warnings.concat(t.missing.map(m=>m.message),held(t).map(receiptLabel)).join('\n')||'当前检查未发现记录冲突')+
    j.stages.map((s,i)=>fieldView((i+1)+' · '+s.name,s.receipt?.digest||'未生成阶段摘要')).join('')+btn('original','查看完整记录','ds-secondary'),'只读核对');
 }

 function compose(){
   const a=ui.active;
   if(!a||a.job!==ui.id)return;
   const r=ui.job.stages[a.stage].roles[a.index];
   modal('给 '+r.name+' 追加任务',`<p class="ds-subtle">只带上这个岗位的原回件，发给同一节点。下一步可先核对内容。</p><label class="ds-block">补充要求<textarea maxlength="1500" required id="addition" rows="6"></textarea></label><div class="ds-controls">${btn('prepare','预览任务','ds-primary')}</div>`,nice(channel(r)));
   dock.querySelector('textarea').focus();
 }
 function sourceArgs(action){
  return {id:ui.id,action,key:'',stage:0,index:0,note:''};
 }
 async function prepare(isNew){
   const args=sourceArgs(isNew?'compose':'preview');
   if(isNew){Object.assign(args,{stage:ui.active.stage,index:ui.active.index,note:dock.querySelector('#addition').value.trim()});if(!args.note)throw Error('请填写补充要求。')}
   const p=await call('checkpoint',args);
   if(ui.id!==args.id||ui.view!=='home')return;
   if(p.existing){if(dock.open)dock.close();return pick(p.id)}
   ui.plan={...args,key:p.key,action:isNew?'send':'continue'};
   const parts=isNew?fieldView('接收节点',nice(p.node)+' · '+(p.model||'默认模型'))+fieldView('将提交的内容',p.task):
    fieldView('沿用原结果，不再次调用',p.carried.map(r=>nice(channel(r))+' · '+r.digest.slice(0,12)).join('\n'))+
    fieldView('本次执行',p.pending.map(r=>nice(channel(r))+' · '+r.name+' · '+(r.quota?'先确认额度已恢复':'尚未启动')).join('\n'))+
    fieldView('本次材料',[ui.job.task,...p.carried.map(r=>ui.job.stages[r.i].roles[r.k].text)].join('\n\n'));
   modal(isNew?'确认追加任务':'从断点继续',parts+
    `<p class="ds-subtle">${p.legacy?'原任务是旧版记录，请先比对原始回件。':''}将使用所列节点的订阅额度，并保留原任务。</p><div class="ds-controls">${btn('dismiss','取消','ds-secondary')}${btn('commit',isNew?'确认发送':'确认接续','ds-primary')}</div>`,'核对后提交');
 }
 async function execute(){
   const p=ui.plan;if(!p||p.id!==ui.id)return;
   const r=await call('checkpoint',p);
   dock.close();ui.plan=null;await pick(r.id);
 }
 async function sync(force=false){
   if(ui.view!=='home'||(!force&&(ui.refreshing||document.hidden||dlg.open||dock.open)))return;
   const epoch=++ui.epoch;ui.refreshing=true;
   try{
    const h=await call('list_team_runs');
    if(epoch!==ui.epoch)return;
    ui.jobs=h.jobs;ui.unreadable=h.unreadable;
    const id=ui.id||ui.jobs[0]?.id||'';
    if(id){
      const pair=await Promise.all([call('team_status',{id}),call('team_trace',{id})]);
      if(epoch!==ui.epoch)return;
      [ui.job,ui.trace]=pair;ui.id=id;
    }else{ui.job=ui.trace=null}
    ui.error='';
   }catch(err){if(epoch===ui.epoch)ui.error=err.message||'读取异常，请检查本机服务。'}
   finally{if(epoch===ui.epoch){ui.refreshing=false;ui.loading=false;rail();draw()}}
 }
 async function pick(id){
   if(!/^[0-9a-f-]{36}$/.test(id))return;
   ui.id=id;ui.job=ui.trace=null;ui.filter='all';ui.loading=true;
   shell.classList.remove('open');q('#deskContent')._markup=null;draw();rail();window.scrollTo(0,0);
   await sync(true);
 }
 function show(mode='home'){
   if(mode==='schedule'&&!schedule)return;
   if(mode==='rooms'&&(!rooms||q('#roomNav').hidden))return;
   if(ui.view==='rooms'&&mode!=='rooms')rooms?.leave();
   if(ui.view==='schedule'&&mode!=='schedule')schedule?.leave();
   ui.view=mode;ui.epoch++;ui.refreshing=false;
   const planning=mode==='workflow'||mode==='settings'||mode==='schedule'||mode==='rooms';
   shell.hidden=mode!=='home'&&!planning;root.hidden=!shell.hidden;
   q('.ds-layout').hidden=planning;q('#workflow').hidden=mode!=='workflow';q('#deskSettings').hidden=mode!=='settings';
   if(schedule)q('#deskSchedule').hidden=mode!=='schedule';
   if(rooms)q('#deskRooms').hidden=mode!=='rooms';
   shell.classList.toggle('planning',planning);
   for(const link of shell.querySelectorAll('.ds-nav'))link.setAttribute('aria-current',link.dataset.desk===mode?'page':'false');
   shell.classList.remove('open');
   if(mode==='schedule')schedule.enter();
   else if(mode==='rooms')rooms.enter();
   else if(mode==='settings'){preferences.open();rooms?.sync()}
   else if(mode==='workflow')workflow.enter();
   else if(mode!=='home'){page=mode==='models'?'nodes':'team';render()}
   else{sync(true);requestAnimationFrame(lines)}
   window.scrollTo(0,0);
 }

 async function archive(ref,confirm=false){
    const [stage,index]=ref.split('.').map(Number);
    const q={action:confirm?'save':'preview',id:ui.id,stage,index,key:confirm?ui.media.key:''};
    if(confirm&&(ui.media.ref!==ref||ui.media.id!==q.id))throw Error('岗位发生变化，请重新核对原件。');
    const a=await call('media_archive',q);
    if(q.id!==ui.id)return;
    ui.media={ref,id:q.id,key:a.key};
    modal(confirm?'已核对本机同步目录中的文件':'确认归档这一份作品',
       fieldView('X · Google Drive 同步目录',a.relative)+fieldView('文件',a.format.toUpperCase()+' · '+a.bytes+' 字节\nSHA-256  '+a.digest)+
       '<p class="ds-subtle">'+(confirm?'文件已在本机同步盘中读回。云端上传结果仍需单独核对。':'确认后会写入 G 盘，Google Drive 可能同步到云端。请确认目标账号、内容授权和文件夹权限。不会主动分享。')+'</p>'+
       '<div class="ds-controls">'+btn('dismiss',confirm?'完成':'取消','ds-secondary')+(confirm?'':btn('storeFile','确认写入同步盘','ds-primary',ref))+'</div>','单件归档');
 }
 async function ticket(action,ref){
    if(action==='read'){
      const [kind,id,token,node]=JSON.parse(ref);
      ui.remote={kind,id,ref:token,node,key:''};
    }
    const input=ui.remote;
    const r=await call('ticket_exchange',{...input,action});
    if(ui.remote!==input||!dlg.open)return;
    if(r.revoked||r.accepted){
      dock.close();
      if(input.kind==='cloud')cloudDetail(await cloudRPC('read',input.id),Number(input.node.slice(-1)));
      else historyPanel([input.id]);
      toast(r.accepted?'已核对并收下该岗位回件':'此工单已停止接收');
      return;
    }
    const pending=input.kind==='cloud'&&!cloudCtx?.o?.roles.find(x=>x.ref===input.ref)?.ack;
    input.key=r.key||'';
    modal(r.delivered?'核对暂存回件':r.enabled?'仅开放这一张工单':'允许指定节点读取本单',
     '<p class="ds-subtle">本机受限 MCP 通道只提供领取和暂存。不对公网开放。启用前需已为该节点配置相应连接。</p>'+
     fieldView('专属通道',input.node)+
     (r.enabled?fieldView('工单对照信息 · 仅供指定连接使用',JSON.stringify({id:input.id,ref:input.ref}))+fieldView('接收期限',day(new Date(r.until).toISOString())):'')+
     (r.delivered?fieldView('原始回复 · 需独立核实来源',r.text)+
      '<p class="ds-subtle">'+(pending?'请先返回原单核对已交单状态。':input.kind==='cloud'?'保存后仍需另行送审。':'接收后将进入原任务的下个阶段，可能消耗已选节点额度。')+'</p>':'')+
     '<div class="ds-controls">'+(r.enabled?btn('ticket-stop','停用本单','ds-secondary'):'')+
     (!r.enabled?btn('ticket-on','仅启用本单','ds-primary'):!r.delivered?btn('ticket-poll','检查回件','ds-primary'):pending?'':btn('ticket-save','核对并接收','ds-primary'))+'</div>','单工单桥');
 }
 async function connections(){
    const s=await call('connection_summary');
    const drive=s.drive.matched?'已找到 X 的历史工单标记。归档前请再次核对同步目标。':s.drive.mounted?'同步盘已挂载，但未核对到 X 的工单标记。':'未找到本机 G 盘同步目录。';
    modal('连接与归档',fieldView('工作室 '+s.version,db.teams.length+' 支团队 · '+db.nodes.length+' 个节点定义\n已保存的节点不代表账号均已在线。')+
     fieldView('Google Drive',drive+' 只归档已核验媒体，每次需确认。')+
     fieldView('受限工单桥','本机 stdio 可用。未绑定远端网关。识别工单号不能证明云端账号在线。')+
     fieldView('网页任务','Gemini 网页按 A、X、Y 分开登记，每个任务另配派单员。Antigravity 三个桌面分身单独收件。')+
     fieldView('云工单','Muse 1–7 按工单交接，8–10 留空。仅在打开指定工单时按需使用一个窗口。')+
     `<div class="ds-controls">${btn('models','节点与模型','ds-secondary')}${btn('cloud','Muse 云端工单','ds-primary')}</div>`,'本机设置');
 }
 const dot=makeDotHandoff({enabled:localPanel&&window.__studioReview===true,dock,call,modal,fieldView,btn,names,
   current:()=>ui.view==='home'&&ui.job?.id===ui.id&&ui.job?.projectJob?ui.id:null,
   inspect:async id=>{
     await sync(true);
     if(!dock.open||ui.error||ui.id!==id||ui.job?.id!==id||ui.trace?.id!==id)throw Error('请返回运行台核对原单。');
     audit();
   }});
 async function click(button){
  const {desk:op,value:v}=button.dataset;
  if(op.startsWith('dot-'))return dot.click(op);
  if(['home','editor','models','workflow','settings','schedule','rooms'].includes(op)){if(dock.open)dock.close();return show(op)}
  if(op==='refresh')return sync(true);
  if(op==='rail')return shell.classList.toggle('open');
  if(op==='pick')return pick(v);
  if(op==='node')return detail(v);
  if(op==='tab')return detail(...v.split(':'));
  if(op==='filter'){ui.filter=v;return draw()}
  if(op==='original'){if(dock.open)dock.close();return historyPanel([ui.id])}
  if(op==='dismiss')return dock.close();
  if(op==='check')return audit();
  if(op==='reconcile')return reconcile();
  if(op==='resume')return prepare(false);
  if(op==='compose')return compose();
  if(op==='prepare')return prepare(true);
  if(op==='commit')return execute();
  if(op==='connections')return connections();
  if(op==='cloud'){dock.close();return cloudHome()}
  if(op==='archive')return archive(v);
  if(op==='storeFile')return archive(v,true);
  if(op==='ticket')return ticket('read',v);
  if(op==='ticket-poll'){const a=ui.remote;return ticket('read',JSON.stringify([a.kind,a.id,a.ref,a.node]))}
  if(op==='ticket-on')return ticket('allow');
  if(op==='ticket-stop')return ticket('revoke');
  if(op==='ticket-save')return ticket('accept');
 }
 document.addEventListener('click',async ev=>{
   const button=ev.target.closest('[data-desk]');
   if(!button||button.disabled)return;
   button.disabled=true;
   try{await click(button)}
   catch(err){const box=dock.open?dock.querySelector('#inspectError'):null;if(box)box.textContent=err.message;else if(dlg.open){let el=dlg.querySelector('.ds-dialog-error');if(!el){el=document.createElement('p');el.className='ds-dialog-error bad';dlg.append(el)}el.textContent=err.message}else toast(err.message)}
   finally{button.disabled=false}
 });
 function start(){
   if(!connected||blocked)return;
   app();show();quotaView.start();
   let lastPanel=null;
   const refresh=()=>{if(ui.view==='home'&&panel&&lastPanel!==panel&&panel.ids?.[0]&&ui.id!==panel.ids[0])pick(panel.ids[0]);else sync();lastPanel=panel};
   dlg.addEventListener('close',()=>{if(!dlg.open)refresh()});
   document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});
   window.addEventListener('resize',()=>{if(!shell.hidden)requestAnimationFrame(lines)});
   document.addEventListener('keydown',ev=>{if(ev.key==='Escape')shell.classList.remove('open')});
   let count=0;
   setInterval(()=>{count++;if(live(ui.job)||ui.jobs.some(live)||count%5===0)sync()},3200);
 }
 return {start,show};
})();
