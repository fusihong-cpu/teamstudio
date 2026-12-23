'use strict';
// Offline, read-only, root-parameterized recount and semantic verifier.
// Uses only Node.js built-in modules. Never imports or starts application code,
// never evaluates report contents, and never writes back to source evidence.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');

const SIDES = ['A', 'B'];
const GUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const TAG_RE = /^[a-z0-9-]{1,70}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const MAX_REPORT_BYTES = 64 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

const PLANS = {
  full: [
    'batch', 'split', 'reverse', 'same-request', 'cold', 'cold-batch',
    'cancel-folder', 'exit-folder', 'remote-clash', 'foreign-folder', 'slow-setup', 'same-up', 'same-web', 'same-muse',
    'cancel-new-slot', 'cancel-draft', 'cancel-content', 'cancel-upload', 'cancel-wakeup',
    'cross-bytes', 'swap-bytes', 'cross-reference', 'pending-late', 'cancel-up', 'cancel-window', 'cancel-gate', 'cancel-receipt', 'late-live', 'late-recover', 'exit-queue', 'exit-accepted',
    'gate-exit', 'lost-upload', 'quota', 'gate-timeout', 'gate-late', 'gate-reject', 'gate-conflict', 'dispatch-timeout',
    'wrong-drive', 'wrong-login', 'cross-receipt', 'cross-file', 'swap-receipts', 'swap-files', 'duplicate-receipt', 'missing',
    'startup', 'stale', 'dup-web', 'dup-muse', 'no-subscription', 'bad-route', 'bad-gate'
  ],
  race: [
    'split', 'same-request', 'cold', 'same-up', 'same-muse', 'same-web', 'cancel-up', 'cancel-window', 'cancel-gate',
    'exit-queue', 'exit-accepted', 'late-recover', 'late-live', 'gate-exit', 'gate-timeout', 'lost-upload',
    'cancel-folder', 'exit-folder', 'slow-setup', 'cancel-upload', 'cancel-wakeup', 'pending-late', 'cross-bytes'
  ]
};

const PREFLIGHT = ['stale', 'dup-web', 'dup-muse', 'no-subscription', 'bad-route', 'bad-gate'];
const COMBINED = ['batch', 'reverse', 'same-request', 'cold-batch', 'startup', ...PREFLIGHT];
const BOUNDARY = ['cancel-new-slot', 'cancel-draft', 'cancel-content', 'cancel-upload'];
const RECOVERABLE = ['pending-late', 'exit-queue', 'exit-accepted', 'late-recover'];
const UNCERTAIN = ['lost-upload', 'exit-folder'];
const CRASH = { 'pending-late': 43, 'exit-folder': 44, 'exit-queue': 42, 'exit-accepted': 43, 'gate-exit': 46 };
const PARALLEL = ['batch', 'split', 'reverse', 'same-request'];
const GATED = ['gate-exit', 'gate-timeout', 'gate-late', 'gate-reject', 'gate-conflict'];
const INVALID_DELIVERY = [
  'cross-bytes', 'swap-bytes', 'cross-reference', 'cross-receipt', 'cross-file',
  'wrong-drive', 'duplicate-receipt', 'missing', 'swap-receipts', 'swap-files'
];
const COUNT_NAMES = [
  'up', 'dispatch', 'window', 'web', 'web-read', 'web-receipt', 'muse', 'enqueue', 'fixed',
  'upload', 'enqueued', 'reconcile', 'poll', 'verified', 'receive', 'gate', 'write'
];
const EXPECTED_START_SHA = 'e1e41b0e95b748fd709c91ac7f55bdb0ed3e25354b49ba74ce0f8f87668b724e';
const EXPECTED_INPUTS_SHA = '52eb9b78610b5974fcdbbaa593d8d5620233ea6f015d656b5b3b3dd84b4bb5bc';
const EXPECTED_TSV_A = 'S01\t0\t4000\t雨巷\nS02\t4000\t10000\t车站\n';
const EXPECTED_TSV_B = 'S01\t0\t6000\t海港\nS02\t6000\t10000\t灯塔\n';

const commonUp = mode => ['same-up', 'cancel-up'].includes(mode);
const commonWeb = mode => ['same-web', 'dup-web'].includes(mode);
const commonMuse = mode => ['same-muse', 'dup-muse'].includes(mode);
const isCold = mode => ['cold', 'cold-batch', 'cancel-folder', 'cancel-wakeup', 'exit-folder'].includes(mode);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const jsonHash = val => sha256(JSON.stringify(val));
const ROOT_LOCK = 'drive-folder-' + jsonHash(['root', 'TeamStudio-Cloud-Inbox']);

class RecountError extends Error {
  constructor(code, detail) {
    const loc = [
      detail.source ? `source=${detail.source}` : null,
      detail.round != null ? `round=${detail.round}` : null,
      detail.caseMode ? `case=${detail.caseMode}` : null,
      detail.seq != null ? `seq=${detail.seq}` : null
    ].filter(Boolean).join(' ');
    super(loc ? `[${code}] (${loc}) ${detail.reason}` : `[${code}] ${detail.reason}`);
    this.name = 'RecountError';
    this.code = code;
    this.source = detail.source || null;
    this.round = detail.round ?? null;
    this.caseMode = detail.caseMode || null;
    this.seq = detail.seq ?? null;
    this.reason = detail.reason;
  }
}

function fail(code, reason, ctx = {}) {
  throw new RecountError(code, { ...ctx, reason });
}

function assertCleanArgString(val, label, ctx = {}) {
  if (typeof val !== 'string' || !val.length) {
    fail('ERR_PATH_INVALID', `${label} must be a non-empty string`, ctx);
  }
  if (val.includes('\0') || /^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(val)) {
    fail('ERR_PATH_INVALID', `${label} contains unsafe prefix or null byte: ${val}`, ctx);
  }
}

function isWithinDir(baseReal, targetReal) {
  const rel = path.relative(baseReal, targetReal);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveSafeDir(dirPath, label, ctx = {}) {
  assertCleanArgString(dirPath, label, ctx);
  const abs = path.resolve(dirPath);
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    fail('ERR_PATH_INVALID', `${label} does not exist: ${dirPath} (${err.code || err.message})`, ctx);
  }
  if (!st.isDirectory() || st.isSymbolicLink()) {
    fail('ERR_PATH_INVALID', `${label} must be a regular directory (not symlink/file): ${dirPath}`, ctx);
  }
  const real = fs.realpathSync.native(abs);
  if (path.normalize(real).toLowerCase() !== path.normalize(abs).toLowerCase()) {
    fail('ERR_PATH_TRAVERSAL', `${label} resolved through a link/junction: ${dirPath}`, ctx);
  }
  return real;
}

function readRegularBytes(filePath, maxBytes, expectedBaseReal, label, ctx = {}) {
  assertCleanArgString(filePath, label, ctx);
  const abs = path.resolve(filePath);
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    fail('ERR_MISSING_FILE', `Missing ${label}: ${abs} (${err.code || err.message})`, ctx);
  }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    fail('ERR_PATH_INVALID', `${label} must be a single-link regular file: ${abs}`, ctx);
  }
  if (st.size > maxBytes) {
    fail('ERR_FILE_TOO_LARGE', `${label} exceeds max size ${maxBytes}: ${st.size}`, ctx);
  }
  const real = fs.realpathSync.native(abs);
  if (path.normalize(real).toLowerCase() !== path.normalize(abs).toLowerCase()) {
    fail('ERR_PATH_TRAVERSAL', `${label} resolved through a link/junction: ${abs}`, ctx);
  }
  if (expectedBaseReal && !isWithinDir(expectedBaseReal, real)) {
    fail('ERR_PATH_TRAVERSAL', `${label} escapes expected directory ${expectedBaseReal}: ${real}`, ctx);
  }
  return { bytes: fs.readFileSync(real), real };
}

function readJsonFile(filePath, maxBytes, expectedBaseReal, label, ctx = {}) {
  const { bytes, real } = readRegularBytes(filePath, maxBytes, expectedBaseReal, label, ctx);
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (err) {
    fail('ERR_INVALID_JSON', `Invalid JSON in ${label}: ${err.message}`, ctx);
  }
  return { data: parsed, sha256: sha256(bytes), real };
}

function parseShaManifest(text, label, allowSubdirs, ctx = {}) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) fail('ERR_MANIFEST_INVALID', `${label} is empty`, ctx);
  const seen = new Set();
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const idx = lines[i].indexOf('  ');
    if (idx < 0) fail('ERR_MANIFEST_INVALID', `${label} line ${i + 1} missing '  ' separator`, ctx);
    const digest = lines[i].slice(0, idx);
    const rel = lines[i].slice(idx + 2);
    if (!HEX64_RE.test(digest)) {
      fail('ERR_MANIFEST_INVALID', `${label} line ${i + 1} invalid sha256 digest`, ctx);
    }
    if (!rel || rel.includes(':') || rel.includes('\\') || rel.startsWith('/')) {
      fail('ERR_PATH_TRAVERSAL', `${label} line ${i + 1} invalid relative path: ${rel}`, ctx);
    }
    const parts = rel.split('/');
    if (parts.some(seg => seg === '' || seg === '.' || seg === '..')) {
      fail('ERR_PATH_TRAVERSAL', `${label} line ${i + 1} contains traversal segment: ${rel}`, ctx);
    }
    if (!allowSubdirs && parts.length !== 1) {
      fail('ERR_MANIFEST_INVALID', `${label} line ${i + 1} unexpected subdirectory: ${rel}`, ctx);
    }
    const lower = rel.toLowerCase();
    if (seen.has(lower)) {
      fail('ERR_MANIFEST_INVALID', `${label} duplicate entry: ${rel}`, ctx);
    }
    seen.add(lower);
    entries.push({ digest, rel });
  }
  return entries;
}

