'use strict';
// Private Google Drive cloud inbox for Muse 1-7 power-off order intake and
// receipt/artifact collection. Never writes without an exclusive local intent,
// never retries an uncertain upload, and always verifies single-owner private metadata.
const fs = require('node:fs');
const p = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const util = require('node:util');
const { createInterface } = require('node:readline');
const { randomUUID, createHash } = require('node:crypto');
const artifact = require('./cloud-artifact');
const policy = require('./approval-policy.cjs');

class DriveQueueError extends Error {}
const ensure = (ok, msg) => { if (!ok) throw new DriveQueueError(msg); };
function checkPolicy(action, meta = {}) {
  const verdict = policy.decision(action, meta);
  ensure(verdict?.decision === 'allow', verdict?.reason || 'Drive 操作未通过 TeamStudio 自动审批策略。');
}
const sha256 = v => createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DOC_MIME = 'application/vnd.google-apps.document';
const ROOT_NAME = 'TeamStudio-Cloud-Inbox';
const ID_RE = /^[A-Za-z0-9_-]{12,150}$/;

function owns(email, binding) {
  return typeof email === 'string' && sha256(binding.salt + email.trim().toLowerCase()) === binding.digest;
}

function escapeQuery(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function publishExclusive(file, obj) {
  const tmp = file + '.' + randomUUID() + '.draft';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(obj)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  try { fs.linkSync(tmp, file); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}

function readRegularJson(file, optional = false) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st && optional) return null;
  ensure(st && st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size < 512000, '本地队列记录异常。');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function openCodexClient({ cwd = os.tmpdir(), signal, driveSlot = 2 } = {}) {
  const binding = require('./google-account').binding(driveSlot);
  const { exe, env } = require('./runners').codexDrive();
  ensure(fs.existsSync(exe) && p.isAbsolute(cwd), '本机 Codex Drive 连接器不可用。');
  signal?.throwIfAborted();
  const host = cp.spawn(exe, [
    'app-server', '--stdio',
    '-c', 'mcp_servers.node_repl.enabled=false',
    '-c', 'mcp_servers.drivemcp.enabled=false',
    '-c', 'mcp_servers.rea.enabled=false'
  ], { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let closed = false, seq = 0;
  const send = packet => host.stdin.write(JSON.stringify(packet) + '\n');
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    for (const [, fn] of pending) fn(null);
    pending.clear();
    try { host.stdin.end(); } catch {}
    const t = setTimeout(() => { if (host.exitCode == null) try { host.kill(); } catch {} }, 2400);
    t.unref();
    host.once('exit', () => clearTimeout(t));
  };
  signal?.addEventListener('abort', close, { once: true });
  host.stderr.resume();
  host.stdin.on('error', close);
  host.on('error', close);
  host.once('exit', close);
  const lines = createInterface({ input: host.stdout });
  lines.on('line', line => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.method) {
      if (m.id != null) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Interactive approval is unavailable' } });
      return;
    }
    const fn = pending.get(m.id);
    if (fn) { pending.delete(m.id); fn(m); }
  });
  const rpc = (method, params) => {
    signal?.throwIfAborted();
    ensure(!closed, 'Drive 队列连接已关闭。');
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new DriveQueueError('Drive 操作超时，请先对账原记录，禁止重发。'));
      }, 45000);
      pending.set(id, m => {
        clearTimeout(timer);
        if (!m || m.error) reject(new DriveQueueError('Codex Drive 请求失败或需要重新授权。'));
        else resolve(m.result);
      });
      send({ jsonrpc: '2.0', id, method, params });
    });
  };
  try {
    await rpc('initialize', { clientInfo: { name: 'team_studio_drive_queue', version: '4.2.12' } });
    send({ jsonrpc: '2.0', method: 'initialized' });
    const { thread } = await rpc('thread/start', { cwd, approvalPolicy: 'on-request', sandbox: 'read-only', ephemeral: true });
    const { data } = await rpc('mcpServerStatus/list', { threadId: thread.id, serverName: 'codex_apps', detail: 'toolsAndAuthOnly' });
    const s = data.find(server => server.name === 'codex_apps');
    const search = s?.tools?.['google_drive.search'];
    const entries = search?._meta?.link_accounts;
    let linkId = '';
    if (Array.isArray(entries)) {
      const possible = entries.filter(a => owns(a?.profile_email, binding) && /^link_[a-zA-Z0-9_-]{6,120}$/.test(a.link_id));
      ensure(possible.length === 1, 'Codex 缺少指定 Drive 的唯一连接，已停止。');
      linkId = possible[0].link_id;
    } else {
      ensure(search && s?.tools?.['google_drive.get_profile'] && !search?.inputSchema?.properties?.link_id,
        'Codex 缺少指定 Drive 的唯一连接，已停止。');
      const prof = await rpc('mcpServer/tool/call', { threadId: thread.id, server: 'codex_apps', tool: 'google_drive.get_profile', arguments: {} });
      const sc = prof?.structuredContent || {};
      const email = sc.email || sc.emailAddress || sc.user?.emailAddress;
      ensure(prof?.isError !== true && owns(email, binding), 'Codex 的 Drive 连接账号与指定槽位不匹配，已停止。');
    }
    const callTool = async (name, args) => {
      const fullArgs = linkId ? { ...args, link_id: linkId } : { ...args };
      const out = await rpc('mcpServer/tool/call', { threadId: thread.id, server: 'codex_apps', tool: 'google_drive.' + name, arguments: fullArgs });
      ensure(out?.isError !== true && out?.structuredContent, 'Drive 工具调用失败：' + name);
      return out.structuredContent;
    };
    return { binding, callTool, close };
  } catch (e) {
    close();
    throw e;
  }
}

