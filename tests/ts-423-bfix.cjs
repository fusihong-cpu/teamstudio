'use strict';
// Isolated offline verification for TS-423-B-FIX:
// 1. Order-bound mandatory attachments (filename, format, bytes, SHA-256, rows, timeline)
//    blocking missing/wrong/cross-order/timeline-mismatched artifacts before downstream,
//    while preserving plain-text order compatibility.
// 2. Durable pre-dispatch intent, read-only disconnect reconciliation without re-sending,
//    non-bricking retry when a recovery attempt fails, and single-winner concurrent
//    recovery across both in-process calls and multiple OS processes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const p = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');

const sha = v => crypto.createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');

function setupEnv(root) {
  for (const k of ['LOCALAPPDATA', 'USERPROFILE', 'APPDATA', 'HOME', 'STUDIO_STORAGE_ROOT']) {
    process.env[k] = root;
  }
}

function createDiskMockClient(stateFile, binding, writeCounters = null) {
  const readSnapshot = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const noteWrite = tool => {
    if (writeCounters) writeCounters.driveWrites++;
    throw new Error('Unexpected Drive write in read-only recovery: ' + tool);
  };
  return {
    binding,
    close() {},
    async callTool(name, args) {
      if (['create_folder', 'create_file', 'batch_update_document', 'upload_file', 'trash_file'].includes(name)) {
        noteWrite(name);
      }
      const snap = readSnapshot();
      const files = snap.files || [];
      if (name === 'search') {
        const q = args.special_filter_query_str || '';
        const nameM = /name = '([^']+)'/.exec(q);
        const parentM = /'([^']+)' in parents/.exec(q);
        const mimeM = /mimeType = '([^']+)'/.exec(q);
        const hits = files.filter(f => !f.trashed && (!nameM || f.name === nameM[1]) && (!parentM || f.parents.includes(parentM[1])) && (!mimeM || f.mimeType === mimeM[1]));
        return { results: hits.map(f => ({ id: f.id, title: f.name, shared: f.shared, trashed: f.trashed, mime_type: f.mimeType })) };
      }
      if (name === 'list_folder') {
        const m = /\/folders\/([^/?]+)/.exec(args.url || '');
        const pid = m ? m[1] : args.url;
        const hits = files.filter(f => !f.trashed && f.parents.includes(pid));
        return { files: hits.map(f => ({ id: f.id, title: f.name, shared: f.shared, trashed: f.trashed, mime_type: f.mimeType })) };
      }
      if (name === 'get_file_metadata') {
        const f = files.find(x => x.id === args.fileId);
        if (!f) throw new Error('missing file ' + args.fileId);
        return {
          id: f.id, name: f.name, mime_type: f.mimeType, shared: f.shared, trashed: f.trashed,
          parents: f.parents, modified_time: f.modifiedTime,
          permissions: [{ type: 'user', role: 'owner', emailAddress: f.owner }]
        };
      }
      if (name === 'fetch') {
        const id = /\/d\/([^/]+)\//.exec(args.url)[1];
        const f = files.find(x => x.id === id);
        if (!f) throw new Error('missing file ' + id);
        return { b64_string: f.b64 };
      }
      throw new Error('Unexpected tool ' + name);
    }
  };
}

async function runRaceWorker() {
  const [, , , root, parentId, targetMsStr, remoteBehavior] = process.argv;
  setupEnv(root);
  const base = p.join(root, 'TeamStudioLocal');
  const web2 = JSON.parse(fs.readFileSync(p.join(base, 'web-2.json'), 'utf8'));
  const binding = { salt: web2.salt, digest: web2.digest };
  const stateFile = p.join(root, 'mock-drive-' + parentId + '.json');

  const runners = require('../app/server/runners');
  runners.subscribed = () => true;
  runners.runNode = async ({ node }) => {
    if (node === 'doubao') return { text: JSON.stringify({ decision: 'approve', reason: '并发恢复后附件核验通过' }) };
    throw new Error('unexpected worker node ' + node);
  };
  const egoMod = require('../app/server/ego-task');
  egoMod.run = async () => { throw new Error('ego-task must not be re-invoked during recovery'); };

  const dq = require('../app/server/drive-queue');
  const mockClient = createDiskMockClient(stateFile, binding);
  const origReconcile = dq.reconcile;
  const origPoll = dq.poll;
  dq.reconcile = async opts => origReconcile({ ...opts, client: mockClient });
  dq.poll = async opts => origPoll({ ...opts, client: mockClient });
  dq.enqueue = async () => { throw new Error('drive-queue.enqueue must not be called during recovery'); };
  if (remoteBehavior === 'uncertain') {
    // Allow read-only reconcile to observe uncertain remote, fail cleanly without upload
  }

  const app = require('../app/server/index');
  const jobs = require('../app/server/jobs');

  const waitMs = Number(targetMsStr) - Date.now();
  if (waitMs > 0) await pause(waitMs);

  const res = await app.call({ name: 'recover_relay', arguments: { id: parentId, stage: 2, index: 0 } }, true);
  if (res.isError) {
    process.stdout.write(JSON.stringify({ ok: false, error: res.content?.[0]?.text || 'rejected' }) + '\n');
    return;
  }
  const childId = res.structuredContent.id;
  let finalJob = null;
  for (let i = 0; i < 160; i++) {
    finalJob = jobs.jobStatus({ id: childId });
    if (!['queued', 'running'].includes(finalJob.status)) break;
    await pause(35);
  }
  process.stdout.write(JSON.stringify({
    ok: true,
    id: childId,
    attempt: res.structuredContent.attempt,
    finalStatus: finalJob?.status || 'unknown'
  }) + '\n');
}