function resolveReportFile(evidenceReal, tag, label, ctx = {}) {
  if (typeof tag !== 'string' || !TAG_RE.test(tag)) {
    fail('ERR_BAD_REPORT_NAME', `Illegal ${label} tag '${tag}'; must match ${TAG_RE}`, ctx);
  }
  const candidate = path.join(evidenceReal, `b2-${tag}.json`);
  if (!isWithinDir(evidenceReal, path.resolve(candidate))) {
    fail('ERR_PATH_TRAVERSAL', `${label} escapes evidence directory`, ctx);
  }
  return candidate;
}

function parseCliArgs(argv) {
  const opts = {};
  const allowed = ['root', 'dual', 'race', 'out', 'reference'];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      fail('ERR_CLI_ARGS', `Unexpected positional argument: ${token}`);
    }
    const eq = token.indexOf('=');
    const key = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (!allowed.includes(key)) {
      fail('ERR_CLI_ARGS', `Unsupported CLI option --${key}`);
    }
    if (Object.hasOwn(opts, key)) {
      fail('ERR_CLI_ARGS', `Duplicate CLI option --${key}`);
    }
    const val = eq >= 0 ? token.slice(eq + 1) : argv[++i];
    if (typeof val !== 'string' || !val.length || val.startsWith('--')) {
      fail('ERR_CLI_ARGS', `Missing value for --${key}`);
    }
    opts[key] = val;
  }
  if (!opts.root || !opts.dual) {
    fail('ERR_CLI_ARGS', 'Required arguments: --root <dir> --dual <tag> [--race <tag>] [--out <jsonPath>] [--reference <path>]');
  }
  return opts;
}

function expectedForModeSide(mode, side) {
  const a = side === 'A';
  const stop = PREFLIGHT.includes(mode) || (a && mode === 'startup');
  const up = !stop && !(a && mode === 'cancel-up');
  const dispatch = up && !(a && mode === 'quota');
  const window = dispatch && !(a && ['dispatch-timeout', 'cancel-window'].includes(mode));
  const sent = window && !(a && mode === 'wrong-login');
  const retry = a && (RECOVERABLE.includes(mode) || UNCERTAIN.includes(mode));
  const upload = sent && !(a && [...BOUNDARY, 'cancel-folder', 'cancel-wakeup', 'exit-folder', 'remote-clash', 'foreign-folder'].includes(mode));
  const lost = a && mode === 'lost-upload';
  const received = upload && !(INVALID_DELIVERY.includes(mode) && (a || mode.startsWith('swap-'))) && !(a && mode === 'cancel-receipt') && !lost;
  const gate = received && !(a && mode === 'cancel-gate');
  const success = gate && !(a && GATED.includes(mode));
  const state = stop
    ? 'absent'
    : success
      ? 'succeeded'
      : a && mode.startsWith('cancel-')
        ? 'cancelled'
        : a && mode === 'gate-exit'
          ? 'blocked'
          : 'failed';
  return {
    up: +up,
    dispatch: +dispatch,
    window: +window,
    web: +sent,
    'web-read': sent ? 2 : 0,
    'web-receipt': +sent,
    muse: +sent + Number(retry),
    enqueue: +sent,
    fixed: +sent,
    upload: +upload,
    enqueued: +(upload && !(a && ['exit-accepted', 'pending-late'].includes(mode)) && !lost),
    reconcile: +(a && ['exit-queue', 'exit-accepted', 'pending-late', ...UNCERTAIN].includes(mode)),
    poll: !upload || lost ? 0 : a && ['late-live', 'late-recover', 'pending-late'].includes(mode) ? 2 : 1,
    verified: +received,
    receive: +received,
    gate: +gate,
    approved: +success,
    state
  };
}

function buildModeDef(mode, savedTeam) {
  const up = commonUp(mode) ? 'codebuddy' : 'codex_main';
  const web = commonWeb(mode) ? 2 : 1;
  const slot = commonMuse(mode) ? 1 : 2;
  const suffix = web === 1 ? 'A' : 'X';
  const who = up === 'codebuddy' ? 'WorkBuddy' : 'Codex 主号';
  const specB = { ...structuredClone(savedTeam.stages[2].roles[0].artifactSpec), cutPointsMs: [6000] };
  const id = k => 'b2000000-0000-4000-8000-' + String(k).padStart(12, '0');
  const role = (node, name, task, extra = {}) => ({ name, node, task, model: '', access: '只读', ...extra });
  const roles = [
    role(up, who + ' 拆解乙队任务', '分解海港和灯塔两镜头的独立创作要求。'),
    role('gemini_web' + web, '乙队 Gemini 网页 ' + suffix, '代派至网页 ' + suffix + ' 完成海港与灯塔的两个镜头。', {
      model: 'gemini-ego',
      dispatchNode: up,
      dispatchModel: ''
    }),
    role('muse_web' + slot, '乙队 Muse ' + slot, '通过 Drive 交付 2 行 4 列 timeline.tsv，总长 10000 ms，切点 6000 ms。', {
      model: 'muse-drive',
      artifactSpec: specB
    }),
    role(mode === 'bad-gate' ? up : 'doubao', '乙队独立复核', '独立核对已确认规格、时间轴和附件摘要。', { gate: true })
  ];
  const teamB = {
    id: id(1),
    name: '海港分镜协作乙队',
    goal: '按乙队规格独立完成海港、灯塔两个镜头。',
    stages: roles.map((r, i) => ({ id: id(2 + i), name: '乙队第 ' + (i + 1) + ' 阶段', roles: [{ id: id(6 + i), ...r }] }))
  };
  const raw = { A: EXPECTED_TSV_A, B: EXPECTED_TSV_B };
  const def = {};
  for (const side of SIDES) {
    const team = side === 'A' ? savedTeam : teamB;
    const [work, site, muse] = team.stages.map(s => s.roles[0]);
    const bytes = Buffer.from(raw[side], 'utf8');
    def[side] = {
      team,
      up: work.node,
      web: site.node,
      slot: +muse.node.at(-1),
      muse: muse.node,
      routes: [site.node + '/' + site.dispatchNode + '/' + site.dispatchModel, muse.node + '/' + muse.model],
      spec: muse.artifactSpec,
      tsv: raw[side],
      sha: sha256(bytes),
      bytes: bytes.length,
      prepared: side === 'A' ? '甲队拆解完成，雨巷切至车站。' : '乙队拆解完成，海港切至灯塔。',
      direction: side === 'A' ? '为甲队创作雨巷和车站两镜头。' : '为乙队创作海港和灯塔两镜头。',
      created: side === 'A' ? '甲队网页稿，S01 雨巷，S02 车站。' : '乙队网页稿，S01 海港，S02 灯塔。'
    };
  }
  return def;
}

function validateEventSequence(events, ctx = {}) {
  if (!Array.isArray(events) || !events.length) {
    fail('ERR_EVENT_MISSING', 'events must be a non-empty array', ctx);
  }
  let prevSeq = 0;
  let prevMs = -Infinity;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') {
      fail('ERR_EVENT_INVALID', `Event at index ${i} is not an object`, { ...ctx, seq: i + 1 });
    }
    if (!Number.isSafeInteger(ev.seq) || ev.seq !== prevSeq + 1) {
      fail('ERR_EVENT_ORDER', `Non-sequential event seq: expected ${prevSeq + 1}, got ${ev.seq}`, {
        ...ctx,
        seq: ev.seq ?? prevSeq + 1
      });
    }
    if (typeof ev.ms !== 'number' || !Number.isFinite(ev.ms) || ev.ms < 0) {
      fail('ERR_EVENT_INVALID', `Invalid event timestamp ms=${ev.ms}`, { ...ctx, seq: ev.seq });
    }
    if (ev.ms < prevMs) {
      fail('ERR_EVENT_ORDER', `Non-monotonic timestamp: ${ev.ms} < ${prevMs}`, { ...ctx, seq: ev.seq });
    }
    if (ev.kind === 'external') {
      fail('ERR_EXTERNAL_CALL', `Forbidden external event detected`, { ...ctx, seq: ev.seq });
    }
    prevSeq = ev.seq;
    prevMs = ev.ms;
  }
  return { count: events.length, endMs: prevMs };
}