async function verifyOwnerMeta(client, fileId, expectedMime = null, minTimeMs = null) {
  ensure(ID_RE.test(fileId), '云端文件编号无效。');
  const m = await client.callTool('get_file_metadata', {
    fileId,
    fields: 'id,name,mimeType,shared,parents,permissions(type,role,emailAddress),createdTime,modifiedTime,trashed,size'
  });
  ensure(m.id === fileId && !m.trashed && m.shared === false, '云端文件已共享、被删除或编号不匹配，已停止。');
  if (expectedMime) ensure(m.mime_type === expectedMime || m.mimeType === expectedMime, '云端文件类型不符。');
  const perms = m.permissions;
  ensure(Array.isArray(perms) && perms.length === 1 && perms[0].type === 'user' && perms[0].role === 'owner' &&
    owns(perms[0].emailAddress, client.binding), '云端文件所有者或权限不是仅本人私有，已停止。');
  if (minTimeMs !== null) {
    const modMs = Date.parse(m.modified_time || m.modifiedTime);
    ensure(Number.isFinite(modMs) && modMs >= minTimeMs, '云端文件早于本次派单时间，已拒绝旧件。');
  }
  return m;
}

function hasMore(page) {
  return !!(page.next_page_token || page.nextPageToken || page.has_more || page.hasMore);
}
function searchHit(page, name, observed = null) {
  const hits = page?.results;
  ensure(Array.isArray(hits) && !hasMore(page) && hits.length <= 1,
    '无法确定云端条目唯一，请核对分页或重名项。');
  const hit = hits[0];
  ensure((!observed || hit?.id === observed.id) &&
    (!hits.length || hit && ID_RE.test(hit.id) && !hit.trashed && (hit.name || hit.title) === name),
    '目录列表与精确查询不一致，请重新核对。');
  return hit || null;
}
async function findChild(client, name, parentId, mime = null) {
  let listed;
  try {
    listed = await client.callTool('list_folder', {
      url: 'https://drive.google.com/drive/folders/' + parentId,
      top_k: 100
    });
  } catch { /* Some clients expose only exact search. */ }
  const files = listed?.files || listed?.results || listed?.items;
  let observed = null;
  if (Array.isArray(files)) {
    const hits = files.filter(f => f && !f.trashed && (f.title || f.name) === name && (!mime || (f.mime_type || f.mimeType) === mime));
    ensure(hits.length <= 1, '云端目录存在重名项，已停止。');
    observed = hits[0] || null;
    if (files.length < 100 && !hasMore(listed)) return observed;
  }
  let q = `name = '${escapeQuery(name)}' and trashed = false and '${escapeQuery(parentId)}' in parents`;
  if (mime) q += ` and mimeType = '${escapeQuery(mime)}'`;
  const data = await client.callTool('search', { special_filter_query_str: q, topn: 5 });
  return searchHit(data, name, observed);
}

