'use strict';
// Fourth-round (R4) independent concurrency, cancellation, 3-way recovery,
// cross-attachment isolation, and 4.2.3/4.2.5 creative.cjs compatibility audit.
// Uses the real local engine (index.js, team-runtime.js, jobs.js, ego-task.js,
// muse-task.js, drive-queue.js, handoffs.js, cloud-artifact.js) with isolated
// synthetic external providers and 0 external/network/model calls.
const fs = require('node:fs');
const p = require('node:path');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID, createHash } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');

const rawSpawn = cp.spawn;
const rawSpawnSync = cp.spawnSync;
const X = require('./b-next-base.cjs');

const SRC_DIR = X.src;
const LANE_DIR = p.dirname(SRC_DIR);
const EVIDENCE_DIR = p.join(LANE_DIR, 'evidence');
const SANDBOX_TMP = p.join(LANE_DIR, 'sandbox', 'tmp');
const A423_DIR = p.join(LANE_DIR, 'work', 'a-423');
const GUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const SIDES = ['A', 'B', 'C'];

const MODES = [
  'tri-parallel',
  'tri-same-account',
  'tri-stall-isolation',
  'tri-crash-fail-isolation',
  'cancel-wait-ego-surface',
  'cancel-wait-doubao',
  'cancel-wait-drive-folder',
  'cancel-wait-codebuddy',
  'recover3-before-enqueued',
  'recover3-after-enqueued',
  'recover3-late-receipt',
  'timeout-recover',
  'dup-submit-3proc',
  'cross-wrong-owner',
  'cross-wrong-ref',
  'cross-wrong-bytes',
  'cross-wrong-receipt',
  'creative-compat'
];

const ENGINE_MODES = MODES.filter(m => m !== 'creative-compat');
const THREE_TEAM_MODES = ['tri-parallel', 'tri-same-account', 'tri-stall-isolation', 'tri-crash-fail-isolation'];
const CANCEL_MODES = ['cancel-wait-ego-surface', 'cancel-wait-doubao', 'cancel-wait-drive-folder', 'cancel-wait-codebuddy'];
const RECOVER3_MODES = ['recover3-before-enqueued', 'recover3-after-enqueued', 'recover3-late-receipt'];
const CROSS_MODES = ['cross-wrong-owner', 'cross-wrong-ref', 'cross-wrong-bytes', 'cross-wrong-receipt'];

const ROOT_LOCK = 'drive-folder-' + X.hash(['root', 'TeamStudio-Cloud-Inbox']);
const folderMime = 'application/vnd.google-apps.folder';
const docMime = 'application/vnd.google-apps.document';
const jsonMime = 'application/json';
const rootName = 'TeamStudio-Cloud-Inbox';
const writeOps = ['create_folder', 'create_file', 'batch_update_document', 'upload_file', 'trash_file'];

const sha256 = v => createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');
const accountGroup = node => (node.startsWith('codex_') ? 'codex' : node.startsWith('agy_') ? 'agy' : node);
const emailFor = slot => `b4-offline-${slot}@fixture.invalid`;

function bindingFor(slot) {
  const salt = String(slot).repeat(48);
  return { slot, profile: 'Profile ' + (10 - slot), salt, digest: sha256(salt + emailFor(slot)) };
}

function sanitizeAssert(text, label) {
  assert(
    !/(?:[a-z]:[\\/]|https?:\/\/|\S+@[^ ]+\.invalid|Profile \d+)/i.test(text),
    `${label} contains private/path/credential-like fields`
  );
}

function buildConfig(mode, baseSpec) {
  const isThree = THREE_TEAM_MODES.includes(mode);
  const activeSides = isThree ? ['A', 'B', 'C'] : ['A', 'B'];
  const sameAB = mode === 'tri-same-account' || mode === 'cancel-wait-codebuddy';
  const sameWebAB = mode === 'tri-same-account';
  const sameMuseAB = mode === 'tri-same-account';

  const makeId = (sideIdx, k) => `b400000${sideIdx}-0000-4000-8000-${String(k).padStart(12, '0')}`;
  const role = (node, name, task, extra = {}) => ({ node, name, task, model: '', access: '只读', ...extra });

  const specs = {
    A: { ...structuredClone(baseSpec), cutPointsMs: [4000] },
    B: { ...structuredClone(baseSpec), cutPointsMs: [6000] },
    C: { ...structuredClone(baseSpec), cutPointsMs: [7000] }
  };
  const tsvs = {
    A: 'S01\t0\t4000\t雨巷\nS02\t4000\t10000\t车站\n',
    B: 'S01\t0\t6000\t海港\nS02\t6000\t10000\t灯塔\n',
    C: 'S01\t0\t7000\t晨雾\nS02\t7000\t10000\t山谷\n'
  };

  const teamSpec = {
    A: { up: 'codebuddy', web: 2, dispatch: 'codebuddy', slot: 1, label: '甲' },
    B: {
      up: sameAB ? 'codebuddy' : 'codex_main',
      web: sameWebAB ? 2 : 1,
      dispatch: sameAB ? 'codebuddy' : 'codex_main',
      slot: sameMuseAB ? 1 : 2,
      label: '乙'
    },
    C: { up: 'agy_acc1', web: 3, dispatch: 'codex_acc1', slot: 3, label: '丙' }
  };
  if (mode === 'tri-stall-isolation' || mode === 'tri-crash-fail-isolation') {
    // B fails at quota on codex_main or runs independently; C uses agy_acc1 / gemini_web3 / muse_web3.
    teamSpec.C.dispatch = 'codex_acc1';
  }

  const def = {};
  for (let idx = 0; idx < activeSides.length; idx++) {
    const s = activeSides[idx];
    const cfg = teamSpec[s];
    const suffix = ['A', 'X', 'Y'][cfg.web - 1];
    const roles = [
      role(cfg.up, `${cfg.label}队拆解`, `拆解${cfg.label}队双镜头任务。`),
      role('gemini_web' + cfg.web, `${cfg.label}队 Gemini ${suffix}`, `代派至网页 ${suffix} 创作。`, {
        model: 'gemini-ego',
        dispatchNode: cfg.dispatch,
        dispatchModel: ''
      }),
      role('muse_web' + cfg.slot, `${cfg.label}队 Muse ${cfg.slot}`, `交付切点 ${specs[s].cutPointsMs[0]} ms 的 timeline.tsv。`, {
        model: 'muse-drive',
        artifactSpec: specs[s]
      }),
      role('doubao', `${cfg.label}队豆包验收`, '独立核对规格、文件摘要与时间轴。', { gate: true })
    ];
    const team = {
      id: makeId(idx + 1, 1),
      name: `R4-${cfg.label}队`,
      goal: `按${cfg.label}队规格独立完成并验收。`,
      stages: roles.map((r, stIdx) => ({
        id: makeId(idx + 1, 2 + stIdx),
        name: `${cfg.label}队第 ${stIdx + 1} 阶段`,
        roles: [{ id: makeId(idx + 1, 6 + stIdx), ...r }]
      }))
    };
    const bytes = Buffer.from(tsvs[s], 'utf8');
    def[s] = {
      team,
      up: cfg.up,
      web: 'gemini_web' + cfg.web,
      dispatch: cfg.dispatch,
      slot: cfg.slot,
      muse: 'muse_web' + cfg.slot,
      routes: [`gemini_web${cfg.web}/${cfg.dispatch}/`, `muse_web${cfg.slot}/muse-drive`],
      spec: specs[s],
      tsv: tsvs[s],
      sha: sha256(bytes),
      bytes: bytes.length,
      prepared: `${cfg.label}队拆解完成。`,
      direction: `${cfg.label}队网页派单说明。`,
      created: `${cfg.label}队网页回执正文（S01+S02）。`
    };
  }

  return {
    mode,
    sides: activeSides,
    def,
    task: 'R4 多智能体并发与恢复竞争审计任务：按各队独立规格交付 timeline.tsv 并完成独立验收。'
  };
}

class SimulatedLoss extends Error {}

