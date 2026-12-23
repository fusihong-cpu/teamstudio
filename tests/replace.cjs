'use strict';
const {Worker,isMainThread,workerData}=require('node:worker_threads');
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {replaceSynced,waitForPublisher}=require('../app/server/studio-lock');
const record=n=>JSON.stringify({version:n,text:'T'.repeat(3000)});
if(!isMainThread){
 const {file,slot,guarded}=workerData,a=new Int32Array(slot);
 Atomics.store(a,0,1);Atomics.notify(a,0);
 while(Atomics.load(a,0)===1){
   try{
     if(guarded)waitForPublisher(file);
     const data=JSON.parse(fs.readFileSync(file,'utf8'));
     if(!Number.isSafeInteger(data.version)||data.text!=='T'.repeat(3000))Atomics.add(a,3,1);
     Atomics.add(a,1,1);
   }catch{Atomics.add(a,2,1)}
 }
}else{
 const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-rename-'));
 const file=p.join(home,'status.json'),tmp=p.join(home,'once.tmp');
 const original=fs.renameSync,checks=[],stats=[];
 const check=(label,v)=>{assert.ok(v,label);checks.push(label)};
 const publish=(name,data)=>{
   const fd=fs.openSync(name,'wx',0o600);
   try{fs.writeFileSync(fd,data);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 };
 async function stress(guarded){
   const slot=new SharedArrayBuffer(16),a=new Int32Array(slot);
   const peer=new Worker(__filename,{workerData:{file,slot,guarded},resourceLimits:{maxOldGenerationSizeMb:18}});
   const done=new Promise((resolve,reject)=>{peer.once('error',reject);peer.once('exit',resolve)});
   const errors={},real=fs.renameSync;
   let missed=0,completed=0,attempts=0;
   fs.renameSync=(...args)=>{
      attempts++;
      try{return real(...args)}
      catch(e){errors[e.code]=(errors[e.code]||0)+1;throw e}
   };
   try{
     Atomics.wait(a,0,0,4000);assert.equal(Atomics.load(a,0),1);
     for(let i=1;i<=250;i++){
       const bytes=record(i);publish(tmp,bytes);
       try{
         if(guarded)replaceSynced(tmp,file,bytes);else fs.renameSync(tmp,file);
         completed++;
       }catch(e){
         if(!['EPERM','EACCES','EBUSY'].includes(e.code))throw e;
         assert.equal(fs.readFileSync(tmp,'utf8'),bytes);
         assert.equal(fs.realpathSync.native(tmp),tmp);
         fs.unlinkSync(tmp);missed++;
       }
     }
   }finally{fs.renameSync=real;Atomics.store(a,0,2);await done}
   const data={guarded,completed,missed,attempts,errors,reads:a[1],readErrors:a[2],invalid:a[3]};
   stats.push(data);console.log(JSON.stringify(data));
   check('并发读取只得到完整版本 '+guarded,a[1]>0&&a[3]===0&&completed+missed===250);
   if(guarded)check('250 次替换都完成且无读取异常和残留',completed===250&&a[2]===0&&!fs.existsSync(file+'.replacing'));
 }
 async function main(){
   assert.equal(process.platform,'win32');publish(file,record(0));
   if(process.argv.includes('--stress')){
     await stress(false);await stress(true);
     const target=p.join(__dirname,'../evidence/status-race.json');
     assert.equal(fs.realpathSync.native(p.dirname(target)),p.dirname(target));
     if(!fs.existsSync(target))fs.writeFileSync(target,JSON.stringify({scope:'Windows synthetic Node reader + 500 local fsynced replacements; both reader and writer changed in guarded arm; no provider or account usage.',stats},null,2)+'\n',{flag:'wx'});
     return;
   }
   function run(code,op){
      const expected=record(33);
      fs.writeFileSync(file,record(11));publish(tmp,expected);
      let calls=0,failed=false;
      fs.renameSync=(x,y)=>{
        calls++;
        if(calls===1||op==='permanent'){
           if(op==='write')fs.writeFileSync(x,record(44));
           if(op==='switch'){const alt=p.join(home,'other.tmp');publish(alt,record(55));original(alt,y)}
           if(op==='ack-lost')original(x,y);
           throw Object.assign(Error('isolated replacement fixture'),{code});
        }
        if(op==='tamper')fs.writeFileSync(y+'.replacing','foreign note');
        return original(x,y);
      };
      try{replaceSynced(tmp,file,expected)}catch{failed=true}
      finally{fs.renameSync=original}
      const actual=JSON.parse(fs.readFileSync(file,'utf8')).version;
      if(!failed)check('同一次短占用后写回 '+code,calls===2&&actual===33&&!fs.existsSync(tmp));
      else if(op==='permanent')check('永久占用有界失败',calls===6&&actual===11);
      else check('不重做原位发布 '+op,calls===1&&actual===({switch:55,'ack-lost':33}[op]||11));
      if(fs.existsSync(tmp)){assert.equal(fs.realpathSync.native(tmp),tmp);fs.unlinkSync(tmp)}
      return failed;
   }
   for(const code of ['EPERM','EACCES','EBUSY'])assert.equal(run(code,'temporary'),false);
   for(const op of ['write','switch','ack-lost','permanent'])assert.equal(run('EPERM',op),true);
   assert.equal(run('EIO','device'),true);
   const hint=file+'.replacing';
   check('失败正常回收提示',!fs.existsSync(hint));
   publish(hint,'');
   const st=fs.lstatSync(hint,{bigint:true}),when=performance.now();
   waitForPublisher(file);
   check('提示残留也能回读原件',performance.now()-when<1500&&JSON.parse(fs.readFileSync(file,'utf8')).version===11);
   assert.equal(run('EPERM','stale'),false);
   check('不会清理未归属的提示',fs.lstatSync(hint,{bigint:true}).ino===st.ino);
   fs.unlinkSync(hint);
   assert.equal(run('EPERM','tamper'),false);
   check('不会清理已被外部修改的提示',fs.readFileSync(hint,'utf8')==='foreign note');
   const evidence={checks,passed:checks.length,scope:'Fault injection on an isolated temporary file. No job retry or provider call.',outbound:0};
   fs.writeFileSync(p.join(__dirname,'../evidence/replace.json'),JSON.stringify(evidence,null,2)+'\n');
   console.log('PASS',checks.length,'bounded replacements');
 }
 main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
   fs.renameSync=original;
   if(fs.realpathSync.native(home)===home&&p.dirname(home)===temp&&p.basename(home).startsWith('ts-rename-'))
     fs.rmSync(home,{recursive:true,force:true,maxRetries:5});
 });
}
