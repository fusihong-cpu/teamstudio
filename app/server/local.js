'use strict';

// Isolated, loopback-only UI for the same tools that the desktop MCP host calls.
require('./storage-root.cjs').bootstrapPosixEnv();
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { spawn } = require('node:child_process');
const { call,readStudio,credentialText } = require('./index.js');

const random = () => randomBytes(32).toString('hex');
const route = '/studio/' + random();
const nonce = random();
const maxBytes = 1024 * 1024 + 4096;
const test = process.env.STUDIO_TEST_NO_OPEN === '1';
const desktop=process.env.TEAMSTUDIO_DESKTOP==='1';
const ownerPanel=desktop&&process.env.TEAMSTUDIO_WORKER!=='1';
const dispatch=ownerPanel?require('./dispatch').create(readStudio,credentialText):null;
const localReview=ownerPanel?require('./dot-review').serve():null;
const scheduler=ownerPanel?require('./schedule').create({automatic:true}):null;
const rooms=ownerPanel?require('./rooms').create():null;
const quotaPanel=desktop&&process.env.TEAMSTUDIO_QUOTA==='win18';
const readQuota=quotaPanel?require('./quota-view').fromDesktop({
  enabled:!test&&!process.env.STUDIO_STORAGE_ROOT&&process.platform==='win32',
  input:process.stdin,output:process.stdout,appData:process.env.APPDATA
}):null;
let lastUse=Date.now();
const source=fs.readFileSync(path.join(__dirname,'studio.html'),'utf8');
// The standalone document may omit the optional head tag.
const headed=/<head\b/i.test(source)?source:source.replace(/<html\b[^>]*>/i,'$&<head>');
const html=headed.replace(/connect-src\s+'none'/gi,"connect-src 'self'")
  .replace(/<head\b[^>]*>/i,tag=>tag+'<script>window.__studioNonce="'+nonce+'";'+(quotaPanel?'window.__studioQuota=true;':'')+(dispatch?'window.__studioDispatch=true;':'')+(localReview?'window.__studioReview=true;':'')+(scheduler?'window.__studioSchedule=true;':'')+(rooms?'window.__studioRooms=true;':'')+'</script>');
