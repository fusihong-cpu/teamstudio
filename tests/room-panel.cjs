'use strict';
// Runs generated UI handlers, not a rendered layout. Desktop authority,
// loopback nonce and model wire protocol are the actual production code.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),vm=require('node:vm'),http=require('node:http');
const {setTimeout:delay}=require('node:timers/promises'),assert=require('node:assert/strict');
const core=require('../app/server/workflow-core.cjs'),prefs=require('../app/server/settings-core.cjs');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-房间 面板-'));
const {owner,until}=require('./private-panel.cjs')(home,'rooms');
const checks=[],check=(n,v)=>{assert.ok(v,n);checks.push(n)};
const model='composer:local',requests=[],queries=[];
const fixture=http.createServer((req,res)=>{
 let line='';req.setEncoding('utf8').on('data',c=>line+=c).on('end',()=>{
  queries.push(req.method+' '+req.url);
  const json=data=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data))};
  if(req.method==='GET'&&['/api/tags','/api/ps'].includes(req.url))
    return json({models:[{name:model,model,details:{format:'gguf'},size:1200,digest:'c'.repeat(64)}]});
  if(req.method==='POST'&&req.url==='/api/show')return json({capabilities:['completion'],thinking:{values:['low','high']}});
  if(req.method==='POST'&&req.url==='/api/chat'){
   requests.push(JSON.parse(line));
   return json({model,done:true,done_reason:'stop',message:{role:'assistant',content:'答复 '+requests.length+' @全部 <b>仅作文本</b>',thinking:'NO_LEAK'}});
  }
  assert.fail('unexpected endpoint');
 });
});
function dom(doc){
 const els=new Map(),timers=new Map();let serial=0;
 class Fake{
   constructor(id=''){Object.assign(this,{id,value:'',hidden:false,disabled:false,textContent:'',innerHTML:'',attrs:{},dataset:{},
     listeners:{},scrollHeight:30,scrollTop:0,clientHeight:300,classList:{toggle(){},add(){},remove(){}}})}
   querySelector(s){return el(s)}
   querySelectorAll(){return []}
   setAttribute(k,v){this.attrs[k]=String(v)}
   removeAttribute(k){delete this.attrs[k]}
   contains(){return true}
   addEventListener(k,f){this.listeners[k]=f}
   replaceChildren(){this.innerHTML='';this.textContent=''}
   append(){}
   focus(){this.focused=true}
   scrollIntoView(){}
 }
 const el=s=>{if(!els.has(s))els.set(s,new Fake(s.slice(1)));return els.get(s)};
 const field=id=>el('#'+id),docRoot=new Fake();
 docRoot.createElement=()=>new Fake();
 const ctx={document:docRoot,workflowCore:core,studioSettings:prefs,ic:()=>'',
   setTimeout:(cb,ms)=>{timers.set(++serial,{cb,ms});return serial},clearTimeout:key=>timers.delete(key)};
 const escape=doc.split('\n').find(s=>s.includes(' esc=s=>String(')).split(' esc=')[1];
 const body=doc.slice(doc.indexOf('function mountSettings('),doc.indexOf('function makeQuotaView('))+
    '\n'+doc.slice(doc.indexOf('function mountRooms('),doc.indexOf('const desk=(()=>{'));
 vm.runInNewContext('const esc='+escape+'\n'+body,ctx,{timeout:1500});
 const wake=async()=>{const row=[...timers].at(-1);assert.ok(row);timers.delete(row[0]);await row[1].cb()};
 return {ctx,field,el,wake,timers};
}
async function main(){
 await new Promise(r=>fixture.listen(0,'127.0.0.1',r));
 await owner(true,async({doc,send})=>{
   check('受托进程没有协作入口',!doc.includes('window.__studioRooms=true;'));
   check('即便受托进程令牌正确也禁止查协作档案',(await send({command:'state'})).status===403);
 });
 await owner(false,async({doc,send,call})=>{
   check('独立桌面明确拥有协作入口',doc.includes('window.__studioRooms=true;'));
   check('错误令牌不能读房间',(await send({command:'state'},'rooms','0'.repeat(64))).status===403);
   const local={origin:'http://127.0.0.1:'+fixture.address().port,model,engine:'ollama',label:'演示模型'};
   const team={version:1,active:'example',teams:[{id:'example',name:'演示团队',goal:'',stages:[]}],nodes:[]};
   await call({revision:0,data:{...team,settings:{...prefs.settings(),local}}},'save_studio');
   const {ctx,field:f,el,wake,timers}=dom(doc);
   const settings=el('settings'),basic={snapshot:()=>({editable:true,revision:1,data:team}),write:()=>assert.fail(),checkLocal:()=>assert.fail()};
   ctx.mountSettings(settings,basic);
   check('普通设置不含空开关',!settings.innerHTML.includes('id="setRoomToggle"'));
   ctx.mountSettings(settings,{...basic,roomSupport:true});
   check('桌面设置使用独立默认关闭的控件',settings.innerHTML.includes('id="setRoomToggle"')&&settings.innerHTML.includes('aria-checked="false"'));
   const workflow=ctx.mountWorkflow(el('workflow'),{defaults:()=>prefs.settings().workflow,registry:()=>({revision:1,nodes:[]}),
     projects:async()=>[],trial:async()=>assert.fail(),catalog:{list:()=>[],append:async()=>assert.fail()}});
   const root=el('conversation'),controls=f('rmControls'),input=f('rmText'),approval=f('rmApproval'),status=f('rmNotice');
   const commands=[];let hold,release,drop=false;
   const panel=ctx.mountRooms(root,{field:f,stage:text=>workflow.stageRoom(text),call:async a=>{
     commands.push(a.command);const out=await call(a);
     if(drop&&a.command==='post'){drop=false;throw Error('simulated lost acknowledgement')}
     if(a.command===hold){hold=null;await new Promise(r=>release=r)}
     return out;
   }});
   const press=(rm,id='')=>root.listeners.click({target:{closest:()=>({dataset:{rm,id}})},preventDefault(){}});
   const settle=()=>until(()=>!controls.disabled);
   const click=async(rm,id)=>{press(rm,id);await settle()};
   const submit=async()=>{press('post');press('post');await settle()};
   const key=isComposing=>input.listeners.keydown({key:'Enter',ctrlKey:true,isComposing,preventDefault(){}});
   const result=f('rmTranscript'),toggle=f('setRoomToggle');
   try{
     await panel.sync();
     check('首次关闭，只有状态查询，零模型读取',f('roomNav').hidden&&f('setRoomOpen').hidden&&!queries.length&&commands.join()==='state');
     await toggle.onclick();
     check('开启后复读，不自动拉群',!f('roomNav').hidden&&toggle.attrs['aria-checked']==='true'&&!queries.length);
     await panel.enter();
     f('rmName').value='周报组';await click('create');
     const {id}=(await call({command:'state'})).rooms[0];
     const read=(channel='')=>call({command:'read',id,channel,before:''});
     check('实名组保存在本机，初始成员为空',(await read()).members.length===0&&f('rmIndex').innerHTML.includes('周报组'));
     await click('add');
     check('仅打开编辑器不会探测本机服务',!f('rmEdit').hidden&&!queries.length);
     f('rmAlias').value='审稿人';f('rmPersona').value='planner';f('rmAgent').value='assistant';f('rmModel').value=model;
     await click('models');
     check('读取在用模型后，依据服务显示可请求档位',!f('rmEffort').disabled&&f('rmEffort').innerHTML.includes('value="high"')&&f('rmLevels').textContent.includes('不能据此断言'));
     f('rmEffort').value='high';await click('save-seat');
     const member=(await read()).members[0];assert.ok(member,status.textContent);
     check('独立登记人设、模型与档位，无模型生成',member.effort==='high'&&member.persona==='planner'&&member.model===model&&!requests.length);
     input.value='@审稿人 仅共同期限周五';key(true);
     check('输入法候选期间不预览',!controls.disabled&&approval.hidden);
     key(false);await settle();
     check('文字提及只预览笔记，不点名',input.readOnly&&approval.innerHTML.includes('保存笔记')&&!requests.length);
     await submit();const note=(await read()).turns[0];
     check('双击保存只有一次，无模型回复',commands.filter(x=>x==='post').length===1&&!note.replies.length&&!requests.length);
     await click('pin',note.id+':u');
     check('经明确选择才共享片段',f('rmPins').innerHTML.includes('共同期限周五'));
     input.value='确认主题';await click('mention',member.id);await click('preview');
     check('预览显示点名、摘录和正文，不触发生成',approval.innerHTML.includes('确认点名')&&approval.innerHTML.includes('审稿人')&&approval.innerHTML.includes('共同期限周五')&&!requests.length);
     await submit();await until(()=>requests.length===1);await delay(120);await wake();
     check('真实 POST 带已选模型和档位，且只生成一次',requests.length===1&&requests[0].model===model&&requests[0].think==='high'&&JSON.stringify(requests[0]).includes('共同期限周五'));
     check('回件只显安全正文且文字提及不会自触发',result.innerHTML.includes('&lt;b&gt;仅作文本')&&!result.innerHTML.includes('<b>')&&!result.innerHTML.includes('NO_LEAK')&&requests.length===1);
     const answer=(await read()).turns.at(-1);const ref=answer.id+':0';
     input.value='群草稿';await click('dm',member.id);
     check('切至单独询问，不继承群草稿与摘录',input.value===''&&f('rmPins').hidden&&f('rmTargets').hidden&&!result.innerHTML.includes('确认主题'));
     input.value='私密草稿';await click('public');
     check('群草稿在独立槽位恢复',input.value==='群草稿'&&!result.innerHTML.includes('私密草稿'));
     await click('dm',member.id);await click('preview');
     check('私信预览只含本人和当前文字',approval.innerHTML.includes('确认单聊')&&approval.innerHTML.includes('私密草稿')&&!approval.innerHTML.includes('共同期限'));
     await submit();await until(()=>requests.length===2);await delay(120);await wake();
     const direct=JSON.stringify(requests[1]);
     check('实际私信传输不带群消息或旧回件',direct.includes('私密草稿')&&!direct.includes('共同期限')&&!direct.includes('确认主题')&&!direct.includes('答复 1'));
     check('私聊回件无转工作流或置顶动作',result.innerHTML.includes('答复 2')&&!result.innerHTML.includes('带到工作流')&&!result.innerHTML.includes('共享摘录'));
     await click('public');check('群内不显示单聊正文',!result.innerHTML.includes('私密草稿')&&!result.innerHTML.includes('答复 2'));
     await click('draft',ref);
     check('公开回件仅带入可编辑的本机目标',f('workflowGoal').value===answer.replies[0].text&&f('wfPolicy').value==='local'&&f('wfKind').value==='general'&&requests.length===2);
     await click('draft',note.id+':u');
     check('已有目标不得覆盖',f('workflowGoal').value===answer.replies[0].text&&status.textContent.includes('不会覆盖'));
     await click('mention',member.id);input.value='只送一次';await click('preview');
     drop=true;press('post');await until(()=>status.textContent.includes('未核实'));await until(()=>requests.length===3);
     const submitted=commands.length;
     press('preview');press('post');key(false);
     check('丢失提交回执时锁住输入，仅上方刷新可用',controls.disabled&&approval.hidden&&commands.length===submitted&&status.textContent.includes('勿重复发送'));
     await click('refresh');await delay(120);await click('refresh');
     check('手动核对恢复，不重发或保留旧点名',!input.value&&f('rmTo').textContent.includes('无人回答')&&requests.length===3&&result.innerHTML.includes('答复 3'));
     const mutate=async()=>{const state=await call({command:'state'});await call({command:'toggle',key:state.key,enabled:!state.enabled})};
     input.value='马上失效的草稿';await click('mention',member.id);await click('preview');
     await mutate();await mutate();await wake();
     check('两轮刷新之间关开，也撤销旧确认和显示',!input.value&&approval.hidden&&!result.innerHTML&&f('rmMeeting').hidden&&status.textContent.includes('重新选择'));
     await click('choose',id);
     check('重选后不恢复旧草稿与摘录',!input.value&&f('rmPins').hidden&&f('rmTo').textContent.includes('无人回答'));
     await click('dm',member.id);input.value='只给原席位看';await click('preview');
     const roster=await read(),approvalModel=await call({command:'verify',id,audience:roster.audience,model});
     await call({command:'seat',id,audience:roster.audience,replace:member.id,name:member.name,agent:member.agent,
       persona:member.persona,effort:member.effort,token:approvalModel.token});
     await wake();check('同名替换：私信与输入先清空，不转群或新帐号',!input.value&&approval.hidden&&f('rmMeeting').hidden&&!result.innerHTML&&!f('rmTo').textContent);
     await click('choose',id);const fresh=(await read()).members[0];
     await click('dm',fresh.id);
     check('新席位私聊从空白开始',fresh.id!==member.id&&!input.value&&!result.innerHTML.includes('私密草稿')&&!result.innerHTML.includes('答复'));
     await click('public');await click('edit',fresh.id);await click('remove',fresh.id);
     check('移除先显示边界、不直接删除',f('rmRemove').innerHTML.includes('仍留本机')&&(await read()).members.length===1);
     await click('confirm-remove',fresh.id);
     check('移出后无旧名单摘录与旧操作',(await read()).members.length===0&&f('rmPins').hidden&&!result.innerHTML.includes('带到工作流'));
     input.value='不应出现在新窗口';hold='preview';press('preview');await until(()=>!!release);
     panel.leave();release();await delay(30);
     check('离开后迟到预览不得回填',!input.value&&approval.hidden&&!approval.innerHTML&&!result.innerHTML&&!timers.size);
     await panel.enter();
     check('再次进入没有继承待发文本，只有持久本机记录',!input.value&&result.innerHTML.includes('确认主题')&&requests.length===3);
     await toggle.onclick();
     check('关闭入口后清场，零新增请求',f('roomNav').hidden&&controls.hidden&&!result.innerHTML&&!timers.size&&requests.length===3);
   }finally{panel.leave()}
 });
 await owner(false,async({call})=>{
   check('宿主重启保持关闭，不恢复发送权',!(await call({command:'state'})).enabled&&requests.length===3);
 });
 const report={passed:checks.length,checks,outbound:0,localGenerations:requests.length,scope:'Generated handlers in synthetic DOM. Real isolated desktop owner + private RPC + loopback fixture. No real model or rendered layout.'};
 fs.writeFileSync(p.join(__dirname,'../evidence/room-panel.json'),JSON.stringify(report,null,2)+'\n');
 console.log('PASS',checks.length,'room panel actions');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 fixture.close();fixture.closeAllConnections();
 if(fs.realpathSync.native(home)===home&&p.dirname(home)===temp&&p.basename(home).startsWith('ts-房间 面板-'))
    fs.rmSync(home,{recursive:true,force:true,maxRetries:4});
});
