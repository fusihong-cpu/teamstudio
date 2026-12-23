'use strict';
// DeepSeek Harness is the transport. The caller owns the single-use grant.
// A fresh private profile knows one provider and one model. No user profile,
// shell, model discovery, resume, MCP, interactive login or direct HTTP fallback.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const cp=require('node:child_process');
const {createHash}=require('node:crypto');
const guard=path.join(__dirname,'dsh-guard.cjs');
const wsGuard=path.join(__dirname,'dsh-workspace-guard.cjs');
const sha=s=>createHash('sha256').update(s).digest('hex');
const accepted=/^[a-z0-9][a-z0-9_.:-]{0,89}$/i;
const samePath=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.isAbsolute(a)&&path.isAbsolute(b)&&path.relative(a,b)==='';
const GUARD_CODES=new Set([
 'DSH_PREFLIGHT','DSH_NETWORK_UNKNOWN','DSH_HTTP_STATUS','DSH_SSE_INCOMPLETE',
 'DSH_SSE_INVALID','DSH_MODEL_MISMATCH','DSH_REDACTED','DSH_EXIT'
]);
const ALL_CODES=new Set([
 ...GUARD_CODES,'DSH_TIMEOUT','DSH_OUTPUT_INVALID','DSH_CLEANUP_BUSY','DSH_ABORTED','DSH_UNKNOWN'
]);
const diagnostics=new WeakMap();
const TIMEOUT_TAG=Symbol('dsh.timeout');
const OUTPUT_TAG=Symbol('dsh.output');
function normalizeDiagnostic(d){
 if(!d||typeof d!=='object'||Array.isArray(d))return null;
 if(typeof d.code!=='string'||!ALL_CODES.has(d.code))return null;
 if(!Number.isInteger(d.attempts)||d.attempts<0||d.attempts>9)return null;
 if(d.httpStatus!==null&&(!Number.isInteger(d.httpStatus)||d.httpStatus<100||d.httpStatus>599))return null;
 if(!Number.isInteger(d.frames)||d.frames<0||d.frames>65535)return null;
 return Object.freeze({code:d.code,attempts:d.attempts,httpStatus:d.httpStatus,frames:d.frames});
}
function formatDiagnostic(d){
 const s=d.httpStatus===null?'':`，HTTP ${d.httpStatus}`;
 const f=d.frames>0?`，帧数 ${d.frames}`:'';
 const a=`已发请求 ${d.attempts}`;
 switch(d.code){
  case 'DSH_PREFLIGHT': return `DSH 本地预检未通过（DSH_PREFLIGHT，${a}）。请核对原单，未重发。`;
  case 'DSH_NETWORK_UNKNOWN': return `DSH 网络连接异常（DSH_NETWORK_UNKNOWN，${a}）。请核对原单，未重发。`;
  case 'DSH_HTTP_STATUS': return `DSH 上游状态异常（DSH_HTTP_STATUS，${a}${s}）。请核对原单，未重发。`;
  case 'DSH_SSE_INCOMPLETE': return `DSH 流式回件不完整（DSH_SSE_INCOMPLETE，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_SSE_INVALID': return `DSH 流式回件格式未通过核验（DSH_SSE_INVALID，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_MODEL_MISMATCH': return `DSH 返回模型与授权不一致（DSH_MODEL_MISMATCH，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_REDACTED': return `DSH 回件触发敏感信息拦截（DSH_REDACTED，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_TIMEOUT': return `DSH 执行超时（DSH_TIMEOUT，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_OUTPUT_INVALID': return `DSH 输出核验未通过（DSH_OUTPUT_INVALID，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_EXIT': return `DSH 进程异常退出（DSH_EXIT，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_CLEANUP_BUSY': return `DSH 隔离目录暂被占用，已停止（DSH_CLEANUP_BUSY，${a}${s}${f}）。请核对原单，未重发。`;
  case 'DSH_ABORTED': return `DSH 中转已取消（DSH_ABORTED，${a}${s}${f}）。请核对原单，未重发。`;
  default: return 'DSH 未确认本次中转完成（DSH_UNKNOWN）。请核对原单，未重发。';
 }
}
function makeFailure(raw,aborted=false){
 const diag=normalizeDiagnostic(raw)||Object.freeze({code:aborted?'DSH_ABORTED':'DSH_UNKNOWN',attempts:0,httpStatus:null,frames:0});
 const err=new Error(formatDiagnostic(diag));
 if(aborted||diag.code==='DSH_ABORTED')err.name='AbortError';
 err.dshCode=diag.code;
 err.dshDiagnostic=diag;
 diagnostics.set(err,diag);
 return err;
}
function publicFailure(e){
 if(e&&typeof e==='object'&&diagnostics.has(e))return makeFailure(diagnostics.get(e),e.name==='AbortError');
 if(e?.name==='AbortError')return makeFailure({code:'DSH_ABORTED',attempts:0,httpStatus:null,frames:0},true);
 return makeFailure({code:'DSH_UNKNOWN',attempts:0,httpStatus:null,frames:0},false);
}
const failure=()=>new Error('DSH 未返回完整、匹配的单次模型回件。请核对原单，未重发。');
const check=v=>{if(!v)throw failure()};
const disabled=[
 'subagent','agent-team','subagent-spawn-in-process','subagent-fork-in-process','workflow-ptc',
 'plugin-manager','remote-access','typert-gateway','working-directory','session-title-llm','llm-retry','otel','session-telemetry-otel',
 'agent-instructions','skill-filesystem','goal-round-driver','web-search-deepseek','web-fetch-http',
 'tool-plugin-manager','tool-working-directory','tool-bash','tool-pwsh','tool-jobs',
 'tool-fs','tool-fs-search','tool-skill','tool-agent-team','tool-subagent-control','tool-subagent',
 'tool-subagent-fork','tool-workflow','tool-todo','tool-goal','tool-web','llm-deepseek','llm-deepseek-account'
];
function profile(endpoint,model,responses,maxOutputTokens=256){
 const ctxWin=maxOutputTokens>256?131072:32768;
 const route={api:responses?'openai-responses':'openai-completions',baseURL:endpoint,apiKeyEnv:'TEAMSTUDIO_DSH_KEY',
  models:[{id:model,name:model,contextWindow:ctxWin,maxTokens:maxOutputTokens}],defaultMaxTokens:maxOutputTokens,
  retryPolicy:{mode:'normal',maxRetries:0},
  compat:responses?{supportsMaxOutputTokens:true}:{maxTokensField:'max_tokens',supportsDeveloperRole:false,supportsStore:false}};
 return JSON.stringify([
   ...disabled.map(id=>({id,disabled:true})),
   {id:'agent-default-model',config:{provider:'teamstudio-relay',model}},
   {id:'llm-pi-ai',config:{providers:{'teamstudio-relay':route}}},
   {id:'system-prompt',config:{includeHarnessIdentity:true,includeRuntimeContext:false,
    personaPrefix:'Only answer the supplied text task. No tools, files or external actions.'}}
 ]);
}
function checkedFile(file){
 const s=fs.lstatSync(file);
 check(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&samePath(fs.realpathSync.native(file),file));
 return file;
}
function readDiagnostic(dir){
 if(!dir)return null;
 const file=path.join(dir,'diagnostic.ndjson');
 try{
  if(!fs.existsSync(file))return null;
  checkedFile(file);
  const st=fs.statSync(file);
  if(!st.size||st.size>4096)return null;
  const lines=fs.readFileSync(file,'utf8').split(/\r?\n/);
  for(let i=lines.length-1;i>=0;i--){
   const line=lines[i].trim();
   if(!line)continue;
   let row;
   try{row=JSON.parse(line)}catch{continue}
   if(!row||typeof row!=='object'||Array.isArray(row))continue;
   if(typeof row.code!=='string'||!GUARD_CODES.has(row.code))continue;
   const diag=normalizeDiagnostic(row);
   if(diag)return diag;
  }
 }catch{}
 return null;
}
function installed(){
 const npm=path.join(process.env.APPDATA,'npm'),root=fs.realpathSync.native(npm);
 const customNpm=String(process.env.TEAMSTUDIO_NPM_PREFIX||'').trim();
 // Never resolve a project-relative executable or accept links inside the installed package.
 check(samePath(root,npm)||(customNpm&&path.isAbsolute(customNpm)&&samePath(root,customNpm)));
 const pkg=path.join(root,'node_modules','@deepseek-ai','dsh');
 const meta=JSON.parse(fs.readFileSync(checkedFile(path.join(pkg,'package.json')),'utf8'));
 check(meta.name==='@deepseek-ai/dsh'&&meta.version==='0.2.2-rc.5'&&meta.bin?.dsh==='lib/bin.js');
 check(process.versions.node.split('.')[0]>=22);
 return checkedFile(path.join(pkg,'lib','bin.js'));
}
function checkedOutput(out,report,model,key,hostname){
 check(report?.ok===true&&report.calls===1&&report.model===model);
 const rows=out.trimEnd().split(/\r?\n/).map(line=>JSON.parse(line));
 const session=rows[0],end=rows.at(-1);
 check(session?.type==='session'&&typeof session.sessionId==='string'&&session.sessionId.length>0);
 check(rows.length>=3&&end?.type==='final'&&end.sessionId===session.sessionId&&end.reason?.kind==='completed'&&!end.truncated);
 check(rows.slice(1,-1).every(r=>r&&['thinking','status','text'].includes(r.type)&&
   (r.sessionId===undefined||r.sessionId===session.sessionId)&&!r.error&&
   (!r.truncated||r.type==='text'||r.type==='thinking')));
 const text=end.text;
 check(typeof text==='string'&&text.trim()&&text.length<=32000&&!text.includes('\0')&&
   !text.includes(key)&&!text.toLowerCase().includes(hostname.toLowerCase())&&sha(text)===report.textHash);
 return {text:text.trim(),model,usage:report.usage};
}
function child({bin,dir,env,signal,prompt,timeoutMs}){
 const args=['--require',checkedFile(guard),bin,'--profile','headless','--patch',path.join(dir,'route.yml'),
    '--json','--permission-mode','read-only','--approval-policy','never','-'];
 return new Promise((resolve,reject)=>{
   const proc=cp.spawn(process.execPath,args,{cwd:path.join(dir,'work'),env,shell:false,windowsHide:true,
      stdio:['pipe','pipe','pipe']});
   const chunks=[];let bytes=0,interrupted=false,timedOut=false,overflow=false,settled=false;
   const finish=(ok,val)=>{
     if(settled)return;
     settled=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);
     ok?resolve(val):reject(val);
   };
   const stop=()=>{interrupted=true;if(proc.exitCode===null)try{proc.kill()}catch{}};
   const onTimeout=()=>{timedOut=true;stop()};
   const timer=setTimeout(onTimeout,timeoutMs);
   signal?.addEventListener('abort',stop,{once:true});
   proc.once('error',()=>{interrupted=true;finish(false,failure())});
   proc.stdin.on('error',stop);
   proc.stdout.on('data',c=>{bytes+=c.length;if(bytes>4194304){overflow=true;return stop()}chunks.push(c)});
   proc.stderr.resume(); // never expose provider diagnostics, local paths or reasoning
   proc.once('close',code=>{
     if(code!==0||interrupted||signal?.aborted){
       const err=failure();
       if(timedOut)err[TIMEOUT_TAG]=true;
       else if(overflow)err[OUTPUT_TAG]=true;
       return finish(false,err);
     }
     try{finish(true,new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}
     catch{const err=failure();err[OUTPUT_TAG]=true;finish(false,err)}
   });
   if(signal?.aborted)return stop();
   proc.stdin.end(prompt,'utf8');
 });
}
async function runDsh({endpoint,key,model,prompt,responses=false,signal,timeoutMs=70000,maxPromptLength=1300,maxOutputTokens=256}){
 let dir,base,stage='preflight',lastDiag=null;
 try{
  signal?.throwIfAborted();
  const url=new URL(endpoint);
  check(url.protocol==='https:'&&url.origin+'/v1'===endpoint&&!url.username&&!url.password&&
    typeof key==='string'&&/^[A-Za-z0-9_.:-]{6,1024}$/.test(key)&&typeof responses==='boolean'&&
    typeof model==='string'&&accepted.test(model)&&
    Number.isInteger(maxPromptLength)&&maxPromptLength>=1&&maxPromptLength<=32000&&
    Number.isInteger(maxOutputTokens)&&maxOutputTokens>=1&&maxOutputTokens<=16384&&
    typeof prompt==='string'&&prompt.trim()&&
    prompt.length<=maxPromptLength&&!prompt.includes('\0')&&!prompt.includes(key)&&Number.isInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=180000);
  const bin=installed();
  base=fs.realpathSync.native(os.tmpdir());
  dir=fs.mkdtempSync(path.join(base,'ts-dsh-'));
  check(samePath(fs.realpathSync.native(dir),dir)&&samePath(path.dirname(dir),base));
  const local=name=>{const file=path.join(dir,name);fs.mkdirSync(file,{mode:0o700});return file};
  const home=local('home'),tmp=local('tmp');local('work');
  const env={};
  for(const k of ['SystemRoot','WINDIR','SystemDrive','ComSpec','OS','PATHEXT','PROCESSOR_ARCHITECTURE'])
   if(process.env[k])env[k]=process.env[k];
  Object.assign(env,{
   HOME:home,USERPROFILE:home,APPDATA:local('roaming'),LOCALAPPDATA:local('local'),DSH_HOME:local('dsh'),
   TEMP:tmp,TMP:tmp,TMPDIR:tmp,DSH_PERMISSION_MODE:'read-only',DSH_TELEMETRY_DISABLED:'1',NO_COLOR:'1',CI:'1',
   PATH:[path.dirname(process.execPath),path.join(env.SystemRoot||'C:\\Windows','System32')].join(path.delimiter),
   TEAMSTUDIO_DSH_KEY:key,TS_DSH_MODEL:model,TS_DSH_HASH:sha(prompt),
   TS_DSH_URL:endpoint+(responses?'/responses':'/chat/completions'),
   ...(maxOutputTokens!==256?{TS_DSH_MAX_TOKENS:String(maxOutputTokens)}:{}),
   ...(maxPromptLength>1300?{TS_DSH_MAX_BODY:String(Math.min(262144,Math.max(65536,maxPromptLength*6)))}:{})
  });
  fs.writeFileSync(path.join(dir,'route.yml'),profile(endpoint,model,responses,maxOutputTokens),{flag:'wx',mode:0o600});
  stage='spawn';
  const out=await child({bin,dir,env,signal,prompt,timeoutMs});
  stage='output';
  const reportFile=checkedFile(path.join(dir,'proof.json'));
  check(fs.statSync(reportFile).size<=2048);
  return checkedOutput(out,JSON.parse(fs.readFileSync(reportFile,'utf8')),model,key,url.hostname);
 }catch(e){
  const observed=readDiagnostic(dir);
  const baseDiag=observed||{code:'DSH_EXIT',attempts:0,httpStatus:null,frames:0};
  if(signal?.aborted){
   lastDiag={...baseDiag,code:'DSH_ABORTED'};
   throw makeFailure(lastDiag,true);
  }
  if(stage==='preflight'){
   lastDiag={code:'DSH_PREFLIGHT',attempts:0,httpStatus:null,frames:0};
  }else if(e?.[TIMEOUT_TAG]){
   lastDiag={...baseDiag,code:'DSH_TIMEOUT'};
  }else if(stage==='output'||e?.[OUTPUT_TAG]){
   lastDiag={...baseDiag,code:'DSH_OUTPUT_INVALID'};
  }else{
   lastDiag=baseDiag;
  }
  throw makeFailure(lastDiag,false);
 }finally{
  if(dir&&fs.existsSync(dir)){
   check(samePath(path.dirname(dir),base)&&/^ts-dsh-[A-Za-z0-9]{6}$/.test(path.basename(dir))&&samePath(fs.realpathSync.native(dir),dir));
   try{fs.rmSync(dir,{recursive:true,force:false,maxRetries:4,retryDelay:120})}
   catch{
    const d=lastDiag||readDiagnostic(dir)||{code:'DSH_CLEANUP_BUSY',attempts:0,httpStatus:null,frames:0};
    throw makeFailure({...d,code:'DSH_CLEANUP_BUSY'},false);
   }
  }
 }
}
const workspaceDisabled=[
 'subagent','agent-team','subagent-spawn-in-process','subagent-fork-in-process','workflow-ptc',
 'plugin-manager','remote-access','typert-gateway','session-title-llm','llm-retry','otel','session-telemetry-otel',
 'agent-instructions','skill-filesystem','goal-round-driver','web-search-deepseek','web-fetch-http',
 'tool-plugin-manager','tool-skill','tool-agent-team','tool-subagent-control','tool-subagent',
 'tool-subagent-fork','tool-workflow','tool-todo','tool-goal','tool-web','llm-deepseek','llm-deepseek-account'
];
function workspaceProfile(endpoint,model,responses,maxOutputTokens=16384){
 const route={api:responses?'openai-responses':'openai-completions',baseURL:endpoint,apiKeyEnv:'TEAMSTUDIO_DSH_KEY',
  models:[{id:model,name:model,contextWindow:131072,maxTokens:maxOutputTokens}],defaultMaxTokens:maxOutputTokens,
  retryPolicy:{mode:'normal',maxRetries:0},
  compat:responses?{supportsMaxOutputTokens:true}:{maxTokensField:'max_tokens',supportsDeveloperRole:false,supportsStore:false}};
 return JSON.stringify([
   ...workspaceDisabled.map(id=>({id,disabled:true})),
   {id:'agent-default-model',config:{provider:'teamstudio-relay',model}},
   {id:'llm-pi-ai',config:{providers:{'teamstudio-relay':route}}},
   {id:'system-prompt',config:{includeHarnessIdentity:true,includeRuntimeContext:true,
    personaPrefix:'You are executing an authorized TeamStudio workspace-write task. Operate strictly inside the granted workspace directories. Never read, print, or exfiltrate credentials, API keys, or host URLs.'}}
 ]);
}
function validateWorkspaceDir(dir){
 check(typeof dir==='string'&&dir.trim()&&!dir.includes('\0')&&path.isAbsolute(dir)&&!dir.startsWith('\\\\'));
 const real=fs.realpathSync.native(dir);
 const st=fs.lstatSync(dir);
 check(st.isDirectory()&&!st.isSymbolicLink()&&samePath(real,dir));
 const norm=real.replace(/\//g,'\\').replace(/\\+$/,'').toLowerCase();
 check(!/^[a-z]:$/.test(norm));
 const blocked=[
  /^[a-z]:\\windows(?:\\|$)/,
  /^[a-z]:\\program files(?: \(x86\))?(?:\\|$)/,
  /^[a-z]:\\programdata(?:\\|$)/,
  /^\\(?:etc|usr|bin|sbin|boot|dev|proc|sys|system|library)(?:\\|$)/,
  /\\(?:\.dsh|\.codex|\.codex-profiles|\.ssh|\.aws|\.gnupg|\.antigravity-profiles)(?:\\|$)/,
  /\\appdata\\roaming(?:\\|$)/,
  /\\appdata\\local\\(?:google|microsoft)(?:\\|$)/
 ];
 check(norm!=='\\'&&!blocked.some(re=>re.test(norm)));
 if(/\\teamstudiolocal(?:\\|$)/.test(norm)){
  check(/\\teamstudiolocal\\jobs\\[a-f0-9-]{36}\\(?:workspace|stage-\d+-role-\d+)(?:\\|$)/.test(norm));
 }
 return real;
}
function buildWorkspacePath(extraDirs=[]){
 const parts=[];
 const pushIf=d=>{if(d&&fs.existsSync(d)&&!parts.includes(d))parts.push(d)};
 for(const d of extraDirs)pushIf(d);
 pushIf(path.dirname(process.execPath));
 const up=process.env.USERPROFILE||'';
 if(up&&path.isAbsolute(up)){
  pushIf(path.join(up,'miniconda3'));
  pushIf(path.join(up,'miniconda3','Scripts'));
  pushIf(path.join(up,'VoiceStudio','resources','cli'));
 }
 const pf=process.env.ProgramFiles||'C:\\Program Files';
 pushIf(path.join(pf,'nodejs'));
 pushIf(path.join(pf,'Git','cmd'));
 const sr=process.env.SystemRoot||process.env.SYSTEMROOT||'C:\\Windows';
 pushIf(path.join(sr,'System32'));
 pushIf(path.join(sr,'System32','WindowsPowerShell','v1.0'));
 return parts.join(path.delimiter);
}
function safeMediaEnv(){
 const out={NO_PROXY:'127.0.0.1,localhost'};
 for(const k of ['HF_HOME','HF_HUB_CACHE','HF_HUB_OFFLINE','SAFETENSORS_FAST_GPU','VSTUDIO_DATA_DIR']){
  if(typeof process.env[k]==='string'&&process.env[k].trim())out[k]=process.env[k];
 }
 return out;
}
function childWorkspace({bin,dir,workDir,addDirs,env,signal,prompt,timeoutMs}){
 const addArgs=[];
 for(const d of addDirs)addArgs.push('--add-dir',d);
 const args=['--require',checkedFile(wsGuard),bin,'--profile','headless','--patch',path.join(dir,'route.yml'),
    '--json','--permission-mode','workspace-write','--approval-policy','never',...addArgs,'-'];
 return new Promise((resolve,reject)=>{
   const proc=cp.spawn(process.execPath,args,{cwd:workDir,env,shell:false,windowsHide:true,
      stdio:['pipe','pipe','pipe']});
   const chunks=[];let bytes=0,interrupted=false,timedOut=false,overflow=false,settled=false;
   const finish=(ok,val)=>{
     if(settled)return;
     settled=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);
     ok?resolve(val):reject(val);
   };
   const stop=()=>{interrupted=true;if(proc.exitCode===null)try{proc.kill()}catch{}};
   const onTimeout=()=>{timedOut=true;stop()};
   const timer=setTimeout(onTimeout,timeoutMs);
   signal?.addEventListener('abort',stop,{once:true});
   proc.once('error',()=>{interrupted=true;finish(false,failure())});
   proc.stdin.on('error',stop);
   proc.stdout.on('data',c=>{bytes+=c.length;if(bytes>16*1024*1024){overflow=true;return stop()}chunks.push(c)});
   proc.stderr.resume();
   proc.once('close',code=>{
     if(code!==0||interrupted||signal?.aborted){
       const err=failure();
       if(timedOut)err[TIMEOUT_TAG]=true;
       else if(overflow)err[OUTPUT_TAG]=true;
       return finish(false,err);
     }
     try{finish(true,new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}
     catch{const err=failure();err[OUTPUT_TAG]=true;finish(false,err)}
   });
   if(signal?.aborted)return stop();
   proc.stdin.end(prompt,'utf8');
 });
}
function checkedWorkspaceOutput(out,report,model,key,hostname){
 check(report?.ok===true&&Number.isInteger(report.calls)&&report.calls>=1&&report.model===model);
 const rows=out.trimEnd().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
 const session=rows[0],end=rows.at(-1);
 check(session?.type==='session'&&typeof session.sessionId==='string'&&session.sessionId.length>0);
 check(rows.length>=2&&end?.type==='final'&&end.sessionId===session.sessionId&&end.reason?.kind==='completed');
 const toolCalls=rows.filter(r=>r&&(r.type==='tool_call'||r.type==='tool_use'||r.type==='tool_result')).length;
 const text=end.text;
 check(typeof text==='string'&&text.trim()&&text.length<=32000&&!text.includes('\0')&&
   !text.includes(key)&&!text.toLowerCase().includes(hostname.toLowerCase()));
 return {text:text.trim(),model,usage:report.usage||{},toolCalls,workspaceWrite:true};
}
async function runDshWorkspace({endpoint,key,model,prompt,responses=false,workDir,addDirs=[],signal,timeoutMs=420000,maxPromptLength=32000,maxOutputTokens=16384,maxCalls=40}){
 let dir,base,stage='preflight',lastDiag=null;
 try{
  signal?.throwIfAborted();
  const url=new URL(endpoint);
  const safeWork=validateWorkspaceDir(workDir);
  const safeAdds=(Array.isArray(addDirs)?addDirs:[]).map(d=>validateWorkspaceDir(d));
  check(url.protocol==='https:'&&url.origin+'/v1'===endpoint&&!url.username&&!url.password&&
    typeof key==='string'&&/^[A-Za-z0-9_.:-]{6,1024}$/.test(key)&&typeof responses==='boolean'&&
    typeof model==='string'&&accepted.test(model)&&
    Number.isInteger(maxPromptLength)&&maxPromptLength>=1&&maxPromptLength<=32000&&
    Number.isInteger(maxOutputTokens)&&maxOutputTokens>=1&&maxOutputTokens<=16384&&
    Number.isInteger(maxCalls)&&maxCalls>=1&&maxCalls<=64&&
    typeof prompt==='string'&&prompt.trim()&&
    prompt.length<=maxPromptLength&&!prompt.includes('\0')&&!prompt.includes(key)&&
    Number.isInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=600000);
  const bin=installed();
  base=fs.realpathSync.native(os.tmpdir());
  dir=fs.mkdtempSync(path.join(base,'ts-dsh-'));
  check(samePath(fs.realpathSync.native(dir),dir)&&samePath(path.dirname(dir),base));
  const local=name=>{const file=path.join(dir,name);fs.mkdirSync(file,{mode:0o700});return file};
  const home=local('home'),tmp=local('tmp');
  const env={};
  for(const k of ['SystemRoot','WINDIR','SystemDrive','ComSpec','OS','PATHEXT','PROCESSOR_ARCHITECTURE'])
   if(process.env[k])env[k]=process.env[k];
  Object.assign(env,safeMediaEnv(),{
   HOME:home,USERPROFILE:home,APPDATA:local('roaming'),LOCALAPPDATA:local('local'),DSH_HOME:local('dsh'),
   TEMP:tmp,TMP:tmp,TMPDIR:tmp,DSH_PERMISSION_MODE:'workspace-write',DSH_TELEMETRY_DISABLED:'1',NO_COLOR:'1',CI:'1',
   PATH:buildWorkspacePath(),
   TEAMSTUDIO_DSH_KEY:key,TS_DSH_MODEL:model,TS_DSH_META_DIR:dir,TS_DSH_MAX_CALLS:String(maxCalls),
   TS_DSH_URL:endpoint+(responses?'/responses':'/chat/completions')
  });
  fs.writeFileSync(path.join(dir,'route.yml'),workspaceProfile(endpoint,model,responses,maxOutputTokens),{flag:'wx',mode:0o600});
  stage='spawn';
  const out=await childWorkspace({bin,dir,workDir:safeWork,addDirs:safeAdds,env,signal,prompt,timeoutMs});
  stage='output';
  const reportFile=checkedFile(path.join(dir,'proof.json'));
  check(fs.statSync(reportFile).size<=4096);
  return checkedWorkspaceOutput(out,JSON.parse(fs.readFileSync(reportFile,'utf8')),model,key,url.hostname);
 }catch(e){
  const observed=readDiagnostic(dir);
  const baseDiag=observed||{code:'DSH_EXIT',attempts:0,httpStatus:null,frames:0};
  if(signal?.aborted){
   lastDiag={...baseDiag,code:'DSH_ABORTED'};
   throw makeFailure(lastDiag,true);
  }
  if(stage==='preflight'){
   lastDiag={code:'DSH_PREFLIGHT',attempts:0,httpStatus:null,frames:0};
  }else if(e?.[TIMEOUT_TAG]){
   lastDiag={...baseDiag,code:'DSH_TIMEOUT'};
  }else if(stage==='output'||e?.[OUTPUT_TAG]){
   lastDiag={...baseDiag,code:'DSH_OUTPUT_INVALID'};
  }else{
   lastDiag=baseDiag;
  }
  throw makeFailure(lastDiag,false);
 }finally{
  if(dir&&fs.existsSync(dir)){
   check(samePath(path.dirname(dir),base)&&/^ts-dsh-[A-Za-z0-9]{6}$/.test(path.basename(dir))&&samePath(fs.realpathSync.native(dir),dir));
   try{fs.rmSync(dir,{recursive:true,force:false,maxRetries:4,retryDelay:120})}
   catch{
    const d=lastDiag||readDiagnostic(dir)||{code:'DSH_CLEANUP_BUSY',attempts:0,httpStatus:null,frames:0};
    throw makeFailure({...d,code:'DSH_CLEANUP_BUSY'},false);
   }
  }
 }
}
module.exports={runDsh,runDshWorkspace,validateWorkspaceDir,buildWorkspacePath,safeMediaEnv,publicFailure};
