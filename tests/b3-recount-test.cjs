'use strict';
// Regression and negative-case test suite for b3-recount.cjs.
// All temporary fixtures and copies live strictly under ..\sandbox\tmp and are cleaned up on exit.
// Original 10 evidence files under ..\evidence are never modified and are hash-verified before and after.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');

const {
  RecountError,
  buildModeDef,
  validateEventSequence,
  recomputeIntervalsAndPeaks,
  verifyCaseRow,
  verifyRaceIndex
} = require('./b3-recount.cjs');

const SRC_DIR = path.resolve(__dirname, '..');
const LANE_DIR = path.dirname(SRC_DIR);
const SANDBOX_DIR = path.join(LANE_DIR, 'sandbox');
const SANDBOX_TMP = path.join(SANDBOX_DIR, 'tmp');
const EVIDENCE_DIR = path.join(LANE_DIR, 'evidence');
const RECOUNT_SCRIPT = path.join(__dirname, 'b3-recount.cjs');
const TEST_OUT_PATH = path.join(EVIDENCE_DIR, 'b3-recount-test.json');

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function snapshotReferenceHashes() {
  const refText = fs.readFileSync(path.join(LANE_DIR, 'REFERENCE.sha256'), 'utf8').trim();
  const entries = refText.split(/\r?\n/).filter(Boolean).map(line => {
    const [expected, rel] = line.split('  ');
    const full = path.join(LANE_DIR, rel);
    const actual = sha256(fs.readFileSync(full));
    assert.equal(actual, expected, `Initial REFERENCE.sha256 mismatch for ${rel}`);
    return { rel, expected, actual };
  });
  assert.equal(entries.length, 10);
  return entries;
}

function copyTreeFiltered(srcDir, dstDir, filterFn) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (filterFn && !filterFn(s, entry)) continue;
    if (entry.isDirectory()) {
      copyTreeFiltered(s, d, filterFn);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function createDataCopy(targetRoot) {
  fs.mkdirSync(targetRoot, { recursive: true });
  fs.copyFileSync(path.join(LANE_DIR, 'START.sha256'), path.join(targetRoot, 'START.sha256'));
  fs.copyFileSync(path.join(LANE_DIR, 'REFERENCE.sha256'), path.join(targetRoot, 'REFERENCE.sha256'));
  copyTreeFiltered(path.join(LANE_DIR, 'inputs'), path.join(targetRoot, 'inputs'));
  copyTreeFiltered(EVIDENCE_DIR, path.join(targetRoot, 'evidence'), (_, e) => /^b2-merged-(?:dual|race(?:-r[1-8])?)\.json$/.test(e.name));
  copyTreeFiltered(path.join(SRC_DIR, 'app', 'server'), path.join(targetRoot, 'src', 'app', 'server'));
  copyTreeFiltered(path.join(SRC_DIR, 'tests'), path.join(targetRoot, 'src', 'tests'), (_, e) => /^(?:b-next|b2)-[a-z0-9-]+\.cjs$/.test(e.name));
}

function runRecountCli(scriptPath, args, cwd) {
  const res = cp.spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  });
  let parsedStdout = null;
  let parsedStderr = null;
  try {
    if (res.stdout && res.stdout.trim()) parsedStdout = JSON.parse(res.stdout);
  } catch {}
  try {
    if (res.stderr && res.stderr.trim()) parsedStderr = JSON.parse(res.stderr);
  } catch {}
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: parsedStdout,
    errJson: parsedStderr
  };
}

function updateReferenceEntry(rootDir, relPosix, newSha) {
  const refPath = path.join(rootDir, 'REFERENCE.sha256');
  const lines = fs.readFileSync(refPath, 'utf8').trim().split(/\r?\n/);
  let replaced = false;
  const updated = lines.map(line => {
    const [h, rel] = line.split('  ');
    if (rel === relPosix) {
      replaced = true;
      return `${newSha}  ${rel}`;
    }
    return `${h}  ${rel}`;
  });
  assert(replaced, `Entry not found in REFERENCE.sha256: ${relPosix}`);
  fs.writeFileSync(refPath, updated.join('\n') + '\n', 'utf8');
}

function writeAndResignEvidence(rootDir, relPosix, doc) {
  const abs = path.join(rootDir, relPosix);
  const text = JSON.stringify(doc, null, 2) + '\n';
  fs.writeFileSync(abs, text, 'utf8');
  const digest = sha256(Buffer.from(text, 'utf8'));
  updateReferenceEntry(rootDir, relPosix, digest);
  return digest;
}

function renumberEvents(events) {
  for (let i = 0; i < events.length; i++) {
    events[i].seq = i + 1;
  }
}