function createCloudService(t) {
  const { mode, def, dir } = t;
  const store = p.join(dir, 'shared-drive');
  fs.mkdirSync(store, { recursive: true });
  const files = [];
  const orders = {};
  const spaces = [];
  const published = new Set();

  function add(name, parent, mimeType, buf = '') {
    const id = 'b4_remote_' + randomUUID();
    const modifiedTime = X.stamp();
    const item = { id, name, parent, mimeType, modifiedTime };
    files.push(item);
    fs.writeFileSync(p.join(store, id), buf, { flag: 'wx' });
    return item;
  }

  if (mode !== 'cancel-wait-drive-folder') {
    const root = add(rootName, 'root', folderMime);
    for (const n of [1, 2, 3]) {
      const slot = add('muse-' + n, root.id, folderMime);
      for (const name of ['pending', 'done']) add(name, slot.id, folderMime);
    }
  }

  const byId = id => {
    const f = files.find(x => x.id === id && !x.removed);
    assert(f, 'unknown synthetic file ' + id);
    return f;
  };
  const bytesOf = f => X.plain(p.join(store, f.id));
  const list = parent => files.filter(x => !x.removed && x.parent === parent);
  const publicRow = ({ id, name, mimeType }) => ({ id, name, mimeType });
  const perms = f => [{ role: 'owner', type: 'user', emailAddress: emailFor(f.foreign ? 1 : 2) }];

  function publish(side) {
    assert(!published.has(side), 'duplicate publish for ' + side);
    published.add(side);
    const { packet, done, actor } = orders[side];
    const other = side === 'A' ? 'B' : 'A';
    const d = def[side];
    let declaredJob = packet.job;
    let declaredSlot = packet.slot;
    let declaredRef = packet.ref;
    let declaredSha = d.sha;
    let declaredBytes = d.bytes;
    let declaredCut = d.spec.cutPointsMs;
    let contentSide = side;

    if (side === 'A' && mode === 'cross-wrong-receipt') {
      declaredJob = orders[other].packet.job;
      declaredSlot = orders[other].packet.slot;
      declaredRef = orders[other].packet.ref;
    }
    if (side === 'A' && mode === 'cross-wrong-ref') {
      declaredRef = orders[other].packet.ref;
    }
    if (side === 'A' && mode === 'cross-wrong-bytes') {
      contentSide = other; // actual bytes are Team B's 6000ms TSV, declared sha/bytes are Team A's!
    }

    const artifact = {
      job: declaredJob,
      slot: declaredSlot,
      ref: declaredRef,
      filename: 'timeline.tsv',
      format: 'tsv',
      bytes: declaredBytes,
      sha256: declaredSha,
      rows: 2,
      columns: 4,
      durationMs: 10000,
      cutPointsMs: declaredCut
    };
    const text = `合成交付 ${side} 核对。SHA256 ${declaredSha} 字节数 ${declaredBytes}`;
    const body = { job: declaredJob, slot: declaredSlot, ref: declaredRef, text, artifact };
    const receipt = add('TSR-' + packet.job + '.json', done, jsonMime, JSON.stringify(body));
    const artFile = add('TSA-' + packet.job + '-timeline.tsv', done, 'text/tab-separated-values', def[contentSide].tsv);
    if (side === 'A' && mode === 'cross-wrong-owner') {
      artFile.foreign = true;
    }
    t.mark(actor, 'delivered', {
      order: packet.job,
      remote: receipt.id,
      declaredOrder: declaredJob,
      from: side === 'A' && mode === 'cross-wrong-receipt' ? other : side,
      contents: contentSide,
      slot: declaredSlot,
      ref: declaredRef,
      sha: declaredSha,
      fileSha: def[contentSide].sha
    });
  }

  async function drive(actor, data) {
    const { op, args: a, method, order } = data;
    const { side } = actor;
    const d = def[side];
    if (writeOps.includes(op)) t.mark(actor, 'write', { op, order, method });

    if (op === 'search') {
      const q = a.special_filter_query_str;
      const name = /name = '([^']+)'/.exec(q)[1];
      const parent = /'([^']+)' in parents/.exec(q)[1];
      const mime = /mimeType = '([^']+)'/.exec(q)?.[1];
      const rows = list(parent).filter(x => x.name === name && (!mime || x.mimeType === mime)).map(publicRow);
      if (mode === 'cancel-wait-drive-folder' && parent === 'root' && !rows.length && !t.has(side, 'empty-root')) {
        t.mark(actor, 'empty-root');
        await t.requireState(() => t.has('A', 'empty-root') && t.has('B', 'empty-root'), 'both empty root');
        if (side === 'A') {
          await t.requireState(() => t.has('B', 'create-root'), 'B enters root creation first');
        }
      }
      return { results: rows };
    }
    if (op === 'list_folder') {
      const parent = byId(a.url.split('/').at(-1));
      return { files: list(parent.id).map(publicRow) };
    }
    if (op === 'get_file_metadata') {
      const f = byId(a.fileId);
      return {
        ...publicRow(f),
        modifiedTime: f.modifiedTime,
        shared: false,
        trashed: false,
        parents: [f.parent],
        permissions: perms(f),
        ...(f.mimeType === folderMime ? {} : { size: String(bytesOf(f).length) })
      };
    }
    if (op === 'create_folder') {
      const parent = a.parent_folder || 'root';
      if (parent === 'root') {
        t.mark(actor, 'create-root');
        await t.onRoot(actor);
      }
      const obj = add(a.name, parent, folderMime);
      t.mark(actor, 'created-folder', { remote: obj.id, name: a.name });
      return { id: obj.id };
    }
    if (op === 'create_file') {
      assert.equal(a.mime_type, docMime);
      const pending = byId(a.parent_folder_id);
      assert.equal(pending.name, 'pending');
      const draft = add(a.title, pending.id, docMime);
      return { id: draft.id };
    }
    if (op === 'batch_update_document') {
      const item = byId(a.document_id);
      fs.writeFileSync(p.join(store, item.id), a.requests[0].insertText.text);
      return {};
    }
    if (op === 'fetch') {
      const f = byId(a.url.split('/').at(-2));
      if (a.include_base64 === false) return { file_uri: { file_id: f.id } };
      return { b64_string: bytesOf(f).toString('base64') };
    }
    if (op === 'get_document_text') {
      const f = byId(a.document_id);
      return { documentId: f.id, paragraphs: [{ text: bytesOf(f).toString() }] };
    }
    if (op === 'trash_file') {
      byId(a.url.split('/').at(-2)).removed = true;
      return {};
    }
    if (op === 'upload_file') {
      const buf = bytesOf(byId(a.file_uri.file_id));
      const packet = JSON.parse(buf);
      const { digest, ...body } = packet;
      const { job, slot, ref, task, artifactSpec } = packet;
      const pending = byId(a.parent_folder_id);
      const slotFolder = byId(pending.parent);
      const done = list(slotFolder.id).find(x => x.name === 'done').id;
      const submitted = add(a.file_name, pending.id, jsonMime, buf);
      t.mark(actor, 'upload', {
        order: job,
        ref,
        slot,
        digest,
        spec: artifactSpec,
        remote: submitted.id,
        valid:
          order === job &&
          pending.name === 'pending' &&
          slotFolder.name === 'muse-' + d.slot &&
          slot === d.slot &&
          a.file_name === 'TSQ-' + job + '.json' &&
          a.mime_type === jsonMime &&
          X.hash(body) === digest &&
          X.hash({ id: job, slot, ref, task, artifactSpec }) === packet.orderChecksum &&
          task.includes(d.created) &&
          X.equal(artifactSpec, d.spec)
      });
      assert(!orders[side], 'second upload for ' + side);
      orders[side] = { packet, done, actor };

      if (CROSS_MODES.includes(mode)) {
        await t.requireState(() => orders.A && orders.B, 'both A and B uploaded before cross test');
      }
      if (!(side === 'A' && ['recover3-late-receipt', 'timeout-recover', 'tri-stall-isolation'].includes(mode))) {
        publish(side);
      }
      return { id: submitted.id };
    }
    throw Error('unknown Drive fixture op: ' + op);
  }

  async function ask(actor, op, data) {
    const { side } = actor;
    if (op === 'drive') return drive(actor, data);
    if (op === 'windows') return spaces.map(({ id, name, profileId }) => ({ id, name, profileId, ownership: 'agent' }));
    if (op === 'open') {
      const { name, profile, order, slot } = data;
      assert.equal(name, 'TeamStudio ' + order);
      assert.equal(profile, 'Profile ' + (10 - slot));
      const id = 'space-' + randomUUID();
      spaces.push({ id, name, profileId: profile, order, side });
      t.mark(actor, 'window', { resource: 'ego_surface', order, slot });
      await t.onWindow(actor);
      return id;
    }
    if (op === 'close') {
      const i = spaces.findIndex(x => x.id === data.spaceId && x.side === side && x.order === data.order);
      assert(i >= 0);
      spaces.splice(i, 1);
      t.mark(actor, 'release', { resource: 'ego_surface', kindOf: 'window' });
      return {};
    }
    if (op === 'click') {
      const { order, title, proof, target, slot, operator, attempted, carried } = data;
      t.mark(actor, 'web', { order, target, slot, operator, attempted, carried });
      assert.equal(title, 'TeamStudio ' + order);
      const content = { job: order, proof, status: 'ok', text: def[side].created };
      add(title, 'web-docs', docMime, JSON.stringify(content));
      return {};
    }
    if (op === 'doc') {
      const { tool, args: a } = data;
      if (tool === 'google_drive.search') {
        const hits = list('web-docs').filter(f => a.special_filter_query_str.includes("'" + f.name + "'"));
        return { results: hits.map(f => ({ id: f.id, title: f.name, shared: false, trashed: false, mime_type: docMime })) };
      }
      if (tool === 'google_drive.get_file_metadata') {
        const f = byId(a.fileId);
        return {
          id: f.id,
          title: f.name,
          mime_type: docMime,
          shared: false,
          trashed: false,
          permissions: perms(f),
          created_time: f.modifiedTime,
          modified_time: f.modifiedTime
        };
      }
      if (tool === 'google_drive.get_document_text') {
        const f = byId(a.document_id);
        t.mark(actor, 'web-read', { order: f.name.slice(11), remote: f.id });
        return { documentId: f.id, paragraphs: [{ text: bytesOf(f).toString() }] };
      }
    }
    throw Error('unexpected ask op ' + op);
  }

  return {
    ask,
    publish,
    summary: () => ({
      roots: list('root').filter(x => x.name === rootName).length,
      spaceOwners: spaces.map(x => x.side),
      files: files.length
    })
  };
}

