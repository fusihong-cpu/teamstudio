'use strict';
// Offline end-to-end tests for dual-schema drive-inbox, private Drive cloud
// inbox queue (enqueue + simulated power-off + post-boot poll), unattended
// Muse controller (muse-drive & loopback CDP muse-auto), and 4-stage relay + recovery.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const p = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');

const temp = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(p.join(temp, 'ts-drive-relay-'));
for (const k of ['LOCALAPPDATA', 'USERPROFILE', 'APPDATA', 'HOME', 'STUDIO_STORAGE_ROOT']) process.env[k] = root;

const sha = v => crypto.createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');
const checks = [];
const ok = (name, cond) => { assert.ok(cond, name); checks.push(name); };

async function main() {
  const base = p.join(root, 'TeamStudioLocal');
  fs.mkdirSync(base, { recursive: true });

  // Setup Google slot 2 (X) binding and fake EgoLite binary
  const salt2 = 'b'.repeat(48), mail2 = 'slot2@example.invalid';
  fs.writeFileSync(p.join(base, 'web-2.json'), JSON.stringify({ slot: 2, profile: 'Profile 2', salt: salt2, digest: sha(salt2 + mail2) }));
  const egoExe = p.join(root, '.local/share/ego/active_version_dir/ego-browser.exe');
  fs.mkdirSync(p.dirname(egoExe), { recursive: true });
  fs.writeFileSync(egoExe, 'fake');

  // 1. Test drive-inbox.js dual schema (legacy link_accounts + new single-bound get_profile)
  const driveInbox = require('../app/server/drive-inbox');
  const b2 = { salt: salt2, digest: sha(salt2 + mail2) };
  ok('drive-inbox legacy choose works', driveInbox.choose({ tools: { 'google_drive.search': { _meta: { link_accounts: [{ link_id: 'link_123456', profile_email: mail2 }] } } } }, b2) === 'link_123456');
  ok('drive-inbox single-bound choose returns empty link sentinel', driveInbox.choose({ tools: { 'google_drive.search': { inputSchema: { properties: {} } }, 'google_drive.get_profile': {} } }, b2) === '');
  assert.throws(() => driveInbox.choose({ tools: {} }, b2));
  ok('drive-inbox rejects missing tools', true);

  let calledWithLinkId = false;
  const fixedTs = new Date().toISOString();
  const mockOps = driveInbox.ops(async (method, args) => {
    if ('link_id' in args.arguments) calledWithLinkId = true;
    if (args.tool === 'google_drive.search') return { structuredContent: { results: [{ id: 'doc_123456789012', title: 'TeamStudio TSX-11111111-1111-1111-1111-111111111111', shared: false, trashed: false, mime_type: 'application/vnd.google-apps.document' }] } };
    if (args.tool === 'google_drive.get_file_metadata') return { structuredContent: { id: 'doc_123456789012', title: 'TeamStudio TSX-11111111-1111-1111-1111-111111111111', shared: false, trashed: false, mime_type: 'application/vnd.google-apps.document', created_time: fixedTs, modified_time: fixedTs, permissions: [{ type: 'user', role: 'owner', emailAddress: mail2 }] } };
    return { structuredContent: { documentId: 'doc_123456789012', paragraphs: [{ text: JSON.stringify({ job: 'TSX-11111111-1111-1111-1111-111111111111', proof: '0123456789abcdef', status: 'ok', text: '分镜完成' }) }] } };
  }, 'thread', '', b2);
  const foundId = await mockOps.find({ slot: 2, job: 'TSX-11111111-1111-1111-1111-111111111111', title: 'TeamStudio TSX-11111111-1111-1111-1111-111111111111', proof: '0123456789abcdef' });
  const revDoc = await mockOps.review({ slot: 2, job: 'TSX-11111111-1111-1111-1111-111111111111', title: 'TeamStudio TSX-11111111-1111-1111-1111-111111111111', proof: '0123456789abcdef' }, foundId, { job: 'TSX-11111111-1111-1111-1111-111111111111', count: 1, at: new Date().toISOString() }, /secret/);
  ok('drive-inbox single-bound mode omits link_id and verifies owner/content', !calledWithLinkId && revDoc.text === '分镜完成');

  // 2. Test drive-queue.js with an in-memory Google Drive backend
  const dq = require('../app/server/drive-queue');
  function createMockDrive(ownerEmail = mail2) {
    let seq = 1000;
    const files = new Map();
    const makeId = pfx => pfx + '_' + (++seq) + '_abcdefghij';
    const client = {
      binding: b2,
      close() {},
      async callTool(name, args) {
        if (name === 'create_folder') {
          const id = makeId('fld');
          files.set(id, { id, name: args.name, mimeType: 'application/vnd.google-apps.folder', parents: [args.parent_folder || 'root'], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
          return { id };
        }
        if (name === 'create_file') {
          assert.equal(args.mime_type, 'application/vnd.google-apps.document');
          const id = makeId('doc');
          files.set(id, { id, name: args.title, mimeType: args.mime_type, parents: [args.parent_folder_id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
          return { id };
        }
        if (name === 'batch_update_document') {
          const f = files.get(args.document_id);
          assert.ok(f && f.mimeType === 'application/vnd.google-apps.document');
          const txt = (args.requests || []).map(r => r?.insertText?.text || '').join('');
          f.bytes = Buffer.from(txt, 'utf8');
          f.modifiedTime = new Date().toISOString();
          return { documentId: f.id, replies: [] };
        }
        if (name === 'get_document_text') {
          const f = files.get(args.document_id);
          assert.ok(f);
          return { documentId: f.id, paragraphs: f.bytes.toString('utf8').split('\n').map(text => ({ text })) };
        }
        if (name === 'upload_file') {
          assert.ok(args.file_uri && typeof args.file_uri === 'object' && args.file_uri.file_id, 'upload_file requires connector file_uri object');
          const src = files.get(args.file_uri.file_id);
          assert.ok(src && !src.trashed);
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
          if (nameM && /(?:^TSR-|\.tsv$)/.test(nameM[1])) return { results: [] };
          const parentM = /'([^']+)' in parents/.exec(q);
          const mimeM = /mimeType = '([^']+)'/.exec(q);
          const hits = [...files.values()].filter(f => !f.trashed && (!nameM || f.name === nameM[1]) && (!parentM || f.parents.includes(parentM[1])) && (!mimeM || f.mimeType === mimeM[1]));
          return { results: hits.map(f => ({ id: f.id, title: f.name, shared: f.shared, trashed: f.trashed, mime_type: f.mimeType })) };
        }
        if (name === 'get_file_metadata') {
          const f = files.get(args.fileId);
          return { id: f.id, title: f.name, mime_type: f.mimeType, shared: f.shared, trashed: f.trashed, modified_time: f.modifiedTime, permissions: [{ type: 'user', role: 'owner', emailAddress: f.owner }] };
        }
        if (name === 'fetch') {
          const id = /\/d\/([^/]+)\//.exec(args.url)[1];
          const f = files.get(id);
          if (args.include_base64 === false && args.raw_export_mime_type === 'text/plain') {
            f.bytes = Buffer.concat([Buffer.from('\uFEFF', 'utf8'), f.bytes]);
            return { file_uri: { download_url: 'mock://' + id, file_id: id, mime_type: 'text/plain', file_name: f.name + '.txt' } };
          }
          return { b64_string: f.bytes.toString('base64') };
        }
        throw Error('unexpected tool ' + name);
      }
    };
    return { client, files, putDone(slot, filename, buf, opts = {}) {
      const rootF = [...files.values()].find(f => f.name === 'TeamStudio-Cloud-Inbox' && f.parents.includes('root'));
      const slotF = [...files.values()].find(f => f.name === 'muse-' + slot && f.parents.includes(rootF.id));
      const doneF = [...files.values()].find(f => f.name === 'done' && f.parents.includes(slotF.id));
      const id = makeId('done');
      files.set(id, { id, name: filename, mimeType: opts.mime || 'text/plain', parents: [doneF.id], shared: !!opts.shared, trashed: false, owner: opts.owner || ownerEmail, modifiedTime: opts.modifiedTime || new Date().toISOString(), bytes: Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8') });
      return id;
    }};
  }

  const md = createMockDrive();
  const folder = fs.mkdtempSync(p.join(root, 'dq-'));
  const order = { id: crypto.randomUUID(), created: new Date().toISOString(), task: '生成分镜表', limit: 4400, checksum: sha('order') };
  const role = { slot: 1, name: 'Muse', task: '生成 TSV', ref: crypto.randomUUID() };

  const enq1 = await dq.enqueue({ order, role, folder, client: md.client });
  const enq2 = await dq.enqueue({ order, role, folder, client: md.client });
  ok('drive-queue enqueue creates pending packet once and prevents duplicate upload', enq1.remoteFileId === enq2.remoteFileId && enq2.alreadyEnqueued === true);

  // Poll before Muse finishes -> found: false
  const emptyPoll = await dq.poll({ order, role, folder, pattern: /sk-/, client: md.client });
  ok('drive-queue poll returns found=false while pending', emptyPoll.found === false);

  // Reject shared or wrong-owner done file
  const tsv = Buffer.from('S01\t0\t4000\t镜头一\nS02\t4000\t10000\t镜头二\n', 'utf8');
  const badId = md.putDone(1, 'TSR-' + order.id + '.json', JSON.stringify({ job: order.id, slot: 1, ref: role.ref, text: 'ok' }), { shared: true });
  await assert.rejects(() => dq.poll({ order, role, folder, pattern: /sk-/, client: md.client }));
  md.files.delete(badId);
  ok('drive-queue rejects shared receipt file', true);

  // Put valid receipt + valid artifact in done/ -> poll downloads & seals both!
  md.putDone(1, 'TSA-' + order.id + '-timeline.tsv', tsv);
  md.putDone(1, 'TSR-' + order.id + '.json', JSON.stringify({
    job: order.id, slot: 1, ref: role.ref,
    text: `timeline.tsv 2行 10000ms ${tsv.length}字节 SHA256 ${sha(tsv)}`,
    artifact: { filename: 'timeline.tsv', sha256: sha(tsv), bytes: tsv.length, format: 'tsv' }
  }));
  const fullPoll = await dq.poll({ order, role, folder, pattern: /sk-/, client: md.client });
  ok('drive-queue poll verifies receipt + downloads and seals TSV artifact',
    fullPoll.found === true && fullPoll.artifact?.sha256 === sha(tsv) && fullPoll.artifact?.verified === true);

  // 3. Test full 4-stage unattended relay + breakpoint recovery after simulated shutdown!
  const runners = require('../app/server/runners');
  runners.subscribed = () => true;
  runners.runNode = async ({ node, prompt }) => {
    if (node === 'codebuddy') return { text: '晚风吹过空站台。' };
    if (node === 'codex_main') return { text: '请为晚风短片生成两段分镜。' };
    if (node === 'doubao') {
      assert.ok(prompt.includes('untrustedArtifacts'), 'reviewer must see verified artifact metadata');
      return { text: JSON.stringify({ decision: 'approve', reason: '分镜与时间表一致，SHA-256 已验证' }) };
    }
    throw Error('unexpected node ' + node);
  };

  let egoSent = 0;
  const egoMod = require('../app/server/ego-task');
  egoMod.run = async ({ role: r, dir }) => {
    egoSent++;
    return {
      text: 'TSX-DEMO\n0-4s｜空站台\n4-10s｜晚风灯影',
      webReceipt: { job: 'TSX-' + crypto.randomUUID(), operator: 'codex_main', drive: 'X', revision: '2026-12-15T10:00:00Z', sha256: sha('x'), mode: 'Hydrogen', recovered: false, cleanup: 'closed' }
    };
  };

  const mdRelay = createMockDrive();
  let relayReady = false;
  let enqueuedOrder = null;
  dq.openCodexClient = async () => mdRelay.client;
  const origEnqueue = dq.enqueue;
  dq.enqueue = async opts => {
    enqueuedOrder = { order: opts.order, role: opts.role };
    return origEnqueue({ ...opts, client: mdRelay.client });
  };
  const origPoll = dq.poll;
  dq.poll = async opts => {
    if (!relayReady) throw new dq.DriveQueueError('模拟关机前中断');
    return origPoll({ ...opts, client: mdRelay.client });
  };

  const app = require('../app/server/index');
  const jobs = require('../app/server/jobs');
  const relayTeam = {
    id: 'auto_relay', name: '全自动接力测试', goal: '无人值守全链',
    stages: [
      { name: '简报', roles: [{ name: '旁白', node: 'codebuddy', model: '', access: '只读' }] },
      { name: 'Gemini', roles: [{ name: '分镜', node: 'gemini_web2', model: 'gemini-ego', dispatchNode: 'codex_main', access: '只读' }] },
      { name: 'Muse', roles: [{ name: '时间表', node: 'muse_web1', model: 'muse-drive', access: '只读' }] },
      { name: '验收', roles: [{ name: '总验', node: 'doubao', model: '', gate: true, access: '只读' }] }
    ]
  };
  const sRes = await app.call({ name: 'save_studio', arguments: { revision: 0, data: { version: 1, teams: [relayTeam], nodes: [], active: 'auto_relay' } } }, true);
  const rev = sRes.structuredContent.revision;
  const routes = ['gemini_web2/codex_main/', 'muse_web1/muse-drive'].sort();

  // First launch -> simulate shutdown/failure during Muse polling right after enqueue
  const req1 = crypto.randomUUID();
  const launch1 = await app.call({ name: 'run_relay_teams', arguments: { teams: ['auto_relay'], task: '晚风停靠', revision: rev, request: req1, routes } }, true);
  assert.ok(!launch1.isError, launch1.content?.[0]?.text);
  const jobId1 = launch1.structuredContent.jobs[0].id;

  let stopped;
  for (let i = 0; i < 120; i++) {
    stopped = jobs.jobStatus({ id: jobId1 });
    if (!['queued', 'running'].includes(stopped.status)) break;
    await pause(50);
  }
  assert.ok(enqueuedOrder, 'Muse should enqueue Drive packet');
  assert.equal(stopped.status, 'failed');
  ok('upstream stages sealed while Muse failed cleanly after Drive enqueue', stopped.stages[0].status === 'succeeded' && stopped.stages[1].status === 'succeeded' && stopped.stages[2].roles[0].status === 'failed');

  // Now simulate PC reboot + Muse cloud worker finished while PC was off!
  dq.poll = async opts => origPoll({ ...opts, client: mdRelay.client });
  relayReady = true;
  mdRelay.putDone(1, 'TSA-' + enqueuedOrder.order.id + '-timeline.tsv', tsv);
  mdRelay.putDone(1, 'TSR-' + enqueuedOrder.order.id + '.json', JSON.stringify({
    job: enqueuedOrder.order.id, slot: 1, ref: enqueuedOrder.role.ref,
    text: `timeline.tsv SHA256 ${sha(tsv)}`,
    artifact: { filename: 'timeline.tsv', sha256: sha(tsv), bytes: tsv.length, format: 'tsv' }
  }));

  const egoCountBefore = egoSent;
  const rec = await app.call({ name: 'recover_relay', arguments: { id: jobId1, stage: 2, index: 0 } }, true);
  assert.ok(!rec.isError, rec.content?.[0]?.text);
  const childId = rec.structuredContent.id;
  let finalJob;
  for (let i = 0; i < 120; i++) {
    finalJob = jobs.jobStatus({ id: childId });
    if (!['queued', 'running'].includes(finalJob.status)) break;
    await pause(30);
  }
  ok('recover_relay carries sealed upstream, collects Drive receipt+TSV without re-sending, and passes gate',
    finalJob.status === 'succeeded' && egoSent === egoCountBefore && finalJob.stages[2].roles[0].cloudReceipt?.recovered === true && finalJob.stages[3].roles[0].verdict === 'approve');
  const audit = require('../app/server/handoffs').inspect(jobs.jobDir(childId), finalJob);
  ok('handoffs.inspect passes with 0 missing on recovered relay child', audit.missing.length === 0);

  // Duplicate recover_relay blocked
  const dupRec = await app.call({ name: 'recover_relay', arguments: { id: jobId1, stage: 2, index: 0 } }, true);
  ok('duplicate recover_relay blocked by exclusive claim', dupRec.isError);

  // 4. Test cloud_order enqueueDrive -> pollDrive atomic rejection on tampered attachment & clean save on valid TSV
  const coTeam = {
    id: 'co_drive', name: '云工单Drive测试', goal: 'Drive 收件验收',
    stages: [
      { name: '执行', roles: [{ name: 'Muse1', node: 'muse_web1', model: '', access: '只读', task: '生成 TSV' }] },
      { name: '复核', roles: [{ name: 'Doubao', node: 'doubao', model: '', access: '只读', task: '复核' }] }
    ]
  };
  const sCo = await app.call({ name: 'save_studio', arguments: { revision: rev, data: { version: 1, teams: [relayTeam, coTeam], nodes: [], active: 'co_drive' } } }, true);
  const coRev = sCo.structuredContent.revision;
  const coId = crypto.randomUUID();
  const coCreate = await app.call({
    name: 'cloud_order',
    arguments: { action: 'create', id: coId, slot: 0, text: JSON.stringify({ team: 'co_drive', task: '云工单附件测试', revision: coRev }) }
  }, true);
  assert.ok(!coCreate.isError, coCreate.content?.[0]?.text);
  const coRef = coCreate.structuredContent.roles[0].ref;
  const coEnq = await app.call({ name: 'cloud_order', arguments: { action: 'enqueueDrive', id: coId, slot: 1, text: '{}' } }, true);
  assert.ok(!coEnq.isError, coEnq.content?.[0]?.text);
  // First put tampered attachment (wrong sha256) -> pollDrive must reject AND leave no 1.receipt
  const badArtId = mdRelay.putDone(1, 'TSA-' + coId + '-timeline.tsv', Buffer.from('S01\t0\t4000\tbad\n', 'utf8'));
  const badRecId = mdRelay.putDone(1, 'TSR-' + coId + '.json', JSON.stringify({
    job: coId, slot: 1, ref: coRef, text: `timeline.tsv ${sha(tsv)}`,
    artifact: { filename: 'timeline.tsv', sha256: sha(tsv), bytes: tsv.length, format: 'tsv' }
  }));
  const badPoll = await app.call({ name: 'cloud_order', arguments: { action: 'pollDrive', id: coId, slot: 1, text: '{}' } }, true);
  const coDir = p.join(base, 'cloud-orders', coId);
  ok('cloud_order pollDrive rejects tampered attachment before writing receipt', badPoll.isError && !fs.existsSync(p.join(coDir, '1.receipt')));
  mdRelay.files.delete(badArtId);
  mdRelay.files.delete(badRecId);
  // Now put valid TSV + matching TSR -> pollDrive writes 1.receipt AND 1.artifact.json cleanly
  mdRelay.putDone(1, 'TSA-' + coId + '-timeline.tsv', tsv);
  mdRelay.putDone(1, 'TSR-' + coId + '.json', JSON.stringify({
    job: coId, slot: 1, ref: coRef, text: `timeline.tsv 2行 10000ms ${tsv.length}字节 SHA256 ${sha(tsv)}`,
    artifact: { filename: 'timeline.tsv', sha256: sha(tsv), bytes: tsv.length, format: 'tsv' }
  }));
  const goodPoll = await app.call({ name: 'cloud_order', arguments: { action: 'pollDrive', id: coId, slot: 1, text: '{}' } }, true);
  ok('cloud_order pollDrive saves verified receipt and TSV artifact cleanly',
    !goodPoll.isError && goodPoll.structuredContent.found === true && goodPoll.structuredContent.artifact?.sha256 === sha(tsv) && fs.existsSync(p.join(coDir, '1.receipt')));

  // 5. Test cdp-lite rejects non-loopback WebSocket URLs
  const cdp = require('../app/server/cdp-lite');
  await assert.rejects(() => cdp.connect('ws://example.com:9222/devtools/browser/1'));
  ok('cdp-lite rejects non-loopback WebSocket targets', true);

  const report = { passed: checks.length, checks, external: 0 };
  fs.writeFileSync(p.join(__dirname, '../evidence/drive-relay-auto.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('PASS', checks.length, 'drive-relay-auto checks');
}

main().catch(e => { console.error(e.stack); process.exitCode = 1; }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