function assertExpectedSummary(summary) {
  assert.equal(summary.pass, true);
  assert.equal(summary.external, 0);
  assert.deepEqual(
    {
      total: summary.matrix.total,
      passed: summary.matrix.passed,
      assertions: summary.matrix.assertions,
      events: summary.matrix.events
    },
    { total: 54, passed: 54, assertions: 4462, events: 3025 }
  );
  assert.deepEqual(
    {
      rounds: summary.race.rounds,
      perRoundCases: summary.race.perRoundCases,
      total: summary.race.total,
      passed: summary.race.passed,
      assertions: summary.race.assertions,
      events: summary.race.events,
      roundPlansMatch: summary.race.roundPlansMatch
    },
    { rounds: 8, perRoundCases: 23, total: 184, passed: 184, assertions: 16360, events: 12440, roundPlansMatch: true }
  );
  assert.deepEqual(summary.combined, { total: 238, passed: 238, assertions: 20822, events: 15465 });
  assert.deepEqual(summary.distinct, {
    requests: 457,
    jobs: 517,
    webAndMuseOrders: 884,
    museRefs: 442,
    uploadsAndCollectedReceipts: 771
  });
}

function runOldPathBindingSimulation(workDir) {
  // Explicitly simulated reproduction inside sandbox/tmp (NOT running old B2 script).
  const simDir = path.join(workDir, 'old-path-sim');
  fs.mkdirSync(simDir, { recursive: true });
  const simScript = path.join(simDir, 'sim-old-recount.cjs');
  fs.writeFileSync(
    simScript,
    `'use strict';
const fs = require('node:fs'), path = require('node:path');
const tag = process.argv[2] || 'merged-dual';
const target = path.join(__dirname, 'b2-' + tag + '.json');
fs.readFileSync(target, 'utf8');
`,
    'utf8'
  );
  const res = cp.spawnSync(process.execPath, [simScript, 'merged-dual'], {
    cwd: SRC_DIR,
    env: { ...process.env, STUDIO_STORAGE_ROOT: EVIDENCE_DIR },
    encoding: 'utf8',
    windowsHide: true
  });
  assert.notEqual(res.status, 0, 'Simulated old __dirname path binding must fail with ENOENT');
  assert(res.stderr.includes('ENOENT'), `Expected ENOENT in stderr, got: ${res.stderr}`);
  return {
    label: '模拟旧路径推导复现（非旧程序实跑）',
    realPreFixReference: 'merged-424/VERIFICATION.md 第 3 节（B2\\evidence\\b2-recount.cjs 硬编码 __dirname 报 ENOENT）',
    cwd: 'src',
    observedExitCode: res.status,
    observedErrorCode: 'ENOENT',
    stderrSnippet: res.stderr.split(/\r?\n/).slice(0, 6).join(' | ')
  };
}

function expectCliFailure(name, category, scriptPath, args, cwd, expectedCodes) {
  const res = runRecountCli(scriptPath, args, cwd);
  assert.notEqual(res.status, 0, `[${name}] expected non-zero exit, got 0`);
  assert(res.errJson && res.errJson.pass === false && res.errJson.error, `[${name}] expected JSON error on stderr, got: ${res.stderr}`);
  const actualCode = res.errJson.error.code;
  assert(
    expectedCodes.includes(actualCode),
    `[${name}] expected code in ${JSON.stringify(expectedCodes)}, got ${actualCode}: ${res.errJson.error.message}`
  );
  return {
    name,
    category,
    expectedCodes,
    actualCode,
    exitCode: res.status,
    location: {
      source: res.errJson.error.source,
      round: res.errJson.error.round,
      caseMode: res.errJson.error.caseMode,
      seq: res.errJson.error.seq
    },
    message: res.errJson.error.message,
    passed: true
  };
}

function expectUnitFailure(name, fn, expectedCode) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof RecountError, `[${name}] expected RecountError, got ${caught}`);
  assert.equal(caught.code, expectedCode, `[${name}] expected ${expectedCode}, got ${caught.code}: ${caught.message}`);
  return {
    name,
    category: 'semantic-unit-fn',
    expectedCodes: [expectedCode],
    actualCode: caught.code,
    location: {
      source: caught.source,
      round: caught.round,
      caseMode: caught.caseMode,
      seq: caught.seq
    },
    message: caught.reason,
    passed: true
  };
}

