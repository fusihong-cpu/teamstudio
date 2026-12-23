'use strict';
// Resource leases are server-created, in memory and scoped to one actual
// attempt. A role selects capabilities, not filesystem paths or tool commands.
const fs=require('node:fs'),p=require('node:path'),{execFile}=require('node:child_process');
const {sha}=require('./handoffs'),{profile}=require('./workflow-core.cjs');
const proof=new WeakMap();
const check=v=>{if(!v)throw Error('本次岗位没有该资源权限，或调用回执已失效。')};
const persona={
 planner:'先确认输入范围和依赖，再明确本步最小交付。',
 proofreader:'只核验已给出的证据，缺少依据时标明待查。',
 producer:'只核对素材授权、镜头衔接和成品验收，不擅自发布。'
};
const root=p.resolve(__dirname,'../guides/teamstudio-evidence');
function source(f,expected){
 const file=p.join(root,f),st=fs.lstatSync(file);
 check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=8192&&fs.realpathSync.native(file)===file);
 const body=fs.readFileSync(file,'utf8').replace(/\r/g,'');
 check(sha(body)===expected);return body;
}
function bridge(dir,signal){
 // Real stdio MCP handshake and one fixed read-only operation. No account,
 // browser, host environment or caller-provided arguments cross this boundary.
 const env={STUDIO_STORAGE_ROOT:dir,USERPROFILE:dir,HOME:dir,APPDATA:dir,LOCALAPPDATA:dir};
 for(const k of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[k])env[k]=process.env[k];
 const input=[
  {id:1,method:'initialize',params:{protocolVersion:'2025-11-25',clientInfo:{name:'studio-qa',version:'1'},capabilities:{}}},
  {method:'notifications/initialized'},
  {id:2,method:'tools/call',params:{name:'connection_summary',arguments:{}}}
 ].map(q=>JSON.stringify({jsonrpc:'2.0',...q})).join('\n')+'\n';
 return new Promise((resolve,reject)=>{
  const child=execFile(process.execPath,['--max-old-space-size=28',p.join(__dirname,'index.js')],
   {windowsHide:true,cwd:dir,env,signal,timeout:8500,maxBuffer:32768,shell:false},
   (err,out)=>{
     try{
      check(!err);
      const rows=out.trim().split('\n').map(line=>JSON.parse(line));
      const by=id=>{const found=rows.filter(x=>x.id===id&&x.jsonrpc==='2.0');check(found.length===1);return found[0].result};
      const hello=by(1),r=by(2);
      check(rows.length===2&&hello.protocolVersion==='2025-11-25'&&hello.serverInfo?.name===require('../manifest.json').name&&
        !r.isError&&r.structuredContent?.bridge?.transport==='stdio');
      resolve('本机工单接口：stdio；不代表远程服务或账号已连接。');
     }catch{reject(Error('未能读取本机工单接口。'))}
   });
  child.stdin.on('error',()=>{});child.stdin.end(input);
 });
}
function excerpt(kind,id){
     let content='';
     if(kind==='persona')content=persona[id];
     if(kind==='skill')content=source('SKILL.md','e99720331b53e46441b08ba454168fa32121ae6f0633b44950eabc8bcb6be26c').split('\n---\n')[1]?.trim();
     if(kind==='knowledge'){
       const rows=JSON.parse(source('references/terms.json','3f7d2e8ec93298237af409e719caf24f137733e36f5ec1ad96e16b7890d7e809'));
       content=rows[id];
     }
     return content;
}
// Only these shipped, hash-checked excerpts can be included in an approved text brief.
// This grants no lease, filenames, application tools or live MCP data to a client.
function excerpts(selection){
 const chosen=profile(selection);check(!chosen.mcp);
 return Object.keys(chosen).sort().map(kind=>{
   const id=chosen[kind],content=excerpt(kind,id);check(typeof content==='string'&&content.length>0&&content.length<500);
   return {kind,id,content};
 });
}
function makeLease({dir,run,stage,index,node,attempt,selection,signal,authorized}){
 const chosen=profile(selection),order=Object.keys(chosen).sort(),seen=new Map();
 const valid=()=>typeof authorized==='function'&&authorized()===true&&!signal.aborted;
 check(/^local_(?:prepare|edit|check|backup)$/.test(node)&&node===attempt?.source&&
   /^[a-f0-9]{64}$/.test(attempt.id)&&/^[a-f0-9]{64}$/.test(attempt.scope)&&valid());
 check(typeof run==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[0-9a-f]{12}$/.test(run)&&
    p.isAbsolute(dir)&&p.basename(dir)===run&&fs.realpathSync.native(dir)===dir&&
    Number.isInteger(stage)&&stage>=0&&stage<32&&Number.isInteger(index)&&index>=0&&index<64);
 const identity=Object.freeze({run,stage,index,node,attempt:attempt.id,scope:attempt.scope});
 let closed=false;
 const confirm=who=>{
   check(!closed&&valid()&&who&&Object.keys(identity).every(k=>who[k]===identity[k]));
 };
 return {
   identity,requested:order.map(kind=>({kind,id:chosen[kind]})),
   async use(who,kind,id){
     confirm(who);
     check(typeof kind==='string'&&Object.hasOwn(chosen,kind)&&chosen[kind]===id&&!seen.has(kind));
     seen.set(kind,null);
     let content=excerpt(kind,id);
     if(kind==='mcp')content=await bridge(dir,signal);
     confirm(who);check(typeof content==='string'&&content.length>0&&content.length<500);
     const digest=sha([identity,kind,id,sha(content)]);
     seen.set(kind,{kind,id,digest});
     return {kind,id,content};
   },
   finish(who,acks,value){
     confirm(who);closed=true;
     check(Array.isArray(acks)&&acks.length===order.length&&order.every((k,i)=>seen.get(k)?.digest===acks[i]&&!!acks[i]));
     check(value?.provider===node&&value.attempt===identity.attempt&&value.scope===identity.scope&&typeof value.text==='string');
     check(value.model===attempt.model&&value.status==='complete');
     proof.set(value,{identity,answer:sha(value.text),used:order.map(k=>seen.get(k)),valid});
     return value;
   },
   revoke(){closed=true}
 };
}
function usage(value,slot,attempt,required){
 const record=proof.get(value);
 proof.delete(value);
 const {identity:i,used,answer}=record||{};
 check(i&&record.valid()&&i.run===slot.run&&i.stage===slot.stage&&i.index===slot.index&&i.attempt===attempt.id&&
   i.node===attempt.source&&i.scope===attempt.scope&&answer===sha(value.text)&&value.provider===i.node&&
   value.attempt===i.attempt&&value.scope===i.scope&&value.model===attempt.model&&value.status==='complete');
 check(JSON.stringify(used.map(x=>x.kind+'.'+x.id))===JSON.stringify(required));
 return used;
}
module.exports={makeLease,usage,excerpts,personaInstruction:id=>Object.hasOwn(persona,id)?persona[id]:null};
