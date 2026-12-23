'use strict';
// Expectations depend exclusively on the fault selected before launch.
const X=require('./b-next-base.cjs');
const positives=['ok','nested','done-only','double-gate-callback','claim-bytes-ok','claim-units-ok'];
const races=['exit-queue','exit-upload','exit-state','exit-done-only','exit-after-file','race-timeout','web-exit','web-chain','pending-late'];
const webErrors=['web-login','web-stale-id','web-duplicate','web-wrong-proof','web-wrong-order','web-owner','web-blocked','dispatch-timeout'];
const queueErrors=['missing','missing-file','cut','wrong-job','wrong-ref','wrong-slot','artifact-ref','artifact-job','artifact-slot',
   'receipt-owner','file-owner','duplicate-receipt','alias-receipt','duplicate-file','both-files','bare','wrong-filename',
   'size','sha','claim-cuts','claim-name','claim-bytes','claim-bytes-zero','claim-bytes-fraction','claim-bytes-en','wrong-text','pending-mutated','late-duplicate','late-second-file',
   'late-owner','late-revision','pending-only','late-file-owner','late-file-revision','claim-segments',
   'claim-bytes-group','claim-bytes-unit','claim-bytes-exponent','claim-bytes-range','claim-bytes-two',
   'tsv-gap','tsv-overlap','tsv-duration','tsv-crlf','tsv-no-lf','tsv-column','tsv-empty','tsv-bom','tsv-utf8'];
