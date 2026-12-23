'use strict';
const http=require('node:http'),net=require('node:net'),p=require('node:path'),fs=require('node:fs'),os=require('node:os');
const assert=require('node:assert/strict'),{setTimeout:delay}=require('node:timers/promises');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-rooms-'));
for(const k of ['STUDIO_STORAGE_ROOT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA'])process.env[k]=home;
let outside=0,port,rev=0,mono=0,now=Date.now(),mode='ok',pause,release;
const deny=()=>{outside++;throw Error('unapproved provider')};
global.fetch=deny;
const runners=require('../app/server/runners');runners.runNode=runners.subscribed=deny;
for(const key of ['spawn','spawnSync','exec','execFile','execSync','execFileSync','fork'])require('node:child_process')[key]=deny;
const api=require('../app/server/index'),prefs=require('../app/server/settings-core.cjs'),{sha}=require('../app/server/handoffs');
const {create}=require('../app/server/rooms'),jobs=require('../app/server/jobs');
const local='tiny:3',critic='judge:5',root=p.join(home,'TeamStudioLocal'),dir=p.join(root,'rooms-v1');
const checks=[],check=(n,v)=>{assert.ok(v,n);checks.push(n)};
const reject=async(n,fn)=>{await assert.rejects(fn);checks.push(n)};
const clients=[],session=()=>{const s=create({clock:()=>now,steady:()=>mono});clients.push(s);return s};
const profiles=[local,critic].map(name=>({name,model:name,details:{format:'gguf'},size:2246,digest:sha(name+'synthetic')}));
const received=[],catalog=[];
const server=http.createServer((req,res)=>{
 let body='';req.setEncoding('utf8');req.on('data',s=>body+=s);
 req.on('end',async()=>{
   const answer=o=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(o))};
   if(req.method==='GET'&&['/api/tags','/api/ps'].includes(req.url)){
      catalog.push(req.url);
      if(mode==='pause-ps'&&req.url==='/api/ps'){mode='ok';pause();await new Promise(q=>release=q)}
      if(mode==='hold-read'){mode='ok';pause();await new Promise(q=>release=q)}
      return answer({models:mode==='change'?profiles.map(x=>({...x,digest:sha(x.name)})):profiles});
   }
   const data=JSON.parse(body);
   if(req.method==='POST'&&req.url==='/api/show'){
     catalog.push(req.url);
     return answer({capabilities:['completion'],thinking:{values:mode==='unavailable'?[false]:data.model===local?['low','high']:[false,true]}});
   }
   if(req.method!=='POST'||req.url!=='/api/chat'){outside++;res.writeHead(400);res.end();return}
   received.push(data);const seq=received.length;
   if(mode==='hold-chat'){mode='ok';pause();await new Promise(q=>release=q)}
   if(mode==='cut')return res.destroy();
   const content=mode==='secret'?'authorization: invalid-example-output':data.format?.properties?.steps?
      '{"goal":"处理稿件","steps":["核对日期","再压缩摘要"]}':data.format?'{"verdict":"missing","reason":"资料未核对"}':
      '合成回复'+seq+' @全部成员 <b>保持文本</b>';
   return answer({model:mode==='wrong'?critic:data.model,done:true,done_reason:'stop',message:{role:'assistant',content,thinking:'PRIVATE_TRACE'}});
 });
});
const conn=net.createConnection;
const send=(s,command,a={})=>s.panel({command,...a});
const overview=s=>send(s,'state');
const toggle=async(s,enabled)=>send(s,'toggle',{key:(await overview(s)).key,enabled});
const group=async(s,name)=>(await send(s,'create',{key:(await overview(s)).key,name})).id;
const read=(s,id,channel='',before='')=>send(s,'read',{id,channel,before});
const post=(s,t)=>send(s,'post',{token:t.token});
const preview=async(s,id,text,to=[],channel='')=>send(s,'preview',{id,stamp:(await read(s,id,channel)).stamp,text,to,channel});
const submit=async(...args)=>post(args[0],await preview(...args));
const seat=async(s,id,name,agent='assistant',model=local,effort='high',persona='planner',replace='')=>{
 const {audience}=await read(s,id);
 const {token}=await send(s,'verify',{id,audience,model});
 return (await send(s,'seat',{id,audience,replace,token,name,agent,persona,effort})).member;
};
const answer=async(s,id,turn,channel='')=>{
 for(let k=0;k<300;k++){
   const line=(await read(s,id,channel)).turns.find(x=>x.id===turn.id);
   if(line&&!line.replies.some(x=>['waiting','queued'].includes(x.state)))return line.replies;
   await delay(15);
 }
 throw Error('no terminal state');
};
const ask=async(s,id,text,to=[],channel='')=>{
 const turn=await submit(s,id,text,to,channel);
 return answer(s,id,turn,channel);
};
const signal=m=>{mode=m;return new Promise(ok=>pause=ok)};
const shared=async(s,id,reference,keep=true)=>send(s,'pin',{id,reference,keep,stamp:(await read(s,id)).stamp});
const draft=async(s,id,reference)=>send(s,'draft',{id,reference,stamp:(await read(s,id)).stamp});
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));port=server.address().port;
 net.createConnection=(address,...args)=>{if(address.host!=='127.0.0.1'||address.port!==port)deny();return conn(address,...args)};
 const plain={version:1,active:'desk',teams:[{id:'desk',name:'隔离测试',goal:'',stages:[]}],nodes:[]};
 const settings=(label='本机')=>({...prefs.settings(),local:{origin:'http://127.0.0.1:'+port,engine:'ollama',label,model:local}});
 const configure=async label=>{
   const r=await api.call({name:'save_studio',arguments:{revision:rev,data:{...plain,settings:settings(label)}}},true);
   assert.ok(!r.isError);rev=r.structuredContent.revision;
 };
 const a=session(),b=session();
 check('默认关闭、不建群或目录',!(await overview(a)).enabled&&!fs.existsSync(dir));
 await reject('关闭状态不建群',()=>group(a,'未开启'));
 await reject('开关拒绝伪造布尔',()=>toggle(a,'yes'));
 check('不暴露标准 MCP',(await api.call({name:'rooms',arguments:{command:'state'}},false)).isError);
 check('内部普通 RPC 也没有协作工具',(await api.call({name:'rooms',arguments:{command:'state'}},true)).isError);
 const changed=await toggle(a,true);
 check('本机开关跨窗保存，不自动读模型',changed.enabled&&(await overview(b)).rooms.length===0&&!catalog.length);
 const room=await group(a,'临时讨论'),other=await group(b,'另一讨论');
 check('两个独立房间',(await overview(a)).rooms.length===2&&room!==other);
 await reject('不允许覆盖同名群',()=>group(a,'临时讨论'));
 const unbound=(await read(a,room)).audience;
 await reject('无已登记本机配置不发现模型',()=>send(a,'models',{id:room,audience:unbound}));
 const note=await submit(a,room,'@全部 @小林 只是一个普通文本');
 check('即使无模型也可记录，正文 @ 不触发',note.requested===0&&!catalog.length&&!received.length);
 await configure();
 const models=await send(a,'models',{id:room,audience:unbound});
 check('本机目录按已加载模型过滤',models.models.length===2&&models.models.includes(local)&&models.models.includes(critic));
 await reject('不能指定任意外部地址',()=>send(a,'models',{id:room,audience:unbound,origin:'https://invalid.example'}));
 await reject('无此原生档位不接受',()=>seat(a,room,'甲','assistant',local,'max'));
 await reject('不能把模型声称的账号当作 Agent',()=>seat(a,room,'甲','external'));
 const first=await seat(a,room,'小林'),second=await seat(a,room,'核稿','check',critic,'on','proofreader'),third=await seat(a,room,'拆解','plan',local,'default','producer');
 const peer=await seat(b,other,'小林');
 check('同名同模型跨房间仍是不同席位',first.id!==peer.id&&first.model===peer.model);
 await reject('成员姓名不重复',()=>seat(a,room,'小林'));
 await reject('旧成员受众的消息不得置顶',()=>shared(a,room,note.id+':u'));
 await reject('最小形状，禁止伪造任务配置',()=>send(a,'state',{enabled:true}));
 await reject('拒绝疑似凭据',()=>preview(a,room,'secret: never-pass-a-secret',[first.id]));
 await reject('不能从另一群拉入旧席',()=>preview(a,room,'正常提问',[peer.id]));
 await reject('不能重复点同一位',()=>preview(a,room,'正常提问',[first.id,first.id]));
 await reject('私聊不能群发',()=>preview(a,room,'请回答',[first.id,second.id],first.id));
 const publicNote=await submit(a,room,'统一只查发布日期，不使用大纲。');
 await shared(a,room,publicNote.id+':u');
 const groupPreview=await preview(a,room,'群聊_用户提问',[first.id,second.id]);
 check('核对预览只列实际收件人、当前问题和共识',groupPreview.recipients.length===2&&groupPreview.reference.length===1&&
    !JSON.stringify(groupPreview).includes('pin')&&!received.length);
 await reject('另一窗口不能代发已核对提案',()=>post(b,groupPreview));
 const t=await post(a,groupPreview);
 await reject('同一确认不可重放',()=>post(a,groupPreview));
 const reply=await answer(a,room,t),asks=received.map(x=>x.messages[1].content);
 check('两个指定 Agent 各一次，回复不递归',reply.length===2&&reply.every(r=>r.state==='answered')&&received.length===2&&reply[1].text.includes('未核对'));
 check('实际模型、档位、人设与发送名单一致',received[0].model===local&&received[1].model===critic&&received[0].think==='high'&&received[1].think===true&&
   received[0].messages[0].content.includes('最小交付')&&received[1].messages[0].content.includes('证据')&&!received[0].format&&received[1].format);
 check('两岗只收到本条与指定摘要',asks.every(x=>x.includes('群聊_用户提问')&&x.includes('统一只查发布日期')&&!x.includes('小林')&&!x.includes('普通文本')&&!x.includes('合成回复')));
 const beforeDM=await read(b,room),beforeDir=await overview(b);
 const dm=await submit(a,room,'PRIVATE_ONLY_甲',[first.id],first.id);
 const dmAnswer=await answer(a,room,dm,first.id);
 check('直接消息不带群共识及他人提问',dmAnswer[0].state==='answered'&&JSON.stringify(JSON.parse(received.at(-1).messages[1].content))===JSON.stringify({ask:'PRIVATE_ONLY_甲',reference:[]}));
 check('公开列表、群和计数不因私聊有变化',JSON.stringify(await read(b,room))===JSON.stringify(beforeDM)&&JSON.stringify(await overview(b))===JSON.stringify(beforeDir));
 check('另一私聊不含第一人记录',!(await read(a,room,second.id)).turns.length);
 await reject('私人问题不允许放进群共识',()=>shared(a,room,dm.id+':u'));
 await reject('私聊回复不能送工作流',()=>draft(a,room,dm.id+':0'));
 await reject('另一群的公话也不允许送入此群工作流',()=>draft(b,other,t.id+':0'));
 const pub=await draft(b,room,t.id+':0');
 check('公开接力只提供文本，不自动运行',Object.keys(pub).join()==='text'&&pub.text===reply[0].text&&received.length===3);
 check('未写入普通任务表',jobs.listJobs({}).jobs.length===0);
 check('公开设置与团队记录没有房间或私聊字段',!JSON.stringify(await api.call({name:'load_studio',arguments:{}},true)).includes('PRIVATE_ONLY')&&
  !fs.readFileSync(p.join(root,'studio-v41.json'),'utf8').includes('临时讨论'));
 await ask(b,other,'另一房间',[peer.id]);
 check('相同模型收到的另一群问题不带前群资料',!JSON.stringify(received.at(-1)).includes('PRIVATE_ONLY')&&!JSON.stringify(received.at(-1)).includes('统一只查'));
 const pending=await preview(a,room,'独立消息',[second.id],second.id);
 await shared(b,room,publicNote.id+':u',false);
 check('修改群摘要不影响私聊确认',(await answer(a,room,await post(a,pending),second.id))[0].state==='answered');
 const stale=await preview(a,room,'不要投递',[first.id]);
 await shared(b,room,t.id+':1');
 await reject('群共识变化后丢弃旧确认',()=>post(a,stale));
 const split=await ask(a,room,'设计分工',[third.id]);
 check('结构化计划可供人阅读，默认档位无 think',split[0].text.includes('核对日期')&&!Object.hasOwn(received.at(-1),'think'));
 const x=await preview(a,room,'同一确认项的并窗版本',[first.id]);
 const y=await preview(b,room,'同一确认项的并窗版本',[first.id]);
 const selected=await post(a,x);
 await reject('同一草稿两窗先确认的生效',()=>post(b,y));
 await answer(a,room,selected);
 const exp=await preview(a,room,'快过期',[first.id]);mono+=60000;
 await reject('确认超时按单调钟',()=>post(a,exp));
 const back=await preview(a,room,'回拨',[first.id]);now-=5;
 await reject('回拨不发',()=>post(a,back));now+=5;
 const exported=await preview(a,room,'换设置',[first.id]);
 await configure('换过名称');
 await reject('预览后登记变化不会提交',()=>post(a,exported));
 const last=received.length;
 for(mode of ['change','unavailable']){
   const held=await ask(a,room,'确认型号和档位 '+mode,[first.id]);
   check('同名模型或档位不再匹配 '+mode,held[0].state==='unsent'&&received.length===last);
 }
 for(mode of ['wrong','secret','cut']){
   const n=received.length,unresolved=await ask(a,room,'只发一次 '+mode,[first.id]);
   check('回件异常只对账 '+mode,unresolved[0].state==='unknown'&&received.length===n+1&&!unresolved[0].text);
 }
 const n=received.length,held=signal('hold-read'),changing=await submit(a,room,'准备时改名单',[first.id,second.id]);
 await held;
 await send(b,'remove',{id:room,audience:(await read(b,room)).audience,replace:third.id});release();
 check('发送前撤销席位，待发全部停止',(await answer(a,room,changing)).every(r=>r.state==='unsent')&&received.length===n);
 check('改名单清空公开上下文',!(await read(a,room)).pins.length);
 const replaced=await seat(a,room,'小林','assistant',local,'high','planner',first.id);
 await reject('离席旧私聊不可再读',()=>read(a,room,first.id));
 check('新席同名不会继承私聊',replaced.id!==first.id&&!(await read(a,room,replaced.id)).turns.length);
 const hold=signal('hold-chat');
 const late=await submit(a,room,'发出后关闭',[replaced.id,second.id]);await hold;
 await toggle(b,false);release();
 await reject('关闭不可读历史',()=>read(a,room));
 check('开关关闭时群列表不暴露房间',!(await overview(a)).rooms.length);
 await toggle(b,true);
 const old=await answer(a,room,late);
 check('已交给模型的消息不能追回，但迟到回件不得保存或接力',old[0].state==='unknown'&&old[1].state==='unsent'&&received.length===n+1);
 check('再次开启不恢复共享摘要',!(await read(a,room)).pins.length);
 const oldCount=received.length,continued=session();
 check('新实例可读主人历史，不自动重发',!!(await read(continued,room)).turns.length&&received.length===oldCount);
 const stored=p.join(dir,t.id,'out-0.json'),was=fs.readFileSync(stored,'utf8'),dirty=JSON.parse(was);
 dirty.text='被改过的回件';fs.writeFileSync(stored,JSON.stringify(dirty));
 check('已存回件被改则不可作为交接', (await read(a,room)).turns.find(row=>row.id===t.id).replies[0].state==='unknown');
 fs.writeFileSync(stored,was);
 const aText=await ask(a,room,'再来一条',[replaced.id]);
 check('重新核准可再用，未附旧私聊或原共识',aText[0].state==='answered'&&!JSON.stringify(received.at(-1)).includes('PRIVATE_ONLY')&&JSON.parse(received.at(-1).messages[1].content).reference.length===0);
 const shifted=await read(a,room);
 check('每页有界且留可用的前一页',shifted.turns.length===12&&shifted.older&&(await read(a,room,'',shifted.older)).turns.length>0);
 check('端到端证据没有思考文本',!JSON.stringify(shifted).includes('PRIVATE_TRACE'));
 const current=shifted.turns.at(-1).id;
 await shared(a,room,current+':0');
 const receipt=p.join(dir,current,'out-0.json'),saved=fs.readFileSync(receipt,'utf8');
 fs.writeFileSync(receipt,'not valid JSON');
 check('损坏共识仍可阅读房间及撤销', (await read(a,room)).pins[0].invalid===true);
 await reject('不可把损坏共识带给任何人',()=>preview(a,room,'拒绝发送',[replaced.id]));
 await shared(a,room,current+':0',false);
 check('已撤销损坏共识',!(await read(a,room)).pins.length);
 fs.writeFileSync(receipt,saved);
 const problem=p.join(dir,current,'question.json'),original=fs.readFileSync(problem,'utf8');
 fs.writeFileSync(problem,'not valid JSON');
 check('坏记录独立显示，不锁住剩余历史',(await read(a,room)).turns.at(-1).unavailable===true);
 await reject('坏记录不送工作流',()=>draft(a,room,current+':u'));
 fs.writeFileSync(problem,original);
 const lock=require('../app/server/studio-lock');
 const delayed=signal('hold-read'),sign=await submit(a,room,'遇到短时繁忙',[replaced.id]);await delayed;
 const beforeBusy=received.length;
 const occupied=lock.acquire(dir);release();
 await delay(86);occupied.release();
 check('另一窗短时占用不造成误报和重复',(await answer(a,room,sign))[0].state==='answered'&&received.length===beforeBusy+1);
 // A timer's read-only inventory may still be in flight in this process
 // before it has acquired the shared model queue. A private turn accepted
 // during the read must not disappear, leak its prompt, or run after revoke.
 const scheduled=require('../app/server/schedule');
 plain.workflowTemplates=[{version:1,name:'单步范例',kind:'general',mode:'auto',policy:'local',
   slots:[{id:'task1',role:'text',needs:[],prefer:'auto',resources:{}}]}];
 await configure();
 const startAt=Date.parse('2027-04-10T09:29:50+08:00');
 let step=0;
 const clock=scheduled.create({automatic:false,clock:()=>startAt+step,steady:()=>step});
 try{
   const row=await send(clock,'save',{id:'',revision:0,template:'单步范例',goal:'只写午间简讯',studioRevision:rev,
     rule:{repeat:'once',date:'2027-04-10',time:'09:30'}});
   const ref={id:row.id,revision:row.revision},proof=await send(clock,'preview',ref);
   await send(clock,'grant',{...ref,preview:proof.preview});
   const start=received.length,entered=signal('pause-ps');
   step=10000;
   const tick=clock.pulse();await entered;
   const dm=await submit(a,room,'只给新成员的稿件',[replaced.id],replaced.id);
   await delay(120);
   const during=(await read(a,room,replaced.id)).turns.find(t=>t.id===dm.id);
   release();await tick;
   const terminal=await answer(a,room,dm,replaced.id);
   check('定时核对目录时，已登记私信保持待发送',during.replies[0].state==='queued');
   check('目录释放后按原授权送达一次',terminal[0].state==='answered'&&received.length===start+1&&
     JSON.parse(received[start].messages[1].content).ask==='只给新成员的稿件');
   step+=10000;await clock.pulse();
   let last;
   for(let i=0;i<140;i++){
     last=(await send(clock,'list')).rows[0].last;
     if(last&&last.state!=='running')break;
     await delay(25);
   }
   check('本分钟内定时也只发一次，不夹带私聊或旧记录',last?.state==='complete'&&received.length===start+2&&
     JSON.stringify(JSON.parse(received.at(-1).messages[1].content))===JSON.stringify({task:'只写午间简讯',previous:[]}));
   const adapter=require('../app/server/local-model');
   for(const action of ['revoke','timeout']){
     const held=signal('pause-ps'),meta=adapter.identify(settings().local,()=>true);
     await held;
     const t=await submit(a,room,'不应到达模型',[replaced.id],replaced.id);
     await delay(70);
     if(action==='revoke'){await toggle(b,false);await toggle(b,true)}
     else mono+=300001;
     release();await meta;
     check('等候期间'+(action==='revoke'?'关开取消':'授权已过期')+'，零补发',
       (await answer(a,room,t,replaced.id))[0].state==='unsent'&&received.length===start+2);
   }
 }finally{release?.();clock.close()}
 check('没有外部进程、账户或网络',outside===0);
 const result={scope:'Two owner controllers and synthetic HTTP loopback only; no user account, vendor or real group.',passed:checks.length,checks,
    localChat:received.length,localMetadata:catalog.length,outbound:outside};
 fs.writeFileSync(p.join(__dirname,'../evidence/rooms.json'),JSON.stringify(result,null,2)+'\n');
 console.log('PASS',checks.length,'room cases;',received.length,'synthetic responses');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 for(const c of clients)c.close();release?.();server.close();net.createConnection=conn;
 if(fs.realpathSync.native(home)===home&&p.dirname(home)===temp&&p.basename(home).startsWith('ts-rooms-'))
   fs.rmSync(home,{recursive:true,force:true,maxRetries:5});
});
