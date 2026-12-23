'use strict';
// Use only official Codex App Server discovery + three read calls on the
// account already linked by the owner. No turn, model, OAuth grant or browser.
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process');
const {createInterface}=require('node:readline'),{setTimeout:sleep}=require('node:timers/promises');
const web=require('./web-director');
const mime='application/vnd.google-apps.document';
function ensure(ok,msg){if(!ok)throw Error(msg)}
function owns(email,binding){
 return typeof email==='string'&&web.digest(binding.salt+email.trim().toLowerCase())===binding.digest;
}
function choose(s,binding){
 const entries=s?.tools?.['google_drive.search']?._meta?.link_accounts;
 if(Array.isArray(entries)){
  const possible=entries.filter(a=>owns(a?.profile_email,binding)&&/^link_[a-zA-Z0-9_-]{6,120}$/.test(a.link_id));
  ensure(possible.length===1,'Codex 缺少指定 Drive 的唯一连接，已停止。');
  return possible[0].link_id;
 }
 const search=s?.tools?.['google_drive.search'],profile=s?.tools?.['google_drive.get_profile'];
 const hasLinkParam=!!search?.inputSchema?.properties?.link_id;
 ensure(search&&profile&&!hasLinkParam,'Codex 缺少指定 Drive 的唯一连接，已停止。');
 return '';
}
function eligible(a){
 ensure(a&&[1,2,3,4].includes(a.slot)&&typeof a.job==='string'&&/^TS[AXYE]-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(a.job)&&a.job[2]==='AXYE'[a.slot-1]&&a.title==='TeamStudio '+a.job&&/^[0-9a-f]{16}$/.test(a.proof),'回执编号不符合派单记录。');
}
function ops(rpc,threadId,link,binding){
 const read=async(name,fields)=>{
  ensure(['search','get_file_metadata','get_document_text'].includes(name),'回执只允许读取。');
  const args=link?{...fields,link_id:link}:{...fields};
  const out=await rpc('mcpServer/tool/call',{threadId,server:'codex_apps',tool:'google_drive.'+name,arguments:args});
  ensure(out?.isError!==true&&out?.structuredContent,'Drive 未能读取指定回执，请核对连接。');
  return out.structuredContent;
 };
 async function find(a){
  eligible(a);
  const data=await read('search',{special_filter_query_str:"name = '"+a.title+"' and trashed = false and mimeType = '"+mime+"'",topn:3});
  const hits=data.results;
  ensure(Array.isArray(hits)&&hits.length<=1&&!data.next_page_token,'存在重复回执，停止转交。');
  if(!hits.length)return null;
  const h=hits[0];
  ensure(h?.title===a.title&&!h.trashed&&h.shared===false&&h.mime_type===mime&&/^[a-zA-Z0-9_-]{12,150}$/.test(h.id),'回执搜索结果不匹配或已共享。');
  return h.id;
 }
 async function review(a,id,attempt,pattern){
  eligible(a);
  ensure(typeof id==='string'&&/^[a-zA-Z0-9_-]{12,150}$/.test(id)&&attempt?.job===a.job&&attempt.count===1&&Number.isFinite(Date.parse(attempt.at)),'任务发出记录缺失。');
  async function metadata(){
   const m=await read('get_file_metadata',{fileId:id,fields:'id,name,mimeType,shared,permissions(type,role,emailAddress),createdTime,modifiedTime,trashed'});
   ensure(m.id===id&&!m.trashed&&m.title===a.title&&m.mime_type===mime&&m.shared===false&&m.permissions?.length===1&&m.permissions[0].type==='user'&&m.permissions[0].role==='owner'&&owns(m.permissions[0].emailAddress,binding),'回执权限、所有者或名称变化，停止读取。');
   ensure(Date.parse(m.created_time)>=Date.parse(attempt.at)-120000&&Date.parse(m.modified_time)>=Date.parse(attempt.at)-120000,'回执早于本次派单。');
   return m;
  }
  const first=await metadata();
  const body=await read('get_document_text',{document_id:id});
  ensure(body?.documentId===id&&Array.isArray(body.paragraphs),'回执原件不匹配。');
  const raw=body.paragraphs.map(e=>e?.text||'').join('\n').trim();
  if(!raw||!raw.endsWith('}'))return null;
  const text=web.parse(raw,a,pattern);
  const second=await metadata();
  if(first.modified_time!==second.modified_time)return null;
  return {text,sha:web.digest(text),revision:second.modified_time,created:second.created_time,documentHash:web.digest(id)};
 }
 return {find,review};
}
async function open({cwd,signal,drive=2}){
 const binding=require('./google-account').binding(drive);
 const {exe,env}=require('./runners').codexDrive();
 ensure(fs.existsSync(exe)&&p.isAbsolute(cwd),'本机 Codex 连接器不可用。');
 signal.throwIfAborted();
 const host=cp.spawn(exe,['app-server','--stdio','-c','mcp_servers.node_repl.enabled=false','-c','mcp_servers.drivemcp.enabled=false','-c','mcp_servers.rea.enabled=false'],{env,cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const pending=new Map();
 let closed=false,seq=0;
 const send=packet=>host.stdin.write(JSON.stringify(packet)+'\n');
 const close=()=>{
  if(closed)return;
  closed=true;
  signal.removeEventListener('abort',close);
  for(const [,fn] of pending)fn(null);
  pending.clear();
  host.stdin.end();
  const t=setTimeout(()=>{if(host.exitCode==null)host.kill()},2400);t.unref();
  host.once('exit',()=>clearTimeout(t));
 };
 signal.addEventListener('abort',close,{once:true});
 host.stderr.resume();host.stdin.on('error',close);host.on('error',close);host.once('exit',close);
 const lines=createInterface({input:host.stdout});
 lines.on('line',line=>{
  let m;try{m=JSON.parse(line)}catch{return}
  if(m.method){
   if(m.id!=null)send({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Interactive approval is unavailable'}});
   return;
  }
  const fn=pending.get(m.id);if(fn){pending.delete(m.id);fn(m)}
 });
 const rpc=(method,params)=>{
  signal.throwIfAborted();
  ensure(!closed,'Drive 读取进程已结束。');
  return new Promise((resolve,reject)=>{
   const id=++seq;
   const timer=setTimeout(()=>{pending.delete(id);reject(Error('读取 Drive 超时，请查看原任务，禁止重发。'))},45000);
   pending.set(id,m=>{clearTimeout(timer);if(!m||m.error)reject(Error('Codex 的 Drive 连接未就绪或需要重新授权。'));else resolve(m.result)});
   send({jsonrpc:'2.0',id,method,params});
  });
 };
 try{
  await rpc('initialize',{clientInfo:{name:'team_studio_drive_read',version:'4.2.12'}});
  send({jsonrpc:'2.0',method:'initialized'});
  const {thread}=await rpc('thread/start',{cwd,approvalPolicy:'on-request',sandbox:'read-only',ephemeral:true});
  const {data}=await rpc('mcpServerStatus/list',{threadId:thread.id,serverName:'codex_apps',detail:'toolsAndAuthOnly'});
  const s=data.find(server=>server.name==='codex_apps'),link=choose(s,binding);
  for(const name of ['search','get_file_metadata','get_document_text'])ensure(s.tools['google_drive.'+name],'Drive 缺少回执读取工具。');
  if(!link){
   const prof=await rpc('mcpServer/tool/call',{threadId:thread.id,server:'codex_apps',tool:'google_drive.get_profile',arguments:{}});
   const sc=prof?.structuredContent||{};
   const email=sc.email||sc.emailAddress||sc.user?.emailAddress;
   ensure(prof?.isError!==true&&owns(email,binding),'Codex 的 Drive 连接账号与指定槽位不匹配，已停止。');
  }
  return {...ops(rpc,thread.id,link,binding),close};
 }catch(e){close();throw e}
}
async function receive({reader,a,attempt,check,signal,pattern,pinDocument,wait=sleep,timeout=20*60*1000}){
 const end=Date.now()+timeout;
 let i=0,firstId;
 while(Date.now()<end){
  check();signal.throwIfAborted();
  const id=await reader.find(a);
  if(id){
   // A partial or changing first read still identifies this order's one original.
   ensure(!firstId||id===firstId,'文档发生替换，请复核原件。');
   if(!firstId){check();pinDocument?.(id);firstId=id}
   const item=await reader.review(a,id,attempt,pattern);
   if(item){
    await wait(1200,undefined,{signal});check();
    ensure(await reader.find(a)===id,'文档发生替换或重名，请复核原件。');
    const again=await reader.review(a,id,attempt,pattern);
    if(again&&again.sha===item.sha&&again.revision===item.revision){check();return again}
   }
  }
  await wait(Math.min(40000,7500+5000*i++),undefined,{signal});
 }
 throw Error('未在二十分钟内取得唯一私有回执。请核对原单，未重发。');
}
module.exports={open,receive,ops,eligible,choose};
