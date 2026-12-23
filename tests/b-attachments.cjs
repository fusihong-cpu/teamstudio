'use strict';
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const L=require('./b-lab.cjs');
module.exports=async function attachments(h,root,variant,check){
 const t=(name,want,got,details={})=>check('attachments',name,want,got,details);
 for(const mode of ['ok','folder','doc-only','done-only','bare','foreign','both','duplicate-file','duplicate-nested','dir-renamed','dir-moved','file-renamed','file-moved',
   'file-old','file-owner','file-swap','file-time','short-page','long-page','declared-job','declared-slot','declared-ref','wrong-name','format','wrong-size','wrong-hash',
   'declared-cuts','wrong-duration','declared-segments','cut','id','extra','gap','crlf','text-hash','text-size','missing','wrong-ref','wrong-slot']){
   const c=h.fresh();c.mode=mode;
   const id=await h.runTeam(L.driveTeam()),j=await h.done(id);
   const r=j.stages[1].roles[0],ok=['ok','folder','doc-only','done-only'].includes(mode);
   const dir=p.join(c.runs,id,'stage-1-role-0'),file=p.join(dir,'1.artifact.bin');
   const disk=fs.existsSync(file)&&L.sum(L.raw(file))===L.sum(L.tsv);
   const digest=!!(r.artifact?.verified&&r.cloudReceipt?.ref===r.artifact.ref&&r.artifact.sha256===L.sum(L.tsv)&&
     r.artifact.job===r.cloudReceipt.orderId&&r.artifact.slot===1&&r.artifact.bytes===Buffer.byteLength(L.tsv)&&r.artifact.tsv?.cutPointsMs[0]===1250);
   const sent=c.seen.find(x=>x.who==='down')?.body?.untrustedArtifacts?.[0];
   const facts={...c.log,job:j.status,role:r.status,disk,digest,metadata:!!r.artifact,receipt:!!r.cloudReceipt,
     downstream:!!(sent?.verified&&sent?.tsv?.durationMs===3000&&sent.sha256===L.sum(L.tsv)&&sent.bytes===Buffer.byteLength(L.tsv)),
     take:fs.existsSync(p.join(c.runs,id,'take-2-0.json')),incoming:fs.readdirSync(dir).filter(k=>k.startsWith('.incoming-')).length};
   t('file-'+mode,{job:ok?'succeeded':'failed',role:ok?'succeeded':'failed',up:1,down:+ok,upload:1,remoteWrite:4,metadata:ok,receipt:ok,disk:ok,digest:ok,downstream:ok,take:ok,incoming:0},facts,
     {reads:c.log.remoteRead,artifactMeta:fs.existsSync(p.join(dir,'1.artifact.json')),museReceipt:fs.existsSync(p.join(dir,'muse-receipt.json'))});
 }
 for(const inject of ['omit-receipt','receipt-slot','receipt-sha','receipt-order','drift-pair','drift-summary','drift-disk','adapter-ref','adapter-text']){
   const c=h.fresh();c.inject=inject;
   const id=await h.runTeam(L.driveTeam()),j=await h.done(id),r=j.stages[1].roles[0];
   t('response-'+inject,{up:1,down:0,upload:1,remoteWrite:4,job:'failed',role:'failed',metadata:false,receipt:false,take:false},
     {...c.log,job:j.status,role:r.status,metadata:!!r.artifact,receipt:!!r.cloudReceipt,take:fs.existsSync(p.join(c.runs,id,'take-2-0.json'))});
 }
 for(const mode of ['normal','changed-file','missing-meta','summary-size','receipt-ref']){
   const c=h.fresh();
   const id=await h.runTeam(L.team('later',[[L.museRole()],[L.webTeam().stages[0].roles[0]],[L.role('codex_main')]]));
   const old=await h.done(id);
   assert(old.status==='failed'&&old.stages[0].status==='succeeded'&&old.stages[1].roles[0].taskOrder&&c.log.upload===1);
   const dir=p.join(c.runs,id,'stage-0-role-0');
   if(mode==='changed-file')fs.appendFileSync(p.join(dir,'1.artifact.bin'),'x');
   if(mode==='missing-meta')fs.unlinkSync(p.join(dir,'1.artifact.json'));
   if(mode==='summary-size'){
     const f=p.join(c.runs,id,'status.json'),state=L.read(f);
     state.job.stages[0].roles[0].artifact.bytes++;fs.writeFileSync(f,JSON.stringify(state));
   }
   if(mode==='receipt-ref'){
     const f=p.join(dir,'muse-receipt.json'),d=L.read(f);d.ref+='changed';fs.writeFileSync(f,JSON.stringify(d));
   }
   Object.assign(c.log,L.count());
   const j=await h.restore(id,1,0);
   const success=mode==='normal';
   t('carry-'+mode,{webRead:+success,webStart:0,down:+success,remoteWrite:0,upload:0,accepted:success},
     {...c.log,accepted:j?.status==='succeeded'},{state:j?.status||'refused',carried:!!j?.stages[0].roles[0].carried});
 }
 for(const mode of ['muse-text','optional','gemini','creative','local-text']){
   const c=h.fresh();
   if(mode==='gemini')c.inject='web-ok';
   if(mode==='optional')c.mode='missing';
   const first=mode==='creative'?L.role('stitch_ui'):mode==='local-text'?L.role('codebuddy'):mode==='gemini'?L.webTeam().stages[0].roles[0]:L.museRole(mode==='optional'?{required:false,filename:'cuts.tsv'}:null);
   const t0=L.team('compat-'+mode,[[first],[L.role('codex_main')]]);
   const id=['local-text','creative'].includes(mode)?h.jobs.startJob({team:t0,task:L.synthetic}).id:await h.runTeam(t0);
   const j=await h.done(id),sent=c.seen.find(x=>x.who==='down')?.body?.untrustedArtifacts||[];
   const muse=['muse-text','optional'].includes(mode);
   t('compatible-'+mode,{job:'succeeded',down:1,upload:+muse,remoteWrite:muse?4:0,creative:+(mode==='creative'),webStart:+(mode==='gemini'),
      metadata:+['creative','gemini'].includes(mode),inventedVerification:false,kind:mode==='creative'?'prototype':mode==='gemini'?'note':''},
    {...c.log,job:j.status,metadata:sent.length,inventedVerification:sent.some(x=>Object.hasOwn(x,'verified')),kind:sent[0]?.kind||''});
 }
};
