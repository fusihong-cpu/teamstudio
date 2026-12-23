'use strict';
// An exclusive directory reserves one workflow / stage / seat. The immutable
// log contains only bounded identifiers, reason codes and digests. A response
// observed after cancellation can add its receipt, never a new dispatch.
const fs=require('node:fs'),p=require('node:path');
const {sha,regular,publish}=require('./handoffs');
const check=v=>{if(!v)throw Error('监护记录不完整或已由另一执行端接管。')};
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const num=(i,limit)=>Number.isSafeInteger(i)&&i>=0&&i<limit;
const key=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(v);
const day=t=>Number.isFinite(Date.parse(t))&&new Date(t).toISOString()===t;
function home({dir,run,stage,index},create=false){
 check(typeof run==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(run)&&
    p.isAbsolute(dir)&&p.basename(dir)===run&&num(stage,32)&&num(index,64));
 const folder=p.join(dir,'guard-'+stage+'-'+index);
 const validate=d=>{
    const st=fs.lstatSync(d);
    check(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(d)===d);
 };
 validate(dir);
 if(create)fs.mkdirSync(folder,{mode:0o700});
 validate(folder);
 return folder;
}
const file=(folder,i)=>p.join(folder,String(i).padStart(3,'0')+'.json');
const side=(folder,attempt,name)=>p.join(folder,name+'-'+attempt+'.json');
const read=f=>{
  const row=regular(f,8192),{seal,...body}=row;
  check(digest(seal)&&sha(body)===seal&&day(row.at));return row;
};
function write(f,body){
 const row={...body,seal:sha(body)};
 publish(f,row);check(read(f).seal===row.seal);return row;
}
function create(key,emit){
 const folder=home(key,true);
 let i=0,previous='';
 return (type,reason,fields={})=>{
  check(home(key)===folder&&i<100);
  const body={run:key.run,stage:key.stage,index:key.index,seq:i,previous,type,reason,at:new Date().toISOString(),...fields};
  const row=write(file(folder,i++),body);previous=row.seal;
  if(emit)emit({...row});
  return row;
 };
}
function observe(key,attempt,source,proof){
 const folder=home(key);check(digest(attempt)&&digest(proof));
 const f=side(folder,attempt,'receipt'),bad=side(folder,attempt,'conflict');
 const body={attempt,source,proof,at:new Date().toISOString()};
 try{write(f,body)}
 catch(e){
  if(e.code!=='EEXIST')throw e;
  const old=read(f);
  if(old.attempt!==attempt||old.source!==source||old.proof!==proof){
    try{write(bad,body)}catch(err){if(err.code!=='EEXIST')throw err}
    check(false);
  }
 }
 check(!fs.existsSync(bad));
 return read(f);
}
function inspect(id){
 const folder=home(id);
 const files=fs.readdirSync(folder);
 const count=files.filter(x=>/^\d{3}\.json$/.test(x)).length;
 check(count>0&&count<=100);
 const events=[],attempts=new Map();
 let prior='',last,corrections=0;
 const allowed={
  start:['open'],open:['choose','stop'],choose:['before','send','stop'],
  before:['wait','replace','stop'],wait:['choose','stop'],replace:['choose','stop'],
  send:['receive','withheld','stop'],withheld:['stop'],receive:['repair','accept','stop'],repair:['choose','stop'],accept:[],stop:[]
 };
 for(let i=0;i<count;i++){
   const e=read(file(folder,i));
   check(e.run===id.run&&e.stage===id.stage&&e.index===id.index&&e.seq===i&&e.previous===prior&&
      allowed[last?.type||'start']?.includes(e.type)&&key(e.reason));
   if(e.type==='open')check(digest(e.scope)&&digest(e.input)&&digest(e.binding));
   if(e.type==='choose')check(key(e.source)&&key(e.resource)&&digest(e.attempt)&&!attempts.has(e.attempt));
   if(e.type==='before'||e.type==='send')check(e.attempt===last.attempt&&e.source===last.source);
   if(e.type==='send')attempts.set(e.attempt,{source:e.source,event:e,ack:null});
   if(e.type==='withheld'){
     check(e.attempt===last.attempt&&e.source===last.source&&!fs.existsSync(side(folder,e.attempt,'receipt')));
     attempts.delete(e.attempt);
   }
   if(e.type==='receive'){
     check(e.source===last.source&&e.attempt===last.attempt&&digest(e.proof));
     if(e.resources!==undefined){
       const catalog=require('./role-options.json');
       check(Array.isArray(e.resources)&&e.resources.length<=4&&
         new Set(e.resources.map(x=>x.kind)).size===e.resources.length&&e.resources.every(x=>
           Object.keys(x).length===3&&Object.hasOwn(catalog,x.kind)&&Object.hasOwn(catalog[x.kind],x.id)&&digest(x.digest)));
     }
     attempts.get(e.attempt).ack=e;
   }
   if(e.type==='accept'||e.type==='repair'){
      check(e.source===last.source&&e.attempt===last.attempt&&e.proof===last.proof&&key(e.reviewer)&&
        sha(e.resources||[])===sha(last.resources||[]));
      if(e.type==='repair')check(++corrections<=1);
   }
   prior=e.seal;last=e;events.push(e);
 }
 const late=[];let ambiguous=false;
 for(const [attempt,{source,ack}] of attempts){
   check(!fs.existsSync(side(folder,attempt,'conflict')));
   const f=side(folder,attempt,'receipt');
   if(!fs.existsSync(f)){check(!ack);ambiguous=true;continue}
   const receipt=read(f);check(receipt.attempt===attempt&&receipt.source===source&&digest(receipt.proof));
   if(ack)check(ack.proof===receipt.proof&&ack.receipt===receipt.seal);
   else late.push({attempt,at:receipt.at,source,digest:receipt.proof});
 }
 const state=last.type==='accept'?'approved':last.reason==='cancelled'?'cancelled':
  ambiguous||late.length||['unknown_delivery','invalid'].includes(last.reason)?'reconcile':
  last.type==='stop'?'stopped':'unfinished';
 return {state,events,late,ambiguous,corrections,final:last};
}
module.exports={create,observe,inspect};
