'use strict';
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto'),assert=require('node:assert/strict');
const x=require('../app/server/guard.js'),{sha}=require('../app/server/handoffs.js');
const here=p.resolve(__dirname,'..'),evidence=p.join(here,'evidence');
const checks=[],phase=process.argv[2];
const temp=fs.realpathSync.native(os.tmpdir());
const home=phase?fs.realpathSync.native(process.argv[3]):fs.mkdtempSync(p.join(temp,'ts-guard-'));
assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^ts-guard-[A-Za-z0-9]{6}$/);
const makeSource=(id,now,over={})=>({
 id,resource:id+'-team',capabilities:['text'],protocol:'chat',model:'demo',boundary:'approved-text',
 scope:sha('unit scope'),authorized:true,health:'ready',observedAt:now-1000,expiresAt:now+60000,
 quota:'sufficient',cost:10,quality:80,reliability:98,latencyMs:600,...over});
function build(run=randomUUID(),existing=false){
 const dir=p.join(home,run);if(!existing)fs.mkdirSync(dir);
 const ctx={dir,run,stage:1,index:0};
 const input='SYNTHETIC INPUT. This sentence must not enter a log.';
 const now=Date.now(),rows=['one','two','three'].map(id=>makeSource(id,now));
 const policy={capability:'text',model:'demo',protocol:'chat',boundary:'approved-text',scope:sha('unit scope'),maxCost:100,
   priority:rows.map(c=>c.id),avoid:['review'],targetQuality:75,bindings:rows.map(({id,resource,model,protocol})=>({id,resource,model,protocol})),
   intake:sha([run,ctx.stage,ctx.index,sha(input)]),maxRetries:1,maxCorrections:1};
 const receipts=[],sent=[],checked=[],prepared=[],events=[],ctl=new AbortController();
 const response=(arg,over={})=>({attempt:arg.attempt.id,scope:arg.attempt.scope,provider:arg.attempt.source,model:arg.attempt.model,
    status:'complete',text:arg.correction?'fixed local result':'first local result',...over});
 const adapter={send:async arg=>{
    const value=response(arg);receipts.push(value);assert.equal(arg.onReply(value),true);return value;
  },preflight:()=>null,review:({digest})=>({decision:'approve',digest})};
 const opts={...ctx,input,policy,now:()=>now,candidates:()=>rows,signal:ctl.signal,
   onEvent:r=>events.push(r),prepare:async c=>{
     prepared.push(c.id);const skipped=adapter.preflight(c);
     return skipped||{ready:true,send:async arg=>{sent.push(c.id);return adapter.send(arg)}};
   },reviewer:{resource:'review',check:arg=>{checked.push(arg.digest);return adapter.review(arg)}}};
 return {ctx,policy,opts,rows,response,sent,events,checked,prepared,receipts,adapter,ctl,now,act:()=>x.execute(opts)};
}
async function check(label,fn){
 const f=build();
 try{await fn(f);checks.push(label)}
 catch(e){console.error('failed:',label);throw e}
}
async function offload(){
 const f=build(process.argv[4],true);
 f.opts.onEvent=e=>{if(e.type===phase)process.exit(17)};
 if(phase==='external')f.adapter.send=arg=>{arg.onReply(f.response(arg));process.exit(17)};
 await f.act();process.exit(45);
}
async function main(){
 await check('one route only, immutable receipt, sanitized journal',async f=>{
   const a=await f.act();assert.ok(a.ok);assert.deepEqual(f.sent,['one']);assert.equal(a.record.final.proof,sha(a.text));
   assert.equal(a.record.state,'approved');assert.equal(f.checked.length,1);
   const stored=JSON.stringify(x.inspect(f.ctx));
   assert.ok(!stored.includes(f.opts.input)&&!stored.includes(a.text));
   assert.equal(x.inspect(f.ctx).final.seal,a.record.final.seal);
 });
 await check('two concurrent confirmations of one slot',async f=>{
   const both=await Promise.allSettled([f.act(),f.act()]);
   assert.equal(both.filter(x=>x.status==='fulfilled'&&x.value.ok).length,1);
   assert.equal(f.sent.length,1);await assert.rejects(f.act());assert.equal(f.sent.length,1);
 });
 await check('cheaper sufficient subscription outranks paid premium',f=>{
   Object.assign(f.rows[0],{quality:100,cost:70});Object.assign(f.rows[1],{cost:0,quota:'subscription'});
   assert.equal(x.planRoute(f.policy,f.rows,f.now).selected,'two');f.policy.targetQuality=90;
   assert.equal(x.planRoute(f.policy,f.rows,f.now).selected,'one');f.policy.maxCost=60;
   assert.equal(x.planRoute(f.policy,f.rows,f.now).selected,null);
 });
 for(const [field,value] of [['health','offline'],['cost',101],['cost',NaN],['quota','unknown'],['authorized',false],
      ['protocol','responses'],['resource','review'],['resource','other'],['scope',sha('different')],['boundary','local'],
      ['observedAt',1],['expiresAt',1],['quality',50],['latencyMs',-1],['reliability',120],['model','premium'],['capabilities',['image']]]){
   await check('exclude '+field+'='+value,async f=>{
     f.rows[0][field]=value;const a=await f.act();assert.ok(a.ok);assert.deepEqual(f.sent,['two']);
     assert.ok(f.events.find(x=>x.type==='choose').skips.length===1);
   });
 }
 await check('empty inventory does not send',async f=>{
   f.rows.length=0;const a=await f.act();assert.equal(a.record.state,'stopped');assert.equal(f.sent.length,0);
 });
 await check('scope and bindings required before opening slot',async f=>{
   f.opts.input+='changed';await assert.rejects(f.act());f.opts.input=f.opts.input.slice(0,-7);
   delete f.policy.bindings;await assert.rejects(f.act());assert.equal(f.sent.length,0);
 });
 await check('duplicate identities all excluded',async f=>{
   f.rows.push({...f.rows[0]});const a=await f.act();assert.equal(a.source,'two');
 });
 await check('late expiry ends before submission',async f=>{
   let now=f.now;f.opts.now=()=>now;f.adapter.preflight=()=>{now+=60001};
   const res=await f.act();assert.equal(res.reason,'changed');assert.equal(f.sent.length,0);
 });
 await check('ready must be literal boolean true',async f=>{
   f.adapter.preflight=()=>({ready:'false',send:()=>{f.sent.push('bad')}});
   assert.equal((await f.act()).reason,'denied');assert.equal(f.sent.length,0);
 });
 await check('authorization expiring during fsync prevents adapter invocation',async f=>{
   let clock=f.now;f.opts.now=()=>clock;f.opts.onEvent=e=>{if(e.type==='send')clock+=60100};
   const a=await f.act();assert.equal(a.reason,'changed');assert.equal(a.record.state,'stopped');
   assert.equal(f.sent.length,0);assert.equal(a.record.ambiguous,false);
 });
 await check('known busy retry then replace with same scope',async f=>{
   f.adapter.preflight=({id})=>id==='one'?{ready:false,reason:'busy'}:null;
   const a=await f.act();assert.ok(a.ok);assert.deepEqual(f.sent,['two']);assert.deepEqual(f.prepared,['one','one','two']);
   assert.equal(a.record.events.filter(e=>e.type==='wait').length,1);
 });
 await check('proven preflight absence switches before send',async f=>{
   f.adapter.preflight=({id})=>id==='one'?{ready:false,reason:'unavailable'}:null;
   assert.equal((await f.act()).source,'two');assert.deepEqual(f.sent,['two']);
 });
 await check('permission refusal never rerouted',async f=>{
   f.adapter.preflight=()=>({ready:false,reason:'denied'});assert.ok(!(await f.act()).ok);assert.equal(f.sent.length,0);
 });
 await check('all preflight attempts bounded',async f=>{
   f.adapter.preflight=()=>({ready:false,reason:'unavailable'});const a=await f.act();
   assert.equal(a.ok,false);assert.equal(f.prepared.length,3);assert.equal(f.sent.length,0);
 });
 await check('fault after send never reroutes',async f=>{
   f.adapter.send=()=>{throw Error('502: not sent')};const a=await f.act();assert.equal(a.record.state,'reconcile');
   assert.deepEqual(f.sent,['one']);assert.equal(f.checked.length,0);
 });
 for(const [key,bad] of [['status','failed'],['model','premium'],['scope',sha('old')],['attempt',sha('late')],['text',''],['text','Bearer synthetic_fixture_do_not_use'],['partial',true],['refusal',true],['provider','two']]){
   await check('reject unconfirmed '+key,async f=>{
     f.adapter.send=arg=>f.response(arg,{[key]:bad});const a=await f.act();assert.equal(a.record.state,'reconcile');
     assert.deepEqual(f.sent,['one']);assert.equal(f.checked.length,0);
   });
 }
 await check('concrete revision once then independent acceptance',async f=>{
   f.adapter.review=({digest,revision})=>revision?{decision:'approve',digest}:{decision:'repair',reason:'mismatched',digest};
   const a=await f.act();assert.ok(a.ok);assert.equal(a.record.corrections,1);assert.equal(a.text,'fixed local result');
   assert.deepEqual(f.sent,['one','one']);assert.equal(new Set(f.checked).size,2);
   assert.equal(new Set(f.receipts.map(x=>x.attempt)).size,2);
 });
 await check('failed revision stops',async f=>{
   f.adapter.review=({digest})=>({decision:'repair',reason:'format',digest});
   const a=await f.act();assert.equal(a.ok,false);assert.equal(a.record.corrections,1);assert.deepEqual(f.sent,['one','one']);
 });
 await check('repair cannot disclose to another provider',async f=>{
   f.adapter.review=({digest})=>{f.rows[0].health='offline';return {decision:'repair',reason:'format',digest}};
   assert.equal((await f.act()).ok,false);assert.deepEqual(f.sent,['one']);
 });
 await check('second attempt cannot exceed cumulative budget',async f=>{
   f.policy.maxCost=15;f.adapter.review=({digest})=>({decision:'repair',reason:'incomplete',digest});
   assert.equal((await f.act()).reason,'budget');assert.deepEqual(f.sent,['one']);
 });
 await check('no self approval',async f=>{
   f.opts.reviewer.resource='one-team';await assert.rejects(f.act());assert.equal(f.sent.length,0);
 });
 await check('wrong review fingerprint cannot approve',async f=>{
   f.adapter.review=()=>({decision:'approve',digest:sha('other')});assert.equal((await f.act()).ok,false);
 });
 await check('duplicate return does not invoke next candidate',async f=>{
   f.adapter.send=arg=>{const r=f.response(arg);arg.onReply(r);arg.onReply(r);return r};
   assert.ok((await f.act()).ok);assert.deepEqual(f.sent,['one']);assert.equal(f.checked.length,1);
 });
 await check('timeout and late receipt only reconcile',async f=>{
   let later;
   f.opts.timeoutMs=60;f.adapter.send=arg=>new Promise(resolve=>{later=()=>{const value=f.response(arg);arg.onReply(value);resolve(value)}});
   const timeout=setTimeout(()=>{},500);
   try{
     const a=await f.act();assert.equal(a.record.state,'reconcile');later();const next=x.inspect(f.ctx);
     assert.equal(next.state,'reconcile');assert.equal(next.late.length,1);
     await assert.rejects(f.act());assert.deepEqual(f.sent,['one']);assert.equal(f.checked.length,0);
   }finally{clearTimeout(timeout)}
 });
 await check('cancellation cannot be revived by a reply',async f=>{
   let later;
   f.adapter.send=arg=>new Promise(resolve=>{later=()=>{const value=f.response(arg);arg.onReply(value);resolve(value)};f.ctl.abort()});
   const a=await f.act();assert.equal(a.record.state,'cancelled');later();assert.equal(x.inspect(f.ctx).state,'cancelled');
   assert.equal(x.inspect(f.ctx).late.length,1);assert.equal(f.checked.length,0);
 });
 await check('tampered journal read fails closed',async f=>{
   await f.act();const file=p.join(f.ctx.dir,'guard-1-0','002.json');
   const e=JSON.parse(fs.readFileSync(file));e.source='other';fs.writeFileSync(file,JSON.stringify(e));
   assert.throws(()=>x.inspect(f.ctx));
 });
 await check('conflicting late receipts quarantine evidence',async f=>{
   let late;
   f.adapter.send=arg=>{const value=f.response(arg);late=()=>arg.onReply({...value,text:'different'});return value};
   assert.ok((await f.act()).ok);assert.equal(late(),false);assert.throws(()=>x.inspect(f.ctx));
 });
 for(const point of ['choose','send','external','receive','accept']){
   await check('abrupt isolated process exit: '+point,async f=>{
     const c=cp.spawnSync(process.execPath,['--max-old-space-size=32',__filename,point,home,f.ctx.run],
      {timeout:4000,windowsHide:true,encoding:'utf8'});
     assert.equal(c.status,17);const a=x.inspect(f.ctx);
     assert.equal(a.state,({choose:'unfinished',send:'reconcile',external:'reconcile',receive:'unfinished',accept:'approved'})[point]);
     await assert.rejects(f.act());assert.equal(f.sent.length,0);
   });
 }
 const report={version:1,passed:checks.length,checks,externalRequests:0,synthetic:true,
  hashes:Object.fromEntries(['guard.js','guard-ledger.js','handoffs.js'].map(f=>[f,sha(fs.readFileSync(p.join(here,'app/server',f),'utf8'))]))};
 fs.writeFileSync(p.join(evidence,'guard.json'),JSON.stringify(report,null,2));
 console.log('PASS',checks.length,'including five child restarts; no network');
}
if(phase)offload().catch(()=>process.exit(53));
else main().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,600))}).finally(()=>{
 assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);
 fs.rmSync(home,{recursive:true,force:false});
});
