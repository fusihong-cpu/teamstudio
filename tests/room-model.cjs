'use strict';
// End-to-end requests through the real, fixed-path local adapter. Only a
// throwaway loopback fixture is permitted. Never touch a configured service.
const assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net');
const fs=require('node:fs'),path=require('node:path');
const temp=fs.realpathSync.native(require('node:os').tmpdir()),home=fs.mkdtempSync(path.join(temp,'ts-room-model-'));
for(const k of ['STUDIO_STORAGE_ROOT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA'])process.env[k]=home;
const api=require('../app/server/local-model'),agents=require('../app/server/room-agent');
const {sha}=require('../app/server/handoffs');
const checks=[],check=(s,v)=>{assert.ok(v,s);checks.push(s)};
const reject=async(s,fn)=>{await assert.rejects(fn);checks.push(s)};
const item=name=>({name,model:name,details:{format:'gguf'},size:1100,digest:sha('SYN '+name)});
const a=item('tiny:3'),b=item('judge:5'),other=item('other:7'),shadow=item('shadow:8');
const received=[];let outside=0,mode='levels',route,port;
const m=net.createConnection;
net.createConnection=(addr,...more)=>{
 if(addr.host!=='127.0.0.1'||addr.port!==port){outside++;throw Error('unapproved destination')}
 return m(addr,...more);
};
const server=http.createServer((req,res)=>{
 let str='';req.on('data',s=>str+=s);req.on('end',()=>{
  const body=str?JSON.parse(str):null;
  received.push({path:req.url,method:req.method,body});
  const json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value))};
  if(req.url==='/api/tags')return json({models:[a,b,other,shadow,item('unloaded:7'),{...shadow,remote_model:'hidden'},{...item('remote:cloud'),remote_host:'some-host'},item('hf.co/thing:name')]});
  if(req.url==='/api/ps')return json({models:[a,b,{...other,digest:sha('different')},shadow,item('hf.co/thing:name'),...(mode==='alias'?[{name:'TINY:3',model:'new',cloud:true}]:[])]});
  if(req.url==='/api/show'){
    if(mode==='redirect'){res.writeHead(302,{Location:route.origin+'/trap'});return res.end()}
    if(mode==='unsupported')return json({capabilities:['embedding']});
    if(mode==='cloud')return json({remote_host:'vendor',capabilities:['completion']});
    const values={levels:['low','medium','high'],bool:[false,true],single:[false],mixed:[false,'high',123],text:['<svg/onload=x>'],untrusted:['user@example.com']};
    return json({modelfile:'DO-NOT-RETURN',template:'PRIVATE TEMPLATE',capabilities:['completion','thinking'],
     ...(mode==='omitted'?{}:{thinking:{values:values[mode]||[],default:'low'}})});
  }
  if(req.url==='/api/chat'){
   const content=mode==='malformed'?'oops':mode==='extra'?'{"goal":"x","steps":["y"],"tool":"go"}':
    mode==='plan'?'{"goal":"缩短标题","steps":["去掉废话","核对原意"]}':
    mode==='audit'?'{"verdict":"revise","reason":"缺少来源"}':'一个短回复';
   return json({model:mode==='wrong'?b.model:body.model,done:true,done_reason:mode==='partial'?'length':'stop',
     message:{role:'assistant',content,thinking:'NEVER RELAY',...(mode==='tool'?{tool_calls:[{}]}:{})}});
  }
  res.writeHead(404);res.end();
 });
});
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));port=server.address().port;
 route={origin:'http://127.0.0.1:'+port,engine:'ollama',model:'tiny:3',label:'本机'};
 const signal=new AbortController().signal,ask=(model='',ok=()=>true)=>api.roomCatalog({...route,model},ok,signal);
 check('仅当前连接中同名同指纹且已加载的本机 GGUF',JSON.stringify(await ask())===JSON.stringify(['judge:5','tiny:3']));
 check('枚举不探测每个模型',received.length===2&&received.every(x=>x.method==='GET'));
 await reject('未加载模型不得查询能力',()=>ask('unloaded:7'));
 await reject('同名摘要不符',()=>ask(other.model));
 await reject('同名外部别名不参与',()=>ask(shadow.model));
 mode='alias';await reject('加载目录别名冲突',()=>ask(a.model));
 mode='levels';
 const selected=await ask(a.model);
 check('服务给出的命名档位与默认选项',selected.model===a.model&&selected.levels.join(',')==='default,low,medium,high'&&/^[a-f0-9]{64}$/.test(selected.pin));
 check('模型详情只送模型 ID，只收档位与绑定',JSON.stringify(received.at(-1).body)===JSON.stringify({model:a.model})&&!JSON.stringify(selected).includes('PRIVATE')&&Object.keys(selected).length===3);
 mode='bool';check('开关档不虚构级别',(await ask(a.model)).levels.join(',')==='default,off,on');
 for(mode of ['single','omitted','mixed','text','untrusted'])check('无可信档位仅默认 '+mode,(await ask(a.model)).levels.join(',')==='default');
 for(mode of ['unsupported','cloud','redirect'])await reject('模型声明不受支持 '+mode,()=>ask(a.model));
 check('重定向未跟随',!received.some(x=>x.path==='/trap'));
 const n=received.length;
 await reject('用户关闭时拒绝读取',()=>ask(a.model,()=>false));
 check('关闭后没有模型请求',received.length===n);
 const seat={name:'小林',agent:'assistant',persona:'planner',model:a.model,effort:'default'};
 const deliver=q=>agents.invoke(route,q,{ask:'梳理文稿',reference:['公开说明']},signal);
 mode='normal';
 const reply=await deliver(seat),body=received.at(-1).body;
 check('只返回最终答复，不保留其他字段',reply==='一个短回复');
 check('默认模式没有显式强度',!Object.hasOwn(body,'think')&&!Object.hasOwn(body,'format'));
 check('隔离两条输入，无工具或历史 ID',Object.keys(body).sort().join(',')==='messages,model,options,stream'&&body.messages.length===2&&body.stream===false);
 check('人设在正确系统栏，摘录明确为资料',body.messages[0].role==='system'&&body.messages[0].content.includes('最小交付')&&body.messages[1].role==='user'&&body.messages[1].content.includes('公开说明'));
 mode='plan';
 const plan=await deliver({...seat,agent:'plan',effort:'high'});
 check('结构化计划实际发送 JSON Schema 与精确档位',received.at(-1).body.think==='high'&&received.at(-1).body.format.properties.steps.type==='array');
 check('有序步骤经校验再交付',plan.includes('1. 去掉废话')&&plan.includes('2. 核对原意'));
 mode='audit';
 const note=await deliver({...seat,agent:'check',effort:'off'});
 check('核对 Agent 的结论不能触发系统批准',note==='建议修改：缺少来源'&&received.at(-1).body.think===false&&received.at(-1).body.format.properties.verdict.enum.includes('revise'));
 mode='normal';await deliver({...seat,effort:'on'});
 check('布尔 true 按原生字段请求',received.at(-1).body.think===true);
 for(mode of ['wrong','tool','partial'])await reject('拒收错误普通回件 '+mode,()=>deliver(seat));
 for(mode of ['extra','malformed'])await reject('计划结构异常 '+mode,()=>deliver({...seat,agent:'plan'}));
 check('没有非本机操作',outside===0&&received.every(x=>['/api/tags','/api/ps','/api/show','/api/chat'].includes(x.path)));
 const out={scope:'本机合成 Ollama，真实 HTTP 协议字段，不代表用户设备、真实模型或内部思考效果。',passed:checks.length,checks,requests:received.length,outbound:outside};
 fs.writeFileSync(path.join(__dirname,'../evidence/room-model.json'),JSON.stringify(out,null,2)+'\n');
 console.log('PASS',checks.length,'room-agent transport contracts');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 server.close();net.createConnection=m;
 if(fs.realpathSync.native(home)===home&&path.dirname(home)===temp&&path.basename(home).startsWith('ts-room-model-'))
   fs.rmdirSync(home); // transport fixture must not have written a profile
});
