'use strict';
// Owner-only adapter. The renderer can select a seat, never a command, URL,
// credential, prompt stack, model route, receipt, or guard policy.
const {performance}=require('node:perf_hooks');
const {setTimeout:wait}=require('node:timers/promises');
const {sha}=require('./handoffs'),{settings,modelId}=require('./settings-core.cjs');
const {createStore,RoomError,check,id,name,exact,member,expose,uuid}=require('./room-store');
const model=require('./local-model'),agent=require('./room-agent');
const pick=(obj,key)=>typeof key==='string'&&Object.hasOwn(obj,key);
const detail=()=>require('./index').readStudio();
const windows=new Map();
const same=(a,b)=>sha(a)===sha(b);
// The audience token rotates on roster and switch changes, even if an
// off→on interval fits entirely between two refreshes. No bodies or DM IDs.
const view=s=>({key:s.key,enabled:s.enabled,rooms:s.enabled?s.rooms.map(({id,name,audience})=>({id,name,audience})):[]});
function find(s,room){
 const r=s.enabled&&s.rooms.find(r=>r.id===room);
 check(r,'协作房间未开启或名单已变化。请重新读取。');return r;
}
function rotate(r){r.audience=uuid();r.memory=uuid();r.pins=[]}
function context(r,channel){
 check(channel===''||member(r,channel),'私聊席位已变更，请重新选择。');
 return sha([r.id,r.audience,channel,channel?member(r,channel):[r.memory,r.pins,r.members]]);
}
function stamp(r,channel){
 return sha([context(r,channel),r.turns.findLast(x=>x.channel===channel)?.id||null]);
}
function ensure(r,channel,ticket){
 check(ticket===stamp(r,channel),'消息或成员已经变化，请刷新后重新核对。');
}
function registry(){
 const state=detail(),config=settings(state.data?.settings).local;
 check(config?.engine==='ollama','请先在设置中保存本机 Ollama 连接，并自行加载要使用的模型。');
 return {fingerprint:sha([state.revision,config]),config};
}
function create({clock=Date.now,steady=()=>performance.now()}={}){
 const st=createStore(),session=uuid(),pending=new Map(),ctl=new AbortController();
 windows.set(session,pending);
 let verified,preview,closed=false;
 const fresh=(op,ttl)=>!closed&&!!op&&clock()>=op.at&&clock()-op.at<ttl&&steady()>=op.mono&&steady()-op.mono<ttl;
 const active=(t)=>{
   if(t.pid===process.pid)return windows.get(t.session)?.has(t.id)===true;
   if(clock()<t.at||clock()>=t.until)return false;
   try{process.kill(t.pid,0);return true}catch(e){return e.code!=='ESRCH'}
 };
 const pins=(r,strict=true)=>r.pins.map(reference=>{
   try{return {reference,text:st.source(r,reference,160)}}
   catch(e){if(strict)throw e;return {reference,invalid:true}}
 });
 function feed(r,channel,before){
   const key=stamp(r,channel),rows=r.turns.filter(x=>x.channel===channel);
   const end=before===''?rows.length:rows.findIndex(x=>x.id===before);check(end>=0);
   const slice=rows.slice(Math.max(0,end-12),end);
   const turns=slice.map(entry=>{
     let t;
     try{t=st.question(r,entry)}catch{return {id:entry.id,unavailable:true,replies:[]}}
     const live=active(t);
     return {id:t.id,at:t.at,body:t.body,old:r.audience!==t.audience,
       replies:t.to.map((seat,i)=>({seat:expose(seat),...st.readAnswer(t,i,live)}))};
   });
   return {id:r.id,name:r.name,channel,audience:r.audience,stamp:key,members:r.members.map(expose),
     pins:channel?[]:pins(r,false),turns,older:end>slice.length?slice[0].id:''};
 }
 function prepare(a){
   const r=find(st.state(),a.id),channel=a.channel;ensure(r,channel,a.stamp);
   check(agent.clean(a.text,1600),'请输入 1–1600 字的文本，请不要粘贴凭据。');
   check(Array.isArray(a.to)&&a.to.length<=4&&new Set(a.to).size===a.to.length&&
      (!channel||a.to.length===1&&a.to[0]===channel),'单聊只选本人；群里最多点名 4 位。');
   const to=a.to.map(k=>{const m=member(r,k);check(m,'点名的成员已经离席。');return m});
   const reference=channel||!to.length?[]:pins(r).map(p=>p.text);
   const fingerprint=to.length?registry().fingerprint:null;
   const data={room:r.id,channel,context:context(r,channel),audience:r.audience,to,reference,body:a.text,fingerprint};
   const token=uuid();
   preview={token,stamp:a.stamp,at:clock(),mono:steady(),data};
   return {token,channel,body:a.text,recipients:to.map(expose),reference};
 }
 function dispatch(op){
   check(fresh(op,60000),'确认已过期，请重新预览本条消息。');
   const d=op.data;
   const t=st.change(s=>{
     const r=find(s,d.room);ensure(r,d.channel,op.stamp);
     check(context(r,d.channel)===d.context&&d.to.every(m=>same(m,member(r,m.id))));
     if(d.to.length)check(registry().fingerprint===d.fingerprint&&same(d.reference,d.channel?[]:pins(r).map(p=>p.text)),
       '模型设置或参考已变化，请重新核对。');
     check(fresh(op,60000));
     const at=clock(),t={...d,id:uuid(),pid:process.pid,session,at,until:at+5*60000};
     st.reserve(r,t);return t;
   },!!d.to.length);
   if(t.to.length){
     const timer=AbortSignal.timeout(5*60000),signal=AbortSignal.any([timer,ctl.signal]);
     const item={at:t.at,mono:steady(),signal};
     pending.set(t.id,item);
     // A durable question and its room index exist before any seat can send.
     setImmediate(()=>serve(t,item).catch(()=>{}).finally(()=>pending.delete(t.id)));
   }
   return {id:t.id,requested:t.to.length};
 }
 // A visibility refresh or unrelated room edit can own the mutex briefly.
 // Yield only before entering fn; once fn starts, never repeat it or the POST.
 async function locked(fn){
   for(const ms of [0,20,40,80,160]){
     if(ms)await wait(ms);
     let entered=false;
     try{return await st.change(s=>{entered=true;return fn(s)},true)}
     catch(e){if(entered||!e.beforeLock)throw e}
   }
   throw new RoomError('本机记录暂时繁忙。');
 }
 async function serve(t,item){
   for(const [index,seat] of t.to.entries()){
     const valid=s=>{
       try{
         if(!fresh(item,300000)||clock()>=t.until||item.signal.aborted||pending.get(t.id)!==item)return null;
         const r=find(s||st.state(),t.room),entry=r.turns.find(e=>e.id===t.id),current=registry();
         if(context(r,t.channel)!==t.context||!entry||entry.digest!==sha(t)||!same(st.question(r,entry),t)||
            !same(member(r,seat.id),seat)||current.fingerprint!==t.fingerprint||
            !same(t.reference,t.channel?[]:pins(r).map(p=>p.text)))return null;
         return {...current.config,model:seat.model};
       }catch{return null}
     };
     let answer;
     try{
       if(valid()){
         const result=await agent.run({dir:st.home(t.id),turn:t,index,signal:item.signal,valid,commit:(attempt,signal,send)=>
            locked(s=>{
              check(!signal.aborted&&valid(s));
              st.mark(t,index,attempt);
              // Marking can block on the disk: recheck before request.end().
              check(!signal.aborted&&valid(s));
              return send();
            })});
         if(result.ok)answer=result.text;
       }
     }catch{} // member failure never changes identity or causes a second send
     try{await locked(s=>st.finish(t,index,valid(s)?answer:undefined))}catch{}
   }
 }
 async function panel(a){
   check(!closed);
   const shape=(...fields)=>check(exact(a,['command',...fields]));
   if(a.command==='state'){
     shape();return {...view(st.state()),agents:agent.profile,personas:agent.personas,efforts:agent.effort};
   }
   if(a.command==='toggle'){
     shape('key','enabled');check(typeof a.enabled==='boolean');
     const result=st.change(s=>{
       check(a.key===s.key&&a.enabled!==s.enabled,'开关已变化，请重新读取。');
       s.enabled=a.enabled;s.key=uuid();s.rooms.forEach(rotate);return view(s);
     });
     verified=preview=null;return result;
   }
   check(st.state().enabled,'请先在独立工作室设置中开启协作房间。');
   if(a.command==='create'){
     shape('key','name');check(name(a.name),'请使用 1–32 字的房间名，不含网址和特殊符号。');
     return st.change(s=>{
       check(s.enabled&&s.key===a.key&&s.rooms.length<8&&!s.rooms.some(r=>r.name===a.name),'房间名已存在、列表已更新或已达 8 个。');
       const room={id:uuid(),name:a.name,members:[],turns:[]};rotate(room);
       s.rooms.push(room);s.key=uuid();return {id:room.id};
     });
   }
   if(a.command==='read'){
     shape('id','channel','before');return feed(find(st.state(),a.id),a.channel,a.before);
   }
   if(a.command==='models'||a.command==='verify'){
     const selected=a.command==='verify';
     shape('id','audience',...(selected?['model']:[]));
     if(selected)check(modelId(a.model));
     const memberModel=selected?a.model:'',host=registry(),config={...host.config,model:memberModel};
     const valid=()=>!closed&&find(st.state(),a.id).audience===a.audience&&registry().fingerprint===host.fingerprint;
     const result=await model.roomCatalog(config,valid,ctl.signal);
     check(valid());
     if(!selected)return {models:result};
     const token=uuid();
     verified={token,at:clock(),mono:steady(),id:a.id,audience:a.audience,host:host.fingerprint,result};
     return {token,model:result.model,levels:result.levels};
   }
   if(a.command==='seat'||a.command==='remove'){
     const remove=a.command==='remove';
     shape('id','audience','replace',...(remove?[]:['token','name','effort','agent','persona']));
     let choice=null;
     if(!remove){
       choice=verified;check(choice&&choice.token===a.token);verified=null;
       check(name(a.name)&&pick(agent.profile,a.agent)&&pick(agent.personas,a.persona)&&choice.result.levels.includes(a.effort),
          '请核对称呼、Agent、人设和本机可用档位。');
     }
     return st.change(s=>{
       const r=find(s,a.id);
       check(a.audience===r.audience&&((!remove&&a.replace===''&&r.members.length<8)||member(r,a.replace)),
         '名单已变化，或房间已有 8 位成员。');
       const place=r.members.findIndex(m=>m.id===a.replace);
       if(remove){r.members.splice(place,1);rotate(r);return {removed:true}}
       check(fresh(choice,90000)&&choice.id===r.id&&choice.audience===r.audience&&choice.host===registry().fingerprint,
          '本机模型核对已过期，请重新读取。');
       check(!r.members.some(m=>m.id!==a.replace&&m.name===a.name),'请换一个不重复的称呼。');
       const m={id:uuid(),name:a.name,agent:a.agent,persona:a.persona,effort:a.effort,model:choice.result.model,pin:choice.result.pin};
       if(place>=0)r.members.splice(place,1,m);else r.members.push(m);
       rotate(r);return {member:expose(m)};
     },!remove);
   }
   if(a.command==='pin'){
     shape('id','stamp','reference','keep');check(typeof a.keep==='boolean');
     return st.change(s=>{
       const r=find(s,a.id);ensure(r,'',a.stamp);
       check(r.pins.includes(a.reference)!==a.keep);
       if(a.keep){
         check(r.pins.length<3,'最多保留 3 条群内共识。');
         st.source(r,a.reference,160);r.pins.push(a.reference);
       }else r.pins=r.pins.filter(x=>x!==a.reference);
       r.memory=uuid();return {pins:pins(r,false)};
     });
   }
   if(a.command==='draft'){
     shape('id','stamp','reference');const r=find(st.state(),a.id);ensure(r,'',a.stamp);
     return {text:st.source(r,a.reference,800)};
   }
   if(a.command==='preview'){
     shape('id','channel','stamp','to','text');preview=null;return prepare(a);
   }
   if(a.command==='post'){
     shape('token');check(preview&&preview.token===a.token,'这次确认已使用或不属于本窗口，请先查看记录。');
     const op=preview;preview=null;return dispatch(op);
   }
   throw new RoomError('未识别的房间操作。');
 }
 return {panel,close(){closed=true;ctl.abort();windows.delete(session);verified=preview=null}};
}
module.exports={create,RoomError};
