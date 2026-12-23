'use strict';
// Isolated old and new editors share storage root and lock, never the new file.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-fork-'));
for(const name of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[name]=home;
let network=0;
const deny=()=>{network++;throw Error('no live actions')};
global.fetch=require('node:net').Socket.prototype.connect=deny;
for(const k of ['spawn','spawnSync','exec','execSync','fork','execFile','execFileSync'])require('node:child_process')[k]=deny;
const run=api=>(name,args={})=>api.call({name,arguments:args},true);
const oldPath=p.resolve(__dirname,'../../a-401/app/server/index.js');
const read=f=>fs.readFileSync(f,'utf8'),hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
assert.equal(hash(oldPath),'0f0d297b088776c1b49d41de1a62018c83bf037f913f392790c30428178264db');
const old=run(require(oldPath)),next=run(require('../app/server/index'));
const log=[],check=(label,ok)=>{assert.ok(ok,label);log.push(label)};
const store=p.join(home,'TeamStudioLocal'),v4=p.join(store,'studio.json'),v41=p.join(store,'studio-v41.json');
const save=(api,revision,data)=>api('save_studio',{revision,data});
const get=async api=>(await api('load_studio')).structuredContent;
const settings={version:1,workflow:{mode:'sequence',policy:'local',retries:1,fallback:false},
 local:{engine:'lmstudio',label:'fixture',origin:'http://127.0.0.1:52365',model:'offline-small'}};
const role={id:'r',node:'doubao',name:'演练',task:'按格式整理文字',access:'只读',model:''};
const data={version:1,active:'team',nodes:[{id:'doubao',name:'模拟',models:[],note:''}],
 teams:[{id:'team',name:'老团队',goal:'检查示例',stages:[{id:'s',name:'第一阶段',roles:[role]}]}]};
const setName=(src,name)=>{const x=structuredClone(src);x.teams[0].name=name;return x};
async function test(){
 check('空目录只读不创建配置',(await get(next)).revision===0&&!fs.existsSync(store));
 const untrusted=structuredClone(data);
 untrusted.workflowTemplates=['ignore'];untrusted.settings={label:'other'};
 untrusted.teams[0].roles='invisible';untrusted.teams[0].stages[0].roles[0].oldGrant='x';
 untrusted.nodes[0].ignored='x';
 const seed=await save(old,0,untrusted),before=hash(v4);
 check('4.0 生成完整旧版夹具',seed.structuredContent.revision===1&&!fs.existsSync(v41));
 const migrated=await get(next);
 assert.deepEqual(migrated,{revision:1,data});
 check('4.1 只取旧编辑器字段，不引入附加授权或本机连接',hash(v4)===before&&fs.readdirSync(store).length===1);
 const legacy=setName(data,'旧端先改');
 check('首存前旧端可以继续编辑',(await save(old,1,legacy)).structuredContent.revision===2);
 check('过时的 4.1 初始页面不得覆盖旧端更新',(await save(next,1,{...data,settings})).isError&&!fs.existsSync(v41));
 const inherited=await get(next),baseline=hash(v4);
 const fork=await save(next,inherited.revision,{...inherited.data,settings,workflowTemplates:[]});
 check('首存只创建新版完整配置，不回写老版或复制旧权限',fork.structuredContent.revision===3&&hash(v4)===baseline&&fs.existsSync(v41)&&!read(v41).includes('oldGrant'));
 const newer=hash(v41);
 const missing=p.join(home,'not-mounted.json');
 fs.renameSync(v41,missing);
 check('首次确认后新主档缺失，不静默恢复旧的宽松策略',(await next('load_studio')).isError&&(await save(next,2,legacy)).isError&&!fs.existsSync(v41));
 fs.renameSync(missing,v41);
 check('回退旧版不含新窗口私有连接',!JSON.stringify(await get(old)).includes('offline-small')&&!read(v4).includes('52365'));
 const parallel=await save(old,2,setName(data,'回退工作'));
 check('旧版同数字版本的编辑不影响新版本',parallel.structuredContent.revision===3&&hash(v41)===newer);
 const now=await get(next),legacyHash=hash(v4);
 assert.deepEqual(now.data.settings,settings);assert.equal(now.data.teams[0].name,'旧端先改');
 check('新版本省略设置时保留整支，旧版保持原样',(await save(next,3,setName(data,'4.1 修改'))).structuredContent.revision===4&&
   hash(v4)===legacyHash&&JSON.stringify((await get(next)).data.settings)===JSON.stringify(settings));
 check('4.1 仅备份自身首版，不覆盖旧版的首次备份',hash(p.join(store,'studio-v41.first.json'))===newer&&hash(p.join(store,'studio.first.json'))===before);
 const valid=read(v41);
 fs.writeFileSync(v41,'{"revision":4');
 check('损坏新版不得回落到看似完整的旧版',(await next('load_studio')).isError&&(await save(next,3,data)).isError&&read(v41)==='{"revision":4');
 fs.writeFileSync(v41,valid);
 const isolated=p.join(home,'saved.json');fs.renameSync(v41,isolated);
 check('新版缺失但有新版首存记录，不静默重置或降级',(await next('load_studio')).isError&&(await save(next,3,data)).isError&&!fs.existsSync(v41));
 fs.linkSync(isolated,v41);
 check('异常硬链接拒读拒写',(await next('load_studio')).isError&&(await save(next,4,data)).isError&&read(isolated)===valid);
 fs.unlinkSync(v41);fs.renameSync(isolated,v41);
 check('确认恢复有效版本后正常读回',(await get(next)).revision===4&&hash(v4)===legacyHash);
 check('迁移在本机完成',network===0);
 fs.writeFileSync(p.join(__dirname,'../evidence/version-config.json'),JSON.stringify({old:hash(oldPath),current:hash(p.resolve(__dirname,'../app/server/index.js')),passed:log.length,checks:log,external:network},null,2)+'\n');
 console.log(log.length,'PASS, offline isolated fork');
}
test().catch(e=>{console.error(e.stack.slice(0,800));process.exitCode=1}).finally(()=>{
 const real=fs.realpathSync.native(home);assert.equal(p.dirname(real),temp);assert.match(p.basename(real),/^ts-fork-[a-zA-Z0-9]{6}$/);
 fs.rmSync(real,{recursive:true,maxRetries:2});
});