async function findRootFolder(client, name) {
  const q = `name = '${escapeQuery(name)}' and trashed = false and mimeType = '${FOLDER_MIME}' and 'root' in parents`;
  const data = await client.callTool('search', { special_filter_query_str: q, topn: 5 });
  return searchHit(data, name);
}

// Cancellation can be published by another host between monitor ticks.
function beforeWrite({ signal, check }) {
  check?.();
  signal?.throwIfAborted();
}

async function ensureFolder(client, name, parentId, control) {
  const lookup = () => parentId === 'root' ? findRootFolder(client, name) : findChild(client, name, parentId, FOLDER_MIME);
  const verified = async id => {
    await boundMeta(client, {id, name, parent:parentId, mime:FOLDER_MIME});
    return id;
  };
  const existing = await lookup();
  if (existing) return verified(existing.id);

  // Other slots may have missed the same folder. Recheck once our ticket wins.
  return require('./jobs').withDriveFolder(parentId, name, control.signal, async () => {
    const found = await lookup();
    if (found) return verified(found.id);
    beforeWrite(control);
    const created = await client.callTool('create_folder', {
      name,
      ...(parentId === 'root' ? {} : { parent_folder: parentId })
    });
    const id = created.id || created.folder?.id || created.file?.id;
    ensure(ID_RE.test(id), '创建云端队列目录失败。');
    ensure((await lookup())?.id === id, '未能唯一确认新建队列目录，已停止。');
    return verified(id);
  });
}

async function ensureFolders(client, slot, control = {}) {
  ensure(Number.isInteger(slot) && slot >= 1 && slot <= 7, 'Muse 槽位必须为 1 到 7。');
  const rootId = await ensureFolder(client, ROOT_NAME, 'root', control);
  const slotId = await ensureFolder(client, 'muse-' + slot, rootId, control);
  const pendingId = await ensureFolder(client, 'pending', slotId, control);
  const doneId = await ensureFolder(client, 'done', slotId, control);
  return { rootId, slotId, pendingId, doneId };
}

function buildOrderPacket(order, role, artifactSpec = null) {
  artifactSpec = artifact.normalizeSpec(artifactSpec || role?.artifactSpec || order?.artifactSpec || null);
  const packet = {
    protocol: 'TSM-CLOUD-1',
    job: order.id,
    slot: role.slot,
    ref: role.ref,
    created: order.created,
    orderChecksum: order.checksum,
    task: order.task,
    role: { name: role.name, task: role.task },
    ...(artifactSpec ? { artifactSpec } : {}),
    limit: order.limit
  };
  return { ...packet, digest: sha256(packet) };
}

function verifyOrderPacket(parsed, expectedPacket, errMsg) {
  ensure(parsed && typeof parsed === 'object' && !Array.isArray(parsed), errMsg);
  const { digest: remoteDigest, ...remoteBody } = parsed;
  const { digest: expectedDigest, ...expectedBody } = expectedPacket;
  ensure(typeof remoteDigest === 'string' && remoteDigest === expectedDigest, errMsg);
  const expectedPlain = JSON.parse(JSON.stringify(expectedBody));
  ensure(sha256(remoteBody) === expectedDigest && util.isDeepStrictEqual(remoteBody, expectedPlain), errMsg);
}

async function readRemoteContent(client, fileId, meta) {
  const mime = meta.mime_type || meta.mimeType;
  if (mime === DOC_MIME) {
    const doc = await client.callTool('get_document_text', { document_id: fileId });
    ensure(doc?.documentId === fileId && Array.isArray(doc.paragraphs), '云端回执文档内容异常。');
    return Buffer.from(doc.paragraphs.map(e => e?.text || '').join('\n'), 'utf8');
  }
  const fetched = await client.callTool('fetch', {
    url: 'https://drive.google.com/file/d/' + fileId + '/view',
    download_raw_file: true,
    include_base64: true
  });
  if (typeof fetched.b64_string === 'string' && fetched.b64_string.length > 0) return Buffer.from(fetched.b64_string, 'base64');
  if (fetched.is_empty === true) return Buffer.alloc(0);
  if (typeof fetched.base64_content === 'string') return Buffer.from(fetched.base64_content, 'base64');
  if (typeof fetched.content_base64 === 'string') return Buffer.from(fetched.content_base64, 'base64');
  if (typeof fetched.content === 'string') return Buffer.from(fetched.content, 'utf8');
  if (typeof fetched.text === 'string') return Buffer.from(fetched.text, 'utf8');
  throw new DriveQueueError('无法读取 Drive 文件原始字节。');
}

