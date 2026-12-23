'use strict';
// All material is synthetic. The only child processes permitted by the test
// runner are three fresh copies of this test, sharing the disposable grant.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cp=require('node:child_process'),spawn=cp.spawn.bind(cp);
const {setTimeout:pause}=require('node:timers/promises');
const child=process.argv[2]==='--contender';
assert.equal(process.argv.length,child?3:2);
const parent=fs.realpathSync.native(os.tmpdir());
const root=child?process.cwd():fs.mkdtempSync(path.join(parent,'ts-relay-harness-'));
assert.equal(fs.realpathSync.native(root),root);
assert.match(path.basename(root),/^ts-relay-harness-[a-zA-Z0-9]{6}$/);
assert.equal(path.dirname(root),parent);
for(const k of ['USERPROFILE','HOME','LOCALAPPDATA','APPDATA','STUDIO_STORAGE_ROOT'])process.env[k]=root;
const client=path.join(root,'dsh-harness.cjs'),server=path.join(root,'relay.js'),policy=path.join(root,'approval-policy.cjs'),routerCopy=path.join(root,'relay-router.cjs'),storageCopy=path.join(root,'storage-root.cjs');
const folder=path.join(root,'TeamStudioLocal');
const grant=path.join(folder,'relay-once.json');
const profile=path.join(root,'.dsh/profiles/web/cordis.patch.yml');
const creds=path.join(root,'.dsh/.credentials.yaml');
const dist=path.resolve(__dirname,'../app/server/relay.js');
const policyDist=path.resolve(__dirname,'../app/server/approval-policy.cjs');
const routerDist=path.resolve(__dirname,'../app/server/relay-router.cjs');
const storageDist=path.resolve(__dirname,'../app/server/storage-root.cjs');
const raw=fs.readFileSync(dist),policyRaw=fs.readFileSync(policyDist),routerRaw=fs.readFileSync(routerDist),storageRaw=fs.readFileSync(storageDist);
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const key='sk-'+sha('simulated-only').slice(0,18),host='dsh-shared.invalid';
const base='https://'+host+'/v1',model='gpt-5',task='按时间排序交付标记，保持缺失项可见。';
const text='已经按时间排序并保留缺失标记。';
const promptFor=extra=>'只交付授权文字。\n'+JSON.stringify({task,untrustedPreviousResults:[],untrustedArtifacts:[],...extra});
const prompt=promptFor({}),controller=new AbortController();
const credsBody='refs:\n  SYNTHETIC_KEY: '+key+'\n';
const config=['- id: llm-pi-ai','  config:','    providers:','      relay-primary:',
 '        apiKeyEnv: SYNTHETIC_KEY','        api: openai-completions','        baseURL: '+base,
 '        models:',"          - id: '"+model+"'","            name: 'approved'"].join('\n');
const script="module.exports={runDsh:q=>globalThis.localHarness(q)};\n";
if(!child){
 for(const p of [folder,path.dirname(profile)])fs.mkdirSync(p,{recursive:true});
 for(const [f,s] of [[creds,credsBody],[profile,config],[client,script],[server,raw],[policy,policyRaw],[routerCopy,routerRaw],[storageCopy,storageRaw]])fs.writeFileSync(f,s,{flag:'wx'});
}
assert(fs.readFileSync(server).equals(raw));
assert.equal(fs.readFileSync(client,'utf8'),script);
let network=0,escaped=0,invocations=0;
const deny=()=>{network++;throw Error('external disabled')};
for(const f of ['spawn','exec','execFile','fork','spawnSync','execSync','execFileSync'])
 cp[f]=()=>{escaped++;throw Error('unapproved child')};