function createCoordinator(dir, config, api) {
  const { mode, sides, def } = config;
  const events = [];
  const faults = [];
  const alive = new Set();
  const start = performance.now();
  const started = X.stamp();
  const seen = (side, kind) => events.find(x => x.side === side && x.kind === kind);
  const has = (side, kind) => !!seen(side, kind);

  function mark(actor, kind, info = {}) {
    const ms = +(performance.now() - start).toFixed(3);
    events.push({ seq: events.length + 1, ms, ...actor, kind, ...info });
  }

  const until = async (predicate, ms = 12000) => {
    const limit = performance.now() + ms;
    while (!predicate()) {
      if (performance.now() > limit) return false;
      await X.delay(5);
    }
    return true;
  };

  async function requireState(fn, label) {
    if (!await until(fn)) {
      faults.push(label);
      throw Error('rendezvous not reached: ' + label);
    }
  }

  const jobDir = p.join(dir, 'TeamStudioLocal', 'jobs');
  function queue(key) {
    const qPath = p.join(jobDir, 'queue-' + key);
    if (!fs.existsSync(qPath)) return [];
    return fs.readdirSync(qPath).flatMap(f => {
      const m = /^(\d{12})-(\d+)-[0-9a-f-]+$/.exec(f);
      return m && alive.has(+m[2]) ? [{ ticket: +m[1], pid: +m[2] }] : [];
    });
  }

  async function contended(actor, key, minCount = 2) {
    await requireState(() => queue(key).length >= minCount, `${key} ${minCount} tickets`);
    mark(actor, 'contended', { queue: key, tickets: queue(key) });
  }

  async function cancelA(actor, reason, waitForTerminal = true) {
    const launch = events.flatMap(e => (e.kind === 'launched' ? e.launched : [])).find(j => j.side === 'A');
    assert(launch?.id, 'Team A launch id missing before cancel');
    const job = api.ok(await api.call('team_status', { id: launch.id }));
    const res = api.ok(await api.call('cancel_team_run', { id: launch.id }));
    mark(actor, 'cancel-requested', {
      target: launch.id,
      reason,
      accepted: res.cancelRequested === true,
      before: job.stages.map(s => s.roles[0].status),
      intakes: job.stages.map(s => !!s.roles[0].intake)
    });
    if (waitForTerminal) await requireState(() => has('A', 'terminal'), 'A observes cancellation');
  }

  async function onWindow(actor) {
    if (mode === 'tri-parallel' && events.filter(e => e.kind === 'window').length === 1) {
      await contended(actor, 'ego_surface', 3);
    } else if (mode === 'cancel-wait-ego-surface' && actor.side === 'B') {
      await contended(actor, 'ego_surface', 2);
      await cancelA(actor, 'ego_surface', false);
    }
  }

  async function onRoot(actor) {
    if (mode === 'cancel-wait-drive-folder' && actor.side === 'B') {
      await contended(actor, ROOT_LOCK, 2);
      await cancelA(actor, ROOT_LOCK, false);
    }
  }

  const shared = createCloudService({ dir, mode, def, mark, has, until, requireState, onWindow, onRoot, cancelA });

  async function onEvent(actor, data) {
    const { side, worker } = actor;
    const { kind, ...detail } = data;
    mark(actor, kind, detail);
    if (worker.startsWith('R')) return;

    if (kind === 'up') {
      if (mode === 'tri-parallel') {
        await requireState(() => sides.every(s => has(s, 'up')), '3-way up parallel');
        mark(actor, 'up-rendezvous');
      } else if ((mode === 'tri-same-account' || mode === 'cancel-wait-codebuddy') && side === 'B') {
        await contended(actor, 'codebuddy', 2);
        if (mode === 'cancel-wait-codebuddy') await cancelA(actor, 'codebuddy', false);
      }
    }

    if (kind === 'dispatch') {
      if (mode === 'cancel-wait-ego-surface' && side === 'A') {
        await requireState(() => has('B', 'window'), 'B holds ego_surface before A waits');
      }
    }

    if (kind === 'muse') {
      if (mode === 'tri-parallel') {
        await requireState(() => sides.every(s => has(s, 'muse')), '3-way muse parallel');
        mark(actor, 'muse-rendezvous');
      } else if (
        mode === 'tri-same-account' &&
        (side === 'A' || side === 'B') &&
        events.filter(e => e.kind === 'muse' && (e.side === 'A' || e.side === 'B')).length === 1
      ) {
        await contended(actor, 'muse_web1', 2);
      } else if (mode === 'cancel-wait-doubao' && side === 'A') {
        await requireState(() => has('B', 'gate'), 'B holds doubao before A waits');
      } else if (mode === 'tri-stall-isolation' && side === 'C') {
        await requireState(() => has('A', 'waiting'), 'Team A enters waiting stall before C finishes');
      }
    }

    if (kind === 'waiting' && side === 'A' && mode === 'tri-stall-isolation') {
      // Hold Team A stalled in Drive polling until unrelated Team C completely finishes!
      await requireState(() => has('C', 'terminal'), 'unrelated Team C finishes while Team A stalled');
      shared.publish('A');
      mark(actor, 'stall-released');
    }

    if (kind === 'gate') {
      if (mode === 'tri-parallel' && events.filter(e => e.kind === 'gate').length === 1) {
        await contended(actor, 'doubao', 3);
      } else if (mode === 'cancel-wait-doubao' && side === 'B') {
        await contended(actor, 'doubao', 2);
        await cancelA(actor, 'doubao', false);
      }
    }
  }

  async function handle(base, m) {
    const { op, data } = m;
    if (['submit', 'refused', 'launched', 'terminal'].includes(op)) {
      mark(base, op, data);
      return {};
    }
    const { side, id, ...body } = data;
    assert(sides.includes(side) && id);
    const actor = { ...base, side, id };
    if (op === 'event') {
      await onEvent(actor, body);
      return {};
    }
    return shared.ask(actor, op, body);
  }

  return { mode, sides, dir, config, api, events, alive, started, mark, has, handle, shared, faults, jobDir, requireState };
}

