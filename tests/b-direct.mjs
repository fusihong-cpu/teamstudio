// Real public relay and Muse collection code. The two adapters are inert
// JS objects; no page, external process or model is opened or contacted.
import fs from 'node:fs';
import p from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import L from './b-lab.cjs';
const self=fileURLToPath(import.meta.url);
function attach(h,c,mode){
 let opened=0,closed=0,submits=0,reads=0,forceFail=mode.startsWith('resume-');
 const install=async opt=>{
   let dest;
   const readOrder=()=>L.read(p.join(opt.dir,'muse-session.json'));
   const bit={async control({action}){if(action==='open')opened++;else if(action==='close')closed++;else assert.fail(action);return {owned:true}},
     async endpoint(){return {ws:'fake-local-only'}}};
   const page={
     async setDownloadDir(d){dest=d;assert.equal(d,p.join(opt.dir,'downloads'))},
     async navigate(){},
     async evalJs(code){
       if(code.includes('hasInput:'))return {host:'muse.ai',hasInput:true,blocked:false};
       if(code.includes('((prompt)')){submits++;return {ok:true,url:'synthetic-dialog'}}
       assert(code.includes('((jobId)'));
       if(forceFail){forceFail=false;throw Error('offline pause after order')}
       reads++;
       const {order,role}=readOrder();
       const res={job:order.id,ref:role.ref,slot:role.slot,text:'  本地合成回件已核对  '};
       if(mode==='placeholder')res.text=' 实际结果、验证方法、文件名和必要的摘要 ';
       if(mode==='wrong-ref')res.ref+='x';
       if(order.artifactSpec&&mode!=='missing'){
         const bytes=Buffer.from(L.tsv);
         const a=res.artifact={job:res.job,ref:res.ref,slot:res.slot,filename:'cuts.tsv',format:'tsv',sha256:L.sum(bytes),bytes:bytes.length,
           rows:2,columns:4,durationMs:3000,cutPointsMs:[1250],segments:structuredClone(L.spec.segments)};
         if(mode==='segments')a.segments[0].id='ZZ';
         if(mode==='duration')a.durationMs++;
         if(mode==='rows')a.rows++;
         if(mode==='columns')a.columns--;
         if(mode==='cuts')a.cutPointsMs[0]--;
         if(mode==='bytes')a.bytes++;
         if(mode==='sha')a.sha256='c'.repeat(64);
         if(mode==='cross-job')a.job+='x';
         if(mode==='cross-ref')a.ref+='x';
         fs.writeFileSync(p.join(dest,a.filename),bytes,{flag:'wx'});
         if(mode==='duplicate')fs.writeFileSync(p.join(dest,'other.tsv'),bytes,{flag:'wx'});
       }
       return JSON.stringify(res);
     }
   };
   const cdp={async connect(){return {async findPageTarget(){return [{targetId:'fixture',url:'synthetic-dialog'}]},
       async attachPage(){return page},close(){}}}};
   const res=await h.original.muse({...opt,bit,cdp,wait:async()=>{throw Error('no actual waiting')}});
   if(mode==='returned-model'){res.model='other';delete res.cloudReceipt}
   if(mode==='different-transport')res.model='muse-drive';
   return res;
 };
 h.muse.run=install;
 return ()=>({opened,closed,submits,reads});
}
async function dispatch(h,mode){
 const c=h.fresh(),counts=attach(h,c,mode);
 const plain=['text','placeholder','wrong-ref','returned-model','different-transport','resume-text'].includes(mode);
 const t=L.driveTeam(plain?null:L.spec);t.stages[1].roles[0].model='muse-auto';
 const revision=await h.setup(t);
 const a=await h.call('run_relay_teams',{revision,teams:[t.id],routes:['muse_web1/muse-auto'],request:L.uuid(),task:L.synthetic});
 if(a.isError)throw Error(a.content?.[0]?.text||'launch failed');
 const id=h.ok(a).jobs[0].id;
 let j=await h.done(id);
 const originalDir=p.join(c.runs,id,'stage-1-role-0');
 if(mode.startsWith('resume-')){
   assert.equal(j.status,'failed');
   const file=p.join(originalDir,'muse-attempt.json'),rec=L.read(file);
   if(mode==='resume-digest')rec.digest='a'.repeat(64);
   if(mode==='resume-ref')rec.ref+='x';
   if(mode==='resume-body')rec.order.task+='x';
   if(mode==='resume-slot')rec.slot=2;
   if(mode==='resume-slot-zero')rec.slot=0;
   if(mode==='resume-empty-digest')rec.digest='';
   if(mode==='resume-legacy'){for(const k of ['slot','order','role','digest'])delete rec[k]}
   if(!['resume-file','resume-text'].includes(mode))fs.writeFileSync(file,JSON.stringify(rec));
   j=await h.restore(id,1,0);
 }
 const d=j?p.join(c.runs,j.id,'stage-1-role-0'):originalDir;
 const r=j?.stages?.[1]?.roles?.[0];
 return {ok:j?.status==='succeeded',status:j?.status||'refused',receipt:!!r?.cloudReceipt,meta:!!r?.artifact,stored:fs.existsSync(p.join(d,'muse-receipt.json')),
   copied:fs.existsSync(p.join(d,'1.artifact.bin')),evidence:fs.existsSync(p.join(d,'muse-attempt.json')),...c.log,...counts(),err:r?.error};
}
async function main(){
 const [flag,save,...rest]=process.argv.slice(2),v=flag?.replace(/^--/,'') || 'integrated';
 assert(v==='integrated'&&!rest.length&&!save);
 const info=L.inputs(v),driver=L.sum(L.raw(self)),root=fs.mkdtempSync(p.join(L.B,'b-run-'));
 let report;
 try{
   L.stage(root,info);fs.mkdirSync(p.join(root,'home'));
   const h=L.isolate(root,v),records=L.recorder();
   for(const m of ['text','file','resume-text','resume-file','resume-legacy',
     'wrong-ref','placeholder','returned-model','different-transport','missing','duplicate','sha','bytes','cross-job','cross-ref',
     'rows','columns','duration','cuts','segments','resume-digest','resume-body','resume-slot','resume-ref','resume-slot-zero','resume-empty-digest']){
     const got=await dispatch(h,m);
     const ok=['text','file','resume-text','resume-file','resume-legacy'].includes(m);
     const file=['file','resume-file','resume-legacy'].includes(m);
     const drift=['returned-model','different-transport'].includes(m);
     const expect={ok,receipt:ok,meta:file,stored:ok||drift,copied:file,...(ok?{evidence:true}:{}),
       up:1,down:+ok,submits:1,remoteWrite:0,upload:0,blockedExternal:0,balanced:true};
     const detail={observedStatus:got.status,observedOpen:got.opened,observedClose:got.closed,observedRead:got.reads};
     records.check(m.startsWith('resume-')?'resume':'return','direct-'+m,expect,{...got,balanced:got.opened===got.closed},detail);
   }
   assert.equal(h.attempts,0);assert.deepEqual(L.inputs(v),info);assert.equal(L.sum(L.raw(self)),driver);
   const rows=records.finish();
   report={variant:v,baseline:info.baseline,edits:info.edits,driver,drivers:info.drivers,external:0,blockedExternal:h.attempts,
     scope:'Synthetic Muse windows and same-order collection only. One simulated submission, including on recovery.',...rows,exit:+!!rows.failures.length};
 }finally{L.clean(root)}
 report.removed=!fs.existsSync(root);
 assert(report.removed && !report.skipped.length && !report.external && !report.blockedExternal);
 assert.equal(report.plan,'78a90a79a3dc0e716a379b80176ebcca5f86c4cebf2d2483dd85f129d417a7a9');
 report.checks=report.rows.filter(x=>x.pass).map(x=>x.name);
 const dest=p.join(L.B,'b-direct.json');
 if(fs.existsSync(dest))L.raw(dest);
 fs.writeFileSync(dest,JSON.stringify(report,null,2)+'\n');
 console.log(v,JSON.stringify(report.groups),report.passed+'/'+report.total,report.plan,'exit',report.exit);
 console.log('failures',report.failures.join(', '));
 process.exitCode=report.exit;
}
main().catch(e=>{console.error(e.stack);process.exitCode=2});