// Both representations are supported. Two candidates never constitute one receipt.
async function uniquePacket(client,stem,folder){
  const json=await findChild(client,stem+'.json',folder);
  const doc=await findChild(client,stem,folder,DOC_MIME);
  ensure(!(json&&doc),'同一工单同时存在文档和 JSON，请核对唯一原件。');
  const hit=json||doc;
  return hit?{id:hit.id,name:json?stem+'.json':stem,parent:folder,mime:doc?DOC_MIME:null}:null;
}

async function boundMeta(client,entry,minTimeMs){
  const m=await verifyOwnerMeta(client,entry.id,entry.mime,minTimeMs);
  const type=m.mime_type||m.mimeType;
  ensure(type && (entry.mime===FOLDER_MIME || type!==FOLDER_MIME) &&
    (m.name||m.title)===entry.name &&
    (m.parents===undefined || Array.isArray(m.parents)&&m.parents.length===1&&(entry.parent==='root' || m.parents[0]===entry.parent)),
    '云端文件名、类型或所在目录与工单不符。');
  return m;
}

function sameVersion(meta,after){
  ensure((after.modified_time||after.modifiedTime)===(meta.modified_time||meta.modifiedTime) &&
    (after.mime_type||after.mimeType)===(meta.mime_type||meta.mimeType) &&
    after.size===meta.size,'云端原件在读取期间已变化，请重新核对。');
}
async function boundRead(client,entry,minTimeMs){
  const meta=await boundMeta(client,entry,minTimeMs);
  const bytes=await readRemoteContent(client,entry.id,meta);
  sameVersion(meta,await boundMeta(client,entry,minTimeMs));
  return {bytes,meta};
}

function localOrder(folder,order,role,spec,driveSlot){
  if(!folder)return null;
  const packet=buildOrderPacket(order,role,spec);
  const matches=r=>r.job===order.id&&r.slot===role.slot&&r.ref===role.ref&&r.digest===packet.digest;
  const intent=readRegularJson(p.join(folder,role.slot+'.drive-enqueue.intent.json'),true);
  if(intent){
    ensure(matches(intent)&&intent.driveSlot===driveSlot&&intent.order&&intent.role&&
      intent.fileName==='TSQ-'+order.id+'.json' &&
      buildOrderPacket(intent.order,intent.role,intent.artifactSpec).digest===packet.digest &&
      util.isDeepStrictEqual(artifact.normalizeSpec(intent.artifactSpec),packet.artifactSpec||null) &&
      util.isDeepStrictEqual(artifact.normalizeSpec(intent.role.artifactSpec),artifact.normalizeSpec(role.artifactSpec)) &&
      util.isDeepStrictEqual(artifact.normalizeSpec(intent.order.artifactSpec),artifact.normalizeSpec(order.artifactSpec)),
      '本地入队意图、槽位或附件要求与原单不符。');
  }
  const record=readRegularJson(p.join(folder,role.slot+'.drive-enqueued.json'),true);
  if(record)ensure(matches(record)&&ID_RE.test(record.remoteFileId),'本地入队记录与原单不符。');
  return record;
}

const placeholder=text=>text.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/g,'')==='实际结果、验证方法、文件名和必要的摘要';
function validReceipt(r,order,role,pattern){
  return r && typeof r==='object' && !Array.isArray(r) && r.job===order.id && r.slot===role.slot && r.ref===role.ref &&
    typeof r.text==='string' && r.text.trim() && r.text.length<=order.limit && !r.text.includes('\0') &&
    !placeholder(r.text) && !pattern?.test(r.text);
}