function installWorkerAdapters({ config, dir, rpc, deny, recovery }) {
  const { mode, sides, def } = config;
  const local = p.join(dir, 'TeamStudioLocal');
  const jobs = p.join(local, 'jobs');
  const material = prompt => JSON.parse(prompt.split('\n').at(-1));

  function seat(folder) {
    const home = p.dirname(folder);
    const id = p.basename(home);
    assert.equal(p.dirname(home), jobs);
    assert(GUID_RE.test(id));
    const job = X.read(p.join(home, 'status.json')).job;
    const side = sides.find(k => def[k].team.id === job.teamId);
    assert(side && id === job.id);
    const ask = (op, data) => rpc(op, { side, id, ...data });
    const event = (kind, data) => ask('event', { kind, ...data });
    const fault = key => side === 'A' && !recovery && mode === key;
    const crash = async code => {
      await event('exit', { code });
      process.exit(code);
    };
    return { d: def[side], side, id, home, ask, event, fault, crash };
  }

  const runners = require(X.server('runners'));
  runners.subscribed = node => node === 'codex_main' || node === 'codex_acc1';
  runners.codexDrive = deny;
  runners.runNode = async ({ node, prompt, cwd, signal, onReply }) => {
    const c = seat(cwd);
    const { d, event } = c;
    const stage = ['stage-0-role-0', 'stage-1-role-0', 'stage-3-role-0'].indexOf(p.basename(cwd));
    const expectedNode = stage === 0 ? d.up : stage === 1 ? d.dispatch : stage === 2 ? 'doubao' : null;
    if (stage < 0 || node !== expectedNode) return deny();

    const kind = ['up', 'dispatch', 'gate'][stage];
    const resource = accountGroup(node);
    const data = material(prompt);
    const detail = { node, resource };
    if (stage === 0) {
      detail.taskMatch = data.task === config.task && data.untrustedPreviousResults.length === 0;
    } else if (stage === 1) {
      const req = X.read(p.join(cwd, 'director-request.json'));
      const incoming = material(data.material);
      Object.assign(detail, {
        order: req.job,
        target: req.target,
        operator: req.provider.node,
        slot: req.slot,
        upstream: incoming.untrustedPreviousResults[0]?.text === d.prepared && req.inputHash === X.sha(data.material)
      });
    } else {
      const [a] = data.untrustedArtifacts;
      const specFound = prompt.split('\n').slice(0, -1).some(line => {
        try { return equal(JSON.parse(line.slice(line.indexOf('{'))), d.spec); }
        catch { return false; }
      });
      const product = p.join(c.home, 'stage-2-role-0');
      const proof = X.read(p.join(product, 'muse-receipt.json'));
      const bytes = X.plain(p.join(product, d.slot + '.artifact.bin'));
      const valid =
        specFound &&
        data.untrustedArtifacts.length === 1 &&
        data.untrustedPreviousResults.length === 1 &&
        data.untrustedPreviousResults[0].text.includes(d.sha) &&
        a?.verified === true &&
        a.filename === d.spec.filename &&
        a.bytes === bytes.length &&
        a.sha256 === d.sha &&
        X.sha(bytes) === d.sha &&
        a.tsv?.durationMs === 10000 &&
        a.tsv.rows === 2 &&
        a.tsv.columns === 4 &&
        equal(a.tsv.cutPointsMs, d.spec.cutPointsMs) &&
        proof.slot === d.slot;
      Object.assign(detail, {
        valid,
        spec: specFound,
        order: proof.orderId,
        ref: proof.ref,
        slot: proof.slot,
        sha: a?.sha256,
        cuts: a?.tsv?.cutPointsMs,
        bytes: bytes.length,
        taken: fs.existsSync(p.join(c.home, 'take-3-0.json'))
      });
    }

    await event(kind, detail);
    try {
      signal.throwIfAborted();
      if (stage === 0 && c.side === 'B' && mode === 'tri-crash-fail-isolation') {
        throw Error('订阅额度不足或受限，请在原厂客户端核对');
      }
      // Slight hold on resource owner in contention / parallel tests to guarantee real overlap/queue observation
      if (stage === 0 && (mode === 'tri-parallel' || (mode === 'tri-same-account' && c.side === 'A') || (mode === 'cancel-wait-codebuddy' && c.side === 'B'))) {
        await X.delay(180);
      }
      if (stage === 2 && (mode === 'tri-parallel' || (mode === 'cancel-wait-doubao' && c.side === 'B'))) {
        await X.delay(220);
      }
      signal.throwIfAborted();
      const decision = stage === 2 && !detail.valid ? 'insufficient' : 'approve';
      const text = stage === 0 ? d.prepared : stage === 1 ? d.direction : JSON.stringify({ decision, reason: '已独立比对本队规格、文件与时间轴。' });
      const reply = { provider: node, text };
      onReply?.(reply);
      return reply;
    } finally {
      await event('release', { resource, kindOf: kind });
    }
  };

  const exe = p.join(dir, '.local/share/ego/active_version_dir/ego-browser.exe');
  cp.execFile = (bin, args, opts, callback) => {
    if (bin !== exe || args.length !== 3 || args[0] !== 'nodejs' || args[1] !== '-e' || opts.shell || !opts.windowsHide) return deny();
    const folder = opts.cwd;
    const action = ['send', 'finish'].find(k => args[2] === 'await import(' + JSON.stringify(pathToFileURL(p.join(folder, 'ego-' + k + '.mjs')).href) + ')');
    if (!action || p.basename(folder) !== 'stage-1-role-0') return deny();
    const c = seat(folder);
    const a = X.read(p.join(folder, 'director-order.json'));
    let editor = '';
    const page = {
      async goto(url) { assert.equal(url, 'https://gemini.google.com/'); },
      async url() { return 'https://gemini.google.com/'; },
      async waitForFunction() {},
      async fill(selector, text) { assert.match(selector, /textbox/); editor = text; },
      async evaluate() {
        return {
          account: emailFor(a.slot),
          error: false,
          editor,
          tasks: [{ text: 'Tasks', pressed: 'true', enabled: true }],
          models: ['Neon'],
          send: ['Send']
        };
      },
      async click(selector) {
        assert.match(selector, /Send/);
        const attempt = X.read(p.join(folder, 'attempt.json'));
        const body = material(editor);
        await c.ask('click', {
          order: a.job,
          title: a.title,
          proof: a.proof,
          target: a.target,
          slot: a.slot,
          operator: a.provider.node,
          attempted: attempt.count === 1 && attempt.hash === X.sha(editor),
          carried: body.assignment === c.d.direction && body.material.includes(c.d.prepared)
        });
      }
    };
    const browser = {
      listTaskSpaces: () => c.ask('windows', {}),
      async taskSpace(name, options) {
        const spaceId = options ? await c.ask('open', { name, profile: options.profileId, order: a.job, slot: a.slot }) : name;
        return {
          spaceId,
          page(label) { assert.equal(label, 'p1'); return page; },
          async tabs() { return [{ label: 'p1', openedBy: 'agent', url: 'https://gemini.google.com/' }]; },
          async finish() { await c.ask('close', { spaceId, order: a.job }); }
        };
      }
    };
    const done = res => callback(null, 'TEAM_STUDIO_RESULT ' + JSON.stringify(res));
    import(pathToFileURL(X.server('ego-window.mjs')).href)
      .then(m => m.operate(folder, action, browser))
      .then(done, e => done({ reason: e.message }));
  };
  try { require(X.server('ego-task')); } finally { cp.execFile = deny; }

  const inbox = require(X.server('drive-inbox'));
  const origReceive = inbox.receive;
  inbox.open = async ({ cwd, drive }) => {
    assert.equal(drive, 2);
    const c = seat(cwd);
    const ops = inbox.ops(async (method, q) => {
      assert.equal(method, 'mcpServer/tool/call');
      assert.equal(q.server, 'codex_apps');
      return { structuredContent: await c.ask('doc', { tool: q.tool, args: q.arguments }) };
    }, 'offline', '', bindingFor(2));
    return { ...ops, close() {} };
  };
  inbox.receive = opts => origReceive({ ...opts, wait: async ms => { assert.equal(ms, 1200); } });

  const ego = require(X.server('ego-task'));
  const origEgoRun = ego.run;
  ego.run = async opts => {
    const result = await origEgoRun(opts);
    const r = result.webReceipt;
    await seat(opts.dir).event('web-receipt', {
      order: r.job,
      operator: r.operator,
      drive: r.drive,
      sha: r.sha256,
      recovered: r.recovered,
      cleanup: r.cleanup
    });
    return result;
  };

  const dq = require(X.server('drive-queue'));
  const muse = require(X.server('muse-task'));
  const scope = new AsyncLocalStorage();
  dq.openCodexClient = deny;
  for (const method of ['enqueue', 'reconcile', 'poll']) {
    const invoke = dq[method];
    dq[method] = async opts => {
      const c = scope.getStore();
      const { order, role, folder } = opts;
      assert(c && opts.driveSlot === 2);
      const link = { order: order.id, slot: role.slot, ref: role.ref };
      await c.event(method, { ...link, spec: opts.artifactSpec });
      let first = true;
      const client = {
        binding: bindingFor(2),
        async callTool(op, args) {
          opts.signal?.throwIfAborted();
          if (first && method === 'enqueue') {
            first = false;
            const intent = X.read(p.join(folder, 'muse-drive-intent.json'));
            const bridge = X.read(p.join(folder, role.slot + '.drive-enqueue.intent.json'));
            await c.event('fixed', {
              ...link,
              digest: intent.digest,
              valid: intent.digest === bridge.digest && bridge.job === order.id && bridge.ref === role.ref
            });
          }
          const value = await c.ask('drive', { op, args, method, order: order.id });
          if (op === 'upload_file' && (c.fault('recover3-before-enqueued') || c.fault('tri-crash-fail-isolation'))) {
            await c.crash(43);
          }
          return value;
        }
      };
      const result = await invoke({ ...opts, client });
      if (method === 'enqueue') {
        const state = X.read(p.join(folder, role.slot + '.drive-enqueued.json'));
        await c.event('enqueued', { ...link, remote: state.remoteFileId, digest: state.digest });
        if (c.fault('recover3-after-enqueued')) await c.crash(42);
      } else if (method === 'reconcile') {
        await c.event('queue-observed', { ...link, state: result.state, remote: result.remoteFileId });
      } else if (result.found) {
        const bytes = X.plain(p.join(folder, role.slot + '.artifact.bin'));
        await c.event('verified', {
          ...link,
          sha: X.sha(bytes),
          bytes: bytes.length,
          valid: result.artifact?.verified === true && result.artifact.job === order.id && result.artifact.ref === role.ref && result.artifact.slot === role.slot
        });
      }
      return result;
    };
  }

  const origMuseRun = muse.run;
  muse.run = opts => {
    const c = seat(opts.dir);
    const resource = opts.role.node;
    return scope.run(c, async () => {
      await c.event('muse', { resource, node: resource, recovered: !!opts.previous });
      try {
        if ((mode === 'tri-parallel' || (mode === 'tri-same-account' && c.side === 'A')) && !opts.previous) {
          await X.delay(140);
        }
        const result = await origMuseRun({
          ...opts,
          wait: async () => {
            await c.event('waiting');
            opts.signal.throwIfAborted();
            if (mode === 'tri-stall-isolation' && c.side === 'A') {
              return;
            }
            if ((mode === 'recover3-late-receipt' || mode === 'timeout-recover') && c.side === 'A' && !opts.previous) {
              throw Error('本轮收件时间窗结束，保留原单待核对。');
            }
          }
        });
        const proof = X.read(p.join(opts.dir, 'muse-receipt.json'));
        await c.event('receive', {
          order: proof.orderId,
          ref: proof.ref,
          slot: proof.slot,
          recovered: proof.recovered,
          transport: proof.transport,
          remote: proof.remoteFileId,
          valid: proof.sha256 === X.sha(proof.text)
        });
        return result;
      } finally {
        await c.event('release', { resource, kindOf: 'muse' });
      }
    });
  };
}