async function runMainSuite() {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(p.join(temp, 'ts-423-bfix-'));
  setupEnv(root);

  const checks = [];
  const ok = (name, cond) => { assert.ok(cond, name); checks.push(name); };

  try {
    const base = p.join(root, 'TeamStudioLocal');
    fs.mkdirSync(base, { recursive: true });
    const salt2 = 'c'.repeat(48), mail2 = 'slot2-bfix@example.invalid';
    const b2 = { salt: salt2, digest: sha(salt2 + mail2) };
    fs.writeFileSync(p.join(base, 'web-2.json'), JSON.stringify({ slot: 2, profile: 'Profile 2', salt: salt2, digest: b2.digest }));
    const egoExe = p.join(root, '.local/share/ego/active_version_dir/ego-browser.exe');
    fs.mkdirSync(p.dirname(egoExe), { recursive: true });
    fs.writeFileSync(egoExe, 'fake');

    let downstreamCalls = 0;
    let lastDownstreamPrompt = '';
    let egoCalls = 0;
    let driveWrites = 0;
    let enqueueCalls = 0;
    let mockReviewDecision = 'approve';

    const runners = require('../app/server/runners');
    runners.subscribed = () => true;
    runners.runNode = async ({ node, prompt }) => {
      if (node === 'codebuddy') return { text: '一段旁白正文。' };
      if (node === 'doubao') {
        downstreamCalls++;
        lastDownstreamPrompt = prompt;
        if (mockReviewDecision === 'fail') throw new Error('模拟下游节点临时失败');
        return { text: JSON.stringify({ decision: 'approve', reason: '下游已核对并批准' }) };
      }
      throw new Error('unexpected node ' + node);
    };

    const egoMod = require('../app/server/ego-task');
    egoMod.run = async () => {
      egoCalls++;
      return {
        text: 'TSX-BFIX\n0-4s｜第一镜\n4-10s｜第二镜',
        webReceipt: {
          job: 'TSX-' + crypto.randomUUID(), operator: 'codex_main', drive: 'X',
          revision: '2026-12-15T12:00:00Z', sha256: sha('x'), mode: 'Hydrogen', recovered: false, cleanup: 'closed'
        }
      };
    };

    function createStatefulDrive(ownerEmail = mail2) {
      let seq = 2000;
      const files = new Map();
      const makeId = pfx => pfx + '_' + (++seq) + '_bfixmock01';
      let onWrite = null;
      let failUpload = false;
      const client = {
        binding: b2,
        close() {},
        async callTool(name, args) {
          if (['create_folder', 'create_file', 'batch_update_document', 'upload_file'].includes(name)) {
            driveWrites++;
            if (onWrite) onWrite(name, args);
          }
          if (name === 'create_folder') {
            const id = makeId('fld');
            files.set(id, { id, name: args.name, mimeType: 'application/vnd.google-apps.folder', parents: [args.parent_folder || 'root'], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
            return { id };
          }
          if (name === 'create_file') {
            const id = makeId('doc');
            files.set(id, { id, name: args.title, mimeType: args.mime_type, parents: [args.parent_folder_id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
            return { id };
          }
          if (name === 'batch_update_document') {
            const f = files.get(args.document_id);
            const txt = (args.requests || []).map(r => r?.insertText?.text || '').join('');
            f.bytes = Buffer.from(txt, 'utf8');
            f.modifiedTime = new Date().toISOString();
            return { documentId: f.id, replies: [] };
          }
          if (name === 'get_document_text') {
            const f = files.get(args.document_id);
            return { documentId: f.id, paragraphs: f.bytes.toString('utf8').split('\n').map(text => ({ text })) };
          }
          if (name === 'upload_file') {
            if (failUpload) throw new Error('模拟断线：upload_file 超时');
            const src = files.get(args.file_uri.file_id);
            const id = makeId('file');
            files.set(id, { id, name: args.file_name, mimeType: args.mime_type || 'application/json', parents: [args.parent_folder_id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: src.bytes });
            return { id };
          }
          if (name === 'trash_file') {
            const id = /\/d\/([^/]+)\//.exec(args.url)[1];
            const f = files.get(id);
            if (f) f.trashed = true;
            return { id, trashed: true };
          }
          if (name === 'list_folder') {
            const m = /\/folders\/([^/?]+)/.exec(args.url || '');
            const pid = m ? m[1] : args.url;
            const hits = [...files.values()].filter(f => !f.trashed && f.parents.includes(pid));
            return { files: hits.map(f => ({ id: f.id, title: f.name, shared: f.shared, trashed: f.trashed, mime_type: f.mimeType })) };
          }
          if (name === 'search') {
            const q = args.special_filter_query_str || '';
            const nameM = /name = '([^']+)'/.exec(q);
            const parentM = /'([^']+)' in parents/.exec(q);
            const mimeM = /mimeType = '([^']+)'/.exec(q);
            const hits = [...files.values()].filter(f => !f.trashed && (!nameM || f.name === nameM[1]) && (!parentM || f.parents.includes(parentM[1])) && (!mimeM || f.mimeType === mimeM[1]));
            return { results: hits.map(f => ({ id: f.id, title: f.name, shared: f.shared, trashed: f.trashed, mime_type: f.mimeType })) };
          }
          if (name === 'get_file_metadata') {
            const f = files.get(args.fileId);
            return {
              id: f.id, name: f.name, mime_type: f.mimeType, shared: f.shared, trashed: f.trashed,
              parents: f.parents, modified_time: f.modifiedTime,
              permissions: [{ type: 'user', role: 'owner', emailAddress: f.owner }]
            };
          }
          if (name === 'fetch') {
            const id = /\/d\/([^/]+)\//.exec(args.url)[1];
            const f = files.get(id);
            if (args.include_base64 === false && args.raw_export_mime_type === 'text/plain') {
              return { file_uri: { download_url: 'mock://' + id, file_id: id, mime_type: 'text/plain', file_name: f.name + '.txt' } };
            }
            return { b64_string: f.bytes.toString('base64') };
          }
          throw new Error('unexpected tool ' + name);
        }
      };
      const ensureSlotDirs = slot => {
        let rootF = [...files.values()].find(f => !f.trashed && f.name === 'TeamStudio-Cloud-Inbox' && f.parents.includes('root'));
        if (!rootF) {
          const id = makeId('fld');
          rootF = { id, name: 'TeamStudio-Cloud-Inbox', mimeType: 'application/vnd.google-apps.folder', parents: ['root'], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, rootF);
        }
        let slotF = [...files.values()].find(f => !f.trashed && f.name === 'muse-' + slot && f.parents.includes(rootF.id));
        if (!slotF) {
          const id = makeId('fld');
          slotF = { id, name: 'muse-' + slot, mimeType: 'application/vnd.google-apps.folder', parents: [rootF.id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, slotF);
        }
        let pendingF = [...files.values()].find(f => !f.trashed && f.name === 'pending' && f.parents.includes(slotF.id));
        if (!pendingF) {
          const id = makeId('fld');
          pendingF = { id, name: 'pending', mimeType: 'application/vnd.google-apps.folder', parents: [slotF.id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, pendingF);
        }
        let doneF = [...files.values()].find(f => !f.trashed && f.name === 'done' && f.parents.includes(slotF.id));
        if (!doneF) {
          const id = makeId('fld');
          doneF = { id, name: 'done', mimeType: 'application/vnd.google-apps.folder', parents: [slotF.id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, doneF);
        }
        return { rootF, slotF, pendingF, doneF };
      };
      return {
        client,
        files,
        setOnWrite(fn) { onWrite = fn; },
        setFailUpload(v) { failUpload = v; },
        ensureSlotDirs,
        putPending(slot, filename, buf, opts = {}) {
          const { pendingF } = ensureSlotDirs(slot);
          const id = makeId('pend');
          files.set(id, { id, name: filename, mimeType: opts.mime || 'application/json', parents: [pendingF.id], shared: !!opts.shared, trashed: false, owner: opts.owner || ownerEmail, modifiedTime: opts.modifiedTime || new Date().toISOString(), bytes: Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8') });
          return id;
        },
        putDoneDir(slot, dirName) {
          const { doneF } = ensureSlotDirs(slot);
          const id = makeId('sub');
          files.set(id, { id, name: dirName, mimeType: 'application/vnd.google-apps.folder', parents: [doneF.id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
          return id;
        },
        putDone(slot, filename, buf, opts = {}) {
          const { doneF } = ensureSlotDirs(slot);
          const parentId = opts.parentId || doneF.id;
          const id = makeId('done');
          files.set(id, { id, name: filename, mimeType: opts.mime || 'text/plain', parents: [parentId], shared: !!opts.shared, trashed: false, owner: opts.owner || ownerEmail, modifiedTime: opts.modifiedTime || new Date().toISOString(), bytes: Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8') });
          return id;
        },
        exportSnapshot(targetFile) {
          const serialized = [...files.values()].map(f => ({
            id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents,
            shared: f.shared, trashed: f.trashed, owner: f.owner, modifiedTime: f.modifiedTime,
            b64: f.bytes.toString('base64')
          }));
          fs.writeFileSync(targetFile, JSON.stringify({ files: serialized }));
        }
      };
    }

    const md = createStatefulDrive();
    const dq = require('../app/server/drive-queue');
    const origEnqueue = dq.enqueue;
    const origReconcile = dq.reconcile;
    const origPoll = dq.poll;
    let lastEnqueued = null;
    let enqueueIntercept = null;
    dq.enqueue = async opts => {
      enqueueCalls++;
      lastEnqueued = { order: opts.order, role: opts.role, folder: opts.folder };
      if (enqueueIntercept) return enqueueIntercept(opts, origEnqueue);
      return origEnqueue({ ...opts, client: md.client });
    };
    dq.reconcile = async opts => origReconcile({ ...opts, client: md.client });
    dq.poll = async opts => origPoll({ ...opts, client: md.client });

    const app = require('../app/server/index');
    const jobs = require('../app/server/jobs');
    const handoffs = require('../app/server/handoffs');
    const artifact = require('../app/server/cloud-artifact');
    const museTask = require('../app/server/muse-task');
    const call = (name, args) => app.call({ name, arguments: args }, true);

    async function waitJobDone(id) {
      for (let i = 0; i < 160; i++) {
        const j = jobs.jobStatus({ id });
        if (!['queued', 'running'].includes(j.status)) return j;
        await pause(25);
      }
      throw new Error('job timeout: ' + id);
    }

    const tsvSpec = {
      required: true,
      filename: 'timeline.tsv',
      format: 'tsv',
      rows: 2,
      columns: 4,
      durationMs: 10000,
      cutPointsMs: [4000],
      segments: [
        { id: 'S01', startMs: 0, endMs: 4000 },
        { id: 'S02', startMs: 4000, endMs: 10000 }
      ]
    };
    const tsvValid = Buffer.from('S01\t0\t4000\t空站台\nS02\t4000\t10000\t晚风灯影\n', 'utf8');
    const tsvSha = sha(tsvValid);
    const tsvBytes = tsvValid.length;

    const plainCoTeam = {
      id: 'co_plain', name: '纯文本云单队', goal: '兼容无附件云单',
      stages: [
        { name: '执行', roles: [{ name: 'Muse1', node: 'muse_web1', model: '', access: '只读', task: '生成文案' }] },
        { name: '复核', roles: [{ name: 'Doubao', node: 'doubao', model: '', access: '只读', task: '复核' }] }
      ]
    };
    const specCoTeam = {
      id: 'co_spec', name: '必交附件云单队', goal: '核验必交 TSV 附件',
      stages: [
        { name: '执行', roles: [{ name: 'Muse1', node: 'muse_web1', model: '', access: '只读', task: '生成 timeline.tsv', artifactSpec: tsvSpec }] },
        { name: '复核', roles: [{ name: 'Doubao', node: 'doubao', model: '', access: '只读', task: '复核' }] }
      ]
    };
    const plainRelayTeam = {
      id: 'relay_plain', name: '纯文本接力队', goal: '纯文本四段接力',
      stages: [
        { name: '简报', roles: [{ name: '旁白', node: 'codebuddy', model: '', access: '只读' }] },
        { name: 'Gemini', roles: [{ name: '分镜', node: 'gemini_web2', model: 'gemini-ego', dispatchNode: 'codex_main', access: '只读' }] },
        { name: 'Muse', roles: [{ name: '文本岗', node: 'muse_web1', model: 'muse-drive', access: '只读' }] },
        { name: '验收', roles: [{ name: '总验', node: 'doubao', model: '', gate: true, access: '只读' }] }
      ]
    };
    const specRelayTeam = {
      id: 'relay_spec', name: '必交附件接力队', goal: '必交 TSV 四段接力',
      stages: [
        { name: '简报', roles: [{ name: '旁白', node: 'codebuddy', model: '', access: '只读' }] },
        { name: 'Gemini', roles: [{ name: '分镜', node: 'gemini_web2', model: 'gemini-ego', dispatchNode: 'codex_main', access: '只读' }] },
        { name: 'Muse', roles: [{ name: '时间表', node: 'muse_web1', model: 'muse-drive', access: '只读', artifactSpec: tsvSpec }] },
        { name: '验收', roles: [{ name: '总验', node: 'doubao', model: '', gate: true, access: '只读' }] }
      ]
    };

    const badSpecTeam = {
      id: 'bad_spec_team', name: '非法规格队', goal: '应被拒绝',
      stages: [
        { name: '执行', roles: [{ name: '旁白', node: 'codebuddy', model: '', access: '只读' }] },
        { name: '验收', roles: [{ name: '审查', node: 'doubao', model: '', gate: true, access: '只读', artifactSpec: tsvSpec }] }
      ]
    };

    const saved = await call('save_studio', {
      revision: 0,
      data: { version: 1, teams: [plainCoTeam, specCoTeam, plainRelayTeam, specRelayTeam, badSpecTeam], nodes: [], active: 'relay_spec' }
    });
    assert.ok(!saved.isError, saved.content?.[0]?.text);
    const rev = saved.structuredContent.revision;

    // Group A: Plain-text compatibility
    {
      const listed = await call('list_teams', {});
      const listedSpecTeam = listed.structuredContent.teams.find(t => t.id === 'relay_spec');
      ok('list_teams exposes artifactSpec on Muse role', Boolean(listedSpecTeam?.stages[2]?.roles[0]?.artifactSpec?.required));

      const badRun = await call('run_teams', { teams: ['bad_spec_team'], revision: rev, task: '测试非法规格' });
      ok('preflight rejects artifactSpec on non-Muse role', badRun.isError);

      const pId = crypto.randomUUID();
      const cRes = await call('cloud_order', { action: 'create', id: pId, slot: 0, text: JSON.stringify({ team: 'co_plain', task: '纯文本兼容测试', revision: rev }) });
      assert.ok(!cRes.isError);
      const ref = cRes.structuredContent.roles[0].ref;
      assert.ok(!(await call('cloud_order', { action: 'enqueueDrive', id: pId, slot: 1, text: '{}' })).isError);
      const tsrId = md.putDone(1, 'TSR-' + pId + '.json', JSON.stringify({ job: pId, slot: 1, ref, text: '纯文本工单完成。' }));
      const pollRes = await call('cloud_order', { action: 'pollDrive', id: pId, slot: 1, text: '{}' });
      assert.ok(!pollRes.isError && pollRes.structuredContent?.found === true, pollRes.content?.[0]?.text || JSON.stringify(pollRes));
      const revRes = await call('cloud_order', { action: 'review', id: pId, slot: 0, text: '' });
      assert.ok(!revRes.isError);
      await waitJobDone(revRes.structuredContent.reviewId);
      const finalCo = (await call('cloud_order', { action: 'read', id: pId, slot: 0, text: '' })).structuredContent;
      ok('A1 plain-text cloud_order passes without attachments', finalCo.status === 'approved' && finalCo.roles[0].receipt.text === '纯文本工单完成。');
      md.files.delete(tsrId);
    }

    {
      const req = crypto.randomUUID();
      const routes = ['gemini_web2/codex_main/', 'muse_web1/muse-drive'].sort();
      enqueueIntercept = async (opts, orig) => {
        const res = await orig({ ...opts, client: md.client });
        md.putDone(1, 'TSR-' + opts.order.id + '.json', JSON.stringify({ job: opts.order.id, slot: 1, ref: opts.role.ref, text: '纯文本接力结果。' }));
        return res;
      };
      const lRes = await call('run_relay_teams', { teams: ['relay_plain'], task: '纯文本接力', revision: rev, request: req, routes });
      assert.ok(!lRes.isError, lRes.content?.[0]?.text);
      const job = await waitJobDone(lRes.structuredContent.jobs[0].id);
      enqueueIntercept = null;
      const trace = handoffs.inspect(jobs.jobDir(job.id), job);
      ok('A2 plain-text 4-stage relay passes end-to-end with 0 missing', job.status === 'succeeded' && trace.missing.length === 0);
    }

    // Group B: Normal mandatory-attachment orders succeed
    {
      const cId = crypto.randomUUID();
      const cRes = await call('cloud_order', { action: 'create', id: cId, slot: 0, text: JSON.stringify({ team: 'co_spec', task: '必交附件正常单', revision: rev }) });
      assert.ok(!cRes.isError);
      const ref = cRes.structuredContent.roles[0].ref;
      assert.ok(!(await call('cloud_order', { action: 'enqueueDrive', id: cId, slot: 1, text: '{}' })).isError);
      const artId = md.putDone(1, 'TSA-' + cId + '-timeline.tsv', tsvValid);
      const recId = md.putDone(1, 'TSR-' + cId + '.json', JSON.stringify({
        job: cId, slot: 1, ref,
        text: `timeline.tsv 2行 10000ms 字节数:${tsvBytes} SHA256 ${tsvSha}`,
        artifact: { job: cId, slot: 1, ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      const beforeDs = downstreamCalls;
      const pollRes = await call('cloud_order', { action: 'pollDrive', id: cId, slot: 1, text: '{}' });
      assert.ok(!pollRes.isError && pollRes.structuredContent?.found === true, pollRes.content?.[0]?.text || JSON.stringify(pollRes));
      const revRes = await call('cloud_order', { action: 'review', id: cId, slot: 0, text: '' });
      assert.ok(!revRes.isError);
      await waitJobDone(revRes.structuredContent.reviewId);
      const finalView = (await call('cloud_order', { action: 'read', id: cId, slot: 0, text: '' })).structuredContent;
      ok('B1 mandatory-attachment cloud_order passes and exposes verified artifact to reviewer',
        finalView.status === 'approved' && downstreamCalls === beforeDs + 1 &&
        lastDownstreamPrompt.includes(tsvSha) && lastDownstreamPrompt.includes(String(tsvBytes)) && lastDownstreamPrompt.includes('timeline.tsv'));
      md.files.delete(artId);
      md.files.delete(recId);
    }

    {
      const req = crypto.randomUUID();
      const routes = ['gemini_web2/codex_main/', 'muse_web1/muse-drive'].sort();
      enqueueIntercept = async (opts, orig) => {
        const res = await orig({ ...opts, client: md.client });
        const subId = md.putDoneDir(1, 'TSD-' + opts.order.id);
        md.putDone(1, 'timeline.tsv', tsvValid, { parentId: subId });
        md.putDone(1, 'TSR-' + opts.order.id + '.json', JSON.stringify({
          job: opts.order.id, slot: 1, ref: opts.role.ref,
          text: `timeline.tsv 2行 10000ms ${tsvBytes}字节 SHA256 ${tsvSha}`,
          artifact: { job: opts.order.id, slot: 1, ref: opts.role.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
        }));
        return res;
      };
      const beforeDs = downstreamCalls;
      const lRes = await call('run_relay_teams', { teams: ['relay_spec'], task: '必交附件接力', revision: rev, request: req, routes });
      assert.ok(!lRes.isError);
      const job = await waitJobDone(lRes.structuredContent.jobs[0].id);
      enqueueIntercept = null;
      const trace = handoffs.inspect(jobs.jobDir(job.id), job);
      ok('B2 mandatory-attachment 4-stage relay with TSD-<job> succeeds and passes handoffs.inspect',
        job.status === 'succeeded' && downstreamCalls === beforeDs + 1 &&
        job.stages[2].roles[0].artifact?.sha256 === tsvSha &&
        lastDownstreamPrompt.includes(tsvSha) && lastDownstreamPrompt.includes('[4000]') && trace.missing.length === 0);
    }

    // B3: muse-auto unit flow with required artifactSpec
    {
      const autoDir = fs.mkdtempSync(p.join(root, 'muse-auto-ok-'));
      fs.mkdirSync(p.join(autoDir, 'downloads'), { recursive: true });
      let currentOrderId = null;
      let currentRef = null;
      const fakeBit = {
        async control() { return { owned: true, slot: 1 }; },
        async endpoint() { return { ws: 'ws://127.0.0.1:9222/devtools/page/1' }; }
      };
      const fakeCdp = {
        async connect() {
          return {
            close() {},
            async findPageTarget() { return [{ targetId: 't1', url: 'https://muse.ai/session/1' }]; },
            async attachPage(tid) {
              return {
                async setDownloadDir(dl) {
                  fs.writeFileSync(p.join(dl, 'timeline.tsv'), tsvValid);
                },
                async navigate() {},
                async evalJs(js) {
                  if (js.includes('hasInput')) return { host: 'muse.ai', url: 'https://muse.ai/session/1', blocked: false, hasInput: true };
                  if (js.includes('btn.click()')) {
                    const att = JSON.parse(fs.readFileSync(p.join(autoDir, 'muse-attempt.json'), 'utf8'));
                    currentOrderId = att.job;
                    currentRef = att.ref;
                    return { ok: true, url: 'https://muse.ai/session/1/chat' };
                  }
                  if (js.includes('data-message-author-role')) {
                    return JSON.stringify({
                      job: currentOrderId, slot: 1, ref: currentRef,
                      text: `timeline.tsv ${tsvBytes}字节 SHA256 ${tsvSha}`,
                      artifact: { job: currentOrderId, slot: 1, ref: currentRef, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
                    });
                  }
                  return null;
                }
              };
            }
          };
        }
      };
      const autoRes = await museTask.run({
        role: { name: 'MuseAuto', node: 'muse_web1', model: 'muse-auto', task: '生成 TSV', artifactSpec: tsvSpec },
        material: '生成分镜',
        dir: autoDir,
        signal: new AbortController().signal,
        pattern: /sk-/,
        check() {},
        progress() {},
        bit: fakeBit,
        cdp: fakeCdp,
        wait: async () => {}
      });
      ok('B3 muse-auto mode validates mandatory TSV attachment and seals artifact',
        autoRes.model === 'muse-auto' && autoRes.artifact?.verified === true && autoRes.artifact?.sha256 === tsvSha);
    }

    // Group C: Blocking missing, wrong, cross-order, duplicate, tampered, or timeline-mismatched attachments
    {
      const dsBefore = downstreamCalls;
      async function prepSpecOrder() {
        const id = crypto.randomUUID();
        const c = await call('cloud_order', { action: 'create', id, slot: 0, text: JSON.stringify({ team: 'co_spec', task: '拦截错误附件', revision: rev }) });
        assert.ok(!c.isError);
        const ref = c.structuredContent.roles[0].ref;
        assert.ok(!(await call('cloud_order', { action: 'enqueueDrive', id, slot: 1, text: '{}' })).isError);
        return { id, ref, dir: p.join(base, 'cloud-orders', id) };
      }

      // C1: Missing attachment (pollDrive & manual review)
      const c1 = await prepSpecOrder();
      const tsrNoArt = md.putDone(1, 'TSR-' + c1.id + '.json', JSON.stringify({ job: c1.id, slot: 1, ref: c1.ref, text: '没有交附件。' }));
      const pNoArt = await call('cloud_order', { action: 'pollDrive', id: c1.id, slot: 1, text: '{}' });
      ok('C1a cloud_order pollDrive blocks missing required attachment without saving receipt',
        pNoArt.isError && !fs.existsSync(p.join(c1.dir, '1.receipt')));
      md.files.delete(tsrNoArt);

      // Manual receive without attachSave leaves waiting & blocks review
      const c1m = crypto.randomUUID();
      const cmRes = await call('cloud_order', { action: 'create', id: c1m, slot: 0, text: JSON.stringify({ team: 'co_spec', task: '手工缺件拦截', revision: rev }) });
      assert.ok(!cmRes.isError);
      assert.ok(!(await call('cloud_order', { action: 'sent', id: c1m, slot: 1, text: '' })).isError);
      assert.ok(!(await call('cloud_order', { action: 'receive', id: c1m, slot: 1, text: JSON.stringify({ job: c1m, slot: 1, ref: cmRes.structuredContent.roles[0].ref, text: '已手写完成' }) })).isError);
      const cmView = (await call('cloud_order', { action: 'read', id: c1m, slot: 0, text: '' })).structuredContent;
      const cmRev = await call('cloud_order', { action: 'review', id: c1m, slot: 0, text: '' });
      ok('C1b manual mandatory-attachment order stays waiting without artifact and blocks review',
        cmView.status === 'waiting' && cmRev.isError);

      // C2: Bare filename done/timeline.tsv rejected
      const c2 = await prepSpecOrder();
      const bareId = md.putDone(1, 'timeline.tsv', tsvValid);
      const bareRec = md.putDone(1, 'TSR-' + c2.id + '.json', JSON.stringify({
        job: c2.id, slot: 1, ref: c2.ref, text: `timeline.tsv ${tsvBytes}字节 ${tsvSha}`,
        artifact: { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      ok('C2 rejects bare done/timeline.tsv (order-scoped filename required)',
        (await call('cloud_order', { action: 'pollDrive', id: c2.id, slot: 1, text: '{}' })).isError && !fs.existsSync(p.join(c2.dir, '1.receipt')));
      md.files.delete(bareId); md.files.delete(bareRec);

      // C3: Other order's file in done/ rejected
      const otherJob = crypto.randomUUID();
      const otherFlat = md.putDone(1, 'TSA-' + otherJob + '-timeline.tsv', tsvValid);
      const otherSub = md.putDoneDir(1, 'TSD-' + otherJob);
      const otherSubFile = md.putDone(1, 'timeline.tsv', tsvValid, { parentId: otherSub });
      const otherRec = md.putDone(1, 'TSR-' + c2.id + '.json', JSON.stringify({
        job: c2.id, slot: 1, ref: c2.ref, text: `timeline.tsv ${tsvBytes}字节 ${tsvSha}`,
        artifact: { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      ok('C3 rejects another order TSA-/TSD- file in done/',
        (await call('cloud_order', { action: 'pollDrive', id: c2.id, slot: 1, text: '{}' })).isError);
      md.files.delete(otherFlat); md.files.delete(otherSubFile); md.files.delete(otherSub); md.files.delete(otherRec);

      // C4: Cross-order metadata in TSR.artifact rejected even when remote file matches c2.id
      const c2File = md.putDone(1, 'TSA-' + c2.id + '-timeline.tsv', tsvValid);
      for (const [label, artMeta] of [
        ['cross-job', { job: otherJob, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }],
        ['cross-slot', { job: c2.id, slot: 2, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }],
        ['cross-ref', { job: c2.id, slot: 1, ref: crypto.randomUUID(), filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }]
      ]) {
        const rid = md.putDone(1, 'TSR-' + c2.id + '.json', JSON.stringify({
          job: c2.id, slot: 1, ref: c2.ref, text: `timeline.tsv ${tsvBytes}字节 ${tsvSha}`, artifact: artMeta
        }));
        assert.equal((await call('cloud_order', { action: 'pollDrive', id: c2.id, slot: 1, text: '{}' })).isError, true, label);
        md.files.delete(rid);
      }
      ok('C4 rejects cross-order job/slot/ref metadata in receipt artifact', true);

      // C5: Duplicate same-order attachments (both TSD- and TSA-) rejected
      const dupSub = md.putDoneDir(1, 'TSD-' + c2.id);
      const dupSubF = md.putDone(1, 'timeline.tsv', tsvValid, { parentId: dupSub });
      const dupRec = md.putDone(1, 'TSR-' + c2.id + '.json', JSON.stringify({
        job: c2.id, slot: 1, ref: c2.ref, text: `timeline.tsv ${tsvBytes}字节 ${tsvSha}`,
        artifact: { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      ok('C5 rejects duplicate same-order attachments (TSD + TSA)',
        (await call('cloud_order', { action: 'pollDrive', id: c2.id, slot: 1, text: '{}' })).isError);
      md.files.delete(dupSubF); md.files.delete(dupSub); md.files.delete(dupRec); md.files.delete(c2File);

      // C6: Wrong filename, format bypass, wrong/missing bytes, wrong/missing sha256
      assert.throws(() => artifact.normalizeSpec({ filename: 'timeline.tsv', format: 'binary', rows: 2 }), artifact.ArtifactError);
      assert.equal(artifact.normalizeSpec({ required: true, filename: 'timeline.tsv' }).format, 'tsv');
      const otherNameF = md.putDone(1, 'TSA-' + c2.id + '-other.tsv', tsvValid);
      const otherNameR = md.putDone(1, 'TSR-' + c2.id + '.json', JSON.stringify({
        job: c2.id, slot: 1, ref: c2.ref, text: `other.tsv ${tsvBytes}字节 ${tsvSha}`,
        artifact: { job: c2.id, slot: 1, ref: c2.ref, filename: 'other.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      assert.equal((await call('cloud_order', { action: 'pollDrive', id: c2.id, slot: 1, text: '{}' })).isError, true);
      md.files.delete(otherNameF); md.files.delete(otherNameR);

      const goodArtC2 = md.putDone(1, 'TSA-' + c2.id + '-timeline.tsv', tsvValid);
      for (const [label, badArt] of [
        ['format-bypass', { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'text', bytes: tsvBytes, sha256: tsvSha }],
        ['wrong-bytes', { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes + 1, sha256: tsvSha }],
        ['missing-bytes', { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', sha256: tsvSha }],
        ['wrong-sha', { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: '0'.repeat(64) }],
        ['missing-sha', { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes }],
        ['non-obj-artifact', 'timeline.tsv']
      ]) {
        const rid = md.putDone(1, 'TSR-' + c2.id + '.json', JSON.stringify({
          job: c2.id, slot: 1, ref: c2.ref, text: `timeline.tsv ${tsvBytes}字节 ${tsvSha}`, artifact: badArt
        }));
        assert.equal((await call('cloud_order', { action: 'pollDrive', id: c2.id, slot: 1, text: '{}' })).isError, true, label);
        md.files.delete(rid);
      }
      md.files.delete(goodArtC2);
      ok('C6 rejects wrong filename, format bypass, wrong/missing bytes or sha256, and non-object artifact', true);

      // C7: Timeline mismatches (rows, duration, cutPoints, seg id, gap, overlap, trailing LF/CR)
      const badTsvPayloads = [
        ['wrong-rows', Buffer.from('S01\t0\t3000\t一\nS02\t3000\t6000\t二\nS03\t6000\t10000\t三\n', 'utf8')],
        ['wrong-duration', Buffer.from('S01\t0\t4000\t一\nS02\t4000\t12000\t二\n', 'utf8')],
        ['wrong-cutpoint', Buffer.from('S01\t0\t5000\t一\nS02\t5000\t10000\t二\n', 'utf8')],
        ['wrong-seg-id', Buffer.from('X01\t0\t4000\t一\nS02\t4000\t10000\t二\n', 'utf8')],
        ['gap', Buffer.from('S01\t0\t4000\t一\nS02\t4500\t10000\t二\n', 'utf8')],
        ['overlap', Buffer.from('S01\t0\t5000\t一\nS02\t4000\t10000\t二\n', 'utf8')],
        ['crlf', Buffer.from('S01\t0\t4000\t一\r\nS02\t4000\t10000\t二\r\n', 'utf8')]
      ];
      for (const [label, buf] of badTsvPayloads) {
        const aid = md.putDone(1, 'TSA-' + c2.id + '-timeline.tsv', buf);
        const rid = md.putDone(1, 'TSR-' + c2.id + '.json', JSON.stringify({
          job: c2.id, slot: 1, ref: c2.ref, text: `timeline.tsv 字节数:${buf.length} SHA256:${sha(buf)}`,
          artifact: { job: c2.id, slot: 1, ref: c2.ref, filename: 'timeline.tsv', format: 'tsv', bytes: buf.length, sha256: sha(buf) }
        }));
        assert.equal((await call('cloud_order', { action: 'pollDrive', id: c2.id, slot: 1, text: '{}' })).isError, true, label);
        assert.equal(fs.existsSync(p.join(c2.dir, '1.receipt')), false, label + ' must not save receipt');
        md.files.delete(aid); md.files.delete(rid);
      }
      assert.throws(() => artifact.assertMatchesSpec({
        verified: true, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha,
        tsv: { rows: 2, columns: 4, durationMs: 10000, cutPointsMs: [5000], segments: [{ id: 'S01', startMs: 0, endMs: 5000 }, { id: 'S02', startMs: 5000, endMs: 10000 }] }
      }, tsvSpec), artifact.ArtifactError);
      ok('C7 rejects TSV row, duration, cutpoint, segment id, gap, overlap, and CRLF mismatches', true);

      // C8: Tampered local .artifact.bin before review blocks downstream
      const c8 = await prepSpecOrder();
      const aid8 = md.putDone(1, 'TSA-' + c8.id + '-timeline.tsv', tsvValid);
      const rid8 = md.putDone(1, 'TSR-' + c8.id + '.json', JSON.stringify({
        job: c8.id, slot: 1, ref: c8.ref, text: `timeline.tsv ${tsvBytes}字节 SHA256 ${tsvSha}`,
        artifact: { job: c8.id, slot: 1, ref: c8.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      assert.ok(!(await call('cloud_order', { action: 'pollDrive', id: c8.id, slot: 1, text: '{}' })).isError);
      fs.writeFileSync(p.join(c8.dir, '1.artifact.bin'), 'S01\t0\t4000\ttampered\nS02\t4000\t10000\tb\n');
      const r8 = await call('cloud_order', { action: 'review', id: c8.id, slot: 0, text: '' });
      ok('C8 tampered artifact.bin blocks cloud_order review before invoking downstream', r8.isError);
      md.files.delete(aid8); md.files.delete(rid8);

      // C9: 4-stage relay rejects wrong cutpoint attachment & blocks Stage 3 downstream
      {
        const req = crypto.randomUUID();
        const routes = ['gemini_web2/codex_main/', 'muse_web1/muse-drive'].sort();
        const badCutBuf = Buffer.from('S01\t0\t5000\t一\nS02\t5000\t10000\t二\n', 'utf8');
        enqueueIntercept = async (opts, orig) => {
          const res = await orig({ ...opts, client: md.client });
          const aid = md.putDone(1, 'TSA-' + opts.order.id + '-timeline.tsv', badCutBuf);
          const rid = md.putDone(1, 'TSR-' + opts.order.id + '.json', JSON.stringify({
            job: opts.order.id, slot: 1, ref: opts.role.ref,
            text: `timeline.tsv ${badCutBuf.length}字节 SHA256 ${sha(badCutBuf)}`,
            artifact: { job: opts.order.id, slot: 1, ref: opts.role.ref, filename: 'timeline.tsv', format: 'tsv', bytes: badCutBuf.length, sha256: sha(badCutBuf) }
          }));
          // Cleanup after failure via timeout/poll is automatic since bad poll throws immediately
          return res;
        };
        const lRes = await call('run_relay_teams', { teams: ['relay_spec'], task: '错误切点拦截', revision: rev, request: req, routes });
        assert.ok(!lRes.isError);
        const badJob = await waitJobDone(lRes.structuredContent.jobs[0].id);
        enqueueIntercept = null;
        ok('C9 4-stage relay fails Stage 2 on bad cutpoint and keeps Stage 3 blocked',
          badJob.status === 'failed' && badJob.stages[2].roles[0].status === 'failed' && badJob.stages[3].roles[0].status === 'blocked');
      }

      // C10: jobs.js one() direct gate blocks cross-order artifact if muse-task ever returns mismatched receipt/artifact
      {
        const origMuseRun = museTask.run;
        const fakeOrderId = crypto.randomUUID(), otherOrderId = crypto.randomUUID(), fakeRef = crypto.randomUUID();
        museTask.run = async () => ({
          text: '伪造匹配',
          model: 'muse-drive',
          cloudReceipt: { orderId: fakeOrderId, slot: 1, ref: fakeRef, transport: 'drive-queue', sha256: sha('x') },
          artifact: { job: otherOrderId, slot: 1, ref: fakeRef, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha, verified: true, tsv: { rows: 2, columns: 4, durationMs: 10000, cutPointsMs: [4000], segments: tsvSpec.segments } }
        });
        const jCross = jobs.startJob({ team: specRelayTeam, task: '直接验证 jobs.js 门禁', relayDispatch: true });
        const doneCross = await waitJobDone(jCross.id);
        museTask.run = origMuseRun;
        ok('C10 jobs.js stage gate blocks cross-order artifact before downstream',
          doneCross.status === 'failed' && doneCross.stages[2].roles[0].status === 'failed' && doneCross.stages[3].roles[0].status === 'blocked');
      }

      ok('Group C downstreamCalls remained strictly 0 across all negative attachment cases', downstreamCalls === dsBefore);
    }

    // Group D: Durable pre-dispatch intent, read-only disconnect recovery, non-bricking retry
    {
      // D1 & D2: cloud_order disconnect during upload_file -> unknown -> reconcile read-only -> settle -> pollDrive -> review
      const dCoId = crypto.randomUUID();
      const dCreate = await call('cloud_order', { action: 'create', id: dCoId, slot: 0, text: JSON.stringify({ team: 'co_spec', task: '云工单断线恢复', revision: rev }) });
      assert.ok(!dCreate.isError);
      const dRef = dCreate.structuredContent.roles[0].ref;
      const dFolder = p.join(base, 'cloud-orders', dCoId);

      let intentSeenBeforeRemoteWrite = false;
      md.setOnWrite(() => {
        const intentPath = p.join(dFolder, '1.drive-enqueue.intent.json');
        if (fs.existsSync(intentPath)) {
          const rec = JSON.parse(fs.readFileSync(intentPath, 'utf8'));
          if (rec.job === dCoId && rec.slot === 1 && rec.ref === dRef && rec.digest) intentSeenBeforeRemoteWrite = true;
        }
      });
      md.setFailUpload(true);
      const disEnq = await call('cloud_order', { action: 'enqueueDrive', id: dCoId, slot: 1, text: '{}' });
      md.setOnWrite(null);
      md.setFailUpload(false);
      ok('D1 cloud_order writes durable 1.drive-enqueue.intent.json BEFORE first remote Drive write',
        disEnq.isError && intentSeenBeforeRemoteWrite && fs.existsSync(p.join(dFolder, '1.drive-enqueue.intent.json')) && !fs.existsSync(p.join(dFolder, '1.sent')));
      ok('D2a cloud_order status is unknown after disconnected enqueue',
        (await call('cloud_order', { action: 'read', id: dCoId, slot: 0, text: '' })).structuredContent.status === 'unknown');

      driveWrites = 0;
      const uncertainReconcile = await call('cloud_order', { action: 'enqueueDrive', id: dCoId, slot: 1, text: '{}' });
      ok('D2b uncertain remote pauses enqueueDrive without re-uploading (driveWrites=0)',
        uncertainReconcile.isError && driveWrites === 0 && !fs.existsSync(p.join(dFolder, '1.sent')));

      // Now original TSQ appears remotely (worker received it before disconnect!)
      const intentData = JSON.parse(fs.readFileSync(p.join(dFolder, '1.drive-enqueue.intent.json'), 'utf8'));
      const origPacket = dq.buildOrderPacket(intentData.order, intentData.role, intentData.artifactSpec);
      md.putPending(1, 'TSQ-' + dCoId + '.json', JSON.stringify(origPacket));
      const settledEnq = await call('cloud_order', { action: 'enqueueDrive', id: dCoId, slot: 1, text: '{}' });
      ok('D2c cloud_order enqueueDrive reconciles original TSQ read-only and settles 1.sent (driveWrites=0)',
        !settledEnq.isError && settledEnq.structuredContent.reconciled === true && driveWrites === 0 && fs.existsSync(p.join(dFolder, '1.sent')));

      md.putDone(1, 'TSA-' + dCoId + '-timeline.tsv', tsvValid);
      md.putDone(1, 'TSR-' + dCoId + '.json', JSON.stringify({
        job: dCoId, slot: 1, ref: dRef, text: `timeline.tsv ${tsvBytes}字节 SHA256 ${tsvSha}`,
        artifact: { job: dCoId, slot: 1, ref: dRef, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      const dPoll = await call('cloud_order', { action: 'pollDrive', id: dCoId, slot: 1, text: '{}' });
      assert.ok(!dPoll.isError && dPoll.structuredContent.found === true);
      const dRev = await call('cloud_order', { action: 'review', id: dCoId, slot: 0, text: '' });
      await waitJobDone(dRev.structuredContent.reviewId);
      ok('D2d recovered cloud_order completes pollDrive + review cleanly',
        (await call('cloud_order', { action: 'read', id: dCoId, slot: 0, text: '' })).structuredContent.status === 'approved');
    }

    // D3: 4-stage relay disconnect -> failed recovery attempt1 does NOT brick -> attempt2 succeeds without re-sending -> attempt3 blocked
    async function createDisconnectedRelayParent(simulateRemoteUncertain = true) {
      const req = crypto.randomUUID();
      const routes = ['gemini_web2/codex_main/', 'muse_web1/muse-drive'].sort();
      let relayIntentBeforeWrite = false;
      md.setOnWrite(() => {
        if (lastEnqueued?.folder) {
          const iPath = p.join(lastEnqueued.folder, 'muse-drive-intent.json');
          if (fs.existsSync(iPath)) {
            const parsed = JSON.parse(fs.readFileSync(iPath, 'utf8'));
            if (parsed.order?.id && parsed.role?.ref) relayIntentBeforeWrite = true;
          }
        }
      });
      md.setFailUpload(true);
      const lRes = await call('run_relay_teams', { teams: ['relay_spec'], task: '断线并发恢复测试-' + req.slice(0, 8), revision: rev, request: req, routes });
      assert.ok(!lRes.isError, lRes.content?.[0]?.text);
      const parentId = lRes.structuredContent.jobs[0].id;
      const parentJob = await waitJobDone(parentId);
      md.setOnWrite(null);
      md.setFailUpload(false);
      assert.equal(parentJob.status, 'failed');
      assert.equal(relayIntentBeforeWrite, true, 'muse-drive-intent.json must be durable before first Drive write');
      const roleDir = p.join(jobs.jobDir(parentId), 'stage-2-role-0');
      assert.ok(fs.existsSync(p.join(roleDir, 'muse-drive-intent.json')) && !fs.existsSync(p.join(roleDir, 'muse-drive-state.json')));
      const intentObj = JSON.parse(fs.readFileSync(p.join(roleDir, 'muse-drive-intent.json'), 'utf8'));
      if (!simulateRemoteUncertain) {
        md.putPending(1, 'TSQ-' + intentObj.order.id + '.json', JSON.stringify(dq.buildOrderPacket(intentObj.order, intentObj.role, tsvSpec)));
        md.putDone(1, 'TSA-' + intentObj.order.id + '-timeline.tsv', tsvValid);
        md.putDone(1, 'TSR-' + intentObj.order.id + '.json', JSON.stringify({
          job: intentObj.order.id, slot: 1, ref: intentObj.role.ref,
          text: `timeline.tsv ${tsvBytes}字节 SHA256 ${tsvSha}`,
          artifact: { job: intentObj.order.id, slot: 1, ref: intentObj.role.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
        }));
      }
      return { parentId, parentJob, intentObj };
    }

    {
      const { parentId, intentObj } = await createDisconnectedRelayParent(true);
      enqueueCalls = 0; driveWrites = 0; egoCalls = 0;
      const dsBefore = downstreamCalls;

      // Attempt 1 while remote is uncertain -> fails cleanly, no re-send, no downstream
      const rec1 = await call('recover_relay', { id: parentId, stage: 2, index: 0 });
      assert.ok(!rec1.isError, rec1.content?.[0]?.text);
      const child1Id = rec1.structuredContent.id;
      const child1 = await waitJobDone(child1Id);
      ok('D3a first recovery attempt with uncertain remote fails cleanly without re-sending or calling downstream',
        child1.status === 'failed' && enqueueCalls === 0 && driveWrites === 0 && egoCalls === 0 && downstreamCalls === dsBefore);

      // Now original remote TSQ/TSR + TSV appear
      md.putPending(1, 'TSQ-' + intentObj.order.id + '.json', JSON.stringify(dq.buildOrderPacket(intentObj.order, intentObj.role, tsvSpec)));
      md.putDone(1, 'TSA-' + intentObj.order.id + '-timeline.tsv', tsvValid);
      md.putDone(1, 'TSR-' + intentObj.order.id + '.json', JSON.stringify({
        job: intentObj.order.id, slot: 1, ref: intentObj.role.ref,
        text: `timeline.tsv ${tsvBytes}字节 SHA256 ${tsvSha}`,
        artifact: { job: intentObj.order.id, slot: 1, ref: intentObj.role.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));

      // Attempt 2 on SAME parent -> succeeds!
      const rec2 = await call('recover_relay', { id: parentId, stage: 2, index: 0 });
      assert.ok(!rec2.isError, rec2.content?.[0]?.text);
      const child2Id = rec2.structuredContent.id;
      const child2 = await waitJobDone(child2Id);
      const trace1 = handoffs.inspect(jobs.jobDir(child1Id), child1);
      const trace2 = handoffs.inspect(jobs.jobDir(child2Id), child2);
      ok('D3b second recovery on same parent succeeds without bricking or re-sending, and audits both child1 & child2 cleanly',
        rec2.structuredContent.attempt === 2 && child2.status === 'succeeded' &&
        enqueueCalls === 0 && driveWrites === 0 && egoCalls === 0 && downstreamCalls === dsBefore + 1 &&
        child2.stages[2].roles[0].cloudReceipt?.recovered === true &&
        child2.stages[2].roles[0].artifact?.sha256 === tsvSha &&
        trace1.missing.length === 0 && trace2.missing.length === 0);

      // Attempt 3 after child2 succeeded -> blocked!
      const rec3 = await call('recover_relay', { id: parentId, stage: 2, index: 0 });
      ok('D3c third recovery on parent after child succeeded is blocked', rec3.isError);
    }

    // D4: Child succeeded Stage 2 and failed Stage 3 -> parent recover_relay MUST remain blocked
    {
      const { parentId } = await createDisconnectedRelayParent(false);
      mockReviewDecision = 'fail';
      const dsBefore = downstreamCalls;
      const recA = await call('recover_relay', { id: parentId, stage: 2, index: 0 });
      assert.ok(!recA.isError);
      const childA = await waitJobDone(recA.structuredContent.id);
      mockReviewDecision = 'approve';
      assert.equal(childA.stages[2].roles[0].status, 'succeeded');
      assert.equal(childA.status, 'failed');
      const recB = await call('recover_relay', { id: parentId, stage: 2, index: 0 });
      ok('D4 blocks retrying parent when previous child already succeeded Stage 2 and failed Stage 3',
        recB.isError && downstreamCalls === dsBefore + 1);
    }

    // D5: Parent with no muse-drive-intent.json fails synchronously and leaves no recovery-2-0.json
    {
      const { parentId } = await createDisconnectedRelayParent(true);
      const roleDir = p.join(jobs.jobDir(parentId), 'stage-2-role-0');
      fs.unlinkSync(p.join(roleDir, 'muse-drive-intent.json'));
      const rNoIntent = await call('recover_relay', { id: parentId, stage: 2, index: 0 });
      ok('D5 recover_relay rejects parent without durable intent and writes no claim file',
        rNoIntent.isError && !fs.existsSync(p.join(jobs.jobDir(parentId), 'recovery-2-0.json')));
    }

    // D6: muse-auto pre-session crash (muse-attempt.json only, no muse-session.json) pauses cleanly
    {
      const autoMissingDir = fs.mkdtempSync(p.join(root, 'muse-auto-attempt-only-'));
      fs.writeFileSync(p.join(autoMissingDir, 'muse-attempt.json'), JSON.stringify({ job: crypto.randomUUID(), slot: 1, ref: crypto.randomUUID() }));
      assert.throws(
        () => museTask.original(autoMissingDir, { node: 'muse_web1', model: 'muse-auto' }),
        err => err instanceof museTask.MuseError && err.message.includes('禁止补发')
      );
      ok('D6 muse-auto original pauses cleanly when only muse-attempt.json survived without muse-session.json', true);
    }

    // Group E: Concurrent recovery (in-process & multi-process) produces at most ONE valid child
    {
      // E1: In-process 5-way Promise.all
      const { parentId: pE1 } = await createDisconnectedRelayParent(false);
      enqueueCalls = 0; driveWrites = 0; egoCalls = 0;
      const dsBefore = downstreamCalls;
      const burst = await Promise.all([1, 2, 3, 4, 5].map(() => call('recover_relay', { id: pE1, stage: 2, index: 0 })));
      const wins = burst.filter(r => !r.isError);
      const fails = burst.filter(r => r.isError);
      assert.equal(wins.length, 1);
      const e1Child = await waitJobDone(wins[0].structuredContent.id);
      const e1Children = jobs.listJobs().jobs.filter(j => j.parent?.id === pE1);
      ok('E1 in-process 5-way concurrent recover_relay produces exactly 1 child and 0 re-sends',
        wins.length === 1 && fails.length === 4 && e1Children.length === 1 &&
        e1Child.status === 'succeeded' && enqueueCalls === 0 && driveWrites === 0 && egoCalls === 0 && downstreamCalls === dsBefore + 1);

      // E2: Real 4-process OS-level concurrency on fresh recoverable parent
      const { parentId: pE2 } = await createDisconnectedRelayParent(false);
      const snapFile2 = p.join(root, 'mock-drive-' + pE2 + '.json');
      md.exportSnapshot(snapFile2);
      const target2 = Date.now() + 350;
      const spawnWorker = (pidTarget, ts, mode) => new Promise((resolve, reject) => {
        const ch = spawn(process.execPath, [__filename, '--race-worker', root, pidTarget, String(ts), mode], {
          windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe']
        });
        let out = '', err = '';
        ch.stdout.on('data', d => out += d);
        ch.stderr.on('data', d => err += d);
        ch.on('error', reject);
        ch.on('exit', code => {
          if (code !== 0) reject(new Error('worker exit ' + code + ': ' + err + out));
          else resolve(JSON.parse(out.trim().split('\n').pop()));
        });
      });
      const r2 = await Promise.all([1, 2, 3, 4].map(() => spawnWorker(pE2, target2, 'ready')));
      const w2 = r2.filter(x => x.ok);
      const l2 = r2.filter(x => !x.ok);
      const children2 = jobs.listJobs().jobs.filter(j => j.parent?.id === pE2);
      const parentEntries2 = fs.readdirSync(jobs.jobDir(pE2));
      const claim2 = JSON.parse(fs.readFileSync(p.join(jobs.jobDir(pE2), 'recovery-2-0.json'), 'utf8'));
      ok('E2 4-process OS-level concurrent recover_relay produces exactly 1 child with clean lock release',
        w2.length === 1 && l2.length === 3 && w2[0].finalStatus === 'succeeded' &&
        children2.length === 1 && children2[0].id === w2[0].id && claim2.id === w2[0].id &&
        parentEntries2.every(f => f !== 'studio.lock' && !f.endsWith('.claim') && !f.endsWith('.draft')));

      // E3: Real 4-process OS-level concurrency AFTER a failed recovery attempt
      const { parentId: pE3, intentObj: intE3 } = await createDisconnectedRelayParent(true);
      const failRec3 = await call('recover_relay', { id: pE3, stage: 2, index: 0 });
      assert.ok(!failRec3.isError);
      const firstChildId3 = failRec3.structuredContent.id;
      const firstChild3 = await waitJobDone(firstChildId3);
      assert.equal(firstChild3.status, 'failed');

      md.putPending(1, 'TSQ-' + intE3.order.id + '.json', JSON.stringify(dq.buildOrderPacket(intE3.order, intE3.role, tsvSpec)));
      md.putDone(1, 'TSA-' + intE3.order.id + '-timeline.tsv', tsvValid);
      md.putDone(1, 'TSR-' + intE3.order.id + '.json', JSON.stringify({
        job: intE3.order.id, slot: 1, ref: intE3.role.ref,
        text: `timeline.tsv ${tsvBytes}字节 SHA256 ${tsvSha}`,
        artifact: { job: intE3.order.id, slot: 1, ref: intE3.role.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
      const snapFile3 = p.join(root, 'mock-drive-' + pE3 + '.json');
      md.exportSnapshot(snapFile3);
      const target3 = Date.now() + 350;
      const r3 = await Promise.all([1, 2, 3, 4].map(() => spawnWorker(pE3, target3, 'ready')));
      const w3 = r3.filter(x => x.ok);
      const l3 = r3.filter(x => !x.ok);
      const children3 = jobs.listJobs().jobs.filter(j => j.parent?.id === pE3);
      const claim3 = JSON.parse(fs.readFileSync(p.join(jobs.jobDir(pE3), 'recovery-2-0.json'), 'utf8'));
      const winnerJob3 = jobs.jobStatus({ id: w3[0]?.id });
      const trace3 = handoffs.inspect(jobs.jobDir(w3[0]?.id), winnerJob3);
      ok('E3 4-process OS-level concurrent retry after failed recovery produces exactly 1 new child and preserves attempt history',
        w3.length === 1 && l3.length === 3 && w3[0].attempt === 2 && w3[0].finalStatus === 'succeeded' &&
        children3.length === 2 && claim3.id === w3[0].id &&
        Array.isArray(claim3.attempts) && claim3.attempts.length === 1 && claim3.attempts[0].id === firstChildId3 &&
        trace3.missing.length === 0);

      // E4: Concurrent cloud_order enqueueDrive reconciliation does not upload or double-settle
      const d4Id = crypto.randomUUID();
      const d4Create = await call('cloud_order', { action: 'create', id: d4Id, slot: 0, text: JSON.stringify({ team: 'co_spec', task: '并发对账', revision: rev }) });
      assert.ok(!d4Create.isError);
      const d4Folder = p.join(base, 'cloud-orders', d4Id);
      md.setFailUpload(true);
      assert.equal((await call('cloud_order', { action: 'enqueueDrive', id: d4Id, slot: 1, text: '{}' })).isError, true);
      md.setFailUpload(false);
      const d4Intent = JSON.parse(fs.readFileSync(p.join(d4Folder, '1.drive-enqueue.intent.json'), 'utf8'));
      md.putPending(1, 'TSQ-' + d4Id + '.json', JSON.stringify(dq.buildOrderPacket(d4Intent.order, d4Intent.role, d4Intent.artifactSpec)));
      driveWrites = 0;
      const d4Race = await Promise.all([1, 2].map(() => call('cloud_order', { action: 'enqueueDrive', id: d4Id, slot: 1, text: '{}' })));
      ok('E4 concurrent cloud_order enqueueDrive reconciliation never re-uploads and settles 1.sent once',
        driveWrites === 0 && d4Race.filter(r => !r.isError).length >= 1 && fs.existsSync(p.join(d4Folder, '1.sent')));
    }

    const report = {
      passed: checks.length,
      checks,
      external: 0,
      offlineIsolated: true
    };
    fs.writeFileSync(p.join(__dirname, '../evidence/ts-423-bfix.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('PASS', checks.length, 'ts-423-bfix checks');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--race-worker') {
  runRaceWorker().catch(e => { console.error(e.stack); process.exitCode = 1; });
} else {
  runMainSuite().catch(e => { console.error(e.stack); process.exitCode = 1; });
}