// Confirm both sides on the same read-only connection, even with a local
// enqueue record. Do not require pending if the worker has consumed it.
async function inspectQueue(client,folders,packet,order,role,pattern,pendingId,receiptId,requirePending=true){
  const minTimeMs=Date.parse(order.created)-120000;
  const done=await uniquePacket(client,'TSR-'+order.id,folders.doneId);
  const pending=requirePending && folders.pendingId ? await uniquePacket(client,'TSQ-'+order.id,folders.pendingId) : null;
  if(pending){
    ensure(!pendingId||pending.id===pendingId,'队列原单已被替换，请核对原件。');
    const {bytes}=await boundRead(client,pending,minTimeMs);
    let actual;
    try{actual=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'').trim())}
    catch{throw new DriveQueueError('远端队列中的原单无法解析，已暂停，禁止补发。')}
    verifyOrderPacket(actual,packet,'远端队列中的原单内容与本地封存原单不一致，已暂停，禁止补发。');
  }
  if(!done)return {pending};
  ensure(!receiptId||receiptId===done.id,'云端回执已被替换，请核对原件。');
  const {bytes,meta}=await boundRead(client,done,minTimeMs);
  let receipt;
  try{receipt=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'').trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,''))}
  catch{throw new DriveQueueError('云端回执 JSON 格式无效。')}
  ensure(validReceipt(receipt,order,role,pattern),'云端回执内容与本地封存原单不一致，已暂停。');
  return {pending,done,meta,receipt};
}
async function enqueue({ order, role, folder, artifactSpec = null, driveSlot = 2, signal, check, client: injectedClient = null }) {
  ensure(order?.id && order?.checksum && role?.ref && Number.isInteger(role.slot), '工单参数不完整。');
  artifactSpec = artifact.normalizeSpec(artifactSpec || role?.artifactSpec || order?.artifactSpec || null);
  const intentFile = p.join(folder, role.slot + '.drive-enqueue.intent.json');
  const doneFile = p.join(folder, role.slot + '.drive-enqueued.json');
  if (fs.existsSync(doneFile)) return { ...localOrder(folder,order,role,artifactSpec,driveSlot), alreadyEnqueued:true };
  ensure(!fs.existsSync(intentFile), '已有待对账的 Drive 入队意图，禁止重复入队。');
  checkPolicy('drive.private.enqueue');

  const packet = buildOrderPacket(order, role, artifactSpec);
  const fileName = 'TSQ-' + order.id + '.json';
  const docTitle = 'TSQ-' + order.id;
  // Durable, fsynced recovery basis BEFORE any remote call. If the remote may have
  // received the order but the local state never landed, recovery reconciles this
  // original order read-only and never uploads again.
  publishExclusive(intentFile, {
    version: 2, job: order.id, slot: role.slot, ref: role.ref, driveSlot, order: { ...order }, role: { ...role },
    artifactSpec, digest: packet.digest, fileName, at: new Date().toISOString()
  });
  const ownClient = !injectedClient;
  const client = injectedClient || await openCodexClient({ cwd: folder, signal, driveSlot });
  try {
    const control = { signal, check };
    const folders = await ensureFolders(client, role.slot, control);
    const existingPendingDoc = await findChild(client, docTitle, folders.pendingId, DOC_MIME);
    const existingPendingJson = await findChild(client, fileName, folders.pendingId);
    const existingDoneJson = await findChild(client, 'TSR-' + order.id + '.json', folders.doneId);
    const existingDoneDoc = await findChild(client, 'TSR-' + order.id, folders.doneId, DOC_MIME);
    ensure(!existingPendingDoc && !existingPendingJson && !existingDoneJson && !existingDoneDoc, '云端队列中已存在同一工单，禁止重复发送。');

    const draftTitle = '.draft-' + order.id + '-' + randomUUID().slice(0, 8);
    beforeWrite(control);
    const created = await client.callTool('create_file', {
      title: draftTitle,
      mime_type: DOC_MIME,
      parent_folder_id: folders.pendingId
    });
    const draftId = created.id || created.documentId || created.document_id || created.file_id || created.file?.id ||
      (typeof created.url === 'string' ? (/\/d\/([A-Za-z0-9_-]{12,150})/.exec(created.url)?.[1] || '') : '');
    ensure(ID_RE.test(draftId), '云端入队暂存文档创建失败。');
    let uploadedId;
    try {
      await verifyOwnerMeta(client, draftId, DOC_MIME);
      const payloadText = JSON.stringify(packet, null, 2);
      beforeWrite(control);
      await client.callTool('batch_update_document', {
        document_id: draftId,
        requests: [{ insertText: { location: { index: 1 }, text: payloadText } }]
      });
      const exported = await client.callTool('fetch', {
        url: 'https://docs.google.com/document/d/' + draftId + '/edit',
        download_raw_file: true,
        raw_export_mime_type: 'text/plain',
        include_base64: false
      });
      ensure(exported?.file_uri && typeof exported.file_uri === 'object', '云端入队连接器引用获取失败。');
      beforeWrite(control);
      const up = await client.callTool('upload_file', {
        file_uri: exported.file_uri,
        parent_folder_id: folders.pendingId,
        file_name: fileName,
        mime_type: 'application/json'
      });
      uploadedId = up.id || up.file?.id ||
        (typeof up.url === 'string' ? (/\/d\/([A-Za-z0-9_-]{12,150})/.exec(up.url)?.[1] || '') : '');
    } finally {
      try { await client.callTool('trash_file', { url: 'https://docs.google.com/document/d/' + draftId + '/edit' }); } catch {}
    }
    ensure(ID_RE.test(uploadedId), '云端入队未返回文件编号，请先对账。');
    const uploaded = await uniquePacket(client,docTitle,folders.pendingId);
    ensure(uploaded?.id===uploadedId,'未能唯一确认原单的云端位置，已暂停，禁止补发。');
    const {bytes:readBuf} = await boundRead(client,{...uploaded,mime:'application/json'},Date.parse(order.created)-120000);
    let parsed;
    try { parsed = JSON.parse(readBuf.toString('utf8').replace(/^\uFEFF/, '').trim()); }
    catch { throw new DriveQueueError('云端入队文件回读解析失败。'); }
    verifyOrderPacket(parsed, packet, '云端入队文件内容回读与本地封存原单不一致，已暂停，禁止补发。');
    const record = { job: order.id, slot: role.slot, ref: role.ref, remoteFileId: uploadedId, folders, digest: packet.digest, at: new Date().toISOString() };
    publishExclusive(doneFile, record);
    return record;
  } finally {
    if (ownClient) client.close();
  }
}