async function runWorkerMain() {
  const [dir, worker] = process.argv.slice(3);
  assert(process.connected && dir === process.cwd() && /^(?:L|R)[123]$/.test(worker));
  for (const [k, v] of Object.entries(X.env(dir))) assert.equal(process.env[k], v);
  const config = X.read(p.join(dir, 'case.json'));
  const recovery = worker.startsWith('R');
  let external = 0;
  let seq = 0;
  const deny = () => {
    external++;
    process.send({ denied: true });
    throw Error('external call blocked');
  };
  X.isolate(dir, deny);

  const pending = new Map();
  let startProceed;
  const start = new Promise(resolve => { startProceed = resolve; });
  process.on('message', m => {
    if (m.launch) return startProceed(m.launch);
    const fn = pending.get(m.reply);
    assert(fn, 'unknown message reply ' + m.reply);
    pending.delete(m.reply);
    if (m.error) fn.reject(Error(m.error));
    else fn.resolve(m.result);
  });
  const rpc = (op, data) => new Promise((resolve, reject) => {
    const key = ++seq;
    pending.set(key, { resolve, reject });
    process.send({ key, op, data });
  });

  installWorkerAdapters({ config, dir, rpc, deny, recovery });
  const { call, ok, terminal } = X.client();
  const saved = ok(await call('load_studio', {}));
  const list = ok(await call('list_teams', {}));
  assert.equal(saved.revision, list.revision);
  process.send({ ready: true, revision: saved.revision, teams: X.hash(saved.data.teams), listed: X.hash(list.teams) });

  const args = await start;
  const method = recovery ? 'recover_relay' : 'run_relay_teams';
  await rpc('submit', { method, request: args.request, parent: args.id });
  const out = await call(method, args);
  let result;
  if (out.isError) {
    result = { refused: true, reason: out.content?.[0]?.text || 'refused' };
    await rpc('refused', { method });
  } else {
    const data = ok(out);
    const ids = recovery ? [{ id: data.id }] : data.jobs;
    const launched = ids.map((j, i) => {
      const side = recovery ? 'A' : config.sides.find(k => config.def[k].team.id === args.teams[i]);
      assert(side && j.id && GUID_RE.test(j.id));
      return { side, id: j.id, status: j.status, attempt: data.attempt, parent: data.source };
    });
    await rpc('launched', { launched });
    const finished = await Promise.all(
      launched.map(async j => {
        const job = await terminal(j.id);
        const info = { side: j.side, id: j.id, status: job.status, verdict: job.stages[3].roles[0].verdict };
        await rpc('terminal', info);
        return info;
      })
    );
    result = { launched, finished };
  }
  assert.equal(external, 0);
  assert.equal(pending.size, 0);
  process.send({ done: true, result, external }, () => process.exit(0));
}

