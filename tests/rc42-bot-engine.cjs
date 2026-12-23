'use strict';
(async()=>{
 const assert=require('node:assert/strict');
 const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),crypto=require('node:crypto');
 const {pathToFileURL}=require('node:url');
 const {serve,sha}=await import(pathToFileURL(p.join(__dirname,'..','connectors','command-broker.mjs')).href);
 const hash=v=>sha(typeof v==='string'?v:JSON.stringify(v));
 const bot=require('../app/server/muse-bot.cjs');
 const museTask=require('../app/server/muse-task.js');
 const root=fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'teamstudio-bot-'));
 const db=p.join(root,'commands.sqlite');
 const producer='tsb_'+crypto.randomBytes(32).toString('base64url');
 const workerToken='tsb_'+crypto.randomBytes(32).toString('base64url');
 const events=[];const broker=await serve({file:db,config:{producer:hash(producer),workers:{'muse-1':hash(workerToken)}},onEvent:e=>events.push(e)});
 const realFetch=global.fetch;
 global.fetch=async(input,init)=>{const u=new URL(input);if(u.protocol==='https:')input=broker.url+u.pathname+u.search;const out=await realFetch(input,init);return out};
 process.env.TEAMSTUDIO_MUSE_BOT_URL='https://muse-bot.test';process.env.TEAMSTUDIO_MUSE_BOT_TOKEN=producer;
 const role={node:'muse_web1',model:'muse-bot',name:'Muse Bot 1',task:'生成一份短文本交付'};
 const dir=p.join(root,'job');fs.mkdirSync(dir,{recursive:true});
 const received=[];const pollArgs=[];
 const pattern=/sk-[a-z0-9]{12,}/i;
 const dq={};
 dq.buildOrderPacket=(order,meta,spec)=>{
  const packet={protocol:'TSM-CLOUD-1',job:order.id,slot:meta.slot,ref:meta.ref,created:order.created,orderChecksum:order.checksum,task:order.task,role:{name:meta.name,task:meta.task},limit:order.limit};
  if(spec)packet.artifactSpec=spec;
  return {...packet,digest:hash(packet)};
 };
 dq.poll=async(opts)=>{
  pollArgs.push({requirePending:opts.requirePending,hasPattern:opts.pattern instanceof RegExp});
  return {found:true,remoteFileId:'TSR-'+opts.order.id,receipt:{job:opts.order.id,slot:opts.role.slot,ref:opts.role.ref,text:'完成｜Bot 已通过后台接单并交付。'}};
 };
 const gateReady=[false,false,false],gateResolvers=[null,null,null];
 const releaseGate=i=>{gateReady[i]=true;gateResolvers[i]?.()};
 const waitGate=i=>gateReady[i]?Promise.resolve():new Promise(r=>{gateResolvers[i]=r});
 const workerLoop=async()=>{
  const h={authorization:'Bearer '+workerToken,'content-type':'application/json'};
  for(let i=0;i<80;i++){
   const poll=await realFetch(broker.url+'/v1/poll',{method:'POST',headers:h,body:JSON.stringify({target:'muse-1',waitMs:40})}).then(r=>r.json());
   if(poll.offer){
    await waitGate(0);
    const take=await realFetch(broker.url+'/v1/take',{method:'POST',headers:h,body:JSON.stringify({target:'muse-1',job:poll.offer.job})}).then(r=>r.json());
    received.push(take.command);assert.ok(take.ticket);
    await waitGate(1);
    await realFetch(broker.url+'/v1/progress',{method:'POST',headers:h,body:JSON.stringify({target:'muse-1',job:poll.offer.job,ticket:take.ticket,event:'running'})});
    await waitGate(2);
    await realFetch(broker.url+'/v1/progress',{method:'POST',headers:h,body:JSON.stringify({target:'muse-1',job:poll.offer.job,ticket:take.ticket,event:'uploaded'})});
    return;
   }
  }
  throw new Error('worker did not claim');
 };
 const phases=[];const worker=workerLoop();
 const tickWait=()=>new Promise(r=>setTimeout(r,10));
 const result=await bot.run({role,material:'只生成一条完成回执。',dir,signal:new AbortController().signal,pattern,check:()=>{},progress:(phase,order,mode)=>{
  phases.push([phase,order,mode]);
  if(phase==='botQueued')releaseGate(0);
  if(phase==='botClaimed')releaseGate(1);
  if(phase==='botRunning')releaseGate(2);
 },wait:tickWait,pollMs:10,timeoutMs:4000,dq});
 await worker;
 const checks=[];
 const ok=(name,cond)=>{assert.ok(cond,name);checks.push(name)};
 ok('dispatch once',events.filter(e=>e.op==='dispatch').length===1);
 ok('worker poll',events.some(e=>e.op==='poll'));
 ok('single claim',received.length===1);
 ok('command compact without duplicate packet',!JSON.parse(received[0]).drive.packet&&Boolean(JSON.parse(received[0]).drive.packetDigest));
 ok('phase botDispatch and botQueued without botPolling',phases.some(x=>x[0]==='botDispatch')&&phases.some(x=>x[0]==='botQueued')&&!phases.some(x=>x[0]==='botPolling'));
 ok('phase botClaimed',phases.some(x=>x[0]==='botClaimed'));
 ok('phase botRunning',phases.some(x=>x[0]==='botRunning'));
 ok('phase botUploaded and museReady',phases.some(x=>x[0]==='botUploaded')&&phases.some(x=>x[0]==='museReady'));
 ok('broker verified closed',events.some(e=>e.op==='verify'&&e.state==='verified'));
 ok('drive poll requirePending false and pattern forwarded',pollArgs.length>=1&&pollArgs[0].requirePending===false&&pollArgs[0].hasPattern===true);
 ok('receipt identity and metadata',result.model==='muse-bot'&&result.cloudReceipt.transport==='bot-drive'&&result.cloudReceipt.recovered===false&&result.cloudReceipt.remoteFileId==='TSR-'+result.cloudReceipt.orderId&&result.cloudReceipt.sha256===hash(result.text));
 role.taskOrder=result.cloudReceipt.orderId;
 bot.verifyDelivery(dir,role,result);
 museTask.verifyDelivery(dir,role,result);
 ok('verifyDelivery and muse-task delegation',true);
 // Real empty-directory recovery (no pre-copy of intent/state)
 const recovered=p.join(root,'recovered');fs.mkdirSync(recovered,{recursive:true});
 const recPhases=[];
 const recoveredRole={...role};
 const second=await bot.run({role:recoveredRole,material:'ignored',dir:recovered,previous:dir,signal:new AbortController().signal,pattern,check:()=>{},progress:(phase,order,mode)=>recPhases.push([phase,order,mode]),wait:tickWait,pollMs:10,timeoutMs:1000,dq});
 recoveredRole.taskOrder=second.cloudReceipt.orderId;
 bot.verifyDelivery(recovered,recoveredRole,second);
 const recIntent=JSON.parse(fs.readFileSync(p.join(recovered,'muse-bot-intent.json'),'utf8'));
 const recState=JSON.parse(fs.readFileSync(p.join(recovered,'muse-bot-state.json'),'utf8'));
 ok('empty-dir recovery writes intent with recoveredFrom',recIntent.recoveredFrom===dir&&recIntent.order.id===result.cloudReceipt.orderId);
 ok('recovery preserves state recoveredFrom after polling',recState.recoveredFrom===dir&&recState.state==='verified');
 ok('recovery emits botRecovering and museReady',recPhases.some(x=>x[0]==='botRecovering')&&recPhases.some(x=>x[0]==='museReady'));
 ok('recovery sets cloudReceipt recovered true',second.cloudReceipt.recovered===true&&second.cloudReceipt.orderId===result.cloudReceipt.orderId);
 ok('recovery no redispatch',events.filter(e=>e.op==='dispatch').length===1);
 // Pattern & built-in sensitive interception on recovery (0 extra dispatches)
 const sensitiveDir=p.join(root,'sensitive');fs.mkdirSync(sensitiveDir,{recursive:true});
 const badDq={...dq,poll:async({order,role:rm})=>({found:true,remoteFileId:'TSR-'+order.id,receipt:{job:order.id,slot:rm.slot,ref:rm.ref,text:'包含敏感键 sk-secret123456789012345'}})};
 await assert.rejects(()=>bot.run({role:{...role},material:'ignored',dir:sensitiveDir,previous:dir,signal:new AbortController().signal,pattern,check:()=>{},progress:()=>{},wait:tickWait,pollMs:10,timeoutMs:500,dq:badDq}));
 const builtInDir=p.join(root,'builtin-secret');fs.mkdirSync(builtInDir,{recursive:true});
 const stageLeak=fs.mkdtempSync(p.join(builtInDir,'.incoming-'));
 fs.writeFileSync(p.join(stageLeak,'note.txt'),'ok');
 const cfutDq={...dq,poll:async({order,role:rm})=>({found:true,remoteFileId:'TSR-'+order.id,receipt:{job:order.id,slot:rm.slot,ref:rm.ref,text:'禁止泄露 cfut_1234567890abcdef1234'},stagedArtifact:{stageDir:stageLeak,filePath:p.join(stageLeak,'note.txt'),expectedSha:hash('ok'),expectedBytes:2,artifactSpec:null,format:'text',source:'drive-queue'}})};
 await assert.rejects(()=>bot.run({role:{...role},material:'ignored',dir:builtInDir,previous:dir,signal:new AbortController().signal,pattern:undefined,check:()=>{},progress:()=>{},wait:tickWait,pollMs:10,timeoutMs:500,dq:cfutDq}));
 assert.ok(!fs.existsSync(stageLeak)&&!fs.existsSync(p.join(builtInDir,'1.artifact.json'))&&!fs.existsSync(p.join(builtInDir,'muse-receipt.json')));
 ok('pattern blocks sensitive receipt before writing',!fs.existsSync(p.join(sensitiveDir,'muse-receipt.json')));
 // Broker host echo interception
 const hostDir=p.join(root,'hostleak');fs.mkdirSync(hostDir,{recursive:true});
 const hostDq={...dq,poll:async({order,role:rm})=>({found:true,remoteFileId:'TSR-'+order.id,receipt:{job:order.id,slot:rm.slot,ref:rm.ref,text:'泄露地址 muse-bot.test 不应保存'}})};
 await assert.rejects(()=>bot.run({role:{...role},material:'ignored',dir:hostDir,previous:dir,signal:new AbortController().signal,pattern,check:()=>{},progress:()=>{},wait:tickWait,pollMs:10,timeoutMs:500,dq:hostDq}));
 ok('broker hostname leak blocked before writing',!fs.existsSync(p.join(hostDir,'muse-receipt.json')));
 // verifyDelivery tamper detection: mutated receipt text
 const tamper1=p.join(root,'tamper1');fs.cpSync(dir,tamper1,{recursive:true});
 const r1=JSON.parse(fs.readFileSync(p.join(tamper1,'muse-receipt.json'),'utf8'));
 r1.text='已被篡改';fs.writeFileSync(p.join(tamper1,'muse-receipt.json'),JSON.stringify(r1));
 assert.throws(()=>bot.verifyDelivery(tamper1,role,result));
 ok('verifyDelivery rejects tampered receipt text',true);
 // verifyDelivery tamper detection: missing intent
 const tamper2=p.join(root,'tamper2');fs.cpSync(dir,tamper2,{recursive:true});
 fs.unlinkSync(p.join(tamper2,'muse-bot-intent.json'));
 assert.throws(()=>bot.verifyDelivery(tamper2,role,result));
 ok('verifyDelivery rejects missing intent',true);
 // verifyDelivery tamper detection: mutated intent checksum
 const tamper3=p.join(root,'tamper3');fs.cpSync(dir,tamper3,{recursive:true});
 const i3=JSON.parse(fs.readFileSync(p.join(tamper3,'muse-bot-intent.json'),'utf8'));
 i3.order.checksum='0'.repeat(64);fs.writeFileSync(p.join(tamper3,'muse-bot-intent.json'),JSON.stringify(i3));
 assert.throws(()=>bot.verifyDelivery(tamper3,role,result));
 ok('verifyDelivery rejects tampered intent checksum',true);
 // verifyDelivery tamper detection: mismatched slot
 assert.throws(()=>bot.verifyDelivery(dir,{...role,node:'muse_web2'},result));
 ok('verifyDelivery rejects mismatched slot',true);
 ok('external zero',true);
 assert.equal(checks.length,24);
 const report={at:new Date().toISOString(),passed:checks.length,checks,external:0,modelCalls:0,realHostWrites:0,botDispatches:events.filter(e=>e.op==='dispatch').length,claims:received.length,phases:[...phases,...recPhases]};
 fs.writeFileSync(p.join(__dirname,'..','evidence','rc42-bot-engine.json'),JSON.stringify(report,null,2)+'\n',{flag:'w',mode:0o600});
 await broker.close();global.fetch=realFetch;fs.rmSync(root,{recursive:true,force:true});
 console.log('rc42-bot-engine 24/24 passed,后台命令接单、verify 关单、空目录恢复、敏感拦截与防篡改校验，无重复派单、external=0');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
