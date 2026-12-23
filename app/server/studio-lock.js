'use strict';
// Keep the old canonical studio.lock name, but publish a complete marker in
// one link. The second name is a single-owner ticket for this generation.
// Reclaiming requires both proof the owner exited and winning a rename of
// that exact ticket. Two rescuers can never unlink the next writer's lock.
const fs=require('node:fs'),p=require('node:path'),{randomUUID}=require('node:crypto');
const brand='TeamStudio/storage-v1:';
const key='[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const marker=new RegExp('^'+brand+'('+key+')$');
const ticket=new RegExp('^studio\\.('+key+')\\.([1-9][0-9]{0,9})\\.('+key+')\\.claim$');
const owner=(dir,id)=>p.join(dir,'studio.'+id+'.'+process.pid+'.'+randomUUID()+'.claim');
const temp=(dir,id)=>p.join(dir,'studio.'+id+'.tmp');
const busy=()=>{throw Object.assign(Error('configuration is in use'),{code:'EEXIST'})};
function pair(lock,claim){
 const both=[lock,claim].map(f=>fs.lstatSync(f,{bigint:true}));
 if(!both.every(x=>x.isFile()&&!x.isSymbolicLink()&&x.nlink===2n&&x.ino!==0n)||
    both[0].dev!==both[1].dev||both[0].ino!==both[1].ino)busy();
}
function gone(pid){
 if(!Number.isSafeInteger(pid)||pid<=0||pid>2147483647||pid===process.pid)return false;
 try{process.kill(pid,0);return false} // zero checks existence; it does not terminate
 catch(e){return e.code==='ESRCH'}
}
function recover(lock,dir){
 const st=fs.lstatSync(lock);
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==2||st.size!==brand.length+36)busy();
 const id=marker.exec(fs.readFileSync(lock,'utf8'))?.[1];
 if(!id)busy();
 const names=fs.readdirSync(dir).map(s=>ticket.exec(s)).filter(m=>m&&m[1]===id);
 if(names.length!==1||!gone(Number(names[0][2])))busy();
 const previous=p.join(dir,names[0][0]),current=owner(dir,id);
 pair(lock,previous);
 fs.renameSync(previous,current); // a competing process races on this exact, never-reused name
 pair(lock,current);
 // An interrupted rescue leaves a new, identifiable ticket for the next restart.
 const abandoned=temp(dir,id),pending=fs.lstatSync(abandoned,{throwIfNoEntry:false});
 if(pending&&pending.isFile()&&!pending.isSymbolicLink()&&pending.nlink===1)
   fs.unlinkSync(abandoned); // never read or promote a pending revision
 fs.unlinkSync(lock);fs.unlinkSync(current);
}
function acquire(dir){
 const id=randomUUID(),claim=owner(dir,id),lock=p.join(dir,'studio.lock');
 if(fs.lstatSync(lock,{throwIfNoEntry:false})){
   try{recover(lock,dir)}catch{busy()}
 }
 const fd=fs.openSync(claim,'wx',0o600);
 let linked=false;
 try{
   try{fs.writeFileSync(fd,brand+id);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
   fs.linkSync(claim,lock); // a winner since the initial inspection always prevails
   linked=true;pair(lock,claim);
   return {temp:temp(dir,id),release(){pair(lock,claim);fs.unlinkSync(lock);fs.unlinkSync(claim)}};
 }finally{
   if(!linked)fs.unlinkSync(claim);
 }
}
// A busy Windows reader can starve even a bounded burst of renames. Only in
// that case ask readers of this one file to yield. This is NOT a lock: no
// data, authorization, recovery or retry decision ever relies on the hint.
const pause=new Int32Array(new SharedArrayBuffer(4));
function waitForPublisher(file){
 if(process.platform!=='win32')return;
 const hint=file+'.replacing';
 for(const delay of [3,6,12,24,50,60]){
   let st;
   try{st=fs.lstatSync(hint,{throwIfNoEntry:false})}catch{return}
   if(!st||!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size!==0||
       Math.abs(Date.now()-st.mtimeMs)>500)return;
   Atomics.wait(pause,0,0,delay);
 }
 // Even after a crash, read the last atomic version; never return "missing".
}
function hintReaders(target){
 const file=target+'.replacing';
 let mine;
 try{
   const fd=fs.openSync(file,'wx',0o600);
   try{mine=fs.fstatSync(fd,{bigint:true})}finally{fs.closeSync(fd)}
 }catch{return}
 return ()=>{
   try{
     const st=fs.lstatSync(file,{bigint:true});
     if(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.size===0n&&
        mine.ino!==0n&&mine.ino===st.ino&&mine.dev===st.dev&&mine.birthtimeNs===st.birthtimeNs)
       fs.unlinkSync(file);
   }catch{} // best effort; a leftover expires without granting any capability
 };
}
// Windows can refuse atomic replacement while a second window holds the
// old file open for reading. Never rerun the operation which produced the
// data. Retry only this rename of the same complete, already-synced bytes.
function replaceSynced(staged,target,data){
 if(process.platform!=='win32')return fs.renameSync(staged,target);
 const stat=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
 const initial=stat(staged),old=stat(target);
 const unchanged=(x,y)=>!x?!y:!!y&&y.isFile()&&!y.isSymbolicLink()&&y.nlink===1n&&
   x.ino!==0n&&y.ino===x.ino&&y.dev===x.dev&&y.size===x.size&&y.mtimeNs===x.mtimeNs;
 const delays=[2,5,12,25,50];
 let release;
 try{for(let i=0;;i++){
   try{return fs.renameSync(staged,target)}
   catch(e){
     if(i===delays.length||!['EACCES','EPERM','EBUSY'].includes(e.code)||!initial||
        p.dirname(staged)!==p.dirname(target))throw e;
     if(i===0)release=hintReaders(target);
     Atomics.wait(pause,0,0,delays[i]);
     if(!unchanged(initial,stat(staged))||!unchanged(old,stat(target))||
         !fs.readFileSync(staged).equals(Buffer.from(data)))throw e;
   }
 }}finally{release?.()}
}
module.exports={acquire,replaceSynced,waitForPublisher};
