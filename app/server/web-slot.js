'use strict';
// Only manage one user-requested local BitBrowser window. No automated web chat.
const fs=require('node:fs'),path=require('node:path'),jobs=require('./jobs');
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const requireSlot=(ok,message)=>{if(!ok)throw Object.assign(Error(message),{code:'SLOT'})};
function pendingRole(job,folder,ticket){
 const r=job.stages.flatMap(s=>s.roles).find(r=>r.status==='running'&&r.handoff?.id===ticket&&r.handoff?.channel===r.node);
 const age=Date.now()-Date.parse(r?.startedAt);
 if(!job.project&&job.status==='running'&&r&&age>=0&&age<3600000&&
  !fs.existsSync(path.join(folder,'cancel'))&&!fs.existsSync(path.join(folder,ticket+'.answer')))return r;
}
async function handle({id,ticket,action}){
 requireSlot(typeof id==='string'&&UUID.test(id)&&typeof ticket==='string'&&UUID.test(ticket)&&['state','open','close'].includes(action),'仅支持查看状态或管理 Muse 专窗。');
 const dir=path.join(process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA,'TeamStudioLocal');
 const folder=path.join(dir,'jobs',id),role=pendingRole(jobs.jobStatus({id}),folder,ticket);
 requireSlot(role,'岗位已关闭或票据不属于本次运行。');
 if(/^gemini_web[1-4]$/.test(role.node)){
   requireSlot(action==='state','该岗位不允许浏览器自动操作。');
   const former=fs.existsSync(path.join(folder,ticket+'.web.json'));
   return {status:former?'unknown':'idle',owned:false,message:former?'请核对原会话，避免重复发送。':'网页手动交接。自动通道请在岗位选择 Gemini Tasks。'};
 }
 requireSlot(/^muse_web[1-7]$/.test(role.node),'该岗位尚未绑定对应网页。');
 const stillPending=()=>pendingRole(jobs.jobStatus({id}),folder,ticket)?.node===role.node;
 try{return await require('./bit-window').control({id,ticket,action,slot:Number(role.node.slice(-1)),dir,stillPending})}
 catch(e){requireSlot(false,/^[\u4e00-\u9fa5，。、；：！？“”\s0-9A-Za-z-]{1,110}$/u.test(e?.message||'')&&/[\u4e00-\u9fa5]/u.test(e.message)?e.message:'比特浏览器操作未确认，请核对本机客户端、环境和窗口状态。')}
}
module.exports={handle};
