'use strict';
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{setTimeout:wait}=require('node:timers/promises');
const api=require('../app/server/runners');
const frame=JSON.stringify({type:'result',subtype:'success',is_error:false,result:'核对完成'})+'\n';
async function fixture(){
 const delay=Number(process.argv[2]),mode=process.argv[3];let data='',ended=false;
 process.stdin.on('end',()=>{ended=true});
 process.stdin.on('data',async chunk=>{
  data+=chunk;
  if(!data.endsWith('\n'))return;
  assert.equal(JSON.parse(data).message.content,'本地样例');
  await wait(delay);
  if(mode==='abrupt'||ended&&mode==='eof')process.exit(0);
  process.stdout.write(frame.slice(0,-6));
  await wait(40);
  if(mode!=='cut')process.stdout.write(frame.slice(-6));
  if(mode==='duplicate')process.stdout.write(frame);
  if(mode==='late')await wait(600);
  process.exitCode=0;
 });
}
async function run(){
 const stats=[];
 for(const ms of [30,500,1500,4500])for(const mode of ['eof','late','cut','duplicate','abrupt'])for(const hold of [false,true]){
  const child=spawn(process.execPath,[__filename,ms,mode],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  let raw='';
  child.stdout.setEncoding('utf8').on('data',s=>{raw+=s;if(hold&&raw.includes('\n'))child.stdin.end()});
  child.stdin.on('error',()=>{});
  const deadline=setTimeout(()=>child.stdin.end(),ms+1400);
  const done=new Promise(y=>child.on('close',y));
  child.stdin.write(api.buddyInput('本地样例'));
  if(!hold)child.stdin.end();
  const code=await done;clearTimeout(deadline);
  let result=false;try{result=api.buddyResult(raw)==='核对完成'}catch{}
  stats.push({mode,ms,hold,code,result,bytes:raw.length});
 }
 fs.writeFileSync(p.join(__dirname,'../evidence/receipt-race.json'),JSON.stringify({scope:'synthetic child pipe lifecycle only',stats},null,2));
 console.log(stats.length,stats.filter(r=>r.result).length);
}
if(process.argv[2])fixture();else run();
