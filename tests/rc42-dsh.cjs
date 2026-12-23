'use strict';
const fs=require('node:fs'),os=require('node:os'),cp=require('node:child_process'),p=require('node:path'),https=require('node:https');
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {runDsh,publicFailure}=require('../app/server/dsh-harness.cjs'),relay=require('../app/server/relay.js');
const root=fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'dsh-test-'));
const cert=p.join(root,'cert.pem'),priv=p.join(root,'priv.pem');
const certSource=`
import sys,ipaddress,datetime
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes,serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
key=ec.generate_private_key(ec.SECP256R1())
name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'localhost')])
now=datetime.datetime.now(datetime.timezone.utc)
cert=(x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
 .serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5))
 .not_valid_after(now+datetime.timedelta(days=1))
 .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),critical=False)
 .sign(key,hashes.SHA256()))
Path(sys.argv[1]).write_bytes(cert.public_bytes(serialization.Encoding.PEM))
Path(sys.argv[2]).write_bytes(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
`;
cp.execFileSync('python',['-I','-B','-X','utf8','-c',certSource,cert,priv],{windowsHide:true});
const realSpawn=cp.spawn,fixtures=[],proof=[],guard=require.resolve('../app/server/dsh-guard.cjs');
const task='仅按本机隔离材料复核交接结果。',prompt='TeamStudio 模拟验收\n'+JSON.stringify({task,untrustedPreviousResults:[]});
const key='sk-synthetic-'+randomUUID(),text='成果已核对。',chat='gpt-5',rsp='gpt-5';
const sentinel='private-'+randomUUID(),synthetic=p.join(root,'profile'),store=p.join(synthetic,'TeamStudioLocal');
let current=null,unexpected=0;
const cases=[];
function track(ok,label){if(!ok)throw Error('test invariant failed: '+label)}
function record(label,values={}){cases.push({label,...values})}
function verifyChild(exe,args,opts){
 track(exe===process.execPath&&opts.windowsHide&&!opts.shell,'hidden fixed executable');
 track(args[0]==='--require'&&args[1]===guard&&args[2].endsWith(p.join('@deepseek-ai','dsh','lib','bin.js')),'installed DSH with genuine guard');
 const ps=args.indexOf('--profile');
 track(ps===3&&args[ps+1]==='headless'&&args.includes('--json')&&args.at(-1)==='-','headless JSON via stdin');
 track(!JSON.stringify(args).includes(key)&&!JSON.stringify(args).includes(task),'no text or key in process arguments');
 const conf=fs.readFileSync(args[args.indexOf('--patch')+1],'utf8');
 track(!conf.includes(key)&&!conf.includes(task),'no text or key in profile file');
 const profile=JSON.parse(conf),provider=profile.find(x=>x.id==='llm-pi-ai').config.providers['teamstudio-relay'];
 track(provider.retryPolicy.maxRetries===0&&profile.find(x=>x.id==='llm-retry')?.disabled,'no DSH retries');
 track(provider.models.length===1&&provider.models[0].id===current.model,'one authorized model');
 track(opts.env.TEAMSTUDIO_DSH_KEY===key&&opts.env.DSH_TELEMETRY_DISABLED==='1'&&!JSON.stringify(opts.env).includes(sentinel),'credential scoping');
 track(!opts.env.NODE_OPTIONS&&!opts.env.HTTPS_PROXY&&!opts.env.NODE_TLS_REJECT_UNAUTHORIZED,'no inherited network hooks');
 const home=p.dirname(opts.cwd);
 track(opts.env.HOME===opts.env.USERPROFILE&&opts.env.DSH_HOME.startsWith(home+p.sep)&&!fixtures.includes(home),'fresh profile');
 fixtures.push(home);
}
cp.spawn=function(exe,args,opts){
 try{verifyChild(exe,args,opts)}catch(e){unexpected++;throw e}
 // Inject only this fixture's local CA. Neither app code nor the DSH
 // executable or its request/response path is replaced.
 opts.env.NODE_EXTRA_CA_CERTS=cert;
 const child=realSpawn(exe,args,opts);
 current.pid=child.pid;current.started=Date.now();
 child.once('close',code=>{current.exitCode=code;current.closed=Date.now()});
 return child;
};
async function reply(req,res){
 const mode=current.mode,model=mode==='wrong-model'?'other-model':current.model;
 current.hits++;
 const chunks=[];for await(const c of req)chunks.push(c);
 const raw=String(Buffer.concat(chunks)),data=JSON.parse(raw);
 track(req.method==='POST'&&req.socket.remoteAddress==='127.0.0.1'&&req.url===(current.responses?'/v1/responses':'/v1/chat/completions'),'fixed local endpoint');
 track(req.headers.authorization==='Bearer '+key,'authorized token');
 track(!raw.includes(sentinel)&&!raw.includes(key)&&!raw.includes('ts-dsh-')&&!raw.includes('system-reminder'),'sanitized body');
 const rows=current.responses?data.input:data.messages;
 track(rows.length===2&&rows[0].role==='system'&&rows[0].content.startsWith('You are an AI agent powered by DeepSeek Harness.')&&
    rows[1].role==='user'&&(current.responses?rows[1].content[0].text:rows[1].content)===prompt,'identity and exact authorized input');
 track(data.model===current.model&&data.stream===true&&data.store!==true&&!data.tools&&!data.functions&&
     (data.max_output_tokens||data.max_tokens)===(current.maxOutputTokens||256),'text protocol');
 current.observed=true;
 if(mode==='network-reset')return req.socket.destroy();
 if(mode==='abort'){current.ctl.abort();return res.end()}
 if(mode==='redirect'){res.writeHead(307,{location:'/v1/redirected'});return res.end()}
 if(mode==='quota'){res.writeHead(429,{'content-type':'application/json'});return res.end(JSON.stringify({error:{message:'quota'}}))}
 if(mode==='transient'){res.writeHead(503,{'content-type':'application/json'});return res.end(JSON.stringify({error:{message:'service unavailable'}}))}
 res.writeHead(200,{'content-type':'text/event-stream'});
 const write=o=>res.write('data: '+JSON.stringify(o)+'\n\n');
 if(current.responses){
  let counter=0;
  const send=(type,row)=>write({type,sequence_number:counter++,...row});
  const base={id:'resp_fixture',object:'response',model,created_at:1712345678};
  const part={type:'output_text',text,annotations:[]};
  const msg={id:'msg_fixture',role:'assistant',type:'message',content:[part],status:'completed'};
  send('response.created',{response:{...base,status:'in_progress',output:[]}});
  send('response.output_item.added',{item:{...msg,status:'in_progress',content:[]},output_index:0});
  send('response.content_part.added',{item_id:msg.id,output_index:0,content_index:0,part:{...part,text:''}});
  send('response.output_text.delta',{item_id:msg.id,output_index:0,content_index:0,delta:text});
  send('response.output_text.done',{item_id:msg.id,output_index:0,content_index:0,text});
  send('response.content_part.done',{item_id:msg.id,output_index:0,content_index:0,part});
  send('response.output_item.done',{item:msg,output_index:0});
  const response={...base,status:'completed',output:[msg],usage:{input_tokens:42,output_tokens:3,total_tokens:45}};
  if(mode==='mismatch')response.output_text='changed';
  if(mode==='incomplete')response.status='incomplete';
  if(mode==='pending-reasoning')response.output.unshift({type:'reasoning',status:'in_progress'});
  if(mode==='tool-output')response.output.push({type:'function_call',status:'completed'});
  if(mode!=='missing-terminal')send('response.completed',{response});
  if(mode==='duplicate')send('response.completed',{response});
  return res.end();
 }
 const base={id:'chatcmpl-fixture',object:'chat.completion.chunk',created:1712345678,model};
 const delta={role:'assistant',content:current.replyText||text};
 if(mode==='tool')delta.tool_calls=[{index:0,type:'function',function:{name:'bogus',arguments:'{}'}}];
 if(mode==='refusal')delta.refusal='no';
 if(mode==='key')delta.content=key;
 if(mode==='host')delta.content='127.0.0.1';
 const choices=[{index:0,delta,finish_reason:null}];
 if(mode==='alternatives')choices.push({index:1,delta,finish_reason:null});
 write({...base,choices});
 write({...base,choices:[{index:0,delta:{},finish_reason:mode==='truncated'?'length':'stop'}],
     usage:{prompt_tokens:42,completion_tokens:3,total_tokens:45}});
 if(mode!=='missing-done')res.write('data: [DONE]\n\n');
 if(mode==='duplicate')res.write('data: [DONE]\n\n');
 res.end();
}
const server=https.createServer({key:fs.readFileSync(priv),cert:fs.readFileSync(cert)},(req,res)=>{
 reply(req,res).catch(()=>{unexpected++;req.socket.destroy()});
});
async function test(){
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const endpoint='https://127.0.0.1:'+server.address().port+'/v1';
 process.env.USERPROFILE=synthetic;process.env.STUDIO_STORAGE_ROOT=synthetic;process.env.OPENAI_API_KEY=sentinel;
 process.env.NODE_OPTIONS='--require never-inherit-this';process.env.HTTPS_PROXY=sentinel;
 for(const d of [store,p.join(synthetic,'.dsh','profiles','web')])fs.mkdirSync(d,{recursive:true});
 const profile=[
  '    relay-primary:\n      api: openai-completions\n      baseURL: '+endpoint+'\n      apiKeyEnv: SYNTH_KEY\n      models:\n        - id: '+chat,
  '    relay-responses:\n      api: openai-responses\n      baseURL: '+endpoint+'\n      apiKeyEnv: SYNTH_KEY\n      models:\n        - id: '+rsp
 ].join('\n');
 fs.writeFileSync(p.join(synthetic,'.dsh','profiles','web','cordis.patch.yml'),profile);
 fs.writeFileSync(p.join(synthetic,'.dsh','.credentials.yaml'),'refs:\n  SYNTH_KEY: '+key+'\n');
 const checkSafeDiag=(err,expectedCode,opts={})=>{
  track(err instanceof Error&&err.dshCode===expectedCode&&err.dshDiagnostic?.code===expectedCode&&
   err.message.includes('DSH')&&err.message.includes(expectedCode),'diagnostic code '+expectedCode);
  const pub=publicFailure(err);
  track(pub instanceof Error&&pub.dshCode===expectedCode&&pub.message===err.message,'publicFailure preserves '+expectedCode);
  const serialized=String(err)+' '+String(pub);
  track(!serialized.includes(key)&&!serialized.includes(sentinel)&&!serialized.includes('127.0.0.1')&&
   !serialized.includes('https://')&&!serialized.includes(root),'no secret/url/host/path leak '+expectedCode);
  if(opts.aborted)track(err.name==='AbortError'&&pub.name==='AbortError','AbortError preserved '+expectedCode);
  if(opts.attempts!==undefined)track(err.dshDiagnostic.attempts===opts.attempts,'attempts '+expectedCode);
  if(opts.httpStatus!==undefined)track(err.dshDiagnostic.httpStatus===opts.httpStatus&&err.message.includes('HTTP '+opts.httpStatus),'httpStatus '+expectedCode);
 };
 const rawLeak=publicFailure(new Error('leak '+key+' '+endpoint+' '+sentinel+' '+root));
 track(rawLeak.dshCode==='DSH_UNKNOWN'&&!rawLeak.message.includes(key)&&!rawLeak.message.includes('127.0.0.1')&&
  !rawLeak.message.includes(sentinel)&&!rawLeak.message.includes(root),'publicFailure sanitizes unknown error');
 const spoofed=publicFailure({dshCode:'DSH_HTTP_STATUS',dshDiagnostic:{code:'DSH_HTTP_STATUS',attempts:1,httpStatus:418,frames:0}});
 track(spoofed.dshCode==='DSH_UNKNOWN','publicFailure ignores spoofed diagnostic');
 const extAbort=publicFailure(Object.assign(new Error('leak '+key+' '+endpoint),{name:'AbortError'}));
 track(extAbort.name==='AbortError'&&extAbort.dshCode==='DSH_ABORTED'&&!extAbort.message.includes(key)&&!extAbort.message.includes('127.0.0.1'),'publicFailure sanitizes external AbortError');
 const pre={endpoint,key,model:chat,prompt,timeoutMs:70000};
 for(const [name,override] of Object.entries({
  http:{endpoint:endpoint.replace('https:','http:')},query:{endpoint:endpoint+'?token=demo'},outside:{endpoint:endpoint+'/other'},
  context:{prompt:'A'.repeat(1301)},secret:{prompt:key},binary:{prompt:'bad\0input'},badModel:{model:'gpt?fallback'},
  aborted:{signal:AbortSignal.abort()}})){
  let err;
  try{await runDsh({...pre,...override})}catch(e){err=e}
  track(err instanceof Error&&!fixtures.length&&unexpected===0,name);
  checkSafeDiag(err,name==='aborted'?'DSH_ABORTED':'DSH_PREFLIGHT',{aborted:name==='aborted',attempts:0});
  record('preflight-'+name,{hits:0,code:err.dshCode});
 }
 const expectedChat={
  'wrong-model':{code:'DSH_MODEL_MISMATCH',attempts:1,httpStatus:200},
  alternatives:{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200},
  truncated:{code:'DSH_SSE_INCOMPLETE',attempts:1,httpStatus:200},
  tool:{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200},
  refusal:{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200},
  duplicate:{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200},
  'missing-done':{code:'DSH_SSE_INCOMPLETE',attempts:1,httpStatus:200},
  redirect:{code:'DSH_HTTP_STATUS',attempts:1,httpStatus:307},
  quota:{code:'DSH_HTTP_STATUS',attempts:1,httpStatus:429},
  transient:{code:'DSH_HTTP_STATUS',attempts:1,httpStatus:503},
  'network-reset':{code:'DSH_NETWORK_UNKNOWN',attempts:1},
  abort:{code:'DSH_ABORTED',aborted:true,attempts:1},
  key:{code:'DSH_REDACTED',attempts:1,httpStatus:200},
  host:{code:'DSH_REDACTED',attempts:1,httpStatus:200}
 };
 const expectedResponses={
  'wrong-model':{code:'DSH_MODEL_MISMATCH',attempts:1,httpStatus:200},
  mismatch:{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200},
  incomplete:{code:'DSH_SSE_INCOMPLETE',attempts:1,httpStatus:200},
  'tool-output':{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200},
  'pending-reasoning':{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200},
  'missing-terminal':{code:'DSH_SSE_INCOMPLETE',attempts:1,httpStatus:200},
  duplicate:{code:'DSH_SSE_INVALID',attempts:1,httpStatus:200}
 };
 const chatCases=['valid','wrong-model','alternatives','truncated','tool','refusal','duplicate','missing-done','redirect','quota','transient','network-reset','abort','key','host'];
 const responsesCases=['valid','wrong-model','mismatch','incomplete','tool-output','pending-reasoning','missing-terminal','duplicate'];
 for(const responses of [false,true])for(const mode of responses?responsesCases:chatCases){
  const route=responses?'responses_openai':'primary_openai',model=responses?rsp:chat;
  const ctl=new AbortController();
  current={responses,model,mode,ctl,hits:0};
  const n=fixtures.length;
  relay.grant(route,task,prompt);
  track(relay.allowed(task,model),'grant ready');
  const request=()=>relay.runRelay({model,prompt,signal:ctl.signal});
  const [first,second]=await Promise.allSettled([request(),request()]);
  track(second.status==='rejected'&&!relay.allowed(task,model),'single-use grant');
  track(unexpected===0&&fixtures.length===n+1&&!fs.existsSync(fixtures[n]),'one process and clean scratch');
  track(current.hits===1&&current.observed,'exactly one complete request');
  if(mode==='valid'){
   track(first.status==='fulfilled'&&first.value.model===model&&first.value.text===text&&
     first.value.usage.total_tokens===45&&current.exitCode===0,'complete matching result');
  }else{
   const exp=(responses?expectedResponses:expectedChat)[mode];
   track(first.status==='rejected'&&!String(first.reason).includes(fixtures[n]),'fail closed and redacted');
   checkSafeDiag(first.reason,exp.code,exp);
   if(mode==='key'||mode==='host')track(current.exitCode!==0,'echo rejected before DSH commits text');
   await assert.rejects(request());track(current.hits===1&&fixtures.length===n+1,'no replay');
  }
  record((responses?'responses-':'chat-')+mode,{model,processes:1,hits:current.hits,elapsedMs:current.closed-current.started,exit:current.exitCode,
    outcome:first.status,duplicate:second.status,...(first.status==='rejected'?{code:first.reason.dshCode}:{})});
  console.error(cases.at(-1).label,'OK',current.hits,'loopback POST');
 }
 const longText='本地多智能体协作流程校验样例。'.repeat(280);
 track(Buffer.byteLength(longText,'utf8')>8192,'long text exceeds DSH 8KB intermediate preview cap');
 current={responses:false,model:chat,mode:'valid',hits:0,maxOutputTokens:8192,replyText:longText};
 const longRes=await runDsh({...pre,maxOutputTokens:8192});
 track(longRes.model===chat&&longRes.text===longText&&current.hits===1&&current.exitCode===0&&!fs.existsSync(fixtures.at(-1))&&unexpected===0,'lossless final with bounded intermediate text preview');
 record('chat-long-bounded-preview',{model:chat,processes:1,hits:current.hits,elapsedMs:current.closed-current.started,exit:current.exitCode,outcome:'fulfilled',bytes:Buffer.byteLength(longRes.text,'utf8')});
 console.error(cases.at(-1).label,'OK',current.hits,'loopback POST');
 current={model:chat,mode:'timeout',hits:0};
 let timeoutErr;
 try{await runDsh({...pre,timeoutMs:1})}catch(e){timeoutErr=e}
 track(timeoutErr instanceof Error&&!fs.existsSync(fixtures.at(-1))&&!current.hits&&unexpected===0,'timeout no request');
 checkSafeDiag(timeoutErr,'DSH_TIMEOUT',{attempts:0});
 record('timeout-before-dispatch',{hits:0,processes:1,outcome:'rejected',code:timeoutErr.dshCode});
 track(cases.length===33&&fixtures.length===25&&new Set(fixtures).size===25,'totals');
 const used=fs.readdirSync(store).filter(k=>k.startsWith('relay-once.json.used-'));
 track(used.length===23&&used.every(k=>!fs.readFileSync(p.join(store,k),'utf8').includes(key)),'consumed grants have no keys');
 const sourceHashes=Object.fromEntries([__filename,guard,require.resolve('../app/server/dsh-harness.cjs'),require.resolve('../app/server/relay.js')]
  .map(f=>[p.basename(f),require('node:crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
 return {at:new Date().toISOString(),sourceHashes,passed:cases.length,checks:cases.map(r=>r.label),cases,external:0,modelCalls:0,realHostWrites:0,
   loopbackRequests:cases.reduce((n,x)=>n+x.hits,0),dshProcesses:fixtures.length,usedGrants:used.length,unexpected,
   mode:'Real DeepSeek Harness 0.2.2-rc.5 + disposable HTTPS loopback relay, synthetic provider credentials and profiles'};
}
test().then(r=>{proof.push(r)}).catch(e=>{console.error(e.message,current?.mode,unexpected);process.exitCode=1}).finally(()=>{
 cp.spawn=realSpawn;
 server.close();server.closeAllConnections();
 track(root===fs.realpathSync.native(root)&&p.dirname(root)===fs.realpathSync.native(os.tmpdir())&&/^dsh-test-[A-Za-z0-9]{6}$/.test(p.basename(root)),'verified fixture');
 fs.rmSync(root,{recursive:true,maxRetries:3,retryDelay:100});
 if(proof.length)console.log(JSON.stringify(proof[0],null,2));
});
