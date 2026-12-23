'use strict';
// Automatic approval policy for TeamStudio's own known operations.
// It never clicks OS/security consent dialogs and never approves credentials,
// destructive host changes, publishing, deployment, or unknown tools.
const safeSet=new Set([
 'teamstudio.read','teamstudio.write','teamstudio.queue','teamstudio.recover',
 'drive.private.enqueue','drive.private.poll','drive.private.verify',
 'muse.bot.dispatch','muse.bot.poll','muse.bot.collect',
 'dsh.single.text','dsh.team.text','dsh.team.write','antigravity.account.run','gemini.egolite.dispatch'
]);
const hardSet=new Set([
 'credentials','account.login','external.publish','deployment','host.install',
 'file.delete','project.overwrite','permission.escalation','unknown'
]);
function readOnlySet(backing){
 return Object.freeze({
  get size(){return backing.size},
  has:v=>backing.has(v),
  values:()=>backing.values(),
  keys:()=>backing.keys(),
  entries:()=>backing.entries(),
  forEach(fn,thisArg){backing.forEach((v,k)=>fn.call(thisArg,v,k,this))},
  [Symbol.iterator]:()=>backing.values()
 });
}
const safe=readOnlySet(safeSet),hard=readOnlySet(hardSet);
function decision(action,meta={}){
 if(typeof action!=='string'||hardSet.has(action)||!safeSet.has(action))
   return {decision:'ask',reason:'操作超出 TeamStudio 自动审批范围。',action};
 if(meta!==undefined&&(meta===null||typeof meta!=='object'||Array.isArray(meta)))
   return {decision:'ask',reason:'审批元数据无效。',action};
 const m=meta||{};
 if(m.pathTraversal||m.symlink||m.hardlink||m.uncertainDelivery||m.duplicate||m.accountMismatch||m.unauthorizedWrite)
   return {decision:'ask',reason:'检测到路径、身份、写入越权或交付不确定性。',action};
 if(action==='dsh.single.text'&&m.singleUseGrant!==true)
   return {decision:'ask',reason:'外部付费调用需逐单确认。',action};
 if(action==='dsh.team.text'&&m.teamApproved!==true)
   return {decision:'ask',reason:'团队中转调用需经用户确认后执行。',action};
 if(action==='dsh.team.write'&&(m.teamApproved!==true||m.workspaceWrite!==true||m.authorizedWorkspace!==true))
   return {decision:'ask',reason:'中转工作区写入需经团队授权与安全工作目录校验。',action};
 if(m.externalPaid&&!['dsh.single.text','dsh.team.text','dsh.team.write'].includes(action))
   return {decision:'ask',reason:'外部付费调用需逐单确认。',action};
 return {decision:'allow',reason:'已匹配 TeamStudio 受控操作白名单。',action};
}
module.exports={decision,safe,hard};
