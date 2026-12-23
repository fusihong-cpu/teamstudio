'use strict';
// Run deliberately from a local Windows terminal, never via MCP. This bootstrap
// only authorizes a single matching Gmail account. No mail, document, or test call.
const cp=require('node:child_process'),fs=require('node:fs'),p=require('node:path'),http=require('node:http');
const {randomBytes,createHash,timingSafeEqual}=require('node:crypto');
const acct=require('./google-account');
const slots={A:1,X:2,Y:3,E:4};
function check(v){if(!v)throw Error('invalid')}
function readClient(file){
 check(p.isAbsolute(file)&&/^[a-z]:\\/i.test(file));
 const st=fs.lstatSync(file);
 check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<32768);
 const src=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')).installed;
 check(/^[0-9]+-[\w-]+\.apps\.googleusercontent\.com$/.test(src?.client_id)&&typeof src.client_secret==='string'&&src.client_secret.length>8);
 return {client_id:src.client_id,client_secret:src.client_secret};
}
function authorizationLink(client,redirect,state,verifier){
 const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 u.search=new URLSearchParams({client_id:client.client_id,redirect_uri:redirect,state,
   scope:acct.scopes.join(' '),response_type:'code',access_type:'offline',prompt:'select_account consent',
   code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
 return u.href;
}
function openBrowser(url){
 const exe=p.join(process.env.SystemRoot,'System32/rundll32.exe');
 const child=cp.spawn(exe,['url.dll,FileProtocolHandler',url],{stdio:'ignore',windowsHide:true,shell:false});
 return new Promise((resolve,reject)=>{
  child.once('error',reject);child.once('exit',n=>n===0?resolve():reject(Error('browser unavailable')));
 });
}
async function connect(slot,client){
 acct.binding(slot);
 if(acct.exists(slot))throw new acct.AccountError('本机已经保留了此账号的授权，未覆盖。');
 const state=randomBytes(32).toString('hex'),verifier=randomBytes(48).toString('base64url');
 const controller=new AbortController(),{signal}=controller;
 const timer=setTimeout(()=>controller.abort(),240000);
 let take,deny;
 const code=new Promise((resolve,reject)=>{take=resolve;deny=reject});
 code.catch(()=>{});
 const server=http.createServer({maxHeaderSize:8192,requestTimeout:7000,headersTimeout:5000});
 const finish=(res,status,text)=>{res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'text/plain;charset=utf-8',
  'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'",'Connection':'close'});res.end(text)};
 let host,done=false;
 server.on('request',(req,res)=>{
  try{
   check(!done&&host&&req.method==='GET'&&req.headers.host===host&&req.socket.remoteAddress==='127.0.0.1'&&req.url.startsWith('/?')&&req.url.length<8000);
   const u=new URL(req.url,'http://'+host),given=u.searchParams.get('state');
   check(given&&/^[a-f0-9]{64}$/.test(given)&&timingSafeEqual(Buffer.from(given),Buffer.from(state)));
   done=true;
   if(u.searchParams.get('error')||!u.searchParams.get('code')){
    finish(res,400,'授权未完成，请关闭本页。');deny(Error('no consent'));return;
   }
   finish(res,200,'已收到授权响应。请回到本机终端查看账号核对结果。可以关闭此页。');
   take(u.searchParams.get('code'));
  }catch{finish(res,400,'本次请求无效。')}
 });
 try{
  signal.addEventListener('abort',()=>deny(Error('timeout')),{once:true});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  host='127.0.0.1:'+server.address().port;
  const redirect='http://'+host+'/';
  await openBrowser(authorizationLink(client,redirect,state,verifier));
  await acct.enroll(slot,client,await code,verifier,redirect,signal);
 }finally{clearTimeout(timer);server.close();server.closeAllConnections?.()}
}
async function main(args){
 if(args.length===1&&args[0]==='--status'){
  for(const [label,i] of Object.entries(slots))console.log(label,acct.exists(i)?'有本机授权文件，未在线验证':'未连接');
  return;
 }
 if(args.length!==2||!Object.hasOwn(slots,args[0])){
  console.log('只读检查：node connect-google.cjs --status\n单个账号：node connect-google.cjs X "本机 OAuth 桌面应用 JSON 的绝对路径"');process.exitCode=2;return;
 }
 check(process.platform==='win32');
 const label=args[0],slot=slots[label];
 console.log('请在原厂页面选择已登记的 '+label+' 账号。此次连接不会发信或创建文档，错误账号不会绑定。');
 await connect(slot,readClient(args[1]));
 check(acct.exists(slot));
 console.log('已加密保存 '+label+' 的本机授权。请在工作室的运行面板核对派单数量。');
}
module.exports={authorizationLink,readClient};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
 console.error(e instanceof acct.AccountError?e.message:'授权已取消、超时或配置不符，未启动任务。请核对桌面应用 OAuth 配置和浏览器。');
 process.exitCode=1;
});
