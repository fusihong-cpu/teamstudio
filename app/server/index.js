'use strict';

// Local stdio server. Only saved teams may start fixed, allowlisted runners.
require('./storage-root.cjs').bootstrapPosixEnv();
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { name, version, display_name: title } = require('../manifest.json');
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const extension = 'io.modelcontextprotocol/ui';
const mimeType = 'text/html;profile=mcp-app';
const uri = 'ui://team-studio/editor.html';
const runtime = require('./team-runtime.js');
const view = { uri, mimeType, name: '团队工作室', description: '本机团队、节点和模型配置面板' };
const viewMeta = { ui: { resourceUri: uri } };
const appOnly = { ui: { visibility: ['app'] } };
const empty = { type: 'object', properties: {}, additionalProperties: false };
const readOnly = { readOnlyHint: true, openWorldHint: false };
const revisionSchema = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const open = {
  name: 'open_team_studio', title: '打开团队工作室',
  description: '打开非官方本地团队配置面板。不会派发任务、调用模型或读取账号凭据。',
  inputSchema: empty, annotations: readOnly, _meta: viewMeta
};
const load = {
  name: 'load_studio', title: '读取团队配置', description: '仅供面板读取本机配置。',
  inputSchema: empty, annotations: readOnly, _meta: appOnly
};
const save = {
  name: 'save_studio', title: '保存团队配置', description: '按版本保存配置，发现冲突时拒绝写入。',
  _meta: appOnly, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['revision', 'data'],
    properties: {
      revision: revisionSchema,
      data: {
        type: 'object', required: ['version', 'teams', 'nodes', 'active'],
        properties: {
          version: { const: 1 }, teams: { type: 'array' }, nodes: { type: 'array' },
          active: { type: 'string' }, workflowTemplates:{type:'array',maxItems:32},settings:{type:'object'}
        }
      }
    }
  }
};

const maxBytes = 1024 * 1024;
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const revision = n => Number.isSafeInteger(n) && n >= 0;
class Notice extends Error {}
const conflict = '配置版本已变化。请先保留当前修改，重新载入最新配置后再合并。';

// Only plain configuration belongs here. Reject common secret names and token formats.
const credentialName = /^(?:apiKey|secretKey|accessKey|privateKey|apiSecret|clientSecret|token|apiToken|refreshToken|accessToken|idToken|password|cookie|authorization|credentials?)$/i;
const credentialText = /(?:\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|ts[bj]_|cf[au]t_)[a-z0-9_-]{12,}|\bya29\.[\w.-]{12,}|\bBearer\s+\S{8,}|\beyJ[\w-]{8,}\.[\w-]{5,}\.[\w-]{5,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|secret|cookie|authorization)["']?\s*[:=]\s*["']?[^"\s&]{6,}|https?:\/\/[^\s/@]+:[^\s/@]+@)/i;
function validate(data) {
  if (!object(data) || data.version !== 1 || !Array.isArray(data.teams) ||
      !Array.isArray(data.nodes) || typeof data.active !== 'string')
    throw new Notice('配置格式不正确，请检查版本、团队、节点与当前选择。');
  if (Buffer.byteLength(JSON.stringify(data)) > maxBytes)
    throw new Notice('配置超过 1 MiB，请精简后重试。');
  if(Object.hasOwn(data,'workflowTemplates')){
    try{require('./workflow-core.cjs').templates(data.workflowTemplates)}
    catch{throw new Notice('工作流模板含无效分工、重复名称或不允许迁移的内容。')}
  }
  if(Object.hasOwn(data,'settings')){
    try{require('./settings-core.cjs').settings(data.settings)}
    catch{throw new Notice('未保存：请核对工作流设置、本机地址与模型 ID。')}
  }
  for (const t of data.teams) {
    if (!Array.isArray(t?.stages)) continue;
    for (const s of t.stages) {
      if (!Array.isArray(s?.roles)) continue;
      for (const r of s.roles) {
        if (/^muse-bot$/i.test(String(r?.model || '').trim()) && (!/^muse_web[1-7]$/.test(r?.node) || r.model !== 'muse-bot'))
          throw new Notice('Bot 接单仅支持 Muse 1 至 7，接入方式应为 muse-bot。');
      }
    }
  }
  const pending = [data];
  while (pending.length) {
    const item = pending.pop();
    for (const [key, value] of Object.entries(item)) {
      if ((credentialName.test(key.replace(/[-_ ]/g, '')) && !!value) ||
          credentialText.test(key) || (typeof value === 'string' && credentialText.test(value)))
        throw new Notice('配置中疑似含有密钥或登录信息。请移除敏感内容后再保存。');
      if (typeof value === 'number' && !Number.isFinite(value))
        throw new Notice('配置中的数字无法保存。');
      if (value && typeof value === 'object') pending.push(value);
    }
  }
}

function storage() {
  const root = require('./storage-root.cjs').resolveStorageRoot();
  if (!root || !path.isAbsolute(root)) throw new Notice('无法定位本机应用数据目录。');
  const dir = path.join(root, 'TeamStudioLocal');
  const file = path.join(dir, 'studio-v41.json');
  // Never follow a pre-existing junction or symlink into another directory.
  for (const dest of [dir, file]) {
    const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || !(dest === dir ? stat.isDirectory() : stat.isFile())))
      throw new Notice('配置存储路径异常，已停止访问。');
  }
  return { dir, file };
}

