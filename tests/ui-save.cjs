'use strict';
// Drive the actual generated persistence and adapters with controlled RPC
// responses. Separately, settings-host.py runs the original local service.
const fs=require('node:fs'),p=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync(p.join(__dirname,'../app/server/studio.html'),'utf8');
const core=require('../app/server/settings-core.cjs'),workflow=require('../app/server/workflow-core.cjs');
const checks=[],test=(label,result)=>{assert.ok(result,label);checks.push({label,ok:true})};
function part(start,end){
 const from=html.indexOf(start),to=html.indexOf(end,from+start.length);
 assert(from>0&&to>from,start);return html.slice(from,to);
}
const source=part('function state(t)','async function boot()')+'\n'+
  part('preferences=mountSettings(', "window.addEventListener('beforeunload'")+'\n'+
  'var catalog=({'+part('catalog:{','trial:async args=>')+'}).catalog;';
const original=core.settings(),desired=core.settings({...original,workflow:{...original.workflow,mode:'sequence',policy:'local'}});
const pattern=workflow.toTemplate(workflow.generate({goal:'生成演练清单',mode:'auto',kind:'general',policy:'review',edits:{}},workflow.example()),'演练清单');
function seat(mode='ok'){
 const db={version:1,nodes:[],teams:[{id:'team',name:'未修改'}],active:'team',settings:original};
 let backend={revision:1,data:structuredClone(db)},release,requests=[],pending=new Promise(resolve=>release=resolve);
 async function call(name,args){
  requests.push(name);
  if(name==='save_studio'){
   if(mode==='wait'&&backend.revision===1)await pending;
   if(mode==='decline')throw Error('write refused');
   if(args.revision!==backend.revision)throw Error('conflict');
   backend={revision:backend.revision+1,data:structuredClone(args.data)};
   return mode==='bad-ack'?{revision:14}:{revision:backend.revision};
  }
  assert.equal(name,'load_studio');
  const out=structuredClone(backend);
  if(mode==='stale')out.revision++;
  if(mode==='mismatch'){out.data.settings=original;delete out.data.workflowTemplates}
  if(mode==='timeout')throw Error('unknown');
  return out;
 }
 const ui={db,dirty:false,activeSave:false,blocked:false,rev:1,connected:true,localPanel:true,canRooms:true,
  call,q:()=>({}),mountSettings:(_,options)=>options,studioSettings:core,workflowCore:workflow,structuredClone,
  validate:structuredClone,ensure:assert.ok,toast(){},statestr:'',document:{querySelectorAll(){return []}}};
 vm.runInNewContext(source,ui,{timeout:1000});
 return {ui,release,requests,state:()=>structuredClone(backend)};
}
async function main(){
 const held=seat('wait'),ui=held.ui,writing=ui.preferences.write(desired,1);
 test('确认前其他页面仍使用旧策略',ui.activeSave&&ui.db.settings.workflow.policy==='review'&&ui.rev===1);
 await assert.rejects(ui.catalog.append(pattern));
 test('确认中不再并行发第二次保存',held.requests.length===1);
 ui.db.teams[0].name='编辑中';ui.dirty=true;
 held.release();await writing;
 test('保存期间其他页面的独立编辑不被丢弃',ui.db.teams[0].name==='编辑中'&&held.state().data.teams[0].name==='编辑中'&&ui.rev===3&&ui.db.settings.workflow.policy==='local');
 test('确认包含原始设置的回读',held.requests.filter(x=>x==='load_studio').length===1&&held.requests.filter(x=>x==='save_studio').length===2);
 for(const mode of ['decline','mismatch','stale','timeout','bad-ack']){
   for(const kind of ['settings','template']){
    const {ui,requests}=seat(mode);
    await assert.rejects(kind==='settings'?ui.preferences.write(desired,1):ui.catalog.append(pattern));
    test(kind+' '+mode+'：不将未确认的设置或模板显示为生效',ui.blocked&&!ui.activeSave&&!ui.db.workflowTemplates&&
      ui.db.settings.workflow.policy==='review'&&requests.filter(x=>x==='save_studio').length===1);
    await assert.rejects(ui.preferences.checkLocal({revision:ui.rev}));
    await assert.rejects(ui.catalog.append(pattern));
    test(kind+' '+mode+'：不自动再次写入或试连',requests.filter(x=>x==='save_studio').length===1);
   }
 }
 const final=seat(),committed=await final.ui.catalog.append(pattern);
 test('确认后增加一份模板',committed===2&&final.ui.db.workflowTemplates.length===1&&final.requests.join(',')==='save_studio,load_studio');
 const pending=seat();
 await assert.rejects(pending.ui.preferences.write(desired,0));
 test('旧版本本页草稿不发请求',!pending.requests.length&&!pending.ui.blocked);
 fs.writeFileSync(p.join(__dirname,'../evidence/ui-save.json'),JSON.stringify({checks,passed:checks.length,transport:'controlled local RPC, generated JS, no browser'},null,2)+'\n');
 console.log('PASS',checks.length,'UI storage cases');
}
main().catch(e=>{console.error(e.stack.slice(0,650));process.exitCode=1});
