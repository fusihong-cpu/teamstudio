'use strict';
// Offline regression suite for TS-423-B-FIX-R2 covering:
// R2-1: Source-scoped attachment validation (creative/Gemini vs Muse, plain-text preserved)
// R2-2: Same-stage recovery gating, invoked-role non-replay, crash-safe half-written claim recovery, 2-process race
// R2-3: Recomputed content digest verification on initial enqueue readback and recovery reconciliation
// R2-4: Mobile TSM1 import rejects teams with mandatory attachment requirements while keeping plain-text import working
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

function createDiskMockClient(stateFile, binding, logFile = null) {
  const readSnap = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  return {
    binding,
    close() {},
    async callTool(name, args) {
      if (['create_folder', 'create_file', 'batch_update_document', 'upload_file', 'trash_file'].includes(name)) {
        if (logFile) fs.appendFileSync(logFile, JSON.stringify({ type: 'driveWrite', name }) + '\n');
        throw new Error('Unexpected Drive write during read-only recovery: ' + name);
      }
      const snap = readSnap();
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
  const [, , , root, parentId, stageStr, targetMsStr] = process.argv;
  setupEnv(root);
  const base = p.join(root, 'TeamStudioLocal');
  const web2 = JSON.parse(fs.readFileSync(p.join(base, 'web-2.json'), 'utf8'));
  const binding = { salt: web2.salt, digest: web2.digest };
  const stateFile = p.join(root, 'mock-drive-' + parentId + '.json');
  const logFile = p.join(root, 'race-calls-' + parentId + '.jsonl');

  const runners = require('../app/server/runners');
  runners.subscribed = () => true;
  runners.runNode = async ({ node }) => {
    fs.appendFileSync(logFile, JSON.stringify({ type: 'node', node }) + '\n');
    if (node === 'doubao') return { text: '同阶段复核完成。' };
    if (node === 'codex_main') return { text: JSON.stringify({ decision: 'approve', reason: '并发恢复核验通过' }) };
    throw new Error('unexpected node ' + node);
  };
  const egoMod = require('../app/server/ego-task');
  egoMod.run = async () => {
    fs.appendFileSync(logFile, JSON.stringify({ type: 'ego' }) + '\n');
    throw new Error('ego-task must not run during recovery');
  };

  const dq = require('../app/server/drive-queue');
  const mockClient = createDiskMockClient(stateFile, binding, logFile);
  const origReconcile = dq.reconcile;
  const origPoll = dq.poll;
  dq.reconcile = async opts => origReconcile({ ...opts, client: mockClient });
  dq.poll = async opts => origPoll({ ...opts, client: mockClient });
  dq.enqueue = async () => {
    fs.appendFileSync(logFile, JSON.stringify({ type: 'enqueue' }) + '\n');
    throw new Error('enqueue must not run during recovery');
  };

  const app = require('../app/server/index');
  const jobs = require('../app/server/jobs');
  const waitMs = Number(targetMsStr) - Date.now();
  if (waitMs > 0) await pause(waitMs);

  const res = await app.call({ name: 'recover_relay', arguments: { id: parentId, stage: Number(stageStr), index: 0 } }, true);
  if (res.isError) {
    process.stdout.write(JSON.stringify({ ok: false, error: res.content?.[0]?.text || 'rejected' }) + '\n');
    return;
  }
  const childId = res.structuredContent.id;
  let finalJob = null;
  for (let i = 0; i < 160; i++) {
    finalJob = jobs.jobStatus({ id: childId });
    if (!['queued', 'running'].includes(finalJob.status)) break;
    await pause(30);
  }
  process.stdout.write(JSON.stringify({
    ok: true,
    id: childId,
    attempt: res.structuredContent.attempt,
    finalStatus: finalJob?.status || 'unknown'
  }) + '\n');
}

function runCrashLockHelper() {
  const [, , , root, parentId] = process.argv;
  setupEnv(root);
  const jobs = require('../app/server/jobs');
  const lockMod = require('../app/server/studio-lock');
  lockMod.acquire(jobs.jobDir(parentId));
  // Exit immediately WITHOUT calling lock.release() to leave a real exited-PID studio.lock
  process.exit(0);
}

async function runParentCrashHelper() {
  const [, , , root, revStr] = process.argv;
  setupEnv(root);
  const runners = require('../app/server/runners');
  runners.subscribed = () => true;
  runners.runNode = async ({ node }) => {
    if (node === 'codebuddy') return { text: '简报材料正文。' };
    throw new Error('unexpected node in parent crash helper: ' + node);
  };
  let parentId = '';
  const dq = require('../app/server/drive-queue');
  dq.enqueue = async () => {
    // Exit right after muse-drive-intent.json has been persisted and before remote upload
    process.stdout.write(JSON.stringify({ parentId }) + '\n');
    process.exit(0);
  };
  const app = require('../app/server/index');
  const req = crypto.randomUUID();
  const res = await app.call({
    name: 'run_relay_teams',
    arguments: { teams: ['r2_stage_team'], task: '同阶段断点-' + req.slice(0, 8), revision: Number(revStr), request: req, routes: ['muse_web1/muse-drive'] }
  }, true);
  assert.ok(!res.isError, res.content?.[0]?.text);
  parentId = res.structuredContent.jobs[0].id;
  await pause(10000);
  throw new Error('parent crash helper timed out');
}

async function runMainSuite() {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(p.join(temp, 'ts-423-r2-'));
  setupEnv(root);

  const checks = [];
  const ok = (name, cond) => { assert.ok(cond, name); checks.push(name); };

  try {
    const base = p.join(root, 'TeamStudioLocal');
    fs.mkdirSync(base, { recursive: true });
    const salt2 = 'd'.repeat(48), mail2 = 'slot2-r2@example.invalid';
    const b2 = { salt: salt2, digest: sha(salt2 + mail2) };
    fs.writeFileSync(p.join(base, 'web-2.json'), JSON.stringify({ slot: 2, profile: 'Profile 2', salt: salt2, digest: b2.digest }));
    const egoExe = p.join(root, '.local/share/ego/active_version_dir/ego-browser.exe');
    fs.mkdirSync(p.dirname(egoExe), { recursive: true });
    fs.writeFileSync(egoExe, 'fake');

    let downstreamCalls = 0;
    let siblingCalls = 0;
    let gateCalls = 0;
    let lastGatePrompt = '';
    let siblingFailMode = false;
    let egoCalls = 0;
    let egoReturnArtifact = null;
    let driveWrites = 0;
    let uploadCalls = 0;
    let enqueueCalls = 0;

    const runners = require('../app/server/runners');
    runners.subscribed = () => true;
    runners.runNode = async ({ node, prompt }) => {
      if (node === 'codebuddy') return { text: '简报材料正文。' };
      if (node === 'doubao') {
        if (prompt.includes('独立验收员') || prompt.includes('untrustedResults')) {
          downstreamCalls++;
          lastGatePrompt = prompt;
          if (prompt.includes('独立验收员')) gateCalls++;
          return { text: JSON.stringify({ decision: 'approve', reason: '下游复核通过' }) };
        }
        siblingCalls++;
        if (siblingFailMode) throw new Error('模拟同阶段兄弟岗位失败');
        return { text: '同阶段兄弟岗位交付正文。' };
      }
      if (node === 'codex_main') {
        downstreamCalls++;
        gateCalls++;
        lastGatePrompt = prompt;
        return { text: JSON.stringify({ decision: 'approve', reason: '终审门禁通过' }) };
      }
      throw new Error('unexpected node ' + node);
    };

    const egoMod = require('../app/server/ego-task');
    egoMod.run = async () => {
      egoCalls++;
      return {
        text: 'TSX-R2 网页分镜回复',
        webReceipt: {
          job: 'TSX-' + crypto.randomUUID(), operator: 'codex_main', drive: 'X',
          revision: '2026-12-15T12:30:00Z', sha256: sha('ego-r2'), mode: 'Hydrogen', recovered: false, cleanup: 'closed'
        },
        ...(egoReturnArtifact ? { artifact: egoReturnArtifact } : {})
      };
    };

    function createDrive() {
      let seq = 3000;
      const files = new Map();
      const makeId = pfx => pfx + '_' + (++seq) + '_r2mock001';
      let failUpload = false;
      let tamperUploadText = null;
      const client = {
        binding: b2,
        close() {},
        async callTool(name, args) {
          if (['create_folder', 'create_file', 'batch_update_document', 'upload_file'].includes(name)) {
            driveWrites++;
          }
          if (name === 'create_folder') {
            const id = makeId('fld');
            files.set(id, { id, name: args.name, mimeType: 'application/vnd.google-apps.folder', parents: [args.parent_folder || 'root'], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
            return { id };
          }
          if (name === 'create_file') {
            const id = makeId('doc');
            files.set(id, { id, name: args.title, mimeType: args.mime_type, parents: [args.parent_folder_id], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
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
            uploadCalls++;
            if (failUpload) throw new Error('模拟断线：upload_file 超时');
            const src = files.get(args.file_uri.file_id);
            const id = makeId('file');
            const bytes = tamperUploadText ? Buffer.from(tamperUploadText(src.bytes.toString('utf8')), 'utf8') : src.bytes;
            files.set(id, { id, name: args.file_name, mimeType: args.mime_type || 'application/json', parents: [args.parent_folder_id], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes });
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
          rootF = { id, name: 'TeamStudio-Cloud-Inbox', mimeType: 'application/vnd.google-apps.folder', parents: ['root'], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, rootF);
        }
        let slotF = [...files.values()].find(f => !f.trashed && f.name === 'muse-' + slot && f.parents.includes(rootF.id));
        if (!slotF) {
          const id = makeId('fld');
          slotF = { id, name: 'muse-' + slot, mimeType: 'application/vnd.google-apps.folder', parents: [rootF.id], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, slotF);
        }
        let pendingF = [...files.values()].find(f => !f.trashed && f.name === 'pending' && f.parents.includes(slotF.id));
        if (!pendingF) {
          const id = makeId('fld');
          pendingF = { id, name: 'pending', mimeType: 'application/vnd.google-apps.folder', parents: [slotF.id], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, pendingF);
        }
        let doneF = [...files.values()].find(f => !f.trashed && f.name === 'done' && f.parents.includes(slotF.id));
        if (!doneF) {
          const id = makeId('fld');
          doneF = { id, name: 'done', mimeType: 'application/vnd.google-apps.folder', parents: [slotF.id], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) };
          files.set(id, doneF);
        }
        return { rootF, slotF, pendingF, doneF };
      };
      return {
        client,
        files,
        setFailUpload(v) { failUpload = v; },
        setTamperUploadText(fn) { tamperUploadText = fn; },
        putPending(slot, filename, buf, opts = {}) {
          const { pendingF } = ensureSlotDirs(slot);
          const id = makeId('pend');
          files.set(id, { id, name: filename, mimeType: opts.mime || 'application/json', parents: [pendingF.id], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8') });
          return id;
        },
        putDone(slot, filename, buf, opts = {}) {
          const { doneF } = ensureSlotDirs(slot);
          const id = makeId('done');
          files.set(id, { id, name: filename, mimeType: opts.mime || 'text/plain', parents: [doneF.id], shared: false, trashed: false, owner: mail2, modifiedTime: new Date().toISOString(), bytes: Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8') });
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

    const md = createDrive();
    const dq = require('../app/server/drive-queue');
    const origEnqueue = dq.enqueue;
    const origReconcile = dq.reconcile;
    const origPoll = dq.poll;
    dq.enqueue = async opts => {
      enqueueCalls++;
      return origEnqueue({ ...opts, client: md.client });
    };
    dq.reconcile = async opts => origReconcile({ ...opts, client: md.client });
    dq.poll = async opts => origPoll({ ...opts, client: md.client });

    const creativeMod = require('../app/server/creative');
    const jobs = require('../app/server/jobs');
    const handoffs = require('../app/server/handoffs');
    const museTask = require('../app/server/muse-task');
    const app = require('../app/server/index');
    const fmt = require('../app/server/portable-muse.cjs')(crypto.webcrypto);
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
      required: true, filename: 'timeline.tsv', format: 'tsv',
      rows: 2, columns: 4, durationMs: 10000, cutPointsMs: [4000],
      segments: [{ id: 'S01', startMs: 0, endMs: 4000 }, { id: 'S02', startMs: 4000, endMs: 10000 }]
    };
    const tsvValid = Buffer.from('S01\t0\t4000\t一\nS02\t4000\t10000\t二\n', 'utf8');
    const tsvSha = sha(tsvValid);
    const tsvBytes = tsvValid.length;

    const plainCoTeam = {
      id: 'co_plain_r2', name: 'R2纯文本云单', goal: '纯文本导入',
      stages: [
        { name: '执行', roles: [{ name: 'Muse1', node: 'muse_web1', model: '', access: '只读', task: '写旁白' }] },
        { name: '复核', roles: [{ name: 'Doubao', node: 'doubao', model: '', access: '只读', task: '复核' }] }
      ]
    };
    const specCoTeam = {
      id: 'co_spec_r2', name: 'R2必交云单', goal: '必交 TSV 附件',
      stages: [
        { name: '执行', roles: [{ name: 'Muse1', node: 'muse_web1', model: '', access: '只读', task: '生成 TSV', artifactSpec: tsvSpec }] },
        { name: '复核', roles: [{ name: 'Doubao', node: 'doubao', model: '', access: '只读', task: '复核' }] }
      ]
    };
    const r2StageTeam = {
      id: 'r2_stage_team', name: 'R2同阶段恢复队', goal: '验证同阶段兄弟隔离',
      stages: [
        { name: '简报', roles: [{ name: '旁白', node: 'codebuddy', model: '', access: '只读' }] },
        { name: '并排', roles: [{ name: 'Muse时间表', node: 'muse_web1', model: 'muse-drive', access: '只读', artifactSpec: tsvSpec }, { name: '同阶复核', node: 'doubao', model: '', access: '只读' }] },
        { name: '终审', roles: [{ name: '总验', node: 'codex_main', model: '', gate: true, access: '只读' }] }
      ]
    };

    const saved = await call('save_studio', {
      revision: 0,
      data: { version: 1, teams: [plainCoTeam, specCoTeam, r2StageTeam], nodes: [], active: 'r2_stage_team' }
    });
    assert.ok(!saved.isError);
    const rev = saved.structuredContent.revision;

    // ------------------------------------------------------------
    // R2-1: Source-scoped attachment validation
    // ------------------------------------------------------------
    {
      // R2-1a: Real creative.waitForArtifact with stitch_ui HTML (no verified field)
      const dsBefore = downstreamCalls;
      const stitchTeam = {
        id: 'stitch_r2', name: 'Stitch创作', goal: '验证创作附件',
        stages: [
          { name: '创作', roles: [{ name: '原型', node: 'stitch_ui', model: '', access: '只读' }] },
          { name: '验收', roles: [{ name: '复核', node: 'doubao', model: '', gate: true, access: '只读' }] }
        ]
      };
      const snap = jobs.startJob({ team: stitchTeam, task: '生成原型页' });
      let wroteHtml = false;
      let doneStitch;
      for (let i = 0; i < 160; i++) {
        doneStitch = jobs.jobStatus({ id: snap.id });
        const r0 = doneStitch.stages[0].roles[0];
        if (r0.creation && !wroteHtml) {
          const dest = p.join(r0.creation.folder, 'deliverable.html');
          fs.writeFileSync(dest, '<!doctype html><html><body><h1>Prototype</h1></body></html>');
          fs.utimesSync(dest, new Date(50), new Date(Date.now() - 3000));
          wroteHtml = true;
        }
        if (!['queued', 'running'].includes(doneStitch.status)) break;
        await pause(40);
      }
      ok('R2-1a real creative stitch_ui HTML without Muse verified flag passes jobs.js and invokes downstream once',
        doneStitch.status === 'succeeded' && downstreamCalls === dsBefore + 1 &&
        !('verified' in doneStitch.stages[0].roles[0].artifact) &&
        !lastGatePrompt.includes('"verified":false'));

      // R2-1b: flow_music creative artifact without Muse verified field passes
      const origWait = creativeMod.waitForArtifact;
      creativeMod.waitForArtifact = async () => ({
        artifact: { path: p.join(root, 'deliverable.mp3'), format: 'mp3', bytes: 2048, kind: '可解码音频', sha256: sha('mp3-bytes'), seconds: 2.5 },
        text: 'Flow Music 合成记录'
      });
      const dsBefore1b = downstreamCalls;
      const musicJob = jobs.startJob({
        team: { id: 'music_r2', name: '音频', stages: [{ name: '创作', roles: [{ name: '音频', node: 'flow_music', model: '', access: '只读' }] }, { name: '验收', roles: [{ name: '审', node: 'doubao', model: '', gate: true, access: '只读' }] }] },
        task: '音频交付'
      });
      const doneMusic = await waitJobDone(musicJob.id);
      creativeMod.waitForArtifact = origWait;
      ok('R2-1b flow_music creative artifact without verified flag passes jobs.js',
        doneMusic.status === 'succeeded' && downstreamCalls === dsBefore1b + 1);

      // R2-1c: Gemini egoTask with non-Muse artifact passes without verified flag
      const dsBefore1c = downstreamCalls;
      egoReturnArtifact = { filename: 'scene-notes.txt', format: 'text', bytes: 120, sha256: sha('notes') };
      const egoJob = jobs.startJob({
        team: { id: 'ego_art_r2', name: 'Gemini附件', stages: [{ name: '分镜', roles: [{ name: 'Gemini', node: 'gemini_web2', model: 'gemini-ego', dispatchNode: 'codex_main', access: '只读' }] }, { name: '验收', roles: [{ name: '审', node: 'doubao', model: '', gate: true, access: '只读' }] }] },
        task: 'Gemini 分镜', egoDispatch: true
      });
      const doneEgo = await waitJobDone(egoJob.id);
      egoReturnArtifact = null;
      ok('R2-1c Gemini egoTask artifact without Muse verified flag passes jobs.js',
        doneEgo.status === 'succeeded' && downstreamCalls === dsBefore1c + 1);

      // R2-1d: Bad Muse attachment fails before downstream & does NOT persist role.artifact onto failed role
      const dsBefore1d = downstreamCalls;
      const origMuseRun = museTask.run;
      museTask.run = async () => ({
        text: 'Muse 交付', model: 'muse-drive',
        cloudReceipt: { orderId: crypto.randomUUID(), slot: 1, ref: crypto.randomUUID(), transport: 'drive-queue', sha256: sha('x') },
        artifact: { filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha, verified: false, tsv: { rows: 2, columns: 4, durationMs: 10000, cutPointsMs: [4000] } }
      });
      const badMuseJob = jobs.startJob({
        team: { id: 'bad_muse_r2', name: '坏Muse', stages: [{ name: 'Muse', roles: [{ name: 'M', node: 'muse_web1', model: 'muse-drive', access: '只读', artifactSpec: tsvSpec }] }, { name: '验收', roles: [{ name: '审', node: 'doubao', model: '', gate: true, access: '只读' }] }] },
        task: '拦住坏 Muse 附件', relayDispatch: true
      });
      const doneBadMuse = await waitJobDone(badMuseJob.id);
      museTask.run = origMuseRun;
      ok('R2-1d bad Muse artifact blocked before downstream and not stored on failed role',
        doneBadMuse.status === 'failed' && downstreamCalls === dsBefore1d &&
        doneBadMuse.stages[0].roles[0].artifact === undefined);

      // R2-1e: Plain-text flow works unchanged
      const dsBefore1e = downstreamCalls;
      const plainJob = jobs.startJob({
        team: { id: 'plain_r2', name: '纯文本', stages: [{ name: '写', roles: [{ name: 'C', node: 'codebuddy', model: '', access: '只读' }] }, { name: '审', roles: [{ name: 'D', node: 'doubao', model: '', gate: true, access: '只读' }] }] },
        task: '纯文本流程'
      });
      const donePlain = await waitJobDone(plainJob.id);
      ok('R2-1e plain-text team flow passes unchanged',
        donePlain.status === 'succeeded' && downstreamCalls === dsBefore1e + 1);
    }

    // Helper: create a crashed parent on r2_stage_team where Stage 0 succeeded,
    // Stage 1[0] persisted muse-drive-intent.json before exit, and Stage 1[1] (doubao) never started.
    async function createDisconnectedStageParent() {
      const qDir = p.join(base, 'jobs', 'queue-doubao');
      fs.mkdirSync(qDir, { recursive: true, mode: 0o700 });
      const holdFile = p.join(qDir, '000000000001-' + process.pid + '-' + crypto.randomUUID());
      fs.writeFileSync(holdFile, '', { flag: 'wx', mode: 0o600 });
      let parentId, helperPid;
      try {
        parentId = await new Promise((resolve, reject) => {
          const ch = spawn(process.execPath, [__filename, '--r2-parent-crash', root, String(rev)], {
            windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']
          });
          helperPid = ch.pid;
          let out = '', err = '';
          ch.stdout.on('data', d => out += d);
          ch.stderr.on('data', d => err += d);
          ch.on('error', reject);
          ch.on('close', code => {
            if (code !== 0) reject(new Error('parent crash helper exit ' + code + ': ' + err + out));
            else resolve(JSON.parse(out.trim().split('\n').pop()).parentId);
          });
        });
      } finally {
        try { fs.unlinkSync(holdFile); } catch {}
        if (helperPid) {
          for (const qn of ['queue-muse_web1', 'queue-doubao', 'queue-codebuddy']) {
            const qp = p.join(base, 'jobs', qn);
            if (!fs.existsSync(qp)) continue;
            for (const f of fs.readdirSync(qp)) {
              if (f.includes('-' + helperPid + '-')) try { fs.unlinkSync(p.join(qp, f)); } catch {}
            }
          }
        }
      }
      const parentJob = jobs.jobStatus({ id: parentId });
      assert.equal(parentJob.status, 'blocked');
      assert.equal(parentJob.stages[0].status, 'succeeded');
      assert.equal(parentJob.stages[1].roles[1].startedAt, undefined);
      const roleDir = p.join(jobs.jobDir(parentId), 'stage-1-role-0');
      const intentObj = JSON.parse(fs.readFileSync(p.join(roleDir, 'muse-drive-intent.json'), 'utf8'));
      return { parentId, parentJob, roleDir, intentObj };
    }

    function putValidRemoteForIntent(intentObj) {
      md.putPending(1, 'TSQ-' + intentObj.order.id + '.json', JSON.stringify(dq.buildOrderPacket(intentObj.order, intentObj.role, tsvSpec)));
      md.putDone(1, 'TSA-' + intentObj.order.id + '-timeline.tsv', tsvValid);
      md.putDone(1, 'TSR-' + intentObj.order.id + '.json', JSON.stringify({
        job: intentObj.order.id, slot: 1, ref: intentObj.role.ref,
        text: `timeline.tsv ${tsvBytes}字节 SHA256 ${tsvSha}`,
        artifact: { job: intentObj.order.id, slot: 1, ref: intentObj.role.ref, filename: 'timeline.tsv', format: 'tsv', bytes: tsvBytes, sha256: tsvSha }
      }));
    }

    // ------------------------------------------------------------
    // R2-2: Same-stage gating, invoked-role non-replay, half-written claim, 2-process race
    // ------------------------------------------------------------
    {
      // R2-2a: Same-stage sibling & downstream gate never run while target role fails reconciliation/artifact; succeed on retry
      const { parentId, intentObj } = await createDisconnectedStageParent();
      enqueueCalls = 0; siblingCalls = 0; gateCalls = 0;
      const recUnc = await call('recover_relay', { id: parentId, stage: 1, index: 0 });
      assert.ok(!recUnc.isError);
      const cUnc = await waitJobDone(recUnc.structuredContent.id);
      ok('R2-2a1 uncertain remote fails recovery target without starting same-stage sibling or downstream gate',
        cUnc.status === 'failed' && siblingCalls === 0 && gateCalls === 0 && enqueueCalls === 0 &&
        cUnc.stages[1].roles[1].status === 'blocked' && !cUnc.stages[1].roles[1].startedAt);

      // Now put remote TSQ + bad-cutpoint TSV -> target fails, sibling STILL not started!
      const badCutBuf = Buffer.from('S01\t0\t5000\t一\nS02\t5000\t10000\t二\n', 'utf8');
      const pendBadId = md.putPending(1, 'TSQ-' + intentObj.order.id + '.json', JSON.stringify(dq.buildOrderPacket(intentObj.order, intentObj.role, tsvSpec)));
      const badArtId = md.putDone(1, 'TSA-' + intentObj.order.id + '-timeline.tsv', badCutBuf);
      const badRecId = md.putDone(1, 'TSR-' + intentObj.order.id + '.json', JSON.stringify({
        job: intentObj.order.id, slot: 1, ref: intentObj.role.ref,
        text: `timeline.tsv ${badCutBuf.length}字节 SHA256 ${sha(badCutBuf)}`,
        artifact: { job: intentObj.order.id, slot: 1, ref: intentObj.role.ref, filename: 'timeline.tsv', format: 'tsv', bytes: badCutBuf.length, sha256: sha(badCutBuf) }
      }));
      const recBad = await call('recover_relay', { id: parentId, stage: 1, index: 0 });
      assert.ok(!recBad.isError);
      const cBad = await waitJobDone(recBad.structuredContent.id);
      md.files.delete(pendBadId); md.files.delete(badArtId); md.files.delete(badRecId);
      ok('R2-2a2 invalid attachment fails recovery target without starting same-stage sibling or downstream gate',
        cBad.status === 'failed' && siblingCalls === 0 && gateCalls === 0 && enqueueCalls === 0 && !cBad.stages[1].roles[1].startedAt);

      // Fix remote -> retry succeeds, sibling=1, gate=1, enqueue=0
      putValidRemoteForIntent(intentObj);
      const recOk = await call('recover_relay', { id: parentId, stage: 1, index: 0 });
      assert.ok(!recOk.isError);
      const cOk = await waitJobDone(recOk.structuredContent.id);
      const trOk = handoffs.inspect(jobs.jobDir(cOk.id), cOk);
      ok('R2-2a3 valid retry after target-only failures succeeds with sibling=1, gate=1, enqueue=0',
        cOk.status === 'succeeded' && siblingCalls === 1 && gateCalls === 1 && enqueueCalls === 0 && trOk.missing.length === 0);
    }

    {
      // R2-2b: Invoked-role non-replay (i: child failed on sibling after target succeeded; ii: child crashed with take-1-1.json on disk)
      const { parentId: pB1, intentObj: intB1 } = await createDisconnectedStageParent();
      putValidRemoteForIntent(intB1);
      siblingFailMode = true;
      const sibBefore = siblingCalls;
      const recB1 = await call('recover_relay', { id: pB1, stage: 1, index: 0 });
      assert.ok(!recB1.isError);
      const cB1 = await waitJobDone(recB1.structuredContent.id);
      siblingFailMode = false;
      assert.equal(cB1.status, 'failed');
      assert.equal(siblingCalls, sibBefore + 1);
      const retryB1 = await call('recover_relay', { id: pB1, stage: 1, index: 0 });
      ok('R2-2b1 blocks parent recovery once old child has invoked same-stage sibling role',
        retryB1.isError && siblingCalls === sibBefore + 1);

      const { parentId: pB2 } = await createDisconnectedStageParent();
      enqueueCalls = 0;
      const recB2 = await call('recover_relay', { id: pB2, stage: 1, index: 0 });
      assert.ok(!recB2.isError);
      const cB2Id = recB2.structuredContent.id;
      const cB2 = await waitJobDone(cB2Id);
      assert.equal(cB2.status, 'failed');
      // Simulate a sibling take-1-1.json left by a crashed child before status.json saved startedAt
      fs.writeFileSync(p.join(jobs.jobDir(cB2Id), 'take-1-1.json'), JSON.stringify({ run: cB2Id, stage: 1, index: 1 }));
      const retryB2 = await call('recover_relay', { id: pB2, stage: 1, index: 0 });
      const childrenB2 = jobs.listJobs().jobs.filter(j => j.parent?.id === pB2);
      ok('R2-2b2 blocks parent recovery when old child left take-1-1.json on disk',
        retryB2.isError && childrenB2.length === 1 && enqueueCalls === 0);
    }

    {
      // R2-2c: Half-written / crashed recovery claim recovery + negative check when real succeeded child exists
      // (i) 0-byte claim recovers cleanly
      const { parentId: pC1, intentObj: intC1 } = await createDisconnectedStageParent();
      putValidRemoteForIntent(intC1);
      fs.writeFileSync(p.join(jobs.jobDir(pC1), 'recovery-1-0.json'), '');
      enqueueCalls = 0; siblingCalls = 0; gateCalls = 0;
      const rC1 = await call('recover_relay', { id: pC1, stage: 1, index: 0 });
      assert.ok(!rC1.isError, rC1.content?.[0]?.text);
      const cC1 = await waitJobDone(rC1.structuredContent.id);
      ok('R2-2c1 0-byte half-written recovery claim recovers cleanly without re-sending',
        cC1.status === 'succeeded' && siblingCalls === 1 && gateCalls === 1 && enqueueCalls === 0);

      // (ii) Truncated JSON + leftover .draft cleans up and recovers
      const { parentId: pC2, intentObj: intC2 } = await createDisconnectedStageParent();
      putValidRemoteForIntent(intC2);
      const pC2Dir = jobs.jobDir(pC2);
      fs.writeFileSync(p.join(pC2Dir, 'recovery-1-0.json'), '{"id":"broken');
      fs.writeFileSync(p.join(pC2Dir, 'recovery-1-0.json.dead.draft'), '{"id":"partial"}');
      enqueueCalls = 0; siblingCalls = 0; gateCalls = 0;
      const rC2 = await call('recover_relay', { id: pC2, stage: 1, index: 0 });
      assert.ok(!rC2.isError, rC2.content?.[0]?.text);
      const cC2 = await waitJobDone(rC2.structuredContent.id);
      ok('R2-2c2 truncated recovery claim + leftover .draft cleans up and recovers cleanly',
        cC2.status === 'succeeded' && !fs.existsSync(p.join(pC2Dir, 'recovery-1-0.json.dead.draft')) &&
        siblingCalls === 1 && gateCalls === 1 && enqueueCalls === 0);

      // (iii) Exited process holding stale studio.lock + nlink=2 .draft + startupFailure child recovers cleanly
      const { parentId: pC3, intentObj: intC3 } = await createDisconnectedStageParent();
      putValidRemoteForIntent(intC3);
      const pC3Dir = jobs.jobDir(pC3);
      const claimC3 = p.join(pC3Dir, 'recovery-1-0.json');
      // Create a genuine startupFailure child using jobs.startJob with failing receipt
      const parentSnapshot = jobs.jobStatus({ id: pC3 });
      const pKeyC3 = handoffs.sha([handoffs.recipe(parentSnapshot), 1, 0, parentSnapshot.status, parentSnapshot.endedAt]);
      assert.throws(() => jobs.startJob({
        team: {
          id: parentSnapshot.teamId, name: parentSnapshot.teamName, goal: parentSnapshot.goal,
          stages: parentSnapshot.stages.map(s => ({ name: s.name, roles: s.roles.map(r => ({ name: r.name, node: r.node, model: r.requestedModel ?? r.model, task: r.task, access: r.access, ...(r.gate ? { gate: true } : {}), ...(r.artifactSpec ? { artifactSpec: r.artifactSpec } : {}) })) }))
        },
        task: parentSnapshot.task, relayDispatch: true,
        fromMuseReceipt: { dir: p.join(pC3Dir, 'stage-1-role-0'), i: 1, j: 0 },
        init: job => { job.parent = { id: pC3, digest: pKeyC3 }; },
        receipt: () => { throw new Error('simulated crash writing claim'); }
      }));
      // Also write 0-byte claim + hardlinked nlink=2 draft + stale studio.lock from exited process
      fs.writeFileSync(claimC3, '');
      fs.linkSync(claimC3, p.join(pC3Dir, 'recovery-1-0.json.crashed.draft'));
      await new Promise((resolve, reject) => {
        const ch = spawn(process.execPath, [__filename, '--r2-crash-lock', root, pC3], { windowsHide: true, timeout: 8000 });
        ch.on('error', reject);
        ch.on('exit', code => code === 0 ? resolve() : reject(new Error('crash lock helper exit ' + code)));
      });
      assert.ok(fs.existsSync(p.join(pC3Dir, 'studio.lock')), 'stale studio.lock should exist before recovery');
      enqueueCalls = 0; siblingCalls = 0; gateCalls = 0;
      const rC3 = await call('recover_relay', { id: pC3, stage: 1, index: 0 });
      assert.ok(!rC3.isError, rC3.content?.[0]?.text);
      const cC3 = await waitJobDone(rC3.structuredContent.id);
      const trC3 = handoffs.inspect(jobs.jobDir(cC3.id), cC3);
      ok('R2-2c3 recovers from stale exited lock + nlink=2 draft + startupFailure child cleanly',
        cC3.status === 'succeeded' && trC3.missing.length === 0 &&
        !fs.existsSync(p.join(pC3Dir, 'studio.lock')) &&
        !fs.existsSync(p.join(pC3Dir, 'recovery-1-0.json.crashed.draft')) &&
        siblingCalls === 1 && gateCalls === 1 && enqueueCalls === 0);

      // (iv) Negative safety: 0-byte claim when a real succeeded child ALREADY exists must BLOCK
      const pC3Children = jobs.listJobs().jobs.filter(j => j.parent?.id === pC3 && j.status === 'succeeded');
      assert.equal(pC3Children.length, 1);
      fs.writeFileSync(claimC3, '');
      siblingCalls = 0; gateCalls = 0;
      const blockedCorrupt = await call('recover_relay', { id: pC3, stage: 1, index: 0 });
      ok('R2-2c4 0-byte claim stays blocked when an actual succeeded child already exists',
        blockedCorrupt.isError && siblingCalls === 0 && gateCalls === 0);
    }

    {
      // R2-2d: Two simultaneous OS-process recovery requests produce at most ONE valid child
      async function runTwoProcessRace(corruptHalfWritten) {
        const { parentId, intentObj } = await createDisconnectedStageParent();
        putValidRemoteForIntent(intentObj);
        if (corruptHalfWritten) {
          fs.writeFileSync(p.join(jobs.jobDir(parentId), 'recovery-1-0.json'), '');
        }
        const snapFile = p.join(root, 'mock-drive-' + parentId + '.json');
        md.exportSnapshot(snapFile);
        const targetTs = Date.now() + 300;
        const spawnOne = () => new Promise((resolve, reject) => {
          const ch = spawn(process.execPath, [__filename, '--r2-race-worker', root, parentId, '1', String(targetTs)], {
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
        const results = await Promise.all([spawnOne(), spawnOne()]);
        const wins = results.filter(r => r.ok);
        const loses = results.filter(r => !r.ok);
        const logLines = fs.readFileSync(p.join(root, 'race-calls-' + parentId + '.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
        const nodeCalls = logLines.filter(x => x.type === 'node');
        const enqCalls = logLines.filter(x => x.type === 'enqueue');
        const wCalls = logLines.filter(x => x.type === 'driveWrite');
        const children = jobs.listJobs().jobs.filter(j => j.parent?.id === parentId);
        return { wins, loses, nodeCalls, enqCalls, wCalls, children };
      }

      const raceFresh = await runTwoProcessRace(false);
      ok('R2-2d1 two concurrent OS recovery processes produce 1 child, 1 sibling, 1 gate, 0 enqueue',
        raceFresh.wins.length === 1 && raceFresh.loses.length === 1 &&
        raceFresh.wins[0].finalStatus === 'succeeded' && raceFresh.children.length === 1 &&
        raceFresh.nodeCalls.filter(x => x.node === 'doubao').length === 1 &&
        raceFresh.nodeCalls.filter(x => x.node === 'codex_main').length === 1 &&
        raceFresh.enqCalls.length === 0 && raceFresh.wCalls.length === 0);

      const raceCorrupt = await runTwoProcessRace(true);
      ok('R2-2d2 two concurrent OS recovery processes on half-written claim produce 1 child and 0 enqueue',
        raceCorrupt.wins.length === 1 && raceCorrupt.loses.length === 1 &&
        raceCorrupt.wins[0].finalStatus === 'succeeded' && raceCorrupt.children.length === 1 &&
        raceCorrupt.nodeCalls.filter(x => x.node === 'doubao').length === 1 &&
        raceCorrupt.nodeCalls.filter(x => x.node === 'codex_main').length === 1 &&
        raceCorrupt.enqCalls.length === 0 && raceCorrupt.wCalls.length === 0);
    }

    // ------------------------------------------------------------
    // R2-3: Recomputed content digest check on initial readback & recovery reconcile
    // ------------------------------------------------------------
    {
      // R2-3a: Initial enqueue readback rejects tampered body even when remote keeps original digest
      const cTamperId = crypto.randomUUID();
      const cTamper = await call('cloud_order', { action: 'create', id: cTamperId, slot: 0, text: JSON.stringify({ team: 'co_spec_r2', task: '原任务文本', revision: rev }) });
      assert.ok(!cTamper.isError);
      const cTamperFolder = p.join(base, 'cloud-orders', cTamperId);
      uploadCalls = 0;
      md.setTamperUploadText(txt => {
        const obj = JSON.parse(txt);
        obj.task = '被远端篡改的指令'; // Keep obj.digest unchanged!
        return JSON.stringify(obj);
      });
      const tamperEnq = await call('cloud_order', { action: 'enqueueDrive', id: cTamperId, slot: 1, text: '{}' });
      md.setTamperUploadText(null);
      ok('R2-3a1 cloud_order initial readback recomputes digest and rejects tampered TSQ body without retry',
        tamperEnq.isError && uploadCalls === 1 && !fs.existsSync(p.join(cTamperFolder, '1.sent')) &&
        (await call('cloud_order', { action: 'read', id: cTamperId, slot: 0, text: '' })).structuredContent.status === 'unknown');

      // Also test relay initial enqueue readback with tampered artifactSpec.rows + unchanged digest
      const reqT = crypto.randomUUID();
      const dsBefore3 = downstreamCalls;
      uploadCalls = 0;
      md.setTamperUploadText(txt => {
        const obj = JSON.parse(txt);
        obj.artifactSpec.rows = 99; // Keep obj.digest unchanged!
        return JSON.stringify(obj);
      });
      const rTamper = await call('run_relay_teams', { teams: ['r2_stage_team'], task: '防篡改回读', revision: rev, request: reqT, routes: ['muse_web1/muse-drive'] });
      assert.ok(!rTamper.isError);
      const jTamper = await waitJobDone(rTamper.structuredContent.jobs[0].id);
      md.setTamperUploadText(null);
      const roleDirT = p.join(jobs.jobDir(jTamper.id), 'stage-1-role-0');
      ok('R2-3a2 relay initial readback rejects tampered TSQ artifactSpec without calling downstream',
        jTamper.status === 'failed' && uploadCalls === 1 &&
        !fs.existsSync(p.join(roleDirT, 'muse-drive-state.json')) && downstreamCalls === dsBefore3);

      // R2-3b: Recovery reconcile rejects tampered pending TSQ even when digest field matches
      // (i) cloud_order reconcile
      const coRecId = crypto.randomUUID();
      assert.ok(!(await call('cloud_order', { action: 'create', id: coRecId, slot: 0, text: JSON.stringify({ team: 'co_spec_r2', task: '对账原任务', revision: rev }) })).isError);
      const coRecDir = p.join(base, 'cloud-orders', coRecId);
      md.setFailUpload(true);
      assert.equal((await call('cloud_order', { action: 'enqueueDrive', id: coRecId, slot: 1, text: '{}' })).isError, true);
      md.setFailUpload(false);
      const coIntent = JSON.parse(fs.readFileSync(p.join(coRecDir, '1.drive-enqueue.intent.json'), 'utf8'));
      const tamperedPkt = dq.buildOrderPacket(coIntent.order, coIntent.role, coIntent.artifactSpec);
      tamperedPkt.task = '对账时发现远端被篡改'; // digest unchanged!
      const badPendCo = md.putPending(1, 'TSQ-' + coRecId + '.json', JSON.stringify(tamperedPkt));
      driveWrites = 0;
      const coReconcileBad = await call('cloud_order', { action: 'enqueueDrive', id: coRecId, slot: 1, text: '{}' });
      md.files.delete(badPendCo);
      ok('R2-3b1 cloud_order recovery reconcile rejects tampered pending TSQ body with driveWrites=0',
        coReconcileBad.isError && driveWrites === 0 && !fs.existsSync(p.join(coRecDir, '1.sent')));

      // (ii) jobs relay reconcile with tampered pending TSQ (task altered, digest unchanged)
      const { parentId: pR3, intentObj: intR3 } = await createDisconnectedStageParent();
      const badRelayPkt = dq.buildOrderPacket(intR3.order, intR3.role, tsvSpec);
      badRelayPkt.task = '注入新指令'; // digest unchanged!
      const badPendRelay = md.putPending(1, 'TSQ-' + intR3.order.id + '.json', JSON.stringify(badRelayPkt));
      driveWrites = 0; enqueueCalls = 0; siblingCalls = 0; gateCalls = 0;
      const recTamper = await call('recover_relay', { id: pR3, stage: 1, index: 0 });
      assert.ok(!recTamper.isError);
      const cTamperR3 = await waitJobDone(recTamper.structuredContent.id);
      md.files.delete(badPendRelay);
      ok('R2-3b2 relay recovery reconcile rejects tampered pending TSQ body without re-sending or calling sibling/gate',
        cTamperR3.status === 'failed' && driveWrites === 0 && enqueueCalls === 0 && siblingCalls === 0 && gateCalls === 0);

      // R2-3c: Recovery reconcile rejects invalid/wrong-ref TSR in done/ before proceeding
      const badTsr = md.putDone(1, 'TSR-' + intR3.order.id + '.json', JSON.stringify({
        job: intR3.order.id, slot: 1, ref: crypto.randomUUID(), text: '伪造 ref 回执'
      }));
      driveWrites = 0; enqueueCalls = 0; siblingCalls = 0; gateCalls = 0;
      const recBadTsr = await call('recover_relay', { id: pR3, stage: 1, index: 0 });
      assert.ok(!recBadTsr.isError);
      const cBadTsr = await waitJobDone(recBadTsr.structuredContent.id);
      md.files.delete(badTsr);
      ok('R2-3c relay recovery reconcile rejects wrong-ref TSR before calling sibling or downstream',
        cBadTsr.status === 'failed' && driveWrites === 0 && enqueueCalls === 0 && siblingCalls === 0 && gateCalls === 0);
    }

    // ------------------------------------------------------------
    // R2-4: Mobile TSM1 import rejects mandatory-attachment teams; plain-text import succeeds
    // ------------------------------------------------------------
    {
      const pkt = await fmt.make(1, '生成时间表或文本');
      const reply = { job: pkt.job, slot: 1, ref: pkt.ref, text: '完成｜已完成处理。' };
      const countBefore = (await call('cloud_order', { action: 'list', id: '', slot: 0, text: '' })).structuredContent.orders.length;
      const dsBefore = downstreamCalls;

      const badCheck = await call('cloud_order', {
        action: 'mobileCheck', id: '', slot: 0,
        text: JSON.stringify({ packet: pkt, reply, team: 'co_spec_r2', revision: rev, confirmed: false })
      });
      const badSave = await call('cloud_order', {
        action: 'mobileSave', id: '0'.repeat(64), slot: 0,
        text: JSON.stringify({ packet: pkt, reply, team: 'co_spec_r2', revision: rev, confirmed: true })
      });
      const countAfterBad = (await call('cloud_order', { action: 'list', id: '', slot: 0, text: '' })).structuredContent.orders.length;
      ok('R2-4a mobileCheck and mobileSave reject teams with mandatory attachment requirements',
        badCheck.isError && badSave.isError && countAfterBad === countBefore && downstreamCalls === dsBefore);

      const goodCheck = await call('cloud_order', {
        action: 'mobileCheck', id: '', slot: 0,
        text: JSON.stringify({ packet: pkt, reply, team: 'co_plain_r2', revision: rev, confirmed: false })
      });
      assert.ok(!goodCheck.isError, goodCheck.content?.[0]?.text);
      const goodSave = await call('cloud_order', {
        action: 'mobileSave', id: goodCheck.structuredContent.mark, slot: 0,
        text: JSON.stringify({ packet: pkt, reply, team: 'co_plain_r2', revision: rev, confirmed: true })
      });
      assert.ok(!goodSave.isError, goodSave.content?.[0]?.text);
      const mobRev = await call('cloud_order', { action: 'review', id: pkt.job, slot: 0, text: '' });
      assert.ok(!mobRev.isError);
      await waitJobDone(mobRev.structuredContent.reviewId);
      const mobView = (await call('cloud_order', { action: 'read', id: pkt.job, slot: 0, text: '' })).structuredContent;
      ok('R2-4b ordinary plain-text mobile import and review continue to work',
        mobView.origin === 'TSM1' && mobView.status === 'approved' && downstreamCalls === dsBefore + 1);
    }

    const report = {
      passed: checks.length,
      checks,
      external: 0,
      offlineIsolated: true
    };
    fs.writeFileSync(p.join(__dirname, '../evidence/ts-423-bfix-r2.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('PASS', checks.length, 'ts-423-bfix-r2 checks');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--r2-race-worker') {
  runRaceWorker().catch(e => { console.error(e.stack); process.exitCode = 1; });
} else if (process.argv[2] === '--r2-crash-lock') {
  runCrashLockHelper();
} else if (process.argv[2] === '--r2-parent-crash') {
  runParentCrashHelper().catch(e => { console.error(e.stack); process.exitCode = 1; });
} else {
  runMainSuite().catch(e => { console.error(e.stack); process.exitCode = 1; });
}
