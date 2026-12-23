'use strict';
// Local desktop only. The disk holds drafts and receipts, never reusable
// permission. The particular window which received approval owns the timer.
const fs=require('node:fs'),p=require('node:path'),{randomUUID}=require('node:crypto'),{performance}=require('node:perf_hooks');
const {setTimeout:wait}=require('node:timers/promises');
const {acquire,replaceSynced,waitForPublisher}=require('./studio-lock'),{sha,regular,publish}=require('./handoffs');
const core=require('./workflow-core.cjs'),flow=require('./timed-workflow'),model=require('./local-model');
const studio=()=>require('./index').readStudio(),sessions=new Set(),day=86400000,minute=60000;
class ScheduleError extends Error{}
const check=(v,msg)=>{if(!v)throw new ScheduleError(msg||'未能核对定时记录，请重新打开定时页。')};
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const num=v=>Number.isSafeInteger(v)&&v>0;
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const busy=v=>v?.state==='running'||v?.state==='unknown';
function start(rule){
 check(exact(rule,['date','time','repeat'])&&['once','daily','weekly'].includes(rule.repeat)&&
    typeof rule.date==='string'&&/^20[2-9]\d-\d\d-\d\d$/.test(rule.date)&&
    typeof rule.time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.time),'请填写有效的北京时间。');
 const key=rule.date+'T'+rule.time,at=Date.parse(key+':00+08:00');
 check(num(at)&&new Date(at+8*3600000).toISOString().slice(0,16)===key,'请填写真实存在的日期。');
 return at;
}
// Only Beijing, UTC+08:00, 2020–2099; not general IANA/DST arithmetic.
function next(rule,after){
 const base=start(rule);check(num(after));
 if(base>after)return base;
 if(rule.repeat==='once')return null;
 const interval=rule.repeat==='daily'?day:7*day;
 const at=base+(Math.floor((after-base)/interval)+1)*interval;
 return at<Date.UTC(2100,0,1)-8*3600000?at:null;
}
const slot=(row,at)=>sha(['scheduled-occurrence-v1',row.flow,at]);
function validate(row){
 check(exact(row,['id','revision','template','goal','rule','templateHash','flow','owner','last','reason'])&&
   uuid(row.id)&&num(row.revision)&&typeof row.template==='string'&&row.template.length<=48&&
   typeof row.goal==='string'&&row.goal.length<=800&&digest(row.templateHash)&&digest(row.flow));
 start(row.rule);
 const o=row.owner,v=row.last;
 check(o===null||exact(o,['session','token','pid','until','nextAt','remaining'])&&uuid(o.session)&&uuid(o.token)&&
   num(o.pid)&&o.pid<=2147483647&&num(o.until)&&(o.nextAt===null||num(o.nextAt))&&
   Number.isInteger(o.remaining)&&o.remaining>=0&&o.remaining<=7);
 check(v===null||num(v.at)&&(v.kind==='attempt'?exact(v,['kind','at','scope','count','request'])&&
   uuid(v.request)&&v.scope===slot(row,v.at)&&num(v.count)&&v.count<=3:exact(v,['kind','at'])&&['missed','changed','offline','expired'].includes(v.kind)));
 check(['paused','armed','closed','clock','changed','expired','offline','unknown','failed','finished','missed','busy'].includes(row.reason));
}
function directory(d,create){
 const stat=fs.lstatSync(d,{throwIfNoEntry:false});
 if(!stat&&create)try{fs.mkdirSync(d,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
 else if(!stat)return false;
 const s=fs.lstatSync(d);check(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync.native(d)===d);
 return true;
}
function store(){
 const root=process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA;
 check(p.isAbsolute(root)&&!root.startsWith('\\\\')&&p.dirname(root)!==root);
 const base=p.join(root,'TeamStudioLocal'),dir=p.join(base,'timed-v1'),file=p.join(dir,'rules.json');
 const exists=create=>directory(root,false)&&directory(base,create)&&directory(dir,create);
 function all(){
   if(!exists(false)||!fs.lstatSync(file,{throwIfNoEntry:false}))return [];
   waitForPublisher(file);
   const value=regular(file,256*1024),rows=value.rows;
   check(value.version===1&&Array.isArray(rows)&&rows.length<=24&&value.digest===sha(rows));
   rows.forEach(validate);
   check(new Set(rows.map(x=>x.id)).size===rows.length&&new Set(rows.map(x=>x.flow)).size===rows.length);
   return rows;
 }
 // All edits, revocations, reservations and POST transitions take this one
 // nonblocking per-store mutex. No await is permitted inside the critical path.
 function change(fn,deferIfLocked=false){
   check(exists(true));
   let lock;
   try{lock=acquire(dir)}catch(e){
     // A different window still owns the mutex. Only before our lock and
     // before entering fn is it certain no action of ours has taken place.
     if(deferIfLocked&&e.code==='EEXIST')return null;
     throw e;
   }
   try{
     const rows=all(),old=sha(rows),result=fn(rows),digest=sha(rows);
     if(digest===old)return result;
     rows.forEach(validate);
     check(rows.length<=24&&new Set(rows.map(x=>x.flow)).size===rows.length,'同一个目标和分工已保存，请编辑原定时。');
     const json=JSON.stringify({version:1,rows,digest});check(Buffer.byteLength(json)<256*1024);
     const fd=fs.openSync(lock.temp,'wx',0o600);
     try{fs.writeFileSync(fd,json);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
     replaceSynced(lock.temp,file,json);check(sha(all())===digest);
     return result;
   }finally{lock.release()}
 }
 return {base,dir,all,change};
}
function ownerPresent(o){
 if(o.pid===process.pid)return sessions.has(o.session);
 try{process.kill(o.pid,0);return true}catch(e){return e.code!=='ESRCH'}
}
function find(rows,id,rev){
 const r=rows.find(x=>x.id===id);
 check(r&&num(rev)&&r.revision===rev,'这条定时已变化，请刷新后再操作。');
 return r;
}
function resolve(state,name,goal){
 try{return flow.resolve(state,name,goal)}
 catch{throw new ScheduleError('请选择无附加资源的通用自动文本模板，填写与原步骤相符的新目标，不含凭据。')}
}
function create({clock=Date.now,steady=()=>performance.now(),automatic=false}={}){
 const st=store(),session=randomUUID(),grants=new Map(),boot=clock();
 sessions.add(session);
 let proposal,closed=false,timer=null,running=null;
 const receipt=r=>flow.receipt(st.dir,r.last);
 function unclaimed(r,at){
   // Refuse before preparing a new permission, even if the time was rolled
   // back and a saved rule was edited from once to daily. Exclusive publication
   // at launch is still required; this check never authorizes a send.
   const key=slot(r,at);
   check((!r.last||r.last.at<at)&&['.claim.json','.job.json'].every(s=>
     !fs.lstatSync(p.join(st.dir,key+s),{throwIfNoEntry:false})),
     '这个时点已有记录。请核对原单和电脑时间，不会重复运行。');
 }
 const owned=(row,g)=>!!g&&!closed&&row?.owner?.session===session&&g.token===row.owner.token&&sha(row)===g.seal;
 function active(r,at){
   const o=r.owner;if(!o||o.until<=at)return false;
   return o.session===session?owned(r,grants.get(r.id)):ownerPresent(o);
 }
 function view(r){
   const at=clock(),o=r.owner,enabled=active(r,at);
   let last=receipt(r),state=enabled?(o.session===session?'armed':'other'):o?(at>=o.until?'expired':'closed'):r.reason;
   if(!enabled&&o?.nextAt&&o.nextAt<=at&&!busy(last))last={at:o.nextAt,state:'missed'};
   if(last?.state==='unknown')state='unknown';
   return {id:r.id,revision:r.revision,template:r.template,goal:r.goal,rule:r.rule,state,enabled,last,
     nextAt:enabled?o.nextAt:null,until:enabled?o.until:null,remaining:enabled?o.remaining:0};
 }
 function disarm(r,reason){
   r.owner=null;r.reason=reason;r.revision++;
 }
 function drop(g){
   if(grants.get(g.id)===g)grants.delete(g.id);
   if(!grants.size){clearInterval(timer);timer=null}
 }
 function stop(g,reason,mark=false){
   // Refuse all subsequent work immediately. If a sibling owns the lock,
   // retain the stop intent until a later tick can publish the stopped state.
   g.stopping??={reason,mark};
   const done=st.change(rows=>{
     const r=rows.find(x=>x.id===g.id);
     if(owned(r,g)){
       if(g.stopping.mark&&r.owner.nextAt&&r.owner.nextAt<=clock()&&!busy(receipt(r)))
         r.last={at:r.owner.nextAt,kind:g.stopping.reason};
       disarm(r,g.stopping.reason);
     }
     return true;
   },true);
   if(done)drop(g);
 }
 function still(g){
   try{
     const state=studio();
     return !closed&&!g.stopping&&state.revision===g.studioRevision&&sha(state.data)===g.studioHash;
   }catch{return false}
 }
 function current(g){
   try{return owned(st.all().find(x=>x.id===g.id),g)&&still(g)}catch{return false}
 }
 function authorize(g,run,stage,rows){
   try{
     const r=rows.find(x=>x.id===g.id),at=clock(),v=r.last;
     if(!owned(r,g)||!still(g)||at<g.last||at>=r.owner.until||steady()<g.mono||
        steady()>=g.deadline||v?.kind!=='attempt'||v.scope!==g.scope||at<v.at||
        at>=v.at+(stage?5:1)*minute)return false;
     const link=regular(p.join(st.dir,v.scope+'.job.json'),1024);
     return link.id===run&&link.scope===v.scope&&link.claim===sha(v)&&
       sha(regular(p.join(st.dir,v.scope+'.claim.json'),2048))===link.claim;
   }catch{return false}
 }
 async function submit(g,run,stage,signal,send){
   // Wait only for lock ownership: no re-entry after crossing into send(),
   // even if the adapter throws, returns null, or the caller misses its ACK.
   const end=performance.now()+6000;
   const valid=()=>!signal.aborted&&performance.now()<end&&authorize(g,run,stage,st.all());
   for(const ms of [0,20,40,80,140,240]){
     if(ms)await wait(ms,undefined,{signal});
     check(valid()&&await model.identify(g.local,valid,signal)===g.pin);
     let invoked=false;
     const response=st.change(rows=>{
       let lock;
       try{lock=acquire(st.base)}catch(e){if(e.code==='EEXIST')return null;throw e}
       try{
         check(!signal.aborted&&performance.now()<end&&authorize(g,run,stage,rows));
         invoked=true;
         return send();
       }finally{lock.release()}
     },true);
     if(invoked)return response;
     check(response===null);
   }
   throw new ScheduleError('未能取得本机提交锁。');
 }
 function launch(g,v){
   const {scope}=v;
   const claim=p.join(st.dir,scope+'.claim.json');
   publish(claim,v);check(sha(regular(claim,2048))===sha(v));
   check(current(g));
   const compiled=flow.compile({dir:st.dir,scope,steps:g.steps,local:g.local,pin:g.pin,
     authorized:(run,stage)=>authorize(g,run,stage,st.all()),
     commit:(run,stage,signal,send)=>submit(g,run,stage,signal,send)});
   const {id}=require('./jobs').startJob(compiled);
   const link={id,scope,claim:sha(v)},target=p.join(st.dir,scope+'.job.json');
   publish(target,link);check(sha(regular(target,1024))===sha(link));
 }
 // Different goals can share a minute, not an inference. Leave each later
 // goal unsent and unclaimed while the current local task owns the device.
 // No backlog is drained outside its approved minute.
 function occupied(rows,id,at){
   return model.isBusy()||require('./jobs').localBusy('local_ollama')||
     rows.some(r=>r.id!==id&&r.last?.kind==='attempt'&&(
        (r.last.at===at&&!fs.existsSync(p.join(st.dir,r.last.scope+'.job.json')))||
        receipt(r)?.state==='running'));
 }
 function advance(g,at,missed){
   const row=st.change(rows=>{
     const r=rows.find(r=>r.id===g.id);
     check(owned(r,g)&&still(g)&&!busy(receipt(r)));
     const o=r.owner,t=clock();
     check(o.nextAt===at&&t>=at&&t<o.until&&steady()<g.deadline&&(missed||t-at<minute));
     if(!missed&&occupied(rows,g.id,at))return null;
     if(missed)r.last={kind:'missed',at};
     else{
       check(o.remaining>0);o.remaining--;
       r.last={kind:'attempt',at,scope:slot(r,at),count:g.steps.length,request:randomUUID()};
     }
     const following=next(r.rule,t);
     o.nextAt=o.remaining&&following&&following<o.until?following:null;
     // Revision identifies the grant, not its background progress. A pause
     // clicked during a tick must still revoke that exact grant.
     if(missed&&!o.nextAt)disarm(r,'missed');
     return r;
   },true);
   if(!row)return;
   g.seal=sha(row);
   if(!row.owner)return drop(g);
   if(!missed){g.scope=row.last.scope;launch(g,row.last)}
 }
 async function tick(g){
   if(g.stopping)return stop(g,g.stopping.reason,g.stopping.mark);
   const row=st.all().find(r=>r.id===g.id);
   if(!owned(row,g))return drop(g);
   const at=clock(),mono=steady(),prev=g.last,skew=mono-g.mono-(at-prev);
   if(!num(at)||at<prev||mono<g.mono||skew>5000)return stop(g,'clock');
   g.last=at;g.mono=mono;
   const o=row.owner;
   if(at>=o.until||mono>=g.deadline)return stop(g,'expired',true);
   if(!still(g))return stop(g,'changed',true);
   // Once a completed receipt has been verified, leave its private text off
   // the idle poll path. Always verify it again before the next occurrence.
   if(at<o.nextAt&&g.verified===g.scope)return;
   const last=receipt(row);
   if(last?.state==='unknown')return stop(g,'unknown');
   if(last?.state==='failed'&&row.last?.scope===g.scope)return stop(g,'failed');
   if(last?.state==='complete')g.verified=g.scope;
   if(busy(last)){
     if(o.nextAt&&at>=o.nextAt)return stop(g,'busy');
     return;
   }
   if(!o.nextAt)return stop(g,'finished');
   if(at<o.nextAt)return;
   if(boot>=o.nextAt||at-o.nextAt>=minute||at-prev>90000||skew< -5000)return advance(g,o.nextAt,true);
   if(occupied(st.all(),g.id,o.nextAt))return;
   const id=await model.identify(g.local,()=>current(g)).catch(()=>null);
   if(!current(g))return stop(g,'changed',true);
   if(id!==g.pin)return stop(g,id?'changed':'offline',true);
   if(clock()-o.nextAt>=minute)return advance(g,o.nextAt,true);
   advance(g,o.nextAt,false);
 }
 function pulse(){
   if(!running)running=(async()=>{
     for(const g of [...grants.values()]){
       try{await tick(g)}catch{try{stop(g,'unknown')}catch{drop(g)}}
     }
   })().finally(()=>{running=null});
   return running;
 }
 async function panel(a){
   check(!closed&&num(clock()));
   if(a?.command==='list'){
     check(exact(a,['command']));
     const state=studio();
     const templates=core.templates(state.data?.workflowTemplates||[]).map(t=>({name:t.name,available:flow.supported(t),steps:t.slots.length}));
     const local=require('./settings-core.cjs').settings(state.data?.settings).local;
     return {version:1,now:clock(),studioRevision:state.revision,templates,
       configured:local?.engine==='ollama'&&!!local.model,rows:st.all().map(view)};
   }
   const keys=['command','id','revision'],{id,revision}=a||{};
   if(a?.command==='save'){
     check(exact(a,[...keys,'studioRevision','template','goal','rule'])&&
       (id===''&&revision===0||uuid(id)&&num(revision))&&typeof a.template==='string'&&typeof a.goal==='string');
     const state=studio();
     check(num(state.revision)&&state.revision===a.studioRevision,'工作流或设置已改变，请刷新后重试。');
     check(next(a.rule,clock()),'请选一个未来的运行时间。');
     const {flow:key,templateHash}=resolve(state,a.template,a.goal);
     const row=st.change(rows=>{
       const prev=id&&find(rows,id,revision);
       if(prev)check(!active(prev,clock())&&!busy(receipt(prev)),'请先暂停并核对上次运行。');
       const row={id:id||randomUUID(),revision:revision+1,template:a.template,goal:a.goal,
        rule:structuredClone(a.rule),templateHash,flow:key,owner:null,reason:'paused',
        last:prev&&prev.flow===key?prev.last:null};
       if(prev)rows[rows.indexOf(prev)]=row;else rows.push(row);
       return row;
     });
     return view(row);
   }
   check(uuid(id)&&num(revision)&&exact(a,a.command==='grant'?[...keys,'preview']:keys));
   if(a.command==='pause'){
     const row=st.change(rows=>{
       const r=find(rows,id,revision);
       check(!!r.owner,'已经停止。');
       disarm(r,'paused');return r;
     });
     if(grants.has(id))drop(grants.get(id));
     return view(row);
   }
   const r=find(st.all(),id,revision);
   if(a.command==='result'){
     const result=flow.receipt(st.dir,r.last,true);
     check(result?.state==='complete','请先核实原单。未读到完整的本机交付。');return result;
   }
   check(['preview','grant'].includes(a.command)&&!active(r,clock())&&!busy(receipt(r)),'请先暂停或核对未结原单。');
   const state=studio(),plan=resolve(state,r.template,r.goal);
   check(plan.templateHash===r.templateHash&&plan.flow===r.flow,'模板或分工已改变，请先编辑并重新保存。');
   check(plan.local?.engine==='ollama'&&!!plan.local.model,'请在设置里保存一个本机 Ollama 模型，先手动加载。');
   const studioHash=sha(state.data),same=()=>!closed&&sha(studio().data)===studioHash&&
     studio().revision===state.revision&&sha(find(st.all(),id,revision))===sha(r);
   if(a.command==='grant'){
     const t=proposal;proposal=null;
     const now=clock(),mono=steady();
     check(t&&uuid(a.preview)&&a.preview===t.preview&&t.id===id&&t.revision===revision&&
       t.studioHash===studioHash&&t.studioRevision===state.revision&&t.seal===sha(r)&&
       now>=t.at&&now<t.at+minute&&now<t.nextAt&&mono>=t.mono&&mono<t.mono+minute&&same(),
       '核对单已过期或发生变化，请重新核对。');
     const token=randomUUID();
     const row=st.change(rows=>{
        const row=find(rows,id,revision);
        check(sha(row)===t.seal&&same()&&!active(row,clock())&&!busy(receipt(row))&&clock()<t.nextAt);
        unclaimed(row,t.nextAt);
        if(row.owner?.nextAt&&row.owner.nextAt<=now)row.last={kind:'missed',at:row.owner.nextAt};
        row.owner={token,session,pid:process.pid,until:t.until,nextAt:t.nextAt,remaining:t.limit};
        row.reason='armed';row.revision++;
        return row;
     });
     grants.set(id,{id,token,seal:sha(row),...plan,pin:t.pin,studioHash,studioRevision:state.revision,
       last:now,mono,deadline:mono+t.until-now});
     if(automatic&&!timer){timer=setInterval(pulse,10000);timer.unref()}
     return view(row);
   }
   const opened=clock(),nextAt=next(r.rule,opened);
   check(nextAt&&nextAt<opened+30*day,'下一次运行须在未来 30 天内，请调整时间或稍后启用。');
   unclaimed(r,nextAt);
   const pin=await model.identify(plan.local,same).catch(()=>null);
   check(pin&&same(),'未核实已加载模型和目录指纹。请核对本机连接、加载状态与权限后重试。');
   const at=clock(),until=at+30*day;
   check(at>=opened&&at<nextAt,'运行时间已过或时钟有变化，请重新核对。');
   const preview=randomUUID(),limit=r.rule.repeat==='once'?1:7;
   proposal={id,revision,seal:sha(r),studioHash,studioRevision:state.revision,at,mono:steady(),nextAt,preview,pin,limit,until};
   return {id,revision,preview,expiresAt:Math.min(nextAt,at+minute),until,nextAt,limit,steps:plan.steps,
     label:plan.local.label,model:plan.local.model,fingerprint:pin.slice(0,12)};
 }
 function close(){closed=true;proposal=null;clearInterval(timer);grants.clear();sessions.delete(session)}
 return {panel,pulse,close};
}
module.exports={create,next,ScheduleError};
