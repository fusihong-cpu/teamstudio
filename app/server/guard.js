'use strict';
// The scheduler accepts status records from trusted local adapters only. Nothing
// in this file authorizes an account, tests a remote endpoint or carries a key.
const {createHash}=require('node:crypto');
const key=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(s)&&!['constructor','prototype'].includes(s);
const model=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_:./-]{0,149}$/i.test(s);
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const hash=s=>createHash('sha256').update(typeof s==='string'?s:JSON.stringify(s)).digest('hex');
const sensitive=s=>/(?:\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|pk-)[\w-]{12,}|\bya29\.[\w.-]{12,}|\bBearer\s+\S{8,}|\beyJ[\w-]{8,}\.[\w-]{5,}\.[\w-]{5,}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|cookie|password|secret|authorization)\s*["']?\s*[:=]\s*["']?[^\s&]{6,}|https?:\/\/[^\s/@]+:[^\s/@]+@)/i.test(s);
const number=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const unique=a=>a.length===new Set(a).size;
const list=(a,n=12)=>Array.isArray(a)&&a.length<=n&&unique(a)&&a.every(key);
const protocols=['chat','responses','agent','local','manual'];
const scopes=['local','approved-text','project-copy','approved-media'];
const labels=Object.freeze({
 policy:'授权条件不完整', malformed:'状态记录无效', duplicate:'出现不唯一的候选编号',
 unknown:'候选不在批准顺序内', identity:'登记身份已变化', scope:'不符合任务或资料范围',
 independent:'账号组与独立核查冲突', capability:'能力不匹配', model:'模型或协议不匹配',
 authorization:'缺少当次授权或授权已失效', health:'站点不可用或尚未核实',
 quota:'额度不足或状态未知', cost:'费用未确认或超出本次上限', quality:'质量未达到当前任务要求',
 stale:'健康记录过期或时间异常', exhausted:'本轮已经排除', selected:'符合范围、能力与当次预算',
 reserved:'已保留本次尝试', busy:'本地通道尚未空闲', unavailable:'本地入口不可用，未发送',
 denied:'权限校验未通过', changed:'派送前条件已变化', before:'尚未调用执行端',
 sent:'已记录单次提交意图', received:'已核实本次回件指纹', invalid:'回件不完整或与本次尝试不符',
 unknown_delivery:'送达情况不明，只对账不重发', cancelled:'任务已取消', approved:'独立核查通过',
 failed:'未通过核查', corrected:'已安排一次定向修正', budget:'额外修正超出预算或未获授权',
 retry:'仅本地未送达，有限退避', replace:'选择下一个合格候选', stop:'尚无可用候选',
 format:'输出结构不符合要求', incomplete:'缺少约定交付', mismatched:'实际结果不符合验收项',
 confidential:'交付超出资料边界', reviewer:'独立核查未完成', closed:'本次监护已结束'
});
function validPolicy(p,now){
 return p&&number(now,1,Number.MAX_SAFE_INTEGER)&&key(p.capability)&&model(p.model)&&protocols.includes(p.protocol)&&
   scopes.includes(p.boundary)&&digest(p.scope)&&number(p.maxCost,0,1000000000)&&
   list(p.priority,8)&&p.priority.length&&list(p.avoid??[])&&number(p.targetQuality??70,0,100)&&
   number(p.maxAgeMs??180000,1,180000)&&number(p.maxRetries??0,0,2)&&number(p.maxCorrections??0,0,1)&&
   (p.require===undefined||list(p.require,4)&&(!p.require.length||
      p.boundary==='local'&&p.protocol==='local'&&p.require.every(s=>/^(?:persona|skill|mcp|knowledge)\.[a-z]+$/.test(s))))&&
   (p.bindings===undefined||Array.isArray(p.bindings)&&p.bindings.length===p.priority.length&&
    p.bindings.every((b,i)=>b?.id===p.priority[i]&&key(b.resource)&&model(b.model)&&protocols.includes(b.protocol)));
}
function rejection(p,c,now){
 if(!c||!key(c.id)||!key(c.resource))return 'malformed';
 const index=p.priority.indexOf(c.id);
 if(index<0)return 'unknown';
 const target=p.bindings?.[index]||p;
 if(target.resource&&target.resource!==c.resource)return 'identity';
 if((p.avoid||[]).includes(c.resource))return 'independent';
 if(c.scope!==p.scope||c.boundary!==p.boundary||p.boundary==='local'&&c.protocol!=='local')return 'scope';
 if(!list(c.capabilities)||!c.capabilities.includes(p.capability))return 'capability';
 if(target.model!==c.model||target.protocol!==c.protocol)return 'model';
 if(c.authorized!==true||!number(c.expiresAt,now+1,Number.MAX_SAFE_INTEGER))return 'authorization';
 if(!number(c.observedAt,Math.max(1,now-(p.maxAgeMs??180000)),now))return 'stale';
 // Explicit local CLI choices are ordered by the user. Installation says
 // nothing about remote health, quota, response time or model quality.
 if(p.selection==='explicit-client'){
   if(p.boundary!=='approved-text'||p.protocol!=='agent'||target.protocol!=='agent'||
      p.maxCost!==0||p.maxCorrections||c.cost!==0||c.quota!=='subscription'||c.health!=='installed')return 'policy';
   return '';
 }
 if(!['ready','degraded'].includes(c.health)||!number(c.reliability,0,100)||!number(c.latencyMs,0,600000))return 'health';
 if(!['sufficient','subscription','local'].includes(c.quota)||c.quota==='local'&&c.protocol!=='local')return 'quota';
 if(!number(c.cost,0,p.maxCost)||(['local','subscription'].includes(c.quota)&&c.cost!==0))return 'cost';
 if(!number(c.quality,p.targetQuality??70,100))return 'quality';
 return '';
}
function planRoute(policy,candidates,now=Date.now()){
 const ranked=[],skipped=[];
 const skip=(id,reason)=>skipped.push({id,reason,message:labels[reason]});
 if(!validPolicy(policy,now)||!Array.isArray(candidates)||candidates.length>40){
   skip(null,'policy');return {selected:null,ranked,skipped};
 }
 const count=new Map();
 for(const c of candidates)if(c&&key(c.id))count.set(c.id,(count.get(c.id)||0)+1);
 for(const c of candidates){
   const id=key(c?.id)?c.id:null;
   const why=count.get(id)>1?'duplicate':rejection(policy,c,now);
   if(why){skip(id,why);continue}
   if(policy.selection==='explicit-client'){
     ranked.push({id,score:policy.priority.length-policy.priority.indexOf(id),reason:['仅核对本机程序','按确认顺序']});
     continue;
   }
   // A quality floor is mandatory; avoid buying unused model capacity. Integer
   // cost units are fixed by the local grant, never derived from prompt text.
   const index=policy.priority.indexOf(id),reliability=(c.reliability-70)*5;
   const price=policy.maxCost?Math.ceil(90*c.cost/policy.maxCost):0;
   const delay=Math.min(40,Math.floor(c.latencyMs/500));
   const over=Math.floor((c.quality-(policy.targetQuality??70))/5);
   const score=reliability-price-delay-(c.health==='degraded'?130:0)-over-index;
   const reason=[labels.selected,c.health==='ready'?'近期正常':'近期不稳定',
      c.cost?'已核对费用上限':c.quota==='subscription'?'现有订阅':'无新增费用',
      delay>10?'近期响应较慢':'近期响应在范围内'].join(' · ');
   ranked.push({id,score,reason});
 }
 ranked.sort((a,b)=>b.score-a.score||policy.priority.indexOf(a.id)-policy.priority.indexOf(b.id));
 return {selected:ranked[0]?.id??null,ranked,skipped};
}
// Called only with data assembled by the selected adapter. Model-generated
// text cannot declare that a request was not sent or advise which route to use.
function classifyReceipt(attempt,receipt){
 const deny=reason=>({action:'reconcile',reason,message:labels[reason]});
 if(!digest(attempt?.id)||!digest(attempt.scope)||!key(attempt.source)||!model(attempt.model)||
    !receipt||receipt.attempt!==attempt.id||receipt.scope!==attempt.scope||receipt.source!==attempt.source)return deny('invalid');
 if(receipt.status!=='complete'||receipt.error||receipt.partial||receipt.refusal)return deny('unknown_delivery');
 if(receipt.model!==attempt.model||typeof receipt.text!=='string'||!receipt.text.trim()||receipt.text.length>32000||sensitive(receipt.text))return deny('invalid');
 const fingerprint=hash(receipt.text.trim());
 if(receipt.digest!==undefined&&receipt.digest!==fingerprint)return deny('invalid');
 return {action:'verify',reason:'received',message:labels.received,digest:fingerprint};
}
const ledger=require('./guard-ledger');
const {setTimeout:pause}=require('node:timers/promises');
const {randomUUID}=require('node:crypto');
const stop=()=>{throw Error('独立监护未能确认此项工作流授权。')};
async function bounded(task,ms,signal){
 const timeout=AbortSignal.timeout(ms),both=signal?AbortSignal.any([signal,timeout]):timeout;
 both.throwIfAborted();
 let reject;
 const aborted=new Promise((_,fail)=>{reject=()=>fail(Error('任务未在限定时间内确认。'));both.addEventListener('abort',reject,{once:true})});
 try{return await Promise.race([Promise.resolve().then(()=>{both.throwIfAborted();return task(both)}),aborted])}
 finally{both.removeEventListener('abort',reject)}
}
// Private server API. A browser can only ask the normal jobs service to
// compile a pre-authorized workflow; it cannot supply policy, code or receipts.
async function execute(opts){
 const {dir,run,stage,index,input,prepare,candidates,signal,onEvent}=opts;
 const reviewer={resource:opts.reviewer?.resource,check:opts.reviewer?.check};
 const policy=structuredClone(opts.policy),now=opts.now||Date.now;
 const timeout=opts.timeoutMs??180000;
 if(!validPolicy(policy,now())||!policy.bindings||typeof input!=='string'||!input.trim()||input.length>100000||sensitive(input)||
    policy.intake!==hash([run,stage,index,hash(input)])||
    !key(reviewer?.resource)||!policy.avoid?.includes(reviewer.resource)||typeof reviewer.check!=='function'||
    typeof candidates!=='function'||typeof prepare!=='function'||!number(timeout,10,180000))stop();
 const slot={dir,run,stage,index},log=ledger.create(slot,onEvent);
 const check=()=>{if(signal)signal.throwIfAborted()};
 const opening=log('open','reserved',{scope:policy.scope,input:hash(input),binding:hash(policy)});
 const remaining={...policy},excluded=new Set();
 let retry=0,rotation=0,repair=null,sending=false,stopReason='stop',finished=false;
 const done=(reason,detail)=>{
   if(finished)stop();
   finished=true;
   log('stop',reason,detail||{});
   return {ok:false,reason,record:ledger.inspect(slot)};
 };
 // Re-acquire status before each selection. Never ask an alternate provider
 // to repair someone else's text; the correction may carry private context.
 try{
  for(;;){
   check();
   const source=await bounded(s=>candidates(s),Math.min(timeout,15000),signal);
   check();
   if(!Array.isArray(source))return done('malformed');
   const fresh=source.filter(c=>!excluded.has(c?.id)&&(!repair||c?.id===repair.source));
   const selection=planRoute(remaining,fresh,now());
   if(!selection.selected)return done(repair?'budget':
      selection.skipped.length&&selection.skipped.every(x=>x.reason==='independent')?'independent':'stop');
   const candidate=structuredClone(fresh.find(c=>c.id===selection.selected)),id=candidate.id;
   const request=hash([opening.seal,id,randomUUID(),repair?.proof||'']);
   const audit={source:id,attempt:request};
   log('choose','selected',{...audit,resource:candidate.resource,score:selection.ranked[0].score,
     health:candidate.health,cost:candidate.cost,quality:candidate.quality,
     assessedAt:candidate.observedAt,modelDigest:hash(candidate.model),
     route:selection.ranked.map(x=>x.id),skips:selection.skipped.map(x=>[x.id,x.reason])});
   const setup=await bounded(s=>prepare({...candidate},s),Math.min(timeout,15000),signal);
   check();
   // This is the only code path allowed to retry: no send function was called.
   const expired=!!rejection(remaining,candidate,now());
   if(expired||setup?.ready!==true||typeof setup.send!=='function'){
     const reason=expired?'changed':setup?.ready===false&&['busy','unavailable','denied','quota'].includes(setup.reason)?setup.reason:'denied';
     log('before',reason,audit);
     if(reason==='busy'&&retry<(policy.maxRetries??0)){
        log('wait','retry',{...audit,number:++retry});
        await pause(120*2**(retry-1),undefined,{signal});continue;
     }
     if(!repair&&['busy','unavailable'].includes(reason)&&++rotation<Math.min(policy.priority.length,3)){
        excluded.add(id);log('replace','replace',audit);continue;
     }
     return done(reason);
   }
   const attempt={id:request,scope:policy.scope,source:id,model:candidate.model};
   const receive=value=>{
     if(!value||value.provider!==id||value.model!==candidate.model||value.status!=='complete'||value.error||value.partial||
        value.refusal||value.attempt!==request||value.scope!==policy.scope)return null;
     const classified=classifyReceipt(attempt,{...value,source:id});
     if(classified.action!=='verify')return null;
     return ledger.observe(slot,request,id,classified.digest);
   };
   log('send','sent',{...audit,input:hash([input,repair]),correction:!!repair});
   check();
   // No retry or fallback past this point. A missing reply, malformed model
   // field, error or cancellation may still have consumed external resources.
   let mismatch=false;
   const value=await bounded(s=>{
     // Committing the intent can block on disk. Check authorization and
     // freshness after that fsync and immediately before invoking the adapter.
     if(rejection(remaining,candidate,now()))return null;
     sending=true;
     return setup.send({input,signal:s,attempt:{...attempt},correction:repair&&{...repair},
       onReply:r=>{
         try{if(receive(r))return true}catch{}
         if(r?.attempt===request)mismatch=true;
         return false;
       }});
   },timeout,signal);
   if(!sending){log('withheld','changed',audit);return done('changed')}
   check();
   if(mismatch)return done('invalid');
   const proof=receive(value);
   if(!proof)return done('invalid');
   let verified={};
   if(policy.require?.length){
     try{verified={resources:require('./role-resources').usage(value,slot,attempt,policy.require)}}
     catch{return done('denied')}
   }
   log('receive','received',{...audit,proof:proof.proof,receipt:proof.seal,...verified});
   sending=false;
   remaining.maxCost-=candidate.cost;
   // The independent check receives no adapter object, credentials, source
   // paths or role permissions. A reviewer returns a typed verdict, not code.
   stopReason='reviewer';
   const verdict=await bounded(s=>reviewer.check({text:value.text.trim(),digest:proof.proof,
     source:id,role:policy.capability,revision:repair?1:0,signal:s}),Math.min(timeout,30000),signal);
   check();
   if(verdict?.digest!==proof.proof)return done('reviewer');
   const summary={...audit,proof:proof.proof,reviewer:reviewer.resource,...verified};
   if(verdict.decision==='approve'){
     finished=true;
     log('accept','approved',summary);
     const record=ledger.inspect(slot);
     if(record.state!=='approved'||record.final.proof!==hash(value.text.trim()))stop();
     return {ok:true,text:value.text.trim(),model:value.model,source:id,record};
   }
   const why=['incomplete','format','mismatched','confidential'].includes(verdict.reason)?verdict.reason:'failed';
   if(verdict.decision!=='repair'||repair||!policy.maxCorrections||!['incomplete','format','mismatched'].includes(why))
      return done(why);
   log('repair',why,summary);
   repair={source:id,proof:proof.proof,reason:why};
   stopReason='stop';
  }
 }catch(err){
   // A projection after an interrupted process is read-only. Never recover a
   // job by resubmitting it, even when an untrusted error claims 'not sent'.
   const reason=signal?.aborted?'cancelled':sending?'unknown_delivery':stopReason;
   let detail;
   if(reason==='unknown_delivery'&&policy.selection==='explicit-client'&&
      typeof err?.buddyIssue==='string'&&Object.hasOwn(require('./runners').buddyIssues,err.buddyIssue))
     detail={buddyIssue:err.buddyIssue};
   return done(reason,detail);
 }
}
module.exports={planRoute,classifyReceipt,labels,execute,inspect:ledger.inspect};
