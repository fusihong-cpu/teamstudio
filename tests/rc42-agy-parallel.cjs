'use strict';
// Real jobs, receipts, queues and OS processes. The one intercepted binary is
// agy.exe, replaced by this file's deterministic, offline client fixture.
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict'),{setTimeout:pause}=require('node:timers/promises');
const {randomUUID}=require('node:crypto');
const reportRoot=p.resolve(__dirname,'../evidence');
const mode=process.argv[2];
const root=mode?process.argv[3]:fs.mkdtempSync(p.join(reportRoot,'agy-qa-'));
assert.equal(p.dirname(root),reportRoot);
assert.match(p.basename(root),/^agy-qa-[a-z0-9]{6}$/i);
assert.equal(fs.realpathSync.native(root),root);
const file=(key,kind)=>p.join(root,key+'.'+kind);
const present=(key,kind)=>fs.existsSync(file(key,kind));
const read=(key,kind)=>JSON.parse(fs.readFileSync(file(key,kind),'utf8'));
function publish(key,kind,data=true){
  const tmp=p.join(root,randomUUID()+'.tmp');
  fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx'});
  fs.linkSync(tmp,file(key,kind));fs.unlinkSync(tmp);
}
const stamp=()=>Number(process.hrtime.bigint()/1000n);
const home=i=>p.join(root,'.antigravity-profiles','acc'+i,'home');
const prefix='agy_acc',jobRoot=p.join(root,'TeamStudioLocal/jobs');
let network=0;
const deny=()=>{network++;throw Error('Unexpected external call')};
global.fetch=require('node:net').Socket.prototype.connect=deny;
async function until(test,label){
  const deadline=Date.now()+35000;
  while(!test()){
    if(Date.now()>deadline)throw Error('timeout '+label);
    await pause(25);
  }
}
function checkProfile(env,slot){
  const dir=home(slot);
  assert.equal(env.USERPROFILE,dir);assert.equal(env.HOME,dir);
  assert.equal(env.APPDATA,p.join(dir,'AppData/Roaming'));
  assert.equal(env.LOCALAPPDATA,p.join(dir,'AppData/Local'));
  assert.equal(env.XDG_CONFIG_HOME,env.APPDATA);
  if(process.platform==='win32')assert.equal(env.HOMEDRIVE+env.HOMEPATH,dir);
  assert(!env.STUDIO_STORAGE_ROOT&&!env.STUDIO_TEST_PRIVATE);
  assert.equal(env.TEAMSTUDIO_WORKER,'1');
}
async function fake(){
  const [key,slot]=process.argv.slice(4);
  assert.match(key,/^r[1-5]-(?:main|queued|after|cancel|dead)[123]$/);
  assert.equal(key.at(-1),slot);
  checkProfile(process.env,slot);
  const cwd=process.cwd(),job=p.basename(p.dirname(cwd));
  assert.equal(p.dirname(p.dirname(cwd)),jobRoot);
  assert.match(p.basename(cwd),/^stage-0-role-[0-2]$/);
  publish(key,'enter',{pid:process.pid,at:stamp(),job});
  await until(()=>present(key,'release')||present('all','stop'),key);
  assert.equal(network,0);
  publish(key,'leave',{pid:process.pid,at:stamp(),job});
  process.stdout.write(JSON.stringify({is_error:false,response:'offline '+key,model:key}));
}
function prepare(){
  for(const k of ['HOME','APPDATA','LOCALAPPDATA','USERPROFILE','STUDIO_STORAGE_ROOT','TMP','TEMP'])process.env[k]=root;
  process.env.HOMEDRIVE='Z:';process.env.HOMEPATH='\\outer-account';
  process.env.XDG_CONFIG_HOME='outer-config';process.env.STUDIO_TEST_PRIVATE='not-for-child';
  const spawn=cp.spawn;
  for(const k of ['exec','execSync','execFileSync','spawnSync','fork','execFile'])cp[k]=deny;
  cp.spawn=(exe,args,opts)=>{
    assert.equal(exe,p.join(root,'agy/bin/agy.exe'));
    assert.equal(opts.windowsHide,true);assert.equal(opts.shell,false);
    assert.deepEqual(opts.stdio,['pipe','pipe','pipe']);
    const key=args[args.indexOf('--model')+1],slot=key.at(-1);
    assert.match(key,/^r[1-5]-(?:main|queued|after|cancel|dead)[123]$/);
    assert.deepEqual(args.slice(0,-1),['--mode','plan','--settings','{"useG1Credits":false}',
      '--disable-slash-commands','--output-format','json','--model',key,'--print-timeout','180s','-p']);
    const body=JSON.parse(args.at(-1).split('\n').at(-1));
    assert.equal(body.role,key);assert.equal(body.assignment,'offline '+key);
    checkProfile(opts.env,slot);
    return spawn(process.execPath,[__filename,'client',root,key,slot],opts);
  };
  return require('../app/server/jobs');
}
const role=(key,desktop=false)=>({name:key,task:'offline '+key,node:(desktop?'agydesk':prefix)+key.at(-1),model:desktop?'':key});
const team=(key,roles=[role(key)])=>({id:key,name:key,goal:'isolated QA',stages:[{name:'profile work',roles}]});
const start=(jobs,key,roles)=>jobs.startJob({team:team(key,roles),task:'synthetic '+key}).id;
const status=(jobs,id)=>jobs.jobStatus({id});
async function terminal(jobs,id,expected='succeeded'){
  let j;
  await until(()=>!!(j=status(jobs,id)).endedAt,'terminal '+id);
  assert.equal(j.status,expected,j.reason||j.stages[0].roles.find(r=>r.reason)?.reason||j.status);
  if(expected==='succeeded')require('../app/server/handoffs').verify(jobs.jobDir(id),j,0);
  return j;
}
function child(){
  const jobs=prepare();
  process.on('message',m=>{
    if(m.stop)return process.disconnect();
    if(m.crash)return process.exit(27);
    try{process.send({key:m.key,id:start(jobs,m.key)})}
    catch(e){process.send({error:e.message})}
  });
  process.send({ready:true});
}
const fork=cp.fork;
async function host(){
  const env={};
  for(const k of ['SYSTEMROOT','WINDIR','COMSPEC','OS','SYSTEMDRIVE','PATHEXT'])if(process.env[k])env[k]=process.env[k];
  const proc=fork(__filename,['host',root],{env,cwd:root,windowsHide:true,execArgv:[],stdio:['ignore','ignore','inherit','ipc']});
  const exit=new Promise(yes=>proc.once('exit',yes));
  const queue=[];
  proc.on('message',r=>queue.push(r));
  async function next(){
    await until(()=>queue.length||proc.exitCode!==null,'host response');
    const r=queue.shift();assert.ok(r&&!r.error,r?.error||'lost host');return r;
  }
  assert.equal((await next()).ready,true);
  return {pid:proc.pid,async run(key){proc.send({key});const r=await next();assert.equal(r.key,key);return r.id},
    async close(crash=false){if(proc.connected)proc.send(crash?{crash:true}:{stop:true});assert.equal(await exit,crash?27:0)}};
}
const ticket=(slot,pid)=>fs.readdirSync(p.join(jobRoot,'queue-agy_acc'+slot))
  .filter(n=>new RegExp('^[0-9]{12}-'+pid+'-').test(n)).length;
