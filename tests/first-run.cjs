'use strict';
// Exercises actual generated editor functions with a tiny form driver, then
// cold-reads the saved JSON through the server. This is not a browser test.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-onboard-'));
for(const key of ['LOCALAPPDATA','USERPROFILE','APPDATA','HOME','STUDIO_STORAGE_ROOT'])process.env[key]=home;
let external=0;
const deny=()=>{external++;throw Error('external calls disabled')};
global.fetch=deny;require('node:net').Socket.prototype.connect=deny;
for(const m of ['spawn','spawnSync','exec','execFile','fork'])require('node:child_process')[m]=deny;
const api=require('../app/server/index'),core=require('../app/server/workflow-core.cjs');
const settings=require('../app/server/settings-core.cjs');
const html=fs.readFileSync(p.join(__dirname,'../app/server/studio.html'),'utf8');
const part=(start,end)=>{
 const a=html.indexOf(start),b=html.indexOf(end,a+start.length);
 assert(a>0&&b>a,start+' to '+end);return html.slice(a,b);
};
const checks=[],check=(n,v)=>{assert.ok(v,n);checks.push(n)};
const pending=[];
const clone=v=>JSON.parse(JSON.stringify(v));
function editor(){
 const ui={},form={},win={};
 win.parent=win;
 const ctx={window:win,Blob,crypto:{randomUUID:crypto.randomUUID},structuredClone,
    $:s=>ui[s]??={value:''},popup:(title,view,submit,next)=>Object.assign(form,{title,view,next}),
    field:()=>'',select:(_k,_n,v)=>v,esc:s=>s,del:()=>'',render(){},save(){pending.push('edit')},
    workflowCore:core,studioSettings:settings};
 const src=[part('const uid=','function toast('),part('function ensure(','const pending=new Map();'),
    part('function change(fn)','function listNodes('),part('const manualNode=','function caution('),
    part('function nodeForm(id)','// A run starts only'),
    'globalThis.api={fresh:defaults,get:()=>db,set:data=>db=validate(data),form:nodeForm,roster:()=>db.nodes.map(n=>n.id)};'].join('\n');
 vm.runInNewContext(src,ctx,{timeout:1200,codeGeneration:{strings:false,wasm:false}});
 return {...ctx.api,ui,next:row=>form.next(row),view:()=>form.view};
}
const call=(name,args={})=>api.call({name,arguments:args},true);
async function main(){
 const a=editor(),first=clone(a.get());
 check('首次打开：仅一支未分配团队，不含可执行节点',first.teams.length===1&&!first.nodes.length&&
   first.teams[0].stages.flatMap(s=>s.roles).every(x=>!x.node&&!x.model&&!x.task&&!x.gate&&x.access==='只读'));
 const data={...first,settings:settings.settings()};
 const saved=await call('save_studio',{revision:0,data});
 check('第一次只保存总设置',saved.structuredContent?.revision===1);
 const loaded=(await call('load_studio')).structuredContent;
 assert.deepEqual(loaded.data,data);
 check('保存设置后仍无账户和执行节点',core.inventory({revision:loaded.revision,nodes:loaded.data.nodes}).every(c=>c.local||!c.registered));
 const refused=await call('run_teams',{teams:[data.active],revision:1,task:'未分配的临时团队不能派发'});
 check('无节点的团队不能借默认角色自动派单',refused.isError&&external===0);
 const actor=editor();actor.set(data);actor.form();
 const choices=core.inventory().filter(c=>!c.local);
 check('原添加节点入口只提供已知适配器和非执行记录',choices.every(c=>actor.view().includes('value="'+c.id+'"'))&&
  !['owner','core','local_prepare'].some(id=>actor.view().includes('value="'+id+'"')));
 const adapter=actor.ui['#form [name=adapter]'],alias=actor.ui['#form [name=name]'];
 for(const x of choices){
  adapter.value=x.id;adapter.onchange();assert.equal(alias.value,x.name);assert(!actor.ui['#nodeGuide'].textContent.includes('undefined'));
 }
 check('全部候选可逐个选择，预填中性名称并提醒授权',!pending.length&&external===0);
 alias.value='我的候选';adapter.value='doubao';adapter.onchange();
 check('切换候选不覆盖用户自己起的名称',alias.value==='我的候选');
 const row={name:alias.value,adapter:adapter.value,models:'trial\ntrial',note:''};
 actor.next(row);
 const updated=clone(actor.get());
 check('明确登记的节点使用受支持 ID，只出现一次',updated.nodes.length===1&&updated.nodes[0].id==='doubao'&&updated.nodes[0].models.length===1);
 check('登记不会替用户分配岗位',!updated.teams[0].stages[0].roles[0].node);
 actor.form();check('已登记的入口不再供重复选择',!actor.view().includes('value="doubao"'));
 for(const forbidden of ['doubao','owner','core','local_check','unknown']){
  assert.throws(()=>actor.next({...row,name:'另一个名称',adapter:forbidden}));assert.deepEqual(clone(actor.get()),updated);
 }
 check('重复、未知或内部执行器 ID 均拒绝',true);
 actor.form('doubao');actor.next({...row,adapter:'codex_main',name:'更名后'});
 check('编辑不允许把已保存的入口换成其他账号',actor.get().nodes[0].id==='doubao'&&actor.get().nodes[0].name==='更名后');
 actor.form();actor.next({...row,adapter:'',name:'内部备注'});
 const neutral=clone(actor.get());
 check('仅作记录的自定义节点不能冒充已接入适配器',neutral.nodes.length===2&&core.inventory({revision:2,nodes:neutral.nodes.map(n=>n.id)}).filter(c=>c.registered&&!c.local).length===1);
 const previous=clone(neutral);previous.teams[0].stages[0].roles[0].node='doubao';
 const old=editor();old.set(previous);assert.deepEqual(clone(old.get()),previous);
 check('载入已有配置原样保留分工与节点',true);
 check('未启动外部程序或访问网络',external===0);
 const report={fixture:'generated editor functions + synthetic form + server call',passed:checks.length,checks,external,
  panel:crypto.createHash('sha256').update(html).digest('hex'),choices:choices.length};
 fs.writeFileSync(p.join(__dirname,'../evidence/first-run.json'),JSON.stringify(report,null,2)+'\n');
 console.log('PASS',checks.length,'first-start checks;',choices.length,'adapter choices');
}
main().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,500))}).finally(()=>{
 assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^ts-onboard-[a-zA-Z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
