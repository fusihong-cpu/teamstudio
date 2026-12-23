'use strict';
const http=require('node:http'),net=require('node:net'),p=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {randomUUID}=require('node:crypto'),assert=require('node:assert/strict');
const temp=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(p.join(temp,'ts-setup-'));
for(const k of ['STUDIO_STORAGE_ROOT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA'])process.env[k]=home;
global.fetch=()=>{throw Error('unapproved outbound')};
const prefs=require('../app/server/settings-core.cjs'),api=require('../app/server/index'),{sha}=require('../app/server/handoffs');
const entries=[],checks=[],rpc=(name,args={},local=true)=>api.call({name,arguments:args},local);
const check=(n,v)=>{assert.ok(v,n);checks.push(n)},reject=(n,fn)=>{assert.throws(fn);checks.push(n)};
const plain={version:1,active:'desk',teams:[{id:'desk',name:'隔离测试',goal:'',stages:[]}],nodes:[]};
const digest=sha('local model fixture');
const q='local-text:small',instance='local-7b-v1',lm='sha/local-test';
const row={name:q,model:q,details:{format:'gguf'},size:100000,digest};
let scenario='ok',started=0,gate,release,origin,rev=0,network=0;
const server=http.createServer((req,res)=>{
 let body='';
 req.on('data',d=>body+=d);
 req.on('end',async()=>{
  const {method,url,headers}=req;
  entries.push({method,url,headers,body});
  const json=x=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(x))};
  if(scenario==='auth'){res.writeHead(401);return res.end('private authorization')}
  if(scenario==='redirect'){res.writeHead(302,{Location:origin+'/trap'});return res.end()}
  if(scenario==='badType')return res.end('not-json');
  if(scenario==='invalid'){res.setHeader('Content-Type','application/json');return res.end('{"bad":')}
  if(scenario==='tooLarge')return json({models:[],long:'x'.repeat(300000)});
  if(scenario==='busy'||scenario==='revoked'){started++;await gate}
  if(url==='/api/tags')return json({models:scenario==='empty'?[]:
    [row,{...row,model:'remote:cloud',name:'remote:cloud',remote_model:'cloud'},{...row,name:'secret',model:'secret'},
     {...row,name:'caller@example.test',model:'caller@example.test'},...(scenario==='double'?[row]:[]),
     ...(scenario==='sameRemote'?[{...row,remote_model:'private-remote'}]:[]),
     ...(scenario==='caseDuplicate'?[{name:q.toUpperCase()}]:[])]});
  if(url==='/api/ps')return json({models:scenario==='unloaded'?[]:
    [scenario==='swapped'?{...row,digest:sha('new profile')}:scenario==='remote'?{...row,remote_host:'remote'}:row,
     ...(scenario==='shadowName'?[{name:q,model:'a-different-id',remote_model:'forwarder'}]:[])]});
  if(url==='/api/v1/models'){
    const loaded_instances=scenario==='unloaded'?[]:scenario==='double'?[{id:instance},{id:'another'}]:[{id:instance}];
    return json({models:[{type:'llm',key:lm,size_bytes:100000,loaded_instances},{type:'embedding',key:'other',size_bytes:9000,loaded_instances:[]},
      ...(scenario==='sameRemote'?[{key:lm,type:'llm',url:'test'}]:[]),
      ...(scenario==='caseDuplicate'?[{key:lm.toUpperCase()}]:[]),
      ...(scenario==='aliasCollision'?[{key:instance,type:'llm',remote:true}]:[])]});
  }
  if(req.method==='POST'&&scenario==='cut')return req.socket.destroy();
  if(req.method==='POST'&&scenario==='slow'){started++;await gate}
  const message={role:'assistant',content:scenario==='different'?'not-expected':'READY',...(scenario==='tool'?{tool_calls:[{}]}:{})};
  if(scenario==='messageCut')message.partial=true;
  const extra=scenario==='errored'?{error:{message:'private explanation'}}:
   scenario==='negativeStatus'?{status:'failed'}:scenario==='remoteReply'?{remote_model:'diagnostic-only'}:{};
  if(url==='/api/chat')return json({model:scenario==='wrong'?'wrong':q,message,done:scenario!=='partial',done_reason:'stop',...extra});
  if(url==='/v1/chat/completions')return json({model:scenario==='wrong'?'different':instance,
    choices:[{finish_reason:scenario==='partial'?'length':'stop',message,...(scenario==='nestedFailure'?{error:'failed'}:{})}],...extra});
  res.writeHead(404);res.end();
 });
});
const parsed=x=>{if(x.isError)throw Error(x.content?.[0]?.text||'no result');return x.structuredContent};
const load=async()=>parsed(await rpc('load_studio'));
const submit=async(settings,version=rev)=>rpc('save_studio',{revision:version,data:{...plain,settings}});
const save=async config=>{const x=parsed(await submit(config));rev=x.revision;return x};
const sample=(action='inventory',request=randomUUID(),revision=rev)=>rpc('local_model_status',{revision,request,action});
const local=async(...args)=>parsed(await sample(...args));
const posts=()=>entries.filter(x=>x.method==='POST').length;
const wait=async n=>{for(let i=0;i<200&&started<n;i++)await new Promise(r=>setTimeout(r,5));assert.equal(started,n)};
const reset=mode=>{scenario=mode;started=0;gate=new Promise(r=>release=r)};
const listen=()=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
(async()=>{
 await listen();
 const port=server.address().port;origin='http://127.0.0.1:'+port;
 const connect=net.createConnection;
 net.createConnection=(address,...args)=>{
   assert.deepEqual(address,{host:'127.0.0.1',family:4,port});network++;return connect(address,...args);
 };
 const defaults=prefs.settings(),config=structuredClone(defaults);
 config.workflow={mode:'sequence',policy:'local',retries:2,fallback:false};
 config.local={engine:'ollama',label:'隔离模型',origin,model:q};
 check('全新目录未配置且无探测',(await local()).state==='unconfigured'&&entries.length===0);
 check('配置保存不联系服务',(await save(config)).revision===1&&entries.length===0);
 check('重读不丢原本配置',sha((await load()).data)===sha({...plain,settings:config}));
 check('旧版本不能覆盖已保存设置',(await submit(defaults,0)).isError);
 check('导出不含来源、连接、端口、模型或许可',!/(local-text|127\.|隔离模型|ollama|local"|:small|sample)/.test(JSON.stringify(prefs.portable(config)).replace('"local"','"policy-only"')));
 check('导入脱敏设置不覆盖本机连接',sha(prefs.restore(prefs.portable(defaults),config).local)===sha(config.local));
 reject('拒绝夹带连接的迁移包',()=>prefs.restore(config,defaults));
 reject('默认仅本机不支持外部协作者',()=>prefs.settings({...config,workflow:{...config.workflow,mode:'parallel'}}));
 for(const [n,origin] of Object.entries({域名:'http://localhost:1234',非本机:'http://192.0.2.1:1234',别名:'http://127.1:1234',
    'IPv4 映射':'http://[::ffff:127.0.0.1]:1234',整形:'http://2130706433:1234',前导零:'http://127.0.0.1:01234',
    指定路径:'http://127.0.0.1:1234/v1',绝对路径:'file:///tmp',账号:'http://a@127.0.0.1:1234',参数:'http://127.0.0.1:1234?cmd',
    内部端口:'http://127.0.0.1:80',无效端口:'http://127.0.0.1:65536',行结束符:'http://127.0.0.1:1234\n'})){
   check('拦截端点 '+n,(await submit({...config,local:{...config.local,origin}})).isError);
 }
 check('允许 IPv6 仅本机地址',prefs.endpoint('http://[::1]:1234').host==='::1');
 for(const id of ['secret','fake:cloud','../path','https://example.test','User/secret','sk-'+'a'.repeat(20),'raw'+'.'.repeat(3)+'model'])
    reject('拦截模型字段 '+checks.length,()=>prefs.localConfig({...config.local,model:id}));
 check('明文密钥字段不落盘',(await submit({...config,local:{...config.local,apiKey:'fake'}})).isError);
 check('非本机 App 私有检查入口被拒',(await rpc('local_model_status',{revision:rev,request:randomUUID(),action:'inventory'},false)).isError);
 check('不接受临时地址、命令或正文',(await rpc('local_model_status',{revision:rev,request:randomUUID(),action:'sample',origin,url:'/other',messages:[]})).isError);
 check('未登记端点错误不产生真实连接',entries.length===0);
 const ready=await local();
 check('目录可见、已加载与实测是三个不同状态',ready.state==='ready'&&ready.visible&&ready.loaded&&!ready.tested&&posts()===0);
 check('不返回服务附加数据、云别名或敏感模型名',ready.models.length===1&&ready.models[0]===q&&!JSON.stringify(ready).includes('remote'));
 const request=randomUUID(),a=await local('sample',request);
 check('Ollama 固定短回复正常结束',a.state==='tested'&&a.tested&&posts()===1);
 check('同一编号不得二次推理',(await local('sample',request)).state==='duplicate'&&posts()===1);
 check('旧设置不产生连接',(await local('inventory',randomUUID(),0)).state==='changed');
 const matrix={auth:'auth',redirect:'rejected',badType:'invalid',invalid:'invalid',tooLarge:'invalid',
    empty:'empty',double:'empty',unloaded:'unloaded',swapped:'unloaded',remote:'unloaded'};
 for(const [s,expected] of Object.entries(matrix)){
    scenario=s;const n=posts(),r=await local('sample');check('拒绝错误目录 '+s,r.state===expected&&posts()===n);
 }
 reset('busy');const first=local();await wait(1);const second=await local();
 release();check('单连接拒绝并发检查',second.state==='busy'&&(await first).state==='ready');
 reset('revoked');const early=local('sample');await wait(1);const was=posts();await save(config);
 release();check('读取期间配置失效不继续推理',(await early).state==='changed'&&posts()===was);
 reset('slow');const slow=local('sample');await wait(1);await save(config);release();
 check('旧请求迟到不覆盖新设置',(await slow).state==='changed'&&posts()===was+1);
 for(const engine of ['ollama','lmstudio']){
   const current={...config,local:{...config.local,engine,model:engine==='ollama'?q:lm}};
   await save(current);scenario='ok';
   check(engine+' 完整响应',(await local('sample')).state==='tested');
   for(const conflict of ['sameRemote','caseDuplicate',engine==='ollama'?'shadowName':'aliasCollision']){
     scenario=conflict;const n=posts(),v=await local('sample');
     check(engine+' 同名或歧义实例禁止发单 '+conflict,!v.loaded&&!v.tested&&posts()===n);
   }
   for(const err of ['partial','wrong','different','tool','errored','cut','negativeStatus','messageCut','remoteReply',
         ...(engine==='lmstudio'?['nestedFailure']:[])]){
     scenario=err;const before=posts(),v=await local('sample');
     check(engine+' 不重试 '+err,v.state==='uncertain'&&!v.tested&&posts()===before+1);
   }
   if(engine==='lmstudio'){
     scenario='double';check('同一模型多实例不自动选中',(await local('sample')).state==='unloaded');
   }
 }
 check('全程只命中规定协议路径，无跳转',entries.every(x=>['/api/tags','/api/ps','/api/chat','/api/v1/models','/v1/chat/completions'].includes(x.url)));
 check('请求不含凭据，正文仅是固定测试',entries.every(x=>!x.headers.authorization&&!x.headers.cookie&&
   (x.method==='GET'?!x.body:JSON.parse(x.body).messages.length===1&&JSON.parse(x.body).messages[0].content==='Reply with exactly READY. No other text.')));
 const status=await load();
 check('读取测试未持久化回复和健康状态',!JSON.stringify(status).includes('READY')&&!JSON.stringify(status).includes('tested'));
 const legacy=parsed(await rpc('save_studio',{revision:rev,data:plain}));rev=legacy.revision;
 check('旧编辑器只改团队时保留已有本机设置',(await load()).data.settings.local.model===lm);
 await save(defaults);
 check('解除登记后不读取旧目录',(await local()).state==='unconfigured');
 const doc={passed:checks.length,checks,externalRequests:0,loopbackConnections:network,inferenceFixtures:posts(),
   hashes:Object.fromEntries(['local-model.js','settings-core.cjs','index.js','workflow-runtime.js'].map(f=>[f,sha(fs.readFileSync(p.join(__dirname,'../app/server',f),'utf8'))]))};
 fs.writeFileSync(p.join(__dirname,'../evidence/settings.json'),JSON.stringify(doc,null,2));
 console.log('PASS',checks.length,'settings + real loopback protocol fixtures, requests',network);
})().catch(e=>{process.exitCode=1;console.error(e.stack.slice(0,520))}).finally(()=>{
 if(release)release();
 server.close();server.closeAllConnections();
 assert.equal(fs.realpathSync.native(home),home);assert.equal(p.dirname(home),temp);assert.match(p.basename(home),/^ts-setup-[A-Za-z0-9]{6}$/);
 fs.rmSync(home,{recursive:true,force:false});
});
