'use strict';
const http=require('node:http'),net=require('node:net'),p=require('node:path'),fs=require('node:fs'),os=require('node:os');
const assert=require('node:assert/strict'),{setTimeout:delay}=require('node:timers/promises');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-timed-'));
for(const k of ['STUDIO_STORAGE_ROOT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA'])process.env[k]=home;
global.fetch=()=>{throw Error('unapproved outbound')};
const runners=require('../app/server/runners');
const deny=()=>{outside++;throw Error('unauthorized provider')};
runners.runNode=runners.subscribed=deny;
for(const method of ['spawn','spawnSync','exec','execFile','execSync','execFileSync','fork'])require('node:child_process')[method]=deny;
const prefs=require('../app/server/settings-core.cjs'),api=require('../app/server/index'),{sha}=require('../app/server/handoffs');
const {create,next}=require('../app/server/schedule'),jobs=require('../app/server/jobs');
const rpc=(name,args={},local=true)=>api.call({name,arguments:args},local);
const checks=[],check=(label,yes)=>{assert.ok(yes,label);checks.push(label)};
const reject=async(label,fn)=>{await assert.rejects(fn);checks.push(label)};
const stamp=Date.parse('2027-02-01T09:14:35+08:00');
const rule={repeat:'daily',date:'2027-02-01',time:'09:15'};
const one=(name='短文',count=1)=>({version:1,name,kind:'general',mode:count>1?'sequence':'auto',policy:'local',
 slots:Array.from({length:count},(_,i)=>({id:'task'+(i+1),role:'text',needs:i?['task'+i]:[],prefer:'auto',resources:{}}))});
const plain={version:1,active:'desk',teams:[{id:'desk',name:'隔离测试',goal:'',stages:[]}],nodes:[],
 workflowTemplates:[one(),one('双岗',2),one('三岗',3)]};