function main() {
  assert.equal(process.cwd(), SRC_DIR, 'Run from B3/src after Enter-Offline.ps1');
  const beforeHashes = snapshotReferenceHashes();
  const workDir = fs.mkdtempSync(path.join(SANDBOX_TMP, 'b3-test-'));

  try {
    // 1. Simulated old __dirname ENOENT defect (explicitly marked as simulation)
    const oldPathSim = runOldPathBindingSimulation(workDir);

    // 2. Three-location cross-directory verification (relative from src, absolute from sandbox, Chinese+space copy)
    const cnSpaceRoot = path.join(workDir, '含中文 和 空格 路径', '合版 副本 数据根');
    createDataCopy(cnSpaceRoot);

    const runSrc = runRecountCli('tests/b3-recount.cjs', ['--root', '..', '--dual', 'merged-dual', '--race', 'merged-race'], SRC_DIR);
    assert.equal(runSrc.status, 0, `runSrc failed: ${runSrc.stderr}`);
    assertExpectedSummary(runSrc.json);

    const runSandbox = runRecountCli(
      RECOUNT_SCRIPT,
      ['--root', LANE_DIR, '--dual', 'merged-dual', '--race', 'merged-race'],
      SANDBOX_DIR
    );
    assert.equal(runSandbox.status, 0, `runSandbox failed: ${runSandbox.stderr}`);
    assertExpectedSummary(runSandbox.json);

    const runCnSpace = runRecountCli(
      RECOUNT_SCRIPT,
      [
        '--root', cnSpaceRoot,
        '--dual', 'merged-dual',
        '--race', 'merged-race',
        '--reference', path.join(cnSpaceRoot, 'REFERENCE.sha256')
      ],
      SANDBOX_TMP
    );
    assert.equal(runCnSpace.status, 0, `runCnSpace failed: ${runCnSpace.stderr}`);
    assertExpectedSummary(runCnSpace.json);

    assert.deepEqual(runSrc.json, runSandbox.json, 'src vs sandbox recount results differ');
    assert.deepEqual(runSrc.json, runCnSpace.json, 'src vs Chinese+space copy recount results differ');

    const negativeResults = [];

    // 3. Path & integrity negative tests (CLI)
    negativeResults.push(
      expectCliFailure('neg_path_invalid_root', 'path-integrity', RECOUNT_SCRIPT, ['--root', path.join(workDir, 'missing-root'), '--dual', 'merged-dual'], SRC_DIR, ['ERR_PATH_INVALID']),
      expectCliFailure('neg_path_invalid_reference', 'path-integrity', RECOUNT_SCRIPT, ['--root', cnSpaceRoot, '--dual', 'merged-dual', '--reference', path.join(workDir, 'no-ref.sha256')], SRC_DIR, ['ERR_MISSING_FILE']),
      expectCliFailure('neg_cli_skip_integrity_flag', 'path-integrity', RECOUNT_SCRIPT, ['--root', cnSpaceRoot, '--dual', 'merged-dual', '--skip-verify'], SRC_DIR, ['ERR_CLI_ARGS']),
      expectCliFailure('neg_bad_report_name_dotdot', 'path-integrity', RECOUNT_SCRIPT, ['--root', cnSpaceRoot, '--dual', '../evil'], SRC_DIR, ['ERR_BAD_REPORT_NAME']),
      expectCliFailure('neg_bad_report_name_ext', 'path-integrity', RECOUNT_SCRIPT, ['--root', cnSpaceRoot, '--dual', 'b2-merged-dual.json'], SRC_DIR, ['ERR_BAD_REPORT_NAME']),
      expectCliFailure('neg_protected_out_overwrite', 'path-integrity', RECOUNT_SCRIPT, ['--root', cnSpaceRoot, '--dual', 'merged-dual', '--out', path.join(cnSpaceRoot, 'evidence', 'b2-merged-dual.json')], SRC_DIR, ['ERR_PROTECTED_TARGET'])
    );

    // Prepare mutable copy in sandbox/tmp for destructive manifest/semantic CLI tests
    const mutRoot = path.join(workDir, 'mut-copy');
    const cloneMut = () => {
      fs.rmSync(mutRoot, { recursive: true, force: true });
      copyTreeFiltered(cnSpaceRoot, mutRoot);
    };

    // A relocated manifest is supported, but missing it must never disable integrity checks.
    cloneMut();
    const savedReference = path.join(workDir, 'isolated-reference.sha256');
    fs.renameSync(path.join(mutRoot, 'REFERENCE.sha256'), savedReference);
    const baseArgs = ['--root', mutRoot, '--dual', 'merged-dual'];
    negativeResults.push(expectCliFailure('neg_missing_default_reference', 'path-integrity',
      RECOUNT_SCRIPT, baseArgs, SRC_DIR, ['ERR_MISSING_FILE']));
    const explicit = [...baseArgs, '--reference', savedReference];
    const fresh = path.join(workDir, 'new-summary.json');
    const runFresh = runRecountCli(RECOUNT_SCRIPT, [...explicit, '--out', fresh], SRC_DIR);
    assert.equal(runFresh.status, 0, runFresh.stderr);
    assert.equal(runFresh.json.metadataOnlyVerified.referenceSha256.checked, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(fresh, 'utf8')), runFresh.json);
    for (const [name, dest] of [
      ['input', path.join(mutRoot, 'inputs', 'saved-spec.json')],
      ['source', path.join(mutRoot, 'src', 'app', 'server', 'web-director.js')],
      ['unselected_round', path.join(mutRoot, 'evidence', 'b2-merged-race-r5.json')],
      ['explicit_ref', savedReference],
      ['existing_report', fresh]
    ]) {
      const before = sha256(fs.readFileSync(dest));
      negativeResults.push(expectCliFailure('neg_out_collision_' + name, 'path-integrity',
        RECOUNT_SCRIPT, [...explicit, '--out', dest], SRC_DIR, ['ERR_PROTECTED_TARGET']));
      assert.equal(sha256(fs.readFileSync(dest)), before, name + ' was modified');
    }

    // Path traversal inside REFERENCE.sha256
    cloneMut();
    fs.appendFileSync(path.join(mutRoot, 'REFERENCE.sha256'), `${'0'.repeat(64)}  ../outside.json\n`);
    negativeResults.push(
      expectCliFailure('neg_reference_path_traversal', 'path-integrity', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual'], SRC_DIR, ['ERR_PATH_TRAVERSAL'])
    );

    // Outer REFERENCE.sha256 hash mismatch
    cloneMut();
    fs.appendFileSync(path.join(mutRoot, 'evidence', 'b2-merged-dual.json'), ' ');
    negativeResults.push(
      expectCliFailure('neg_reference_digest_mismatch', 'path-integrity', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual'], SRC_DIR, ['ERR_REFERENCE_MISMATCH'])
    );

    // Missing race round file (b2-merged-race-r5.json deleted)
    cloneMut();
    fs.rmSync(path.join(mutRoot, 'evidence', 'b2-merged-race-r5.json'));
    negativeResults.push(
      expectCliFailure('neg_missing_race_round', 'path-integrity', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual', '--race', 'merged-race'], SRC_DIR, ['ERR_MISSING_FILE'])
    );

    // Race index truncated to 7 rounds (with REFERENCE.sha256 updated)
    cloneMut();
    {
      const idxDoc = JSON.parse(fs.readFileSync(path.join(mutRoot, 'evidence', 'b2-merged-race.json'), 'utf8'));
      idxDoc.reports.pop();
      writeAndResignEvidence(mutRoot, 'evidence/b2-merged-race.json', idxDoc);
      negativeResults.push(
        expectCliFailure('neg_race_index_missing_round', 'path-integrity', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual', '--race', 'merged-race'], SRC_DIR, ['ERR_RACE_INDEX'])
      );
    }

    // Duplicate round in race index (round 7 repeated)
    cloneMut();
    {
      const idxDoc = JSON.parse(fs.readFileSync(path.join(mutRoot, 'evidence', 'b2-merged-race.json'), 'utf8'));
      idxDoc.reports[7].round = 7;
      writeAndResignEvidence(mutRoot, 'evidence/b2-merged-race.json', idxDoc);
      negativeResults.push(
        expectCliFailure('neg_race_duplicate_round', 'path-integrity', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual', '--race', 'merged-race'], SRC_DIR, ['ERR_RACE_INDEX'])
      );
    }

    // Round report digest swapped (REFERENCE updated, race index hash mismatch)
    cloneMut();
    {
      const r3 = JSON.parse(fs.readFileSync(path.join(mutRoot, 'evidence', 'b2-merged-race-r3.json'), 'utf8'));
      r3.finished = '2026-12-16T15:27:56.999Z';
      writeAndResignEvidence(mutRoot, 'evidence/b2-merged-race-r3.json', r3);
      negativeResults.push(
        expectCliFailure('neg_race_round_digest_swapped', 'path-integrity', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual', '--race', 'merged-race'], SRC_DIR, ['ERR_RACE_INDEX_HASH'])
      );
    }

    // Source file hash mismatch against --root/src
    cloneMut();
    fs.appendFileSync(path.join(mutRoot, 'src', 'app', 'server', 'jobs.js'), '\n// tamper\n');
    negativeResults.push(
      expectCliFailure('neg_source_engine_hash_mismatch', 'path-integrity', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual'], SRC_DIR, ['ERR_SOURCE_HASH_MISMATCH'])
    );

    // 4. Controlled-copy semantic tampering tests (updating REFERENCE.sha256 & race index hashes to penetrate outer hashes)
    const runSemanticDualCopy = (name, mutateFn, expectedCodes) => {
      cloneMut();
      const dualDoc = JSON.parse(fs.readFileSync(path.join(mutRoot, 'evidence', 'b2-merged-dual.json'), 'utf8'));
      mutateFn(dualDoc);
      writeAndResignEvidence(mutRoot, 'evidence/b2-merged-dual.json', dualDoc);
      negativeResults.push(
        expectCliFailure(name, 'semantic-controlled-copy', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual'], SRC_DIR, expectedCodes)
      );
    };

    runSemanticDualCopy('neg_sem_cli_event_disorder', doc => {
      const row = doc.rows.find(r => r.mode === 'batch');
      [row.events[9].seq, row.events[10].seq] = [row.events[10].seq, row.events[9].seq];
    }, ['ERR_EVENT_ORDER']);

    runSemanticDualCopy('neg_sem_cli_missing_release_event', doc => {
      const row = doc.rows.find(r => r.mode === 'batch');
      const idx = row.events.findLastIndex(e => e.kind === 'release' && e.resource === 'doubao');
      row.events.splice(idx, 1);
      renumberEvents(row.events);
    }, ['ERR_UNCLOSED_RESOURCE']);

    runSemanticDualCopy('neg_sem_cli_missing_gate_silent_pass', doc => {
      const row = doc.rows.find(r => r.mode === 'batch');
      const gateIdx = row.events.findIndex(e => e.side === 'B' && e.kind === 'gate');
      const relIdx = row.events.findLastIndex(e => e.kind === 'release' && e.resource === 'doubao');
      row.events.splice(relIdx, 1);
      row.events.splice(gateIdx, 1);
      renumberEvents(row.events);
      row.intervals = row.intervals.filter(iv => !(iv.side === 'B' && iv.kind === 'gate'));
      row.counts.B.gate -= 1;
      row.actual['B.gate'] -= 1;
      row.actual['B.order'] = row.events.filter(e => e.side === 'B' && ['up', 'dispatch', 'window', 'web', 'web-receipt', 'enqueue', 'fixed', 'upload', 'verified', 'receive', 'gate'].includes(e.kind)).map(e => e.kind);
    }, ['ERR_ASSERTION_MISMATCH']);

    runSemanticDualCopy('neg_sem_cli_duplicate_upload', doc => {
      const row = doc.rows.find(r => r.mode === 'batch');
      const upIdx = row.events.findIndex(e => e.side === 'A' && e.kind === 'upload');
      const dup = { ...row.events[upIdx] };
      row.events.splice(upIdx + 1, 0, dup);
      renumberEvents(row.events);
      row.counts.A.upload += 1;
      row.actual['A.upload'] += 1;
      row.actual['A.order'] = row.events.filter(e => e.side === 'A' && ['up', 'dispatch', 'window', 'web', 'web-receipt', 'enqueue', 'fixed', 'upload', 'verified', 'receive', 'gate'].includes(e.kind)).map(e => e.kind);
    }, ['ERR_DUPLICATE_OPERATION']);

    runSemanticDualCopy('neg_sem_cli_window_peak_gt1', doc => {
      const row = doc.rows.find(r => r.mode === 'split');
      const winAIdx = row.events.findIndex(e => e.side === 'A' && e.kind === 'window');
      const winBIdx = row.events.findIndex(e => e.side === 'B' && e.kind === 'window');
      const firstWin = Math.min(winAIdx, winBIdx);
      const secondWin = Math.max(winAIdx, winBIdx);
      const [secondEv] = row.events.splice(secondWin, 1);
      secondEv.ms = row.events[firstWin].ms;
      row.events.splice(firstWin + 1, 0, secondEv);
      renumberEvents(row.events);
    }, ['ERR_RESOURCE_PEAK']);

    runSemanticDualCopy('neg_sem_cli_post_cancel_upload', doc => {
      const row = doc.rows.find(r => r.mode === 'cancel-upload');
      const sigIdx = row.events.findIndex(e => e.kind === 'cancel-requested');
      const jobA = row.jobs.find(j => j.side === 'A');
      row.events.splice(sigIdx + 1, 0, {
        seq: 0,
        ms: row.events[sigIdx].ms,
        worker: 'L1',
        pid: row.events[sigIdx].pid,
        side: 'A',
        id: jobA.id,
        kind: 'upload',
        order: 'illegal-order',
        ref: 'illegal-ref',
        slot: 1,
        digest: 'bad',
        spec: jobA.spec,
        remote: 'b2_remote_illegal',
        valid: true
      });
      renumberEvents(row.events);
      row.counts.A.upload += 1;
      row.actual['A.upload'] += 1;
    }, ['ERR_CANCEL_VIOLATION']);

    runSemanticDualCopy('neg_sem_cli_account_slot_mismatch', doc => {
      const row = doc.rows.find(r => r.mode === 'batch');
      const webEv = row.events.find(e => e.side === 'A' && e.kind === 'web');
      webEv.slot = 1; // Team A web is gemini_web2 (slot 2)
    }, ['ERR_ACCOUNT_MISMATCH']);

    runSemanticDualCopy('neg_sem_cli_cross_team_receipt', doc => {
      const row = doc.rows.find(r => r.mode === 'batch');
      const deliv = row.events.find(e => e.side === 'A' && e.kind === 'delivered');
      deliv.from = 'B';
    }, ['ERR_CROSS_TEAM']);

    runSemanticDualCopy('neg_sem_cli_external_nonzero', doc => {
      const row = doc.rows.find(r => r.mode === 'batch');
      row.events.splice(2, 0, { seq: 0, ms: row.events[1].ms, worker: 'L1', pid: row.events[1].pid, kind: 'external' });
      renumberEvents(row.events);
    }, ['ERR_EXTERNAL_CALL']);

    // Controlled race-round semantic tampering: update both round hash in race index AND REFERENCE.sha256
    cloneMut();
    {
      const r3Doc = JSON.parse(fs.readFileSync(path.join(mutRoot, 'evidence', 'b2-merged-race-r3.json'), 'utf8'));
      const splitRow = r3Doc.rows.find(r => r.mode === 'split');
      splitRow.expected['A.up'] = 0; // False expectation while pass=true
      const r3Hash = writeAndResignEvidence(mutRoot, 'evidence/b2-merged-race-r3.json', r3Doc);
      const idxDoc = JSON.parse(fs.readFileSync(path.join(mutRoot, 'evidence', 'b2-merged-race.json'), 'utf8'));
      idxDoc.reports[2].hash = r3Hash;
      writeAndResignEvidence(mutRoot, 'evidence/b2-merged-race.json', idxDoc);
      negativeResults.push(
        expectCliFailure('neg_sem_cli_race_false_pass', 'semantic-controlled-copy', RECOUNT_SCRIPT, ['--root', mutRoot, '--dual', 'merged-dual', '--race', 'merged-race'], SRC_DIR, ['ERR_FALSE_PASS'])
      );
    }

    // 5. Direct unit tests on exported pure validation functions
    const pristineDual = JSON.parse(fs.readFileSync(path.join(EVIDENCE_DIR, 'b2-merged-dual.json'), 'utf8'));
    const savedTeam = JSON.parse(fs.readFileSync(path.join(LANE_DIR, 'inputs', 'team-with-revision.json'), 'utf8')).team;
    const cloneRow = mode => structuredClone(pristineDual.rows.find(r => r.mode === mode));

    negativeResults.push(
      expectUnitFailure('unit_event_seq_gap', () => {
        const r = cloneRow('batch');
        r.events[5].seq = 99;
        validateEventSequence(r.events, { source: 'unit', caseMode: 'batch' });
      }, 'ERR_EVENT_ORDER'),
      expectUnitFailure('unit_event_ms_backward', () => {
        const r = cloneRow('batch');
        r.events[6].ms = r.events[5].ms - 1;
        validateEventSequence(r.events, { source: 'unit', caseMode: 'batch' });
      }, 'ERR_EVENT_ORDER'),
      expectUnitFailure('unit_event_external', () => {
        const r = cloneRow('batch');
        r.events[4].kind = 'external';
        validateEventSequence(r.events, { source: 'unit', caseMode: 'batch' });
      }, 'ERR_EXTERNAL_CALL'),
      expectUnitFailure('unit_resource_peak_gt1', () => {
        const r = cloneRow('split');
        const g1 = r.events.findIndex(e => e.side === 'A' && e.kind === 'gate');
        const g2 = r.events.findIndex(e => e.side === 'B' && e.kind === 'gate');
        const first = Math.min(g1, g2);
        const second = Math.max(g1, g2);
        const [ev] = r.events.splice(second, 1);
        ev.ms = r.events[first].ms;
        r.events.splice(first + 1, 0, ev);
        renumberEvents(r.events);
        recomputeIntervalsAndPeaks(r.events, 'split', { source: 'unit', caseMode: 'split' });
      }, 'ERR_RESOURCE_PEAK'),
      expectUnitFailure('unit_parallel_muse_no_overlap', () => {
        const r = cloneRow('split');
        const relAIdx = r.events.findIndex(e => e.side === 'A' && e.kind === 'release' && e.resource === 'muse_web1');
        const museBIdx = r.events.findIndex(e => e.side === 'B' && e.kind === 'muse');
        const relBIdx = r.events.findIndex(e => e.side === 'B' && e.kind === 'release' && e.resource === 'muse_web2');
        assert(relAIdx >= 0 && museBIdx >= 0 && relBIdx > museBIdx);
        // Make A's muse finish before B's muse starts (if A started first) or vice versa
        const firstStart = Math.min(
          r.events.findIndex(e => e.side === 'A' && e.kind === 'muse'),
          museBIdx
        );
        const firstSide = r.events[firstStart].side;
        const secondSide = firstSide === 'A' ? 'B' : 'A';
        const firstRel = r.events.findIndex(e => e.side === firstSide && e.kind === 'release' && e.kindOf === 'muse');
        const secondStart = r.events.findIndex(e => e.side === secondSide && e.kind === 'muse');
        // Move firstRel right before secondStart with monotonic ms
        const [relEv] = r.events.splice(firstRel, 1);
        const targetPos = secondStart < firstRel ? secondStart : secondStart - 1;
        relEv.ms = r.events[targetPos].ms;
        r.events.splice(targetPos, 0, relEv);
        renumberEvents(r.events);
        recomputeIntervalsAndPeaks(r.events, 'split', { source: 'unit', caseMode: 'split' });
      }, 'ERR_OVERLAP'),
      expectUnitFailure('unit_duplicate_dispatch', () => {
        const r = cloneRow('batch');
        const idx = r.events.findIndex(e => e.side === 'A' && e.kind === 'dispatch');
        const relIdx = r.events.findIndex((e, i) => i > idx && e.side === 'A' && e.kind === 'release' && e.kindOf === 'dispatch');
        const dupStart = { ...r.events[idx], ms: r.events[relIdx].ms };
        const dupRel = { ...r.events[relIdx], ms: r.events[relIdx].ms };
        r.events.splice(relIdx + 1, 0, dupStart, dupRel);
        renumberEvents(r.events);
        r.intervals = recomputeIntervalsAndPeaks(r.events, 'batch', { source: 'unit', caseMode: 'batch' }).intervals;
        r.counts.A.dispatch += 1;
        r.actual['A.dispatch'] += 1;
        r.actual['A.order'] = r.events.filter(e => e.side === 'A' && ['up', 'dispatch', 'window', 'web', 'web-receipt', 'enqueue', 'fixed', 'upload', 'verified', 'receive', 'gate'].includes(e.kind)).map(e => e.kind);
        verifyCaseRow(r, buildModeDef('batch', savedTeam), { source: 'unit', round: 1 });
      }, 'ERR_DUPLICATE_OPERATION'),
      expectUnitFailure('unit_recovery_reissue', () => {
        const r = cloneRow('exit-queue');
        const rIdx = r.events.findIndex(e => e.worker?.startsWith('R') && e.kind === 'muse');
        const recEv = r.events[rIdx];
        r.events.splice(rIdx + 1, 0, {
          seq: 0,
          ms: recEv.ms,
          worker: recEv.worker,
          pid: recEv.pid,
          side: 'A',
          id: recEv.id,
          kind: 'upload',
          order: 'reissue',
          ref: 'reissue',
          slot: 1,
          digest: 'bad',
          spec: r.jobs[0].spec,
          remote: 'r_illegal',
          valid: true
        });
        renumberEvents(r.events);
        r.counts.A.upload += 1;
        r.actual['A.upload'] += 1;
        r.actual['A.order'] = r.events.filter(e => e.side === 'A' && ['up', 'dispatch', 'window', 'web', 'web-receipt', 'enqueue', 'fixed', 'upload', 'verified', 'receive', 'gate'].includes(e.kind)).map(e => e.kind);
        verifyCaseRow(r, buildModeDef('exit-queue', savedTeam), { source: 'unit', round: 1 });
      }, 'ERR_RECOVERY_REISSUE'),
      expectUnitFailure('unit_cancel_post_write', () => {
        const r = cloneRow('cancel-content');
        const sigIdx = r.events.findIndex(e => e.kind === 'cancel-requested');
        r.events.splice(sigIdx + 1, 0, {
          seq: 0,
          ms: r.events[sigIdx].ms,
          worker: 'L1',
          pid: r.events[sigIdx].pid,
          side: 'A',
          id: r.jobs[0].id,
          kind: 'write',
          op: 'batch_update_document',
          order: r.events.find(e => e.side === 'A' && e.kind === 'enqueue').order,
          method: 'enqueue'
        });
        renumberEvents(r.events);
        r.counts.A.write += 1;
        r.actual['A.write'] += 1;
        verifyCaseRow(r, buildModeDef('cancel-content', savedTeam), { source: 'unit', round: 1 });
      }, 'ERR_CANCEL_VIOLATION'),
      expectUnitFailure('unit_account_operator_mismatch', () => {
        const r = cloneRow('batch');
        const webEv = r.events.find(e => e.side === 'A' && e.kind === 'web');
        webEv.operator = 'codex_main'; // Team A uses codebuddy in batch
        verifyCaseRow(r, buildModeDef('batch', savedTeam), { source: 'unit', round: 1 });
      }, 'ERR_ACCOUNT_MISMATCH'),
      expectUnitFailure('unit_cross_team_timeline_sha', () => {
        const r = cloneRow('batch');
        const jobA = r.jobs.find(j => j.side === 'A');
        const jobB = r.jobs.find(j => j.side === 'B');
        jobA.artifact.sha = jobB.artifact.sha;
        verifyCaseRow(r, buildModeDef('batch', savedTeam), { source: 'unit', round: 1 });
      }, 'ERR_CROSS_TEAM'),
      expectUnitFailure('unit_false_pass_tampered_expected', () => {
        const r = cloneRow('batch');
        r.expected['A.approved'] = 0;
        verifyCaseRow(r, buildModeDef('batch', savedTeam), { source: 'unit', round: 1 });
      }, 'ERR_FALSE_PASS'),
      expectUnitFailure('unit_race_index_round_dup', () => {
        const idxDoc = JSON.parse(fs.readFileSync(path.join(EVIDENCE_DIR, 'b2-merged-race.json'), 'utf8'));
        idxDoc.reports[1].round = 1;
        verifyRaceIndex(idxDoc, 'merged-race', (_, roundNum) => ({
          report: { plan: idxDoc.reports[roundNum - 1].plan, assertions: 2045, passed: 23, total: 23, round: roundNum },
          sha256: idxDoc.reports[roundNum - 1].hash
        }), { source: 'unit-race-index' });
      }, 'ERR_RACE_INDEX')
    );

    const afterHashes = snapshotReferenceHashes();
    assert(equal(beforeHashes, afterHashes), 'Original 10 evidence hashes changed!');

    const report = {
      pass: true,
      external: 0,
      liveEngineCalls: { dispatches: 0, uploads: 0, gateVerifications: 0 },
      oldPathBindingSimulation: oldPathSim,
      crossDirectoryRuns: [
        { label: 'from-src-relative', cwd: 'src', rootArg: '..', exitCode: runSrc.status, combined: runSrc.json.combined, distinct: runSrc.json.distinct },
        { label: 'from-sandbox-absolute', cwd: 'sandbox', rootArg: 'B3(abs)', exitCode: runSandbox.status, combined: runSandbox.json.combined, distinct: runSandbox.json.distinct },
        { label: 'from-chinese-space-copy', cwd: 'sandbox/tmp', rootArg: '含中文 和 空格 路径/合版 副本 数据根', exitCode: runCnSpace.status, combined: runCnSpace.json.combined, distinct: runCnSpace.json.distinct }
      ],
      crossDirectoryConsistent: true,
      negativeTestsSummary: {
        total: negativeResults.length,
        passed: negativeResults.filter(x => x.passed).length,
        pathIntegrity: negativeResults.filter(x => x.category === 'path-integrity').length,
        semanticControlledCopy: negativeResults.filter(x => x.category === 'semantic-controlled-copy').length,
        semanticUnitFn: negativeResults.filter(x => x.category === 'semantic-unit-fn').length
      },
      negativeTests: negativeResults,
      originalEvidenceIntegrity: {
        checkedCount: afterHashes.length,
        unchangedCount: afterHashes.length,
        mismatches: 0,
        files: afterHashes.map(x => ({ rel: x.rel, sha256: x.actual }))
      }
    };

    fs.writeFileSync(TEST_OUT_PATH, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    process.stdout.write(JSON.stringify({
      pass: report.pass,
      external: report.external,
      crossDirectoryConsistent: report.crossDirectoryConsistent,
      negativeTestsSummary: report.negativeTestsSummary,
      originalEvidenceIntegrity: {
        checkedCount: report.originalEvidenceIntegrity.checkedCount,
        unchangedCount: report.originalEvidenceIntegrity.unchangedCount,
        mismatches: report.originalEvidenceIntegrity.mismatches
      },
      out: 'evidence/b3-recount-test.json'
    }, null, 2) + '\n');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
