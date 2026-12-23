'use strict';
// This sidecar belongs to the standalone owner. Keep conversation bodies and
// guard receipts out of studio-v41, generic job history and portable templates.
const fs=require('node:fs'),p=require('node:path'),{randomUUID:uuid}=require('node:crypto');
const {sha,regular,publish}=require('./handoffs'),lock=require('./studio-lock');
const agent=require('./room-agent'),guard=require('./guard'),{modelId}=require('./settings-core.cjs');
class RoomError extends Error{}
const check=(v,msg)=>{if(!v)throw new RoomError(msg||'无法核对协作记录。请刷新，勿重复提交。')};
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const id=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const name=v=>agent.clean(v,32)&&/^[\p{L}\p{N}][\p{L}\p{N} ·()（）_.–-]*$/u.test(v);
const key=(o,s)=>typeof s==='string'&&Object.hasOwn(o,s);
const many=(a,n,pred,unique=x=>x)=>Array.isArray(a)&&a.length<=n&&a.every(pred)&&new Set(a.map(unique)).size===a.length;
const seat=m=>exact(m,['id','name','agent','persona','model','effort','pin'])&&id(m.id)&&name(m.name)&&
 key(agent.profile,m.agent)&&key(agent.personas,m.persona)&&key(agent.effort,m.effort)&&modelId(m.model)&&hash(m.pin);
