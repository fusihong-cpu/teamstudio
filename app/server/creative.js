'use strict';
// A creative job is a brief for a human or an authorized tool-using agent.
// No payment, LLM generation, terms acceptance or upload occurs in this module.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process');
const {setTimeout:pause}=require('node:timers/promises');
const web=require('./web-director');
const formats={flow_music:['mp3','wav'],flow_video:['mp4','mov'],pomelli:['png','jpg','jpeg','webp','mp4','mov'],stitch_ui:['html','png','jpg','jpeg','webp']};
const magic={mp3:b=>b.toString('ascii',0,3)==='ID3'||(b[0]===255&&(b[1]&224)===224),
 wav:b=>b.toString('latin1',0,4)==='RIFF'&&b.toString('latin1',8,12)==='WAVE',
 mp4:b=>b.toString('latin1',4,8)==='ftyp',png:b=>b.toString('hex',0,8)==='89504e470d0a1a0a',
 jpg:b=>b[0]===255&&b[1]===216&&b[2]===255,webp:b=>b.toString('latin1',0,4)==='RIFF'&&b.toString('latin1',8,12)==='WEBP'};
magic.mov=magic.mp4;magic.jpeg=magic.jpg;
const demux={mp3:'mp3',wav:'wav',mp4:'mov',mov:'mov',png:'png_pipe',jpg:'jpeg_pipe',jpeg:'jpeg_pipe',webp:'webp_pipe'};
const ok=(test,msg)=>{if(!test)throw Error(msg)};
async function hash(file,signal){
 const h=crypto.createHash('sha256');
 for await(const chunk of fs.createReadStream(file,{signal}))h.update(chunk);
 return h.digest('hex');
}
async function decoder(signal){
 const root=process.env.STUDIO_STORAGE_ROOT||process.env.LOCALAPPDATA;
 const f=p.join(root,'TeamStudioLocal','media-runtime.json');
 const st=fs.lstatSync(f,{throwIfNoEntry:false});
 ok(st?.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=1500,'本机缺少已核对的媒体解码器。');
 const {exe}=JSON.parse(fs.readFileSync(f,'utf8'));
 ok(typeof exe==='string'&&/^[a-z]:[\\/]/i.test(exe)&&p.basename(exe)==='ffmpeg-win-x86_64-v9.0.2.exe'&&
   await hash(exe,signal)==='3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec','媒体解码器发生变化，请核对后使用。');
 return exe;
}
async function inspect(dir,file,node,signal){
 signal.throwIfAborted();
 const ext=p.extname(file).slice(1).toLowerCase();
 ok(web.isCreative(node)&&formats[node].includes(ext)&&/^deliverable\.[a-z0-9]{2,5}$/i.test(file),'请按本单的作品类型提交指定格式。');
 const root=fs.lstatSync(dir),path=p.join(dir,file);
 ok(root.isDirectory()&&!root.isSymbolicLink()&&p.dirname(path)===dir,'交付目录已变更。');
 const before=fs.lstatSync(path);
 ok(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>32&&before.size<=(ext==='html'?4:512)*1024*1024,'作品不能是链接、空文件或超大文件。');
 const info={path,format:ext,bytes:before.size};
 const sha=await hash(path,signal);
 if(ext==='html'){
  const raw=fs.readFileSync(path),s=raw.toString('utf8');
  ok(raw.equals(Buffer.from(s))&&/<html(?:\s|>)/i.test(s)&&/<body(?:\s|>)/i.test(s)&&/<\/html\s*>/i.test(s)&&!s.includes('\0'),'网页源文件结构不完整。');
  info.kind='网页源码，只核结构，未执行';
 }else{
  const h=Buffer.alloc(20),fd=fs.openSync(path,'r');
  try{fs.readSync(fd,h,0,h.length,0)}finally{fs.closeSync(fd)}
  ok(magic[ext](h),'内容与文件扩展名不符。');
  const exe=await decoder(signal);
  const args=['-nostdin','-hide_banner','-nostats','-xerror','-threads','2','-max_alloc','268435456','-protocol_whitelist','file','-f',demux[ext],'-i',path,'-map','0:v:0?','-map','0:a:0?','-f','null','-'];
  const log=await new Promise((resolve,reject)=>execFile(exe,args,{cwd:dir,windowsHide:true,signal,timeout:120000,maxBuffer:1024*1024},(e,out,err)=>e?reject(Error('媒体未能完整解码。')):resolve(err)));
  const input=log.split('Stream mapping:')[0],video=/(?:^|\n)\s*Stream #0:\d+.*?Video: .*?\b([1-9]\d{0,4})x([1-9]\d{0,4})\b/.exec(input);
  const audio=/Audio: ([a-zA-Z0-9_]+).*?(\d+) Hz/.exec(input),time=/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(input);
  if(audio){info.audioCodec=audio[1];info.sampleRate=Number(audio[2])}
  if(video){info.width=Number(video[1]);info.height=Number(video[2])}
  if(time)info.seconds=Number(time[1])*3600+Number(time[2])*60+Number(time[3]);
  if(node==='flow_music'){
   ok(audio&&info.seconds>0&&info.sampleRate>0,'未找到完整音轨。');info.kind='可解码音频';
  }else if(['mp4','mov'].includes(ext)){
   ok(video&&info.seconds>0,'未找到可播放的视频画面。');info.kind='可解码视频';
  }else{
   ok(video,'未取得图片像素尺寸。');info.kind=node==='stitch_ui'?'原型截图，仅静态预览':'可解码图片';
  }
 }
 const after=fs.lstatSync(path);
 ok(after.isFile()&&after.nlink===1&&after.ino===before.ino&&after.size===before.size&&after.mtimeMs===before.mtimeMs&&await hash(path,signal)===sha,'交付物在验收期间发生变更。');
 return {...info,sha256:sha};
}
async function waitForArtifact({role,dir,material,signal,check,save,wait=pause}){
 const provider=web.labs[role.node];check();
 const out=p.join(dir,'exports');fs.mkdirSync(out,{mode:0o700});
 const folder=fs.lstatSync(out,{bigint:true});
 const entries=()=>{
  const st=fs.lstatSync(out,{bigint:true});
  ok(st.isDirectory()&&!st.isSymbolicLink()&&st.dev===folder.dev&&st.ino===folder.ino,'交付目录发生变化。');
  return fs.readdirSync(out).filter(f=>/^deliverable\.[a-z0-9]{2,5}$/i.test(f)&&!/\.(?:part|tmp)$/i.test(f));
 };
 const version=(name,f)=>[name,f.dev,f.ino,f.nlink,f.size,f.mtimeNs,f.ctimeNs].join('/');
 const guide=p.join(__dirname,'..','guides',provider.guide,'SKILL.md');
 ok(fs.existsSync(guide),'未找到该创作工具的本机操作说明。');
 const order=p.join(dir,'creative-order.json'),exts=formats[role.node];
 const help=['由授权执行者使用 '+provider.name+'，按工单核对账号、素材和额度。工作室不会代为付费、接受条款、分享或发布。',
  '工单  '+order,'操作说明  '+guide,
  '核实导出完成后，将作品放进下面目录，取名 deliverable.'+exts[0]+'。可用格式 '+exts.join('、')+'。只接收一份成品。',out,
  '工作室会自动检查文件。技术检查不能替代内容、来源和授权核对。'].join('\n');
 const issuedAt=new Date().toISOString();
 web.put(dir,'creative-order',{issuedAt,job:p.basename(p.dirname(dir)),target:role.node,tool:provider.name,guide,url:provider.url,requirements:provider.need,material,folder:out,formats:exts,
  authorization:'本工单仅生成说明，账号、素材、生成额度须依据用户原指令逐项核对。不包含购买、分享、发布或新增授权。'});
 role.creation={issuedAt,name:provider.name,guide,order,folder:out,help};role.taskPhase='creativeWait';save();
 const end=Date.parse(issuedAt)+3600000;
 let last;
 while(Date.now()<end){
  check();signal.throwIfAborted();
  const files=entries();
  ok(files.length<=1,'同一工单出现多个完成文件，请核查。');
  if(files.length===1){
   const file=files[0],f=fs.lstatSync(p.join(out,file),{bigint:true});
   const current=version(file,f);
   if(last===current&&Date.now()-Number(f.mtimeMs)>=1300){
    const a=await inspect(out,file,role.node,signal);check();
    const final=entries();
    ok(final.length===1&&final[0]===file,'交付目录内的成品发生变动。');
    const after=fs.lstatSync(a.path,{bigint:true});
    ok(after.isFile()&&!after.isSymbolicLink()&&version(file,after)===current,'交付物在验收期间发生变更。');
    web.put(dir,'creative-verified',a);
    const {path,...fields}=a;
    role.taskPhase='fileReady';
    return {artifact:a,text:provider.name+' 本机文件验收记录。'+JSON.stringify(fields)+'。仅证明文件特征，不证明来源或内容质量。'};
   }
   last=current;
  }else last=null;
  await wait(1500,undefined,{signal});
 }
 throw Error('一小时内没有收到完成的创作文件，未向下游发单。');
}
module.exports={formats,inspect,waitForArtifact};