// Read-only: never creates folders or files and never uploads. Reports whether the
// original order is already visible remotely (pending or done) or is still unknown.
async function locateFolders(client, slot, { requirePending = true } = {}) {
  const root = await findRootFolder(client, ROOT_NAME);
  if (!root) return null;
  await boundMeta(client, {id:root.id, name:ROOT_NAME, parent:'root', mime:FOLDER_MIME});
  const find = async (name, parent) => {
    const hit = await findChild(client, name, parent, FOLDER_MIME);
    if (!hit) return null;
    await boundMeta(client, {id:hit.id, name, parent, mime:FOLDER_MIME});
    return hit.id;
  };
  const slotId = await find('muse-' + slot, root.id);
  if (!slotId) return null;
  const pendingId = requirePending ? await find('pending', slotId) : null;
  const doneId = await find('done', slotId);
  if ((requirePending && !pendingId) || !doneId) return null;
  return { rootId: root.id, slotId, pendingId, doneId };
}

async function reconcile({ order, role, folder = null, expectedDigest = '', artifactSpec = null, driveSlot = 2, signal, client: injectedClient = null }) {
  ensure(order?.id && order?.created && role?.ref && Number.isInteger(role.slot), '工单参数不完整。');
  checkPolicy('drive.private.verify');
  const spec = artifact.normalizeSpec(artifactSpec || role?.artifactSpec || order?.artifactSpec || null);
  const expectedPacket = buildOrderPacket(order, role, spec);
  const computedDigest = expectedPacket.digest;
  if (expectedDigest) {
    ensure(expectedDigest === computedDigest, '本地派单意图摘要与工单内容不符，已暂停，禁止补发。');
  }
  const record = localOrder(folder,order,role,spec,driveSlot);
  const ownClient = !injectedClient;
  const client = injectedClient || await openCodexClient({ cwd: folder || os.tmpdir(), signal, driveSlot });
  try {
    const folders = await locateFolders(client, role.slot);
    if (!folders) return { state: 'uncertain', reason: 'queue-folder-missing' };
    const {done,pending} = await inspectQueue(client,folders,expectedPacket,order,role,null,record?.remoteFileId);
    if (!done && !pending) return {state:'uncertain',reason:'remote-not-observed'};
    return {state:done?'done':'pending',remoteFileId:(done||pending).id,folders,reconciled:true};
  } finally {
    if (ownClient) client.close();
  }
}