// A 4.0 client can read every field and drops new sections when saving.
// Before the first 4.1 commit, import ONLY its team editor vocabulary. The
// first commit forks the whole configuration atomically under the same lock.
// Afterwards there is one 4.1 authority and no writes to the older generation.
function legacy(data) {
  function take(v,names,child,next) {
    if(!object(v))throw new Notice('旧版配置无法读取，已保留原文件。');
    const out={};
    for(const k of Object.keys(v)){
      if(names.includes(k)){
        const value=v[k];
        if(k==='models'&&(!Array.isArray(value)||value.some(x=>typeof x!=='string'))||
           !['models','nodes'].includes(k)&&value!==null&&typeof value==='object')
          throw new Notice('旧版字段格式不正确，未导入。');
        out[k]=value;
      }
      if(k===child){
        if(!Array.isArray(v[k]))throw new Notice('旧版团队数据不完整，已保留原文件。');
        out[k]=v[k].map(next);
      }
    }
    return out;
  }
  const role=v=>take(v,['id','name','task','node','access','model','gate','dispatchNode','dispatchModel']);
  const stage=v=>take(v,['id','name'],'roles',role);
  const team=v=>take(v,['id','name','goal'],'stages',stage);
  const out=take(data,['version','nodes','active'],'teams',team);
  if(Array.isArray(out.nodes))out.nodes=out.nodes.map(v=>take(v,['id','name','note','models']));
  return out;
}
function read(file) {
  const dir=path.dirname(file),info=f=>fs.lstatSync(f,{throwIfNoEntry:false});
  const current=info(file),importing=!current;
  if(importing){
    if(info(path.join(dir,'studio-v41.first.json')))
      throw new Notice('新版主配置缺失，未回读旧版。请先核实本机配置。');
    file=path.join(dir,'studio.json');
  }else{
    require('./studio-lock').waitForPublisher(file);
  }
  const stat=info(file);
  if (!stat) return { revision: 0, data: null };
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)
    throw new Notice('配置存储路径异常，已停止访问。');
  if (stat.size > maxBytes + 128) throw new Notice('本机配置文件过大，请检查文件。');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!object(state) || !revision(state.revision) || state.revision < 1)
    throw new Notice('本机配置版本异常，已保留原文件。');
  const data=importing?legacy(state.data):state.data;
  validate(data);
  return { revision: state.revision, data };
}

