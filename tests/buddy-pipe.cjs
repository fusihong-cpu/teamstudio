'use strict';
// Real child processes, real stdio and real application parser. Synthetic
// programs only. A broken receipt must never cause a second launch.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),
 {setTimeout:pause}=require('node:timers/promises');
const message='请整理一段交接摘要\n第二行',answer='已整理一份摘要。';
async function fixture(mode){
 let seen=0,closed=false,buffer='';
 const raw=JSON.stringify({type:'result',subtype:'success',is_error:false,result:answer});
 const out=x=>process.stdout.write(x);
 const fail=()=>process.exit(24);
 const alarm=setTimeout(fail,8500);
 process.stdin.setEncoding('utf8').on('end',()=>{closed=true}).on('data',async chunk=>{
  buffer+=chunk;
  if(!buffer.endsWith('\n'))return;
  if(++seen!==1||buffer.trim().split('\n').length!==1||!JSON.parse(buffer).message.content.includes('请整理一段交接摘要'))fail();
  if(mode==='abrupt')return process.exit(0);
  if(mode==='timeout')return;
  if(mode==='exit')return process.exit(8);
  if(mode==='invalid')out(raw.replace('"success"','"incomplete"')+'\n');
  else if(mode==='missing')out('{"type":"assistant","message":"not a result"}\n');
  else if(mode==='bad')out('{"type":"error","message":"SYNTHETIC-PRIVATE"}\n');
  else if(mode==='cut')out(raw.slice(0,-6));
  else{
    out('PowerShell version detection failed for fixture\r\n{"type":"assistant","message":"draft"}\r\n');
    await pause(mode==='slow'?1350:80);
    if(closed)fail();
    const bytes=Buffer.from(raw);
    const index=bytes.indexOf(Buffer.from(answer))+1;
    out(bytes.subarray(0,index));await pause(40);
    if(closed)fail();
    out(bytes.subarray(index));if(mode!=='last')out('\r\n');
    for(let i=0;i<100&&!closed;i++)await pause(10);
    if(!closed)fail();
    if(mode==='double'){await pause(30);out(raw+'\n')}
    if(mode==='late')await pause(220);
    if(mode==='latefail')return process.exit(5);
    if(mode==='trailing')out('{"type":"result"');
  }
  clearTimeout(alarm);
  process.exit(0);
 });
}
async function test(){
 const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-buddy-'));
 try{
  for(const k of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[k]=home;
  const cp=require('node:child_process'),original=cp.spawn,exists=fs.existsSync;
  let calls=0,mode='',acked=0;
  const checks=[],ok=(label,v)=>{assert(v,label);checks.push(label)};
  const official=f=>typeof f==='string'&&/codebuddy-code[\\/]bin[\\/]codebuddy$/.test(f);
  fs.existsSync=f=>official(f)||f===process.execPath||exists(f);
  cp.spawn=(file,args,o)=>{
    assert(official(args[0])&&args.includes('stream-json')&&args.includes('--tools')&&o.shell===false);
    assert(!args.join('').includes('请整理'));calls++;
    return original(process.execPath,[__filename,mode],{...o,env:process.env});
  };
  const runners=require('../app/server/runners');
  const run=()=>runners.runNode({node:'codebuddy',cwd:home,prompt:message,timeoutMs:mode==='timeout'?1000:8000,
    onReply:out=>{assert.equal(out.text,answer);acked++}});
  for(mode of ['split','slow','last','late']){
    const before=calls,seen=acked;
    const out=await run();
    ok('only one frame for '+mode,calls===before+1&&out.text===answer&&acked===seen+1);
  }
  for(const [type,issue] of Object.entries({abrupt:'missing',missing:'missing',cut:'fragment',invalid:'invalid',
    double:'duplicate',bad:'request',trailing:'fragment',exit:'exit',latefail:'exit',timeout:'timeout'})){
     mode=type;const n=calls,b=acked;
     await assert.rejects(run,e=>e.buddyIssue===issue&&!e.message.includes('SYNTHETIC'));
     ok('closed without credit for '+type,n+1===calls&&acked===b);
  }
  mode='cut';
  const jobs=require('../app/server/jobs'),app=require('../app/server/index'),core=require('../app/server/workflow-core.cjs');
  runners.available=()=>true;
  const request=require('node:crypto').randomUUID(),input={goal:'请整理一段交接摘要\n第二行',kind:'general',mode:'auto',policy:'review',edits:{}};
  const data={nodes:[{id:'codebuddy',models:[]},{id:'doubao',models:[]}]};
  const controller=require('../app/server/dispatch').create(()=>({revision:1,data}),app.credentialText);
  const outline=core.outline(core.generate(input,{revision:1,nodes:data.nodes.map(n=>n.id)}));
  const start=calls;
  const ticket=await controller.panel({action:'preview',input:{draft:{example:false,project:'',input,request,revision:1,outline},
    choices:{task1:{model:'',effort:'',backup:'doubao'}},projectSeal:''}});
  const res=await controller.panel({action:'start',token:ticket.token,request,approved:true});
  let j;
  for(let n=0;n<250;n++){j=jobs.jobStatus({id:res.id});if(j.status==='failed')break;await pause(25)}
  const trace=require('../app/server/handoffs').inspect(jobs.jobDir(j.id),j);
  ok('no fallback after written frame',calls===start+1&&j.status==='failed');
  ok('review original delivery',trace.reconciliation.length===1&&trace.reconciliation[0].hold);
  ok('operator sees limited cause',j.stages[0].roles[0].reason.includes(runners.buddyIssues.fragment));
  const record=require('../app/server/guard').inspect({dir:jobs.jobDir(j.id),run:j.id,stage:0,index:0});
  ok('sealed reason, no raw diagnostics',record.final.buddyIssue==='fragment'&&!JSON.stringify(record).includes(message));
  fs.writeFileSync(p.join(__dirname,'../evidence/buddy-pipe.json'),JSON.stringify({
    scope:'Synthetic local programs, application runner and sealed trace',external:0,network:0,passed:checks.length,checks},null,2));
  console.log('PASS',checks.length,'client lifecycle cases');
 }finally{
  assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);
  assert.match(p.basename(home),/^ts-buddy-[a-zA-Z0-9]{6}$/);fs.rmSync(home,{recursive:true,force:false});
 }
}
if(process.argv[2])fixture(process.argv[2]);else test().catch(e=>{console.error(e.stack.slice(0,600));process.exitCode=1});