async function poll({ order, role, folder, pattern, artifactSpec = null, driveSlot = 2, signal, client: injectedClient = null,
  deferArtifact = false, expectedPendingId, expectedReceiptId, requirePending = true }) {
  ensure(order?.id && order?.checksum && role?.ref && Number.isInteger(role.slot), '工单参数不完整。');
  checkPolicy('drive.private.poll');
  const spec = artifact.normalizeSpec(artifactSpec || role?.artifactSpec || order?.artifactSpec || null);
  const packet = buildOrderPacket(order,role,spec);
  const record = localOrder(folder,order,role,spec,driveSlot);
  ensure(!expectedPendingId || !record || record.remoteFileId===expectedPendingId,
    '本地入队文件与交单确认不一致，已暂停收件。');
  const minTimeMs = Date.parse(order.created) - 120000;
  const ownClient = !injectedClient;
  const client = injectedClient || await openCodexClient({ cwd: folder, signal, driveSlot });
  try {
    const folders = await locateFolders(client, role.slot, { requirePending });
    if (!folders) return { found: false };
    const {done:hit,meta,receipt:r} = await inspectQueue(client,folders,packet,order,role,pattern,
      expectedPendingId || record?.remoteFileId, expectedReceiptId, requirePending);
    if (!hit) return {found:false};
    checkPolicy('drive.private.verify');
    const cleanText = r.text.trim();

    let savedArtifact = null;
    let stagedArtifact = null;
    if (spec?.required) ensure(r.artifact && typeof r.artifact === 'object' && !Array.isArray(r.artifact), '本单指定必交附件，但云端回执缺件，已拦住。');
    // A second receipt or a different owner may surface during a file download.
    // Confirm the same unique source before publishing any local result.
    const confirmReceipt=async()=>{
      const current=await uniquePacket(client,'TSR-'+order.id,folders.doneId);
      ensure(current?.id===hit.id && current.name===hit.name,'收件期间云端回执已变化，请核对原件。');
      sameVersion(meta,await boundMeta(client,current,minTimeMs));
    };
    if (r.artifact !== undefined && r.artifact !== null) {
      ensure(typeof r.artifact === 'object' && !Array.isArray(r.artifact), '云端回执附件声明格式无效。');
      if (r.artifact.job !== undefined) ensure(r.artifact.job === order.id, '拒绝跨单附件：附件声明的工单编号不符。');
      if (r.artifact.slot !== undefined) ensure(r.artifact.slot === role.slot, '拒绝跨单附件：附件声明的岗位不符。');
      if (r.artifact.ref !== undefined) ensure(r.artifact.ref === role.ref, '拒绝跨单附件：附件声明的环境标识不符。');
      ensure(typeof r.artifact.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.artifact.sha256), '云端回执附件缺少合法 SHA-256 摘要，已拒绝。');
      ensure(Number.isSafeInteger(r.artifact.bytes) && r.artifact.bytes > 0, '云端回执附件缺少合法字节数声明，已拒绝。');
      const aName = r.artifact.filename;
      if (spec?.filename) ensure(aName === spec.filename, '拒绝错件：附件文件名与工单要求不一致。');
      if (spec?.format) ensure(!r.artifact.format || r.artifact.format === 'auto' || r.artifact.format === spec.format, '拒绝错件：附件格式与工单要求不一致。');
      ensure(typeof aName === 'string' && /^[a-zA-Z0-9_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff._-]{0,120}$/.test(aName), '云端附件文件名不安全。');
      ensure(!/^(?:nul|aux|con|prn|lpt\d|com\d)(?:\.|$)/i.test(aName), '云端附件文件名不安全。');
      // Only this order's own names are accepted: done/TSD-<job>/<file> or done/TSA-<job>-<file>.
      // A bare <file> in done/ could belong to another order and is never matched.
      const locate=async()=>{
        const subDir = await findChild(client, 'TSD-' + order.id, folders.doneId, FOLDER_MIME);
        let subHit = null;
        if (subDir) {
          await boundMeta(client,{id:subDir.id,name:'TSD-'+order.id,parent:folders.doneId,mime:FOLDER_MIME},minTimeMs);
          subHit = await findChild(client, aName, subDir.id);
        }
        const flatHit = await findChild(client, 'TSA-' + order.id + '-' + aName, folders.doneId);
        ensure(!(subHit && flatHit), '本单在云端存在多份同名附件，已拒绝。');
        const artHit = subHit || flatHit;
        ensure(artHit, '未在 Drive done 目录找到本单专属附件（仅接受 TSD-<job>/<file> 或 TSA-<job>-<file>）。');
        return {id:artHit.id,name:subHit?aName:'TSA-'+order.id+'-'+aName,parent:subHit?subDir.id:folders.doneId};
      };
      const entry=await locate();
      const {bytes:artBytes,meta:artMeta}=await boundRead(client,entry,minTimeMs);
      ensure(util.isDeepStrictEqual(entry,await locate()),'下载期间云端附件已变化，请核对原件。');
      await confirmReceipt();
      sameVersion(artMeta,await boundMeta(client,entry,minTimeMs));
      ensure(artBytes.length === r.artifact.bytes, '拒绝错件：云端附件字节数与回执声明不一致。');
      ensure(sha256(artBytes) === r.artifact.sha256.toLowerCase(), '拒绝错件：云端附件 SHA-256 与回执声明不一致。');
      const declaredFmt = spec?.format || r.artifact.format;
      const effectiveArtFmt = declaredFmt && declaredFmt !== 'auto' ? declaredFmt : (/\.tsv$/i.test(aName) ? 'tsv' : 'other');
      if (effectiveArtFmt === 'tsv') artifact.inspectTsv(artBytes, spec || {}, r.artifact);
      const stageDir = fs.mkdtempSync(p.join(folder, '.incoming-'));
      const localCopy = p.join(stageDir, aName);
      const expectedSha = r.artifact.sha256.toLowerCase();
      const expectedBytes = r.artifact.bytes;
      const format = spec?.format || r.artifact.format || 'auto';
      try {
        fs.writeFileSync(localCopy, artBytes, { flag: 'wx', mode: 0o600 });
        if (deferArtifact) {
          stagedArtifact = { stageDir, filePath: localCopy, expectedSha, expectedBytes, artifactSpec: spec, format, source: 'drive-queue' };
        } else {
          const tempRole = { ...role, ack: new Date(Date.parse(order.created)).toISOString(), receipt: { text: cleanText } };
          const preview = artifact.preview({ folder, order, role: tempRole, filePath: localCopy, source: 'drive-queue', expectedSha256: expectedSha, expectedBytes, format, artifactSpec: spec, pattern });
          savedArtifact = artifact.save({ folder, order, role: tempRole, filePath: localCopy, source: 'drive-queue', expectedSha256: expectedSha, expectedBytes, format, artifactSpec: spec, key: preview.key, pattern });
        }
      } catch (e) {
        try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
        throw e;
      }
      if (!deferArtifact) {
        try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
      }
    }

    if (!r.artifact) await confirmReceipt();
    return {
      found: true,
      remoteFileId: hit.id,
      modifiedTime: meta.modified_time || meta.modifiedTime,
      receipt: { job: r.job, slot: r.slot, ref: r.ref, text: cleanText },
      artifact: savedArtifact,
      ...(stagedArtifact ? { stagedArtifact } : {})
    };
  } finally {
    if (ownClient) client.close();
  }
}

module.exports = { DriveQueueError, openCodexClient, ensureFolders, buildOrderPacket, enqueue, reconcile, poll,
  localOrder, placeholder, validReceipt };
