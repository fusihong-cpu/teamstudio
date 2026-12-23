'use strict';
// Owned by the local, origin-checked Studio window. One explicitly selected
// registered project run. No MCP registration, listener socket or dispatch.
// The file channel identifies a local tool, not a remotely authenticated Dot.
const fs=require('node:fs'),p=require('node:path'),{randomUUID}=require('node:crypto'),{performance}=require('node:perf_hooks');
const {check,exact,uuid,states,actionFor,validateQuery,validateCard,validateResult,home,folder,seal}=require('./dot-wire.cjs');
const {receiptScope}=require('./projects'),{jobStatus,jobDir}=require('./jobs'),handoffs=require('./handoffs');
const windowMs=300000;
function selected(id){
  check(uuid(id));
  const location=p.join(home(),'jobs',id);
  check(fs.realpathSync.native(location)===location&&jobDir(id)===location);
  const stat=fs.lstatSync(p.join(location,'status.json'));
  check(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size<=16*1024*1024);
  const {readStudio,credentialText}=require('./index');
  const state=readStudio(),job=jobStatus({id});
  check(job.id===id&&states.includes(job.status)&&job.stages?.length===2&&!job.parent);
  const enrolled=receiptScope(state,job,location,credentialText);
  const steps=job.stages.map((s,i)=>{
    check(states.includes(s.status)&&Array.isArray(s.roles)&&s.roles.every(r=>states.includes(r.status)&&!r.carried));
    return {stage:i+1,roles:s.roles.length};
  });
  // A project card is never a request to inspect a linked job. Stale or
  // inconsistent continuation markers make this card reconciliation-only.
  const linked=['continuation.intent.json','continuation.child.json'].some(k=>fs.lstatSync(p.join(location,k),{throwIfNoEntry:false}));
  const trace=linked?{id,format:0,accepted:0,verified:0,missing:[{}],reconciliation:[]}:handoffs.inspect(location,job);
  check(trace.id===id);
  const completedStages=job.stages.filter(s=>s.status==='succeeded'&&s.roles.every(r=>r.status==='succeeded')).length;
  const all=steps[0].roles+steps[1].roles,done=job.status==='succeeded';
  const hold=trace.format!==4||job.deliveryProtocol!==1||trace.missing.length>0||trace.continuation||
    job.persistenceError||job.startupFailure||job.ownerExited||job.project.rollbackFailed||
    job.project.cleanupWarning||job.project.journalWarning||enrolled.recoveryPending||
    trace.verified>completedStages||!Array.isArray(trace.reconciliation)||
    trace.reconciliation.some(v=>v.hold!==false||!['running','quota','confirmed'].includes(v.state))||
    (done&&(!job.project.published||completedStages!==2||trace.verified!==2||trace.accepted!==all||
      !job.project.checks.every(v=>v.status==='succeeded')||trace.reconciliation.some(v=>v.state!=='confirmed')))||
    (!done&&job.project.published);
  const action=actionFor(job.status,!!hold);
  return {mark:seal([state.revision,enrolled,job,trace]),action,summary:{
    revision:state.revision,project:{slot:'P1',files:enrolled.files,checks:enrolled.checks},
    workflow:{slot:'W1',kind:'team_stages',steps},
    queue:[{ticket:'Q01',state:job.status,completedStages,proposal:null}],
    receipts:[{ticket:'Q01',localIntakes:trace.accepted,verifiedStages:trace.verified,gaps:trace.missing.length,
      disposition:hold?'reconcile_only':done?'review_ready':'not_final'}]}};
}
function serve({clock=Date.now,steady=()=>performance.now()}={}){
  let pending=null,live=null;
  function close(){
    const x=live;live=null;
    if(!x)return;
    clearTimeout(x.timer);x.stop?.();
    for(const off of x.items.values())off();
    x.clean?.();x.pipe?.removeEmpty();
  }
  function current(x){
    check(x&&x===live);
    try{
      const now=clock();
      check(Number.isSafeInteger(now)&&now>=x.last&&now<x.expiresAt&&steady()-x.start<windowMs);
      check(x.pipe.lease(now).expiresAt===x.expiresAt);
      x.last=now;
    }catch{close();throw Error('inactive')}
  }
  function confirm(x){
    current(x);
    try{check(selected(x.id).mark===x.mark)}
    catch{close();throw Error('changed')}
    current(x);
  }
  function answer(x,q){
    validateQuery(q);
    check(q.view===x.view);
    confirm(x);
    if(q.kind==='read'){
      x.read=true;return x.card;
    }
    check(x.card.queue[0].proposal!==null);
    if(q.kind==='lookup')return x.receipt||{state:'not_observed',dispatched:false};
    check(x.read&&!x.receipt&&q.revision===x.card.revision&&q.action===x.card.queue[0].proposal);
    // The owner keeps the only authoritative proposal. Losing the file
    // response is not a second grant. An owner restart invalidates the view.
    x.receipt=Object.freeze({state:'pending_local_review',ticket:'Q01',action:q.action,dispatched:false});
    x.confirmation=randomUUID();
    return x.receipt;
  }
  function receive(x,request){
    if(live!==x||x.seen.has(request))return;
    if(x.seen.size>=48){close();return}
    x.seen.add(request);
    let q,value;
    try{
      q=x.pipe.read('in-'+request);
      check(q.request===request);
      value=answer(x,q);
      validateResult(q,value,clock());
    }catch{value=null}
    if(live!==x)return;
    try{
      current(x);
      const off=x.pipe.put('out-'+request,{version:1,view:x.view,request,value});
      x.items.set(request,off);
      // Reply files contain only the bounded projection, and are short-lived.
      setTimeout(()=>{off();x.items.delete(request)},6000).unref();
    }catch{/* Do not make another proposal or publish a replacement reply. */}
  }
  function start(t,mayPropose){
    const view=randomUUID(),issuedAt=clock(),expiresAt=issuedAt+windowMs;
    const card={version:1,view,expiresAt,...structuredClone(t.summary)};
    check(!mayPropose||!!t.action);
    if(mayPropose)card.queue[0].proposal=t.action;
    validateCard(card,view,issuedAt);
    const x=live={id:t.id,mark:t.mark,card,view,expiresAt,start:steady(),last:issuedAt,seen:new Set(),items:new Map()};
    try{
      x.pipe=folder(view,true);
      x.stop=x.pipe.watch(key=>{
        const m=/^in-([a-f0-9-]{36})\.json$/.exec(key);
        if(m&&uuid(m[1])&&!x.seen.has(m[1])){
          // A rename notification can precede close of the staging hard link.
          setTimeout(()=>receive(x,m[1]),20).unref();
        }
      },()=>{if(x===live)close()});
      x.clean=x.pipe.put('lease',{version:1,view,issuedAt,expiresAt});
      x.timer=setTimeout(()=>{if(x===live)close()},windowMs);x.timer.unref();
      confirm(x);
      return {view,expiresAt,card:structuredClone(card),dispatched:false};
    }catch{close();throw Error('unavailable')}
  }
  function panel(args){
    check(uuid(args?.id));
    const {id,command}=args;
    if(command==='preview'){
      check(exact(args,['command','id']));
      if(live){
        try{confirm(live)}catch{}
        if(live){
          check(live.id===id);
          return {view:live.view,expiresAt:live.expiresAt,card:structuredClone(live.card),dispatched:false};
        }
      }
      const t=selected(id),preview=randomUUID();
      pending={...t,id,preview,time:clock(),start:steady()};
      return {preview,...structuredClone(t.summary),availableAction:t.action};
    }
    if(command==='grant'){
      check(exact(args,['command','id','preview','mayPropose'])&&typeof args.mayPropose==='boolean');
      const t=pending;
      check(!live&&t&&t.id===id&&t.preview===args.preview);
      pending=null;
      check(clock()>=t.time&&clock()-t.time<60000&&steady()-t.start<60000&&selected(id).mark===t.mark);
      return start(t,args.mayPropose);
    }
    const x=live;
    check(x&&id===x.id&&args.view===x.view);
    const base=['command','id','view'];
    if(command==='revoke'){
      check(exact(args,base));close();return {state:'revoked',dispatched:false};
    }
    confirm(x);
    if(command==='status'){
      check(exact(args,base));
      return {state:x.receipt?'pending_local_review':x.read?'read':'waiting',
        ...(x.receipt?{receipt:x.receipt,confirmation:x.confirmation}:{}),dispatched:false};
    }
    check(command==='take'&&exact(args,[...base,'confirmation'])&&x.receipt&&x.confirmation===args.confirmation);
    close();
    return {state:'open_original',id,action:x.receipt.action,dispatched:false};
  }
  return {panel,close(){pending=null;close()}};
}
module.exports={serve};
