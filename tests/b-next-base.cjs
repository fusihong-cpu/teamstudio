'use strict';
// Common test utilities. Never load the application before isolating its profile.
const fs=require('node:fs'), p=require('node:path'), assert=require('node:assert/strict');
const cp=require('node:child_process'), {createHash,randomUUID}=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const delay=require('node:timers/promises').setTimeout;
const src=p.resolve(__dirname,'..'), lane=p.dirname(src), shared=p.dirname(lane);
const evidence=p.join(lane,'evidence');
const server=k=>p.join(src,'app','server',k);
const vars=['HOME','USERPROFILE','LOCALAPPDATA','APPDATA','STUDIO_STORAGE_ROOT','TEMP','TMP'];
const sha=b=>createHash('sha256').update(b).digest('hex');
const hash=v=>sha(JSON.stringify(v));
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const put=(f,v)=>fs.writeFileSync(f,JSON.stringify(v),{flag:'wx',mode:0o600});
const stamp=()=>new Date().toISOString();
function plain(f,limit=5*1024*1024){
 const s=fs.lstatSync(f);
 assert(s.isFile()&&s.nlink===1&&!s.isSymbolicLink()&&s.size<=limit&&fs.realpathSync.native(f)===f,'expected a regular local input');
 return fs.readFileSync(f);
}
function folder(d){
 const st=fs.lstatSync(d);
 assert(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(d)===d,'unsafe test folder');
 return d;
}
function allocate(){
 folder(lane);
 if(!fs.existsSync(evidence))fs.mkdirSync(evidence);
 return fs.mkdtempSync(p.join(folder(evidence),'b-next-tmp-'));
}
function safeRoot(d){
 assert(p.dirname(d)===evidence&&/^b-next-tmp-[a-zA-Z0-9]{6}$/.test(p.basename(d)));
 return folder(d);
}
function cleanup(root){
 safeRoot(root);
 function visit(d){
   for(const e of fs.readdirSync(d,{withFileTypes:true})){
     const f=p.join(d,e.name);
     assert(!e.isSymbolicLink()&&p.dirname(f)===d&&fs.realpathSync.native(f)===f);
     if(e.isDirectory())visit(f);else assert(e.isFile()&&fs.lstatSync(f).nlink===1);
   }
 }
 visit(root);fs.rmSync(root,{recursive:true,maxRetries:3});
 assert(!fs.existsSync(root));
}
function env(dir){
 const out={};
 for(const key of ['SystemRoot','WINDIR','COMSPEC'])if(process.env[key])out[key]=process.env[key];
 for(const k of vars)out[k]=dir;
 return out;
}
function isolate(dir,deny){
 folder(dir);
 for(const k of Object.keys(process.env))if(!['systemroot','windir','comspec'].includes(k.toLowerCase()))delete process.env[k];
 Object.assign(process.env,env(dir));
 for(const n of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[n]=deny;
 const net=require('node:net');
 net.Socket.prototype.connect=net.Server.prototype.listen=net.connect=net.createConnection=deny;
 for(const n of ['node:http','node:https'])require(n).get=require(n).request=deny;
 require('node:dns').lookup=require('node:dns/promises').lookup=require('node:dgram').createSocket=deny;
 require('node:tls').connect=global.fetch=global.WebSocket=deny;
}
function inputs(){
 const list=['index.js','web-director.js','ego-task.js','ego-window.mjs','drive-inbox.js','muse-task.js','drive-queue.js',
   'team-runtime.js','jobs.js','studio-lock.js','cloud-artifact.js','handoffs.js','checkpoint.js'];
 const pairs=list.map(k=>['app/server/'+k,sha(plain(server(k)))]);
 const tests=fs.readdirSync(__dirname).filter(x=>/^b-next-[a-z0-9-]+\.cjs$/.test(x)).sort();
 return {engine:Object.fromEntries(pairs),drivers:Object.fromEntries(tests.map(k=>[k,sha(plain(p.join(__dirname,k)))]))};
}
function flags(raw,valid){
 const opts={};
 for(let i=0;i<raw.length;i++){
   const m=/^--([a-z-]+)(?:=(.+))?$/.exec(raw[i]);
   assert(m&&valid.includes(m[1])&&!Object.hasOwn(opts,m[1]),'unexpected or repeated argument');
   const value=m[2]||raw[++i];assert(value&&!value.startsWith('--'),'missing argument');
   opts[m[1]]=value;
 }
 return opts;
}
function fixture(opts,capture=null){
 const resolve=(given,base)=>{
   if(!given)return p.join(shared,base);
   assert(!/^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(given)&&p.extname(given).toLowerCase()===p.extname(base),'expected a local fixture');
   return p.resolve(given);
 };
 const selected=capture?.team.stages[2].roles[0].artifactSpec;
 const raw=selected&&!opts.spec?Buffer.from(JSON.stringify(selected)):plain(resolve(opts.spec,'fixture.json'),65536);
 const bytes=plain(resolve(opts.timeline,'timeline.tsv'),65536);
 const spec=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
 const expected={required:true,filename:'timeline.tsv',format:'tsv',rows:2,columns:4,durationMs:10000,cutPointsMs:[4000]};
 assert(spec&&typeof spec==='object'&&!Array.isArray(spec)&&Object.keys(spec).every(k=>Object.hasOwn(expected,k)||k==='segments'),
   'pass only the saved Muse artifactSpec JSON object');
 // The custom object is used by value, without filling in, sorting or replacing any of its fields.
 assert(Object.keys(expected).every(k=>Object.hasOwn(spec,k))&&spec.required===true&&spec.format==='tsv'&&
   typeof spec.filename==='string'&&/^[\w\u4e00-\u9fff][\w\u4e00-\u9fff.-]{0,120}$/.test(spec.filename)&&
   [spec.rows,spec.columns,spec.durationMs].every(Number.isSafeInteger)&&Array.isArray(spec.cutPointsMs)&&
   spec.cutPointsMs.length<=32&&spec.cutPointsMs.every(Number.isSafeInteger),'expected a required timeline specification');
 if(selected)assert(equal(spec,selected),'imported spec differs from the saved role');
 if(!opts.spec&&!capture){assert.deepEqual(spec,expected);assert.equal(sha(raw),'de2ffc9089f5b2c6cd15c225fa804bdbabfdb9342cbba3c165c4e65ab23d6adb')}
 if(spec.segments!==undefined)assert(equal(spec.segments,[{id:'S01',startMs:0,endMs:4000},{id:'S02',startMs:4000,endMs:10000}])||
    equal(spec.segments,[{startMs:0,endMs:4000},{startMs:4000,endMs:10000}]),'fixture segments do not match the two shots');
 assert.equal(sha(bytes),'59db8b599c34feb0bc2dd9bc07d764ab15c7c0e30adb65034e4bb868bd07c9ef');
 assert.equal(bytes.toString('utf8'),'S01\t0\t4000\t雨巷\nS02\t4000\t10000\t车站\n');
 const info={mode:capture?'captured':opts.spec?'imported':'shared',sourceSha256:sha(raw),spec,tsvSha256:sha(bytes),bytes:bytes.length};
 if(capture)Object.assign(info,{savedFileSha256:capture.savedFileSha256,requestFileSha256:capture.requestFileSha256,capture:capture.proof});
 return {spec,bytes,info,...(capture?{panel:{team:capture.team,args:capture.args}}:{})};
}
function report(tag,doc){
 if(!tag)return;
 assert(/^[a-z0-9-]{1,62}$/.test(tag));
 const data=JSON.stringify(doc,null,2)+'\n';
 assert(!/(?:[a-z]:[\\/]|https?:\/\/|\S+@[^ ]+\.invalid|Profile \d+)/i.test(data),'unexpected private field');
 const file=p.join(folder(evidence),'b-next-'+tag+'.json');
 fs.writeFileSync(file,data,{flag:'wx',mode:0o600});assert.equal(sha(plain(file,32*1024*1024)),sha(data));
 console.log('report',p.basename(file),sha(data));
}
const task='把雨巷与车站的二镜头梗概制作成分镜表，按团队中已保存的交付要求执行并独立验收。';
const prepared='WorkBuddy 已拆分两镜，先写雨巷，再写车站。';
const direction='根据拆解写出两镜衔接的画面描述，分别给出镜头编号。';
const created='Gemini X 完成创作。S01 雨巷，S02 车站。';
function team(spec,slot=2){
 const role=(node,name,task,props={})=>({node,name,task,access:'只读',model:'',...props});
 const roles=[role('codebuddy','WorkBuddy 拆解','梳理镜头顺序，交给网页创作。'),
   role('gemini_web'+slot,'Gemini 网页创作','为每个镜头创作画面说明。',{model:'gemini-ego',dispatchNode:'codebuddy'}),
   role('muse_web1','Muse 1 交件','根据上游创作与要求制作分镜表，通过专属目录回交文件和回执。',{model:'muse-drive',artifactSpec:structuredClone(spec)}),
   role('doubao','豆包独立验收','比对团队原始要求与已核验的交付证据。',{gate:true})];
 return {id:'four_stage',name:'双镜头接力',goal:'只交一份独立核验过的时间表。',stages:roles.map(r=>({name:r.name,roles:[r]}))};
}
const routes=slot=>['gemini_web'+slot+'/codebuddy/','muse_web1/muse-drive'];
function client(){
 const app=require(server('index'));
 const call=(name,args)=>app.call({name,arguments:args},true);
 const ok=v=>{assert(v?.structuredContent&&!v.isError,'unexpected public API refusal: '+(v?.content?.[0]?.text||'no result'));return v.structuredContent};
 async function save(t,version=1){
   const nodes=[...new Set(t.stages.map(s=>s.roles[0].node))].map(id=>({id,name:id,note:'',models:[]}));
   const data={version:1,active:t.id,teams:[t],nodes};
   // Rebuild the revision using public saves in a new, isolated store.
   assert(Number.isSafeInteger(version)&&version>=1&&version<=1000);
   let saved;
   for(let revision=0;revision<version;revision++){
     saved=ok(await call('save_studio',{revision,data}));
     assert.equal(saved.revision,revision+1);
   }
   const loaded=ok(await call('load_studio',{}));
   assert.deepEqual(loaded.data.teams,[t]);assert.equal(loaded.revision,saved.revision);
   const list=ok(await call('list_teams',{}));
   assert.equal(list.revision,version);
   assert.deepEqual(list.teams[0].stages[2].roles[0].artifactSpec,t.stages[2].roles[0].artifactSpec);
   return {revision:loaded.revision,teams:[t.id],task,request:randomUUID(),routes:routes(+t.stages[1].roles[0].node.at(-1))};
 }
 async function terminal(id){
   for(let i=0;i<2000;i++){
     const job=ok(await call('team_status',{id}));
     if(!['running','queued'].includes(job.status)){
       await new Promise(resolve=>setImmediate(resolve));
       const stored=read(p.join(process.env.STUDIO_STORAGE_ROOT,'TeamStudioLocal','jobs',id,'status.json')).job;
       assert.equal(stored.status,job.status);return job;
     }
     await delay(10);
   }
   throw Error('job did not reach a terminal state');
 }
 return {call,ok,save,terminal};
}
module.exports={src,server,evidence,folder,allocate,safeRoot,cleanup,env,isolate,read,plain,put,stamp,sha,hash,
 inputs,flags,fixture,report,team,task,prepared,direction,created,client,equal,delay};
