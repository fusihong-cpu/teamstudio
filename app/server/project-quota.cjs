'use strict';
// Win18 read-only projection. No file/process/network access or persisted state.
// Pass a locally parsed JSON document (or bounded UTF-8 text), not UI-supplied objects.
// The trusted desktop host, not the web page, supplies process liveness and the clock.
const MINUTE=60_000, HOUR=60*MINUTE, SNAP_LIVE=3*MINUTE, SNAP_KEEP=15*MINUTE;
const ROW_LIVE=6*MINUTE, ROW_KEEP=24*HOUR, MAX_BYTES=512*1024, MAX_ROWS=1536;
const FROM=Date.UTC(2000,0,1), UNTIL=Date.UTC(2100,0,1);
const PRODUCTS=['codex','antigravity','claude','kimi','gemini','dsh'];
const MONEY=['USD','CNY'];
const index=(i)=>String(i+1).padStart(2,'0');
const PROFILES=Array.from({length:16},(_,i)=>'p'+index(i));
const STATIONS=Array.from({length:32},(_,i)=>Array.from({length:16},(_,j)=>'r'+index(i)+'.'+index(j)));
const read=(o,k)=>o!==null && typeof o==='object' ? Object.getOwnPropertyDescriptor(o,k)?.value : undefined;
const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const has=(o,k)=>object(o) && Object.hasOwn(o,k);
const validTime=t=>Number.isSafeInteger(t)&&t>=FROM&&t<UNTIL;
const number=(v,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max;
const rounded=(v,scale)=>Math.round(v*scale)/scale || 0;
const unitOf=v=>MONEY.find(x=>x===v)??'none';
function familyOf(name){
  if(name==='Gemini')return 'gemini';
  if(name==='Claude/GPT')return 'claude_gpt';
  return name==null||name===''?'general':'other';
}
function each(xs,limit,fn){
  if(xs==null)return;
  if(!Array.isArray(xs)||xs.length>limit)throw Error('shape');
  for(let i=0;i<xs.length;i++){const x=read(xs,i); if(object(x))fn(x,i);}
}
function unavailable(reason){
  return {version:1,state:'unavailable',reason,generatedAt:null,rows:[],dotTokens:null};
}
function projectQuota(raw,context={}){
 try{
  const running=read(context,'running');
  if(running!==true)return unavailable(running===false?'offline':'unknown_process');
  const now=has(context,'now')?read(context,'now'):Date.now();
  if(!validTime(now))return unavailable('invalid_time');
  if(raw==null)return unavailable('missing');
  if(typeof raw==='string'){
    if(raw.length>MAX_BYTES||Buffer.byteLength(raw,'utf8')>MAX_BYTES)return unavailable('invalid');
    raw=JSON.parse(raw);
  }
  if(!object(raw))return unavailable('invalid');
  // Native v1 and the documented --quotas/list_quotas result have different envelopes.
  // Never use a positive field from one shape to override a disabled flag in the other.
  const native=has(raw,'version')||has(raw,'enabled');
  if(read(raw,'enabled')===false||read(raw,'available')===false)return unavailable('disabled');
  if(native){
    if(read(raw,'version')!==1||read(raw,'enabled')!==true||has(raw,'available'))return unavailable('invalid');
  }else if(read(raw,'available')!==true||typeof read(raw,'stale')!=='boolean')return unavailable('invalid');
  const generatedAt=read(raw,'generatedAt'), q=read(raw,'quotas');
  if(!validTime(generatedAt)||generatedAt>now)return unavailable('invalid_time');
  if(has(context,'startedAt')){
    const epoch=read(context,'startedAt');
    if(!validTime(epoch)||epoch>now)return unavailable('invalid_time');
    if(epoch>generatedAt)return unavailable('previous_process');
  }
  if(now-generatedAt>SNAP_KEEP)return unavailable('expired');
  if(!object(q))return unavailable('missing');
  const oldSnapshot=now-generatedAt>SNAP_LIVE||read(raw,'stale')===true;
  const rows=[];
  function row(product,slot,family,minutes,metric,value,unit,stamp,reset,ok,cache=false){
    if(rows.length>=MAX_ROWS)throw Error('limit');
    const goodSample=validTime(stamp)&&stamp<=generatedAt&&now-stamp<=ROW_KEEP;
    const maxSpan=minutes===null?366*24*HOUR:minutes*MINUTE+10*MINUTE;
    const validReset=reset==null||(validTime(reset)&&reset>now&&goodSample&&reset-stamp<=maxSpan);
    const usable=ok&&goodSample&&validReset&&(metric==='unlimited'||value!==null);
    const state=!usable?'unavailable':oldSnapshot||cache||now-stamp>ROW_LIVE?'cached':'live';
    rows.push({product,slot,family,minutes,metric,value:usable?value:null,unit,
      sampledAt:goodSample?stamp:null,resetAt:usable&&validReset&&reset!=null?reset:null,state});
  }
  function windows(p,product,slot,ok,cache){
    const parent=read(p,'updatedAt');
    each(read(p,'windows'),16,w=>{
      const m=read(w,'minutes'),v=read(w,'remainingPercent'),own=read(w,'updatedAt');
      const minutes=Number.isInteger(m)&&m>=1&&m<=527040?m:null;
      const durationOK=minutes!==null||(m==null&&product==='antigravity'&&slot!=='main');
      const family=familyOf(read(w,'family'));
      // Codex v1 windows normally omit their own timestamp. Never borrow the
      // wrapper's generatedAt, a sibling window's time, or another product's reset.
      const stamp=own==null?parent:validTime(own)&&validTime(parent)&&parent<=generatedAt&&own<=generatedAt?Math.min(own,parent):null;
      row(product,slot,family,minutes,'remaining_percent',number(v,100)?rounded(v,100):null,'%',
        stamp,read(w,'resetAt'),ok&&durationOK&&family!=='other',cache);
    });
  }
  const seen=new Set();
  each(read(q,'providers'),16,p=>{
    const product=PRODUCTS.find(s=>s===read(p,'id'));
    if(!product)return;
    if(seen.has(product))throw Error('duplicate');
    seen.add(product);
    const failure=read(p,'error');
    // Win18 retains the previous numeric provider reading on a failed refresh.
    // Only display an otherwise valid remainder as historical, never as live.
    const ok=typeof failure==='boolean'&&['cached','fromCache'].every(k=>!has(p,k)||typeof read(p,k)==='boolean');
    const cache=failure===true||read(p,'source')==='Cockpit Tools'||read(p,'cached')===true||read(p,'fromCache')===true;
    const stamp=read(p,'updatedAt'),b=read(p,'balance'),c=read(p,'credits'),u=unitOf(read(p,'currency'));
    windows(p,product,'main',ok,cache);
    if(b!=null||product==='dsh'){
      row(product,'main','general',null,'balance',number(b,1e10)?rounded(b,1e6):null,u,stamp,null,ok&&u!=='none',cache);
    }
    if(c!=null)row(product,'main','general',null,'credits',number(c,1e12)?rounded(c,100):null,'credits',stamp,null,ok,cache);
  });
  each(read(read(q,'antigravity'),'profiles'),16,(p,i)=>{
    const account=read(p,'account');
    const bound=read(p,'binding')==='manual'&&typeof account==='string'&&account.trim().length>0;
    const ok=bound&&(!has(p,'error')||read(p,'error')===false)&&(!has(p,'cached')||typeof read(p,'cached')==='boolean');
    windows(p,'antigravity',PROFILES[i],ok,read(p,'cached')===true);
  });
  each(read(q,'stations'),32,(s,i)=>{
    const groupOk=!has(s,'ok')||read(s,'ok')===true;
    each(read(s,'accounts'),16,(p,j)=>{
      const slot=STATIONS[i][j],stamp=read(p,'updatedAt'),u=unitOf(read(p,'currency'));
      const sourceOk=groupOk&&read(p,'ok')===true&&(!has(p,'cached')||typeof read(p,'cached')==='boolean')
        &&(!has(p,'usageOnly')||typeof read(p,'usageOnly')==='boolean')&&(!has(p,'unlimited')||typeof read(p,'unlimited')==='boolean');
      const ok=sourceOk&&!(read(p,'usageOnly')===true&&read(p,'unlimited')===true);
      const cache=read(p,'cached')===true;
      if(read(p,'unlimited')===true&&ok){
        row('relay',slot,'general',null,'unlimited',null,'none',stamp,null,ok,cache);
      }else{
        const used=read(p,'usageOnly')===true, v=read(p,used?'used':'remaining');
        row('relay',slot,'general',null,used?'used':'balance',number(v,1e10)?rounded(v,1e6):null,u,stamp,null,ok&&u!=='none',cache);
      }
      const tokens=read(p,'todayTokens');
      if(tokens!=null)row('relay',slot,'general',null,'today_tokens',
        Number.isSafeInteger(tokens)&&tokens>=0&&tokens<=1e14?tokens:null,'tokens',stamp,null,ok,cache);
    });
  });
  const live=rows.some(r=>r.state==='live'), cached=rows.some(r=>r.state==='cached');
  return {version:1,state:live?'live':cached?'cached':'unavailable',
    reason:live?'ok':cached?'cache_only':rows.length?'no_current_data':'missing',generatedAt,rows,dotTokens:null};
 }catch{return unavailable('invalid');}
}
module.exports={projectQuota};