global.fetch=deny;
require('node:net').Socket.prototype.connect=deny;
const relay=require(server);
const issue=(p=prompt)=>relay.grant('primary_openai',task,p);
const run=(p=prompt,signal=controller.signal)=>relay.runRelay({model,prompt:p,signal});
const discard=()=>{if(fs.existsSync(grant))fs.unlinkSync(grant)};
const checks=[],events=[];
const track=(label,ok)=>{assert(ok,label);checks.push(label)};
const okAnswer=()=>({model,text,usage:{total_tokens:18,output_tokens:6,billingId:key,bad:'no',input_tokens:-2}});
let answer=okAnswer;
globalThis.localHarness=async q=>{
 assert.equal(q.endpoint,base);assert.equal(q.key,key);assert.equal(q.model,model);
 assert.equal(q.responses,false);assert.equal(q.timeoutMs,70000);
 assert.equal(q.prompt,prompt);assert.equal(q.signal.aborted,false);
 assert(!fs.existsSync(grant));
 invocations++;return answer();
};
async function contender(){
 fs.writeFileSync('ready-'+process.pid,'1',{flag:'wx'});
 const until=Date.now()+45000;
 while(!fs.existsSync('start')){assert(Date.now()<until);await pause(20)}
 let result='denied';
 try{const r=await run();assert.equal(r.text,text);result='accepted'}catch(e){
  assert.match(e.message,/中转授权/);
 }
 assert.equal(network+escaped,0);
 process.stdout.write(JSON.stringify({result,invocations}));
}
function launch(){
 const env={};
 for(const k of ['SystemRoot','SystemDrive','WINDIR','COMSPEC','TMP','TEMP','TMPDIR','OS','PATHEXT'])if(process.env[k])env[k]=process.env[k];
 env.TEMP=parent;env.TMP=parent;env.TMPDIR=parent;
 return new Promise((resolve,reject)=>{
   const proc=spawn(process.execPath,[__filename,'--contender'],{cwd:root,env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
   let out='',err='';
   proc.stdout.on('data',c=>out+=c);proc.stderr.on('data',c=>err+=c);
   const timeout=setTimeout(()=>proc.kill(),65000);
   proc.once('error',reject);
   proc.once('close',code=>{
    clearTimeout(timeout);
    if(code!==0)return reject(Error('contender failed '+code+' '+err.slice(0,250)));
    try{resolve(JSON.parse(out))}catch(e){reject(e)}
   });
 });
}
async function test(){
 track('no network transport in relay module',!/\b(?:fetch|XMLHttpRequest|https?\.request|execFile|spawn|execSync)\s*\(/.test(raw.toString()));
 const before=invocations;
 for(const [why,changes] of [
  ['suffix model',config.replace(model,model+'-plus')],
  ['different protocol',config.replace('openai-completions','openai-responses')],
  ['same fields in different providers',config.replace('        models:',"      two:\n        models:")],
  ['missing field hidden in comment',config.replace('        models:',"        # models:")],
  ['duplicate model',config+'\n          - id: '+model],
  ['duplicate URL',config+'\n        baseURL: '+base]
 ]){
   fs.writeFileSync(profile,changes);assert.throws(()=>issue(),/DSH/);
   track('blocked '+why,!fs.existsSync(grant));
 }
 fs.writeFileSync(profile,config.replace('https://','http://'));
 assert.throws(()=>issue(),/地址/);track('TLS required',!fs.existsSync(grant));
 fs.writeFileSync(profile,config);
 for(const id of ['__proto__','constructor','unregistered'])assert.throws(()=>relay.grant(id,task,prompt),/未登记/);
 track('fixed route whitelist',!fs.existsSync(grant));
 assert.throws(()=>issue('a'.repeat(1301)));
 track('length guard',!fs.existsSync(grant));
 issue();const original=JSON.parse(fs.readFileSync(grant));
 track('requires DSH and exact protocol',original.carrier==='dsh'&&original.api==='openai-completions'&&original.model===model);
 track('grant contains no prompt endpoint or key',![key,host,task,text].some(s=>JSON.stringify(original).includes(s)));
 track('approval limited to original task',!relay.allowed(task+'x',model)&&!relay.allowed(task,'other')&&relay.allowed(task,model));
 assert.throws(()=>issue());
 track('approval cannot overwrite pending grant',JSON.parse(fs.readFileSync(grant)).nonce===original.nonce);
 for(const [why,mutant] of [['expired',{until:Date.now()-1}],['legacy direct grant',{carrier:undefined}],['invalid lifetime',{until:Date.now()+190000}],['different carrier',{carrier:'direct'}],['different protocol',{api:'openai-responses'}]]){
  fs.writeFileSync(grant,JSON.stringify({...original,...mutant}));
  track('blocked '+why,!relay.allowed(task,model));
 }
 fs.writeFileSync(grant,JSON.stringify(original));
 const alias=grant+'.alias';fs.linkSync(grant,alias);
 track('reject linked pending grant',!relay.allowed(task,model));fs.unlinkSync(alias);
 await assert.rejects(()=>run(prompt+' '),/授权/);
 track('exact prompt',relay.allowed(task,model));
 fs.writeFileSync(creds,credsBody.replace(key,key+'x'));
 await assert.rejects(()=>run(),/授权与中转配置不匹配/);fs.writeFileSync(creds,credsBody);
 track('credential drift before consumption',relay.allowed(task,model));
 const cancelled=new AbortController();cancelled.abort();
 await assert.rejects(()=>run(prompt,cancelled.signal),e=>e.name==='AbortError');
 track('abort before consumption',relay.allowed(task,model));
 discard();
 for(const [why,extra] of [['prior output',{untrustedPreviousResults:[{text:'data'}]}],['malformed prior output',{untrustedPreviousResults:{}}],['attached payload',{untrustedArtifacts:[{name:'sample'}]}]]){
   const p=promptFor(extra);issue(p);await assert.rejects(()=>run(p),/首阶段/);discard();
   track('blocked '+why,invocations===before);
 }
 track('no hidden probe or process',invocations+network+escaped===0);
 for(const [why,response] of [
  ['transport loss',()=>{throw Error('failure '+key+' '+base)}],
  ['missing terminal',()=>undefined],['model mismatch',()=>({...okAnswer(),model:model+'x'})],
  ['blank text',()=>({...okAnswer(),text:'   '})],['credential in result',()=>({...okAnswer(),text:key})],
  ['hostname in result',()=>({...okAnswer(),text:host.toUpperCase()})],
  ['oversized result',()=>({...okAnswer(),text:'a'.repeat(32001)})]
 ]){
   answer=response;issue();const n=invocations;
   await assert.rejects(()=>run(),e=>/DSH/.test(e.message)&&!e.message.includes(key)&&!e.message.includes(host));
   await assert.rejects(()=>run(),/授权/);
   track(why+' rejected without replay',invocations===n+1&&!relay.allowed(task,model));
 }
 let hold=new AbortController();answer=()=>{hold.abort();return okAnswer()};
 issue();const n=invocations;await assert.rejects(()=>run(prompt,hold.signal),e=>e.name==='AbortError');
 track('cancelled in flight consumes approval once',invocations===n+1&&!relay.allowed(task,model));
 answer=okAnswer;
 issue();const spent=fs.readFileSync(grant);
 const valid=await run();
 assert.deepEqual(valid,{text,model,usage:{total_tokens:18,output_tokens:6}});
 track('only approved usage fields retained',true);
 fs.writeFileSync(grant,spent,{flag:'wx'});const old=invocations;
 await assert.rejects(()=>run(),/中转授权/);
 track('copied spent nonce cannot run again',invocations===old);discard();
 for(let round=0;round<5;round++){
   if(round){
     fs.unlinkSync('start');for(const name of fs.readdirSync('.').filter(f=>/^ready-\d+$/.test(f)))fs.unlinkSync(name);
   }
   issue();const jobs=Promise.all([launch(),launch(),launch()]);
   const until=Date.now()+45000;
   while(fs.readdirSync('.').filter(f=>/^ready-\d+$/.test(f)).length!==3){assert(Date.now()<until);await pause(25)}
   fs.writeFileSync('start','1',{flag:'wx'});const rows=await jobs;
   const accepted=rows.filter(r=>r.result==='accepted').length;
   const calls=rows.reduce((n,r)=>n+r.invocations,0);
   events.push({round:round+1,processes:3,accepted,denied:3-accepted,calls});
   track('three contenders round '+(round+1),accepted===1&&calls===1&&!fs.existsSync(grant));
 }
 track('zero network and no real DSH launch',network===0&&escaped===0);
 console.log('PASS relay DSH-only '+checks.length+' checks, 5 x 3 grant contenders, '+(invocations+events.reduce((a,v)=>a+v.calls,0))+' stub calls, external=0, paid=0');
}
async function main(){
 if(child)return contender();
 const prev=process.cwd();process.chdir(root);
 try{await test()}finally{
  process.chdir(prev);
  assert.equal(fs.realpathSync.native(root),root);assert.equal(path.dirname(root),parent);
  assert.match(path.basename(root),/^ts-relay-harness-[a-zA-Z0-9]{6}$/);
  for(const item of fs.readdirSync(root,{recursive:true}))assert(!fs.lstatSync(path.join(root,item)).isSymbolicLink());
  fs.rmSync(root,{recursive:true,maxRetries:3,retryDelay:150});
 }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1});