function recomputeIntervalsAndPeaks(events, mode, ctx = {}) {
  const { endMs } = validateEventSequence(events, ctx);
  const intervals = [];
  const active = [];
  const peaks = {};

  const finish = (entry, ev, reason) => {
    entry.end = ev.ms;
    entry.duration = +(ev.ms - entry.start).toFixed(3);
    entry.reason = reason;
    const idx = active.indexOf(entry);
    active.splice(idx, 1);
  };

  for (const ev of events) {
    if (ev.kind === 'host-exit') {
      for (const entry of [...active]) {
        if (entry.worker === ev.worker) {
          const allowedWindowHold = entry.resource === 'ego_surface' && mode === 'wrong-login' && entry.side === 'A';
          const allowedCrashHold = Boolean(CRASH[mode]) && entry.side === 'A' && entry.worker === 'L1';
          if (!allowedWindowHold && !allowedCrashHold) {
            fail('ERR_UNCLOSED_RESOURCE', `Resource ${entry.resource} (${entry.kind}) lacked release before host-exit`, {
              ...ctx,
              seq: ev.seq
            });
          }
          finish(entry, ev, entry.resource === 'ego_surface' ? 'window-held' : 'host-exit');
        }
      }
      continue;
    }
    if (!ev.resource) continue;
    if (ev.kind === 'release') {
      const startEntry = active.find(
        x => x.worker === ev.worker && x.resource === ev.resource && x.id === ev.id && x.kind === ev.kindOf
      );
      if (!startEntry) {
        fail('ERR_RESOURCE_RELEASE', `Release event without matching active interval (${ev.resource}/${ev.kindOf})`, {
          ...ctx,
          seq: ev.seq
        });
      }
      finish(startEntry, ev, 'returned');
    } else {
      const entry = {
        side: ev.side,
        id: ev.id,
        worker: ev.worker,
        kind: ev.kind,
        resource: ev.resource,
        start: ev.ms,
        startSeq: ev.seq
      };
      intervals.push(entry);
      active.push(entry);
      peaks[entry.resource] = Math.max(
        peaks[entry.resource] || 0,
        active.filter(a => a.resource === entry.resource).length
      );
      if (entry.kind === 'window') {
        entry.channel = 'gemini_web' + ev.slot;
        peaks[entry.channel] = Math.max(
          peaks[entry.channel] || 0,
          active.filter(a => a.channel === entry.channel).length
        );
      }
      peaks.all = Math.max(peaks.all || 0, active.length);
    }
  }

  if (active.length > 0) {
    fail('ERR_UNCLOSED_RESOURCE', `Unclosed active resource interval at end of case: ${active[0].resource}`, {
      ...ctx,
      seq: active[0].startSeq
    });
  }

  for (const [key, peak] of Object.entries(peaks)) {
    if (key !== 'all' && peak > 1) {
      fail('ERR_RESOURCE_PEAK', `Concurrency peak for ${key} is ${peak} (> 1)`, ctx);
    }
  }

  const overlap = {};
  for (const kind of ['up', 'dispatch', 'window', 'muse', 'gate']) {
    const pairs = SIDES.map(side => intervals.find(x => x.side === side && x.kind === kind));
    overlap[kind] = pairs.every(Boolean)
      ? +Math.max(0, Math.min(...pairs.map(x => x.end)) - Math.max(...pairs.map(x => x.start))).toFixed(3)
      : 0;
  }

  if (overlap.window > 0) {
    fail('ERR_OVERLAP', `Serial window overlap must be 0, got ${overlap.window}`, ctx);
  }
  if (overlap.gate > 0) {
    fail('ERR_OVERLAP', `Serial gate overlap must be 0, got ${overlap.gate}`, ctx);
  }

  if (!PREFLIGHT.includes(mode) && !commonUp(mode) && mode !== 'startup') {
    if (!(overlap.up > 0)) {
      fail('ERR_OVERLAP', `Parallel up overlap expected > 0, got ${overlap.up}`, ctx);
    }
    const upA = intervals.find(x => x.side === 'A' && x.kind === 'up');
    const upB = intervals.find(x => x.side === 'B' && x.kind === 'up');
    const rA = events.find(e => e.side === 'A' && e.kind === 'up-rendezvous');
    const rB = events.find(e => e.side === 'B' && e.kind === 'up-rendezvous');
    if (!upA || !upB || !rA || !rB) {
      fail('ERR_RENDEZVOUS', `Missing up-rendezvous or up interval in parallel mode`, ctx);
    }
    const ovStart = Math.max(upA.start, upB.start);
    const ovEnd = Math.min(upA.end, upB.end);
    if (rA.ms < ovStart || rB.ms < ovStart) {
      fail('ERR_RENDEZVOUS', `up-rendezvous occurred before overlap started (${ovStart})`, { ...ctx, seq: Math.min(rA.seq, rB.seq) });
    }
    // In quota mode, side A throws immediately after entering up, so side B's up-rendezvous
    // is stamped slightly after A releases its interval, while still starting after both entered up.
    if (mode !== 'quota' && (rA.ms > ovEnd || rB.ms > ovEnd)) {
      fail('ERR_RENDEZVOUS', `up-rendezvous occurred outside up overlap [${ovStart}, ${ovEnd}]`, {
        ...ctx,
        seq: rA.ms > ovEnd ? rA.seq : rB.seq
      });
    }
  }

  if (PARALLEL.includes(mode) || isCold(mode) || mode === 'slow-setup') {
    if (!(overlap.muse > 0)) {
      fail('ERR_OVERLAP', `Parallel muse overlap expected > 0, got ${overlap.muse}`, ctx);
    }
    const mA = intervals.find(x => x.side === 'A' && x.kind === 'muse');
    const mB = intervals.find(x => x.side === 'B' && x.kind === 'muse');
    const rA = events.find(e => e.side === 'A' && e.kind === 'muse-rendezvous');
    const rB = events.find(e => e.side === 'B' && e.kind === 'muse-rendezvous');
    if (!mA || !mB || !rA || !rB) {
      fail('ERR_RENDEZVOUS', `Missing muse-rendezvous or muse interval in parallel mode`, ctx);
    }
    const ovStart = Math.max(mA.start, mB.start);
    const ovEnd = Math.min(mA.end, mB.end);
    if (rA.ms < ovStart || rA.ms > ovEnd || rB.ms < ovStart || rB.ms > ovEnd) {
      fail('ERR_RENDEZVOUS', `muse-rendezvous outside muse overlap [${ovStart}, ${ovEnd}]`, {
        ...ctx,
        seq: rA.ms < ovStart || rA.ms > ovEnd ? rA.seq : rB.seq
      });
    }
  }

  const counts = {};
  for (const side of SIDES) {
    const rows = events.filter(ev => ev.side === side);
    counts[side] = Object.fromEntries(COUNT_NAMES.map(k => [k, rows.filter(e => e.kind === k).length]));
    counts[side].approved = rows.filter(e => e.kind === 'terminal' && e.verdict === 'approve').length;
  }

  return {
    peaks,
    overlap,
    intervals: intervals.map(({ startSeq, ...rest }) => rest),
    counts,
    durationMs: +endMs.toFixed(3)
  };
}

