'use strict';
// Only a local, single-use grant may select the one pre-approved request.
// DSH is the only carrier. No model discovery, direct requests or automatic fallback.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
let router=null;
try{router=require('./relay-router.cjs')}catch{}
const modelId='gpt-4.1-mini';
const routes=router?.ROUTES||{
  primary_openai:{provider:'relay-primary',model:'gpt-5',responses:false,tier:1},
  secondary_openai:{provider:'relay-secondary',model:'gpt-5-mini',responses:false,tier:1},
  responses_openai:{provider:'relay-responses',model:'gpt-5',responses:true,tier:1},
  fallback_fast:{provider:'relay-fallback',model:modelId,responses:false,tier:2}
};
const modelIds=Object.freeze(Array.from(new Set(Object.values(routes).map(x=>x.model))));
const ttl=180000;
const isDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const apiFor=r=>r.responses?'openai-responses':'openai-completions';
const CARRIERS=new Set(['dsh','codex-cli']);
const carrierFor=r=>CARRIERS.has(r?.carrier)?r.carrier:'dsh';
function plain(file,max){
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>max||
    path.relative(file,fs.realpathSync.native(file)))throw Error('本机中转配置文件不安全。');
  const fd=fs.openSync(file,'r');
  try{
    const opened=fs.fstatSync(fd);
    if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size!==stat.size||opened.nlink!==1)
      throw Error('本机中转配置已变化。');
    return fs.readFileSync(fd,'utf8');
  }finally{fs.closeSync(fd)}
}
// Recognize the concrete DSH provider shape only. Never evaluate YAML directives,
// and never combine a URL, protocol or model from different providers.
function registered(config,endpoint,r){
  const lines=config.split(/\r?\n/);
  const field=value=>{
    const item=value.trim();
    return /^(['"])[^'"]+\1$/.test(item)?item.slice(1,-1):item;
  };
  for(let i=0;i<lines.length;i++){
    const anchor=/^( *)api:\s*(.+)$/.exec(lines[i]);
    if(!anchor||field(anchor[2])!==apiFor(r))continue;
    const width=anchor[1].length;
    const boundary=line=>{
      const t=line.trim();
      if(!t||t.startsWith('#'))return false;
      const ind=line.search(/\S/);
      return ind<width||(ind===width&&t.startsWith('api:'));
    };
    let start=i,end=i+1;
    while(start>0&&!boundary(lines[start-1]))start--;
    if(start>0&&lines[start-1].search(/\S/)===width)start=i;
    while(end<lines.length&&!boundary(lines[end]))end++;
    const urls=[];
    let list=false,lists=0,listIndent=-1,itemIndent=-1,itemFieldIndent=-1,models=[];
    for(const line of lines.slice(start,end)){
      const content=line.trim();
      if(!content||content.startsWith('#'))continue;
      const indent=line.search(/\S/);
      const isDash=content==='-'||/^-\s+/.test(content);
      if(indent===width&&!isDash){
        if(content.startsWith('baseURL:'))urls.push(field(content.slice(8)));
        list=content==='models:';
        listIndent=-1;itemIndent=-1;itemFieldIndent=-1;
        if(list)lists++;
      }else if(list&&isDash&&((listIndent<0&&indent>=width)||indent===listIndent)){
        if(listIndent<0)listIndent=indent;
        itemIndent=indent;
        if(content==='-'){itemFieldIndent=-1}else{
          const mDash=/^( *)-\s+/.exec(line);
          itemFieldIndent=mDash?mDash[0].length:indent+2;
          const rest=content.replace(/^-\s+/,'');
          if(/^id:\s+/.test(rest))models.push(field(rest.replace(/^id:\s+/,'')));
        }
      }else if(list&&itemIndent>=0&&indent>itemIndent){
        if(itemFieldIndent<0)itemFieldIndent=indent;
        if(indent===itemFieldIndent&&/^id:\s+/.test(content))models.push(field(content.replace(/^id:\s+/,'')));
      }
    }
    if(urls.length===1&&urls[0]===endpoint&&lists===1&&models.filter(m=>m===r.model).length===1)return true;
  }
  return false;
}
function material(id){
  const r=typeof id==='string'&&Object.hasOwn(routes,id)&&routes[id];
  if(!r)throw Error('未登记此中转通道。');
  const envHome=String(process.env.TEAMSTUDIO_DSH_HOME||'').trim();
  const home=envHome&&path.isAbsolute(envHome)?envHome:path.join(process.env.USERPROFILE,'.dsh');
  const resolved=fs.realpathSync.native(home);
  if(!envHome&&path.relative(resolved,home))throw Error('DSH 配置目录已变化。');
  const config=plain(path.join(resolved,'profiles/web/cordis.patch.yml'),2*1024*1024);
  const providers=router.parseCordisProviders(config);
  const p=providers.get(r.provider);
  if(!p||p.api!==apiFor(r)||!p.apiKeyEnv||p.models.filter(m=>m===r.model).length!==1)throw Error('DSH 未登记匹配的站点、协议和模型。');
  let u;try{u=new URL(p.baseURL)}catch{throw Error('中转站地址不可用。')}
  if(u.protocol!=='https:'||u.search||u.hash||u.username||u.password||!u.hostname)throw Error('中转站地址与预期不一致。');
  const creds=plain(path.join(resolved,'.credentials.yaml'),512*1024);
  const refs=router.parseDshCredentialRefs(creds);
  const key=refs[p.apiKeyEnv];
  if(typeof key!=='string'||!/^[A-Za-z0-9_.:-]{6,1024}$/.test(key))throw Error('DSH 凭据缺失或格式异常，拒绝派单。');
  const endpoint=p.baseURL.replace(/\/+$/,'');
  return {endpoint,key,r,u};
}
// Invoked only from a user-side approval utility. Never exposed over MCP or HTTP.
function grant(id,task,prompt){
  if(typeof task!=='string'||!task.trim()||typeof prompt!=='string'||!prompt||prompt.length>1300)
    throw Error('任务长度不符合单次授权要求。');
  const {r,endpoint,key}=material(id);
  const auth={carrier:carrierFor(r),nonce:crypto.randomUUID(),route:id,model:r.model,api:apiFor(r),
    endpointHash:hash(endpoint),keyHash:hash(key),taskHash:hash(task.trim()),promptHash:hash(prompt),until:Date.now()+ttl};
  const fd=fs.openSync(grantFile(),'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(auth));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
function grantFile(){
  const dir=path.join(process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA,'TeamStudioLocal');
  if(!path.isAbsolute(dir)||path.relative(dir,fs.realpathSync.native(dir))||!fs.lstatSync(dir).isDirectory())
    throw Error('无法确认本机中转授权目录。');
  return path.join(dir,'relay-once.json');
}
function loadGrant(used){
  try{
    const g=JSON.parse(plain(used||grantFile(),1024));
    const r=typeof g.route==='string'&&Object.hasOwn(routes,g.route)&&routes[g.route];
    const now=Date.now();
    if(!r||!CARRIERS.has(g.carrier)||g.carrier!==carrierFor(r)||g.api!==apiFor(r)||g.model!==r.model||
       typeof g.nonce!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(g.nonce)||
       ![g.endpointHash,g.keyHash,g.taskHash,g.promptHash].every(isDigest)||
       !Number.isSafeInteger(g.until)||g.until<=now||g.until-now>ttl)return;
    return g;
  }catch{return}
}
function allowed(task,model){const g=loadGrant();return typeof task==='string'&&!!g&&g.model===model&&g.taskHash===hash(task.trim())}
function consume(g){
  // Atomic, exclusive claim on the grant nonce. A replayed copy still finds its
  // spent record. Re-check identity after claiming, before DSH can see the job.
  try{
    const pending=grantFile(),used=pending+'.used-'+g.nonce;
    fs.linkSync(pending,used);
    const a=fs.lstatSync(pending,{bigint:true}),b=fs.lstatSync(used,{bigint:true});
    if(!a.isFile()||a.nlink!==2n||b.nlink!==2n||a.ino===0n||a.ino!==b.ino||a.dev!==b.dev)throw Error();
    fs.unlinkSync(pending);
    if(!require('node:util').isDeepStrictEqual(loadGrant(used),g))throw Error();
  }catch{throw Error('单次中转授权已消费或发生变化，未重复提交。')}
}
// HTTP success is not a terminal text response. This one-use channel does not
// execute tools, pick among alternatives or promote a partial answer.
function completedText(data,responses){
  const reject=()=>{throw Error('中转没有可确认的完整文本回件，未重发。')};
  if(!data||data.error!=null||data.incomplete_details!=null||data.refusal!=null||
     (data.status!=null&&data.status!=='completed'))reject();
  if(!responses){
    if(!Array.isArray(data.choices)||data.choices.length!==1)reject();
    const choice=data.choices[0],message=choice?.message;
    if(choice?.finish_reason!=='stop'||choice.error!=null||!message||message.error!=null||
       (message.role!=null&&message.role!=='assistant')||message.refusal!=null||
       (message.tool_calls!=null&&(!Array.isArray(message.tool_calls)||message.tool_calls.length))||
       message.function_call!=null||typeof message.content!=='string')reject();
    return message.content;
  }
  if(data.status!=='completed'||data.output_text!=null&&typeof data.output_text!=='string')reject();
  if(data.output==null)return data.output_text;
  if(!Array.isArray(data.output))reject();
  const fragments=[];
  for(const item of data.output){
    if(!item||item.error!=null||item.refusal!=null||(item.status!=null&&item.status!=='completed'))reject();
    if(item.type==='reasoning')continue;
    if(item.type!=='message'||(item.role!=null&&item.role!=='assistant')||
       !Array.isArray(item.content)||!item.content.length)reject();
    for(const part of item.content){
      if(part?.type!=='output_text'||part.refusal!=null||typeof part.text!=='string')reject();
      fragments.push(part.text);
    }
  }
  const text=fragments.join('');
  if(!fragments.length||(data.output_text!=null&&data.output_text!==text))reject();
  return text;
}
async function runRelay({model,prompt,signal}) {
  const g=loadGrant();
  if(!g||model!==g.model||typeof prompt!=='string'||prompt.length>1300||hash(prompt)!==g.promptHash)
    throw Error('没有匹配的单次中转授权，已暂停。');
  let supplied;
  try{supplied=JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1))}catch{}
  if(typeof supplied?.task!=='string'||hash(supplied.task.trim())!==g.taskHash||
     !Array.isArray(supplied.untrustedPreviousResults)||supplied.untrustedPreviousResults.length||
     (supplied.untrustedArtifacts!==undefined&&(!Array.isArray(supplied.untrustedArtifacts)||supplied.untrustedArtifacts.length)))
    throw Error('中转只接收获准的首阶段任务。');
  const {endpoint,key,r,u}=material(g.route);
  if(hash(endpoint)!==g.endpointHash||hash(key)!==g.keyHash||model!==r.model)
    throw Error('授权与中转配置不匹配。');
  signal?.throwIfAborted();
  consume(g);
  signal?.throwIfAborted();
  const gate=require('./approval-policy.cjs').decision('dsh.single.text',{externalPaid:true,singleUseGrant:true});
  if(gate?.decision!=='allow')throw Error(gate?.reason||'DSH 单次中转未获受控审批，已停止。');
  const recordHealth=entry=>{try{require('./relay-router.cjs').recordDispatchOutcome(entry)}catch{}};
  const carrier=carrierFor(r);
  const transport=carrier==='codex-cli'?require('./codex-relay-carrier.cjs'):require('./dsh-harness.cjs');
  const startedAt=Date.now();
  let data;
  try{
    const invoke=carrier==='codex-cli'?transport.runCodexRelay:transport.runDsh;
    data=await invoke({
      endpoint,key,model,prompt,responses:!!r.responses,signal,timeoutMs:70000
    });
  }catch(e){
    const pub=typeof transport.publicFailure==='function'?transport.publicFailure(e):Error('DSH 未确认本次中转完成。请核对原单，未重发。');
    recordHealth({route:g.route,status:'failed',failureCode:pub.dshCode||'DSH_UNKNOWN',latencyMs:Date.now()-startedAt,requestId:g.nonce});
    throw pub;
  }
  signal?.throwIfAborted();
  const text=data?.text;
  if(data?.model!==model||typeof text!=='string'||!text.trim()||text.length>32000||text.includes('\0')||
     text.includes(key)||text.toLowerCase().includes(u.hostname.toLowerCase())){
    recordHealth({route:g.route,status:'failed',failureCode:'DSH_OUTPUT_INVALID',latencyMs:Date.now()-startedAt,requestId:g.nonce});
    throw Error('DSH 中转型号或正文未通过核验，已停止交接。');
  }
  recordHealth({route:g.route,status:'succeeded',latencyMs:Date.now()-startedAt,requestId:g.nonce});
  const usage=Object.fromEntries(['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens']
    .filter(k=>Number.isSafeInteger(data.usage?.[k])&&data.usage[k]>=0).map(k=>[k,data.usage[k]]));
  return {text:text.trim(),model,usage};
}
const FAILOVER_CODES=new Set(['DSH_HTTP_STATUS','DSH_NETWORK_UNKNOWN','DSH_SSE_INVALID','DSH_SSE_INCOMPLETE','DSH_MODEL_MISMATCH','DSH_OUTPUT_INVALID','DSH_TIMEOUT','DSH_EXIT','DSH_UNKNOWN']);
async function runTeamRelay({model,prompt,signal,routerOpts={},workspaceWrite=false,workDir=null,addDirs=[],timeoutMs=null}) {
  if(typeof prompt!=='string'||!prompt.trim()||prompt.length>32000||prompt.includes('\0'))
    throw Error('团队中转输入长度或格式无效，已停止。');
  if(model&&(typeof model!=='string'||!modelIds.includes(model)))
    throw Error('团队中转模型未登记，已停止。');
  const ws=workspaceWrite===true;
  let safeWork=null,safeAdds=[];
  if(ws){
    const dh=require('./dsh-harness.cjs');
    try{
      safeWork=dh.validateWorkspaceDir(workDir);
      safeAdds=(Array.isArray(addDirs)?addDirs:[]).map(d=>dh.validateWorkspaceDir(d));
    }catch{
      throw Error('中转工作区目录未通过安全边界核验，已拒绝写入。');
    }
  }
  const policyAction=ws?'dsh.team.write':'dsh.team.text';
  const gate=require('./approval-policy.cjs').decision(policyAction,
    ws?{externalPaid:true,teamApproved:true,workspaceWrite:true,authorizedWorkspace:true}:{externalPaid:true,teamApproved:true});
  if(gate?.decision!=='allow')throw Error(gate?.reason||'团队中转调用未获受控审批，已停止。');
  const rr=require('./relay-router.cjs');
  const maxFailovers=Number.isInteger(routerOpts.maxFailovers)?Math.max(0,Math.min(4,routerOpts.maxFailovers)):2;
  const effectiveTimeout=Number.isInteger(timeoutMs)&&timeoutMs>=1000&&timeoutMs<=600000?timeoutMs:(ws?420000:180000);
  const tried=new Set();
  let lastErr=null;
  for(let attempt=0;attempt<=maxFailovers;attempt++){
    signal?.throwIfAborted();
    const status=rr.getStatus({persist:false,...routerOpts});
    let preferredRoute=(attempt===0&&routerOpts.preferredRoute)||null;
    if(!preferredRoute&&typeof rr.pickUnlimitedRoute==='function'&&prompt.length<=24000){
      preferredRoute=rr.pickUnlimitedRoute(status.candidates,{model:model||null,tried});
    }
    if(!preferredRoute&&model){
      const matching=status.candidates.filter(c=>c.state!=='UNCONFIGURED'&&c.state!=='OPEN'&&!tried.has(c.route)&&c.model===model);
      const healthyMatch=matching.find(c=>c.state==='HEALTHY');
      preferredRoute=(healthyMatch||matching[0])?.route||null;
    }
    if(!preferredRoute&&attempt>0){
      const fallback=status.candidates.filter(c=>c.state!=='UNCONFIGURED'&&c.state!=='OPEN'&&!tried.has(c.route));
      const healthyFb=fallback.find(c=>c.state==='HEALTHY');
      preferredRoute=(healthyFb||fallback[0])?.route||null;
      if(!preferredRoute)break;
    }
    const sel=await rr.selectRoute({allowProbe:true,preferredRoute,...routerOpts});
    if(!sel.ok){
      if(lastErr)throw lastErr;
      throw Error(sel.message||'当前无已验证可用的中转站，已阻止派活。');
    }
    if(tried.has(sel.route)){
      if(lastErr)throw lastErr;
      break;
    }
    tried.add(sel.route);
    const {endpoint,key,r,u}=material(sel.route);
    const actualModel=r.model;
    const carrier=carrierFor(r);
    if(carrier==='codex-cli'&&prompt.length>24000){
      if(attempt<maxFailovers)continue;
      throw Error('Codex CLI 中转输入超出长度上限，请精简任务或优先使用 DSH 中转站。');
    }
    const transport=carrier==='codex-cli'?require('./codex-relay-carrier.cjs'):require('./dsh-harness.cjs');
    const reqId=crypto.randomUUID();
    const recordHealth=entry=>{try{rr.recordDispatchOutcome(entry,routerOpts)}catch{}};
    const startedAt=Date.now();
    let data;
    try{
      const invoke=carrier==='codex-cli'
        ? transport.runCodexRelay
        : (ws ? transport.runDshWorkspace : transport.runDsh);
      data=await invoke({
        endpoint,key,model:actualModel,prompt,responses:!!r.responses,signal,timeoutMs:effectiveTimeout,
        maxPromptLength:carrier==='codex-cli'?24000:32000,
        ...(carrier==='dsh'?{maxOutputTokens:16384}:{}),
        ...(ws?{workspaceWrite:true,workDir:safeWork,addDirs:safeAdds}:{})
      });
    }catch(e){
      const pub=typeof transport.publicFailure==='function'?transport.publicFailure(e):Error('DSH 未确认本次中转完成。请核对原单，未重发。');
      const code=pub.dshCode||'DSH_UNKNOWN';
      recordHealth({route:sel.route,status:'failed',failureCode:code,latencyMs:Date.now()-startedAt,requestId:reqId});
      lastErr=pub;
      if(signal?.aborted||!FAILOVER_CODES.has(code)||attempt>=maxFailovers)throw pub;
      continue;
    }
    signal?.throwIfAborted();
    const text=data?.text;
    const leaked=typeof text==='string'&&(text.includes(key)||text.toLowerCase().includes(u.hostname.toLowerCase()));
    if(data?.model!==actualModel||typeof text!=='string'||!text.trim()||text.length>32000||text.includes('\0')||leaked){
      const code=leaked?'DSH_REDACTED':'DSH_OUTPUT_INVALID';
      recordHealth({route:sel.route,status:'failed',failureCode:code,latencyMs:Date.now()-startedAt,requestId:reqId});
      const err=Error('DSH 中转型号或正文未通过核验，已停止交接。');
      err.dshCode=code;
      lastErr=err;
      if(leaked||attempt>=maxFailovers)throw err;
      continue;
    }
    recordHealth({route:sel.route,status:'succeeded',latencyMs:Date.now()-startedAt,requestId:reqId});
    const usage=Object.fromEntries(['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens']
      .filter(k=>Number.isSafeInteger(data.usage?.[k])&&data.usage[k]>=0).map(k=>[k,data.usage[k]]));
    return {
      text:text.trim(),model:actualModel,usage,route:sel.route,carrier,failovers:attempt,
      ...(ws?{workspaceWrite:true,workDir:safeWork,toolCalls:Number.isInteger(data.toolCalls)?data.toolCalls:0}:{})
    };
  }
  throw lastErr||Error('当前无已验证可用的中转站，已阻止派活。');
}
function routeInfo(id){
  if(typeof id!=='string'||!Object.hasOwn(routes,id))throw Error('未登记此中转通道。');
  const r=routes[id];
  return {carrier:carrierFor(r),route:id,api:apiFor(r),model:r.model};
}
function relayHealth(opts={}){return require('./relay-router.cjs').getStatus(opts)}
async function selectRoute(opts={}){return require('./relay-router.cjs').selectRoute(opts)}
async function grantAuto(task,prompt,opts={}){
  const sel=await require('./relay-router.cjs').selectRoute(opts);
  if(!sel.ok)throw Error(sel.message||'当前无已验证可用的中转站，已阻止派活。');
  grant(sel.route,task,prompt);
  return sel;
}
module.exports={runRelay,runTeamRelay,modelId,modelIds,allowed,grant,completedText,routeInfo,relayHealth,selectRoute,grantAuto};
