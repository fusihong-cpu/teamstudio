'use strict';
// Generated panel event handlers in a small DOM stand-in, with the original
// nonce-protected desktop owner and a deliberately empty, temporary profile.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),vm=require('node:vm'),http=require('node:http');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const core=require('../app/server/workflow-core.cjs'),prefs=require('../app/server/settings-core.cjs');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-定时 面板-'));
const checks=[],check=(n,v)=>{assert.ok(v,n);checks.push(n)};
const model='local-compose:small',query=[],commands=[];
const fixture=http.createServer((req,res)=>{
 query.push(req.method+' '+req.url);
 const data={name:model,model,details:{format:'gguf'},size:120,digest:'c'.repeat(64)};
 res.writeHead(200,{'Content-Type':'application/json'});
 res.end(JSON.stringify({models:[data]}));
});
const {owner,until}=require('./private-panel.cjs')(home,'schedule');
async function main(){
 await new Promise(r=>fixture.listen(0,'127.0.0.1',r));
 await owner(true,async({doc,send})=>{
   check('受托进程不获得定时能力标记',!doc.includes('window.__studioSchedule=true;'));
   check('受托进程持有本窗令牌仍不能查定时',(await send({command:'list'})).status===403);
 });
 await owner(false,async({doc,send,call})=>{
   check('原桌面文档明确启用入口',doc.includes('window.__studioSchedule=true;')&&doc.includes("nav('schedule',symbol.time,'定时')"));
   check('无当天令牌拒绝定时读取',(await send({command:'list'},'schedule','0'.repeat(64))).status===403);
   check('不接受外部唤醒参数',(await send({command:'pulse',clock:Date.now()})).value.isError);
   const local={origin:'http://127.0.0.1:'+fixture.address().port,model,engine:'ollama',label:'演示模型'};
   const team={version:1,active:'example',teams:[{id:'example',name:'演示团队',goal:'',stages:[]}],nodes:[]};
   const saved=core.toTemplate(core.generate({goal:'给出开头，然后提炼标题',kind:'general',mode:'sequence',policy:'local'},{nodes:[]}), '双步骤');
   const alt=core.toTemplate(core.generate({goal:'整理报告',mode:'review',kind:'general',policy:'local'},{nodes:[]}), '需独立复核');
   const registered=await call({revision:0,data:{...team,workflowTemplates:[saved,alt],settings:{...prefs.settings(),local}}},'save_studio');
   check('真实规划器模板登记后按可执行范围区分',(await call({command:'list'})).templates.map(x=>x.available).join()==='true,false');
   const source=doc.slice(doc.indexOf('function mountSchedule('),doc.indexOf('const desk=(()=>{'));
   const escape=doc.split('\n').find(s=>s.includes(' esc=s=>String(')).split(' esc=')[1];
   assert.ok(source.length>5000&&escape);
   const ctx={setInterval:()=>1,clearInterval:()=>{},document:{hidden:false}};
   vm.runInNewContext('const esc='+escape+'\n'+source,ctx,{timeout:1200});
   const els=new Map(),listeners={};
   function el(key){
     if(!els.has(key))els.set(key,{value:'',hidden:false,innerHTML:'',textContent:'',attrs:{},
       focus(){},contains(){return false},querySelectorAll(){return []},selectedOptions:[{disabled:false}],
       classList:{toggle(){}},setAttribute(k,v){this.attrs[k]=v}});
     return els.get(key);
   }
   const root=el('root'),pane=el('.sc-pane'),list=el('.sc-list'),status=el('.sc-status');
   root.querySelector=el;root.addEventListener=(n,fn)=>listeners[n]=fn;
   let holdList,release,holdPlan,planRelease,simulateResult=false,seenRevision=registered.revision;
   const log=[];
   const panel=ctx.mountSchedule(root,{revision:()=>seenRevision,inspect:id=>log.push(id),call:async args=>{
     commands.push(args.command);
     if(simulateResult&&args.command==='result')return {at:Date.now(),outputs:['<b>只当文本</b>']};
     const out=await call(args);
     if(holdList&&args.command==='list'){holdList();holdList=null;await new Promise(r=>release=r)}
     if(holdPlan&&args.command==='preview'){holdPlan();holdPlan=null;await new Promise(r=>planRelease=r)}
     return out;
   }});
   const click=(sc,id='')=>listeners.click({target:{closest:()=>({dataset:{sc,id}})}});
   const settle=()=>until(()=>root.attrs['aria-busy']!=='true');
   panel.enter();await until(()=>list.innerHTML.includes('没有定时'));
   check('首次进入读取空档且不查询模型',!query.length&&commands.join()==='list');
   click('new');await settle();
   check('编辑器列出模板并说明不可用项',pane.innerHTML.includes('双步骤')&&pane.innerHTML.includes('需独立复核')&&pane.innerHTML.includes('不适用'));
   const date=new Date(Date.now()+86400000+8*3600000).toISOString().slice(0,10);
   const fields={Template:'双步骤',Date:date,Time:'09:00',Repeat:'weekly',Goal:'生成<b>示例</b>，然后概括标题'};
   for(const [k,v] of Object.entries(fields))el('#sc'+k).value=v;
   click('save');click('save');await settle();
   const savedRows=(await call({command:'list'})).rows;
   assert.equal(savedRows.length,1,status.textContent);
   const {id}=savedRows[0];
   check('双击只有一份未启用草稿',commands.filter(x=>x==='save').length===1&&savedRows[0].state==='paused'&&!query.length);
   check('列表以纯文本显示目标',list.innerHTML.includes('&lt;b&gt;示例')&&!list.innerHTML.includes('<b>示例'));
   click('preview',id);await settle();
   check('展示两步输入、来源和模型绑定',pane.innerHTML.includes('第 2 步')&&pane.innerHTML.includes('第 1 步的完整回件')&&pane.innerHTML.includes(model));
   check('核对只有目录和加载只读请求',query.join(',')==='GET /api/tags,GET /api/ps');
   listeners.keydown({key:'Escape'});await settle();
   check('取消核对后不能启用',pane.hidden&&!commands.includes('grant'));
   const late=new Promise(r=>holdPlan=r);
   click('preview',id);await late;panel.leave();planRelease();await delay(10);
   check('离开后迟到的核对单不再显示',pane.hidden&&!pane.innerHTML&&!list.innerHTML);
   panel.enter();await until(()=>list.innerHTML.includes('未启用'));
   seenRevision++;const n=commands.length;click('preview',id);await settle();
   check('旧工作流版本拦截启用',commands.length===n&&status.textContent.includes('版本'));
   seenRevision--;click('preview',id);await settle();
   click('grant');click('grant');await settle();
   check('显式点击才授权且不重复',commands.filter(x=>x==='grant').length===1&&list.innerHTML.includes('本窗口已启用'));
   check('显示下次时间和剩余次数',list.innerHTML.includes(date+' 09:00')&&list.innerHTML.includes('7 次'));
   const held=new Promise(r=>holdList=r);
   click('refresh');await held;
   click('pause',id);await settle();release();await delay(20);
   check('暂停后不接受更早的运行快照',list.innerHTML.includes('未启用')&&!list.innerHTML.includes('本窗口已启用'));
   check('真实私管暂停已落盘',!(await call({command:'list'})).rows[0].enabled);
   simulateResult=true;click('result',id);await settle();
   check('仅渲染已验回件文本，脚本标记不生效',pane.innerHTML.includes('&lt;b&gt;只当文本')&&!pane.innerHTML.includes('<b>只当文本'));
   panel.leave();
   check('退出页面清空已看原文',!pane.innerHTML&&!list.innerHTML);
 });
 await owner(false,async({call})=>{
   const items=await call({command:'list'});
   check('重启后保留模板选择和时间，不启用',items.rows.length===1&&items.rows[0].template==='双步骤'&&!items.rows[0].enabled&&items.rows[0].rule.time==='09:00');
 });
 check('页面确认没有手动发单或隐式生成任务',!query.some(v=>v.startsWith('POST'))&&!commands.includes('pulse'));
 const report={passed:checks.length,checks,outbound:0,scope:'Real desktop loopback + generated UI handlers with synthetic DOM. Result text escaping uses a stub. Temporary drafts only, no inference or live user profile.'};
 fs.writeFileSync(p.join(__dirname,'../evidence/schedule-panel.json'),JSON.stringify(report,null,2)+'\n');
 console.log('PASS',checks.length,'schedule panel actions');
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>{
 fixture.close();fixture.closeAllConnections();
 if(fs.realpathSync.native(home)===home&&p.dirname(home)===temp&&p.basename(home).startsWith('ts-定时 面板-'))
    fs.rmSync(home,{recursive:true,force:true,maxRetries:4});
});
