'use strict';
// Local helper. No browser launch, model calls, clipboard, directory-wide download scanning or network.
const fs=require('node:fs'),p=require('node:path'),{createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {isDeepStrictEqual:same}=require('node:util');
const home=process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA;
const base=p.join(home||'.','TeamStudioLocal'),jobs=p.join(base,'jobs');
const installations=['app-4.2.12','app-4.2.11','app-4.2.10','app-4.2.9','app-4.2.8','app-4.2.7','app-4.2.6','app-4.2.5','app-4.2.4','app-4.2.3'].map(name=>p.join(base,name));
const uid='[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const refRe=new RegExp('^('+uid+')\\.([0-9]|[12][0-9]|3[01])\\.([0-9]|[1-5][0-9]|6[0-3])$');
const sha=b=>createHash('sha256').update(b).digest('hex');
const pins={
 "server/creative.js":"cc65efe33874e3f8cfdc91df6d88bed494c3338d818a0432066c67a14d01f308",
 "app-4.2.12/server/web-director.js":"2442ed03268a17f8ddab7c4c457ffd4dc5782d91a0b8c6e7f5aad2d62ae92157",
 "app-4.2.11/server/web-director.js":"5452157308a681e2b6706089cdcc4a87366fdb8702f721ed615caf09ed419d6b",
 "app-4.2.10/server/web-director.js":"5452157308a681e2b6706089cdcc4a87366fdb8702f721ed615caf09ed419d6b",
 "app-4.2.9/server/web-director.js":"5452157308a681e2b6706089cdcc4a87366fdb8702f721ed615caf09ed419d6b",
"app-4.2.8/server/web-director.js":"5452157308a681e2b6706089cdcc4a87366fdb8702f721ed615caf09ed419d6b",
"app-4.2.7/server/web-director.js":"5452157308a681e2b6706089cdcc4a87366fdb8702f721ed615caf09ed419d6b",
 "app-4.2.6/server/web-director.js":"5452157308a681e2b6706089cdcc4a87366fdb8702f721ed615caf09ed419d6b",
 "app-4.2.5/server/web-director.js":"3657404ec0c2c7bf09562127e6d0c12504a71117c9cd29538ab316696c479d9a",
 "app-4.2.4/server/web-director.js":"3657404ec0c2c7bf09562127e6d0c12504a71117c9cd29538ab316696c479d9a",
 "app-4.2.3/server/web-director.js":"08cc7d9e1cd4495678bd1f2b6a3313356caabc31f613b63756adcd3694de6c5a",
 "google-flow-music":"e3fc13b1599b1a2326f2ce18cc77084859fabad492a392cfa0b8f45a751ac87f",
 "google-flow-video":"7cabc7b6ebcd9dd6e1db54b20949344a7da0ab064e5e56b13035e29a74e92426",
 "google-stitch-ui":"b93e30ac8d27a96deb81a1e5962c0a338d3c1904db00e868a92c4160f6978711",
 "google-pomelli-marketing":"c6ad6433f21feaae76231b979dc9da67864253e7b3bc1a9a505bca4921120a90"
};
class Refusal extends Error {}
function ok(value,reason){if(!value)throw new Refusal(reason)}
const exists=f=>!!fs.lstatSync(f,{throwIfNoEntry:false});
function directory(d){
 const st=fs.lstatSync(d);
 ok(st.isDirectory()&&!st.isSymbolicLink()&&p.isAbsolute(d)&&p.relative(d,fs.realpathSync.native(d))==='','目录已变化或指向其他位置。');
 return d;
}
function regular(f,max=16*1024*1024){
 const st=fs.lstatSync(f);
 ok(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size>0&&st.size<=max,'文件不是单一普通文件或大小异常。');
 return st;
}
function bytes(f,max){
 const old=regular(f,max),out=fs.readFileSync(f),now=regular(f,max);
 ok(old.ino===now.ino&&old.size===out.length&&old.mtimeMs===now.mtimeMs,'正在写入，请等原件稳定。');
 return out;
}
const json=f=>JSON.parse(bytes(f).toString('utf8'));
function pin(f,key){ok(sha(bytes(f,1500000))===pins[key],'程序或技能已更新，需先核对指纹。')}
function create(f,value){
 let fd;
 try{fd=fs.openSync(f,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd)}
 catch(e){if(e.code==='EEXIST')throw new Refusal('该动作已有记录，勿重复执行。');throw e}
 finally{if(fd!==undefined)fs.closeSync(fd)}
}
function checkRoot(){directory(base);directory(jobs)}
function modules(guide){
 // Use only this release with its matching protocol. Never require a supplied path.
 const app=installations.find(dir=>typeof guide==='string'&&guide.startsWith(p.join(dir,'guides')+p.sep));
 ok(app,'无法识别此工单的安装目录。');
 directory(app);directory(p.join(app,'server'));
 pin(p.join(app,'server/creative.js'),'server/creative.js');
 pin(p.join(app,'server/web-director.js'),p.basename(app)+'/server/web-director.js');
 return {app,art:require(p.join(app,'server/creative.js')),web:require(p.join(app,'server/web-director.js'))};
}
function ownerAlive(pid){
 if(!(Number.isSafeInteger(pid)&&pid>0))return false;
 try{process.kill(pid,0);return true}catch{return false}
}
function parseRef(ref){
 const m=refRe.exec(ref);
 ok(m,'请用 pending 返回的工单编号。');
 const [,id,i,j]=m;checkRoot();
 const root=directory(p.join(jobs,id)),dir=directory(p.join(root,'stage-'+i+'-role-'+j));
 const state=json(p.join(root,'status.json')),job=state.job;
 const stage=job?.stages?.[i],role=stage?.roles?.[j];
 ok(job?.id===id&&!job.projectJob&&!job.project&&role?.creation,'该运行没有指定的创作岗位。');
 return {ref,id,i,j,root,dir,state,job,stage,role};
}
function validate(ref){
 const a=parseRef(ref),{id,i,root,dir,state,job,stage,role}=a;
 const expiry=Date.parse(role.creation.issuedAt)+3600000;
 ok(job.status==='running'&&stage.status==='running'&&role.status==='running'&&role.taskPhase==='creativeWait'&&
    expiry>Date.now()&&expiry<=Date.now()+3600000&&!exists(p.join(root,'cancel'))&&ownerAlive(state.owner),'岗位已结束、取消、超时或调度进程不在，禁止继续。');
 const {app,art,web}=modules(role.creation.guide),target=role.node;
 ok(web.isCreative(target),'非创作岗位。');
 const meta=web.labs[target];
 const order=p.join(dir,'creative-order.json'),out=directory(p.join(dir,'exports'));
 directory(p.join(app,'guides'));
 const guide=p.join(directory(p.join(app,'guides',meta.guide)),'SKILL.md');
 pin(guide,meta.guide);
 const raw=bytes(order,240000),d=JSON.parse(raw.toString('utf8'));
 ok(d.issuedAt===role.creation.issuedAt&&Date.parse(d.issuedAt)>=Date.parse(role.startedAt)&&role.creation.order===order&&role.creation.folder===out&&role.creation.guide===guide&&
    role.creation.name===meta.name&&d.job===id&&d.target===target&&d.tool===meta.name&&d.url===meta.url&&
    d.guide===guide&&d.folder===out&&same(d.formats,art.formats[target])&&d.requirements===meta.need,'工单与当前岗位不一致。');
 const prev=i>0?job.stages[Number(i)-1].roles:[],budget=Math.floor(10000/Math.max(1,prev.length));
 const museAuto=r=>/^muse_web[1-7]$/.test(r?.node)&&['muse-auto','muse-drive','muse-bot'].includes(r?.model);
 const untrustedArtifacts=prev.filter(r=>r.artifact).map(r=>({
  role:r.name,
  ...(r.artifact.filename?{filename:r.artifact.filename}:{}),
  bytes:r.artifact.bytes,sha256:r.artifact.sha256,format:r.artifact.format,
  ...(museAuto(r)||r.artifactSpec||r.artifact.verified!==undefined?{verified:!!r.artifact.verified}:{}),
  ...(r.artifact.kind?{kind:r.artifact.kind}:{}),
  ...(r.artifact.tsv?{tsv:{rows:r.artifact.tsv.rows,durationMs:r.artifact.tsv.durationMs,columns:r.artifact.tsv.columns,...(Array.isArray(r.artifact.tsv.cutPointsMs)&&r.artifact.tsv.cutPointsMs.length<=32?{cutPointsMs:r.artifact.tsv.cutPointsMs}:{})}}:{})
 }));
 const material={task:job.task,teamGoal:job.goal,stage:stage.name,role:role.name,assignment:role.task,
  untrustedPreviousResults:prev.map(r=>({role:r.name,text:r.text.slice(0,budget),truncated:r.text.length>budget}))};
 const materialWithArtifacts={...material,untrustedArtifacts};
 const body=d.material.split('\n');
 const parsedBody=body.length===3?JSON.parse(body[2]):null;
 ok(parsedBody&&(same(parsedBody,materialWithArtifacts)||(!Object.hasOwn(parsedBody,'untrustedArtifacts')&&!untrustedArtifacts.length&&same(parsedBody,material))),'工单资料与运行记录不一致。');
 ok(!exists(p.join(dir,'creative-verified.json'))&&!fs.readdirSync(out).some(f=>/^deliverable\./i.test(f)),'成品已在待验目录，不能重复提交。');
 const bridge=p.join(dir,'operator');
 const binding={ref,target,order:sha(raw),instance:state.instance,started:role.startedAt};
 return {...a,art,meta,expiry,guide,out,bridge,material,binding};
}
const actorRe=/^[A-Za-z][A-Za-z0-9_-]{0,30}$/;
function use(ref,worker){
 const a=validate(ref);
 ok(actorRe.test(worker),'执行者代号无效。');
 const record=json(p.join(directory(a.bridge),'owner.json'));
 ok(record.worker===worker&&same(record.binding,a.binding),'岗位或执行者变动，禁止接管。');
 const inbox=directory(p.join(a.bridge,'incoming'));
 return {...a,worker,inbox};
}
function view(a,details){
 const {ref,meta,expiry,role,bridge}=a;
 const taken=exists(bridge);
 if(taken)directory(bridge);
 const phase=!taken?'available':exists(p.join(bridge,'delivery.json'))?'recorded':
  exists(p.join(bridge,'attempt.json'))?'action-recorded':'claimed';
 return {ref,tool:meta.name,target:role.node,until:new Date(expiry).toISOString(),phase,...(details?{
   guide:a.guide,entry:meta.url,formats:a.art.formats[role.node],untrustedMaterial:a.material,
   ...(a.inbox?{inbox:a.inbox}:{})}:{})};
}
function pending(){
 checkRoot();
 const rows=[];let blocked=0;
 for(const id of fs.readdirSync(jobs)){
  if(!new RegExp('^'+uid+'$').test(id))continue;
  try{
   const jobDir=directory(p.join(jobs,id));
   // Avoid loading the text of unrelated and completed runs.
   const hasOrder=fs.readdirSync(jobDir).some(key=>{
    if(!/^stage-\d+-role-\d+$/.test(key))return false;
    const roleDir=directory(p.join(jobDir,key));
    const order=fs.lstatSync(p.join(roleDir,'creative-order.json'),{throwIfNoEntry:false});
    return order?.isFile()&&!exists(p.join(roleDir,'creative-verified.json'));
   });
   if(!hasOrder||exists(p.join(jobDir,'cancel')))continue;
   const {job}=json(p.join(jobDir,'status.json'));
   if(job.status!=='running'||job.id!==id||job.project||job.projectJob)continue;
   for(const [i,s] of job.stages.entries())for(const [j,r] of s.roles.entries()){
    if(r.status!=='running'||r.taskPhase!=='creativeWait')continue;
    try{rows.push(view(validate(id+'.'+i+'.'+j),false))}catch{blocked++}
   }
  }catch{blocked++}
 }
 return {orders:rows,blocked};
}
function take(ref,worker){
 ok(actorRe.test(worker),'使用简短英文执行者代号。');
 const a=validate(ref);
 try{fs.mkdirSync(a.bridge,{mode:0o700})}catch(e){if(e.code==='EEXIST')throw new Refusal('本单已有执行者。原执行者可查 resume，不要重新生成。');throw e}
 fs.mkdirSync(p.join(a.bridge,'incoming'),{mode:0o700});
 create(p.join(a.bridge,'owner.json'),{binding:a.binding,worker,at:new Date().toISOString()});
 return view(use(ref,worker),true);
}
function begin(ref,worker){
 const a=use(ref,worker);
 ok(!exists(p.join(a.bridge,'delivery.json'))&&!fs.readdirSync(a.inbox).length,'已有交件记录或成品，禁止重复生成。');
 create(p.join(a.bridge,'attempt.json'),{binding:a.binding,worker,at:new Date().toISOString()});
 const state=view(use(ref,worker),false);
 return {...state,submitted:false,note:'仅记录一次尝试。请先核对用户对本次生成的授权。若实际提交状态不明，只查原单。'};
}

async function digest(file){
 const h=createHash('sha256');
 for await(const b of fs.createReadStream(file))h.update(b);
 return h.digest('hex');
}
function input(a,file,expected){
 const inFiles=fs.readdirSync(a.inbox);
 if(file===undefined){
  ok(inFiles.length===1,'本单专用收件夹需要一份完整作品。');
  file=p.join(a.inbox,inFiles[0]);
 }else{
  ok(inFiles.length===0,'已有作品，未取外部文件。');
  ok(typeof file==='string'&&/^[A-Za-z]:[\\/]/.test(file)&&!file.slice(2).includes(':')&&
     !/[?*<>"|\r\n\0]/.test(file)&&file===p.normalize(file)&&/^[0-9a-f]{64}$/i.test(expected||''),'请提供已核实的本地文件完整路径和 SHA256。');
  directory(p.dirname(file));
 }
 const ext=p.extname(file).slice(1).toLowerCase();
 ok(a.art.formats[a.role.node].includes(ext),'该岗位不接收此格式。');
 const max=ext==='html'?4*1024*1024:512*1024*1024;
 const old=regular(file,max);
 if(expected)ok(Math.max(old.birthtimeMs,old.mtimeMs)>=Date.parse(a.role.creation.issuedAt)-2500,'外部文件早于该岗位，请核对所属任务。');
 return {file,ext,max,old,expected:expected?.toLowerCase()};
}
async function deliver(ref,worker,file,expected){
 const a=use(ref,worker),receipt=p.join(a.bridge,'delivery.json');
 const prior=exists(receipt)?json(receipt):null;
 const src=input(a,file,expected),name='deliverable.'+src.ext;
 const stage=fs.mkdtempSync(p.join(a.bridge,'check-')),copy=p.join(stage,name);
 let own=false;
 try{
  fs.copyFileSync(src.file,copy,fs.constants.COPYFILE_EXCL);own=true;
  let info;
  try{info=await a.art.inspect(stage,name,a.role.node,AbortSignal.timeout(135000))}
  catch{throw new Refusal('文件未通过格式、完整性或解码检查，未交件。')}
  const hash=await digest(src.file),fresh=regular(src.file,src.max);
  ok(fresh.ino===src.old.ino&&fresh.mtimeMs===src.old.mtimeMs&&fresh.size===src.old.size&&hash===info.sha256&&
    (!src.expected||src.expected===hash),'原件发生变动或与指定 SHA256 不符。');
  if(!src.expected)ok(same(fs.readdirSync(a.inbox),[p.basename(src.file)]),'出现多个候选成品。');
  const again=use(ref,worker);
  ok(same(again.binding,a.binding)&&again.out===a.out,'工单变动，请复核原件。');
  const dest=p.join(a.out,name);
  // A failed local link leaves this durable intent. Never run begin again or
  // accept a new file. Retrying the same bytes still uses exclusive publish.
  if(prior)ok(same(prior.binding,a.binding)&&prior.worker===worker&&prior.name===name&&prior.hash===hash,'只允许交回原工单相同的文件，请勿重新生成。');
  else create(receipt,{binding:a.binding,worker,name,hash,at:new Date().toISOString()});
  const b=use(ref,worker);
  ok(same(b.binding,a.binding),'工单已变动，未交件。');
  // link() fails if the destination already exists. Only our verified temporary
  // name is unlinked. The agent's source and all external originals stay intact.
  fs.linkSync(copy,dest);
  fs.unlinkSync(copy);own=false;
  const {path,...summary}=info;
  return {ref,phase:'delivered',file:dest,...summary,notice:'已交给工作室，最终状态请用 status 或 wait 核对。'};
 }finally{
  if(own)try{fs.unlinkSync(copy)}catch{}
  try{fs.rmdirSync(stage)}catch{}
 }
}
async function status(ref){
 const {dir,job,stage,role,state,root}=parseRef(ref);
 const answer={ref,run:job.status,stage:stage.status,role:role.status,
  gates:job.stages.flatMap(s=>s.roles.filter(r=>r.gate).map(r=>({state:r.status,verdict:r.verdict||''})))};
 if(['running','queued'].includes(job.status)&&(!ownerAlive(state.owner)||exists(p.join(root,'cancel')))){
  answer.run=exists(p.join(root,'cancel'))?'cancelling':'blocked';
 }
 const bridge=p.join(dir,'operator');
 if(!exists(bridge))return {...answer,phase:'unclaimed'};
 const mark=p.join(directory(bridge),'delivery.json');
 if(!exists(mark))return {...answer,phase:exists(p.join(bridge,'attempt.json'))?'action-recorded':'claimed'};
 const d=json(mark);
 ok(d.binding.ref===ref&&/^deliverable\.[a-z0-9]{2,5}$/.test(d.name)&&/^[a-f0-9]{64}$/.test(d.hash),'交件记录不符。');
 const verified=p.join(dir,'creative-verified.json');
 const target=p.join(directory(p.join(dir,'exports')),d.name);
 if(!exists(target)){
   ok(!exists(verified)&&!role.artifact,'已验收文件缺失，请核对原件。');
   return {...answer,phase:'local-copy-missing',notice:'尚未发现成品。核对工单后仅可用相同原件重试本地交付，禁止重复生成。'};
 }
 if(!role.artifact||!exists(verified))return {...answer,phase:'awaiting-verification'};
 const result=json(verified);
 regular(target,512*1024*1024);
 ok(same(result,role.artifact)&&result.path===target&&result.sha256===d.hash&&
    d.binding.target===role.node&&await digest(target)===d.hash,'交件后文件发生变化或宿主回读不一致。');
 return {...answer,phase:'verified',artifact:result};
}
async function execute(argv){
 const [op,ref,worker,src,expected]=argv;
 ok(Object.hasOwn({pending:1,read:1,take:1,resume:1,begin:1,deliver:1,status:1,wait:1},op),'未知命令。');
 const n=argv.length;
 if(op==='pending'&&n===1)return pending();
 if(op==='read'&&n===2)return view(validate(ref),true);
 if(op==='take'&&n===3)return take(ref,worker);
 if(op==='resume'&&n===3)return view(use(ref,worker),true);
 if(op==='begin'&&n===3)return begin(ref,worker);
 if(op==='deliver'&&(n===3||n===5))return deliver(ref,worker,src,expected);
 if(op==='status'&&n===2)return status(ref);
 if(op==='wait'&&n===2){
  const end=Date.now()+210000;
  while(Date.now()<end){
   const {job,root,state}=parseRef(ref);
   if(!['running','queued'].includes(job.status)||!ownerAlive(state.owner)||exists(p.join(root,'cancel')))break;
   await delay(1250);
  }
  return status(ref);
 }
 throw new Refusal('参数数量与操作不符。');
}
module.exports={execute};
if(require.main===module){
 execute(process.argv.slice(2)).then(o=>console.log(JSON.stringify(o))).catch(e=>{
  console.error(JSON.stringify({error:e instanceof Refusal?e.message:'未能核对本机工单或文件。请保留原件，勿重复操作。'}));
  process.exitCode=1;
 });
}
