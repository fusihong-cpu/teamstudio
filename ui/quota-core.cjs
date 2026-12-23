'use strict';
// The same projection expires in the local service and the visible document.
// No implicit zero, wallet total, historical user, or synthetic Dot estimate.
const minute=60000,day=1440*minute,zone=480*minute;
const products={codex:'Codex',antigravity:'Antigravity',gemini:'Gemini',claude:'Claude',kimi:'Kimi',dsh:'DSH',relay:'中转站'};
const names={general:'',gemini:'Gemini',claude_gpt:'Claude / GPT',other:'其他系列'};
const metrics={remaining_percent:'剩余',balance:'余额',used:'已用',credits:'积分',today_tokens:'当日用量',unlimited:'额度'};
const units={remaining_percent:['%'],balance:['CNY','USD'],used:['CNY','USD'],credits:['credits'],today_tokens:['tokens'],unlimited:['none']};
const messages={ok:'实时',cache_only:'仅缓存',no_current_data:'暂无有效读数',offline:'QuotaView 未运行',unknown_process:'未能确认 QuotaView 进程',
 previous_process:'等待本次启动后的新摘要',disabled:'QuotaView 已关闭共享',missing:'未读到本机摘要',invalid:'摘要格式不匹配',
 invalid_time:'摘要时间无效',expired:'摘要已过期',loading:'正在读取本机摘要'};
const blank=(reason='missing')=>({version:1,state:'unavailable',reason:typeof reason==='string'&&Object.hasOwn(messages,reason)?reason:'invalid',generatedAt:null,rows:[],dotTokens:null});
const number=(x,max)=>Number.isFinite(x)&&x>=0&&x<=max;
const stamp=x=>Number.isSafeInteger(x)&&x>=946684800000&&x<4102444800000;
const localDay=x=>Math.floor((x+zone)/day);
function select(raw,now=Date.now()){
 if(!raw||raw.version!==1||!Array.isArray(raw.rows)||raw.rows.length>1536||
   !['live','cached','unavailable'].includes(raw.state)||!stamp(now))return blank('invalid');
 const time=raw.generatedAt;
 if(time===null&&!raw.rows.length)return blank(raw.state==='unavailable'&&raw.reason!=='ok'&&raw.reason!=='cache_only'?raw.reason:'invalid');
 if(!stamp(time)||time>now)return blank('invalid_time');
 if(now-time>15*minute)return blank('expired');
 const rows=[],seen=new Map();
 for(const x of raw.rows){
  if(!x)return blank('invalid');
  let {product,slot,family,minutes,metric,value,unit,sampledAt,resetAt,state}=x;
  if(![product,slot,family,metric,unit,state].every(v=>typeof v==='string')||
    !Object.hasOwn(products,product)||!Object.hasOwn(names,family)||!Object.hasOwn(metrics,metric)||
    !['live','cached','unavailable'].includes(state)||
    !(product==='relay'?/^r(?:0[1-9]|[12]\d|3[0-2])\.(?:0[1-9]|1[0-6])$/.test(slot):slot==='main'||(product==='antigravity'&&/^p(?:0[1-9]|1[0-6])$/.test(slot)))||
    !(minutes===null||Number.isInteger(minutes)&&minutes>=1&&minutes<=527040))return blank('invalid');
  const countKnown=metric==='unlimited'?value===null:number(value,metric==='remaining_percent'?100:1e14);
  const safeTime=stamp(sampledAt)&&sampledAt<=time&&now-sampledAt<=day;
  if(raw.state==='unavailable'||!safeTime||!units[metric].includes(unit)||!countKnown||
     resetAt!==null&&(!stamp(resetAt)||now>=resetAt)||
     metric==='today_tokens'&&(!Number.isSafeInteger(value)||localDay(sampledAt)!==localDay(now))||
     metric==='remaining_percent'&&!minutes&&slot==='main'||family==='other')state='unavailable';
  else if(state==='live'&&(raw.state==='cached'||now-time>3*minute||now-sampledAt>6*minute))state='cached';
  if(metric==='unlimited'&&state!=='live')state='unavailable';
  const key=[product,slot,family,minutes,metric].join(':');
  if(seen.has(key)){
    const earlier=seen.get(key);
    earlier.state='unavailable';earlier.value=earlier.resetAt=earlier.sampledAt=null;
    continue;
  }
  if(state==='unavailable'){value=resetAt=null;if(!safeTime)sampledAt=null}
  const row={product,slot,family,minutes,metric,value,unit:units[metric].includes(unit)?unit:'none',sampledAt,resetAt,state};
  rows.push(row);seen.set(key,row);
 }
 const live=rows.some(x=>x.state==='live'),cached=rows.some(x=>x.state==='cached');
 return {version:1,state:live?'live':cached?'cached':'unavailable',reason:live?'ok':cached?'cache_only':rows.length?'no_current_data':'missing',generatedAt:time,rows,dotTokens:null};
}
function primary(view){
 const current=view.rows.filter(x=>x.product==='codex'&&x.slot==='main'&&x.family==='general'&&x.minutes===300&&x.metric==='remaining_percent');
 return current.length===1&&current[0].state==='live'?current[0]:null;
}
function nextChange(view,now=Date.now()){
 const t=view.generatedAt;
 if(!t)return Infinity;
 const events=[t+3*minute+1,t+15*minute+1];
 for(const r of view.rows){
   if(r.state==='unavailable')continue;
   if(r.resetAt)events.push(r.resetAt);
   if(r.metric==='today_tokens')events.push((localDay(now)+1)*day-zone);
   events.push(r.sampledAt+6*minute+1,r.sampledAt+day+1);
 }
 return Math.min(...events.filter(x=>x>now));
}
const decimals=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:6});
function amount(r){
 if(r.state==='unavailable')return '—';
 if(r.metric==='unlimited')return r.state==='live'?'不限额':'—';
 const units={'%':'%',CNY:' 元',USD:' 美元',credits:' 积分',tokens:' tokens'};
 return decimals.format(r.value)+units[r.unit];
}
function label(r){
 const duration=r.minutes===null?'':r.minutes%1440===0?(r.minutes/1440)+' 天':r.minutes%60===0?(r.minutes/60)+' 小时':r.minutes+' 分钟';
 const origin=r.slot==='main'?'':r.product==='relay'?'通道 '+r.slot.slice(1):'分身 '+r.slot.slice(1);
 return [origin,names[r.family],duration,metrics[r.metric]].filter(Boolean).join(' · ');
}
module.exports={select,blank,primary,nextChange,amount,label,products,messages};
