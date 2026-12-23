'use strict';
// Gmail send-only and files created by this application. No mailbox read, cookies
// or browser-driver access. The desktop OAuth bootstrap runs outside the MCP host.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const scopes=['openid','https://www.googleapis.com/auth/userinfo.email','https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/drive.file'];
const issuer='https://oauth2.googleapis.com/token';
const userInfo='https://openidconnect.googleapis.com/v1/userinfo';
const base=()=>p.join(process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA,'TeamStudioLocal');
class AccountError extends Error{}
const fail=msg=>{throw new AccountError(msg)};
function safeRead(file){
 const st=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!st||!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<2||st.size>65536)fail('未找到安全的账号绑定。');
 return fs.readFileSync(file,'utf8');
}
const SLOTS=[1,2,3,4];
const PROFILES=Object.freeze({1:'Profile 1',2:'Profile 2',3:'Profile 3',4:'Profile 4'});
const validProfile=v=>typeof v==='string'&&/^(?:Default|Profile \d{1,3})$/.test(v);
function files(n){
 if(!SLOTS.includes(n)||fs.lstatSync(base()).isSymbolicLink())fail('请检查 Gemini 网页账号绑定。');
 return {identity:p.join(base(),'web-'+n+'.json'),grant:p.join(base(),'google-tasks-'+n+'.dpapi')};
}
function binding(n){
 const b=JSON.parse(safeRead(files(n).identity));
 if(b.slot!==n||!validProfile(b.profile)||!/^[a-f0-9]{48}$/.test(b.salt)||!/^[a-f0-9]{64}$/.test(b.digest))fail('网页账号登记不完整。');
 return b;
}
function exists(n){
 try{binding(n);const s=safeRead(files(n).grant);return s.length>100&&/^[A-Za-z0-9+/]+=*$/.test(s)}catch{return false}
}
function vault(verb,data,n){
 if(process.platform!=='win32'||!['Protect','Unprotect'].includes(verb)||!SLOTS.includes(n))fail('需使用本机 Windows 账号。');
 const exe=p.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const script="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+
  "$v=[Convert]::FromBase64String([Console]::In.ReadToEnd());$e=[Text.Encoding]::UTF8.GetBytes('TeamStudio-Gemini-"+n+"');"+
  "$r=[Security.Cryptography.ProtectedData]::"+verb+"($v,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);"+
  "[Console]::Out.Write([Convert]::ToBase64String($r))";
 const q=cp.spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
   {input:data.toString('base64'),encoding:'ascii',windowsHide:true,shell:false,timeout:12000,maxBuffer:131072});
 if(q.status!==0||!q.stdout?.trim()||!/^[A-Za-z0-9+/]+=*$/.test(q.stdout.trim()))fail('本机 Windows 加密存储不可用，请核对用户身份。');
 return Buffer.from(q.stdout.trim(),'base64');
}
function checkScopes(s){
 const scope=new Set(String(s||'').split(' ').filter(Boolean).map(v=>v==='email'?scopes[1]:v));
 if(scope.size!==scopes.length||!scopes.every(v=>scope.has(v)))fail('授权范围与本机要求不符，已停止。');
}
async function oauth(form,signal){
 try{
  const res=await fetch(issuer,{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(18000)]),
   headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(form)});
  if(!res.ok)fail('Google 登录已失效或权限不足，请重新连接。');
  const data=await res.json();
  if(!data.access_token||data.token_type!=='Bearer')fail('Google 没有返回授权。');
  checkScopes(data.scope);
  return data;
 }catch(e){if(e instanceof AccountError)throw e;fail('Google 授权连接未完成。')}
}
async function confirm(n,token,signal){
 const b=binding(n);
 let profile;
 try{
  const req=await fetch(userInfo,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),headers:{Authorization:'Bearer '+token}});
  if(!req.ok)throw Error();
  profile=await req.json();
 }catch{fail('无法核对 Google 账号。')}
 const mail=String(profile.email||'').trim().toLowerCase();
 if(!profile.sub||profile.email_verified!==true||!/@(?:gmail|googlemail)\.com$/.test(mail)||
  crypto.createHash('sha256').update(b.salt+mail).digest('hex')!==b.digest)fail('Google 登录与所选网页账号不一致，未发信。');
 return {sub:profile.sub,mail};
}
async function enroll(n,client,code,verifier,redirect,signal){
 const f=files(n).grant;
 if(fs.existsSync(f))fail('本机已有此账号授权，不覆盖原件。');
 const data=await oauth({...client,code,code_verifier:verifier,redirect_uri:redirect,grant_type:'authorization_code'},signal);
 if(!data.refresh_token)fail('缺少离线授权，未写入。');
 const {sub}=await confirm(n,data.access_token,signal);
 const protectedValue=vault('Protect',Buffer.from(JSON.stringify({slot:n,sub,client,refresh:data.refresh_token})),n);
 if(!vault('Unprotect',protectedValue,n).length)fail('加密存储校验失败。');
 fs.writeFileSync(f,protectedValue.toString('base64'),{flag:'wx',mode:0o600});
}
async function session(n,signal){
 if(!exists(n))fail('该网页账号尚未完成本机 Gmail 和文档授权。');
 try{
  const sealed=Buffer.from(safeRead(files(n).grant),'base64');
  const v=JSON.parse(vault('Unprotect',sealed,n).toString('utf8'));
  if(v.slot!==n||!v.client?.client_id||!v.client.client_secret||!v.refresh||!v.sub)fail('本机登录无效。');
  const t=await oauth({client_id:v.client.client_id,client_secret:v.client.client_secret,refresh_token:v.refresh,grant_type:'refresh_token'},signal);
  const u=await confirm(n,t.access_token,signal);
  if(v.sub!==u.sub)fail('网页账号发生变更，未发信。');
  return {token:t.access_token,mail:u.mail};
 }catch(e){if(e instanceof AccountError)throw e;fail('无法打开本机 Google 授权。')}
}
module.exports={exists,session,enroll,binding,scopes,AccountError,vault};
