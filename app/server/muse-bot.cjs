'use strict';
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process'),util=require('node:util'),{randomUUID,createHash}=require('node:crypto');
const artifact=require('./cloud-artifact');
const lock=require('./studio-lock');
const policy=require('./approval-policy.cjs');
class BotError extends Error {}
const ensure=(x,m)=>{if(!x)throw new BotError(m)};
const sha=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const slotNode=/^muse_web([1-7])$/;
const builtInSecret=/(?:\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|ts[bj]_|cf[au]t_)[a-z0-9_-]{12,}|\bya29\.[\w.-]{12,}|\bBearer\s+\S{8,}|\beyJ[\w-]{8,}\.[\w-]{5,}\.[\w-]{5,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const escapeRe=s=>String(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function combinePattern(pattern,c){
 const parts=[builtInSecret.source];
 if(pattern instanceof RegExp)parts.push(pattern.source);
 if(c?.token)parts.push(escapeRe(c.token));
 if(c?.host)parts.push(escapeRe(c.host));
 return new RegExp('(?:'+parts.join(')|(?:')+')','i');
}
function checkPolicy(action,meta={}){
 const verdict=policy.decision(action,meta);
 ensure(verdict?.decision==='allow',verdict?.reason||'Muse Bot 操作未通过自动审批策略。');
}
function parseSlot(role){
 const m=slotNode.exec(typeof role?.node==='string'?role.node:'');
 ensure(m,'Bot 接单仅支持 Muse 1 至 7。');
 return Number(m[1]);
}
function safeFile(file,optional=false){
 lock.waitForPublisher(file);
 const st=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!st&&optional)return null;
 ensure(st&&st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size>0&&st.size<1000000,'Bot 状态文件异常。');
 const abs=p.resolve(file),realFile=fs.realpathSync.native(abs);
 ensure(p.isAbsolute(file)&&p.relative(abs,realFile)==='','Bot 状态文件路径异常。');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
let dpapiCache=null;
function unsealDpapiFile(file){
 const st=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!st||!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<64||st.size>8192)return null;
 const abs=p.resolve(file),real=fs.realpathSync.native(abs);
 if(!p.isAbsolute(file)||p.relative(abs,real)!=='')return null;
 const sig=`${real}:${st.ino}:${st.size}:${st.mtimeMs}`;
 if(dpapiCache&&dpapiCache.sig===sig)return dpapiCache.token;
 if(process.platform!=='win32')return null;
 const exe=p.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const raw=fs.readFileSync(file,'utf8').trim();
 if(!/^[0-9a-f]{64,8192}$/i.test(raw))return null;
 const script="$ErrorActionPreference='Stop';$s=[Console]::In.ReadToEnd().Trim()|ConvertTo-SecureString;"+
  "$b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s);"+
  "try{[Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringAuto($b).Trim())}"+
  "finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)}";
 const q=cp.spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
  {input:raw,encoding:'utf8',windowsHide:true,shell:false,timeout:12000,maxBuffer:4096});
 const token=q.status===0?String(q.stdout||'').trim():'';
 if(!/^tsb_[A-Za-z0-9_-]{43}$/.test(token))return null;
 dpapiCache={sig,token};
 return token;
}
function loadLocalBotConfig(){
 const customRoot=process.env.STUDIO_STORAGE_ROOT;
 const localApp=customRoot||process.env.LOCALAPPDATA;
 if(!localApp||!p.isAbsolute(localApp))return null;
 const cfgFile=p.join(localApp,'TeamStudioLocal','muse-bot.json');
 const stCfg=fs.lstatSync(cfgFile,{throwIfNoEntry:false});
 if(stCfg&&stCfg.isFile()&&!stCfg.isSymbolicLink()&&stCfg.nlink===1&&stCfg.size>2&&stCfg.size<=4096){
  const abs=p.resolve(cfgFile);
  if(p.relative(abs,fs.realpathSync.native(abs))===''){
   const parsed=JSON.parse(fs.readFileSync(cfgFile,'utf8'));
   if(typeof parsed?.url==='string'&&typeof parsed?.tokenFile==='string'&&p.isAbsolute(parsed.tokenFile)){
    const token=unsealDpapiFile(parsed.tokenFile);
    if(token)return {url:parsed.url,token,source:'local-dpapi'};
   }
  }
 }
 // Never read host LOCALAPPDATA when running inside an isolated STUDIO_STORAGE_ROOT fixture.
 if(customRoot)return null;
 return null;
}
function config(){
 let url=process.env.TEAMSTUDIO_MUSE_BOT_URL,token=process.env.TEAMSTUDIO_MUSE_BOT_TOKEN,source='env';
 if(!url||!token){
  const local=loadLocalBotConfig();
  if(local){url=url||local.url;token=token||local.token;source=local.source}
 }
 ensure(typeof url==='string'&&/^https:\/\//.test(url)&&!/[?#\s]/.test(url),'Muse Bot 云端接口未配置。');
 let parsed;
 try{parsed=new URL(url)}catch{throw new BotError('Muse Bot 云端接口地址无效。')}
 ensure(parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&!parsed.search&&!parsed.hash&&Boolean(parsed.hostname),'Muse Bot 云端接口地址无效。');
 ensure(typeof token==='string'&&/^tsb_[A-Za-z0-9_-]{43}$/.test(token),'Muse Bot 身份未配置。');
 return {url:url.replace(/\/$/,''),token,host:parsed.hostname.toLowerCase(),source};
}
function configured(){
 try{const c=config();return {ready:true,source:c.source,host:c.host}}
 catch{return {ready:false,source:'none',host:null}}
}
async function call(op,body,signal,timeoutMs=30000){
 const c=config();
 const reqSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs);
 let r;
 try{
  r=await fetch(c.url+'/v1/'+op,{method:'POST',redirect:'error',signal:reqSignal,
    headers:{authorization:'Bearer '+c.token,'content-type':'application/json'},body:JSON.stringify(body)});
 }catch(e){
  if(signal?.aborted)throw e;
  throw new BotError('Muse Bot 接口请求超时或网络异常，已保留原单，禁止重发。');
 }
 ensure(r.ok,'Muse Bot 接口未确认状态，已保留原单，禁止重发。');
 let x;
 try{
  const raw=await r.text();
  ensure(Buffer.byteLength(raw,'utf8')<=131072,'Muse Bot 回件超长。');
  x=JSON.parse(raw);
 }catch(e){if(e instanceof BotError)throw e;throw new BotError('Muse Bot 回件无效。')}
 ensure(x&&typeof x==='object'&&!Array.isArray(x)&&!x.error,'Muse Bot 回件无效。');
 if(body?.target!==undefined)ensure(x.target===body.target,'Muse Bot 回件槽位不匹配。');
 if(body?.job!==undefined)ensure(x.job===body.job,'Muse Bot 回件工单号不匹配。');
 if(body?.digest!==undefined)ensure(x.digest===body.digest,'Muse Bot 回件摘要不匹配。');
 return x;
}
function command(order,role,drivePacket){
 const spec=role.artifactSpec||order.artifactSpec||null;
 return JSON.stringify({protocol:'TSM-BOT-1',job:order.id,slot:role.slot,ref:role.ref,created:order.created,
   checksum:order.checksum,task:order.task,role:{name:role.name,task:role.task},
   drive:{protocol:'TSM-CLOUD-1',packetDigest:drivePacket?.digest||null,doneFolder:'TeamStudio-Cloud-Inbox/muse-'+role.slot+'/done',receipt:'TSR-'+order.id+'.json'},
   ...(spec?{artifactSpec:spec}:{}),limit:order.limit});
}
function publishExclusive(file,value){
 const tmp=file+'.'+randomUUID()+'.draft',fd=fs.openSync(tmp,'wx',0o600);
 try{
  try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  fs.linkSync(tmp,file);
 }finally{try{fs.unlinkSync(tmp)}catch{}}
}
function replaceState(file,value){
 const data=JSON.stringify(value),tmp=file+'.'+randomUUID()+'.draft',fd=fs.openSync(tmp,'wx',0o600);
 let moved=false;
 try{
  try{fs.writeFileSync(fd,data);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  lock.replaceSynced(tmp,file,data);
  moved=true;
 }finally{if(!moved)try{fs.unlinkSync(tmp)}catch{}}
}
async function tryCancelRemote(target,job,digest){
 try{await call('cancel',{target,job,digest},undefined,5000)}catch{}
}
function original(dir,role){
 const slot=parseSlot(role);
 const intent=safeFile(p.join(dir,'muse-bot-intent.json'));
 const state=safeFile(p.join(dir,'muse-bot-state.json'),true);
 const order=intent?.order,roleMeta=intent?.role;
 ensure(intent?.protocol==='TSM-BOT-1'&&
   typeof order?.id==='string'&&uuid.test(order.id)&&
   typeof order.checksum==='string'&&hex.test(order.checksum)&&
   typeof order.created==='string'&&Number.isFinite(Date.parse(order.created))&&
   typeof roleMeta?.ref==='string'&&uuid.test(roleMeta.ref)&&
   roleMeta.slot===slot&&
   typeof intent.digest==='string'&&hex.test(intent.digest)&&
   typeof intent.dispatchDigest==='string'&&hex.test(intent.dispatchDigest),
   'Muse Bot 原单记录不完整。');
 ensure(roleMeta.name===role.name,'Muse Bot 待恢复岗位名称与原单不一致。');
 if(role.taskOrder)ensure(role.taskOrder===order.id,'Muse Bot 待恢复工单号与原单不一致。');
 const spec=artifact.normalizeSpec(order.artifactSpec||roleMeta.artifactSpec||null);
 const roleSpec=role.artifactSpec?artifact.normalizeSpec(role.artifactSpec):null;
 ensure(JSON.stringify(roleSpec)===JSON.stringify(spec),'Muse Bot 待恢复岗位附件规格与原单不一致。');
 ensure(order.checksum===sha({id:order.id,slot,ref:roleMeta.ref,task:order.task,...(spec?{artifactSpec:spec}:{})}),
   'Muse Bot 原单校验摘要不匹配。');
 ensure(intent.packet&&typeof intent.packet==='object'&&!Array.isArray(intent.packet)&&
   typeof intent.packet.digest==='string'&&hex.test(intent.packet.digest)&&
   Number.isSafeInteger(intent.expires),'Muse Bot 原单摘要字段不完整。');
 const cmd=command(order,roleMeta,intent.packet);
 ensure(intent.digest===sha(cmd),'Muse Bot 原单指令摘要不匹配。');
 ensure(intent.dispatchDigest===sha(JSON.stringify(['muse-'+slot,order.id,intent.expires,cmd])),'Muse Bot 原单派发摘要不匹配。');
 return {mode:'muse-bot',confirmed:!!state,state,intent,order,roleMeta,slot,dispatchDigest:intent.dispatchDigest,artifactSpec:spec};
}
function verifyDelivery(dir,role,result,{historical=false}={}){
 const {order,roleMeta,slot,artifactSpec}=original(dir,role);
 const raw=safeFile(p.join(dir,'muse-receipt.json'));
 const {text,artifact:receiptArtifact,...receipt}=raw;
 const c=result.cloudReceipt;
 const expected=result.taskOrder||role.taskOrder||order.id;
 ensure((result.model===undefined||result.model==='muse-bot')&&
   typeof text==='string'&&text.trim()&&
   typeof result.text==='string'&&result.text.trim()===text.trim()&&
   receipt.transport==='bot-drive'&&c?.transport==='bot-drive'&&
   receipt.orderId===order.id&&receipt.orderId===expected&&
   receipt.slot===slot&&receipt.ref===roleMeta.ref&&
   receipt.sha256===sha(text)&&
   util.isDeepStrictEqual(receipt,c),
   'Muse Bot 回执缺失或与原单不一致。');
 const saved=artifact.verify({folder:dir,order,role:{...roleMeta,receipt:{text}},artifactSpec,historical});
 ensure(util.isDeepStrictEqual(saved,result.artifact??null)&&(!artifactSpec?.required||saved?.verified),
   'Muse Bot 附件副本、核验结果与该岗位不一致。');
 if(receiptArtifact!==undefined){
  ensure(util.isDeepStrictEqual(receiptArtifact,saved),'Muse Bot 回执附件摘要与物理附件不一致。');
 }
}
async function run({role,material,dir,signal,pattern,check,progress,previous,wait=require('node:timers/promises').setTimeout,timeoutMs=30*60*1000,pollMs=5000,dq=require('./drive-queue')}){
 const slot=parseSlot(role),target='muse-'+slot;
 const intentPath=p.join(dir,'muse-bot-intent.json'),statePath=p.join(dir,'muse-bot-state.json');
 const persistState=st=>replaceState(statePath,previous?{...st,recoveredFrom:previous}:st);
 let intent=safeFile(intentPath,true),state=safeFile(statePath,true),order,roleMeta;
 if(previous){
  const orig=original(previous,role);
  intent=orig.intent;order=orig.order;roleMeta=orig.roleMeta;
  if(!fs.existsSync(intentPath))publishExclusive(intentPath,{...intent,recoveredFrom:previous});
  else ensure(original(dir,role).order.id===order.id,'Muse Bot 恢复目录原单冲突。');
  progress('botRecovering',order.id,'muse-bot');
  if(orig.state){state=orig.state;persistState(state)}
  else{
   checkPolicy('muse.bot.poll');
   try{
    state=await call('state',{target,job:order.id},signal);
    ensure(state.digest===intent.dispatchDigest,'Muse Bot 云端工单摘要与本地原单不一致。');
    persistState(state);
   }catch(e){
    if(signal?.aborted)await tryCancelRemote(target,order.id,intent.dispatchDigest);
    throw e;
   }
  }
 }else{
  ensure(!intent&&!state,'Muse Bot 已有派单状态，禁止重复派单。');
  checkPolicy('muse.bot.dispatch');
  const spec=role.artifactSpec?artifact.normalizeSpec(role.artifactSpec):null;
  order={id:randomUUID(),created:new Date().toISOString(),task:material,limit:4400,checksum:''};
  if(spec)order.artifactSpec=spec;
  roleMeta={slot,name:role.name,task:role.task||role.name,ref:randomUUID(),...(spec?{artifactSpec:spec}:{})};
  order.checksum=sha({id:order.id,slot,ref:roleMeta.ref,task:material,...(spec?{artifactSpec:spec}:{})});
  const packet=dq.buildOrderPacket(order,roleMeta,spec);
  const cmd=command(order,roleMeta,packet);
  ensure(Buffer.byteLength(cmd,'utf8')<=98000,'Muse Bot 指令内容超过 98000 字节上限，未派单。');
  const expires=Date.now()+timeoutMs;
  const dispatchDigest=sha(JSON.stringify([target,order.id,expires,cmd]));
  intent={protocol:'TSM-BOT-1',order,role:roleMeta,expires,digest:sha(cmd),dispatchDigest,packet,createdAt:new Date().toISOString()};
  publishExclusive(intentPath,intent);
  progress('botDispatch',order.id,'muse-bot');
  try{
   state=await call('dispatch',{target,job:order.id,command:cmd,expires,digest:dispatchDigest},signal);
   persistState(state);
  }catch(e){
   if(signal?.aborted)await tryCancelRemote(target,order.id,intent.dispatchDigest);
   throw e;
  }
 }
 const collectAndClose=async()=>{
  checkPolicy('muse.bot.collect');
  const c=config();
  const guardPattern=combinePattern(pattern,c);
  const out=await dq.poll({order,role:roleMeta,folder:dir,pattern:guardPattern,artifactSpec:order.artifactSpec,driveSlot:2,signal,requirePending:false,deferArtifact:true});
  if(!out.found)return null;
  const txt=out.receipt?.text;
  let finalArtifact=out.artifact||null;
  try{
   check();
   ensure(out.receipt?.job===order.id&&out.receipt.slot===slot&&out.receipt.ref===roleMeta.ref&&
     typeof txt==='string'&&txt.trim()&&txt.length<=order.limit&&!txt.includes('\0')&&
     !dq.placeholder?.(txt)&&!pattern?.test(txt)&&!builtInSecret.test(txt)&&
     !txt.includes(c.token)&&!txt.toLowerCase().includes(c.host),
     'Muse Bot 云端回执内容无效或含敏感信息，已拒绝。');
   if(out.stagedArtifact){
    const st=out.stagedArtifact;
    const tempRole={...roleMeta,ack:new Date(Date.parse(order.created)).toISOString(),receipt:{text:txt}};
    const preview=artifact.preview({folder:dir,order,role:tempRole,filePath:st.filePath,source:st.source,expectedSha256:st.expectedSha,expectedBytes:st.expectedBytes,format:st.format,artifactSpec:st.artifactSpec,pattern:guardPattern});
    finalArtifact=artifact.save({folder:dir,order,role:tempRole,filePath:st.filePath,source:st.source,expectedSha256:st.expectedSha,expectedBytes:st.expectedBytes,format:st.format,artifactSpec:st.artifactSpec,key:preview.key,pattern:guardPattern});
   }
   if(order.artifactSpec?.required)ensure(finalArtifact&&finalArtifact.verified===true,'本单必交附件未通过本机校验，已阻止进入下一岗。');
   if(finalArtifact){
    ensure(finalArtifact.verified===true,'本单附件未通过本机校验，已阻止进入下一岗。');
    if(order.artifactSpec)artifact.assertMatchesSpec(finalArtifact,order.artifactSpec);
    const verifiedArt=artifact.verify({folder:dir,order,role:{...roleMeta,ack:order.created,receipt:{text:txt}},artifactSpec:order.artifactSpec||null});
    ensure(verifiedArt&&verifiedArt.verified===true,'本单附件落盘复验失败，已阻止进入下一岗。');
   }
  }finally{
   if(out.stagedArtifact?.stageDir)try{fs.rmSync(out.stagedArtifact.stageDir,{recursive:true,force:true})}catch{}
  }
  const cloudReceipt={orderId:order.id,slot,ref:roleMeta.ref,transport:'bot-drive',remoteFileId:out.remoteFileId,
    ...(out.modifiedTime?{modifiedTime:out.modifiedTime}:{}),sha256:sha(txt),recovered:!!previous};
  publishExclusive(p.join(dir,'muse-receipt.json'),{...cloudReceipt,text:txt,...(finalArtifact?{artifact:finalArtifact}:{})});
  try{
   const closed=await call('verify',{target,job:order.id,digest:intent.dispatchDigest},undefined,10000);
   persistState(closed);
  }catch{}
  progress('museReady',order.id,'muse-bot');
  return {text:txt,model:'muse-bot',cloudReceipt,...(finalArtifact?{artifact:finalArtifact}:{})};
 };
 const end=Date.now()+timeoutMs;
 let driveMisses=0;
 try{
  while(Date.now()<end){
   check();
   checkPolicy('muse.bot.poll');
   state=await call('state',{target,job:order.id},signal);
   ensure(state.digest===intent.dispatchDigest,'Muse Bot 云端工单摘要与本地原单不一致。');
   persistState(state);
   if(state.state==='blocked')throw new BotError('Muse Bot 执行端回报阻塞，保留原单，禁止重发。');
   if(state.state==='cancelled')throw new BotError('Muse Bot 云端工单已取消，禁止重发。');
   if(state.state==='expired'){
    const late=await collectAndClose();
    if(late)return late;
    throw new BotError('Muse Bot 云端工单已过期且未检出 Drive 回执，保留原单，禁止重发。');
   }
   const phase=state.state==='claimed'?'botClaimed':state.state==='running'?'botRunning':(state.state==='uploaded'||state.state==='verified')?'botUploaded':'botQueued';
   progress(phase,order.id,'muse-bot');
   let waitMs=pollMs;
   if(state.state==='uploaded'||state.state==='verified'){
    const delivered=await collectAndClose();
    if(delivered)return delivered;
    driveMisses++;
    if(pollMs>0)waitMs=Math.min(45000,pollMs*Math.min(9,driveMisses+1));
   }else{driveMisses=0}
   await wait(waitMs,undefined,{signal});
  }
 }catch(e){
  if(signal?.aborted)await tryCancelRemote(target,order.id,intent.dispatchDigest);
  throw e;
 }
 throw new BotError('Muse Bot 云端未在期限内交付，保留原单，禁止重发。');
}
module.exports={run,original,verifyDelivery,config,configured,call,command};
