'use strict';
// A stage receipt only covers a local transfer. A vendor response and an
// independent review are separate events. No remote action is replayed here.
const fs=require('node:fs'),p=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const sha=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const when=()=>new Date().toISOString();
// A local intake is not a vendor receipt. Only direct text clients can attach
// a reply hash to that one intake; no UI or MCP request can create a receipt.
const localText=id=>/^(codex_(?:main|acc1)|codebuddy|doubao|agy_acc[123])$/.test(id);
const direct=(job,role)=>job.deliveryProtocol===1 && !job.workflow && localText(role.node);
const validDigest=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const ok=(x,reason='交接材料与记录不一致，未派发。')=>{if(!x)throw Error(reason)};
function regular(file,limit=1024*1024){
 const st=fs.lstatSync(file);
 ok(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size>0&&st.size<=limit);
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function publish(file,record){
 const tmp=file+'.'+randomUUID()+'.pending';
 const fd=fs.openSync(tmp,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(record));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 try{fs.linkSync(tmp,file)}
 finally{fs.unlinkSync(tmp)}
}
function unique(file,data){
 try{publish(file,data);return data}
 catch(e){if(e.code!=='EEXIST')throw e}
 const before=regular(file);
 ok(sha(before)===sha(data),'已有不同的交接记录，请只核对原件。');
 return before;
}
function recipe(job){
 return sha([job.id,job.teamId,job.teamName,job.goal,job.task,...(job.workflow?[job.workflow]:[]),job.stages.map(s=>[s.name,
  s.roles.map(r=>[r.name,r.node,r.requestedModel??r.model,r.task,r.access,!!r.gate,r.dispatchNode||'',r.dispatchModel||'',...(r.artifactSpec?[r.artifactSpec]:[])])])]);
}
function roleEvidence(r){
 ok(r.status==='succeeded'&&typeof r.text==='string'&&r.text.trim()&&(!r.gate||r.verdict==='approve'));
 return sha([r.node,r.name,r.model,r.verdict||'',r.text,r.artifact?.sha256||'',r.webReceipt||null,...(r.monitor?[r.monitor]:[]),...(r.cloudReceipt?[r.cloudReceipt]:[])]);
}
function envelope(job,i){
 const s=job.stages[i];
 ok(s.status==='succeeded'&&s.endedAt);
 const facts={run:job.id,recipe:recipe(job),stage:i,at:s.endedAt,results:s.roles.map(roleEvidence)};
 return {...facts,digest:sha(facts)};
}
function seal(ctx,i){
 verifyReused(ctx.dir,ctx.job);
 if(ctx.job.workflow)ctx.job.stages[i].roles.forEach((r,j)=>require('./managed').validate(ctx.dir,ctx.job,i,j,r));
 const e=envelope(ctx.job,i);
 unique(p.join(ctx.dir,'stage-'+i+'.sealed.json'),e);
 ctx.job.stages[i].receipt={at:e.at,digest:e.digest};
}
function verify(dir,job,i){
 const file=p.join(dir,'stage-'+i+'.sealed.json'),e=envelope(job,i);
 if(job.workflow)job.stages[i].roles.forEach((r,j)=>require('./managed').validate(dir,job,i,j,r));
 ok(job.stages[i].receipt?.digest===e.digest&&sha(regular(file))===sha(e));
 return e;
}
function take(ctx,i,k,prompt){
 const {dir,job}=ctx,r=job.stages[i].roles[k];
 const saved=regular(p.join(dir,'status.json'),16*1024*1024).job;
 ok(recipe(saved)===recipe(job)&&saved.stages[i]?.roles?.[k]?.status==='running');
 verifyReused(dir,job);verifyReused(dir,saved);
 let digest='';
 if(i>0){
  const s=verify(dir,job,i-1);
  ok(verify(dir,saved,i-1).digest===s.digest);
  digest=s.digest;
 }
 const record={run:job.id,stage:i,index:k,node:r.node,recipe:recipe(job),previous:digest,input:sha(prompt),at:when()};
 if(direct(job,r))record.delivery=1;
 // A recipient is opened exactly once, even when two hosts race. The caller
 // never advances to the network if this exclusive write or its readback fails.
 const file=p.join(dir,'take-'+i+'-'+k+'.json');
 publish(file,record);
 ok(sha(regular(file))===sha(record));
 r.intake={at:record.at,previous:digest,input:record.input};
 if(record.delivery)r.intake.attempt=sha(record);
}
// The immutable intake is the one reconciliation case. Attach only a digest of
// the original runner response, never a prompt or a second copy of a reply.
// This closure is bound to a single call; there is no "accept" API on the UI.
function listener(ctx,i,k){
 const {job,dir}=ctx,r=job.stages[i].roles[k];
 if(!direct(job,r))return;
 const attempt=r.intake?.attempt,source=p.join(dir,'take-'+i+'-'+k+'.json');
 const file=p.join(dir,'delivery-'+i+'-'+k+'.json');
 ok(validDigest(attempt)&&sha(regular(source))===attempt);
 function commit(kind,digest,callback=false){
   ok(sha(regular(source))===attempt&&r.intake.attempt===attempt);
   const body={attempt,kind,digest,at:when()};
   let existing=false;
   try{publish(file,{...body,seal:sha(body)})}
   catch(e){if(e.code!=='EEXIST')throw e;existing=true}
   const proof=readDelivery(file,attempt);
   ok(proof.kind===kind&&proof.digest===digest,'执行端回件不一致，请对账，未继续交接。');
   if(callback&&existing){
     // First duplicate observation only. Its marker does not contain the
     // response, update status.json or create another user-visible event.
     const marker={attempt,kind:'repeat',first:proof.seal,at:when()};
     const sidecar=repeatPath(file);
     try{publish(sidecar,{...marker,seal:sha(marker)})}
     catch(e){if(e.code!=='EEXIST')throw e}
     readRepeat(sidecar,proof);
   }
   return proof.seal;
 }
 function answer(result,callback){
   ok(result&&(!result.provider||result.provider===r.node)&&typeof result.text==='string'&&result.text.trim()&&result.text.length<=32000,
      '未能核对本次执行端回件。');
   return commit('reply',sha(result.text.trim()),callback);
 }
 return {
   reply(result){return answer(result,true)},
   // A runner normally emits one callback and resolves with the same value.
   // The return validates the original receipt and is never a second event.
   returned(result){return answer(result,false)},
   limit(){return commit('quota','')}
 };
}
function repeatPath(file){return file.replace(/\.json$/,'.repeat.json')}
function readRepeat(file,proof){
 const {seal,...body}=regular(file,4096);
 ok(Object.keys(body).length===4&&body.kind==='repeat'&&proof.kind==='reply'&&body.first===proof.seal&&
    body.attempt===proof.attempt&&Number.isFinite(Date.parse(body.at))&&seal===sha(body));
}
function readDelivery(file,attempt){
 const row=regular(file,4096),{seal,...body}=row;
 ok(body.attempt===attempt&&validDigest(attempt)&&Number.isFinite(Date.parse(body.at))&&
    ((body.kind==='reply'&&validDigest(body.digest))||(body.kind==='quota'&&body.digest===''))&&seal===sha(body));
 return row;
}
function auditDelivery(dir,r,a){
 const file=p.join(dir,'delivery-'+a.stage+'-'+a.index+'.json'),attempt=sha(a);
 ok(a.delivery===1&&attempt===r.intake.attempt);
 const base={stage:a.stage,index:a.index,attempt,submitted:a.at};
 if(!fs.existsSync(file)){
   ok(!r.deliverySeal&&r.status!=='succeeded'&&!fs.existsSync(repeatPath(file)));
   return {...base,state:r.status==='running'?'running':'unconfirmed',hold:r.status!=='running'};
 }
 const proof=readDelivery(file,attempt);
 if(fs.existsSync(repeatPath(file)))readRepeat(repeatPath(file),proof);
 ok(!r.deliverySeal||proof.seal===r.deliverySeal);
 if(proof.kind==='quota'){
   ok(r.status!=='succeeded');
   // A crash before the persisted failure must never open the quota shortcut.
   const final=r.status==='failed'&&r.deliverySeal===proof.seal&&r.reason==='订阅额度不足或受限，请在原厂客户端核对';
   return {...base,state:final?'quota':'unconfirmed',hold:!final,at:proof.at};
 }
 ok(r.status!=='succeeded'||r.deliverySeal===proof.seal);
 return {...base,state:'confirmed',at:proof.at,digest:proof.digest,
        hold:!['running','succeeded'].includes(r.status)&&!r.verdict};
}
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function intake(dir,job,i,k,r){
 const a=regular(p.join(dir,'take-'+i+'-'+k+'.json'));
 ok(a.run===job.id&&a.recipe===recipe(job)&&a.stage===i&&a.index===k&&a.node===r.node&&
    validDigest(a.input)&&a.input===r.intake.input&&a.at===r.intake.at&&a.previous===r.intake.previous&&
    a.previous===(i?verify(dir,job,i-1).digest:''));
 return a;
}
// A copied reply is not evidence that it belongs to this child. Verify the
// original stage and exclusive intent/child pair, across successive resumes.
function verifyReusedRole(dir,job,i,k,cache){
 const seen=new Set();
 while(true){
   const r=job.stages[i].roles[k],x=r.carried,owner=job.parent;
   ok(seen.size<64&&!seen.has(job.id)&&p.basename(dir)===job.id&&job.recordFormat===4&&
      owner&&!owner.followup&&typeof owner.id==='string'&&uuid.test(owner.id)&&owner.id!==job.id&&
      x?.source===owner.id&&validDigest(owner.digest)&&!r.startedAt&&!r.intake&&
      Number.isFinite(Date.parse(x.at))&&x.digest===r.resultDigest&&x.digest===roleEvidence(r));
   seen.add(job.id);
   if(!cache.has(job.id)){
     const src=p.join(p.dirname(dir),owner.id),st=fs.lstatSync(src);
     ok(st.isDirectory()&&!st.isSymbolicLink()&&!fs.existsSync(p.join(src,'cancel')));
     const parent=regular(p.join(src,'status.json'),16*1024*1024).job;
     const recName=fs.readdirSync(src).find(f=>{
       if(!/^recovery-\d+-\d+\.json$/.test(f))return false;
       try{
         const r=regular(p.join(src,f),4096);
         return r.id===job.id||(Array.isArray(r.attempts)&&r.attempts.some(a=>a?.id===job.id));
       }catch{return false}
     });
     if(recName){
       const rec=regular(p.join(src,recName),4096);
       const entry=rec.id===job.id?rec:rec.attempts.find(a=>a?.id===job.id);
       ok(parent.id===owner.id&&entry&&entry.id===job.id&&(entry.key||rec.key)===owner.digest&&
          Number.isInteger(rec.stage)&&(rec.stage>i||(rec.stage===i&&rec.index!==k))&&
          Number.isFinite(Date.parse(entry.at||rec.at))&&recipe({...job,id:owner.id})===recipe(parent));
     }else{
       const intent=regular(p.join(src,'continuation.intent.json'),4096);
       const receipt=regular(p.join(src,'continuation.child.json'),4096);
       ok(parent.id===owner.id&&intent.source===owner.id&&receipt.id===job.id&&
          intent.key===owner.digest&&receipt.key===owner.digest&&recipe({...job,id:owner.id})===recipe(parent));
     }
     cache.set(job.id,{src,parent});
   }
   const {src,parent}=cache.get(job.id),s=parent.stages[i],original=s.roles[k];
   ok(original.endedAt===r.endedAt&&roleEvidence(original)===x.digest);
   if(parent.recordFormat!==4)return; // Sealed child, pre-receipt parent.
   ok(original.resultDigest===x.digest);
   if(s.status==='succeeded')verify(src,parent,i);
   if(!original.carried){
     const a=intake(src,parent,i,k,original);
     if(direct(parent,original)||a.delivery===1||original.intake.attempt){
       const proof=auditDelivery(src,original,a);
       ok(proof.state==='confirmed'&&!proof.hold);
       if(!original.gate&&!parent.projectJob)ok(proof.digest===sha(original.text.trim()));
     }
     return;
   }
   dir=src;job=parent;
 }
}
function verifyReused(dir,job){
 const cache=new Map();
 for(const [i,s] of job.stages.entries())for(const [k,r] of s.roles.entries()){
   if(r.carried)verifyReusedRole(dir,job,i,k,cache);
   else if(job.recordFormat===4&&r.status==='succeeded')ok(r.intake&&r.startedAt);
 }
}
function continuation(dir,job){
 const saved=p.join(dir,'continuation.child.json'),intent=p.join(dir,'continuation.intent.json');
 if(!fs.existsSync(saved)&&!fs.existsSync(intent))return;
 const ticket=regular(saved,4096);
 ok(typeof ticket.id==='string'&&uuid.test(ticket.id)&&ticket.id!==job.id);
 const childDir=p.join(p.dirname(dir),ticket.id),st=fs.lstatSync(childDir);
 ok(st.isDirectory()&&!st.isSymbolicLink());
 const child=regular(p.join(childDir,'status.json'),16*1024*1024).job;
 ok(child.id===ticket.id&&child.parent?.id===job.id&&child.parent.digest===ticket.key&&!child.parent.followup);
 const carried=child.stages.flatMap(s=>s.roles).filter(r=>r.carried).length;
 ok(carried>0);verifyReused(childDir,child);
 return {id:child.id,carried};
}
function inspect(dir,job){
 const rows=[],missing=[],reconciliation=[],sources=new Map();
 let verified=0,accepted=0;
 const add=(type,at,i,k,message,extra={})=>{
   if(typeof at==='string'&&Number.isFinite(Date.parse(at)))rows.push({type,at,stage:i,index:k,message,...extra});
 };
 add('created',job.createdAt,-1,-1,'任务已在本机登记');
 const modern=job.recordFormat===4;
 if(job.startupFailure)missing.push({stage:-1,index:-1,message:'未核对启动回执，子任务没有派发'});
 let child;
 try{child=continuation(dir,job)}
 catch{missing.push({stage:-1,index:-1,message:'已登记接续，未能核对子任务回执，请勿重发'})}
 // Historical quota *text* is not proof of rejection. Keep an existing child
 // readable, but never create a first retry solely from that old description.
 const legacyUnknown=job.deliveryProtocol!==1&&!child&&job.stages.some(s=>s.roles.some(r=>
    localText(r.node)&&r.startedAt&&['failed','blocked'].includes(r.status)&&!r.verdict&&!r.text));
 if(legacyUnknown)missing.push({stage:-1,index:-1,message:'旧版记录未确认执行端送达，只可核对原件'});
 for(const [i,s] of job.stages.entries()){
   const before=missing.length;
   let stageSeal;
   if(s.receipt){
     try{stageSeal=verify(dir,job,i)}
     catch{missing.push({stage:i,index:-1,message:'已保存的交付摘要无法核对'})}
   }else if(modern&&s.status==='succeeded')missing.push({stage:i,index:-1,message:'缺少阶段交付凭据'});
   add('stage',s.startedAt,i,-1,'阶段开始');
   for(const [k,r] of s.roles.entries()){
     if(r.carried){
       try{
         verifyReusedRole(dir,job,i,k,sources);
         add('carried',r.carried.at,i,k,'沿用已核对的原件，本次未调用',{digest:r.carried.digest});
       }catch{missing.push({stage:i,index:k,message:'沿用岗位的原件、来源或交接回执不一致'})}
       continue;
     }
     add('started',r.startedAt,i,k,'开始本机处理');
     if(r.intake){
       try{
         const a=intake(dir,job,i,k,r);
         accepted++;
         add(i?'accepted':'prepared',a.at,i,k,i?'下游已在本机核对上游交付':'本机已核对任务材料',{digest:a.input});
         if(job.workflow){
           const state=require('./managed').trace(dir,job,i,k,r,a,add);
           if(state)reconciliation.push(state);
         }else if(direct(job,r)||a.delivery===1||r.intake.attempt){
           let state;
           try{
             state=auditDelivery(dir,r,a);
             if(r.status==='succeeded'&&!r.gate&&!job.projectJob)ok(state.digest===sha(r.text.trim()));
           }
           catch{
             missing.push({stage:i,index:k,message:'执行端回件与本机接单记录不匹配'});
             state={stage:i,index:k,attempt:sha(a),submitted:a.at,state:'unconfirmed',hold:true};
           }
           reconciliation.push(state);
           if(state.state==='unconfirmed')add('unconfirmed',a.at,i,k,'本地提交已记录，外部送达尚未确认');
           if(state.state==='confirmed')add('reconciled',state.at,i,k,'已核对原执行端回件，不代表验收通过',{digest:state.digest});
         }
       }catch{missing.push({stage:i,index:k,message:'本机接单凭据不匹配'})}
     }else if(modern&&(r.status==='succeeded'||r.startedAt&&r.status!=='running')){
       missing.push({stage:i,index:k,message:'未能核实本机是否接单'});
       // An owner may exit just after publishing take-*, before the status
       // catches up. Reconstruct a single read-only case, never a new call.
       if(direct(job,r))try{
         const name=p.join(dir,'take-'+i+'-'+k+'.json'),a=regular(name);
         ok(a.delivery===1&&Number.isFinite(Date.parse(a.at)));
         const evidence=intake(dir,job,i,k,{...r,intake:a});
         reconciliation.push({stage:i,index:k,attempt:sha(evidence),submitted:evidence.at,state:'unconfirmed',hold:true});
         add('unconfirmed',a.at,i,k,'本地提交已记录，外部送达尚未确认');
       }catch{/* Leave the incomplete record quarantined. */}
     }
     if(r.creation?.issuedAt)add('issued',r.creation.issuedAt,i,k,'创作工单已出单，等待原件');
     if(r.status==='succeeded')add(r.gate?'approved':'result',r.endedAt,i,k,r.gate?'独立复核通过':r.artifact?'本机文件检查通过':'工作室已收到岗位结果',{digest:sha(r.text||'')});
     if(['failed','cancelled','blocked'].includes(r.status))
       add(r.status,r.endedAt,i,k,r.reason||'此岗位未交付');
   }
   if(stageSeal&&missing.length===before){verified++;add('sealed',stageSeal.at,i,-1,'上游交付已校验并保存',{digest:stageSeal.digest})}
 }
 if(job.project?.published)add('published',job.endedAt,-1,-1,'项目发布决议已提交');
 add(job.status==='succeeded'?'done':job.status,job.endedAt,-1,-1,job.status==='succeeded'?'本次运行已完成':job.reason||'本次运行已结束');
 return {id:job.id,format:modern?4:3,accepted,verified,missing,reconciliation,
   ...(child?{continuation:child}:{}),rows:rows.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))};
}
module.exports={sha,regular,publish,recipe,roleEvidence,seal,verify,take,inspect,listener};
