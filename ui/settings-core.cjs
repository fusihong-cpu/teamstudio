'use strict';
// Kept byte-identical between the desktop renderer and the node host. The
// host always validates again and never accepts a renderer-supplied request URL.
const engines=Object.freeze({
 ollama:{name:'Ollama',origin:'http://127.0.0.1:11434'},
 lmstudio:{name:'LM Studio',origin:'http://127.0.0.1:1234'}
});
const labels=Object.freeze({
 unconfigured:'未登记本机模型',offline:'未连接本机服务',auth:'服务要求授权，本机接口尚未配置鉴权',
 rejected:'服务拒绝本次读取',invalid:'服务返回的协议或数据不匹配',
 empty:'没有可用的本地文本模型',missing:'目录中没有该模型',catalog:'已读取目录，请选择模型',
 unloaded:'模型可见，暂未加载',ready:'模型已加载，尚未做回复测试',
 tested:'固定短回复已核对',uncertain:'本次回复未能完整核实，未重试',
 changed:'设置已变更，旧结果已失效',busy:'此连接已有检查进行中',duplicate:'这一请求已经处理过',
 stale:'此检查已过期，请按需重新核对'
});
const fresh=()=>({version:1,workflow:{mode:'auto',policy:'review',retries:0,fallback:true},local:null});
const check=(ok,msg)=>{if(!ok)throw Error(msg||'设置字段不受支持。')};
const shape=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
function endpoint(origin){
 const match=typeof origin==='string'&&/^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{3,4})$/.exec(origin);
 check(match&&match[0]===origin&&Number(match[2])>=1024&&Number(match[2])<=65535,
       '仅支持本机 http://127.0.0.1:端口 或 http://[::1]:端口，不带路径、账号或查询。');
 return {host:match[1]==='[::1]'?'::1':match[1],family:match[1]==='[::1]'?6:4,port:Number(match[2])};
}
const privateText=s=>/(?:\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|pk-)|\b(?:bearer|authorization|password|cookie|token|secret|api[_ -]?key|session)\b|[0-9a-f]{24,}|[a-zA-Z0-9]{34,}|\d{10})/i.test(s);
function modelId(m){
 return typeof m==='string'&&m.length>0&&m.length<=140&&/^[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*){0,2}(?::[a-z0-9][a-z0-9_.-]*)?$/i.test(m)&&
  !/(?:\.\.|cloud|remote|hf\.co|ollama\.com|localhost|(?:^|\/)(?:user(s)?|home|windows|config|tmp)(?:\/|$))/i.test(m)&&!privateText(m);
}
function localConfig(raw){
 check(shape(raw,['engine','label','origin','model'])&&typeof raw.engine==='string'&&Object.hasOwn(engines,raw.engine));
 const {engine,label,origin,model}=raw;
 endpoint(origin);
 check(typeof label==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} ·()（）_.–-]{0,47}$/u.test(label)&&label===label.trim()&&!privateText(label),
   '连接名称请用 1–48 个字，不含账号、地址或密钥。');
 check(model===''||modelId(model),'请使用本机模型目录中的模型 ID。暂不接受云模型、路径、密钥或远端别名。');
 return {engine,label,origin,model};
}
function settings(raw){
 if(raw===undefined)return fresh();
 check(shape(raw,['version','workflow','local'])&&raw.version===1,'设置版本或内容不受支持，未自动重置。');
 const w=raw.workflow;
 check(shape(w,['mode','policy','retries','fallback'])&&['auto','sequence','parallel','review'].includes(w.mode)&&
   ['local','review'].includes(w.policy)&&[0,1,2].includes(w.retries)&&typeof w.fallback==='boolean','请核对推进方式、资料边界与未发送重试次数。');
 check(w.policy!=='local'||!['parallel','review'].includes(w.mode),'仅限本机时请选自动编排或顺序接力。');
 return {version:1,workflow:{mode:w.mode,policy:w.policy,retries:w.retries,fallback:w.fallback},
    local:raw.local===null?null:localConfig(raw.local)};
}
// A copy for other environments includes only policy defaults. A destination
// never receives a local label, provider, endpoint, model, test or grant.
function portable(raw){const {version,workflow}=settings(raw);return {version,workflow}}
function restore(raw,current){
 check(shape(raw,['version','workflow']),'只接受脱敏设置，不导入本机连接或许可。');
 return settings({...raw,local:settings(current).local});
}
module.exports={settings,portable,restore,endpoint,localConfig,modelId,engines,labels};
