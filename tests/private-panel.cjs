'use strict';
// Only the two tested desktop RPCs; no inherited user profile, ambient credentials or external host.
const p=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process'),{createInterface}=require('node:readline'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
module.exports=function privatePanel(home,surface){
 assert.ok(p.isAbsolute(home)&&['rooms','schedule'].includes(surface));
const text=(url,args)=>{
 const x=new URL(url);
 assert.equal(x.hostname,'127.0.0.1');
 return new Promise((resolve,reject)=>{
  const data=args?JSON.stringify(args.input):'',req=http.request(x,{agent:false,method:args?'POST':'GET',
    headers:args?{Origin:x.origin,'X-Studio-Nonce':args.nonce,'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}},res=>{
    let s='';res.setEncoding('utf8');res.on('data',c=>s+=c);res.on('end',()=>resolve({status:res.statusCode,value:args?JSON.parse(s):s}));
  });
  req.on('error',reject);req.end(data);
 });
};
async function owner(worker,run){
 const env={};
 for(const k of ['SystemRoot','SYSTEMROOT','TEMP','TMP','WINDIR'])if(process.env[k])env[k]=process.env[k];
 for(const k of ['STUDIO_STORAGE_ROOT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA'])env[k]=home;
 Object.assign(env,{STUDIO_TEST_NO_OPEN:'1',TEAMSTUDIO_DESKTOP:'1',TEAMSTUDIO_WORKER:worker?'1':'0'});
 const file=p.join(__dirname,'../app/server/local.js');
 const c=spawn(process.execPath,['--max-old-space-size=32',file],{stdio:'pipe',windowsHide:true,cwd:home,env});
 const done=new Promise((ok,no)=>{c.once('error',no);c.once('close',ok)});
 let stderr='';c.stderr.on('data',d=>stderr+=d);
 try{
   const line=createInterface({input:c.stdout}),url=await new Promise((ok,no)=>{line.once('line',ok);c.once('exit',()=>no(Error('no host')))});
   assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/studio\/[a-f0-9]{64}$/);
   const doc=(await text(url)).value,nonce=doc.match(/window\.__studioNonce="([0-9a-f]{64})"/)[1];
   const send=(a,name=surface,token=nonce)=>text(new URL('/rpc',url),{nonce:token,input:{name,arguments:a}});
   const call=async(a,name)=>{
     const {status,value}=await send(a,name);
     assert.equal(status,200);
     if(value.isError)throw Error(value.content[0].text);
     return value.structuredContent;
   };
   await run({doc,send,call});
 }finally{
   c.stdin.end();assert.equal(await done,0);assert.equal(stderr,'');
 }
}
const until=async predicate=>{for(let i=0;i<300;i++){if(predicate())return;await delay(10)}throw Error('UI busy')};
return {owner,until};
};