function buildExpectedMatrix(row, def) {
  const { mode, hosts, jobs, audit, cloud, plan, events } = row;
  const wanted = {};
  const actual = {};
  const setCheck = (key, want, got) => {
    wanted[key] = want;
    actual[key] = got ?? null;
  };
  const yes = (key, cond) => setCheck(key, true, !!cond);
  const seen = (side, kind) => events.find(e => e.side === side && e.kind === kind);
  const ticket = q => events.find(e => e.kind === 'contended' && e.queue === q && Array.isArray(e.tickets) && e.tickets.length >= 2);
  const reject = PREFLIGHT.includes(mode);
  const retry = RECOVERABLE.includes(mode);
  const extra = retry || UNCERTAIN.includes(mode);
  const launches = hosts.filter(h => h.worker.startsWith('L'));
  const recoveries = hosts.filter(h => h.worker.startsWith('R'));

  const recomputed = recomputeIntervalsAndPeaks(events, mode, {
    source: row._source || 'case',
    round: row._round ?? null,
    caseMode: mode
  });
  const { peaks, overlap, counts } = recomputed;

  setCheck('controller', [], row.faults);
  setCheck('external', 0, row.external);
  setCheck('start.hosts', mode === 'same-request' || !COMBINED.includes(mode) ? 2 : 1, launches.length);
  setCheck('start.refused', reject || mode === 'same-request' ? 1 : 0, launches.filter(h => h.refused).length);
  setCheck('start.exit', CRASH[mode] || 0, launches.find(h => h.worker === 'L1')?.code);
  yes('start.otherExits', hosts.every(h => h.code === (h.worker === 'L1' ? CRASH[mode] || 0 : 0)));
  setCheck('registered', reject ? 0 : COMBINED.includes(mode) ? 1 : 2, audit.issued.length);
  yes('registrationRoutes', audit.issued.every(q => q.valid));
  setCheck('jobs', reject ? 0 : mode === 'startup' ? 1 : extra ? 3 : 2, jobs.length);
  yes('savedVersion', hosts.every(h => h.revision === plan.revision));
  yes(
    'auditReplay',
    audit.noNewJobs &&
      audit.untouched &&
      audit.readable &&
      audit.replays.length === (reject ? 0 : plan.requests.length) &&
      [...audit.replays, ...audit.recoveries, ...audit.checkpoints].every(x => x.refused)
  );
  yes('noLiveTickets', audit.tickets.every(x => x.live === false));
  const orphan = launches.find(h => h.worker === 'L1')?.pid;
  yes('noAbandonedTickets', audit.tickets.every(x => CRASH[mode] && x.pid === orphan));
  setCheck('countDeadTickets', mode === 'exit-folder' ? 2 : CRASH[mode] ? 1 : 0, audit.tickets.length);
  setCheck('sharedDriveRoots', 1, cloud.roots);
  setCheck('openWindows', mode === 'wrong-login' ? ['A'] : [], cloud.spaceOwners);
  setCheck('peak.ego_surface', reject ? 0 : 1, peaks.ego_surface || 0);
  setCheck('peak.doubao', reject || mode.startsWith('swap-') ? 0 : 1, peaks.doubao || 0);
  yes('accountLimits', Object.entries(peaks).every(([k, n]) => k === 'all' || n <= 1));
  yes('serialWindows', overlap.window === 0);
  yes('serialGate', overlap.gate === 0);

  if (!reject && !commonUp(mode) && mode !== 'startup') {
    yes('overlap.up', overlap.up > 0 && SIDES.every(k => seen(k, 'up-rendezvous')));
    const a = seen('A', 'up');
    const b = seen('B', 'up');
    yes('executionHosts', a && b && (a.pid === b.pid) === COMBINED.includes(mode));
  }
  if (PARALLEL.includes(mode) || isCold(mode) || mode === 'slow-setup') {
    yes('overlap.muse', overlap.muse > 0 && SIDES.every(k => seen(k, 'muse-rendezvous')));
  }
  if (PARALLEL.includes(mode)) {
    yes('wait.window', ticket('ego_surface'));
    yes('wait.gate', ticket('doubao'));
  }
  if (isCold(mode)) {
    yes('sharedColdStart', SIDES.every(s => seen(s, 'empty-root')));
    yes('wait.root', ticket(ROOT_LOCK));
    setCheck('uniqueRootCreation', 1, events.filter(e => e.kind === 'create-root').length);
    setCheck('directories', ['cancel-folder', 'cancel-wakeup', 'exit-folder'].includes(mode) ? 4 : 7, events.filter(e => e.kind === 'created-folder').length);
  }
  if (mode === 'slow-setup') {
    yes(
      'distinctSlotSetup',
      seen('A', 'slot-provision')?.seq < seen('B', 'terminal')?.seq &&
        seen('B', 'terminal')?.seq < seen('A', 'created-folder')?.seq
    );
  }
  if (mode === 'remote-clash') yes('observedConflict', seen('A', 'foreign-creation') && counts.A.write === 1);
  if (mode === 'foreign-folder') setCheck('foreignWrite', 0, counts.A.write);
  if (mode === 'cancel-folder' || mode === 'cancel-wakeup') setCheck('beforeAnyWrite', 0, counts.A.write);
  if (mode === 'exit-folder') {
    yes(
      'deadCreator',
      audit.tickets.some(x => x.queue === ROOT_LOCK && !x.live) &&
        seen('A', 'created-folder')?.seq < seen('A', 'host-exit')?.seq &&
        seen('A', 'host-exit')?.seq < seen('B', 'created-folder')?.seq
    );
  }
  if (commonUp(mode)) yes('wait.codebuddy', ticket('codebuddy'));
  if (mode === 'same-web') yes('wait.sameWeb', ticket('gemini_web2'));
  if (mode === 'same-muse') yes('wait.sameMuse', ticket('muse_web1'));
  if (mode === 'same-request') {
    yes(
      'oneBatch',
      launches.filter(h => h.launched?.length === 2).length === 1 &&
        events.filter(e => e.kind === 'submit').every(e => e.request === plan.requests[0].request)
    );
  }
  if (mode === 'startup') {
    yes('partialStart', launches[0]?.failedStart && launches[0].launched[0]?.status === 'failed' && !launches[0].launched[0]?.id);
  }
  if (mode.startsWith('cancel-')) {
    const signal = events.find(e => e.kind === 'cancel-requested');
    const key = {
      'cancel-window': 'ego_surface',
      'cancel-gate': 'doubao',
      'cancel-up': 'codebuddy',
      'cancel-folder': ROOT_LOCK,
      'cancel-wakeup': ROOT_LOCK
    }[mode];
    yes('cancelOne', signal?.accepted && signal.target === jobs.find(j => j.side === 'A')?.id);
    if (BOUNDARY.includes(mode)) {
      const writes = events.filter(e => e.side === 'A' && e.kind === 'write' && e.op !== 'trash_file');
      const allowed = {
        'cancel-new-slot': [],
        'cancel-draft': [],
        'cancel-content': ['create_file'],
        'cancel-upload': ['create_file', 'batch_update_document']
      };
      setCheck('writeBoundary', allowed[mode], writes.map(x => x.op));
      yes(
        'stopOnAck',
        signal &&
          seen('A', 'fixed')?.seq < signal.seq &&
          seen('A', 'terminal')?.seq > signal.seq &&
          writes.every(e => e.seq < signal.seq)
      );
    }
    if (key) {
      yes('cancelRealWait', ticket(key) && ticket(key).seq < signal?.seq && seen('A', 'terminal')?.seq > signal?.seq);
      const unsent = {
        'cancel-up': 'up',
        'cancel-window': 'window',
        'cancel-gate': 'gate',
        'cancel-folder': 'write',
        'cancel-wakeup': 'write'
      }[mode];
      yes(
        'cancelBeforeSubmit',
        !seen('A', unsent) &&
          (mode === 'cancel-window'
            ? !!seen('A', 'dispatch')
            : key === ROOT_LOCK
              ? !!seen('A', 'fixed')
              : signal?.intakes[mode === 'cancel-up' ? 0 : 3] === false)
      );
    }
  }
  if (mode === 'late-live') {
    yes(
      'independentWhileAwaitingReceipt',
      seen('A', 'waiting')?.seq < seen('B', 'terminal')?.seq &&
        seen('B', 'terminal')?.seq < seen('A', 'delivered')?.seq &&
        seen('A', 'delivered')?.seq < seen('A', 'receive')?.seq
    );
  }
  if (mode === 'pending-late') {
    yes(
      'pendingResumed',
      seen('A', 'queue-observed')?.state === 'pending' &&
        seen('A', 'queue-observed')?.seq < seen('A', 'waiting')?.seq &&
        seen('A', 'waiting')?.seq < seen('A', 'delivered')?.seq &&
        seen('A', 'delivered')?.seq < seen('A', 'receive')?.seq
    );
  }
  if (mode === 'late-recover') {
    yes(
      'lateOnOriginal',
      seen('A', 'waiting')?.seq < seen('A', 'terminal')?.seq &&
        seen('A', 'terminal')?.seq < seen('A', 'delivered')?.seq &&
        seen('A', 'delivered')?.seq < seen('A', 'receive')?.seq
    );
  }
  if (CRASH[mode]) {
    yes(
      'isolatedCrash',
      seen('B', 'up')?.seq < seen('A', 'host-exit')?.seq && seen('A', 'host-exit')?.seq < seen('B', 'terminal')?.seq
    );
    yes(
      'projectedOwnerExit',
      jobs.some(j => j.side === 'A' && !j.parent && j.ownerExited && j.status === 'blocked' && j.stored === 'running')
    );
    const key = mode === 'gate-exit' ? 'doubao' : 'muse_web1';
    yes(
      'deadTicketNotBlocking',
      audit.tickets.some(x => x.queue === key && !x.live) &&
        events.some(x => x.resource === key && x.kind !== 'release' && x.seq > seen('A', 'host-exit')?.seq)
    );
  }

  const executionId = jobs.find(j => j.side === 'A' && !j.parent)?.id;
  if (extra) {
    setCheck('recovery.hosts', retry ? 2 : 1, recoveries.length);
    setCheck('recovery.refused', retry ? 1 : 0, recoveries.filter(h => h.refused).length);
    yes('preserved', audit.unchanged);
    const child = jobs.find(j => j.parent);
    yes('claim', !!child && child.id === audit.claim && child.parent === executionId && child.side === 'A');
    yes('upstreamCarried', child?.roles.slice(0, 2).every(r => r.carried === child.parent && !r.attempted));
    yes(
      'noReissue',
      !events.some(e => e.worker?.startsWith('R') && ['up', 'dispatch', 'window', 'web', 'write', 'enqueue', 'upload'].includes(e.kind))
    );
    if (retry) yes('recoveredReceipt', child?.receipt?.recovered);
    if (UNCERTAIN.includes(mode)) {
      setCheck('uncertain', 'uncertain', seen('A', 'queue-observed')?.state);
      yes('reviewRequired', child?.roles[2].reason?.includes('暂停等待对账') && child?.roles[2].reason?.includes('禁止补发'));
    }
  }

  for (const s of SIDES) {
    const want = expectedForModeSide(mode, s);
    const d = def[s];
    const items = jobs.filter(j => j.side === s);
    const job = items.find(j => j.parent) || items[0];
    const at = k => seen(s, k);
    const match = (k, x) => yes(`${s}.${k}`, x);
    for (const [k, v] of Object.entries(want)) {
      setCheck(`${s}.${k}`, v, k === 'state' ? job?.status ?? 'absent' : counts[s][k]);
    }
    if (want.state === 'absent') continue;
    const prefix = ['up', 'dispatch', 'window', 'web', 'web-receipt', 'enqueue', 'fixed', 'upload', 'verified', 'receive', 'gate'];
    setCheck(
      `${s}.order`,
      prefix.filter(k => want[k]),
      events.filter(e => e.side === s && prefix.includes(e.kind)).map(e => e.kind)
    );
    match(
      'job',
      job?.team === d.team.id &&
        equal(job.spec, d.spec) &&
        job.roles[3].gate &&
        equal(
          job.roles.map(r => r.node),
          d.team.stages.map(x => x.roles[0].node)
        ) &&
        job.roles[1].dispatch === d.up
    );
    match('allEventsBound', events.filter(x => x.side === s && x.id).every(x => items.some(j => j.id === x.id)));
    if (want.up) match('upstream', at('up')?.node === d.up && at('up').taskMatch);
    if (want.dispatch) {
      match('operator', at('dispatch')?.upstream && at('dispatch').operator === d.up && at('dispatch').target === d.web);
    }
    if (want.web) {
      const sent = at('web');
      const receipt = at('web-receipt');
      match(
        'webBinding',
        sent?.attempted &&
          sent.carried &&
          sent.target === d.web &&
          sent.operator === d.up &&
          sent.order === at('dispatch')?.order &&
          sent.order === receipt?.order &&
          receipt.cleanup === 'closed' &&
          receipt.drive === 'X' &&
          receipt.sha === sha256(Buffer.from(d.created, 'utf8')) &&
          job?.webReceipt?.job === sent.order &&
          job.webReceipt.operator === d.up
      );
      const packet = at('upload');
      const fixed = at('fixed');
      match(
        'beforeFirstWrite',
        fixed?.valid &&
          (!at('write') || fixed.seq < at('write').seq) &&
          fixed.order === at('enqueue')?.order &&
          equal(at('enqueue')?.spec, d.spec)
      );
      if (want.upload) {
        match(
          'packet',
          packet?.valid &&
            packet.order === fixed?.order &&
            packet.ref === fixed.ref &&
            packet.digest === fixed.digest &&
            packet.slot === d.slot &&
            equal(packet.spec, d.spec)
        );
      }
      if (want.enqueued) {
        match('enqueued', at('enqueued')?.remote === packet?.remote && at('enqueued')?.digest === packet?.digest);
      }
      if (want.receive) {
        const rec = at('receive');
        const remote = at('delivered');
        match(
          'dedicated',
          rec?.valid &&
            rec.transport === 'drive-queue' &&
            rec.remote === remote?.remote &&
            remote.from === s &&
            remote.contents === s &&
            job?.physical?.matches &&
            job.physical.digest &&
            job.physical.remote === remote.remote
        );
        match(
          'ids',
          !!packet &&
            [rec, remote, at('verified'), job?.physical, job?.artifact, job?.receipt, ...(want.gate ? [at('gate')] : [])].every(
              v => v && v.order === packet.order && v.ref === packet.ref && v.slot === d.slot
            )
        );
        match(
          'bytes',
          job?.artifact?.verified &&
            job.artifact.file === 'timeline.tsv' &&
            at('verified')?.valid &&
            [job.physical, job.artifact, at('verified')].every(x => x?.sha === d.sha && x.bytes === d.bytes) &&
            equal(job.artifact.tsv.cutPointsMs, d.spec.cutPointsMs) &&
            job.artifact.tsv.durationMs === 10000
        );
      } else {
        match('noBadDelivery', !job?.artifact && !job?.receipt && !job?.physical && !job?.gateTaken);
      }
    }
    if (want.gate) {
      const gateEv = at('gate');
      match(
        'gateEvidence',
        gateEv?.node === 'doubao' &&
          gateEv.spec &&
          gateEv.taken &&
          gateEv.valid &&
          gateEv.sha === d.sha &&
          equal(gateEv.cuts, d.spec.cutPointsMs) &&
          job?.gateTaken
      );
    } else {
      match('notTaken', !job?.gateTaken);
    }
    if (want.approved) {
      match(
        'sealed',
        job?.verdict === 'approve' &&
          job.trace.verified === 4 &&
          job.trace.missing.length === 0 &&
          job.trace.reconciliation.some(x => x.stage === 3 && x.state === 'confirmed' && !x.hold)
      );
    }
    if (s === 'A' && mode === 'quota') {
      match('quota', job?.trace.reconciliation.some(x => x.stage === 0 && x.state === 'quota' && !x.hold));
    }
    if (s === 'A' && GATED.includes(mode)) {
      const gateState = job?.trace.reconciliation.find(x => x.stage === 3);
      if (mode === 'gate-reject') {
        match('declined', job?.verdict === 'reject' && gateState?.state === 'confirmed' && !gateState.hold);
      } else {
        const returned = mode === 'gate-late' || mode === 'gate-conflict';
        match(
          'reconcile',
          gateState?.hold &&
            gateState.state === (returned ? 'confirmed' : 'unconfirmed') &&
            job?.gateReply === returned &&
            !job.verdict
        );
      }
    }
  }

  if (expectedForModeSide(mode, 'A').upload && expectedForModeSide(mode, 'B').upload) {
    yes(
      'distinctOrders',
      seen('A', 'upload')?.order !== seen('B', 'upload')?.order &&
        seen('A', 'upload')?.ref !== seen('B', 'upload')?.ref &&
        seen('A', 'web')?.order !== seen('B', 'web')?.order &&
        seen('A', 'upload')?.remote !== seen('B', 'upload')?.remote
    );
  }
  if (mode === 'cross-reference') {
    yes('wrongRef', seen('A', 'delivered')?.ref === seen('B', 'upload')?.ref && seen('A', 'delivered')?.order === seen('A', 'upload')?.order);
  } else if (mode.startsWith('cross-') || mode.startsWith('swap-')) {
    if (mode.endsWith('bytes')) {
      yes('mismatchedBytes', seen('A', 'delivered')?.sha === def.A.sha && seen('A', 'delivered')?.fileSha === def.B.sha);
    }
    const field = mode.includes('receipt') ? 'from' : 'contents';
    yes('swapObserved', seen('A', 'delivered')?.[field] === 'B' && seen('B', 'delivered')?.[field] === (mode.startsWith('swap-') ? 'A' : 'B'));
  }

  return { recomputed, wanted, actual };
}