function persist(args,fromPanel=false) {
  if (!revision(args.revision) || args.revision === Number.MAX_SAFE_INTEGER ||
      Object.keys(args).length !== 2 || !Object.hasOwn(args, 'data'))
    throw new Notice('保存需要有效的版本号与配置。');
  validate(args.data);
  const { dir, file } = storage();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const first = path.join(dir, 'studio-v41.first.json');
  let ticket, ownsTemp = false;
  try {
    // Separate desktop windows may run independent stdio server processes.
    ticket = require('./studio-lock').acquire(dir);
    const temp=ticket.temp;
    const old = read(file);
    if (args.revision !== old.revision) throw new Notice(conflict);
    // Older embedded views omit optional sections. Never erase settings or
    // saved patterns as a side effect of editing a team in another client.
    const data={...args.data};
    if(!fromPanel&&data.settings!==undefined){
      if(!old.data?.settings||!require('node:util').isDeepStrictEqual(
        data.settings,{...old.data.settings,local:null}))throw new Notice('连接与安全设置仅可在本机独立窗口修改。');
      delete data.settings;
    }
    for(const k of ['settings','workflowTemplates']){
      if(!Object.hasOwn(data,k)&&old.data&&Object.hasOwn(old.data,k))data[k]=old.data[k];
    }
    validate(data);
    if (old.revision && fs.existsSync(file) && !fs.lstatSync(first, { throwIfNoEntry: false }))
      fs.copyFileSync(file, first, fs.constants.COPYFILE_EXCL);
    const next = old.revision + 1;
    const payload = JSON.stringify({ revision: next, data });
    const fd = fs.openSync(temp, 'wx', 0o600);
    ownsTemp = true;
    try {
      fs.writeFileSync(fd, payload);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    require('./studio-lock').replaceSynced(temp, file, payload);
    ownsTemp = false;
    // Do not acknowledge the fork before a durable indication of this
    // generation exists. Even loss of its single first save must stop
    // rather than silently exposing an older and potentially looser policy.
    if(!fs.lstatSync(first,{throwIfNoEntry:false}))
      fs.copyFileSync(file,first,fs.constants.COPYFILE_EXCL);
    return { revision: next };
  } catch (e) {
    if (e.code === 'EEXIST') throw new Notice('另一窗口正在保存，或无法核实上次写入者。请保留修改，核实持有者后再载入。');
    throw e;
  } finally {
    try{if(ownsTemp)fs.unlinkSync(ticket.temp)}finally{ticket?.release()}
  }
}

const content = text => ({ content: [{ type: 'text', text }] });
const failure = text => ({ ...content(text), isError: true });
let initialized = false, supportsApps = false;
async function call(params, fromPanel = false) {
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!object(args)) return failure('工具参数需要是对象。');
  if (params.name === open.name && !Object.keys(args).length) {
    if (!supportsApps && !fromPanel) return content('此客户端未声明面板支持。使用 list_teams 查看团队，run_teams 提交指定团队的任务，team_status 取回结果。用户明确要求打开窗口时可调用 open_studio_window。');
    return { ...content('团队工作室已打开。选定岗位与模型后再提交任务。'), _meta: viewMeta };
  }
  try {
    // No stdio tool grants access to local service discovery. Only the
    // origin-checked standalone console can request the saved model check.
    if(params.name==='local_model_status'&&fromPanel){
      const {file,dir}=storage();
      const data=await require('./local-model').inspect(args,()=>read(file),dir);
      return {...content('已核对本机连接。'),structuredContent:data};
    }
    if(runtime.tools.find(t=>t.name===params.name)?._meta&&!supportsApps&&!fromPanel)return failure('需要从工作室面板交接。');
    if(process.env.TEAMSTUDIO_WORKER==='1'&&!fromPanel)return failure('受托执行期间禁止再次调用调度器。');
    if(runtime.tools.some(t=>t.name===params.name)){
      const data=await runtime.call(params.name,args,()=>read(storage().file),credentialText);
      return {...content(JSON.stringify(data)),structuredContent:data};
    }
    if (!supportsApps && !fromPanel) return failure('此操作仅在支持 MCP Apps 的工作室面板中提供。');
    if (params.name === load.name && !Object.keys(args).length){
      const state=read(storage().file);
      if(!fromPanel&&state.data?.settings)state.data.settings.local=null;
      return { ...content('已读取本机配置。'), structuredContent:state };
    }
    if (params.name === save.name)
      return { ...content('已保存到本机。'), structuredContent: persist(args,fromPanel) };
    return failure('请检查工具参数。');
  } catch (e) {
    return failure(e instanceof Notice || e instanceof runtime.PublicError ? e.message : '本机操作未完成，请检查任务、目录权限和配置。');
  }
}

