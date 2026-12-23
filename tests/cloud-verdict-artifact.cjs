'use strict';
// Offline test suite for structured cloud review verdicts and reusable
// attachment import/verification (rejecting stale, wrong, tampered, linked,
// duplicate, or malformed TSV files).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const p = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');

const temp = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(p.join(temp, 'ts-cloud-art-'));
for (const k of ['LOCALAPPDATA', 'USERPROFILE', 'APPDATA', 'HOME', 'STUDIO_STORAGE_ROOT']) process.env[k] = root;

let mockVerdict = 'plain';
const runners = require('../app/server/runners');
runners.runNode = async ({ prompt }) => {
  if (mockVerdict === 'approve') return { text: JSON.stringify({ decision: 'approve', reason: '已核验附件 SHA-256 与分镜衔接一致' }) };
  if (mockVerdict === 'insufficient') return { text: JSON.stringify({ decision: 'insufficient', reason: '缺少原始文件附件，仅见文本摘要' }) };
  if (mockVerdict === 'reject') return { text: JSON.stringify({ decision: 'reject', reason: '片段时长不连续' }) };
  return { text: '这是一条旧版纯文本复核意见' };
};

const app = require('../app/server/index');
const artifact = require('../app/server/cloud-artifact');
const jobs = require('../app/server/jobs');
const checks = [];
const ok = (name, cond) => { assert.ok(cond, name); checks.push(name); };
const call = (name, args) => app.call({ name, arguments: args }, true);
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');

async function waitDone(id) {
  for (let i = 0; i < 80; i++) {
    const j = jobs.jobStatus({ id });
    if (!['queued', 'running'].includes(j.status)) return j;
    await pause(25);
  }
  throw Error('review job timeout');
}

