'use strict';
// The scenario fixes the expected result in advance. Volatile identities
// are linked relationally, never copied into the expected plan.
const {X,sides,preflight,combined,boundary,recoverable,uncertain,rootLock,crash,commonUp,commonMuse,commonWeb,cold}=require('./b2-fixture.cjs');
const {parallel,gated}=require('./b2-control.cjs');
const invalid=['cross-bytes','swap-bytes','cross-reference','cross-receipt','cross-file','wrong-drive','duplicate-receipt','missing','swap-receipts','swap-files'];
function expected(mode,side){
 const a=side==='A',stop=preflight.includes(mode)||a&&mode==='startup';
 const up=!stop&&!(a&&mode==='cancel-up');
 const dispatch=up&&!(a&&mode==='quota');
 const window=dispatch&&!(a&&['dispatch-timeout','cancel-window'].includes(mode));
 const sent=window&&!(a&&mode==='wrong-login');
 const retry=a&&(recoverable.includes(mode)||uncertain.includes(mode));
 const upload=sent&&!(a&&[...boundary,'cancel-folder','cancel-wakeup','exit-folder','remote-clash','foreign-folder'].includes(mode));
 const lost=a&&mode==='lost-upload';
 const received=upload&&!(invalid.includes(mode)&&(a||mode.startsWith('swap-')))&&!(a&&mode==='cancel-receipt')&&!lost;
 const gate=received&&!(a&&mode==='cancel-gate');
 const success=gate&&!(a&&gated.includes(mode));
 const state=stop?'absent':success?'succeeded':a&&mode.startsWith('cancel-')?'cancelled':a&&mode==='gate-exit'?'blocked':'failed';
 return {up:+up,dispatch:+dispatch,window:+window,web:+sent,'web-read':sent?2:0,'web-receipt':+sent,
   muse:+sent+Number(retry),enqueue:+sent,fixed:+sent,upload:+upload,enqueued:+(upload&&!(a&&['exit-accepted','pending-late'].includes(mode))&&!lost),
   reconcile:+(a&&['exit-queue','exit-accepted','pending-late',...uncertain].includes(mode)),
   poll:!upload||lost?0:a&&['late-live','late-recover','pending-late'].includes(mode)?2:1,verified:+received,receive:+received,
   gate:+gate,approved:+success,state};
}
function assess(row,config){
 const {mode,events,hosts,counts,jobs,audit,cloud,peaks,overlap,plan}=row;
 const {def}=config;
 const wanted={},actual={};
 const check=(key,want,got)=>{wanted[key]=want;actual[key]=got??null};
 const yes=(key,test)=>check(key,true,!!test);
 const reject=preflight.includes(mode),retry=recoverable.includes(mode),extra=retry||uncertain.includes(mode);
 const seen=(s,k)=>events.find(e=>e.side===s&&e.kind===k);
 const ticket=k=>events.find(e=>e.kind==='contended'&&e.queue===k&&e.tickets.length>=2);
 const launches=hosts.filter(h=>h.worker.startsWith('L')),recoveries=hosts.filter(h=>h.worker.startsWith('R'));
 check('controller',[],row.faults);
 check('external',0,row.external);
 check('start.hosts',mode==='same-request'||!combined.includes(mode)?2:1,launches.length);
 check('start.refused',reject||mode==='same-request'?1:0,launches.filter(h=>h.refused).length);
 check('start.exit',crash[mode]||0,launches.find(h=>h.worker==='L1')?.code);
 yes('start.otherExits',hosts.every(h=>h.code===(h.worker==='L1'?crash[mode]||0:0)));
 check('registered',reject?0:combined.includes(mode)?1:2,audit.issued.length);
 yes('registrationRoutes',audit.issued.every(q=>q.valid));
 check('jobs',reject?0:mode==='startup'?1:extra?3:2,jobs.length);
 yes('savedVersion',hosts.every(h=>h.revision===plan.revision));
 yes('auditReplay',audit.noNewJobs&&audit.untouched&&audit.readable&&audit.replays.length===(reject?0:plan.requests.length)&&
   [...audit.replays,...audit.recoveries,...audit.checkpoints].every(x=>x.refused));
 yes('noLiveTickets',audit.tickets.every(x=>x.live===false));
 const orphan=launches.find(h=>h.worker==='L1')?.pid;
 yes('noAbandonedTickets',audit.tickets.every(x=>crash[mode]&&x.pid===orphan));
 check('countDeadTickets',mode==='exit-folder'?2:crash[mode]?1:0,audit.tickets.length);
 check('sharedDriveRoots',1,cloud.roots);
 check('openWindows',mode==='wrong-login'?['A']:[],cloud.spaceOwners);
 check('peak.ego_surface',reject?0:1,peaks.ego_surface||0);
 check('peak.doubao',reject||mode.startsWith('swap-')?0:1,peaks.doubao||0);
 yes('accountLimits',Object.entries(peaks).every(([key,n])=>key==='all'||n<=1));
 yes('serialWindows',overlap.window===0);
 yes('serialGate',overlap.gate===0);
 if(!reject&&!commonUp(mode)&&mode!=='startup'){
   yes('overlap.up',overlap.up>0&&sides.every(k=>seen(k,'up-rendezvous')));
   const a=seen('A','up'),b=seen('B','up');
   yes('executionHosts',a&&b&&(a.pid===b.pid)===combined.includes(mode));
 }
 if(parallel.includes(mode)||cold(mode)||mode==='slow-setup'){
   yes('overlap.muse',overlap.muse>0&&sides.every(k=>seen(k,'muse-rendezvous')));
 }
 if(parallel.includes(mode)){
   yes('wait.window',ticket('ego_surface'));
   yes('wait.gate',ticket('doubao'));
 }
 if(cold(mode)){
   yes('sharedColdStart',sides.every(side=>seen(side,'empty-root')));
   yes('wait.root',ticket(rootLock));
   check('uniqueRootCreation',1,events.filter(e=>e.kind==='create-root').length);
   check('directories',['cancel-folder','cancel-wakeup','exit-folder'].includes(mode)?4:7,events.filter(e=>e.kind==='created-folder').length);
 }
 if(mode==='slow-setup')yes('distinctSlotSetup',seen('A','slot-provision')?.seq<seen('B','terminal')?.seq&&
   seen('B','terminal')?.seq<seen('A','created-folder')?.seq);
 if(mode==='remote-clash')yes('observedConflict',seen('A','foreign-creation')&&counts.A.write===1);
 if(mode==='foreign-folder')check('foreignWrite',0,counts.A.write);
 if(mode==='cancel-folder'||mode==='cancel-wakeup')check('beforeAnyWrite',0,counts.A.write);
 if(mode==='exit-folder')yes('deadCreator',audit.tickets.some(x=>x.queue===rootLock&&!x.live)&&
   seen('A','created-folder')?.seq<seen('A','host-exit')?.seq&&seen('A','host-exit')?.seq<seen('B','created-folder')?.seq);

 if(commonUp(mode))yes('wait.codebuddy',ticket('codebuddy'));
 if(mode==='same-web')yes('wait.sameWeb',ticket('gemini_web2'));
 if(mode==='same-muse')yes('wait.sameMuse',ticket('muse_web1'));
 if(mode==='same-request')yes('oneBatch',launches.filter(h=>h.launched?.length===2).length===1&&
   events.filter(e=>e.kind==='submit').every(e=>e.request===plan.requests[0].request));
 if(mode==='startup')yes('partialStart',launches[0].failedStart&&launches[0].launched[0].status==='failed'&&!launches[0].launched[0].id);
 if(mode.startsWith('cancel-')){
   const signal=events.find(e=>e.kind==='cancel-requested');
   const key={'cancel-window':'ego_surface','cancel-gate':'doubao','cancel-up':'codebuddy','cancel-folder':rootLock,'cancel-wakeup':rootLock}[mode];
   yes('cancelOne',signal?.accepted&&signal.target===jobs.find(j=>j.side==='A')?.id);
   if(boundary.includes(mode)){
     const writes=events.filter(e=>e.side==='A'&&e.kind==='write'&&e.op!=='trash_file');
     const allowed={'cancel-new-slot':[],'cancel-draft':[],'cancel-content':['create_file'],'cancel-upload':['create_file','batch_update_document']};
     check('writeBoundary',allowed[mode],writes.map(x=>x.op));
     yes('stopOnAck',signal&&seen('A','fixed')?.seq<signal.seq&&seen('A','terminal')?.seq>signal.seq&&writes.every(e=>e.seq<signal.seq));
   }
   if(key){
     yes('cancelRealWait',ticket(key)&&ticket(key).seq<signal?.seq&&seen('A','terminal')?.seq>signal?.seq);
     const unsent={'cancel-up':'up','cancel-window':'window','cancel-gate':'gate','cancel-folder':'write','cancel-wakeup':'write'}[mode];
     yes('cancelBeforeSubmit',!seen('A',unsent)&&
       (mode==='cancel-window'?!!seen('A','dispatch'):key===rootLock?!!seen('A','fixed'):
       signal?.intakes[mode==='cancel-up'?0:3]===false));
   }
 }
 if(mode==='late-live')yes('independentWhileAwaitingReceipt',seen('A','waiting')?.seq<seen('B','terminal')?.seq&&
   seen('B','terminal')?.seq<seen('A','delivered')?.seq&&seen('A','delivered')?.seq<seen('A','receive')?.seq);
 if(mode==='pending-late')yes('pendingResumed',seen('A','queue-observed')?.state==='pending'&&
   seen('A','queue-observed')?.seq<seen('A','waiting')?.seq&&seen('A','waiting')?.seq<seen('A','delivered')?.seq&&
   seen('A','delivered')?.seq<seen('A','receive')?.seq);
 if(mode==='late-recover')yes('lateOnOriginal',seen('A','waiting')?.seq<seen('A','terminal')?.seq&&
   seen('A','terminal')?.seq<seen('A','delivered')?.seq&&seen('A','delivered')?.seq<seen('A','receive')?.seq);
 if(crash[mode]){
   yes('isolatedCrash',seen('B','up')?.seq<seen('A','host-exit')?.seq&&seen('A','host-exit')?.seq<seen('B','terminal')?.seq);
   yes('projectedOwnerExit',jobs.some(j=>j.side==='A'&&!j.parent&&j.ownerExited&&j.status==='blocked'&&j.stored==='running'));
   const key=mode==='gate-exit'?'doubao':'muse_web1';
   yes('deadTicketNotBlocking',audit.tickets.some(x=>x.queue===key&&!x.live)&&events.some(x=>
      x.resource===key&&x.kind!=='release'&&x.seq>seen('A','host-exit')?.seq));
 }
 if(extra){
   check('recovery.hosts',retry?2:1,recoveries.length);
   check('recovery.refused',retry?1:0,recoveries.filter(h=>h.refused).length);
   yes('preserved',audit.unchanged);
   const child=jobs.find(j=>j.parent);
   yes('claim',!!child&&child.id===audit.claim&&child.parent===executionId()&&child.side==='A');
   yes('upstreamCarried',child?.roles.slice(0,2).every(r=>r.carried===child.parent&&!r.attempted));
   yes('noReissue',!events.some(e=>e.worker?.startsWith('R')&&['up','dispatch','window','web','write','enqueue','upload'].includes(e.kind)));
   if(retry)yes('recoveredReceipt',child?.receipt?.recovered);
   if(uncertain.includes(mode)){
     check('uncertain','uncertain',seen('A','queue-observed')?.state);
     yes('reviewRequired',child?.roles[2].reason?.includes('暂停等待对账')&&child?.roles[2].reason?.includes('禁止补发'));
   }
 }
 function executionId(){return jobs.find(j=>j.side==='A'&&!j.parent)?.id}
 for(const s of sides){
   const want=expected(mode,s),d=def[s],items=jobs.filter(j=>j.side===s);
   const job=items.find(j=>j.parent)||items[0];
   const at=k=>seen(s,k),match=(k,x)=>yes(s+'.'+k,x);
   for(const [k,v] of Object.entries(want))check(s+'.'+k,v,k==='state'?job?.status??'absent':counts[s][k]);
   if(want.state==='absent')continue;
   const prefix=['up','dispatch','window','web','web-receipt','enqueue','fixed','upload','verified','receive','gate'];
   check(s+'.order',prefix.filter(k=>want[k]),events.filter(e=>e.side===s&&prefix.includes(e.kind)).map(e=>e.kind));
   match('job',job?.team===d.team.id&&X.equal(job.spec,d.spec)&&job.roles[3].gate&&
     X.equal(job.roles.map(r=>r.node),d.team.stages.map(x=>x.roles[0].node))&&job.roles[1].dispatch===d.up);
   match('allEventsBound',events.filter(x=>x.side===s&&x.id).every(x=>items.some(j=>j.id===x.id)));
   if(want.up)match('upstream',at('up')?.node===d.up&&at('up').taskMatch);
   if(want.dispatch)match('operator',at('dispatch')?.upstream&&at('dispatch').operator===d.up&&at('dispatch').target===d.web);
   if(want.web){
     const sent=at('web'),receipt=at('web-receipt');
     match('webBinding',sent?.attempted&&sent.carried&&sent.target===d.web&&sent.operator===d.up&&
       sent.order===at('dispatch')?.order&&sent.order===receipt?.order&&receipt.cleanup==='closed'&&
       receipt.drive==='X'&&receipt.sha===X.sha(d.created)&&job?.webReceipt?.job===sent.order&&job.webReceipt.operator===d.up);
     const packet=at('upload'),fixed=at('fixed');
     match('beforeFirstWrite',fixed?.valid&&(!at('write')||fixed.seq<at('write').seq)&&fixed.order===at('enqueue')?.order&&
       X.equal(at('enqueue')?.spec,d.spec));
     if(want.upload)match('packet',packet?.valid&&packet.order===fixed?.order&&packet.ref===fixed.ref&&
       packet.digest===fixed.digest&&packet.slot===d.slot&&X.equal(packet.spec,d.spec));
     if(want.enqueued)match('enqueued',at('enqueued')?.remote===packet?.remote&&at('enqueued')?.digest===packet?.digest);
     if(want.receive){
       const receipt=at('receive'),remote=at('delivered');
       match('dedicated',receipt?.valid&&receipt.transport==='drive-queue'&&receipt.remote===remote?.remote&&
         remote.from===s&&remote.contents===s&&job?.physical?.matches&&job.physical.digest&&job.physical.remote===remote.remote);
       match('ids',!!packet&&[receipt,remote,at('verified'),job?.physical,job?.artifact,job?.receipt,...(want.gate?[at('gate')]:[])]
         .every(v=>v&&v.order===packet.order&&v.ref===packet.ref&&v.slot===d.slot));
       match('bytes',job?.artifact?.verified&&job.artifact.file==='timeline.tsv'&&at('verified')?.valid&&
         [job.physical,job.artifact,at('verified')].every(x=>x?.sha===d.sha&&x.bytes===d.bytes)&&
         X.equal(job.artifact.tsv.cutPointsMs,d.spec.cutPointsMs)&&job.artifact.tsv.durationMs===10000);
     }else match('noBadDelivery',!job?.artifact&&!job?.receipt&&!job?.physical&&!job?.gateTaken);
   }
   if(want.gate){
     const gate=at('gate');
     match('gateEvidence',gate?.node==='doubao'&&gate.spec&&gate.taken&&gate.valid&&gate.sha===d.sha&&
       X.equal(gate.cuts,d.spec.cutPointsMs)&&job?.gateTaken);
   }else match('notTaken',!job?.gateTaken);
   if(want.approved)match('sealed',job?.verdict==='approve'&&job.trace.verified===4&&job.trace.missing.length===0&&
      job.trace.reconciliation.some(x=>x.stage===3&&x.state==='confirmed'&&!x.hold));
   if(s==='A'&&mode==='quota')match('quota',job?.trace.reconciliation.some(x=>x.stage===0&&x.state==='quota'&&!x.hold));
   if(s==='A'&&gated.includes(mode)){
     const gateState=job?.trace.reconciliation.find(x=>x.stage===3);
     if(mode==='gate-reject')match('declined',job?.verdict==='reject'&&gateState?.state==='confirmed'&&!gateState.hold);
     else{
       const returned=mode==='gate-late'||mode==='gate-conflict';
       match('reconcile',gateState?.hold&&gateState.state===(returned?'confirmed':'unconfirmed')&&job?.gateReply===returned&&!job.verdict);
     }
   }
 }
 if(expected(mode,'A').upload&&expected(mode,'B').upload){
   yes('distinctOrders',seen('A','upload')?.order!==seen('B','upload')?.order&&seen('A','upload')?.ref!==seen('B','upload')?.ref&&
     seen('A','web')?.order!==seen('B','web')?.order&&seen('A','upload')?.remote!==seen('B','upload')?.remote);
 }
 if(mode==='cross-reference'){
   yes('wrongRef',seen('A','delivered')?.ref===seen('B','upload')?.ref&&seen('A','delivered')?.order===seen('A','upload')?.order);
 }else if(mode.startsWith('cross-')||mode.startsWith('swap-')){
   if(mode.endsWith('bytes'))yes('mismatchedBytes',seen('A','delivered')?.sha===def.A.sha&&seen('A','delivered')?.fileSha===def.B.sha);
   const field=mode.includes('receipt')?'from':'contents';
   yes('swapObserved',seen('A','delivered')?.[field]==='B'&&seen('B','delivered')?.[field]===(mode.startsWith('swap-')?'A':'B'));
 }
 const failed=Object.keys(wanted).filter(k=>!X.equal(wanted[k],actual[k]));
 return {expected:wanted,actual,failed,pass:failed.length===0};
}
module.exports={assess};