const checks=[],rounds=[];
function pass(label,condition=true){assert.ok(condition,label);checks.push(label)}
async function main(){
  for(const n of [1,2,3])for(const d of ['.gemini','.antigravity','AppData/Local','AppData/Roaming'])
    fs.mkdirSync(p.join(home(n),d),{recursive:true});
  fs.mkdirSync(p.join(root,'agy/bin'),{recursive:true});
  fs.writeFileSync(p.join(root,'agy/bin/agy.exe'),'fixture-only',{flag:'wx'});
  const jobs=prepare(),runner=require('../app/server/runners');
  const api=require('../app/server/index');
  const rpc=async(name,args)=>{
    const result=await api.call({name,arguments:args},true);
    assert(!result.isError,result.content[0]?.text);return result.structuredContent;
  };
  const ids=[1,2,3].flatMap(n=>[prefix+n,'agydesk'+n]);
  pass('all CLI and desktop aliases retain one independent-review group',
     ids.every(a=>ids.every(b=>jobs.sameAccount(a,b)&&jobs.sameAccount(a.toUpperCase(),b))));
  pass('AGY identity does not collapse into Gemini web, Codex or reviewer groups',
     ids.every(a=>['gemini_web1','codex_main','doubao'].every(b=>!jobs.sameAccount(a,b))));
  pass('unregistered fourth CLI and desktop slots are rejected', ['agy_acc4','agydesk4'].every(node=>{
    assert.throws(()=>start(jobs,'na',[{...role('unused1'),node}]));return true;
  }));
  pass('three distinct profile roots ready', [1,2,3].every(n=>runner.available(prefix+n)));
  for(const rel of ['.gemini','.antigravity','AppData/Local','AppData/Roaming','']){
    const dir=p.join(home(3),rel),save=dir+'.parked';
    assert.equal(fs.realpathSync.native(dir),dir);assert.ok(dir.startsWith(root+p.sep));
    fs.renameSync(dir,save);
    try{
      fs.symlinkSync(p.join(home(1),rel),dir,process.platform==='win32'?'junction':'dir');
      try{
        pass('refuse redirected '+(rel||'profile root'),!runner.available('agy_acc3')&&runner.available('agy_acc1'));
        await assert.rejects(runner.runNode({node:'agy_acc3',model:'r1-main3',prompt:'offline',cwd:root}),/独立配置目录/);
      }finally{
        assert.ok(fs.lstatSync(dir).isSymbolicLink());fs.unlinkSync(dir);
      }
    }finally{fs.renameSync(save,dir)}
  }
  let second=await host();
  try{
    for(let r=1;r<=5;r++){
      const tag='r'+r+'-',keys=[1,2,3].map(n=>tag+'main'+n),queued=tag+'queued1',after=tag+'after1';
      const test=(label,v=true)=>pass(tag+label,v);
      const t=team(tag+'team',keys.map(k=>role(k)));
      const data={version:1,active:t.id,teams:[t],nodes:t.stages[0].roles.map(x=>({id:x.node,name:x.node,models:[x.model],note:''}))};
      const saved=await rpc('save_studio',{revision:r-1,data});assert.equal(saved.revision,r);
      const submitted=await rpc('run_teams',{revision:r,task:'isolated batch '+r,teams:[t.id]});
      const batch=submitted.jobs[0].id;
      const assertActive=()=>keys.every(k=>present(k,'enter')&&!present(k,'leave'));
      await until(()=>assertActive()||status(jobs,batch).endedAt,'three running clients');
      test('all three reached the barrier before any release',assertActive());
      const peer=await second.run(queued);
      await until(()=>ticket(1,second.pid)===1,'cross-process queue');
      const desk=start(jobs,tag+'desk1',[role(tag+'desk1',true)]);
      await until(()=>ticket(1,process.pid)===2,'desktop alias queue');
      test('second process and desktop wait for slot 1',
        status(jobs,peer).stages[0].roles[0].status==='queued'&&
        status(jobs,desk).stages[0].roles[0].status==='queued'&&!present(queued,'enter'));
      const cancel=start(jobs,tag+'cancel2');
      await until(()=>ticket(2,process.pid)===2,'same-process queue');
      assert.equal(jobs.cancelJob({id:cancel}).cancelRequested,true);
      await terminal(jobs,cancel,'cancelled');
      test('cancelling queued role causes no launch or intake',!present(tag+'cancel2','enter')&&
        !fs.existsSync(p.join(jobs.jobDir(cancel),'take-0-0.json'))&&assertActive());
      const dying=await host();
      let abandoned;
      try{
        abandoned=await dying.run(tag+'dead3');
        await until(()=>ticket(3,dying.pid)===1,'slot 3 dead contender');
      }finally{await dying.close(true)}
      const stopped=await terminal(jobs,abandoned,'blocked');
      test('dead peer is blocked without launching or retrying',stopped.ownerExited&&
        !present(tag+'dead3','enter')&&assertActive());
      publish(keys[0],'release');
      await until(()=>present(queued,'enter'),'next process acquires slot 1');
      test('slot 1 continues while both unrelated slots remain active',
        present(keys[0],'leave')&&!present(keys[1],'leave')&&!present(keys[2],'leave')&&
        status(jobs,desk).stages[0].roles[0].status==='queued');
      for(const key of [...keys.slice(1),queued])publish(key,'release');
      const done=await terminal(jobs,batch);
      const peerDone=await terminal(jobs,peer);
      test('sealed parent and peer results match their input rows',
        done.stages[0].roles.every((x,j)=>x.text==='offline '+keys[j])&&peerDone.stages[0].roles[0].text==='offline '+queued);
      let handoff;
      await until(()=>!!(handoff=status(jobs,desk).stages[0].roles[0].handoff),'desktop enters slot');
      const follower=start(jobs,after);
      await until(()=>ticket(1,process.pid)===2,'CLI waits behind desktop');
      test('same-slot CLI waits for desktop handoff',!present(after,'enter')&&
        status(jobs,follower).stages[0].roles[0].status==='queued');
      jobs.submitHandoff({id:desk,ticket:handoff.id,text:'offline desktop receipt'});
      await terminal(jobs,desk);
      await until(()=>present(after,'enter'),'CLI starts after desktop');
      publish(after,'release');await terminal(jobs,follower);
      const intervals=[...keys,queued,after].map(k=>{
        const entry=read(k,'enter'),leave=read(k,'leave');
        assert.equal(entry.job,leave.job);assert.equal(entry.pid,leave.pid);assert.ok(entry.at<leave.at);
        assert.equal(entry.job,k===queued?peer:k===after?follower:batch);
        return {slot:Number(k.at(-1)),key:k,job:entry.job,pid:entry.pid,startUs:entry.at,endUs:leave.at};
      });
      const bySlot=n=>intervals.filter(x=>x.slot===n);
      const peak=rows=>Math.max(...rows.map(x=>rows.filter(y=>y.startUs<=x.startUs&&y.endUs>x.startUs).length));
      const mainRows=intervals.slice(0,3);
      const overlapUs=Math.min(...mainRows.map(x=>x.endUs))-Math.max(...mainRows.map(x=>x.startUs));
      const globalPeak=peak(intervals),slotPeaks=[1,2,3].map(n=>peak(bySlot(n)));
      test('three distinct client processes had positive measured overlap',globalPeak===3&&
        overlapUs>0&&new Set(mainRows.map(x=>x.pid)).size===3&&slotPeaks.every(n=>n===1));
      test('only five planned CLI invocations completed',
        fs.readdirSync(root).filter(k=>k.startsWith(tag)&&k.endsWith('.enter')).length===5&&
        !present(tag+'cancel2','enter')&&!present(tag+'dead3','enter'));
      rounds.push({round:r,globalPeak,slotPeaks,overlapUs,intervals,
        jobs:{batch,peer,cancel,desk,abandoned,follower},hosts:[process.pid,second.pid,dying.pid]});
    }
  }finally{await second.close()}
  pass('network and external providers disabled',network===0);
}
async function execute(){
  if(mode==='client')return fake();
  if(mode==='host')return child();
  assert(!mode);
  try{await main()}
  finally{
    publish('all','stop');
    assert.equal(fs.realpathSync.native(root),root);assert.equal(p.dirname(root),reportRoot);
    fs.rmSync(root,{recursive:true,maxRetries:5});
  }
  const report={at:new Date().toISOString(),scope:'Isolated TeamStudio jobs, real child processes with a simulated agy executable. Synthetic profile slots only.',
    passed:checks.length,checks,rounds,cliInvocations:rounds.reduce((n,r)=>n+r.intervals.length,0),
    perSlot:[1,2,3].map(n=>rounds.flatMap(r=>r.intervals).filter(x=>x.slot===n).length),
    desktops:rounds.length,cancelledInvocations:0,abandonedInvocations:0,external:network,realModelCalls:0,actualHostWrites:0};
  const out=p.join(reportRoot,'rc42-agy-parallel.json');
  if(fs.existsSync(out))assert(fs.realpathSync.native(out)===out&&fs.lstatSync(out).nlink===1);
  fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
  console.log(report.passed+' PASS, '+report.cliInvocations+' isolated CLI calls, slot peaks 1/1/1, total peak 3, external '+network);
}
execute().catch(e=>{console.error(e.stack);process.exitCode=1});