const beforeGate=['changed-before-review','missing-before-review','receipt-before-review'];
const atGate=['timeout','reject','insufficient','invalid-verdict','late-timeout','changed-at-review','gate-exit','gate-provider','conflicting-callback'];
const scenarios=[...positives,...races,...webErrors,...queueErrors,...beforeGate,...atGate,'unknown','long-web'];
function assess(mode,phases,w,f){
 const counts=Object.fromEntries(Object.keys(phases[0].counts).map(k=>[k,phases.reduce((sum,x)=>sum+x.counts[k],0)]));
 const events=phases.flatMap(x=>x.events),actions=events.map(x=>x.action);
 const first=k=>events.find(x=>x.action===k);
 const expected={},actual={};
 const check=(key,want,got)=>{expected[key]=want;actual[key]=got===undefined?null:got};
 const race=races.includes(mode),webBad=webErrors.includes(mode),waiting=mode==='unknown';
 const bad=webBad||queueErrors.includes(mode)||waiting,receive=!bad;
 const gate=receive&&!beforeGate.includes(mode),success=positives.includes(mode)||race&&mode!=='race-timeout'||mode==='long-web';
 const noClick=['dispatch-timeout','web-login'].includes(mode);
 const pending=['timeout','race-timeout','gate-exit','gate-provider'].includes(mode);
 const bridge=phases.find(x=>x.worker==='4'),chain=mode==='web-chain',late=mode==='pending-late';
 const start=phases[0],recover=phases.filter(x=>x.phase==='recover'&&x.worker!=='4'),audit=phases.find(x=>x.phase==='audit');
 const winner=recover.find(x=>x.outcome!=='refused');
 const stale=mode==='web-stale-id';
 const job=race||waiting?winner?.job:mode==='gate-exit'||stale?audit?.job:start.job;
 const trace=job?.trace,proof=first('verifiedCopy'),receipt=first('receive'),packet=first('upload');
 const same=!mode.startsWith('web-');
 const want={work:1,dispatch:1,web:+!noClick,webReceipt:+!webBad,enqueue:+!webBad,fixed:+!webBad,upload:+!webBad,
   writes:webBad?0:mode==='exit-upload'?3:4,receive:+receive,gate:+gate,approved:+success,unexpected:0,external:0};
 for(const k of Object.keys(want))check(k,want[k],counts[k]);
 check('status',success?'succeeded':mode==='gate-exit'||stale?'blocked':'failed',job?.status);
 check('roles',['codebuddy','gemini_web2','muse_web1','doubao'],job?.roles.map(x=>x.node));
 check('independent',true,job?.roles[3].gate&&job.roles[1].dispatchNode==='codebuddy'&&job.roles[1].model==='gemini-ego'&&job.roles[2].model==='muse-drive');
 check('savedSpec',f.spec,job?.orderSpec);
 if(f.info.capture)check('capturedInput',f.info.capture,first('captured-input')?.proof);
 check('gateTaken',gate,job?.gateTaken);
 check('freshRequestHeld',true,waiting?start.duplicateRefused:(audit||start).duplicateRefused);
 check('approval',success?'approve':mode==='reject'||mode==='insufficient'?mode:null,job?.roles[3].verdict);
 if(!webBad){
   check('webTarget','gemini_web2',first('web')?.node);
   check('readTwice',2,counts.webRead);
   check('xReceipt',true,!!job?.web&&job.web.job===first('web')?.order&&job.web.operator==='codebuddy'&&job.web.drive==='X');
   check('fixedAtIntake',f.spec,first('enqueue')?.spec);
   check('fixedBeforeIO',f.spec,first('fixed')?.spec);
   check('fixedAtUpload',f.spec,packet?.spec);
   check('materialPassed',true,packet?.fromWeb);
   check('orderChecksum',true,first('packet-body')?.matchesOrderChecksum);
   check('jobBound',true,first('enqueue')?.order===packet?.order&&first('fixed')?.digest===packet?.digest&&
     packet?.ref===first('fixed')?.ref&&packet?.slot===1);
   const order=['work','dispatch','web','webReceipt','enqueue','fixed','upload',...(receive?['receive']:[]),...(gate?['gate']:[])];
   check('order',order,actions.filter(k=>order.includes(k)));
 }
 if(receive){
   check('physical',true,proof?.verified&&proof.bound&&proof.matchesFile&&proof.sha256===f.info.tsvSha256&&proof.bytes===f.info.bytes);
   check('receiptBound',true,receipt?.transport==='drive-queue'&&[proof,receipt].every(a=>a&&packet&&a.order===packet.order&&a.ref===packet.ref&&a.slot===1));
   check('storedBound',true,!!job?.artifact&&!!packet&&job?.receipt?.orderId===packet.order&&job?.artifact?.job===packet?.order&&
      job.artifact.ref===packet.ref&&job.artifact.slot===1&&job.artifact.verified&&job.artifact.filename===f.spec.filename&&
      job.artifact.sha256===f.info.tsvSha256&&job.artifact.bytes===f.info.bytes&&job.artifact.source==='drive-queue');
   check('cuts',f.spec.cutPointsMs,job?.artifact?.tsv?.cutPointsMs);
   check('segments',[{id:'S01',startMs:0,endMs:4000},{id:'S02',startMs:4000,endMs:10000}],job?.artifact?.tsv?.segments);
 }else{
   check('badNeverAccepted',true,!job?.artifact&&!job?.receipt&&!job?.gateTaken);
 }
 if(gate){
   check('gateEvidence',true,first('gate')?.expected);
   check('originalRequirements',true,first('gate')?.requirements);
   if(!audit){
     check('recoveryHeld',true,start.againRefused);
     check('checkpointHeld',true,start.checkpointRefused);
   }
 }
 if(success){
   check('sealedStages',4,trace?.verified);check('noGaps',[],trace?.missing);
   check('confirmedReview',true,trace?.reconciliation.some(x=>x.stage===3&&x.state==='confirmed'&&!x.hold));
 }
 if(pending){
   check('pendingReview',true,trace?.reconciliation.some(x=>x.stage===3&&x.state==='unconfirmed'&&x.hold));
   check('noReturn',false,job?.gateReply);
 }
 if(mode==='late-timeout'||mode==='conflicting-callback'){
   check('returnedButHeld',true,trace?.reconciliation.some(x=>x.stage===3&&x.state==='confirmed'&&x.hold));
   check('oneLocalReceipt',true,job?.gateReply);
 }
 if(['late-file-owner','late-file-revision'].includes(mode))check('driftInjected',true,!!first(mode));
 if(stale){
   check('staleDenied',['refused','refused'],recover.map(x=>x.outcome));
   check('staleOrderInjected',true,w.staleWebOrder);
 }
 if(race||mode==='gate-exit'||waiting||stale){
   check('originalUnchanged',true,w.parentUnchanged);
   if(same||chain)check('queueUnchanged',true,w.queueUnchanged);
   for(const k of ['work','dispatch','web',...(same?['upload','enqueue','writes']:[])])
     check('restart-'+k,0,phases.slice(1).reduce((n,x)=>n+x.counts[k],0));
   if(!waiting){
     check('originalOwnerExited',!late,audit?.job.ownerExited);
     check('parentChildCount',late?2:race?1:0,audit?.children.length);
     check('noFurtherLaunch',late?3:race?2:1,audit?.refused);
   }
   if(race){
     check('processes',[0,0],recover.map(x=>x.code));
     check('raceOutcomes',['refused',success?'succeeded':'failed'].sort(),recover.map(x=>x.outcome).sort());
     const parent=chain?bridge?.id:start.id||start.job?.id;
     check('sameClaim',true,!!job?.id&&job.id===audit?.claim&&job.parent===parent);
     check('noUpstreamReplay',true,job?.roles.slice(0,same||chain?2:1).every(x=>x.carried===parent&&!x.attempted));
     check('reusedReceipt',true,same||chain?job?.receipt?.recovered:job?.web?.recovered);
     if(chain||late){
       check('middleUnchanged',true,w.middleUnchanged);
       check('noLateWrite',0,recover.reduce((n,x)=>n+x.counts.writes,0));
       check('attemptNumber',late?2:1,winner?.events.find(e=>e.action==='claim-won')?.attempt);
       if(chain){
         check('twoExits',[41,42],[start.code,bridge?.code]);
         check('secondExitOrder',true,!!packet?.order&&bridge?.order===packet.order);
         check('ancestorHeld',true,audit?.ancestorHeld);
         check('webCarried',true,job?.web?.recovered);
       }else{
         check('earlierPending',true,bridge?.outcome==='failed'&&bridge.counts.poll===1&&bridge.counts.gate===0);
         check('attemptsPreserved',true,!!bridge?.job?.id&&X.equal([bridge.job.id],audit?.previousAttempts));
         check('polls',3,counts.poll);
       }
     }
     check('checkpointHeldAfterRace',true,audit?.checkpointRefused);
   }
   if(waiting)check('uncertain',true,first('queue-observed')?.state==='uncertain'&&counts.reconcile===1);
 }
 const failed=Object.keys(expected).filter(k=>!X.equal(expected[k],actual[k]));
 return {pass:failed.length===0,failed,expected,actual,counts};
}
module.exports={assess,scenarios};