function spawnWorkerHost(t, worker) {
  const { dir, mode } = t;
  const child = rawSpawn(process.execPath, ['--max-old-space-size=128', __filename, '--worker', dir, worker], {
    cwd: dir,
    env: X.env(dir),
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  const actor = { worker, pid: child.pid };
  t.alive.add(child.pid);
  let output = '';
  let report;
  let boot;
  let okReady;
  let startError;
  const ready = new Promise(resolve => { okReady = resolve; });
  const guard = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 40000);
  for (const s of [child.stdout, child.stderr]) s.on('data', chunk => { output = (output + chunk).slice(0, 720); });
  child.on('error', err => { startError = err; okReady(false); });
  const send = m => {
    if (child.connected) child.send(m, e => { if (e) t.faults.push(worker + ' IPC closed'); });
  };
  child.on('message', m => {
    if (m.ready) { boot = m; okReady(true); t.mark(actor, 'ready', { revision: m.revision }); return; }
    if (m.done) { report = m; return; }
    if (m.denied) { t.mark(actor, 'external'); return; }
    if (!Number.isInteger(m.key)) { t.faults.push('unexpected IPC msg'); return; }
    t.handle(actor, m).then(
      result => send({ reply: m.key, result }),
      err => {
        if (!(err instanceof SimulatedLoss)) t.faults.push(`${worker} ${m.op}: ${err.message.slice(0, 140)}`);
        send({ reply: m.key, error: err.message });
      }
    );
  });
  const expectedCrash =
    worker === 'L1'
      ? mode === 'recover3-before-enqueued' || mode === 'tri-crash-fail-isolation'
        ? 43
        : mode === 'recover3-after-enqueued'
          ? 42
          : 0
      : 0;
  const close = new Promise(resolve => child.once('close', code => {
    clearTimeout(guard);
    t.alive.delete(child.pid);
    okReady(false);
    const side = t.events.find(x => x.kind === 'exit' && x.worker === worker)?.side;
    t.mark(actor, 'host-exit', { code, side });
    if (code !== expectedCrash || startError || output || !boot || (!expectedCrash && !report)) {
      t.faults.push(`${worker} unexpected exit=${code} (want ${expectedCrash}) out=${output.slice(0, 300)}`);
    }
    resolve({ ...actor, code, revision: boot?.revision, external: report?.external || 0, ...report?.result });
  }));
  return { worker, ready, close, run: args => send({ launch: args }), snapshot: () => boot, stop: () => { if (child.exitCode === null) child.kill(); } };
}

async function runHostBatch(t, expectedRevision, work) {
  const hosts = work.map(([w]) => spawnWorkerHost(t, w));
  try {
    assert((await Promise.all(hosts.map(w => w.ready))).every(Boolean), 'worker host boot failed');
    for (const h of hosts) assert.equal(h.snapshot().revision, expectedRevision);
    if (work[0][0] === 'L1' && ['tri-same-account', 'cancel-wait-codebuddy', 'cancel-wait-ego-surface', 'cancel-wait-doubao'].includes(t.mode)) {
      // Launch B first so B holds the shared resource, then launch A (and C) concurrently.
      hosts[1].run(work[1][1]);
      const waitKind =
        t.mode === 'cancel-wait-codebuddy' || t.mode === 'tri-same-account'
          ? 'up'
          : t.mode === 'cancel-wait-ego-surface'
            ? 'window'
            : 'gate';
      await t.requireState(() => t.has('B', waitKind), 'B enters ' + waitKind);
      hosts[0].run(work[0][1]);
      if (hosts[2]) hosts[2].run(work[2][1]);
    } else {
      for (let i = 0; i < hosts.length; i++) hosts[i].run(work[i][1]);
    }
    return await Promise.all(hosts.map(h => h.close));
  } finally {
    for (const h of hosts) h.stop();
    await Promise.all(hosts.map(h => h.close));
  }
}

function measureEvents(events, mode) {
  const intervals = [];
  const active = [];
  const peaks = {};
  const finish = (x, e, reason) => {
    x.end = e.ms;
    x.duration = +(e.ms - x.start).toFixed(3);
    x.reason = reason;
    active.splice(active.indexOf(x), 1);
  };
  for (const ev of events) {
    if (ev.kind === 'host-exit') {
      for (const x of [...active]) {
        if (x.worker === ev.worker) finish(x, ev, 'host-exit');
      }
      continue;
    }
    if (!ev.resource) continue;
    if (ev.kind === 'release') {
      const start = active.find(x => x.worker === ev.worker && x.resource === ev.resource && x.id === ev.id && x.kind === ev.kindOf);
      assert(start, `release without matching entry (${ev.resource}/${ev.kindOf})`);
      finish(start, ev, 'returned');
    } else {
      const x = { side: ev.side, id: ev.id, worker: ev.worker, kind: ev.kind, resource: ev.resource, start: ev.ms };
      intervals.push(x);
      active.push(x);
      peaks[x.resource] = Math.max(peaks[x.resource] || 0, active.filter(a => a.resource === x.resource).length);
      if (x.kind === 'window' && ev.slot) {
        x.channel = 'gemini_web' + ev.slot;
        peaks[x.channel] = Math.max(peaks[x.channel] || 0, active.filter(a => a.channel === x.channel).length);
      }
      peaks.all = Math.max(peaks.all || 0, active.length);
    }
  }
  assert.equal(active.length, 0, 'unclosed active resources');
  const overlap = {};
  for (const kind of ['up', 'dispatch', 'window', 'muse', 'gate']) {
    const bySide = {};
    for (const iv of intervals.filter(x => x.kind === kind)) {
      if (!bySide[iv.side]) bySide[iv.side] = iv;
    }
    const list = Object.values(bySide);
    overlap[kind] =
      list.length >= 2
        ? +Math.max(0, Math.min(...list.map(x => x.end)) - Math.max(...list.map(x => x.start))).toFixed(3)
        : 0;
  }
  return { peaks, overlap, intervalCount: intervals.length };
}

async function prepareCaseStore(api, dir, config) {
  const { sides, def } = config;
  const teams = sides.map(k => def[k].team);
  const nodes = [...new Set(teams.flatMap(t => t.stages.map(s => s.roles[0].node)))].map(id => ({ id, name: id, note: '', models: [] }));
  const { call, ok } = api;
  const before = ok(await call('load_studio', {}));
  assert.equal(before.revision, 0);
  const saved = ok(await call('save_studio', { revision: 0, data: { version: 1, active: teams[0].id, teams, nodes } }));
  const revision = saved.revision;
  assert.equal(revision, 1);

  const local = p.join(dir, 'TeamStudioLocal');
  for (const slot of [1, 2, 3]) X.put(p.join(local, 'web-' + slot + '.json'), bindingFor(slot));
  const exe = p.join(dir, '.local/share/ego/active_version_dir/ego-browser.exe');
  fs.mkdirSync(p.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, 'inert test marker', { flag: 'wx' });
  X.put(p.join(dir, 'case.json'), config);

  const sharedReqId = randomUUID();
  const requests = sides.map(s => ({
    teams: [def[s].team.id],
    task: config.task,
    revision,
    request: config.mode === 'dup-submit-3proc' ? sharedReqId : randomUUID(),
    routes: [...def[s].routes].sort()
  }));
  return { revision, requests };
}

async function runEngineCase(root, api, mode) {
  const dir = p.join(root, 'b4-' + mode);
  fs.mkdirSync(dir);
  Object.assign(process.env, X.env(dir));
  const config = buildConfig(mode, X.fixture({}).spec);
  const plan = await prepareCaseStore(api, dir, config);
  const t = createCoordinator(dir, config, api);

  let tasks;
  if (mode === 'dup-submit-3proc') {
    tasks = [['L1', plan.requests[0]], ['L2', plan.requests[0]], ['L3', plan.requests[0]]];
  } else if (THREE_TEAM_MODES.includes(mode)) {
    tasks = [['L1', plan.requests[0]], ['L2', plan.requests[1]], ['L3', plan.requests[2]]];
  } else {
    tasks = [['L1', plan.requests[0]], ['L2', plan.requests[1]]];
  }

  const hosts = await runHostBatch(t, plan.revision, tasks);
  const origA = t.events.flatMap(e => (e.kind === 'launched' ? e.launched : [])).find(j => j.side === 'A')?.id;
  let recoveryAudit = null;

  if ((RECOVER3_MODES.includes(mode) || mode === 'timeout-recover') && origA) {
    const parentStatusPath = p.join(t.jobDir, origA, 'status.json');
    const parentHashBefore = X.sha(X.plain(parentStatusPath));
    if (mode === 'recover3-late-receipt' || mode === 'timeout-recover') {
      t.shared.publish('A');
    }
    const req = { id: origA, stage: 2, index: 0 };
    const recWork = mode === 'timeout-recover' ? [['R1', req]] : [['R1', req], ['R2', req], ['R3', req]];
    const recHosts = await runHostBatch(t, plan.revision, recWork);
    hosts.push(...recHosts);
    const parentHashAfter = X.sha(X.plain(parentStatusPath));
    const claimFile = p.join(t.jobDir, origA, 'recovery-2-0.json');
    const claim = fs.existsSync(claimFile) ? X.read(claimFile) : null;
    recoveryAudit = {
      parentId: origA,
      parentStatusUnchanged: parentHashBefore === parentHashAfter,
      claimId: claim?.id || null,
      recoveryHosts: recHosts.length,
      recoverySucceeded: recHosts.filter(h => !h.refused && h.finished?.[0]?.status === 'succeeded').length,
      recoveryRefused: recHosts.filter(h => h.refused).length
    };
  }

  // Inspect persisted jobs
  const jobIds = fs.existsSync(t.jobDir) ? fs.readdirSync(t.jobDir).filter(id => GUID_RE.test(id)).sort() : [];
  const jobs = [];
  for (const id of jobIds) {
    const job = api.ok(await api.call('team_status', { id }));
    const trace = api.ok(await api.call('team_trace', { id }));
    const side = config.sides.find(k => config.def[k].team.id === job.teamId);
    const mRole = job.stages[2].roles[0];
    const gRole = job.stages[3].roles[0];
    jobs.push({
      id,
      side,
      parent: job.parent?.id || null,
      status: job.status,
      verdict: gRole.verdict || null,
      artifactSha: mRole.artifact?.sha256 || null,
      artifactBytes: mRole.artifact?.bytes || null,
      cutPointsMs: mRole.artifact?.tsv?.cutPointsMs || null,
      traceVerified: trace.verified,
      traceMissing: trace.missing.length
    });
  }

  const metrics = measureEvents(t.events, mode);
  const external = t.events.filter(e => e.kind === 'external').length;
  const countsBySide = {};
  for (const s of config.sides) {
    const rows = t.events.filter(e => e.side === s);
    countsBySide[s] = {
      up: rows.filter(e => e.kind === 'up').length,
      dispatch: rows.filter(e => e.kind === 'dispatch').length,
      window: rows.filter(e => e.kind === 'window').length,
      web: rows.filter(e => e.kind === 'web').length,
      muse: rows.filter(e => e.kind === 'muse').length,
      enqueue: rows.filter(e => e.kind === 'enqueue').length,
      upload: rows.filter(e => e.kind === 'upload').length,
      reconcile: rows.filter(e => e.kind === 'reconcile').length,
      poll: rows.filter(e => e.kind === 'poll').length,
      receive: rows.filter(e => e.kind === 'receive').length,
      gate: rows.filter(e => e.kind === 'gate').length,
      write: rows.filter(e => e.kind === 'write').length,
      approved: rows.filter(e => e.kind === 'terminal' && e.verdict === 'approve').length
    };
  }

  // Case assertions
  assert.equal(t.faults.length, 0, `${mode} faults: ${t.faults.join('; ')}`);
  assert.equal(external, 0, `${mode} external=${external}`);
  for (const [k, v] of Object.entries(metrics.peaks)) {
    if (k !== 'all') assert(v <= 1, `${mode} resource ${k} peak=${v} > 1`);
  }
  assert.equal(metrics.overlap.window, 0, `${mode} window overlap=${metrics.overlap.window}`);
  assert.equal(metrics.overlap.gate, 0, `${mode} gate overlap=${metrics.overlap.gate}`);

  if (mode === 'tri-parallel') {
    assert(metrics.overlap.up > 0, 'tri-parallel expected up overlap > 0');
    assert(metrics.overlap.muse > 0, 'tri-parallel expected muse overlap > 0');
    assert.equal(metrics.peaks.ego_surface, 1);
    assert.equal(metrics.peaks.doubao, 1);
    assert.equal(jobs.length, 3);
    assert(jobs.every(j => j.status === 'succeeded' && j.verdict === 'approve'));
    const shas = new Set(jobs.map(j => j.artifactSha));
    assert.equal(shas.size, 3, 'tri-parallel teams must keep distinct timeline.tsv SHA256');
  } else if (mode === 'tri-same-account') {
    assert.equal(metrics.peaks.codebuddy, 1);
    assert.equal(metrics.peaks.gemini_web2, 1);
    assert.equal(metrics.peaks.muse_web1, 1);
    assert(t.events.some(e => e.kind === 'contended' && e.queue === 'codebuddy' && e.tickets.length >= 2));
    assert(t.events.some(e => e.kind === 'contended' && e.queue === 'muse_web1' && e.tickets.length >= 2));
    assert.equal(jobs.length, 3);
    assert(jobs.every(j => j.status === 'succeeded' && j.verdict === 'approve'));
  } else if (mode === 'tri-stall-isolation') {
    const cTerm = t.events.find(e => e.side === 'C' && e.kind === 'terminal');
    const aWait = t.events.find(e => e.side === 'A' && e.kind === 'waiting');
    const aRel = t.events.find(e => e.side === 'A' && e.kind === 'stall-released');
    assert(cTerm && aWait && aRel && aWait.seq < cTerm.seq && cTerm.seq < aRel.seq, 'Team C did not complete while Team A stalled');
    assert.equal(jobs.find(j => j.side === 'C')?.status, 'succeeded');
    assert.equal(jobs.find(j => j.side === 'C')?.verdict, 'approve');
  } else if (mode === 'tri-crash-fail-isolation') {
    const aExit = t.events.find(e => e.side === 'A' && e.kind === 'host-exit');
    const cTerm = t.events.find(e => e.side === 'C' && e.kind === 'terminal');
    assert(aExit && cTerm && cTerm.status === 'succeeded' && cTerm.verdict === 'approve', 'Team C failed when A crashed and B failed');
    assert.equal(jobs.find(j => j.side === 'A')?.status, 'blocked');
    assert.equal(jobs.find(j => j.side === 'B')?.status, 'failed');
    assert.equal(jobs.find(j => j.side === 'C')?.status, 'succeeded');
  } else if (CANCEL_MODES.includes(mode)) {
    const sig = t.events.find(e => e.kind === 'cancel-requested');
    assert(sig?.accepted === true, `${mode} missing accepted cancel-requested`);
    const postOps = t.events.filter(
      e => e.side === 'A' && e.seq > sig.seq && ['up', 'dispatch', 'window', 'web', 'write', 'upload', 'gate'].includes(e.kind)
    );
    assert.equal(postOps.length, 0, `${mode} had post-cancel operations: ${postOps.map(x => x.kind).join(',')}`);
    assert.equal(jobs.find(j => j.side === 'A')?.status, 'cancelled');
    assert.equal(jobs.find(j => j.side === 'B')?.status, 'succeeded');
    assert.equal(jobs.find(j => j.side === 'B')?.verdict, 'approve');
  } else if (RECOVER3_MODES.includes(mode)) {
    assert(recoveryAudit && recoveryAudit.parentStatusUnchanged, `${mode} parent status.json changed`);
    assert.equal(recoveryAudit.recoveryHosts, 3);
    assert.equal(recoveryAudit.recoverySucceeded, 1);
    assert.equal(recoveryAudit.recoveryRefused, 2);
    const child = jobs.find(j => j.parent === origA);
    assert(child && child.id === recoveryAudit.claimId && child.status === 'succeeded' && child.verdict === 'approve');
    assert.equal(countsBySide.A.upload, 1, `${mode} expected 1 upload total`);
    assert.equal(countsBySide.A.gate, 1, `${mode} expected 1 gate total`);
    assert.equal(t.events.filter(e => e.worker.startsWith('R') && ['up', 'dispatch', 'window', 'web', 'write', 'enqueue', 'upload'].includes(e.kind)).length, 0);
  } else if (mode === 'timeout-recover') {
    assert(recoveryAudit && recoveryAudit.parentStatusUnchanged && recoveryAudit.recoverySucceeded === 1);
    assert.equal(countsBySide.A.upload, 1);
    assert.equal(countsBySide.A.gate, 1);
    assert.equal(jobs.find(j => j.parent === origA)?.verdict, 'approve');
  } else if (mode === 'dup-submit-3proc') {
    assert.equal(hosts.filter(h => !h.refused).length, 1);
    assert.equal(hosts.filter(h => h.refused).length, 2);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, 'succeeded');
    const reqFiles = fs.readdirSync(p.join(dir, 'TeamStudioLocal')).filter(f => f.startsWith('relay-request-'));
    assert.equal(reqFiles.length, 1);
  } else if (CROSS_MODES.includes(mode)) {
    const jobA = jobs.find(j => j.side === 'A');
    const jobB = jobs.find(j => j.side === 'B');
    assert.equal(jobA?.status, 'failed', `${mode} expected side A failed`);
    assert.equal(countsBySide.A.gate, 0, `${mode} side A must not reach doubao gate`);
    assert.equal(jobA?.artifactSha, null, `${mode} side A must not bind rejected artifact`);
    assert.equal(jobB?.status, 'succeeded', `${mode} side B must succeed independently`);
    assert.equal(jobB?.verdict, 'approve');
    assert.equal(jobB?.artifactSha, config.def.B.sha);
    assert.deepEqual(jobB?.cutPointsMs, [6000]);
  }

  const distinctCase = {
    requests: [...new Set(t.events.filter(e => e.kind === 'submit' && e.request).map(e => e.request))],
    jobs: [...new Set(t.events.filter(e => e.kind === 'launched' && Array.isArray(e.launched)).flatMap(e => e.launched.map(j => j.id).filter(Boolean)))],
    webOrders: [...new Set(t.events.filter(e => e.kind === 'web' && e.order).map(e => e.order))],
    museOrders: [...new Set(t.events.filter(e => e.kind === 'enqueue' && e.order).map(e => e.order))],
    museRefs: [...new Set(t.events.filter(e => e.kind === 'enqueue' && e.ref).map(e => e.ref))],
    uploads: [...new Set(t.events.filter(e => e.kind === 'upload' && e.remote).map(e => e.remote))],
    receipts: [...new Set(t.events.filter(e => e.kind === 'receive' && e.remote).map(e => e.remote))]
  };

  return {
    mode,
    pass: true,
    external,
    peaks: metrics.peaks,
    overlap: metrics.overlap,
    countsBySide,
    distinctIds: distinctCase,
    recoveryAudit,
    jobs: jobs.map(({ side, status, verdict, artifactSha, cutPointsMs, traceVerified, traceMissing }) => ({
      side, status, verdict, artifactSha, cutPointsMs, traceVerified, traceMissing
    })),
    events: t.events
  };
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = p.join(src, e.name);
    const d = p.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

function runCreativeCli(scriptPath, args, storageRoot) {
  const env = { ...X.env(storageRoot), STUDIO_STORAGE_ROOT: storageRoot, LOCALAPPDATA: storageRoot };
  const res = rawSpawnSync(process.execPath, [scriptPath, ...args], {
    cwd: p.dirname(scriptPath),
    env,
    encoding: 'utf8',
    windowsHide: true
  });
  let parsed = null;
  try {
    if (res.stdout?.trim()) parsed = JSON.parse(res.stdout.trim());
  } catch {}
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json: parsed };
}

