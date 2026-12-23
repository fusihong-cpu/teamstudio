'use strict';
// C1 offline harness: real FFmpeg decoding via creative.js, waitForArtifact,
// jobs.js integration with a local stub downstream gate, and negative/cancel checks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const p = require('node:path');
const crypto = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');

function argVal(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= process.argv.length) throw new Error('Missing flag ' + flag);
  return process.argv[idx + 1];
}

const isoRoot = p.resolve(argVal('--root'));
const samplesDir = p.resolve(argVal('--samples'));
const outPath = p.resolve(argVal('--out'));
const denyNetwork = () => { throw new Error('unexpected network operation during media test'); };
require('node:net').Socket.prototype.connect = denyNetwork;
require('node:net').Server.prototype.listen = denyNetwork;
global.fetch = global.WebSocket = denyNetwork;

for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'STUDIO_STORAGE_ROOT']) {
  process.env[k] = isoRoot;
}

const mediaCfg = p.join(isoRoot, 'TeamStudioLocal', 'media-runtime.json');
assert.ok(fs.existsSync(mediaCfg), 'Isolated media-runtime.json missing: ' + mediaCfg);

const shaFile = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function main() {
  const checks = [];
  const metrics = [];
  const negativeResults = [];
  let truncatedWavObservation = null;
  let downstreamCalls = 0;
  let lastGatePrompt = '';
  const ok = (name, cond, detail) => {
    assert.ok(cond, name + (detail ? ' :: ' + detail : ''));
    checks.push(name);
  };

  // Inject local stub downstream runner BEFORE requiring jobs.js so destructured
  // `const { runNode } = require('./runners.js')` picks up our stub.
  const runners = require('../app/server/runners');
  runners.subscribed = () => true;
  runners.runNode = async ({ node, prompt }) => {
    downstreamCalls++;
    lastGatePrompt = prompt;
    if (node === 'doubao') {
      return {
        text: JSON.stringify({ decision: 'approve', reason: 'C1 离线替身复核通过' }),
        provider: node
      };
    }
    throw new Error('Unexpected downstream node: ' + node);
  };

  const creative = require('../app/server/creative');
  const jobs = require('../app/server/jobs');
  const handoffs = require('../app/server/handoffs');

  // ------------------------------------------------------------------
  // Part A: Direct creative.inspect across flow_music, flow_video, pomelli, stitch_ui
  // ------------------------------------------------------------------
  const inspectCases = [
    { node: 'flow_music', file: 'deliverable.wav', sample: 'sine.wav', kind: '可解码音频', format: 'wav', minSec: 0.8, sampleRate: 44100 },
    { node: 'flow_music', file: 'deliverable.mp3', sample: 'sine.mp3', kind: '可解码音频', format: 'mp3', minSec: 0.8, sampleRate: 44100 },
    { node: 'flow_video', file: 'deliverable.mp4', sample: 'color.mp4', kind: '可解码视频', format: 'mp4', minSec: 0.7, width: 320, height: 240 },
    { node: 'flow_video', file: 'deliverable.mov', sample: 'color.mov', kind: '可解码视频', format: 'mov', minSec: 0.7, width: 320, height: 240 },
    { node: 'pomelli', file: 'deliverable.png', sample: 'card.png', kind: '可解码图片', format: 'png', width: 240, height: 160 },
    { node: 'pomelli', file: 'deliverable.jpg', sample: 'card.jpg', kind: '可解码图片', format: 'jpg', width: 240, height: 160 },
    { node: 'pomelli', file: 'deliverable.webp', sample: 'card.webp', kind: '可解码图片', format: 'webp', width: 240, height: 160 },
    { node: 'pomelli', file: 'deliverable.mp4', sample: 'color.mp4', kind: '可解码视频', format: 'mp4', minSec: 0.7, width: 320, height: 240 },
    { node: 'stitch_ui', file: 'deliverable.html', sample: 'page.html', kind: '网页源码，只核结构，未执行', format: 'html' },
    { node: 'stitch_ui', file: 'deliverable.png', sample: 'card.png', kind: '原型截图，仅静态预览', format: 'png', width: 240, height: 160 },
    { node: 'stitch_ui', file: 'deliverable.jpg', sample: 'card.jpg', kind: '原型截图，仅静态预览', format: 'jpg', width: 240, height: 160 },
    { node: 'stitch_ui', file: 'deliverable.webp', sample: 'card.webp', kind: '原型截图，仅静态预览', format: 'webp', width: 240, height: 160 }
  ];

  const directRoot = p.join(isoRoot, 'direct-inspect');
  fs.mkdirSync(directRoot, { recursive: true, mode: 0o700 });
  for (let idx = 0; idx < inspectCases.length; idx++) {
    const tc = inspectCases[idx];
    const dir = p.join(directRoot, 'case-' + idx);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dest = p.join(dir, tc.file);
    fs.copyFileSync(p.join(samplesDir, tc.sample), dest);
    const expectedSize = fs.statSync(dest).size;
    const expectedSha = shaFile(dest);
    const info = await creative.inspect(dir, tc.file, tc.node, new AbortController().signal);
    assert.equal(info.bytes, expectedSize);
    assert.equal(info.sha256, expectedSha);
    assert.equal(info.format, tc.format);
    assert.equal(info.kind, tc.kind);
    assert.equal('verified' in info, false);
    if (tc.minSec !== undefined) assert.ok(info.seconds >= tc.minSec, tc.node + ' ' + tc.format + ' seconds=' + info.seconds);
    if (tc.sampleRate !== undefined) assert.equal(info.sampleRate, tc.sampleRate);
    if (tc.width !== undefined) {
      assert.equal(info.width, tc.width);
      assert.equal(info.height, tc.height);
    }
    if (tc.format === 'html') {
      assert.equal(globalThis.__c1_html_exec, undefined);
    }
    metrics.push({ phase: 'direct_inspect', node: tc.node, ...info });
    ok(`A-${idx + 1} direct creative.inspect ${tc.node} ${tc.file}`, true);
  }

  // ------------------------------------------------------------------
  // Part B: Direct creative.waitForArtifact across all 4 nodes
  // ------------------------------------------------------------------
  const waitCases = [
    { node: 'flow_music', target: 'deliverable.mp3', sample: 'sine.mp3', kind: '可解码音频' },
    { node: 'flow_video', target: 'deliverable.mp4', sample: 'color.mp4', kind: '可解码视频' },
    { node: 'pomelli', target: 'deliverable.webp', sample: 'card.webp', kind: '可解码图片' },
    { node: 'stitch_ui', target: 'deliverable.html', sample: 'page.html', kind: '网页源码，只核结构，未执行' }
  ];

  for (const wc of waitCases) {
    const jobWrap = p.join(isoRoot, 'wait-wrap-' + wc.node);
    const workdir = p.join(jobWrap, 'stage-0-role-0');
    fs.mkdirSync(workdir, { recursive: true, mode: 0o700 });
    const role = { name: '直接测试-' + wc.node, node: wc.node };
    const ctl = new AbortController();
    let placed = false;
    const pRun = creative.waitForArtifact({
      role,
      dir: workdir,
      material: 'C1 直接 waitForArtifact 测试 ' + wc.node,
      signal: ctl.signal,
      check: () => {},
      save: () => {
        if (!placed && role.creation?.folder) {
          placed = true;
          const dest = p.join(role.creation.folder, wc.target);
          fs.copyFileSync(p.join(samplesDir, wc.sample), dest);
          const past = new Date(Date.now() - 3500);
          fs.utimesSync(dest, past, past);
        }
      },
      wait: ms => pause(Math.min(ms, 20))
    });
    const out = await pRun;
    const verifiedFile = p.join(workdir, 'creative-verified.json');
    assert.ok(fs.existsSync(verifiedFile), 'creative-verified.json missing');
    assert.ok(fs.existsSync(p.join(workdir, 'creative-order.json')), 'creative-order.json missing');
    assert.equal(role.taskPhase, 'fileReady');
    assert.equal(out.artifact.kind, wc.kind);
    assert.equal('verified' in out.artifact, false);
    assert.equal(out.artifact.sha256, shaFile(p.join(workdir, 'exports', wc.target)));
    assert.ok(out.text.includes('本机文件验收记录') && !out.text.includes('"verified"'));
    metrics.push({ phase: 'direct_waitForArtifact', node: wc.node, ...out.artifact });
    ok(`B direct waitForArtifact ${wc.node} (${wc.target})`, true);
  }

  // ------------------------------------------------------------------
  // Helper: Run real jobs.startJob (creative role -> stub doubao gate)
  // ------------------------------------------------------------------
  async function runCreativeJob(node, taskText, onCreation) {
    const team = {
      id: 'c1_job_' + node + '_' + crypto.randomUUID().slice(0, 6),
      name: 'C1实测-' + node,
      goal: '真实本地媒体解码并交由本地替身复核',
      stages: [
        { name: '创作', roles: [{ name: '创作执行', node, model: '', access: '只读' }] },
        { name: '复核', roles: [{ name: '独立验收', node: 'doubao', model: '', gate: true, access: '只读' }] }
      ]
    };
    const snap = jobs.startJob({ team, task: taskText });
    let handled = false;
    let st;
    for (let i = 0; i < 250; i++) {
      st = jobs.jobStatus({ id: snap.id });
      const r0 = st.stages[0].roles[0];
      if (!handled && r0.creation?.folder) {
        handled = true;
        await onCreation(r0.creation.folder, snap.id, st);
      }
      if (!['queued', 'running'].includes(st.status)) return st;
      await pause(80);
    }
    throw new Error('Creative job timeout: ' + snap.id + ' last status=' + st?.status);
  }

  function dropSample(folder, sampleName, targetName) {
    const dest = p.join(folder, targetName);
    fs.copyFileSync(p.join(samplesDir, sampleName), dest);
    const past = new Date(Date.now() - 3500);
    fs.utimesSync(dest, past, past);
    return dest;
  }

  // ------------------------------------------------------------------
  // Part C: End-to-end jobs.startJob -> creative -> doubao gate
  // ------------------------------------------------------------------
  const e2eCases = [
    { node: 'flow_music', sample: 'sine.wav', target: 'deliverable.wav', kind: '可解码音频', format: 'wav' },
    { node: 'flow_video', sample: 'color.mp4', target: 'deliverable.mp4', kind: '可解码视频', format: 'mp4' },
    { node: 'pomelli', sample: 'card.png', target: 'deliverable.png', kind: '可解码图片', format: 'png' },
    { node: 'stitch_ui', sample: 'page.html', target: 'deliverable.html', kind: '网页源码，只核结构，未执行', format: 'html' }
  ];

  for (const ec of e2eCases) {
    const dsBefore = downstreamCalls;
    let droppedPath = '';
    const st = await runCreativeJob(ec.node, 'C1 端到端实测 ' + ec.node, folder => {
      droppedPath = dropSample(folder, ec.sample, ec.target);
    });
    const r0 = st.stages[0].roles[0];
    const r1 = st.stages[1].roles[0];
    const trace = handoffs.inspect(jobs.jobDir(st.id), st);
    assert.equal(st.status, 'succeeded', 'job failed: ' + st.reason + ' / ' + r0.reason);
    assert.equal(downstreamCalls, dsBefore + 1);
    assert.equal(r1.verdict, 'approve');
    assert.equal(r0.artifact.format, ec.format);
    assert.equal(r0.artifact.kind, ec.kind);
    assert.equal(r0.artifact.sha256, shaFile(droppedPath));
    assert.equal(r0.artifact.bytes, fs.statSync(droppedPath).size);
    assert.equal('verified' in r0.artifact, false);
    assert.ok(!lastGatePrompt.includes('"verified":false') && !lastGatePrompt.includes('"verified":true'),
      'Creative artifact prompt must not require or emit Muse verified flag');
    assert.equal(trace.missing.length, 0);
    if (ec.format === 'html') {
      assert.equal(globalThis.__c1_html_exec, undefined);
    }
    metrics.push({ phase: 'jobs_e2e', node: ec.node, jobId: st.id, ...r0.artifact });
    ok(`C jobs.startJob E2E ${ec.node} (${ec.target}) -> gate approve`, true);
  }

  // ------------------------------------------------------------------
  // Part D: Negative bad deliverables & cancellation (0 downstream calls)
  // ------------------------------------------------------------------
  const dsNegStart = downstreamCalls;

  // D1: Truncated MP4
  {
    const st = await runCreativeJob('flow_video', 'C1 负例：截断 MP4', folder => {
      dropSample(folder, 'truncated.mp4', 'deliverable.mp4');
    });
    const r0 = st.stages[0].roles[0];
    negativeResults.push({ case: 'D1_truncated_mp4', status: st.status, roleStatus: r0.status, reason: r0.reason, hasCreation: !!r0.creation, hasArtifact: r0.artifact !== undefined });
    ok('D1 truncated MP4 rejected before downstream with creation preserved and no artifact',
      st.status === 'failed' && r0.status === 'failed' && r0.reason === '媒体未能完整解码。' && !!r0.creation && r0.artifact === undefined && downstreamCalls === dsNegStart);
  }

  // D2: Truncated PNG
  {
    const st = await runCreativeJob('pomelli', 'C1 负例：截断 PNG', folder => {
      dropSample(folder, 'truncated.png', 'deliverable.png');
    });
    const r0 = st.stages[0].roles[0];
    negativeResults.push({ case: 'D2_truncated_png', status: st.status, roleStatus: r0.status, reason: r0.reason, hasArtifact: r0.artifact !== undefined });
    ok('D2 truncated PNG rejected before downstream',
      st.status === 'failed' && r0.status === 'failed' && r0.reason === '媒体未能完整解码。' && r0.artifact === undefined && downstreamCalls === dsNegStart);
  }

  // D3: Empirical check of truncated WAV with real FFmpeg -xerror (record truth!)
  {
    const dir = p.join(directRoot, 'truncated-wav');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.copyFileSync(p.join(samplesDir, 'truncated.wav'), p.join(dir, 'deliverable.wav'));
    try {
      const info = await creative.inspect(dir, 'deliverable.wav', 'flow_music', new AbortController().signal);
      truncatedWavObservation = { rejected: false, info };
    } catch (e) {
      truncatedWavObservation = { rejected: true, reason: e.message };
    }
    negativeResults.push({ case: 'D3_truncated_wav_inspect', ...truncatedWavObservation });
    ok('D3 truncated WAV rejected by pinned FFmpeg',
      truncatedWavObservation.rejected === true && truncatedWavObservation.reason === '媒体未能完整解码。');
  }

  // D4a & D4b: Name vs content mismatch (JPG bytes as deliverable.png; PNG bytes as deliverable.mp3)
  {
    const stImg = await runCreativeJob('pomelli', 'C1 负例：JPG 伪装 PNG', folder => {
      dropSample(folder, 'card.jpg', 'deliverable.png');
    });
    const rImg = stImg.stages[0].roles[0];
    negativeResults.push({ case: 'D4a_jpg_as_png', status: stImg.status, reason: rImg.reason, hasArtifact: rImg.artifact !== undefined });
    ok('D4a JPG content named deliverable.png rejected with magic mismatch',
      stImg.status === 'failed' && rImg.reason === '内容与文件扩展名不符。' && rImg.artifact === undefined && downstreamCalls === dsNegStart);

    const stAud = await runCreativeJob('flow_music', 'C1 负例：PNG 伪装 MP3', folder => {
      dropSample(folder, 'card.png', 'deliverable.mp3');
    });
    const rAud = stAud.stages[0].roles[0];
    negativeResults.push({ case: 'D4b_png_as_mp3', status: stAud.status, reason: rAud.reason, hasArtifact: rAud.artifact !== undefined });
    ok('D4b PNG content named deliverable.mp3 rejected with magic mismatch',
      stAud.status === 'failed' && rAud.reason === '内容与文件扩展名不符。' && rAud.artifact === undefined && downstreamCalls === dsNegStart);
  }

  // D5: Audio-only MP4 for flow_video
  {
    const st = await runCreativeJob('flow_video', 'C1 负例：无视频画面 MP4', folder => {
      dropSample(folder, 'audio_only.mp4', 'deliverable.mp4');
    });
    const r0 = st.stages[0].roles[0];
    negativeResults.push({ case: 'D5_audio_only_mp4', status: st.status, reason: r0.reason, hasArtifact: r0.artifact !== undefined });
    ok('D5 audio-only MP4 rejected with missing video stream',
      st.status === 'failed' && r0.reason === '未找到可播放的视频画面。' && r0.artifact === undefined && downstreamCalls === dsNegStart);
  }

  // D6: Bad HTML (truncated HTML + NUL-byte HTML)
  {
    const st = await runCreativeJob('stitch_ui', 'C1 负例：残缺 HTML', folder => {
      dropSample(folder, 'bad.html', 'deliverable.html');
    });
    const r0 = st.stages[0].roles[0];
    negativeResults.push({ case: 'D6a_bad_html', status: st.status, reason: r0.reason, hasArtifact: r0.artifact !== undefined });
    ok('D6a truncated HTML rejected before downstream',
      st.status === 'failed' && r0.reason === '网页源文件结构不完整。' && r0.artifact === undefined && downstreamCalls === dsNegStart);

    const dirNul = p.join(directRoot, 'bad-html-nul');
    fs.mkdirSync(dirNul, { recursive: true, mode: 0o700 });
    fs.writeFileSync(p.join(dirNul, 'deliverable.html'), '<!DOCTYPE html><html><body><p>nul byte inside html body\x00</p></body></html>');
    await assert.rejects(
      creative.inspect(dirNul, 'deliverable.html', 'stitch_ui', new AbortController().signal),
      /网页源文件结构不完整。/
    );
    ok('D6b NUL-byte HTML rejected by creative.inspect', true);
  }

  // D7: Two deliverables in the same order
  {
    const st = await runCreativeJob('pomelli', 'C1 负例：同单两份交件', folder => {
      dropSample(folder, 'card.png', 'deliverable.png');
      dropSample(folder, 'card.jpg', 'deliverable.jpg');
    });
    const r0 = st.stages[0].roles[0];
    negativeResults.push({ case: 'D7_two_deliverables', status: st.status, reason: r0.reason, hasArtifact: r0.artifact !== undefined });
    ok('D7 two deliverables in one order rejected before downstream',
      st.status === 'failed' && r0.reason === '同一工单出现多个完成文件，请核查。' && r0.artifact === undefined && downstreamCalls === dsNegStart);
  }

  // D8: Mid-inspection file replacement (hook 2nd createReadStream pass to simulate concurrent write)
  {
    const origCreateReadStream = fs.createReadStream;
    let targetFile = '';
    let readHits = 0;
    fs.createReadStream = function patchedReadStream(filePath, opts) {
      if (targetFile && p.resolve(String(filePath)) === p.resolve(targetFile)) {
        readHits++;
        if (readHits === 2) {
          fs.createReadStream = origCreateReadStream;
          fs.appendFileSync(targetFile, Buffer.from('X'));
        }
      }
      return origCreateReadStream.call(this, filePath, opts);
    };
    let st;
    try {
      st = await runCreativeJob('flow_video', 'C1 负例：交件中途替换', folder => {
        targetFile = dropSample(folder, 'color.mp4', 'deliverable.mp4');
      });
    } finally {
      fs.createReadStream = origCreateReadStream;
    }
    const r0 = st.stages[0].roles[0];
    negativeResults.push({ case: 'D8_mid_inspect_replace', status: st.status, reason: r0.reason, readHits, hasArtifact: r0.artifact !== undefined });
    ok('D8 mid-inspection file modification rejected deterministically',
      st.status === 'failed' && r0.reason === '交付物在验收期间发生变更。' && r0.artifact === undefined && downstreamCalls === dsNegStart);
  }

  // D9: Cancel while waiting for deliverable
  {
    const st = await runCreativeJob('stitch_ui', 'C1 负例：等待期间取消', async (folder, jobId) => {
      await pause(60);
      jobs.cancelJob({ id: jobId });
    });
    const r0 = st.stages[0].roles[0];
    const r1 = st.stages[1].roles[0];
    negativeResults.push({ case: 'D9_cancel_waiting', status: st.status, role0Status: r0.status, role1Status: r1.status, role0Reason: r0.reason, hasArtifact: r0.artifact !== undefined });
    ok('D9 cancelling during creativeWait stops cleanly without calling downstream',
      st.status === 'cancelled' && r0.status === 'cancelled' && r1.status === 'cancelled' && r0.artifact === undefined && downstreamCalls === dsNegStart);
  }

  const report = {
    passed: checks.length,
    checks,
    external: 0,
    offlineIsolated: true,
    downstreamCalls,
    htmlScriptExecuted: globalThis.__c1_html_exec === true,
    truncatedWavObservation,
    decodedMetrics: metrics.map(({path, ...rest}) => ({...rest, filename:p.basename(path)})),
    negativeResults
  };
  fs.mkdirSync(p.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('PASS', checks.length, 'C1 media checks (downstreamCalls=' + downstreamCalls + ', htmlExec=' + report.htmlScriptExecuted + ')');
  if (truncatedWavObservation) {
    console.log('NOTE truncated.wav observation:', JSON.stringify(truncatedWavObservation));
  }
}

main().catch(err => {
  console.error(err.stack || err);
  process.exitCode = 1;
});