function verifyCaseRow(row, def, ctx = {}) {
  if (!row || typeof row !== 'object') {
    fail('ERR_CASE_INVALID', 'Case row must be an object', ctx);
  }
  const mode = row.mode;
  const caseCtx = { ...ctx, caseMode: mode };
  if (typeof mode !== 'string' || !PLANS.full.includes(mode)) {
    fail('ERR_CASE_MODE', `Unknown case mode '${mode}'`, caseCtx);
  }
  if (row.external !== 0) {
    fail('ERR_EXTERNAL_CALL', `Case external count must be 0, got ${row.external}`, caseCtx);
  }
  if (!Array.isArray(row.faults) || row.faults.length > 0) {
    fail('ERR_CONTROLLER_FAULT', `Case faults must be empty`, caseCtx);
  }
  if (!Array.isArray(row.hosts) || !Array.isArray(row.jobs) || !row.audit || !row.cloud || !row.plan) {
    fail('ERR_CASE_INVALID', `Missing required structural fields (hosts/jobs/audit/cloud/plan)`, caseCtx);
  }

  // Explicit semantic checks with high-signal error codes before general matrix matching
  const events = row.events;
  const { recomputed, wanted, actual } = buildExpectedMatrix({ ...row, _source: ctx.source, _round: ctx.round }, def);
  const { counts, peaks, overlap } = recomputed;

  if (!equal(counts, row.counts)) {
    fail('ERR_SUMMARY_TAMPERED', `Reported counts differ from raw event recount`, caseCtx);
  }
  if (!equal(peaks, row.peaks)) {
    fail('ERR_SUMMARY_TAMPERED', `Reported peaks differ from raw event recount`, caseCtx);
  }
  if (!equal(overlap, row.overlap)) {
    fail('ERR_SUMMARY_TAMPERED', `Reported overlap differs from raw event recount`, caseCtx);
  }
  if (row.intervals && !equal(recomputed.intervals, row.intervals)) {
    fail('ERR_SUMMARY_TAMPERED', `Reported intervals differ from raw event recount`, caseCtx);
  }

  // Check recovery re-issue and duplicate dispatch / upload
  for (const side of SIDES) {
    const sideEvents = events.filter(e => e.side === side);
    const recoveryReissue = sideEvents.find(
      e => e.worker?.startsWith('R') && ['up', 'dispatch', 'window', 'web', 'write', 'enqueue', 'upload'].includes(e.kind)
    );
    if (recoveryReissue) {
      fail('ERR_RECOVERY_REISSUE', `Recovery worker ${recoveryReissue.worker} re-issued ${recoveryReissue.kind}`, {
        ...caseCtx,
        seq: recoveryReissue.seq
      });
    }
    for (const kind of ['up', 'dispatch', 'window', 'web', 'web-receipt', 'enqueue', 'fixed', 'upload']) {
      const hits = sideEvents.filter(e => e.kind === kind);
      if (hits.length > 1) {
        fail('ERR_DUPLICATE_OPERATION', `Duplicate ${kind} on side ${side} (${hits.length} times)`, {
          ...caseCtx,
          seq: hits[1].seq
        });
      }
    }
    const webSlot = +def[side].web.at(-1);
    const museSlot = def[side].slot;
    const isReceiptSwapped = mode === 'swap-receipts' || (side === 'A' && mode === 'cross-receipt');
    for (const ev of sideEvents) {
      if (ev.slot != null) {
        if (['dispatch', 'window', 'web'].includes(ev.kind) && ev.slot !== webSlot) {
          fail('ERR_ACCOUNT_MISMATCH', `Web slot mismatch on side ${side} (${ev.kind}): expected ${webSlot}, got ${ev.slot}`, {
            ...caseCtx,
            seq: ev.seq
          });
        }
        if (
          ['enqueue', 'fixed', 'upload', 'enqueued', 'reconcile', 'queue-observed', 'poll', 'verified', 'receive', 'gate'].includes(ev.kind) &&
          ev.slot !== museSlot
        ) {
          fail('ERR_ACCOUNT_MISMATCH', `Muse slot mismatch on side ${side} (${ev.kind}): expected ${museSlot}, got ${ev.slot}`, {
            ...caseCtx,
            seq: ev.seq
          });
        }
        if (ev.kind === 'delivered' && !isReceiptSwapped && ev.slot !== museSlot) {
          fail('ERR_ACCOUNT_MISMATCH', `Delivered slot mismatch on side ${side}: expected ${museSlot}, got ${ev.slot}`, {
            ...caseCtx,
            seq: ev.seq
          });
        }
      }
      if (ev.operator != null && ev.operator !== def[side].up) {
        fail('ERR_ACCOUNT_MISMATCH', `Operator mismatch on side ${side} (${ev.kind}): expected ${def[side].up}, got ${ev.operator}`, {
          ...caseCtx,
          seq: ev.seq
        });
      }
    }
  }

  // Check cancellation zero write/upload after cancel-requested
  if (mode.startsWith('cancel-')) {
    const sig = events.find(e => e.kind === 'cancel-requested');
    if (!sig || !sig.accepted) {
      fail('ERR_CANCEL_VIOLATION', `Missing accepted cancel-requested event`, caseCtx);
    }
    const postCancelWriteOrUpload = events.find(
      e => e.side === 'A' && e.seq > sig.seq && ((e.kind === 'write' && e.op !== 'trash_file') || e.kind === 'upload')
    );
    if (postCancelWriteOrUpload) {
      fail('ERR_CANCEL_VIOLATION', `Side A performed ${postCancelWriteOrUpload.kind} after cancel-requested (seq ${sig.seq})`, {
        ...caseCtx,
        seq: postCancelWriteOrUpload.seq
      });
    }
  }

  // Check all independent assertions
  const failed = Object.keys(wanted).filter(k => !equal(wanted[k], actual[k]));
  if (failed.length > 0) {
    const firstKey = failed[0];
    let errCode = 'ERR_ASSERTION_MISMATCH';
    if (firstKey.includes('dedicated') || firstKey.includes('bytes') || firstKey.includes('distinctOrders') || firstKey.includes('noBadDelivery')) {
      errCode = 'ERR_CROSS_TEAM';
    } else if (firstKey.includes('ids') || firstKey.includes('webBinding') || firstKey.includes('operator')) {
      errCode = 'ERR_ACCOUNT_MISMATCH';
    } else if (firstKey.includes('noReissue') || firstKey.includes('recovery')) {
      errCode = 'ERR_RECOVERY_REISSUE';
    } else if (firstKey.includes('cancel') || firstKey.includes('writeBoundary') || firstKey.includes('stopOnAck')) {
      errCode = 'ERR_CANCEL_VIOLATION';
    }
    fail(
      errCode,
      `Independent semantic assertion failed on '${firstKey}': expected=${JSON.stringify(wanted[firstKey])}, actual=${JSON.stringify(actual[firstKey])}`,
      caseCtx
    );
  }

  if (row.pass !== true || !Array.isArray(row.failed) || row.failed.length !== 0) {
    fail('ERR_FALSE_REPORT_STATUS', `Case report status invalid: pass=${row.pass}, failed=${JSON.stringify(row.failed)}`, caseCtx);
  }
  if (!equal(row.expected, wanted)) {
    fail('ERR_FALSE_PASS', `Reported expected assertions differ from independent expectation matrix`, caseCtx);
  }
  if (!equal(row.actual, actual)) {
    fail('ERR_FALSE_PASS', `Reported actual assertions differ from independent assessment`, caseCtx);
  }

  // Distinct items strictly from raw events
  const distinct = {
    requests: [],
    jobs: [],
    webOrders: [],
    museOrders: [],
    museRefs: [],
    uploads: [],
    receipts: []
  };
  for (const ev of events) {
    if (ev.kind === 'submit' && ev.request) distinct.requests.push(ev.request);
    if (ev.kind === 'launched' && Array.isArray(ev.launched)) {
      for (const j of ev.launched) {
        if (j && j.id) distinct.jobs.push(j.id);
      }
    }
    if (ev.kind === 'web' && ev.order) distinct.webOrders.push(ev.order);
    if (ev.kind === 'enqueue' && ev.order) distinct.museOrders.push(ev.order);
    if (ev.kind === 'enqueue' && ev.ref) distinct.museRefs.push(ev.ref);
    if (ev.kind === 'upload' && ev.remote) distinct.uploads.push(ev.remote);
    if (ev.kind === 'receive' && ev.remote) distinct.receipts.push(ev.remote);
  }

  return {
    mode,
    assertions: Object.keys(wanted).length,
    eventCount: events.length,
    counts,
    peaks,
    overlap,
    expected: wanted,
    distinct,
    isCancelCase: mode.startsWith('cancel-'),
    isCrashRecoveryCase: Boolean(CRASH[mode]),
    isCrossIsolationChecked: expectedForModeSide(mode, 'A').receive === 1 || expectedForModeSide(mode, 'B').receive === 1
  };
}