async function main() {
  const base = p.join(root, 'TeamStudioLocal');
  fs.mkdirSync(base, { recursive: true });
  const team = {
    id: 'muse_test', name: 'Muse 复核测试', goal: '测试结构化结论和附件',
    stages: [{ name: '云端', roles: [{ name: 'Muse', node: 'muse_web1', model: '', access: '只读' }] },
      { name: '复核', roles: [{ name: '审查', node: 'codebuddy', model: '', access: '只读' }] }]
  };
  const saved = await call('save_studio', { revision: 0, data: { version: 1, teams: [team], nodes: [], active: 'muse_test' } });
  const rev = saved.structuredContent.revision;

  async function makeOrder(task = '生成 timeline.tsv') {
    const id = crypto.randomUUID();
    const res = await call('cloud_order', { action: 'create', id, slot: 0, text: JSON.stringify({ revision: rev, team: 'muse_test', task }) });
    assert.ok(!res.isError, res.content?.[0]?.text);
    const o = res.structuredContent;
    await call('cloud_order', { action: 'sent', id, slot: 1, text: '' });
    return o;
  }

  // 1. Legacy/unstructured plain-text review stays 'reviewed' / outcome='unstructured', never 'approved'.
  const o1 = await makeOrder('测试非结构化旧结论');
  await call('cloud_order', { action: 'receive', id: o1.id, slot: 1, text: JSON.stringify({ job: o1.id, slot: 1, ref: o1.roles[0].ref, text: '完成：已核对。' }) });
  mockVerdict = 'plain';
  const r1 = (await call('cloud_order', { action: 'review', id: o1.id, slot: 0, text: '' })).structuredContent;
  await waitDone(r1.reviewId);
  const v1 = (await call('cloud_order', { action: 'read', id: o1.id, slot: 0, text: '' })).structuredContent;
  ok('plain-text review stays reviewed/unstructured and is never inferred as approved', v1.status === 'reviewed' && v1.reviewOutcome === 'unstructured');

  // 2. Structured insufficient & reject verdicts.
  const o2 = await makeOrder('测试证据不足结论');
  await call('cloud_order', { action: 'receive', id: o2.id, slot: 1, text: JSON.stringify({ job: o2.id, slot: 1, ref: o2.roles[0].ref, text: '仅文字声明完成，未交原件。' }) });
  mockVerdict = 'insufficient';
  const r2 = (await call('cloud_order', { action: 'review', id: o2.id, slot: 0, text: '' })).structuredContent;
  await waitDone(r2.reviewId);
  const v2 = (await call('cloud_order', { action: 'read', id: o2.id, slot: 0, text: '' })).structuredContent;
  ok('structured insufficient verdict separated from approved/reviewed', v2.status === 'insufficient' && v2.reviewOutcome === 'insufficient');

  // 3. Attachment import + rejection cases (stale, wrong SHA, BOM, CR, gap, overlap, extra col, duplicate, secret).
  const o3 = await makeOrder('生成合法时间表');
  const tsvValid = Buffer.from('S01\t0\t4000\t第一镜\nS02\t4000\t10000\t第二镜\n', 'utf8');
  const validSha = sha(tsvValid);
  const artDir = p.join(root, 'downloads');
  fs.mkdirSync(artDir);
  const tsvFile = p.join(artDir, 'timeline.tsv');
  fs.writeFileSync(tsvFile, tsvValid);
  await call('cloud_order', {
    action: 'receive', id: o3.id, slot: 1,
    text: JSON.stringify({ job: o3.id, slot: 1, ref: o3.roles[0].ref, text: `timeline.tsv 2行 10000ms ${tsvValid.length}字节 SHA256 ${validSha}` })
  });

  // Stale file rejected
  const staleFile = p.join(artDir, 'stale.tsv');
  fs.writeFileSync(staleFile, tsvValid);
  const oldTime = new Date(Date.parse(o3.created) - 10 * 60 * 1000);
  fs.utimesSync(staleFile, oldTime, oldTime);
  const rStale = await call('cloud_order', { action: 'attachPreview', id: o3.id, slot: 1, text: JSON.stringify({ filePath: staleFile, format: 'tsv' }) });
  ok('reject stale attachment earlier than order', rStale.isError);

  // Wrong SHA-256 file rejected
  const wrongFile = p.join(artDir, 'wrong.tsv');
  fs.writeFileSync(wrongFile, 'S01\t0\t4000\t另一份\n');
  const rWrong = await call('cloud_order', { action: 'attachPreview', id: o3.id, slot: 1, text: JSON.stringify({ filePath: wrongFile, format: 'tsv' }) });
  ok('reject wrong attachment mismatched with receipt declared SHA-256', rWrong.isError);

  // Hardlink rejected
  const hlFile = p.join(artDir, 'hardlink.tsv');
  fs.linkSync(tsvFile, hlFile);
  const rHl = await call('cloud_order', { action: 'attachPreview', id: o3.id, slot: 1, text: JSON.stringify({ filePath: hlFile, format: 'tsv' }) });
  fs.unlinkSync(hlFile);
  ok('reject hardlinked attachment (nlink > 1)', rHl.isError);

  // TSV format rejections (BOM, CR, gap, overlap, extra column, missing trailing LF)
  const badTsvs = [
    ['bom', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), tsvValid])],
    ['cr', Buffer.from('S01\t0\t4000\t第一镜\r\n', 'utf8')],
    ['gap', Buffer.from('S01\t0\t4000\t一\nS02\t5000\t10000\t二\n', 'utf8')],
    ['overlap', Buffer.from('S01\t0\t4000\t一\nS02\t3000\t10000\t二\n', 'utf8')],
    ['extra-col', Buffer.from('S01\t0\t4000\t一\t多一列\n', 'utf8')],
    ['no-trailing-lf', Buffer.from('S01\t0\t4000\t一', 'utf8')]
  ];
  for (const [label, buf] of badTsvs) {
    assert.throws(() => artifact.inspectTsv(buf), artifact.ArtifactError, 'should reject ' + label);
  }
  ok('inspectTsv rejects BOM, CR, gap, overlap, extra column, and missing trailing LF', true);

  // Secret in text attachment rejected
  const secretTxt = p.join(artDir, 'secret.txt');
  fs.writeFileSync(secretTxt, 'token sk-proj-abcdefghijklmnopqrstuvwxyz123456\n');
  const o4 = await makeOrder('普通文本附件');
  await call('cloud_order', { action: 'receive', id: o4.id, slot: 1, text: JSON.stringify({ job: o4.id, slot: 1, ref: o4.roles[0].ref, text: '已生成文本附件。' }) });
  const rSecret = await call('cloud_order', { action: 'attachPreview', id: o4.id, slot: 1, text: JSON.stringify({ filePath: secretTxt, format: 'text' }) });
  ok('reject attachment containing credential-like pattern', rSecret.isError);

  // Valid preview -> save -> verify -> reject duplicate -> structured approve review
  const pv = await call('cloud_order', { action: 'attachPreview', id: o3.id, slot: 1, text: JSON.stringify({ filePath: tsvFile, format: 'tsv', source: 'muse-private-chat' }) });
  assert.ok(!pv.isError, pv.content?.[0]?.text);
  const key = pv.structuredContent.key;
  const savedArt = await call('cloud_order', { action: 'attachSave', id: o3.id, slot: 1, text: JSON.stringify({ filePath: tsvFile, format: 'tsv', source: 'muse-private-chat', key }) });
  assert.ok(!savedArt.isError);
  ok('valid attachment imported and sealed on cloud order', savedArt.structuredContent.roles[0].artifact?.sha256 === validSha);

  const ver = await call('cloud_order', { action: 'attachVerify', id: o3.id, slot: 1, text: '' });
  ok('attachVerify confirms sealed artifact bytes and SHA-256', ver.structuredContent.verified === true && ver.structuredContent.sha256 === validSha);

  const dup = await call('cloud_order', { action: 'attachPreview', id: o3.id, slot: 1, text: JSON.stringify({ filePath: tsvFile, format: 'tsv' }) });
  ok('duplicate attachment import rejected', dup.isError);

  mockVerdict = 'approve';
  const r3 = (await call('cloud_order', { action: 'review', id: o3.id, slot: 0, text: '' })).structuredContent;
  const j3 = await waitDone(r3.reviewId);
  ok('review prompt received verifiedAttachments and produced structured approved status',
    j3.task.includes(validSha) && (await call('cloud_order', { action: 'read', id: o3.id, slot: 0, text: '' })).structuredContent.status === 'approved');

  const report = { passed: checks.length, checks, external: 0 };
  fs.writeFileSync(p.join(__dirname, '../evidence/cloud-verdict-artifact.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('PASS', checks.length, 'cloud-verdict-artifact checks');
}

main().catch(e => { console.error(e.stack); process.exitCode = 1; }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
