'use strict';
// Drive for Desktop is a sync surface. A local checksum never proves upload.
// No caller can provide a source path, destination path, executable or URL.
const p=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),jobs=require('./jobs');
const {regular,publish,sha,verify,roleEvidence}=require('./handoffs');
const {formats}=require('./creative');
const {isDeepStrictEqual:same}=require('node:util');
const home=process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA;
const base=p.join(home,'TeamStudioLocal'),settings=p.join(base,'drive-anchor.json');
function ensure(ok){if(!ok)throw Error('archive mismatch')}
function directory(f,create=false){
 if(create)try{fs.mkdirSync(f,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
 const st=fs.lstatSync(f);
 ensure(st.isDirectory()&&!st.isSymbolicLink()&&p.resolve(fs.realpathSync.native(f)).toLowerCase()===p.resolve(f).toLowerCase());
 return f;
}
function driveRoot(){
 if(process.env.STUDIO_STORAGE_ROOT)return p.join(home,'fixture-drive');
 const configured=String(process.env.TEAMSTUDIO_DRIVE_ROOT||'').trim();
 return configured&&p.isAbsolute(configured)?configured:null;
}
function drive(){
 const d=driveRoot();
 ensure(Boolean(d));
 directory(d);
 const a=regular(settings,400);
 ensure(typeof a.account==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(a.account)&&/^[0-9a-f]{64}$/.test(a.marker)&&fs.readdirSync(d).some(name=>/\.gdoc$/i.test(name)&&sha(p.parse(name).name)===a.marker));
 return d;
}
function state(){
 try{drive();return {mounted:true,matched:true}}
 catch{const d=driveRoot();return {mounted:Boolean(d&&fs.existsSync(d)),matched:false}}
}
async function digest(file,bytes){
 const regular=()=>{const f=fs.lstatSync(file,{bigint:true});ensure(f.isFile()&&!f.isSymbolicLink()&&f.nlink===1n&&f.size===BigInt(bytes));return [f.dev,f.ino,f.size,f.mtimeNs].join('.')};
 const old=regular(),h=crypto.createHash('sha256');
 for await(const buf of fs.createReadStream(file))h.update(buf);
 ensure(regular()===old);return h.digest('hex');
}
function get({id,stage,index}){
 ensure(Number.isInteger(stage)&&stage>=0&&Number.isInteger(index)&&index>=0);
 const j=jobs.jobStatus({id}),r=j.stages[stage].roles[index],a=r.artifact,folder=jobs.jobDir(id);
 ensure(j.status==='succeeded'&&j.recordFormat===4&&r.status==='succeeded'&&roleEvidence(r)===r.resultDigest);
 for(let i=0;i<j.stages.length;i++)verify(folder,j,i);
 ensure(a&&Number.isSafeInteger(a.bytes)&&a.bytes>32&&a.bytes<=512*1024*1024&&/^[a-f0-9]{64}$/.test(a.sha256));
 ensure(formats[r.node]?.includes(a.format)&&a.format!=='html');
 const src=directory(p.join(folder,'stage-'+stage+'-role-'+index)),out=directory(p.join(src,'exports'));
 ensure(same(regular(p.join(src,'creative-verified.json')),a)&&typeof a.path==='string'&&
   a.path===p.join(out,p.basename(a.path))&&p.basename(a.path).toLowerCase()==='deliverable.'+a.format);
 const key=sha([j.id,stage,index,a.sha256,a.format,a.bytes,r.resultDigest,regular(settings,400).marker]);
 const dest=p.join('TeamStudio','作品',j.id,stage+'-'+index+'-'+a.sha256.slice(0,12)+'.'+a.format);
 return {a,key,dest,src};
}
async function archive(q){
 const {action}=q;
 ensure(['preview','save','verify'].includes(action));
 const d=drive(),{a,key,dest,src}=get(q);
 const summary={bytes:a.bytes,format:a.format,digest:a.sha256,key,relative:dest,remoteVerified:false};
 if(action==='preview')return summary;
 ensure(q.key===key);
 const finish=p.join(src,'archive.local.json');
 const target=p.join(d,dest),intent=p.join(src,'archive.intent.json');
 const exists=f=>!!fs.lstatSync(f,{throwIfNoEntry:false});
 function parent(create){
  let cur=d;
  for(const sub of p.dirname(dest).split(p.sep))cur=directory(p.join(cur,sub),create);
  ensure(cur===p.dirname(target));
 }
 if(action==='verify'||exists(finish)||exists(intent)){
   // The copy may have completed without the final receipt. Neither readback
   // nor another Save is permission for another write to the sync drive.
   const note=regular(intent),info=exists(finish)?regular(finish):null;
   ensure(note.key===key&&Number.isFinite(Date.parse(note.at)));
   parent(false);
   if(info){
     ensure(info.key===key&&info.relative===dest&&info.digest===a.sha256&&info.bytes===a.bytes&&
       info.format===a.format&&info.localVerified===true&&info.remoteVerified===false&&Number.isFinite(Date.parse(info.at)));
   }else ensure(await digest(a.path,a.bytes)===a.sha256);
   ensure(await digest(target,a.bytes)===a.sha256);
   parent(false);
   ensure(drive()===d&&get(q).key===key&&same(regular(intent),note));
   if(info)ensure(same(regular(finish),info));
   return {...summary,localVerified:true,existing:true,...(info?{at:info.at}:{recovered:true})};
 }
 const snapshot=p.join(src,'archive-'+crypto.randomUUID()+'.tmp');
 ensure(!exists(target));
 try{
  fs.copyFileSync(a.path,snapshot,fs.constants.COPYFILE_EXCL);
  ensure(await digest(snapshot,a.bytes)===a.sha256&&await digest(a.path,a.bytes)===a.sha256);
  ensure(get(q).key===key&&drive()===d);
  parent(true);ensure(!exists(target));
  publish(intent,{key,at:new Date().toISOString()});
  parent(false);
  ensure(get(q).key===key&&drive()===d&&regular(intent).key===key);
  fs.copyFileSync(snapshot,target,fs.constants.COPYFILE_EXCL);
  ensure(drive()===d&&await digest(target,a.bytes)===a.sha256);
  const row={...summary,localVerified:true,at:new Date().toISOString()};
  publish(finish,row);
  return row;
 }finally{try{fs.unlinkSync(snapshot)}catch{}}
}
module.exports={state,archive};