function verifySuiteReport(report, suiteName, roundNum, expectedModes, savedTeam, inputsInfo, startInfo, srcReal, sourceLabel) {
  const ctx = { source: sourceLabel, round: roundNum };
  if (!report || typeof report !== 'object' || !Array.isArray(report.rows)) {
    fail('ERR_REPORT_INVALID', `Report missing rows array`, ctx);
  }
  if (report.external !== 0) {
    fail('ERR_EXTERNAL_CALL', `Report external must be 0, got ${report.external}`, ctx);
  }
  if (report.exit !== 0 || !Array.isArray(report.failures) || report.failures.length > 0) {
    fail('ERR_REPORT_FAILED', `Report exit=${report.exit}, failures=${JSON.stringify(report.failures)}`, ctx);
  }
  if (report.rows.length !== expectedModes.length) {
    fail('ERR_CASE_COUNT', `Expected ${expectedModes.length} cases for ${suiteName}, got ${report.rows.length}`, ctx);
  }
  const actualModes = report.rows.map(r => r.mode);
  if (!equal(actualModes, expectedModes)) {
    fail('ERR_MODE_MISMATCH', `Mode sequence does not match ${suiteName} plan`, ctx);
  }

  // Verify source metadata & src hashes against --root/src
  if (!report.source || report.source.start !== startInfo.sha256) {
    fail('ERR_MANIFEST_MISMATCH', `report.source.start does not match START.sha256`, ctx);
  }
  if (!equal(report.source.pins, inputsInfo.pins)) {
    fail('ERR_MANIFEST_MISMATCH', `report.source.pins does not match inputs/INPUTS.sha256`, ctx);
  }
  if (!report.engine || typeof report.engine !== 'object' || !Object.keys(report.engine).length) {
    fail('ERR_MANIFEST_MISMATCH', `report.engine missing`, ctx);
  }
  for (const [rel, expectedHash] of Object.entries(report.engine)) {
    if (!rel.startsWith('app/server/') || rel.includes('..') || rel.includes('\\')) {
      fail('ERR_PATH_TRAVERSAL', `Invalid engine path in report: ${rel}`, ctx);
    }
    const { bytes } = readRegularBytes(path.join(srcReal, rel), MAX_MANIFEST_BYTES, srcReal, `engine/${rel}`, ctx);
    if (sha256(bytes) !== expectedHash) {
      fail('ERR_SOURCE_HASH_MISMATCH', `Engine file hash mismatch for ${rel}`, ctx);
    }
  }
  for (const [group, entries] of [['drivers', report.drivers], ['driversB2', report.driversB2]]) {
    if (!entries || typeof entries !== 'object' || !Object.keys(entries).length) {
      fail('ERR_MANIFEST_MISMATCH', `report.${group} missing`, ctx);
    }
    for (const [name, expectedHash] of Object.entries(entries)) {
      if (!/^[a-z0-9-]+\.cjs$/.test(name)) {
        fail('ERR_PATH_TRAVERSAL', `Invalid ${group} entry: ${name}`, ctx);
      }
      const { bytes } = readRegularBytes(path.join(srcReal, 'tests', name), MAX_MANIFEST_BYTES, srcReal, `${group}/${name}`, ctx);
      if (sha256(bytes) !== expectedHash) {
        fail('ERR_SOURCE_HASH_MISMATCH', `${group} file hash mismatch for tests/${name}`, ctx);
      }
    }
  }

  let totalEvents = 0;
  let totalAssertions = 0;
  let passedCases = 0;
  const caseResults = [];
  const planPairs = [];

  for (const row of report.rows) {
    const def = buildModeDef(row.mode, savedTeam);
    const res = verifyCaseRow(row, def, ctx);
    caseResults.push(res);
    planPairs.push([row.mode, res.expected]);
    totalEvents += res.eventCount;
    totalAssertions += res.assertions;
    passedCases++;
  }

  const computedPlan = jsonHash(planPairs);
  if (report.plan !== computedPlan) {
    fail('ERR_PLAN_MISMATCH', `Recomputed plan digest ${computedPlan} differs from report.plan ${report.plan}`, ctx);
  }
  if (report.total !== expectedModes.length || report.passed !== passedCases || report.assertions !== totalAssertions) {
    fail(
      'ERR_SUMMARY_MISMATCH',
      `Report summary mismatch: total=${report.total}/${expectedModes.length}, passed=${report.passed}/${passedCases}, assertions=${report.assertions}/${totalAssertions}`,
      ctx
    );
  }

  return {
    round: report.round,
    total: passedCases,
    passed: passedCases,
    assertions: totalAssertions,
    events: totalEvents,
    plan: computedPlan,
    caseResults
  };
}

