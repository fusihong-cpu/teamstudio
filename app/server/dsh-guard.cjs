'use strict';
// Loaded in a disposable dsh process before any provider modules are imported.
// Keep the harness's own identity and credentials. Only the configured model's
// single authorized text request can pass. No second attempt, tool or redirect.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const target=process.env.TS_DSH_URL,model=process.env.TS_DSH_MODEL,hash=process.env.TS_DSH_HASH;
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const key=process.env.TEAMSTUDIO_DSH_KEY,host=new URL(target).hostname.toLowerCase();
const responses=target?.endsWith('/responses');
const maxOut=process.env.TS_DSH_MAX_TOKENS?Number(process.env.TS_DSH_MAX_TOKENS):256;
const maxBody=process.env.TS_DSH_MAX_BODY?Number(process.env.TS_DSH_MAX_BODY):65536;
const check=(v,code)=>{if(!v)reject(code)};
if(!Number.isInteger(maxOut)||maxOut<1||maxOut>16384||!Number.isInteger(maxBody)||maxBody<1024||maxBody>262144)throw Error('DSH boundary rejected');
let failure='DSH_PREFLIGHT',attempts=0,httpStatus=null,framesSeen=0;
function reject(code){if(code)failure=code;throw Error('DSH boundary rejected')}
// Write a bounded numeric checkpoint before entering fetch. On timeout or
// abrupt exit the parent can still distinguish local setup from a possible send.
// No URLs, provider messages, model text, headers or paths enter this channel.
const fd=fs.openSync(path.join(path.dirname(process.cwd()),'diagnostic.ndjson'),'wx',0o600);
function checkpoint(code){
 fs.writeSync(fd,JSON.stringify({code,attempts,httpStatus,frames:Math.min(65535,framesSeen)})+'\n');
 fs.fsyncSync(fd);
}
checkpoint('DSH_EXIT');
process.once('exit',()=>{try{fs.closeSync(fd)}catch{}});
let calls=0;
const fetchImpl=globalThis.fetch;
const out=path.join(path.dirname(process.cwd()),'proof.json');
function inputText(value){
 if(typeof value==='string')return value;
 check(Array.isArray(value)&&value.length===1&&['input_text','text'].includes(value[0]?.type)&&
  Object.keys(value[0]).every(k=>k==='type'||k==='text'));
 return value[0].text;
}
function approve(data){
 check(data.model===model&&data.stream===true&&(!data.tools||Array.isArray(data.tools)&&!data.tools.length)&&
  data.store!==true&&!data.functions&&!data.previous_response_id);
 const rows=responses?data.input:data.messages;
 check(Array.isArray(rows)&&rows.length===2&&rows[1]?.role==='user'&&sha(inputText(rows[1].content))===hash);
 const expected='You are an AI agent powered by DeepSeek Harness.\n\nOnly answer the supplied text task. No tools, files or external actions.';
 check(rows[0]?.role==='system'&&rows[0].content===expected);
 const fields=responses?['model','input','stream','prompt_cache_key','store','max_output_tokens']:
  ['model','messages','stream','stream_options','max_tokens','max_completion_tokens'];
 check(Object.keys(data).every(k=>fields.includes(k)));
 check(!data.prompt_cache_key||/^session-[a-f0-9-]{36}$/.test(data.prompt_cache_key));
 for(const item of rows)check(Object.keys(item).every(k=>['role','content'].includes(k)));

 const max=responses?data.max_output_tokens:data.max_tokens??data.max_completion_tokens;
 check(max===maxOut&&(!Object.hasOwn(data,'max_tokens')||!Object.hasOwn(data,'max_completion_tokens')));
 if(data.stream_options!=null)check(typeof data.stream_options==='object'&&
    Object.keys(data.stream_options).length===1&&typeof data.stream_options.include_usage==='boolean');
}
function validate(raw){
 // Reject reflected credentials before any response byte is delivered to
 // DSH's session recorder, including a key split across text fragments.
 check(!raw.includes(key),'DSH_REDACTED');
 const frames=raw.split(/\r?\n\r?\n/).map(frame=>frame.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trim()).join('\n')).filter(Boolean);
 check(frames.length>0,'DSH_SSE_INCOMPLETE');
 let text='',done=false,end=false,details,id,identified=false;
 for(const frame of frames){
  framesSeen++;
  check(!end);
  if(frame==='[DONE]'){check(done);end=true;continue}
  let row;try{row=JSON.parse(frame)}catch{reject('DSH_SSE_INCOMPLETE')}
  check(!JSON.stringify(row).includes(key),'DSH_REDACTED');
  check(row.error==null&&row.refusal==null);
  check(row.incomplete_details==null,'DSH_SSE_INCOMPLETE');
  if(responses){
   const item=row.response;
   if(item?.model!=null){check(item.model===model,'DSH_MODEL_MISMATCH');identified=true}
   if(item?.id){check(!id||id===item.id);id=item.id}
   check(typeof row.type==='string'&&row.type.startsWith('response.'));
   if(row.item)check(['message','reasoning'].includes(row.item.type)&&(!row.item.role||row.item.role==='assistant'));
   if(row.type==='response.output_text.delta'){check(typeof row.delta==='string');text+=row.delta}
   if(row.type==='response.completed'){
    check(item?.status==='completed'&&item.incomplete_details==null,'DSH_SSE_INCOMPLETE');
    check(!done&&item.error==null&&Array.isArray(item.output));
    check(item.output.every(o=>o.type==='reasoning'||o.type==='message'&&o.role==='assistant'&&
       (!o.status||o.status==='completed')&&Array.isArray(o.content)&&o.content.every(x=>x.type==='output_text'&&typeof x.text==='string')));
    const reply=item.output.filter(o=>o.type==='message').flatMap(o=>o.content).map(x=>x.text).join('');
    check(reply===text&&(!Object.hasOwn(item,'output_text')||item.output_text===text));
    check(require('./relay.js').completedText(item,true)===text);
    done=true;details=item.usage;
   }else check(!done&&!/error|failed|incomplete|refusal|tool_call|function_call/.test(row.type));
  }else{
   check(Array.isArray(row.choices)&&row.choices.length<=1&&(!row.status||row.status==='completed'));
   if(row.model!=null){check(row.model===model,'DSH_MODEL_MISMATCH');identified=true}
   if(row.id){check(!id||id===row.id);id=row.id}
   if(row.usage)details=row.usage;
   if(!row.choices.length)continue;
   const c=row.choices[0],d=c.delta;
   check(!done&&c.index===0&&d&&c.error==null&&d.error==null&&d.refusal==null&&
      (d.tool_calls==null||Array.isArray(d.tool_calls)&&d.tool_calls.length===0)&&
      d.function_call==null&&(d.role==null||d.role==='assistant'));
   if(d.content!=null){check(typeof d.content==='string');text+=d.content}
   if(c.finish_reason!=null){check(c.finish_reason==='stop',c.finish_reason==='length'?'DSH_SSE_INCOMPLETE':'DSH_SSE_INVALID');done=true}
  }
 }
 check(done&&(responses||end)&&text.trim(),'DSH_SSE_INCOMPLETE');
 check(identified,'DSH_MODEL_MISMATCH');
 check(text.length<=32000&&calls===1&&!text.includes('\0'));
 check(!text.includes(key)&&!text.toLowerCase().includes(host),'DSH_REDACTED');
 const usage={};
 for(const field of ['input_tokens','output_tokens','prompt_tokens','completion_tokens','total_tokens']){
  if(Number.isSafeInteger(details?.[field])&&details[field]>=0)usage[field]=details[field];
 }
 return {ok:true,calls,model,textHash:sha(text),usage};
}
globalThis.fetch=async(input,init)=>{
 if(++calls!==1)reject();
 try{
  checkpoint('DSH_PREFLIGHT');
  const req=new Request(input,init);
  check(req.url===target&&req.method==='POST'&&req.headers.get('authorization')==='Bearer '+key);
  const body=await req.clone().text();
  check(body.length<=maxBody&&!body.includes(key));
  approve(JSON.parse(body));
  attempts=1;failure='DSH_NETWORK_UNKNOWN';
  checkpoint(failure);
  // Observe 3xx as a rejection without sending the request to its Location.
  const res=await fetchImpl(req,{redirect:'manual'});
  httpStatus=res.status;
  if(!res.ok){failure='DSH_HTTP_STATUS';try{await res.body?.cancel()}catch{}reject()}
  failure='DSH_SSE_INCOMPLETE';
  checkpoint(failure);
  check(res.body&&/^text\/event-stream(?:;|$)/i.test(res.headers.get('content-type')||''),'DSH_SSE_INVALID');
  const chunks=[];let size=0;
  // A streaming client can stop reading at [DONE]. Validate the entire bounded
  // HTTP response first, including duplicate terminals and any trailing events.
  for await(const chunk of res.body){size+=chunk.byteLength;check(size<=4194304,'DSH_SSE_INVALID');chunks.push(chunk)}
  const raw=Buffer.concat(chunks);
  failure='DSH_SSE_INVALID';
  const report=validate(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  failure='DSH_EXIT';
  checkpoint(failure);
  fs.writeFileSync(out,JSON.stringify(report),{flag:'wx',mode:0o600});
  return new Response(raw,{status:res.status,headers:{'content-type':'text/event-stream'}});
 }catch{
  try{checkpoint(failure)}catch{}
  throw Error('DSH boundary rejected');
 }
};