let host;
const error = (text) => ({isError:true,content:[{type:'text',text}]});
function handle(req, res) {
  const answer = (code, data) => {
    res.writeHead(code, {
      'Content-Type': data === html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer', 'X-Frame-Options':'DENY',
      'Cross-Origin-Resource-Policy':'same-origin', 'Cross-Origin-Opener-Policy':'same-origin',
      'Content-Security-Policy':"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      ...(code>=400?{'Connection':'close'}:{})
    });
    res.end(data === html ? html : JSON.stringify(data));
  };
  const reject = () => answer(403, error('拒绝非本机控制台请求。'));
  const h=req.headers, origin='http://'+host;
  if (req.socket.remoteAddress !== '127.0.0.1' || h.host!==host ||
      (h.origin!==undefined && h.origin!==origin) ||
      (h['sec-fetch-site'] && !['none','same-origin'].includes(h['sec-fetch-site']))) return reject();
  if (req.method==='GET' && req.url===route) {lastUse=Date.now();return answer(200,html)}
  if (req.url!=='/rpc' || req.method!=='POST') return answer(404,error('请求路径无效。'));
  const supplied=h['x-studio-nonce'];
  if (h.origin!==origin || !supplied || !/^[a-f0-9]{64}$/.test(supplied) ||
      !timingSafeEqual(Buffer.from(nonce),Buffer.from(supplied))) return reject();
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type']||'') || h['content-encoding'])
    return answer(415,error('仅接受 JSON 请求。'));
  const tooLarge=()=>answer(413,error('请求过大，请缩减内容。'));
  if (Number(h['content-length'])>maxBytes) return tooLarge();
  let length=0;
  const chunks=[];
  req.on('data', chunk => {
    if(res.writableEnded)return;
    length+=chunk.length;
    if(length>maxBytes)return tooLarge();
    chunks.push(chunk);
  });
  req.on('error',()=>res.destroy());
  req.on('end',async()=>{
    if(res.writableEnded||res.destroyed)return;
    let input;
    try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}
    catch{return answer(400,error('请检查 JSON 格式。'))}
    if(!input || typeof input.name!=='string' || !/^[a-z_]{1,64}$/.test(input.name) ||
       !input.arguments || typeof input.arguments!=='object' || Array.isArray(input.arguments) ||
       Object.keys(input).length!==2) return answer(400,error('请检查工具名称和参数。'));
    lastUse=Date.now();
    // Not an MCP tool. This path is available only to the nonce-protected
    // desktop document and accepts no user-supplied identity or file path.
    if(input.name==='quota_view'){
      if(!readQuota||Object.keys(input.arguments).length)return reject();
      try{return answer(200,{structuredContent:await readQuota()})}
      catch{return answer(500,error('暂未读到额度摘要。'))}
    }
    if(input.name==='workflow_dispatch'){
      if(!dispatch)return reject();
      try{return answer(200,{structuredContent:await dispatch.panel(input.arguments)})}
      catch(e){return answer(200,error(e instanceof require('./dispatch').DispatchError?e.message:
        '尚未收到有效的执行回执。请核对运行台，勿重复提交。'))}
    }
    if(input.name==='dot_review'){
      if(!localReview)return reject();
      try{return answer(200,{structuredContent:localReview.panel(input.arguments)})}
      catch{return answer(200,error('未打开交接。请核对本机登记与原单版本、有效期或已有交接。没有派发任务。'))}
    }
    if(input.name==='schedule'){
      if(!scheduler)return reject();
      try{return answer(200,{structuredContent:await scheduler.panel(input.arguments)})}
      catch(e){return answer(200,error(e instanceof require('./schedule').ScheduleError?e.message:'未能核实定时状态，请刷新本机记录。'))}
    }
    if(input.name==='rooms'){
      if(!rooms)return reject();
      try{return answer(200,{structuredContent:await rooms.panel(input.arguments)})}
      catch(e){return answer(200,error(e instanceof require('./rooms').RoomError?e.message:'此次操作未能确认。请刷新记录，核对本机连接和模型，不要重复提交。'))}
    }
    try{ answer(200,await call({name:input.name,arguments:input.arguments},true)); }
    catch{ if(!res.headersSent)answer(500,error('本机服务未能处理请求。')); }
  });
}
const server=http.createServer({maxHeaderSize:8192,headersTimeout:8000,requestTimeout:20000},handle);
// Closing the listener never aborts a job. Active runner handles keep Node alive.
if(!desktop)setInterval(()=>{if(Date.now()-lastUse>60*60*1000)server.close()},60000).unref();
else{
  // The desktop owns only this loopback listener. On exit existing jobs can
  // still finish and be read from any other instance.
  const end=()=>{dispatch?.close();rooms?.close();scheduler?.close();localReview?.close();server.close();server.closeIdleConnections();process.stdin.pause()};
  process.stdin.once('end',end).once('error',end).resume();
}
server.on('error',()=>{console.error('团队工作室无法监听本机端口。');process.exitCode=1});
server.listen(0,'127.0.0.1',()=>{
  host='127.0.0.1:'+server.address().port;
  const url='http://'+host+route;
  if(test||desktop){process.stdout.write(url+'\n');return}
  if(process.platform!=='win32'){
    process.stdout.write(url+'\n');
    const cmd=process.platform==='darwin'?'open':'xdg-open';
    const app=spawn(cmd,[url],{shell:false,stdio:'ignore'});
    app.once('error',()=>{});
    return;
  }
  const opener=path.join(process.env.SystemRoot||'C:\\Windows','System32','rundll32.exe');
  const app=spawn(opener,['url.dll,FileProtocolHandler',url],{shell:false,stdio:'ignore',windowsHide:true});
  function failed(){console.error('无法打开本机浏览器，请检查默认浏览器设置。');server.close();process.exitCode=1}
  app.once('error',failed);
  app.once('exit',code=>{if(code!==0)failed()});
});
for (const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>{rooms?.close();scheduler?.close();localReview?.close();server.close()});