function verifyRaceIndex(indexDoc, raceTag, roundLoader, ctx = {}) {
  if (!indexDoc || typeof indexDoc !== 'object' || !Array.isArray(indexDoc.reports)) {
    fail('ERR_RACE_INDEX', `Invalid race index structure`, ctx);
  }
  if (indexDoc.suite !== 'race' || indexDoc.rounds !== 8 || !equal(indexDoc.modes, PLANS.race)) {
    fail('ERR_RACE_INDEX', `Race index suite/rounds/modes mismatch plan`, ctx);
  }
  if (indexDoc.reports.length !== 8) {
    fail('ERR_RACE_INDEX', `Expected 8 round reports in race index, got ${indexDoc.reports.length}`, ctx);
  }
  if (indexDoc.external !== 0 || indexDoc.exit !== 0) {
    fail('ERR_RACE_INDEX', `Race index external=${indexDoc.external}, exit=${indexDoc.exit}`, ctx);
  }

  const seenRounds = new Set();
  const seenRecords = new Set();
  const roundResults = [];
  let sumTotal = 0;
  let sumPassed = 0;
  let sumAssertions = 0;
  let sumEvents = 0;

  for (let i = 0; i < indexDoc.reports.length; i++) {
    const entry = indexDoc.reports[i];
    const expectedRound = i + 1;
    const roundCtx = { ...ctx, round: entry?.round ?? expectedRound };
    if (!entry || entry.round !== expectedRound || seenRounds.has(entry.round)) {
      fail('ERR_RACE_INDEX', `Missing or duplicate/out-of-order round at index ${i}: got round=${entry?.round}`, roundCtx);
    }
    seenRounds.add(entry.round);
    const expectedRecord = `${raceTag}-r${expectedRound}`;
    if (entry.record !== expectedRecord || seenRecords.has(entry.record)) {
      fail('ERR_BAD_REPORT_NAME', `Unexpected or duplicate round record '${entry.record}' (expected '${expectedRecord}')`, roundCtx);
    }
    seenRecords.add(entry.record);

    const { report, sha256: actualHash } = roundLoader(entry.record, expectedRound);
    if (entry.hash !== actualHash) {
      fail('ERR_RACE_INDEX_HASH', `Round ${expectedRound} hash mismatch: index=${entry.hash}, actual=${actualHash}`, roundCtx);
    }
    if (entry.total !== 23 || entry.passed !== 23 || entry.external !== 0 || entry.exit !== 0) {
      fail('ERR_RACE_INDEX', `Round ${expectedRound} index summary invalid`, roundCtx);
    }
    if (entry.plan !== report.plan || entry.assertions !== report.assertions || entry.passed !== report.passed || entry.total !== report.total) {
      fail('ERR_RACE_INDEX', `Round ${expectedRound} index metadata differs from round report`, roundCtx);
    }
    roundResults.push({ entry, report });
    sumTotal += report.total;
    sumPassed += report.passed;
    sumAssertions += report.assertions;
    sumEvents += report.events;
  }

  const basePlan = roundResults[0].report.plan;
  for (const r of roundResults) {
    if (r.report.plan !== basePlan) {
      fail('ERR_PLAN_MISMATCH', `Round ${r.report.round} plan ${r.report.plan} differs from round 1 plan ${basePlan}`, {
        ...ctx,
        round: r.report.round
      });
    }
  }
  if (indexDoc.total !== sumTotal || indexDoc.passed !== sumPassed) {
    fail('ERR_RACE_INDEX', `Race index totals (${indexDoc.passed}/${indexDoc.total}) mismatch round sums (${sumPassed}/${sumTotal})`, ctx);
  }

  return {
    rounds: 8,
    perRoundCases: 23,
    total: sumTotal,
    passed: sumPassed,
    assertions: sumAssertions,
    events: sumEvents,
    plan: basePlan,
    roundResults: roundResults.map(x => x.report)
  };
}

function verifyManifests(rootReal, refPathOpt, requiredEvidenceRel) {
  const ctx = { source: 'manifest' };
  // 1. inputs/INPUTS.sha256
  const inputsDirReal = resolveSafeDir(path.join(rootReal, 'inputs'), 'inputs dir', ctx);
  const { bytes: inputsBytes } = readRegularBytes(path.join(inputsDirReal, 'INPUTS.sha256'), MAX_MANIFEST_BYTES, inputsDirReal, 'inputs/INPUTS.sha256', ctx);
  const inputsSha = sha256(inputsBytes);
  if (inputsSha !== EXPECTED_INPUTS_SHA) {
    fail('ERR_MANIFEST_MISMATCH', `inputs/INPUTS.sha256 digest mismatch`, ctx);
  }
  const inputEntries = parseShaManifest(inputsBytes.toString('utf8'), 'inputs/INPUTS.sha256', false, ctx);
  if (inputEntries.length !== 6) {
    fail('ERR_MANIFEST_MISMATCH', `inputs/INPUTS.sha256 expected 6 entries, got ${inputEntries.length}`, ctx);
  }
  const pins = {};
  for (const { digest, rel } of inputEntries) {
    if (!/^[a-z0-9-]+\.json$/.test(rel)) {
      fail('ERR_MANIFEST_INVALID', `Unexpected input filename in INPUTS.sha256: ${rel}`, ctx);
    }
    const { bytes } = readRegularBytes(path.join(inputsDirReal, rel), MAX_MANIFEST_BYTES, inputsDirReal, `inputs/${rel}`, ctx);
    if (sha256(bytes) !== digest) {
      fail('ERR_MANIFEST_MISMATCH', `Input file hash mismatch: inputs/${rel}`, ctx);
    }
    pins[rel] = digest;
  }

  // 2. START.sha256 (189 compatibility manifest)
  const { bytes: startBytes } = readRegularBytes(path.join(rootReal, 'START.sha256'), MAX_MANIFEST_BYTES, rootReal, 'START.sha256', ctx);
  const startSha = sha256(startBytes);
  if (startSha !== EXPECTED_START_SHA) {
    fail('ERR_MANIFEST_MISMATCH', `START.sha256 digest mismatch`, ctx);
  }
  const startEntries = parseShaManifest(startBytes.toString('utf8'), 'START.sha256', true, ctx);
  if (startEntries.length !== 189) {
    fail('ERR_MANIFEST_MISMATCH', `START.sha256 expected 189 compatibility entries, got ${startEntries.length}`, ctx);
  }

  // Require a reference even when the data was relocated. Supply --reference if it lives elsewhere.
  const useRefPath = refPathOpt ? path.resolve(refPathOpt) : path.join(rootReal, 'REFERENCE.sha256');
  const { bytes: refBytes } = readRegularBytes(useRefPath, MAX_MANIFEST_BYTES, null, 'REFERENCE.sha256', ctx);
  const refEntries = parseShaManifest(refBytes.toString('utf8'), 'REFERENCE.sha256', true, ctx);
  const covered = new Set();
  for (const { digest, rel } of refEntries) {
    const target = path.join(rootReal, rel);
    const { bytes } = readRegularBytes(target, MAX_REPORT_BYTES, rootReal, rel, ctx);
    if (sha256(bytes) !== digest) {
      fail('ERR_REFERENCE_MISMATCH', `REFERENCE.sha256 mismatch for ${rel}`, ctx);
    }
    covered.add(rel.toLowerCase());
  }
  for (const reqRel of requiredEvidenceRel) {
    if (!covered.has(reqRel.toLowerCase())) {
      fail('ERR_REFERENCE_MISSING', `Required evidence file ${reqRel} is not covered by REFERENCE.sha256`, ctx);
    }
  }
  const referenceInfo = { checked: true, count: refEntries.length, sha256: sha256(refBytes) };

  const { data: savedTeamWrap } = readJsonFile(path.join(inputsDirReal, 'team-with-revision.json'), MAX_MANIFEST_BYTES, inputsDirReal, 'inputs/team-with-revision.json', ctx);
  const { data: savedSpec } = readJsonFile(path.join(inputsDirReal, 'saved-spec.json'), MAX_MANIFEST_BYTES, inputsDirReal, 'inputs/saved-spec.json', ctx);
  if (!equal(savedTeamWrap?.team?.stages?.[2]?.roles?.[0]?.artifactSpec, savedSpec)) {
    fail('ERR_INPUT_CONSISTENCY', `saved-spec.json disagrees with team-with-revision.json`, ctx);
  }

  return {
    inputsInfo: { sha256: inputsSha, pins, count: inputEntries.length },
    startInfo: { sha256: startSha, count: startEntries.length },
    referenceInfo,
    savedTeam: savedTeamWrap.team
  };
}

function aggregateMetrics(allRoundCaseSets) {
  const reqs = new Set();
  const jobs = new Set();
  const webOrders = new Set();
  const museOrders = new Set();
  const museRefs = new Set();
  const uploads = new Set();
  const receipts = new Set();

  let maxSingleResourcePeak = 0;
  let maxEgoSurfacePeak = 0;
  let maxDoubaoPeak = 0;
  let maxWindowOverlapMs = 0;
  let maxGateOverlapMs = 0;
  let parallelUpOverlapCount = 0;
  let parallelMuseOverlapCount = 0;
  let cancelZeroWriteUploadVerified = 0;
  let crashRecoveryNoReissueVerified = 0;
  let crossTeamTimelineIsolationVerified = 0;

  const nodeCallsBySide = {
    A: Object.fromEntries([...COUNT_NAMES, 'approved'].map(k => [k, 0])),
    B: Object.fromEntries([...COUNT_NAMES, 'approved'].map(k => [k, 0]))
  };

  for (const c of allRoundCaseSets) {
    for (const r of c.distinct.requests) reqs.add(r);
    for (const j of c.distinct.jobs) jobs.add(j);
    for (const w of c.distinct.webOrders) webOrders.add(w);
    for (const m of c.distinct.museOrders) museOrders.add(m);
    for (const ref of c.distinct.museRefs) museRefs.add(ref);
    for (const u of c.distinct.uploads) uploads.add(u);
    for (const rec of c.distinct.receipts) receipts.add(rec);

    for (const [k, v] of Object.entries(c.peaks)) {
      if (k !== 'all') maxSingleResourcePeak = Math.max(maxSingleResourcePeak, v);
      if (k === 'ego_surface') maxEgoSurfacePeak = Math.max(maxEgoSurfacePeak, v);
      if (k === 'doubao') maxDoubaoPeak = Math.max(maxDoubaoPeak, v);
    }
    maxWindowOverlapMs = Math.max(maxWindowOverlapMs, c.overlap.window || 0);
    maxGateOverlapMs = Math.max(maxGateOverlapMs, c.overlap.gate || 0);
    if ((c.overlap.up || 0) > 0) parallelUpOverlapCount++;
    if ((c.overlap.muse || 0) > 0) parallelMuseOverlapCount++;
    if (c.isCancelCase) cancelZeroWriteUploadVerified++;
    if (c.isCrashRecoveryCase) crashRecoveryNoReissueVerified++;
    if (c.isCrossIsolationChecked) crossTeamTimelineIsolationVerified++;

    for (const side of SIDES) {
      for (const [k, v] of Object.entries(c.counts[side])) {
        nodeCallsBySide[side][k] += v;
      }
    }
  }

  return {
    distinct: {
      requests: reqs.size,
      jobs: jobs.size,
      webAndMuseOrders: new Set([...webOrders, ...museOrders]).size,
      museRefs: museRefs.size,
      uploadsAndCollectedReceipts: new Set([...uploads, ...receipts]).size
    },
    recomputedStats: {
      maxSingleResourcePeak,
      maxEgoSurfacePeak,
      maxDoubaoPeak,
      maxWindowOverlapMs,
      maxGateOverlapMs,
      parallelUpOverlapCount,
      parallelMuseOverlapCount,
      cancelZeroWriteUploadVerified,
      crashRecoveryNoReissueVerified,
      crossTeamTimelineIsolationVerified,
      nodeCallsBySide
    }
  };
}