const ref=s=>typeof s==='string'&&id(s.slice(0,36))&&/^:[u0-3]$/.test(s.slice(36));
const member=(r,target)=>r.members.find(m=>m.id===target);
const expose=({id,name,agent,persona,model,effort})=>({id,name,agent,persona,model,effort});
function validate(data){
 check(exact(data,['enabled','key','rooms'])&&typeof data.enabled==='boolean'&&id(data.key)&&many(data.rooms,8,r=>
  exact(r,['id','name','audience','memory','members','pins','turns'])&&id(r.id)&&name(r.name)&&
  id(r.audience)&&id(r.memory)&&many(r.members,8,seat,m=>m.id)&&many(r.pins,3,ref)&&
  many(r.turns,1024,t=>exact(t,['id','channel','digest'])&&id(t.id)&&hash(t.digest)&&(t.channel===''||id(t.channel)),t=>t.id),r=>r.id));
}
function directory(dir,create){
 if(!fs.lstatSync(dir,{throwIfNoEntry:false})){
   if(!create)return false;
   try{fs.mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
 }
 const st=fs.lstatSync(dir);
 check(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(dir)===dir);
 return true;
}
function createStore(){
 const root=process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA;
 check(p.isAbsolute(root)&&!root.startsWith('\\\\')&&p.dirname(root)!==root);
 const base=p.join(root,'TeamStudioLocal'),dir=p.join(base,'rooms-v1'),file=p.join(dir,'state.json');
 const exists=create=>directory(root,false)&&directory(base,create)&&directory(dir,create);
 const state=()=>{
   if(!exists(false)||!fs.lstatSync(file,{throwIfNoEntry:false}))return {enabled:false,key:'new',rooms:[]};
   lock.waitForPublisher(file);
   const row=regular(file,2*1024*1024);
   check(row.version===1&&sha(row.data)===row.digest);
   validate(row.data);return row.data;
 };
 function change(fn,withSettings=false){
   check(exists(true));
   let ticket,studio;
   try{
     try{ticket=lock.acquire(dir);if(withSettings)studio=lock.acquire(base)}
     catch(e){
       if(e.code==='EEXIST')throw Object.assign(new RoomError('另一个窗口正更新，请稍后刷新。'),{beforeLock:true});
       throw e;
     }
     const data=state(),old=sha(data),result=fn(data),digest=sha(data);
     if(old===digest)return result;
     validate(data);
     const json=JSON.stringify({version:1,data,digest});
     check(Buffer.byteLength(json)<2*1024*1024);
     const fd=fs.openSync(ticket.temp,'wx',0o600);
     try{fs.writeFileSync(fd,json);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
     lock.replaceSynced(ticket.temp,file,json);check(sha(state())===digest);
     return result;
   }finally{try{studio?.release()}finally{ticket?.release()}}
 }
 const home=run=>{
   check(id(run)&&exists(false));
   const folder=p.join(dir,run);check(directory(folder,false));return folder;
 };
 function reserve(r,turn){
   check(r.turns.length<1024&&id(turn.id)&&turn.room===r.id,'本群已达到本机记录上限，请另开房间。');
   fs.mkdirSync(p.join(dir,turn.id),{mode:0o700});
   const f=p.join(home(turn.id),'question.json');
   publish(f,turn);check(sha(regular(f,65536))===sha(turn));
   r.turns.push({id:turn.id,channel:turn.channel,digest:sha(turn)});
 }
 function question(r,entry){
   const t=regular(p.join(home(entry.id),'question.json'),65536);
   check(sha(t)===entry.digest&&t.id===entry.id&&t.room===r.id&&t.channel===entry.channel&&
     id(t.audience)&&hash(t.context)&&agent.clean(t.body,1600)&&many(t.to,4,seat,m=>m.id)&&
     Array.isArray(t.reference)&&t.reference.length<=3&&t.reference.every(s=>agent.clean(s,160))&&
     (!t.channel||t.to.length===1&&t.to[0].id===t.channel&&!t.reference.length)&&
     Number.isSafeInteger(t.at)&&Number.isSafeInteger(t.pid)&&t.pid>0&&t.pid<=2147483647);
   return t;
 }
 function files(t,index){
   const dir=home(t.id);check(index>=0&&index<t.to.length&&Number.isInteger(index));
   return {dir,slot:{dir,run:t.id,stage:0,index},
     sent:p.join(dir,'sent-'+index+'.json'),done:p.join(dir,'out-'+index+'.json')};
 }
 function mark(t,i,attempt){
   const {sent}=files(t,i),v={run:t.id,index:i,seat:t.to[i].id,attempt:attempt.id,scope:attempt.scope};
   publish(sent,v);check(sha(regular(sent,1024))===sha(v));
 }
 function verify(t,i,text){
   const {sent,slot}=files(t,i),s=t.to[i];
   const stamp=regular(sent,1024),log=guard.inspect(slot);
   const scope=sha([t.id,t.room,t.channel,t.context,i,s]);
   const input=sha(JSON.stringify({ask:t.body,reference:t.reference}));
   check(stamp.run===t.id&&stamp.index===i&&stamp.seat===s.id&&stamp.scope===scope&&
    log.state==='approved'&&log.events[0].scope===scope&&log.events[0].input===input&&
    log.events[1].modelDigest===sha(s.model)&&log.final.attempt===stamp.attempt&&
    log.final.source==='local_ollama'&&log.final.proof===sha(text)&&agent.clean(text,2000));
 }
 function finish(t,i,answer){
   const {done,sent}=files(t,i);
   if(answer!==undefined)verify(t,i,answer);
   const row={run:t.id,index:i,seat:t.to[i].id,
     state:answer!==undefined?'answered':fs.lstatSync(sent,{throwIfNoEntry:false})?'unknown':'unsent',
     text:answer??''};
   publish(done,row);check(sha(regular(done,16384))===sha(row));
 }
 function readAnswer(t,i,live){
   try{
     const {done,sent}=files(t,i);
     if(!fs.lstatSync(done,{throwIfNoEntry:false})){
       const sentOnce=!!fs.lstatSync(sent,{throwIfNoEntry:false});
       return {state:live?(sentOnce?'waiting':'queued'):(sentOnce?'unknown':'unsent')};
     }
     const row=regular(done,16384);
     check(row.run===t.id&&row.index===i&&row.seat===t.to[i].id);
     if(row.state==='answered'){
       verify(t,i,row.text);
       return {state:row.state,text:row.text};
     }
     check(row.state==='unsent'&&!fs.lstatSync(sent,{throwIfNoEntry:false}));
     return {state:'unsent'};
   }catch{return {state:'unknown'}}
 }
 // Only current, public, original text can be pinned or handed to the editor.
 function source(r,reference,limit){
   check(ref(reference));
   const entry=r.turns.find(x=>x.id===reference.slice(0,36)&&!x.channel);
   check(entry,'仅可选择本群消息。');
   const t=question(r,entry);check(t.audience===r.audience,'成员已变化，请仅选择当前名单下的发言。');
   const i=reference.slice(37),value=i==='u'?t.body:readAnswer(t,Number(i),false).text;
   check(agent.clean(value,limit),'这条内容无法核对或太长。请先在群中填写一条短摘录。');
   return value;
 }
 return {state,change,home,reserve,question,mark,finish,readAnswer,source};
}
module.exports={createStore,RoomError,check,id,name,exact,member,expose,uuid};
