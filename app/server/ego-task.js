'use strict';
const p=require('node:path'),fs=require('node:fs'),{execFile}=require('node:child_process'),{pathToFileURL}=require('node:url');
const web=require('./web-director'),drive=require('./drive-inbox');
function ensure(ok,why){if(!ok)throw Error(why)}
function read(dir,key){
 const name=p.join(dir,key+'.json'),st=fs.lstatSync(name);
 ensure(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<180000,'网页工单缺失或异常。');
 return JSON.parse(fs.readFileSync(name,'utf8'));
}
function available(){
 const exe=p.join(process.env.USERPROFILE,'.local/share/ego/active_version_dir/ego-browser.exe');
 ensure(fs.existsSync(exe),'EgoLite 官方工具未就绪，未提交。');
 return exe;
}
async function windowAction(dir,action,signal){
 ensure(['send','finish','preflight'].includes(action),'不支持的网页操作。');
 const exe=available();
 const module=pathToFileURL(p.join(__dirname,'ego-window.mjs')).href;
 const round=p.join(dir,'ego-'+action+'.mjs');
 const code='import {main} from '+JSON.stringify(module)+';\nawait main('+JSON.stringify(dir)+','+JSON.stringify(action)+',{listTaskSpaces,taskSpace});\n';
 fs.writeFileSync(round,code,{flag:'wx',mode:0o600});
 signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  execFile(exe,['nodejs','-e','await import('+JSON.stringify(pathToFileURL(round).href)+')'],{cwd:dir,windowsHide:true,signal,timeout:150000,maxBuffer:400000},(error,out,err)=>{
   // ego-browser 0.6.5.39+ routes console.log to stderr while earlier builds used stdout; parse both.
   const lines=[out,err].map(s=>String(s||'')).join('\n').split(/\r?\n/).filter(l=>l.startsWith('TEAM_STUDIO_RESULT '));
   let result;if(lines.length===1){try{result=JSON.parse(lines[0].slice('TEAM_STUDIO_RESULT '.length))}catch{}}
   if(result?.reason)return reject(Error(result.reason));
   if(error||!result)return reject(Error('EgoLite 状态未能确认，保留任务，不会重发。'));
   resolve(result);
  });
 });
}
function original(dir,role){
 const source=read(dir,'director-order'),attempt=read(dir,'attempt');
 drive.eligible(source);
 ensure(source.target===role.node&&source.target==='gemini_web'+source.slot&&source.provider?.node===web.director(role).node&&
   source.job===attempt.job&&attempt.target===role.node&&attempt.channel==='web-task'&&attempt.count===1&&web.digest(web.instruction(source))===attempt.hash,'原单目标或内容不符，拒绝接力。');
 return {a:source,attempt};
}
async function run({role,material,dir,signal,pattern,check,invoke,progress,queue,previous}){
 check();
 const provider=web.director(role);
 const slot=Number(role.node.slice(-1));
 if(!previous){
  available();
  require('./google-account').binding(slot);
 }
 progress(previous?'retrieving':'checkingDrive');
 // Prefer the Drive bound to the active Gemini slot so A/X/Y/E can each deliver
 // to their own private Drive; fall back to X (slot 2) when only X is linked.
 let driveSlot=slot,reader;
 if(slot===2){
  reader=await drive.open({cwd:dir,signal,drive:2});
 }else{
  try{reader=await drive.open({cwd:dir,signal,drive:slot})}
  catch{driveSlot=2;reader=await drive.open({cwd:dir,signal,drive:2})}
 }
 const driveLabel='AXYE'[driveSlot-1];
 try{
  let a,attempt;
  if(previous){
   ({a,attempt}=original(previous,role));
   progress('retrieving',a.job,attempt.model);
  }else{
   progress('drafting');
   a=await web.prepare({role,material,dir,signal,pattern,invoke:x=>queue(provider.node,signal,()=>{check();return invoke(x)})});
   check();progress('singleWindow',a.job);
  }
  const readOnly=!!previous;
  const execute=async()=>{
   if(!readOnly){
    check();ensure(!await reader.find(a),'回执已经存在，不会重发。');
    const msg=web.instruction(a);
    ensure(!pattern.test(msg)&&msg.length<=30000,'工作指令过长或含敏感内容。');
    fs.writeFileSync(p.join(dir,'instruction.txt'),msg,{flag:'wx',mode:0o600});
    web.put(dir,'ego-authorization',{job:a.job,slot,channel:'one-web-task',digest:web.digest(msg),expires:Date.now()+160000});
    const policy=require('./approval-policy.cjs').decision('gemini.egolite.dispatch',{duplicate:false,uncertainDelivery:false,accountMismatch:false});
    ensure(policy.decision==='allow',policy.reason);
    check();progress('submitting',a.job);
    try{await windowAction(dir,'send',signal)}
    catch(e){if(!fs.existsSync(p.join(dir,'attempt.json')))throw e}
    check();({attempt}=original(dir,role));
   }
   progress('retrieving',a.job,attempt.model);
   const pinDocument=id=>{
    const documentHash=web.digest(id);
    // Older interrupted orders may have a receipt but no separate source marker.
    if(previous)for(const key of ['drive-source','drive-receipt']){
     if(!fs.existsSync(p.join(previous,key+'.json')))continue;
     const prior=read(previous,key);
     ensure(prior.job===a.job&&prior.documentHash===documentHash,'恢复时文档发生替换，请复核原件。');
    }
    web.put(dir,'drive-source',{job:a.job,documentHash});
   };
   const result=await drive.receive({reader,a,attempt,check,signal,pattern,pinDocument});
   check();
   web.put(dir,'drive-receipt',{job:a.job,owner:driveLabel,...result});
   let cleanup='original';
   if(!readOnly){
    try{const r=await windowAction(dir,'finish',signal);cleanup=r.closed?'closed':'not-owned'}
    catch{cleanup='check-window'}
   }
   progress('driveReady',a.job,attempt.model);
   return {text:result.text,webReceipt:{job:a.job,operator:provider.node,drive:driveLabel,revision:result.revision,sha256:result.sha,mode:attempt.model,recovered:readOnly,cleanup}};
  };
  return await (readOnly?execute():queue('ego_surface',signal,execute));
 }finally{reader.close()}
}
async function preflightProfiles({slots=[1,2,3,4],checkFlow=false,checkFlowMusic=false,signal}={}){
 const os=require('node:os');
 available();
 const cleanSlots=Array.from(new Set(slots.filter(n=>[1,2,3,4].includes(n))));
 ensure(cleanSlots.length>0,'请指定 1 至 4 号 Gemini 槽位。');
 const dir=fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'ts-ego-pre-'));
 try{
  web.put(dir,'preflight-request',{slots:cleanSlots,checkFlow:!!checkFlow,checkFlowMusic:!!checkFlowMusic});
  return await windowAction(dir,'preflight',signal);
 }finally{
  try{fs.rmSync(dir,{recursive:true,force:true})}catch{}
 }
}
module.exports={run,original,available,preflightProfiles};