function recountRoot(opts) {
  const rootReal = resolveSafeDir(opts.root, '--root', { source: 'cli' });
  const srcReal = resolveSafeDir(path.join(rootReal, 'src'), 'src dir', { source: 'cli' });
  const evidenceReal = resolveSafeDir(path.join(rootReal, 'evidence'), 'evidence dir', { source: 'cli' });

  const dualPath = resolveReportFile(evidenceReal, opts.dual, '--dual', { source: 'dual' });
  const requiredEvidenceRel = [`evidence/b2-${opts.dual}.json`];

  let raceIndexPath = null;
  let raceRoundRel = [];
  if (opts.race) {
    raceIndexPath = resolveReportFile(evidenceReal, opts.race, '--race', { source: 'race-index' });
    requiredEvidenceRel.push(`evidence/b2-${opts.race}.json`);
    for (let i = 1; i <= 8; i++) {
      raceRoundRel.push(`evidence/b2-${opts.race}-r${i}.json`);
    }
    requiredEvidenceRel.push(...raceRoundRel);
  }

  const { inputsInfo, startInfo, referenceInfo, savedTeam } = verifyManifests(rootReal, opts.reference, requiredEvidenceRel);

  const dualLoaded = readJsonFile(dualPath, MAX_REPORT_BYTES, evidenceReal, `evidence/b2-${opts.dual}.json`, { source: 'dual' });
  const dualResult = verifySuiteReport(
    dualLoaded.data,
    'full',
    dualLoaded.data.round || 1,
    PLANS.full,
    savedTeam,
    inputsInfo,
    startInfo,
    srcReal,
    'dual'
  );

  let raceSummary = null;
  let raceCaseResults = [];
  if (opts.race) {
    const indexLoaded = readJsonFile(raceIndexPath, MAX_MANIFEST_BYTES, evidenceReal, `evidence/b2-${opts.race}.json`, {
      source: 'race-index'
    });
    const raceVerified = verifyRaceIndex(
      indexLoaded.data,
      opts.race,
      (record, roundNum) => {
        const roundPath = resolveReportFile(evidenceReal, record, `race round ${roundNum}`, {
          source: `race-r${roundNum}`,
          round: roundNum
        });
        const loaded = readJsonFile(roundPath, MAX_REPORT_BYTES, evidenceReal, `evidence/b2-${record}.json`, {
          source: `race-r${roundNum}`,
          round: roundNum
        });
        const verified = verifySuiteReport(
          loaded.data,
          'race',
          roundNum,
          PLANS.race,
          savedTeam,
          inputsInfo,
          startInfo,
          srcReal,
          `race-r${roundNum}`
        );
        return { report: verified, sha256: loaded.sha256 };
      },
      { source: 'race-index' }
    );
    raceCaseResults = raceVerified.roundResults.flatMap(r => r.caseResults);
    raceSummary = {
      rounds: raceVerified.rounds,
      perRoundCases: raceVerified.perRoundCases,
      total: raceVerified.total,
      passed: raceVerified.passed,
      assertions: raceVerified.assertions,
      events: raceVerified.events,
      plan: raceVerified.plan,
      roundPlansMatch: true
    };
  }

  const allCases = [...dualResult.caseResults, ...raceCaseResults];
  const { distinct, recomputedStats } = aggregateMetrics(allCases);

  const totalCases = dualResult.total + (raceSummary ? raceSummary.total : 0);
  const totalPassed = dualResult.passed + (raceSummary ? raceSummary.passed : 0);
  const totalAssertions = dualResult.assertions + (raceSummary ? raceSummary.assertions : 0);
  const totalEvents = dualResult.events + (raceSummary ? raceSummary.events : 0);

  const summary = {
    pass: true,
    external: 0,
    matrix: {
      total: dualResult.total,
      passed: dualResult.passed,
      assertions: dualResult.assertions,
      events: dualResult.events,
      plan: dualResult.plan
    },
    race: raceSummary,
    combined: {
      total: totalCases,
      passed: totalPassed,
      assertions: totalAssertions,
      events: totalEvents
    },
    distinct,
    recomputedFromRawEvents: {
      totalCases,
      totalPassed,
      totalAssertions,
      totalEvents,
      totalExternalEvents: 0,
      ...recomputedStats
    },
    metadataOnlyVerified: {
      referenceSha256: referenceInfo,
      inputsSha256: { count: inputsInfo.count, sha256: inputsInfo.sha256 },
      startSha256: { count: startInfo.count, sha256: startInfo.sha256 },
      raceIndexHashesChecked: opts.race ? 8 : 0,
      sourceFilesVerifiedAgainstRootSrc: {
        engine: Object.keys(dualLoaded.data.engine).length,
        drivers: Object.keys(dualLoaded.data.drivers).length,
        driversB2: Object.keys(dualLoaded.data.driversB2).length
      },
      reportAuditAndTimestamps: [
        'report.started / report.finished / report.node / report.scope / report.removed',
        'audit.replays / audit.recoveries / audit.checkpoints / audit.readable / audit.untouched / audit.noNewJobs'
      ]
    },
    unprovenFromEvents: [
      'Live engine re-execution equivalence (offline recount does not start or execute app/server runtime).',
      'Out-of-band OS/network isolation outside the synthetic harness (events prove external===0 inside harness only).',
      'Real Google Drive API, real EgoLite browser, real Muse, and real Doubao model behavior (evidence came from local synthetic providers).',
      'Physical power-loss or OS kernel crash recovery (crash modes simulated process.exit in child Node processes).',
      'Cryptographic non-fabrication before manifest signing (if both events and manifests were consistently rewritten, offline hash checks alone cannot prove provenance without external attestation).'
    ]
  };

  if (opts.out) {
    assertCleanArgString(opts.out, '--out', { source: 'cli' });
    const outAbs = path.resolve(opts.out);
    const protectedFiles = new Set([
      ...requiredEvidenceRel.map(rel => path.normalize(path.join(rootReal, rel)).toLowerCase()),
      path.normalize(path.join(rootReal, 'REFERENCE.sha256')).toLowerCase(),
      path.normalize(path.join(rootReal, 'START.sha256')).toLowerCase(),
      path.normalize(path.join(rootReal, 'MERGED.sha256')).toLowerCase(),
      path.normalize(path.join(rootReal, 'MATERIALS.sha256')).toLowerCase(),
      path.normalize(path.join(rootReal, 'inputs', 'INPUTS.sha256')).toLowerCase()
    ]);
    if (protectedFiles.has(path.normalize(outAbs).toLowerCase())) {
      fail('ERR_PROTECTED_TARGET', `Refusing to overwrite protected source evidence or manifest: ${outAbs}`, { source: 'cli' });
    }
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    // Refuse all existing destinations, including inputs and reports outside this selection.
    try {
      fs.writeFileSync(outAbs, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      fail('ERR_PROTECTED_TARGET', 'Output already exists. Use a fresh --out path or stdout.', { source: 'cli' });
    }
  }

  return summary;
}

if (require.main === module) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = recountRoot(opts);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (err) {
    const payload = {
      pass: false,
      error: {
        code: err.code || 'ERR_RECOUNT_FAILED',
        source: err.source || null,
        round: err.round ?? null,
        caseMode: err.caseMode || null,
        seq: err.seq ?? null,
        message: err.reason || err.message
      }
    };
    process.stderr.write(JSON.stringify(payload, null, 2) + '\n');
    process.exitCode = 1;
  }
}

module.exports = {
  PLANS,
  PREFLIGHT,
  COMBINED,
  BOUNDARY,
  RECOVERABLE,
  UNCERTAIN,
  CRASH,
  PARALLEL,
  GATED,
  ROOT_LOCK,
  RecountError,
  parseCliArgs,
  expectedForModeSide,
  buildModeDef,
  validateEventSequence,
  recomputeIntervalsAndPeaks,
  verifyCaseRow,
  verifySuiteReport,
  verifyRaceIndex,
  verifyManifests,
  recountRoot
};
