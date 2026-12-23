'use strict';
// A single approved summary file and synthetic process proofs. No observed
// balances, actual user folders, accounts, subprocesses or network access.
const p=require('node:path'),fs=require('node:fs'),os=require('node:os'),vm=require('node:vm'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto'),{PassThrough}=require('node:stream');
const base=fs.realpathSync.native(os.tmpdir()),appData=fs.mkdtempSync(p.join(base,'ts-quotas-'));
const root=p.resolve(__dirname,'..'),contract=p.resolve(root,'tests/quota-contract');
for(const key of ['STUDIO_STORAGE_ROOT','APPDATA','HOME','USERPROFILE','LOCALAPPDATA'])process.env[key]=appData;
let outbound=0;
const deny=()=>{outbound++;throw Error('no external calls')};
global.fetch=require('node:net').Socket.prototype.connect=deny;
for(const k of ['spawn','exec','execFile','fork','execFileSync','spawnSync'])require('node:child_process')[k]=deny;
const {projectQuota}=require('../app/server/project-quota.cjs');
const core=require('../app/server/quota-core.cjs'),{snapshot,fromDesktop}=require('../app/server/quota-view');
const dir=p.join(appData,'QuotaView WebView2'),file=p.join(dir,'agent-view.json'),clock=Date.UTC(2026,3,7,15,59,40);
const pass={pid:145,startedAt:clock-3600000},proof=()=>pass;
const checks=[],check=(n,v)=>{assert.ok(v,n);checks.push(n)};
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const fixture=()=>({version:1,enabled:true,generatedAt:clock-100,privateNotes:['never-share-raw'],
 quotas:{providers:[{id:'codex',account:'never-share-raw',error:false,updatedAt:clock-1000,windows:[
    {minutes:300,remainingPercent:0,resetAt:clock+55000},
    {minutes:10080,remainingPercent:79,resetAt:clock+2200000}]}],
   stations:[{label:'never-share-raw',ok:true,accounts:[{name:'never-share-raw',ok:true,currency:'USD',
    remaining:0.000001,updatedAt:clock-2100,todayTokens:1234}]}]}});
const put=data=>fs.writeFileSync(file,Buffer.isBuffer(data)?data:JSON.stringify(data));
const load=(fn=proof,t=clock)=>snapshot(appData,fn,()=>t);
const none=x=>x.state==='unavailable'&&!x.rows.length;
async function run(){
 const pinned=p.join(contract,'test-quota.cjs'),verified=hash(p.join(root,'app/server/project-quota.cjs'));
 assert.equal(verified,'32848b5cceba88d7e4861a75900191e7b2bffa83ea9f7c56b8737bc6cd59ae0e');
 assert.equal(hash(pinned),'36bec03b076a950694726634b6a7d397a0a294bb70274e54c7702eb2d8fec611');
 // Normal Node execution preserves the native contract's plain JS identities.
 const code=fs.readFileSync(pinned,'utf8');let result;
 const compiled=vm.compileFunction(code,['require','console','process']);
 compiled(key=>{
  if(key==='node:assert/strict')return assert;
  if(key==='./project-quota.cjs')return {projectQuota};
  throw Error('unexpected import');
 },{log:s=>{result=JSON.parse(s)}},{version:process.version});
 assert.equal(result.tests,27);assert.equal(result.tests,result.cases.length);
 checks.push(...result.cases.map(n=>'contract: '+n));
 const sample=JSON.parse(fs.readFileSync(p.join(contract,'synthetic.json')));
 assert.deepEqual(projectQuota(sample.raw,sample.context),JSON.parse(fs.readFileSync(p.join(contract,'synthetic.expected.json'))));
 check('七行独立样例和应用投影逐项相同',true);
 check('空目录不创建文件',none(await load())&&!fs.existsSync(dir));
 fs.mkdirSync(dir);
 put(fixture());
 let proofs=0;
 const value=await load(()=>{proofs++;return pass});
 check('先后两次验证相同进程才投影',proofs===2&&value.state==='live'&&value.rows.length===4);
 check('只保留固定字段',!JSON.stringify(value).includes('never-share-raw')&&value.dotTokens===null);
 check('真实 0% 可进入 5 小时气泡，周额度另列',core.primary(value).value===0&&core.amount(core.primary(value))==='0%'&&value.rows[1].value===79);
 check('微小金额不误报为零',core.amount(value.rows[2])==='0.000001 美元');
 check('展示时钟先处理北京时间跨日',core.nextChange(value,clock)===clock+20000);
 const midnight=core.select(value,clock+20000);
 check('跨日仅消除当日用量，不消除余额和周额度',midnight.rows[3].value===null&&midnight.rows[3].state==='unavailable'&&midnight.rows[2].value===0.000001&&midnight.rows[1].value===79);
 const staleSource=fixture();staleSource.generatedAt=clock+26000;
 put(staleSource);
 const rewrapped=await load(proof,clock+27000);
 check('跨日新包装不复活旧采样',rewrapped.rows[3].state==='unavailable'&&rewrapped.rows[2].state==='live');
 put(fixture());
 const expiry=core.select(value,clock+55000);
 check('到达重置点仅清本周期，不补 100 或改用周额度',!core.primary(expiry)&&expiry.rows[0].value===null&&expiry.rows[1].value===79);
 check('包装过期后缓存，气泡不显示缓存数值',core.select(value,clock+181000).state==='cached'&&!core.primary(core.select(value,clock+181000)));
 check('过期清空全部',none(core.select(value,clock+901000)));
 const duplicate=fixture();duplicate.quotas.providers[0].windows.push({...duplicate.quotas.providers[0].windows[0],remainingPercent:15});
 put(duplicate);const mixed=await load();
 check('同一来源同周期冲突，不猜哪个对',!core.primary(mixed)&&mixed.rows[0].value===null);
 const historical=fixture();historical.quotas.providers[0].error=true;
 put(historical);const failed=await load();
 check('来源刷新失败不是实时，即使同页其他条目实时',failed.state==='live'&&failed.rows[0].state==='cached'&&!core.primary(failed));
 const un=fixture();un.quotas.stations[0].accounts[0].unlimited=true;
 put(un);const limited=await load();
 check('无限额不跨缓存沿用',core.amount(limited.rows[2])==='不限额'&&core.amount(core.select(limited,clock+181000).rows[2])==='—');
 put(fixture());
 const realOpen=fs.openSync;let opened=0;
 try{
  fs.openSync=(file,...args)=>{opened++;return realOpen(file,...args)};
  for(const [k,id] of [['离线',false],['身份未知',null],['无起始时间',{pid:5}],['未来启动',{pid:5,startedAt:clock+1}]]){
    check(k+'时不读文件',none(await load(()=>id))&&opened===0);
  }
 }finally{fs.openSync=realOpen}
 for(const [k,id] of [['中途退出',false],['中途换进程',{...pass,pid:1}],['同 PID 新启动',{...pass,startedAt:clock-5000}]]){
   let n=0;check(k+'不交付旧值',none(await load(()=>n++?id:pass))&&n===2);
 }
 let n=0;
 const changed=await load(()=>{if(n++)put({...fixture(),enabled:false});return pass});
 check('读取过程中关闭共享不显示旧值',none(changed));
 check('关闭后拒绝读数',(await load()).reason==='disabled');
 put({available:true,stale:false,generatedAt:clock,quotas:fixture().quotas});
 check('不以 CLI 外壳代替共享开关',none(await load()));
 put(Buffer.alloc(524289,65));check('超 512 KiB 不读入',none(await load()));
 put(Buffer.from([0xfa,0xfa]));check('非法 UTF-8 拒绝',none(await load()));
 put(fixture());
 const extra=p.join(dir,'also.json');fs.linkSync(file,extra);
 check('外部硬链接拒绝',none(await load()));fs.unlinkSync(extra);
 const home=p.join(appData,'actual');
 fs.renameSync(dir,home);fs.symlinkSync(home,dir,'junction');
 check('目录联接拒绝',none(await load()));fs.unlinkSync(dir);fs.renameSync(home,dir);
 const input=new PassThrough(),output=new PassThrough(),requests=[];
 let mode='reply';
 output.on('data',raw=>{
  const s=raw.toString().trim();
  assert.match(s,/^QV1 [a-f0-9]{32}$/);requests.push(s);
  if(mode==='drop')return;
  if(mode==='unknown')return input.write(s+' UNKNOWN\n');
  const reply=s+' '+pass.pid+' '+pass.startedAt+'\r\n';
  input.write('QV1 '+'0'.repeat(32)+' OFF\n');input.write(reply.slice(0,13));input.write(reply.slice(13));
 });
 const disabled=fromDesktop({input,output,appData,enabled:false});
 check('不获原生授权时不请求身份',none(await disabled())&&requests.length===0);
 const reader=fromDesktop({input,output,appData,enabled:true,timeout:50});
 const current=Date.now(),copy=fixture();
 const offset=current-clock,adjust=(k,x)=>['resetAt','generatedAt','updatedAt'].includes(k)?x+offset:x;
 pass.startedAt+=offset;
 put(JSON.parse(JSON.stringify(copy,adjust)));
 const pair=await Promise.all([reader(),reader()]);
 check('合并重叠面板查询，分段和错乱回件不影响有效匹配',requests.length===2&&new Set(requests).size===2&&pair.every(x=>x.state==='live'));
 mode='drop';const wait=reader();
 check('管道超时清空旧值，不重播',none(await wait)&&requests.length===3);
 input.write(requests[2]+' '+pass.pid+' '+pass.startedAt+'\n');
 mode='unknown';
 check('迟到回执不能覆盖本次身份失败',none(await reader())&&requests.length===4);
 mode='reply';check('下一轮可恢复实时',(await reader()).state==='live'&&requests.length===6);
 input.write('a'.repeat(390));check('异常管道停用并清空',none(await reader())&&requests.length===6);
 check('全程零外呼',outbound===0);
 const hashes={};
 for(const s of ['app/server/quota-view.js','app/server/quota-core.cjs','app/server/project-quota.cjs','tests/quota.cjs'])hashes[s]=hash(p.join(root,s));
 fs.writeFileSync(p.join(root,'evidence/quota.json'),JSON.stringify({passed:checks.length,checks,hashes,external:outbound,synthetic:true},null,2)+'\n');
 console.log('PASS',checks.length,'synthetic quota fixtures and transport cases');
}
run().catch(e=>{console.error(e.stack.slice(0,640));process.exitCode=1}).finally(()=>{
 const final=fs.realpathSync.native(appData);assert.equal(p.dirname(final),base);assert.match(p.basename(final),/^ts-quotas-[a-zA-Z0-9]{6}$/);
 fs.rmSync(final,{recursive:true,maxRetries:1});
});