const model='local-test:1',entry={name:model,model,details:{format:'gguf'},size:100000,digest:sha('testing-fixture')};
let now=stamp,mono=0,scenario='ok',outside=0,paused,release,port,rev=0;
const advance=ms=>{now+=ms;mono+=ms},reset=()=>{mono+=1;now=stamp};
const queries=[],messages=[],instances=[],service=()=>{const s=create({clock:()=>now,steady:()=>mono});instances.push(s);return s};
const server=http.createServer((req,res)=>{
 let body='';req.setEncoding('utf8');req.on('data',d=>body+=d);
 req.on('end',async()=>{
   const {method,url}=req;
   const json=x=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(x))};
   if(method==='GET'&&['/api/tags','/api/ps'].includes(url)){
     queries.push(url);
     if(scenario==='wait-get'){scenario='ok';paused();await new Promise(r=>release=r)}
     if(scenario==='offline'){res.writeHead(503);return res.end()}
     return json({models:[scenario==='changed'?{...entry,digest:sha('changed')}:entry]});
   }
   if(method==='POST'&&url==='/api/chat'){
     const data=JSON.parse(body);messages.push(data);
     if(scenario==='wait-send'){scenario='ok';paused();await new Promise(r=>release=r)}
     if(scenario==='disconnect')return res.destroy();
     return json({model,done:true,done_reason:scenario==='partial'?'length':'stop',
       message:{role:'assistant',content:'合成回信'+messages.length}});
   }
   outside++;res.writeHead(400);res.end();
 });
});
const idOf=({id,revision})=>({id,revision});
const call=(s,command,row,extra={})=>s.panel({command,...(row?idOf(row):{}),...extra});
const draft=(s,goal,template='短文',r=rule)=>call(s,'save',{id:'',revision:0},{template,goal,rule:r,studioRevision:rev});
const preview=(s,row)=>call(s,'preview',row);
const enable=async(s,row)=>call(s,'grant',row,{preview:(await preview(s,row)).preview});
const rowOf=async(s,row)=>(await call(s,'list')).rows.find(v=>v.id===row.id);
const done=async(s,row)=>{
 for(let i=0;i<220;i++){
   const r=await rowOf(s,row);
   if(r.last&&!['running'].includes(r.last.state))return r;
   await delay(25);
 }
 throw Error('未在预期时间内完成');
};
const connect=net.createConnection;
async function main(){
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
 net.createConnection=(address,...args)=>{
   assert.equal(address.host,'127.0.0.1');assert.equal(+address.port,port);return connect(address,...args);
 };
 const local={engine:'ollama',label:'合成模型',origin:'http://127.0.0.1:'+port,model};
 async function configure(label=local.label){
   const result=await rpc('save_studio',{revision:rev,data:{...plain,settings:{...prefs.settings(),local:{...local,label}}}});
   assert.equal(result.isError||false,false,result.content?.[0]?.text);rev=result.structuredContent.revision;
 }
 const s=service();
 check('首次列表不接入任何模型',(await call(s,'list')).rows.length===0&&queries.length===0);
 await configure();
 const d=await draft(s,'给周报写一句简短的开头');
 check('保存为未启用草稿',d.state==='paused'&&!d.enabled&&!queries.length);
 const pv=await preview(s,d);
 check('预览仅核对当前模型和输入',pv.steps.length===1&&pv.nextAt===now+25000&&queries.length===2&&!messages.length);
 const r=await call(s,'grant',d,{preview:pv.preview});
 check('独立启用只绑定本次授权',r.enabled&&r.remaining===7&&!messages.length);
 advance(24000);await s.pulse();
 check('未到时不提交',!messages.length);
 advance(1000);await Promise.all([s.pulse(),s.pulse()]);
 const first=await done(s,r);
 check('实际本机托管队列完成一次文本工作流',first.last.state==='complete'&&messages.length===1);
 const output=await call(s,'result',first);
 check('真实任务回件与本机只读原文匹配',output.outputs.length===1&&output.outputs[0]==='合成回信1');
 const a=messages[0],j=jobs.jobStatus({id:output.id});
 check('只交本机指定型号、单步、无工具',a.model===model&&!a.stream&&a.options.num_predict===512&&a.messages.length===2&&!a.tools);
 check('真实输入为本次目标而非演练固定指令',JSON.parse(a.messages[1].content).task===d.goal&&!a.messages[1].content.includes('READY'));
 check('原托管队列有授权和签收',j.workflow.mode==='granted'&&j.stages[0].roles[0].monitor.state==='approved');
 const publicView=JSON.stringify(await rpc('team_status',{id:output.id},false));
 check('公开状态无原文、原型号或端口',publicView.includes(output.id)&&![d.goal,output.outputs[0],local.label,model,local.origin].some(x=>publicView.includes(x)));
 check('普通服务不能列出定时',(await rpc('schedule',{command:'list'})).isError);
 await reject('定时面板没有手工点火入口',()=>call(s,'pulse',r));
 await reject('核对单限一次',()=>call(s,'grant',d,{preview:pv.preview}));
 await reject('不能重复登记同一分工和目标',()=>draft(s,d.goal));
 await reject('拒绝凭据作为目标',()=>draft(s,'密码 password='+'b'.repeat(14)));
 await reject('拒绝带入可执行字段',()=>s.panel({command:'list',send:true}));
 await reject('模板签收不能丢失步骤',()=>draft(s,'请生成一句短文','双岗'));
 await reject('日期不能滚动到下月',()=>draft(s,'短文日期','短文',{...rule,date:'2027-02-30'}));
 assert.throws(()=>next({...rule,date:'2027-02-29'},now));checks.push('拒绝不是闰年的 2 月 29 日');
 check('每周起始日使用北京时间',next({...rule,repeat:'weekly'},now)===now+7*86400000);
 check('一次性不追补',next({...rule,repeat:'once'},now)===null);
 check('本轮不在下次重用回件',first.remaining===6&&first.nextAt===now+86400000);
 await s.pulse();await s.pulse();
 check('同一时点不重复发',messages.length===1);
 const other=service();
 check('另一窗口看得到生效范围',(await rowOf(other,r)).state==='other');
 await reject('另一窗口不能抢走该授权',()=>preview(other,r));
 await reject('启用时不能静默换目标',()=>call(other,'save',r,{goal:'变化的目标',template:d.template,rule,studioRevision:rev}));
 const pausedRow=await call(other,'pause',r);
 check('另一窗口按已见授权立即暂停',!pausedRow.enabled&&pausedRow.state==='paused'&&pausedRow.revision===r.revision+1);
 await s.pulse();
 check('冷读有回件且无旧授权',(await call(other,'result',pausedRow)).outputs[0]==='合成回信1'&&!(await rowOf(s,r)).enabled);
 reset();
 const Multi=await enable(s,await draft(s,'写一句开场白，然后精简措辞，最后给出标题','三岗',{...rule,repeat:'once'}));
 advance(25000);await s.pulse();
 const multi=await done(s,Multi);
 check('三步串行均真实签收',multi.last.state==='complete'&&messages.length===4);
 const payloads=messages.slice(1).map(x=>JSON.parse(x.messages[1].content));
 check('首岗不继承旧结果',!payloads[0].previous.length&&payloads[0].task==='写一句开场白');
 check('下游仅收本单指定直接前驱',JSON.stringify(payloads.map(x=>x.previous))===JSON.stringify([[],['合成回信2'],['合成回信3']]));
 check('三步回件按运行次序独立可读',(await call(s,'result',multi)).outputs.join()==='合成回信2,合成回信3,合成回信4');
 await s.pulse();
 check('一次性结束后自动停用',(await rowOf(s,multi)).state==='finished');
 reset();
 const expired=await draft(s,'验证时钟');
 const stale=await preview(s,expired);advance(25000);
 await reject('即使核对未到一分钟也不可跨过首次运行启用',()=>call(s,'grant',expired,{preview:stale.preview}));
 reset();
 const early=await preview(s,expired);
 await configure('新标签');
 await reject('设置更改淘汰旧核对单',()=>call(s,'grant',expired,{preview:early.preview}));
 const newly=await enable(s,expired);await configure('又一新标签');
 advance(25000);await s.pulse();
 check('启用后设置更改在到点时阻止提交',(await rowOf(s,newly)).state==='changed'&&messages.length===4);
 reset();
 const staleDigest=await enable(s,await draft(s,'确认机器代次'));
 scenario='changed';advance(25000);await s.pulse();
 check('原型号同名异内容不许提交',(await rowOf(s,staleDigest)).state==='changed'&&messages.length===4);
 reset();scenario='ok';
 const unavailable=await enable(s,await draft(s,'确认机器健康'));
 scenario='offline';advance(25000);await s.pulse();
 check('读取失败不换外部模型',(await rowOf(s,unavailable)).state==='offline'&&messages.length===4);
 reset();scenario='ok';
 const staleClock=await enable(s,await draft(s,'时间回拨用例'));
 now-=3000;mono+=3000;await s.pulse();
 check('回拨后停用',(await rowOf(s,staleClock)).state==='clock');
 reset();
 const snoozed=await enable(s,await draft(s,'休眠后不补单'));
 advance(85000);await s.pulse();
 const missed=await rowOf(s,snoozed);
 check('整分钟时机会记错过且不消耗次数',missed.last.state==='missed'&&missed.remaining===7&&messages.length===4);
 advance(3*86400000-60000);await s.pulse();
 const afterSleep=await rowOf(s,snoozed);
 check('跨日休眠醒来不追补',afterSleep.last.state==='missed'&&afterSleep.nextAt===now+86400000&&messages.length===4);
 await call(other,'pause',snoozed);await s.pulse();
 reset();
 const z=service(),closed=await enable(z,await draft(z,'限本窗口'));
 z.close();advance(25000);await s.pulse();
 const inactive=await rowOf(other,closed);
 check('关闭重开不继承定时授权',!inactive.enabled&&inactive.last.state==='missed'&&messages.length===4);
 reset();
 const beforePost=await enable(s,await draft(s,'暂停发生在目录查询时'));
 const blockedGet=new Promise(resolve=>paused=resolve);scenario='wait-get';advance(25000);
 const go=s.pulse();await blockedGet;
 await call(other,'pause',beforePost);release();await go;
 check('目录等待期撤权不会发出本地推理',messages.length===4&&!(await rowOf(s,beforePost)).enabled);
 reset();
 const during=await enable(s,await draft(s,'整理摘要，然后缩写摘要','双岗'));
 const blockedPost=new Promise(resolve=>paused=resolve);scenario='wait-send';advance(25000);
 await s.pulse();await blockedPost;
 check('回件未到不得修改目标',(await rowOf(other,during)).last.state==='running');
 const stopped=await call(other,'pause',during);release();await s.pulse();
 const late=await done(s,stopped);
 check('发出后暂停不再传下一步',!late.enabled&&late.last.state!=='complete'&&messages.length===5);
 await reject('不把半份回件当交付',()=>call(other,'result',late));
 for(const kind of ['disconnect','partial']){
   reset();scenario='ok';
   const test=await enable(s,await draft(s,'不能重发 '+kind));
   const posts=messages.length;
   scenario=kind;advance(25000);await s.pulse();
   const read=await done(s,test);
   check(kind+' 未完成须先对账',read.last.state==='unknown');
   await s.pulse();advance(86400000);await s.pulse();
   const reload=await rowOf(other,test);
   check(kind+' 重启和次日均不重发',!reload.enabled&&reload.last.state==='unknown'&&messages.length===posts+1);
   await reject(kind+' 未核实不重新授权',()=>preview(other,reload));
 }
 scenario='ok';reset();
 const queue0=messages.length;
 const x1=await enable(s,await draft(s,'同一时点的甲单','短文',{...rule,repeat:'once'}));
 const x2=await enable(s,await draft(s,'同一时点的乙单','短文',{...rule,repeat:'once'}));
 const wait1=new Promise(resolve=>paused=resolve);scenario='wait-send';
 advance(25000);await s.pulse();await wait1;
 check('同刻第二单等待而不抢占型号',!(await rowOf(s,x2)).last&&messages.length===queue0+1);
 release();await done(s,x1);advance(10000);await s.pulse();
 check('同分钟空闲后按次序交付第二个目标',(await done(s,x2)).last.state==='complete'&&messages.length===queue0+2);
 check('第二单无第一单目标或输出',JSON.parse(messages.at(-1).messages[1].content).task===x2.goal&&!JSON.parse(messages.at(-1).messages[1].content).previous.length);
 await s.pulse();
 const unique=messages.length;
 const current2=await rowOf(other,x2);
 reset();
 const reedited=await call(other,'save',current2,{template:x2.template,goal:x2.goal,rule,studioRevision:rev});
 await reject('已签收的同一时间改成每日也不能再次授权',()=>preview(other,reedited));
 check('同一触发时间不覆盖既有回执',(await rowOf(other,reedited)).last.state==='complete'&&messages.length===unique);
 const distant=await draft(other,'远期目标','短文',{...rule,date:'2027-03-05'});
 await reject('授权范围外不能启用',()=>preview(other,distant));
 const ending=await enable(other,await draft(other,'长时截止'));
 advance(30*86400000);await other.pulse();
 check('满三十天前景唤醒停止，不补交',(await rowOf(other,ending)).state==='expired'&&messages.length===unique);
 reset();
 const lockTest=await enable(other,await draft(other,'活锁争用不能误交付'));
 const lock=require('../app/server/studio-lock').acquire(p.join(home,'TeamStudioLocal','timed-v1'));
 try{
   advance(25000);await other.pulse();
   const waiting=await rowOf(other,lockTest);
   check('其他窗口持锁时原授权继续等候且无占位',waiting.enabled&&!waiting.last&&messages.length===unique);
 }finally{lock.release()}
 advance(60000);await other.pulse();
 check('持锁到窗口结束只记错过，不补发',(await rowOf(other,lockTest)).last.state==='missed'&&messages.length===unique);
 await call(other,'pause',lockTest);
 const adapter=require('../app/server/local-model'),identity=adapter.identify;
 for(const zone of ['timed-v1','']){
    reset();const n=messages.length;
    const row=await enable(s,await draft(s,zone?'提交瞬间规则锁':'提交瞬间配置锁','短文',{...rule,repeat:'once'}));
    let count=0,held,delayed;
    adapter.identify=async(...args)=>{
      const pin=await identity(...args);
      // The occurrence is reserved and the adapter has checked the model.
      // A sibling writer takes the real lock just before handing off to HTTP.
      if(++count===3){
        held=require('../app/server/studio-lock').acquire(p.join(home,'TeamStudioLocal',zone));
        delayed=setTimeout(()=>{held.release();held=null},105);
      }
      return pin;
    };
    try{
      advance(25000);await s.pulse();
      const end=await done(s,row);
      check((zone?'规则':'主设置')+'短暂争用仍只提交一次',count>=3&&end.last.state==='complete'&&messages.length===n+1);
      const finalLock=require('../app/server/studio-lock').acquire(p.join(home,'TeamStudioLocal','timed-v1'));
      try{await s.pulse()}finally{finalLock.release()}
      await s.pulse();
      const owner=await rowOf(s,row),peer=await rowOf(other,row);
      check((zone?'规则':'主设置')+'收尾锁退让后两窗一致',owner.state==='finished'&&peer.state==='finished'&&!peer.enabled&&
        owner.last.id===end.last.id&&peer.last.id===end.last.id&&messages.length===n+1);
    }finally{
      adapter.identify=identity;
      if(held){clearTimeout(delayed);held.release()}
    }
 }
 for(const kind of ['revoked','expired','changed']){
   reset();scenario='ok';const count=messages.length;
   const row=await enable(s,await draft(s,'等锁时撤销 '+kind,'短文',{...rule,repeat:'once'}));
   let pins=0,after;
   adapter.identify=async(...args)=>{
     const pin=await identity(...args);
     if(++pins===3){
       const held=require('../app/server/studio-lock').acquire(p.join(home,'TeamStudioLocal'));
       after=new Promise((ok,no)=>setImmediate(async()=>{
         try{
           held.release();
           if(kind==='revoked')await call(other,'pause',row);
           if(kind==='expired')advance(60000);
           if(kind==='changed')scenario='changed';
           ok();
         }catch(e){no(e)}
       }));
     }
     return pin;
   };
   try{
     advance(25000);await s.pulse();const end=await done(s,row);await after;
     check('等锁期间 '+kind+' 重新核准失败零推理',pins>=3&&end.last.state!=='complete'&&messages.length===count);
     await s.pulse();
   }finally{adapter.identify=identity;scenario='ok'}
 }
 for(const transient of [true,false]){
   reset();const n=messages.length,replace=fs.renameSync;
   const row=await enable(s,await draft(s,transient?'本机回件时短暂占用':'不可重试的存储失败','短文',{...rule,repeat:'once'}));
   let failed=false,oldFile=null,sameFileRetries=0;
   fs.renameSync=(a,b)=>{
     if(a===oldFile)sameFileRetries++;
     if(!failed&&p.dirname(p.dirname(b))===p.join(home,'TeamStudioLocal','jobs')&&
        p.basename(b)==='status.json'&&JSON.parse(fs.readFileSync(a,'utf8')).job.stages[0].roles[0].monitor?.state==='approved'){
        oldFile=a;failed=true;throw Object.assign(Error('test: temporary window'),{code:transient?'EPERM':'EIO'});
     }
     return replace(a,b);
   };
   try{
     advance(25000);await s.pulse();const end=await done(s,row);
     check(transient?'签收写入遇一次短暂占用只复用原暂存文件':'存储异常不重复写同一暂存件或重发',
       failed&&messages.length===n+1&&(transient?end.last.state==='complete'&&sameFileRetries===1:
         end.last.state!=='complete'&&sameFileRetries===0));
     await s.pulse();
   }finally{fs.renameSync=replace}
 }
 const privateFile=p.join(home,'TeamStudioLocal','timed-v1',j.workflow.scope+'-0.result.json');
 fs.writeFileSync(privateFile,'{}');
 const corrupt=await rowOf(other,d);
 check('改动结果字节不能显示已完成',corrupt.last.state==='unknown');
 check('仅保留经范围核实的原单入口',corrupt.last.id===output.id);
 const badLink=p.join(home,'TeamStudioLocal','timed-v1',j.workflow.scope+'.job.json');
 const wrong={...JSON.parse(fs.readFileSync(badLink,'utf8')),id:multi.last.id};
 fs.writeFileSync(badLink,JSON.stringify(wrong));
 const changed=await rowOf(other,d);
 check('替换单号后不能联到其他工作流',changed.last.state==='unknown'&&!changed.last.id);
 await reject('受损结果不可返回原文',()=>call(s,'result',corrupt));
 check('没有调用其他适配器',outside===0);
 const result={passed:checks.length,checks,outbound:outside,localChatRequests:messages.length};
 fs.writeFileSync(p.join(__dirname,'../evidence/schedule.json'),JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify({passed:checks.length,localChatRequests:messages.length,outbound:outside}));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 instances.forEach(s=>s.close());server.close();server.closeAllConnections();net.createConnection=connect;
 if(fs.realpathSync.native(home)===home&&p.dirname(home)===temp&&p.basename(home).startsWith('ts-timed-'))
   fs.rmSync(home,{recursive:true,force:true,maxRetries:4});
});