function respond(id, body) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
}
async function handle(line) {
  let req;
  try { req = JSON.parse(line); }
  catch { return respond(null, { error: { code: -32700, message: '无效的 JSON。' } }); }
  if (!object(req) || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    if (object(req) && ('result' in req || 'error' in req)) return;
    return respond(null, { error: { code: -32600, message: '请求格式不正确。' } });
  }
  if (!Object.hasOwn(req, 'id')) return;
  if (typeof req.id !== 'string' && !Number.isSafeInteger(req.id))
    return respond(null, { error: { code: -32600, message: '请求标识无效。' } });
  const ok = result => respond(req.id, { result });
  const error = (code, message) => respond(req.id, { error: { code, message } });
  const params = req.params === undefined ? {} : req.params;
  if (!object(params)) return error(-32602, '请求参数无效。');
  if (req.method === 'ping') return ok({});
  if (req.method === 'initialize') {
    if (initialized) return error(-32600, '连接已初始化。');
    if (typeof params.protocolVersion !== 'string') return error(-32602, '请声明协议版本。');
    const requested = params.protocolVersion;
    const types = params.capabilities?.extensions?.[extension]?.mimeTypes;
    supportsApps = Array.isArray(types) && types.includes(mimeType);
    initialized = true;
    runtime.recordHost(params.clientInfo?.name, 'initialized', supportsApps);
    return ok({
      protocolVersion: versions.includes(requested) ? requested : versions[0],
      capabilities: { tools: {}, resources: {} }, serverInfo: { name, version, title }
    });
  }
  if (!initialized) return error(-32002, '请先初始化连接。');
  switch (req.method) {
    case 'tools/list':
      if(process.env.TEAMSTUDIO_WORKER==='1')return ok({tools:[]});
      runtime.recordHost(null,'tools/list',supportsApps);
      if (supportsApps) return ok({ tools: [open, load, save, ...runtime.tools] });
      return ok({ tools: [{ ...open, _meta: undefined }, ...runtime.tools.filter(t=>!t._meta)] });
    case 'tools/call':
      if (![open.name, load.name, save.name,...runtime.tools.map(t=>t.name)].includes(params.name)) return error(-32602, '未知工具。');
      return ok(await call(params));
    case 'resources/list': return ok({ resources: supportsApps ? [view] : [] });
    case 'resources/templates/list': return ok({ resourceTemplates: [] });
    case 'resources/read':
      if (!supportsApps || params.uri !== uri) return error(-32002, '未找到面板资源。');
      try {
        const text = fs.readFileSync(path.join(__dirname, 'studio.html'), 'utf8');
        return ok({ contents: [{ uri, mimeType, text, _meta: { ui: { prefersBorder: false } } }] });
      } catch { return error(-32603, '本地面板资源缺失或无法读取。'); }
    default: return error(-32601, '不支持该方法。');
  }
}
// Private to this process. Not added to the MCP tool list.
module.exports={call,credentialText,readStudio:()=>read(storage().file)};
if(require.main===module){
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', line=>handle(line).catch(()=>respond(null,{error:{code:-32603,message:'请求未完成'}})));
}