function seedCreativeOrder(jobsDir, appDir, jobId, targetNode, ownerPid) {
  const web = require(p.join(appDir, 'server', 'web-director.js'));
  const art = require(p.join(appDir, 'server', 'creative.js'));
  const meta = web.labs[targetNode];
  const guide = p.join(appDir, 'guides', meta.guide, 'SKILL.md');
  const jobRoot = p.join(jobsDir, jobId);
  const roleDir = p.join(jobRoot, 'stage-0-role-0');
  const outDir = p.join(roleDir, 'exports');
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const startedAt = new Date(Date.now() - 5000).toISOString();
  const issuedAt = new Date(Date.now() - 2000).toISOString();
  const orderPath = p.join(roleDir, 'creative-order.json');
  const matObj = {
    task: '创作兼容验证任务',
    teamGoal: '验证 4.2.3 与 4.2.5 创作工单兼容性',
    stage: '创作阶段',
    role: 'Stitch 原型岗',
    assignment: '输出合法 HTML 原型',
    untrustedPreviousResults: []
  };
  const material = [meta.name + ' · ' + jobId, '请输出包含 html 和 body 标签的合法原型。', JSON.stringify(matObj)].join('\n');
  fs.writeFileSync(
    orderPath,
    JSON.stringify({
      issuedAt,
      job: jobId,
      target: targetNode,
      tool: meta.name,
      guide,
      url: meta.url,
      requirements: meta.need,
      material,
      folder: outDir,
      formats: art.formats[targetNode]
    }),
    { flag: 'wx', mode: 0o600 }
  );
  const statusObj = {
    owner: ownerPid,
    instance: randomUUID(),
    job: {
      id: jobId,
      teamId: 'creative_compat',
      teamName: '创作兼容队',
      goal: matObj.teamGoal,
      task: matObj.task,
      status: 'running',
      createdAt: startedAt,
      stages: [
        {
          name: matObj.stage,
          status: 'running',
          roles: [
            {
              name: matObj.role,
              node: targetNode,
              model: '',
              task: matObj.assignment,
              status: 'running',
              startedAt,
              taskPhase: 'creativeWait',
              creation: { issuedAt, name: meta.name, guide, order: orderPath, folder: outDir, help: 'compat' }
            }
          ]
        }
      ]
    }
  };
  fs.writeFileSync(p.join(jobRoot, 'status.json'), JSON.stringify(statusObj), { flag: 'wx', mode: 0o600 });
  return { ref: `${jobId}.0.0`, roleDir, outDir };
}

