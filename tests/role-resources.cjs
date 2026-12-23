'use strict';
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-roles-'));
for(const env of ['STUDIO_STORAGE_ROOT','USERPROFILE','LOCALAPPDATA','HOME','APPDATA'])process.env[env]=home;
const rejectNetwork=()=>{throw Error('unexpected network in local suite')};
global.fetch=rejectNetwork;require('node:http').request=rejectNetwork;require('node:https').request=rejectNetwork;
const {makeLease,usage}=require('../app/server/role-resources');
const {sha}=require('../app/server/handoffs'),guard=require('../app/server/guard'),core=require('../app/server/workflow-core.cjs');
const checks=[],check=(name,v)=>{assert.ok(v,name);checks.push(name)};
async function denied(name,work){await assert.rejects(async()=>work());checks.push(name)}
const all={persona:'proofreader',knowledge:'media',mcp:'bridge',skill:'evidence'};
function bind(selection=all){
 const run=randomUUID(),dir=p.join(home,run),ctl=new AbortController();
 fs.mkdirSync(dir);let valid=true;
 const node='local_prepare',scope=sha(randomUUID()),model='local-shape-v1';
 const attempt={id:sha(randomUUID()),scope,model,source:node};
 const config={dir,run,node,stage:1,index:0,attempt,selection,authorized:()=>valid,signal:ctl.signal};
 const lease=makeLease(config),id=lease.identity;
 const required=lease.requested.map(x=>x.kind+'.'+x.id);
 const result=()=>({provider:node,attempt:attempt.id,model,scope,text:'本地角色回件',status:'complete'});
 const ack=async kind=>{
   const {content}=await lease.use(id,kind,selection[kind]);
   return {content,digest:sha([id,kind,selection[kind],sha(content)])};
 };
 return {config,lease,id,required,result,attempt,ack,ctl,revoke(){valid=false}};
}
(async()=>{
 const a=bind();
 check('选择顺序确定',a.required.join(',')==='knowledge.media,mcp.bridge,persona.proofreader,skill.evidence');
 const acks=[];
 for(const {kind} of a.lease.requested){
   const {content,digest}=await a.ack(kind);
   acks.push(digest);
   const marker={persona:'标明待查',skill:'输入、交付、验收',knowledge:'可解码性',mcp:'stdio'};
   check('岗位实际得到 '+kind,content.includes(marker[kind])&&content.length<160&&!content.includes('保留原指纹'));
 }
 const value=a.result();
 a.lease.finish(a.id,acks,value);
 await denied('复制回件无法伪装授权',()=>usage({...value},a.config,a.attempt,a.required));
 const rows=usage(value,a.config,a.attempt,a.required);
 check('四个回件只有种类、标识与指纹',rows.every((x,i)=>Object.keys(x).length===3&&x.digest===acks[i]));
 await denied('不能复用签收',()=>usage(value,a.config,a.attempt,a.required));
 await denied('已结束不可再访问',()=>a.ack('persona'));
 for(const key of ['node','stage','index','run','attempt','scope']){
   const b=bind({persona:'planner'});await denied('跨 '+key+' 隔离',()=>b.lease.use({...b.id,[key]:'other'},'persona','planner'));
 }
 const b=bind({knowledge:'receipt'});
 await denied('拒绝未选资源',()=>b.lease.use(b.id,'skill','evidence'));
 await denied('拒绝同类不同资料',()=>b.lease.use(b.id,'knowledge','project'));
 await denied('越界路径不属于能力',()=>core.profile({knowledge:'../project'}));
 await denied('只准登记工具',()=>core.profile({mcp:'shell'}));
 await denied('无外部授权不创建租约',()=>makeLease({...b.config,node:'relay',attempt:{...b.attempt,source:'relay'}}));
 await denied('跨目录不能附着旧租约',()=>makeLease({...b.config,dir:a.config.dir}));
 await denied('授权误型拒绝',()=>makeLease({...b.config,authorized:()=>'false'}));
 const next=await b.ack('knowledge');
 check('不同岗位只得选中的一条',next.content.includes('签收只证明')&&!next.content.includes('可解码性'));
 await denied('同类不能重复取',()=>b.ack('knowledge'));
 await denied('不能凑签收',()=>b.lease.finish(b.id,[sha('fake')],b.result()));
 for(const mode of ['empty','changed','expired','revoke','cancel','unrequested','unauthenticated']){
    const c=bind({persona:'producer'});
    if(mode==='empty'){await denied('未读不签收',()=>c.lease.finish(c.id,[],c.result()));continue}
    if(mode==='revoke'){c.revoke();await denied('撤权后不能读取',()=>c.ack('persona'));continue}
    if(mode==='cancel'){c.ctl.abort();await denied('取消后不能读取',()=>c.ack('persona'));continue}
    const {digest}=await c.ack('persona'),v=c.result();
    if(mode==='unauthenticated'){v.model='wrong';await denied('换模型不签收',()=>c.lease.finish(c.id,[digest],v));continue}
    c.lease.finish(c.id,[digest],v);
    if(mode==='expired')c.revoke();
    if(mode==='changed')v.text+=' changed';
    await denied('签收后核对 '+mode,()=>usage(v,c.config,c.attempt,mode==='unrequested'?[]:c.required));
 }
 async function circuit(tamper){
  const {config,required}=bind({knowledge:'project'}),{node,attempt:{model,scope}}=config;
  const policy={boundary:'local',capability:'text',protocol:'local',maxCost:0,model,scope,priority:[node],
    avoid:['independent'],bindings:[{id:node,model,protocol:'local',resource:node}],require:required,
    intake:sha([config.run,1,0,sha('隔离输入')])};
  const result=await guard.execute({...config,policy,input:'隔离输入',
    candidates:()=>[{id:node,model,resource:node,authorized:true,health:'ready',scope,boundary:'local',protocol:'local',cost:0,quota:'local',
      observedAt:Date.now(),expiresAt:Date.now()+60000,quality:90,reliability:95,latencyMs:1,capabilities:['text']}],
    prepare:()=>({ready:true,send:async({attempt,signal})=>{
      const value={attempt:attempt.id,scope,model,provider:node,status:'complete',text:'已核实'};
      if(tamper)return value;
      const lease=makeLease({...config,attempt,signal}),who=lease.identity;
      const {content}=await lease.use(who,'knowledge','project');
      return lease.finish(who,[sha([who,'knowledge','project',sha(content)])],value);
    }}),
    reviewer:{resource:'independent',check:({digest})=>({digest,decision:'approve'})}});
  return result;
 }
 const valid=await circuit(false),invalid=await circuit(true);
 check('真实监护器绑定本次凭证',valid.ok&&valid.record.final.resources[0].id==='project');
 check('只回文字不得冒充已调用',!invalid.ok&&invalid.reason==='denied'&&!invalid.record.events.some(x=>x.type==='accept'));
 check('账本无原始指令、用户路径或摘录',!JSON.stringify(valid.record).includes(home)&&!JSON.stringify(valid.record).includes('保留原指纹'));
 const report={passed:checks.length,checks,externalRequests:0,realLocalMcp:true,
  hashes:Object.fromEntries(['role-resources.js','role-options.json','guard.js','guard-ledger.js','managed.js','workflow-core.cjs'].map(f=>[f,sha(fs.readFileSync(p.join(__dirname,'../app/server',f),'utf8'))]))};
 fs.writeFileSync(p.join(__dirname,'../evidence/role-resources.json'),JSON.stringify(report,null,2));
 console.log('PASS',checks.length,'role resource boundary + stdio');
})().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,620))}).finally(()=>{
 assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^ts-roles-[A-Za-z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
