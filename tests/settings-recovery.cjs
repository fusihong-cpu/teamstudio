'use strict';
// Only freshly spawned fixture processes exit while holding this suite's own
// synthetic store. The real Studio and its preferences are never opened.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises'),{createHash}=require('node:crypto');
const rootArg=process.argv[2],mode=process.argv[3];
const hash=b=>createHash('sha256').update(b).digest('hex');
const read=f=>fs.readFileSync(f,'utf8');
const root=rootArg||fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'ts-recover-'));
const store=p.join(root,'TeamStudioLocal'),file=p.join(store,'studio-v41.json'),lock=p.join(store,'studio.lock');
const flag=key=>p.join(root,key);
const forbidden=()=>{throw Error('network and external handlers unavailable in this test')};
const state=()=>JSON.parse(read(file));
const settings={version:1,workflow:{mode:'sequence',policy:'local',retries:1,fallback:false},local:null};
const checkNames=[];
const check=(name,ok)=>{assert.ok(ok,name);checkNames.push(name)};
const claims=()=>fs.readdirSync(store).filter(n=>n==='studio.lock'||n.endsWith('.claim')||n.endsWith('.tmp'));
function pause(key){
 fs.writeFileSync(flag(key+'-ready'),'',{flag:'wx'});
 const waitArea=new Int32Array(new SharedArrayBuffer(4));
 for(let i=0;i<1000;i++){
  if(fs.existsSync(flag(key+'-release')))return;
  Atomics.wait(waitArea,0,0,20);
 }
 throw Error('fixture barrier timeout');
}
async function child(){
 assert.equal(fs.realpathSync.native(root),root);
 assert.match(p.basename(root),/^ts-recover-[A-Za-z0-9]{6}$/);
 for(const key of ['STUDIO_STORAGE_ROOT','USERPROFILE','HOME','APPDATA','LOCALAPPDATA'])assert.equal(process.env[key],root);
 global.fetch=forbidden;
 require('node:net').Socket.prototype.connect=forbidden;
 for(const name of ['spawn','spawnSync','exec','execFile','fork'])require('node:child_process')[name]=forbidden;
 const api=require('../app/server/index');
 const rename=fs.renameSync,kill=process.kill;
 process.kill=(pid,signal)=>{
   assert.equal(signal,0);assert.ok(pid>0);
   if(mode==='uncertain')throw Object.assign(Error('unknown'),{code:'EPERM'});
   return kill(pid,0);
 };
 fs.renameSync=(from,to)=>{
   if(to===file){
     assert.match(p.basename(from),/^studio\.[0-9a-f-]{36}\.tmp$/);
     if(mode==='pre')process.exit(41);
     if(mode==='winner')pause('writer');
     rename(from,to);
     if(mode==='post')process.exit(42);
     return;
   }
   if(to.endsWith('.claim')){
     if(mode==='old-reader')pause('reader');
     rename(from,to);
     if(mode==='lost-rescue')process.exit(43);
     return;
   }
   return rename(from,to);
 };
 const previous=await api.call({name:'load_studio'},true);
 const rev=previous.structuredContent.revision;
 const data={version:1,teams:[],nodes:[],active:mode,settings};
 const put=await api.call({name:'save_studio',arguments:{revision:rev,data}},true);
 console.log(JSON.stringify({ok:!put.isError,revision:put.structuredContent?.revision||null}));
}
function writer(key,expect=0){
 const env={};
 for(const v of ['SYSTEMROOT','WINDIR'])if(process.env[v])env[v]=process.env[v];
 for(const v of ['STUDIO_STORAGE_ROOT','USERPROFILE','HOME','APPDATA','LOCALAPPDATA','TEMP','TMP'])env[v]=root;
 const task=spawn(process.execPath,['--max-old-space-size=32',__filename,root,key],{
   cwd:root,windowsHide:true,shell:false,env,stdio:['ignore','pipe','pipe']});
 return new Promise((resolve,reject)=>{
   let out='',err='';
   task.stdout.on('data',b=>out+=b);task.stderr.on('data',b=>err+=b);
   task.once('error',reject);
   task.once('close',code=>{
     try{assert.equal(code,expect,err.slice(0,150)||key);resolve(code===0?JSON.parse(out):code)}
     catch(e){reject(e)}
   });
 });
}
async function until(key){
 for(let i=0;i<600;i++){if(fs.existsSync(flag(key+'-ready')))return;await wait(20)}
 throw Error('fixture not ready');
}
const release=key=>fs.writeFileSync(flag(key+'-release'),'',{flag:'wx'});
async function main(){
 await writer('pre',41);
 check('首次写入前退出：读不到未提交版本',!fs.existsSync(file)&&claims().length===3);
 const claimed=hash(read(lock));
 check('进程身份未知不可接管',!(await writer('uncertain')).ok&&hash(read(lock))===claimed&&claims().length===3);
 await writer('lost-rescue',43);
 check('回收者换票后意外退出，仍仅有一个可识别持有者',claims().length===3&&hash(read(lock))===claimed);
 check('后续新进程能接着抢救，仅提交本次修订',(await writer('first')).revision===1&&state().data.active==='first'&&!claims().length);
 await writer('post',42);
 check('提交后退出：只有完整的新版本',state().revision===2&&state().data.active==='post'&&claims().length===2);
 check('再次保存成功且保留最初版本',(await writer('third')).revision===3&&JSON.parse(read(p.join(store,'studio-v41.first.json'))).data.active==='first');
 await writer('pre',41);
 check('替换前退出不提升版本',state().revision===3&&state().data.active==='third'&&claims().length===3);
 const stale=writer('old-reader');
 await until('reader');
 const winning=writer('winner');
 await until('writer');
 const active=hash(read(lock));
 release('reader');
 check('旧票据上的迟到回收者不能抢走新锁',!(await stale).ok&&hash(read(lock))===active&&state().revision===3);
 fs.utimesSync(lock,new Date(0),new Date(0));
 check('活写者即使修改时间异常久远也不能被抢',!(await writer('live')).ok&&hash(read(lock))===active);
 release('writer');
 check('同时恢复只有一次提交，内容来自胜方',(await winning).revision===4&&state().data.active==='winner'&&state().revision===4);
 check('成功保存后独占票与暂存文件均释放',!claims().length);
 fs.writeFileSync(lock,'',{flag:'wx'});fs.writeFileSync(p.join(store,'studio.tmp'),'legacy',{flag:'wx'});
 check('无法辨认的旧版锁和暂存不接管、不覆盖',!(await writer('legacy')).ok&&read(lock)===''&&read(p.join(store,'studio.tmp'))==='legacy'&&state().revision===4);
 fs.writeFileSync(lock,'TeamStudio/storage-v1:550e8400-e29b-41d4-a716-446655440000');
 check('单独伪标记缺少配对票据，拒绝回收',!(await writer('partial')).ok&&fs.existsSync(lock));
 const report={isolated:true,network:0,appliesTo:'process exits on a local hard-link volume, not whole-disk failure',passed:checkNames.length,checks:checkNames,
   hashes:Object.fromEntries(['index.js','studio-lock.js'].map(n=>[n,hash(read(p.join(__dirname,'../app/server',n)))]))};
 fs.writeFileSync(p.join(__dirname,'../evidence/settings-recovery.json'),JSON.stringify(report,null,2)+'\n');
 console.log('PASS',checkNames.length,'independent process recovery checks');
}
if(rootArg)child().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,310))});
else main().then(()=>{
 const temp=fs.realpathSync.native(os.tmpdir());
 assert.equal(p.dirname(root),temp);assert.equal(fs.realpathSync.native(root),root);assert.match(p.basename(root),/^ts-recover-[A-Za-z0-9]{6}$/);
 fs.rmSync(root,{recursive:true,force:false});
}).catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,310))});