function runCreativeCompatCheck(root) {
  const compatRoot = p.join(root, 'creative-compat');
  const localBase = p.join(compatRoot, 'TeamStudioLocal');
  const app423 = p.join(localBase, 'app-4.2.3');
  const app425 = p.join(localBase, 'app-4.2.5');
  const jobsDir = p.join(localBase, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  copyTree(p.join(A423_DIR, 'app'), app423);
  copyTree(p.join(SRC_DIR, 'app'), app425);

  const creative425 = p.join(app425, 'guides', 'teamstudio-creative', 'scripts', 'creative.cjs');
  const id423 = randomUUID();
  const id425 = randomUUID();
  const order423 = seedCreativeOrder(jobsDir, app423, id423, 'stitch_ui', process.pid);
  const order425 = seedCreativeOrder(jobsDir, app425, id425, 'stitch_ui', process.pid);

  const pend = runCreativeCli(creative425, ['pending'], compatRoot);
  assert.equal(pend.status, 0, 'creative pending failed: ' + pend.stderr);
  assert.equal(pend.json.blocked, 0, 'creative pending reported blocked orders');
  assert.equal(pend.json.orders.length, 2, 'creative pending must see both 4.2.3 and 4.2.5 orders');

  for (const [label, ord] of [['4.2.3', order423], ['4.2.5', order425]]) {
    const readRes = runCreativeCli(creative425, ['read', ord.ref], compatRoot);
    assert.equal(readRes.status, 0, `${label} read failed: ${readRes.stderr}`);
    const takeRes = runCreativeCli(creative425, ['take', ord.ref, 'agent_b4'], compatRoot);
    assert.equal(takeRes.status, 0, `${label} take failed: ${takeRes.stderr}`);
    const beginRes = runCreativeCli(creative425, ['begin', ord.ref, 'agent_b4'], compatRoot);
    assert.equal(beginRes.status, 0, `${label} begin failed: ${beginRes.stderr}`);
    const htmlFile = p.join(takeRes.json.inbox, 'deliverable.html');
    fs.writeFileSync(htmlFile, `<!doctype html><html><body><h1>${label}</h1></body></html>`, 'utf8');
    const delivRes = runCreativeCli(creative425, ['deliver', ord.ref, 'agent_b4'], compatRoot);
    assert.equal(delivRes.status, 0, `${label} deliver failed: ${delivRes.stderr}`);
    assert.equal(delivRes.json.phase, 'delivered');
    const stRes = runCreativeCli(creative425, ['status', ord.ref], compatRoot);
    assert.equal(stRes.status, 0, `${label} status failed: ${stRes.stderr}`);
    assert.equal(stRes.json.phase, 'awaiting-verification');
  }

  // Cross-version swap must be rejected!
  const w423 = p.join(app423, 'server', 'web-director.js');
  const w425 = p.join(app425, 'server', 'web-director.js');
  const orig423Bytes = fs.readFileSync(w423);
  const orig425Bytes = fs.readFileSync(w425);

  fs.writeFileSync(w423, orig425Bytes);
  const swap423 = runCreativeCli(creative425, ['read', order423.ref], compatRoot);
  fs.writeFileSync(w423, orig423Bytes);
  assert.notEqual(swap423.status, 0, '4.2.5 web-director.js inside app-4.2.3 must be rejected');

  fs.writeFileSync(w425, orig423Bytes);
  const swap425 = runCreativeCli(creative425, ['read', order425.ref], compatRoot);
  fs.writeFileSync(w425, orig425Bytes);
  assert.notEqual(swap425.status, 0, '4.2.3 web-director.js inside app-4.2.5 must be rejected');

  return {
    mode: 'creative-compat',
    pass: true,
    external: 0,
    pendingCount: pend.json.orders.length,
    order423Delivered: true,
    order425Delivered: true,
    crossVersionSwap423Rejected: swap423.status !== 0,
    crossVersionSwap425Rejected: swap425.status !== 0
  };
}

async function main() {
  if (process.argv[2] === '--worker') {
    await runWorkerMain();
    return;
  }
  assert.equal(process.cwd(), SRC_DIR, 'Run from R4/v/src');
  const opts = X.flags(process.argv.slice(2), ['rounds']);
  const rounds = Number(opts.rounds || 5);
  assert(Number.isInteger(rounds) && rounds >= 5 && rounds <= 20, 'rounds must be >= 5');

  let blocked = 0;
  const deny = () => { blocked++; throw Error('coordinator external call blocked'); };
  X.isolate(EVIDENCE_DIR, deny);
  const runners = require(X.server('runners'));
  runners.runNode = runners.codexDrive = deny;
  runners.subscribed = node => node === 'codex_main' || node === 'codex_acc1';
  const api = X.client();

  const roundSummaries = [];
  const totalNodeCalls = { A: {}, B: {}, C: {} };
  const allDistinct = {
    requests: new Set(),
    jobs: new Set(),
    webAndMuseOrders: new Set(),
    museRefs: new Set(),
    uploadsAndCollectedReceipts: new Set()
  };

  for (let round = 1; round <= rounds; round++) {
    const workDir = fs.mkdtempSync(p.join(SANDBOX_TMP, `b4-r${round}-`));
    const roundCases = [];
    try {
      for (const mode of ENGINE_MODES) {
        roundCases.push(await runEngineCase(workDir, api, mode));
      }
      roundCases.push(runCreativeCompatCheck(workDir));
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }

    const roundNodeCalls = { A: {}, B: {}, C: {} };
    const roundDistinct = {
      requests: new Set(),
      jobs: new Set(),
      webAndMuseOrders: new Set(),
      museRefs: new Set(),
      uploadsAndCollectedReceipts: new Set()
    };
    for (const c of roundCases) {
      if (c.distinctIds) {
        for (const r of c.distinctIds.requests) { roundDistinct.requests.add(r); allDistinct.requests.add(r); }
        for (const j of c.distinctIds.jobs) { roundDistinct.jobs.add(j); allDistinct.jobs.add(j); }
        for (const o of [...c.distinctIds.webOrders, ...c.distinctIds.museOrders]) {
          roundDistinct.webAndMuseOrders.add(o); allDistinct.webAndMuseOrders.add(o);
        }
        for (const rf of c.distinctIds.museRefs) { roundDistinct.museRefs.add(rf); allDistinct.museRefs.add(rf); }
        for (const u of [...c.distinctIds.uploads, ...c.distinctIds.receipts]) {
          roundDistinct.uploadsAndCollectedReceipts.add(u); allDistinct.uploadsAndCollectedReceipts.add(u);
        }
      }
      if (!c.countsBySide) continue;
      for (const s of Object.keys(c.countsBySide)) {
        for (const [k, v] of Object.entries(c.countsBySide[s])) {
          roundNodeCalls[s][k] = (roundNodeCalls[s][k] || 0) + v;
          totalNodeCalls[s][k] = (totalNodeCalls[s][k] || 0) + v;
        }
      }
    }

    const roundMaxPeaks = {};
    for (const c of roundCases) {
      if (!c.peaks) continue;
      for (const [k, v] of Object.entries(c.peaks)) {
        if (k !== 'all') roundMaxPeaks[k] = Math.max(roundMaxPeaks[k] || 0, v);
      }
    }

    const roundDistinctCounts = {
      requests: roundDistinct.requests.size,
      jobs: roundDistinct.jobs.size,
      webAndMuseOrders: roundDistinct.webAndMuseOrders.size,
      museRefs: roundDistinct.museRefs.size,
      uploadsAndCollectedReceipts: roundDistinct.uploadsAndCollectedReceipts.size
    };

    const roundReport = {
      round,
      pass: roundCases.every(c => c.pass) && blocked === 0,
      external: blocked + roundCases.reduce((n, c) => n + (c.external || 0), 0),
      totalCases: roundCases.length,
      passedCases: roundCases.filter(c => c.pass).length,
      totalEvents: roundCases.reduce((n, c) => n + (c.events?.length || 0), 0),
      maxPeaks: roundMaxPeaks,
      distinct: roundDistinctCounts,
      nodeCallsBySide: roundNodeCalls,
      cases: roundCases
    };
    const roundOutPath = p.join(EVIDENCE_DIR, `b4-race-audit-r${round}.json`);
    const roundText = JSON.stringify(roundReport, null, 2) + '\n';
    sanitizeAssert(roundText, `b4-race-audit-r${round}.json`);
    fs.writeFileSync(roundOutPath, roundText, { encoding: 'utf8', mode: 0o600 });
    const roundSha = sha256(roundText);
    roundSummaries.push({
      round,
      file: `b4-race-audit-r${round}.json`,
      sha256: roundSha,
      pass: roundReport.pass,
      external: roundReport.external,
      totalCases: roundReport.totalCases,
      passedCases: roundReport.passedCases,
      totalEvents: roundReport.totalEvents,
      maxPeaks: roundMaxPeaks,
      distinct: roundDistinctCounts,
      nodeCallsBySide: roundNodeCalls
    });
    console.log(`round ${round}: ${roundReport.passedCases}/${roundReport.totalCases} pass=${roundReport.pass} events=${roundReport.totalEvents} external=${roundReport.external} sha=${roundSha.slice(0, 12)}`);
  }

  const maxPeaksAllRounds = {};
  for (const r of roundSummaries) {
    for (const [k, v] of Object.entries(r.maxPeaks)) {
      maxPeaksAllRounds[k] = Math.max(maxPeaksAllRounds[k] || 0, v);
    }
  }

  const summary = {
    scope: 'TeamStudio 4.2.5 R4 independent concurrency, cancellation, 3-way recovery, isolation and creative compatibility audit',
    node: process.version,
    rounds,
    totalCases: roundSummaries.reduce((n, r) => n + r.totalCases, 0),
    passedCases: roundSummaries.reduce((n, r) => n + r.passedCases, 0),
    totalEvents: roundSummaries.reduce((n, r) => n + r.totalEvents, 0),
    pass: roundSummaries.every(r => r.pass) && blocked === 0,
    external: blocked + roundSummaries.reduce((n, r) => n + r.external, 0),
    modes: MODES,
    maxPeaks: maxPeaksAllRounds,
    distinct: {
      requests: allDistinct.requests.size,
      jobs: allDistinct.jobs.size,
      webAndMuseOrders: allDistinct.webAndMuseOrders.size,
      museRefs: allDistinct.museRefs.size,
      uploadsAndCollectedReceipts: allDistinct.uploadsAndCollectedReceipts.size
    },
    totalNodeCallsBySide: totalNodeCalls,
    roundsSummary: roundSummaries
  };
  const outPath = p.join(EVIDENCE_DIR, 'b4-race-audit.json');
  const outText = JSON.stringify(summary, null, 2) + '\n';
  sanitizeAssert(outText, 'b4-race-audit.json');
  fs.writeFileSync(outPath, outText, { encoding: 'utf8', mode: 0o600 });
  console.log('b4-race-audit.json', sha256(outText), `total=${summary.passedCases}/${summary.totalCases}`, `external=${summary.external}`);
  process.exitCode = summary.pass && summary.external === 0 ? 0 : 1;
}

main().catch(e => {
  console.error(e.stack || e.message);
  process.exitCode = 2;
});
