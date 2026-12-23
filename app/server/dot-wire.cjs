'use strict';
// Fixed local handoff vocabulary. No browser access, generic directory methods,
// executable payloads, network, model, or credential store. The local user's
// private application directory (not a project folder) is the trust boundary.
const fs=require('node:fs'),p=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const check=x=>{if(!x)throw Error('handoff_unavailable')};
const exact=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const stamp=n=>Number.isSafeInteger(n)&&n>0;
const count=(v,max,min=0)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const states=['queued','running','succeeded','failed','blocked','cancelled'];
const actions=['reconcile_only','check_dependencies','inspect_blocker','review_result'];
const actionFor=(state,hold)=>hold?'reconcile_only':state==='queued'?'check_dependencies':
  state==='succeeded'?'review_result':['failed','blocked'].includes(state)?'inspect_blocker':null;
function validateQuery(q){
  check(uuid(q?.view)&&uuid(q.request)&&q.version===1);
  const minimal=['version','view','request','kind'];
  if(q.kind==='suggest')check(exact(q,[...minimal,'revision','ticket','action'])&&
     stamp(q.revision)&&q.ticket==='Q01'&&actions.includes(q.action));
  else check(exact(q,minimal)&&['read','lookup'].includes(q.kind));
}
function validateCard(card,view,now){
  check(exact(card,['version','view','revision','expiresAt','project','workflow','queue','receipts'])&&
    card.version===1&&card.view===view&&stamp(card.revision)&&stamp(card.expiresAt)&&card.expiresAt>now&&card.expiresAt-now<=300000);
  const {project:x,workflow:w,queue,receipts}=card;
  check(exact(x,['slot','files','checks'])&&x.slot==='P1'&&count(x.files,12,1)&&count(x.checks,80,1));
  check(exact(w,['slot','kind','steps'])&&w.slot==='W1'&&w.kind==='team_stages'&&Array.isArray(w.steps)&&
    w.steps.length===2&&w.steps.every((v,i)=>exact(v,['stage','roles'])&&v.stage===i+1&&count(v.roles,i?4:12,1))&&w.steps[0].roles===x.files);
  check(Array.isArray(queue)&&queue.length===1&&Array.isArray(receipts)&&receipts.length===1);
  const [q]=queue,[r]=receipts;
  check(exact(q,['ticket','state','completedStages','proposal'])&&q.ticket==='Q01'&&states.includes(q.state)&&count(q.completedStages,2));
  check(exact(r,['ticket','localIntakes','verifiedStages','gaps','disposition'])&&r.ticket==='Q01'&&
    count(r.localIntakes,x.files+w.steps[1].roles)&&count(r.verifiedStages,2)&&count(r.gaps,256)&&
    ['reconcile_only','review_ready','not_final'].includes(r.disposition));
  const hold=r.disposition==='reconcile_only',action=actionFor(q.state,hold);
  check(hold||r.gaps===0&&r.verifiedStages<=q.completedStages&&
    (q.state==='succeeded'?r.disposition==='review_ready'&&r.verifiedStages===2:r.disposition==='not_final'));
  check(q.proposal===null||q.proposal===action);
}
function validateResult(q,value,now=Date.now()){
  if(q.kind==='read')return validateCard(value,q.view,now);
  check(value?.dispatched===false);
  if(q.kind==='lookup'&&value.state==='not_observed')check(exact(value,['state','dispatched']));
  else check(exact(value,['state','ticket','action','dispatched'])&&value.state==='pending_local_review'&&
    value.ticket==='Q01'&&actions.includes(value.action)&&(q.kind==='lookup'||q.action===value.action));
}
function directory(d){
  check(p.isAbsolute(d)&&!d.startsWith('\\\\')&&p.resolve(d)===d&&p.dirname(d)!==d);
  const s=fs.lstatSync(d,{bigint:true});
  check(s.isDirectory()&&!s.isSymbolicLink()&&s.ino!==0n&&!p.relative(d,fs.realpathSync.native(d)));
  return [s.dev,s.ino,s.birthtimeNs].join(':');
}
function home(){
  const root=process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA;
  directory(root);
  const data=p.join(root,'TeamStudioLocal');
  directory(data);return data;
}
function folder(view,create=false){
  check(uuid(view));
  const parent=p.join(home(),'dot-local-v1');
  if(create&&!fs.existsSync(parent))fs.mkdirSync(parent,{mode:0o700});
  directory(parent);
  const d=p.join(parent,view);
  if(create)fs.mkdirSync(d,{mode:0o700});
  const ref=directory(d),verify=()=>check(directory(d)===ref);
  const name=k=>{verify();check(k==='lease'||/^(?:in|out)-[0-9a-f-]{36}$/.test(k));return p.join(d,k+'.json')};
  function read(k){
    const f=name(k),s=fs.lstatSync(f,{bigint:true});
    const matches=y=>y.isFile()&&!y.isSymbolicLink()&&y.nlink===1n&&y.ino!==0n&&y.dev===s.dev&&
      y.ino===s.ino&&y.size===s.size&&y.mtimeNs===s.mtimeNs&&y.size>0n&&y.size<=4096n;
    check(matches(s));
    const fd=fs.openSync(f,'r');
    try{
      check(matches(fs.fstatSync(fd,{bigint:true})));
      const raw=Buffer.alloc(Number(s.size));
      check(fs.readSync(fd,raw,0,raw.length,0)===raw.length&&matches(fs.fstatSync(fd,{bigint:true}))&&matches(fs.lstatSync(f,{bigint:true})));
      verify();
      const text=new TextDecoder('utf-8',{fatal:true}).decode(raw),value=JSON.parse(text);
      check(JSON.stringify(value)===text);
      return value;
    }finally{fs.closeSync(fd)}
  }
  function put(k,value){
    const f=name(k),data=JSON.stringify(value);
    check(Buffer.byteLength(data)<=4096);
    const tmp=p.join(d,randomUUID()+'.part');
    const fd=fs.openSync(tmp,'wx',0o600);
    try{
      try{fs.writeFileSync(fd,data);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
      verify();fs.linkSync(tmp,f);
    }finally{verify();fs.unlinkSync(tmp)}
    return ()=>{try{if(JSON.stringify(read(k))===data)fs.unlinkSync(name(k))}catch{}};
  }
  function lease(now){
    const l=read('lease');
    check(exact(l,['version','view','issuedAt','expiresAt'])&&l.version===1&&l.view===view&&
      stamp(l.issuedAt)&&stamp(l.expiresAt)&&l.issuedAt<=now&&l.expiresAt>now&&l.expiresAt-l.issuedAt<=300000);
    return l;
  }
  function watch(f,error){
    verify();
    const w=fs.watch(d,{persistent:false},(_,key)=>{if(typeof key==='string')f(key)});
    w.on('error',error);return ()=>w.close();
  }
  function removeEmpty(){try{verify();fs.rmdirSync(d)}catch{}}
  return {read,put,lease,watch,removeEmpty};
}
const seal=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
module.exports={check,exact,uuid,states,actionFor,validateQuery,validateCard,validateResult,home,folder,seal};
