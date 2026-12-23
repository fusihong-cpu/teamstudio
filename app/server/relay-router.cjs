'use strict';
// Pre-dispatch DSH & Codex-CLI relay health ledger & automatic failover selector (4.2.12).
// Defines generic placeholder routes resolved read-only from the user's own DSH config
// (~/.dsh/profiles/web/cordis.patch.yml + ~/.dsh/.credentials.yaml), and supports custom
// overrides via %LOCALAPPDATA%\TeamStudioLocal\relay-routes.json.
// Prevents scheduling work onto broken, half-streaming, or unverified relays and enforces 1-probe-per-host anti-probe guards.
// Never logs or persists API keys, URLs, hostnames, emails, or personal paths.
// Never modifies global ~/.dsh config or replays spent/failed single-use orders.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const crypto = require('node:crypto');
let resolveStorageRoot;
try { ({ resolveStorageRoot } = require('./storage-root.cjs')); }
catch { resolveStorageRoot = () => process.env.STUDIO_STORAGE_ROOT || process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'); }

const BUILTIN_ROUTES = Object.freeze({
  // Tier 1 (Optional Unlimited Pool): Multi-key Codex CLI ConPTY pool with LRU rotation & anti-probe guard
  codex_pool_1: Object.freeze({ provider: 'relay-codex-1', model: 'gpt-5', responses: true, carrier: 'codex-cli', antiProbe: true, unlimited: true, tier: 1 }),
  codex_pool_2: Object.freeze({ provider: 'relay-codex-2', model: 'gpt-5', responses: true, carrier: 'codex-cli', antiProbe: true, unlimited: true, tier: 1 }),
  // Tier 1 (Primary DSH OpenAI-Compatible Routes)
  primary_openai: Object.freeze({ provider: 'relay-primary', model: 'gpt-5', responses: false, tier: 1 }),
  secondary_openai: Object.freeze({ provider: 'relay-secondary', model: 'gpt-5-mini', responses: false, tier: 1 }),
  responses_openai: Object.freeze({ provider: 'relay-responses', model: 'gpt-5', responses: true, tier: 1 }),
  // Tier 2 (Fallback / Lightweight Routes)
  fallback_fast: Object.freeze({ provider: 'relay-fallback', model: 'gpt-4.1-mini', responses: false, tier: 2 })
});

function loadRoutes() {
  try {
    const base = path.join(process.env.STUDIO_STORAGE_ROOT || process.env.LOCALAPPDATA || '', 'TeamStudioLocal');
    const customFile = path.join(base, 'relay-routes.json');
    if (base && path.isAbsolute(base) && fs.existsSync(customFile)) {
      const st = fs.lstatSync(customFile);
      if (st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size > 2 && st.size <= 65536) {
        const parsed = JSON.parse(fs.readFileSync(customFile, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const out = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (!/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(k) || !v || typeof v !== 'object') continue;
            if (typeof v.provider !== 'string' || !v.provider.trim() || typeof v.model !== 'string' || !v.model.trim()) continue;
            out[k] = Object.freeze({
              provider: v.provider.trim(),
              model: v.model.trim(),
              responses: Boolean(v.responses),
              carrier: v.carrier === 'codex-cli' ? 'codex-cli' : 'dsh',
              antiProbe: Boolean(v.antiProbe),
              unlimited: Boolean(v.unlimited),
              tier: Number.isInteger(v.tier) && v.tier >= 1 && v.tier <= 3 ? v.tier : 2
            });
          }
          if (Object.keys(out).length) return Object.freeze(out);
        }
      }
    }
  } catch {}
  return BUILTIN_ROUTES;
}

const ROUTES = loadRoutes();

const DEFAULT_ORDER = Object.freeze(Object.keys(ROUTES));
const FRESH_WINDOW_MS = 30 * 60 * 1000;
const COOLDOWN_POLICY = Object.freeze({
  DSH_HTTP_STATUS: { baseMs: 30 * 60 * 1000, maxMs: 6 * 60 * 60 * 1000 },
  DSH_MODEL_MISMATCH: { baseMs: 30 * 60 * 1000, maxMs: 6 * 60 * 60 * 1000 },
  DSH_REDACTED: { baseMs: 30 * 60 * 1000, maxMs: 6 * 60 * 60 * 1000 },
  DSH_PREFLIGHT: { baseMs: 30 * 60 * 1000, maxMs: 6 * 60 * 60 * 1000 },
  DSH_SSE_INCOMPLETE: { baseMs: 20 * 60 * 1000, maxMs: 4 * 60 * 60 * 1000 },
  DSH_SSE_INVALID: { baseMs: 20 * 60 * 1000, maxMs: 4 * 60 * 60 * 1000 },
  DSH_OUTPUT_INVALID: { baseMs: 20 * 60 * 1000, maxMs: 4 * 60 * 60 * 1000 },
  DSH_NETWORK_UNKNOWN: { baseMs: 10 * 60 * 1000, maxMs: 2 * 60 * 60 * 1000 },
  DSH_TIMEOUT: { baseMs: 10 * 60 * 1000, maxMs: 2 * 60 * 60 * 1000 },
  DSH_EXIT: { baseMs: 10 * 60 * 1000, maxMs: 2 * 60 * 60 * 1000 },
  DSH_CLEANUP_BUSY: { baseMs: 5 * 60 * 1000, maxMs: 60 * 60 * 1000 },
  DSH_UNKNOWN: { baseMs: 10 * 60 * 1000, maxMs: 2 * 60 * 60 * 1000 }
});
const KNOWN_CODES = new Set([...Object.keys(COOLDOWN_POLICY), 'DSH_ABORTED']);
const apiFor = r => r.responses ? 'openai-responses' : 'openai-completions';
const carrierFor = r => r.carrier || 'dsh';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function storageDir(opts = {}) {
  if (opts.storageRoot) return path.join(opts.storageRoot, 'TeamStudioLocal');
  return path.join(resolveStorageRoot(), 'TeamStudioLocal');
}
function defaultLedgerPath(opts = {}) {
  return opts.ledgerPath || path.join(storageDir(opts), 'relay-health.json');
}
function defaultRequestsDir(opts = {}) {
  return opts.requestsDir || path.join(storageDir(opts), 'relay-harness-requests');
}
function readRegularText(file, maxBytes) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size < 1 || st.size > maxBytes ||
      path.relative(file, fs.realpathSync.native(file))) {
    throw Error('CONFIG_FILE_UNSAFE');
  }
  const fd = fs.openSync(file, 'r');
  try {
    const f = fs.fstatSync(fd);
    if (f.dev !== st.dev || f.ino !== st.ino || f.size !== st.size || f.nlink !== 1) throw Error('CONFIG_FILE_CHANGED');
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}

function unquoteField(v) {
  const item = String(v || '').trim();
  return /^(['"])[^'"]+\1$/.test(item) ? item.slice(1, -1) : item;
}

function parseProviderBlock(lines, apiIndex, width) {
  const boundary = line => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return false;
    const ind = line.search(/\S/);
    return ind < width || (ind === width && t.startsWith('api:'));
  };
  let start = apiIndex, end = apiIndex + 1;
  while (start > 0 && !boundary(lines[start - 1])) start--;
  if (start > 0 && lines[start - 1].search(/\S/) === width) start = apiIndex;
  while (end < lines.length && !boundary(lines[end])) end++;
  const urls = [];
  const apiKeyEnvs = [];
  let list = false, lists = 0, listIndent = -1, itemIndent = -1, itemFieldIndent = -1;
  const models = [];
  for (const line of lines.slice(start, end)) {
    const content = line.trim();
    if (!content || content.startsWith('#')) continue;
    const indent = line.search(/\S/);
    const isDash = content === '-' || /^-\s+/.test(content);
    if (indent === width && !isDash) {
      if (content.startsWith('baseURL:')) urls.push(unquoteField(content.slice(8)));
      else if (content.startsWith('apiKeyEnv:')) apiKeyEnvs.push(unquoteField(content.slice(10)));
      list = content === 'models:';
      listIndent = -1;
      itemIndent = -1;
      itemFieldIndent = -1;
      if (list) lists++;
    } else if (list && isDash && ((listIndent < 0 && indent >= width) || indent === listIndent)) {
      if (listIndent < 0) listIndent = indent;
      itemIndent = indent;
      if (content === '-') {
        itemFieldIndent = -1;
      } else {
        const mDash = /^( *)-\s+/.exec(line);
        itemFieldIndent = mDash ? mDash[0].length : indent + 2;
        const rest = content.replace(/^-\s+/, '');
        if (/^id:\s+/.test(rest)) models.push(unquoteField(rest.replace(/^id:\s+/, '')));
      }
    } else if (list && itemIndent >= 0 && indent > itemIndent) {
      if (itemFieldIndent < 0) itemFieldIndent = indent;
      if (indent === itemFieldIndent && /^id:\s+/.test(content)) {
        models.push(unquoteField(content.replace(/^id:\s+/, '')));
      }
    }
  }
  return { urls, apiKeyEnvs, lists, models };
}

function parseCordisProviders(config) {
  const lines = config.split(/\r?\n/);
  const out = new Map();
  for (let i = 0; i < lines.length; i++) {
    const anchor = /^( *)api:\s*(.+)$/.exec(lines[i]);
    if (!anchor) continue;
    const width = anchor[1].length;
    const api = unquoteField(anchor[2]);
    let name = null;
    for (let b = i - 1; b >= 0; b--) {
      const t = lines[b].trim();
      if (!t || t.startsWith('#')) continue;
      const bi = lines[b].search(/\S/);
      if (bi < width) {
        if (t.endsWith(':')) name = unquoteField(t.slice(0, -1));
        break;
      }
    }
    const { urls, apiKeyEnvs, lists, models } = parseProviderBlock(lines, i, width);
    if (name && urls.length === 1 && lists === 1 && !out.has(name)) {
      out.set(name, {
        name,
        api,
        baseURL: urls[0],
        apiKeyEnv: apiKeyEnvs.length === 1 ? apiKeyEnvs[0] : null,
        models
      });
    }
  }
  return out;
}

function parseDshCredentialRefs(raw) {
  const refs = Object.create(null);
  let inRefs = false;
  let refIndent = -1;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.search(/\S/);
    if (!inRefs) {
      if (trimmed === 'refs:' && indent === 0) {
        inRefs = true;
        refIndent = -1;
      }
      continue;
    }
    if (indent === 0) break;
    if (refIndent < 0) refIndent = indent;
    if (indent !== refIndent) continue;
    const sep = trimmed.indexOf(':');
    if (sep <= 0) continue;
    const k = trimmed.slice(0, sep).trim();
    const v = unquoteField(trimmed.slice(sep + 1));
    if (/^[A-Za-z0-9_.-]{1,120}$/.test(k) && v) refs[k] = v;
  }
  return refs;
}

function isRegisteredInPatch(config, endpoint, r) {
  const lines = config.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const anchor = /^( *)api:\s*(.+)$/.exec(lines[i]);
    if (!anchor || unquoteField(anchor[2]) !== apiFor(r)) continue;
    const width = anchor[1].length;
    const { urls, lists, models } = parseProviderBlock(lines, i, width);
    if (urls.length === 1 && urls[0] === endpoint && lists === 1 && models.filter(m => m === r.model).length === 1) {
      return true;
    }
  }
  return false;
}

function resolveDshHome(opts = {}) {
  const userProfile = opts.userProfile || process.env.USERPROFILE || os.homedir();
  const envHome = String(process.env.TEAMSTUDIO_DSH_HOME || '').trim();
  if (!userProfile && !opts.dshHome && !envHome) throw Error('MISSING_PROFILE');
  const dshHome = opts.dshHome || (envHome && path.isAbsolute(envHome) ? envHome : path.join(userProfile, '.dsh'));
  const resolved = fs.realpathSync.native(dshHome);
  if (!opts.dshHome && !envHome && path.relative(resolved, dshHome)) {
    throw Error('DSH_HOME_CHANGED');
  }
  return resolved;
}

function resolveMaterialInternal(routeId, opts = {}) {
  const r = typeof routeId === 'string' && Object.hasOwn(ROUTES, routeId) && ROUTES[routeId];
  if (!r) return { ok: false, reasonCode: 'UNKNOWN_ROUTE' };
  const userProfile = opts.userProfile || process.env.USERPROFILE;
  const envHome = String(process.env.TEAMSTUDIO_DSH_HOME || '').trim();
  if (!userProfile && !opts.dshHome && !envHome) return { ok: false, reasonCode: 'MISSING_PROFILE' };
  try {
    const resolvedDsh = resolveDshHome(opts);
    const patch = readRegularText(path.join(resolvedDsh, 'profiles', 'web', 'cordis.patch.yml'), 2 * 1024 * 1024);

    // DSH-provider routes resolve strictly read-only from cordis.patch.yml + .credentials.yaml refs.
    const providers = parseCordisProviders(patch);
    const p = providers.get(r.provider);
    if (!p || p.api !== apiFor(r) || !p.apiKeyEnv || p.models.filter(m => m === r.model).length !== 1) {
      return { ok: false, reasonCode: 'DSH_PATCH_UNREGISTERED' };
    }
    let u;
    try { u = new URL(p.baseURL); } catch { return { ok: false, reasonCode: 'RELAY_URL_INVALID' }; }
    if (u.protocol !== 'https:' || u.search || u.hash || u.username || u.password || !u.hostname) {
      return { ok: false, reasonCode: 'RELAY_URL_SHAPE_INVALID' };
    }
    const credsPath = path.join(resolvedDsh, '.credentials.yaml');
    if (!fs.existsSync(credsPath)) return { ok: false, reasonCode: 'DSH_CREDS_MISSING' };
    const refs = parseDshCredentialRefs(readRegularText(credsPath, 512 * 1024));
    const key = refs[p.apiKeyEnv];
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{6,1024}$/.test(key)) {
      return { ok: false, reasonCode: 'DSH_KEY_MISSING' };
    }
    const endpoint = p.baseURL.replace(/\/+$/, '');
    return {
      ok: true,
      route: routeId,
      provider: r.provider,
      carrier: carrierFor(r),
      antiProbe: Boolean(r.antiProbe),
      tier: r.tier || 2,
      model: r.model,
      api: apiFor(r),
      responses: r.responses,
      endpointHash: sha(endpoint).slice(0, 16),
      _endpoint: endpoint,
      _hostname: u.hostname,
      _port: u.port ? Number(u.port) : 443,
      _key: key
    };
  } catch (e) {
    return { ok: false, reasonCode: e?.message && /^[A-Z_]+$/.test(e.message) ? e.message : 'CONFIG_UNREADABLE' };
  }
}

function staticCheckRoute(routeId, opts = {}) {
  const res = resolveMaterialInternal(routeId, opts);
  if (!res.ok) {
    const r = Object.hasOwn(ROUTES, routeId) ? ROUTES[routeId] : null;
    return { ok: false, route: routeId, provider: r?.provider || null, carrier: r ? carrierFor(r) : null, antiProbe: Boolean(r?.antiProbe), tier: r?.tier || 3, model: r?.model || null, api: r ? apiFor(r) : null, reasonCode: res.reasonCode };
  }
  return { ok: true, route: res.route, provider: res.provider, carrier: res.carrier, antiProbe: res.antiProbe, tier: res.tier, model: res.model, api: res.api, endpointHash: res.endpointHash, reasonCode: 'OK' };
}

function emptyRouteRecord(routeId) {
  const r = ROUTES[routeId];
  return {
    route: routeId,
    provider: r.provider || null,
    carrier: carrierFor(r),
    tier: r.tier || 3,
    model: r.model,
    api: apiFor(r),
    consecutiveFailures: 0,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastFailureCode: null,
    cooldownUntil: null,
    lastLatencyMs: null,
    lastSource: null
  };
}

function loadLedger(opts = {}) {
  const file = defaultLedgerPath(opts);
  const base = {
    version: 1,
    updatedAt: null,
    ingestedRequests: [],
    routes: Object.fromEntries(DEFAULT_ORDER.map(id => [id, emptyRouteRecord(id)]))
  };
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return base;
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 524288) return base;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || parsed.version !== 1 || typeof parsed.routes !== 'object') return base;
    if (Array.isArray(parsed.ingestedRequests)) {
      base.ingestedRequests = parsed.ingestedRequests.filter(x => typeof x === 'string').slice(-500);
    }
    base.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null;
    for (const id of DEFAULT_ORDER) {
      const rec = parsed.routes[id];
      if (!rec || typeof rec !== 'object') continue;
      base.routes[id] = {
        ...emptyRouteRecord(id),
        consecutiveFailures: Number.isInteger(rec.consecutiveFailures) && rec.consecutiveFailures >= 0 ? rec.consecutiveFailures : 0,
        lastSuccessAt: typeof rec.lastSuccessAt === 'string' && Number.isFinite(Date.parse(rec.lastSuccessAt)) ? rec.lastSuccessAt : null,
        lastFailureAt: typeof rec.lastFailureAt === 'string' && Number.isFinite(Date.parse(rec.lastFailureAt)) ? rec.lastFailureAt : null,
        lastFailureCode: typeof rec.lastFailureCode === 'string' && KNOWN_CODES.has(rec.lastFailureCode) ? rec.lastFailureCode : null,
        cooldownUntil: typeof rec.cooldownUntil === 'string' && Number.isFinite(Date.parse(rec.cooldownUntil)) ? rec.cooldownUntil : null,
        lastLatencyMs: Number.isSafeInteger(rec.lastLatencyMs) && rec.lastLatencyMs >= 0 ? rec.lastLatencyMs : null,
        lastSource: typeof rec.lastSource === 'string' ? rec.lastSource.slice(0, 64) : null
      };
    }
  } catch {}
  return base;
}

function saveLedger(ledger, opts = {}) {
  const file = defaultLedgerPath(opts);
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)) {
    throw Error('LEDGER_PATH_UNSAFE');
  }
  ledger.updatedAt = new Date(opts.now ?? Date.now()).toISOString();
  ledger.ingestedRequests = ledger.ingestedRequests.slice(-500);
  const data = JSON.stringify(ledger, null, 2) + '\n';
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  let moved = false;
  try {
    try { fs.writeFileSync(fd, data, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        fs.renameSync(tmp, file);
        moved = true;
        break;
      } catch (e) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(e?.code) || attempt === 3) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (attempt + 1));
      }
    }
  } finally {
    if (!moved) try { fs.unlinkSync(tmp); } catch {}
  }
}

function computeCooldownMs(failureCode, consecutiveFailures) {
  const policy = COOLDOWN_POLICY[failureCode] || COOLDOWN_POLICY.DSH_UNKNOWN;
  const exp = Math.min(Math.max(0, consecutiveFailures - 1), 3);
  return Math.min(policy.maxMs, policy.baseMs * (2 ** exp));
}

function applyOutcome(ledger, { route, status, failureCode = null, atMs, latencyMs = null, source = 'unknown' }) {
  if (!Object.hasOwn(ROUTES, route)) return false;
  const rec = ledger.routes[route] || (ledger.routes[route] = emptyRouteRecord(route));
  const atIso = new Date(atMs).toISOString();
  if (status === 'succeeded') {
    const prevSuccess = rec.lastSuccessAt ? Date.parse(rec.lastSuccessAt) : 0;
    const prevFailure = rec.lastFailureAt ? Date.parse(rec.lastFailureAt) : 0;
    if (atMs >= Math.max(prevSuccess, prevFailure)) {
      rec.consecutiveFailures = 0;
      rec.cooldownUntil = null;
      rec.lastFailureCode = null;
      rec.lastSuccessAt = atIso;
      if (Number.isSafeInteger(latencyMs) && latencyMs >= 0) rec.lastLatencyMs = latencyMs;
      rec.lastSource = source;
      return true;
    }
    return false;
  }
  if (status === 'failed') {
    const code = KNOWN_CODES.has(failureCode) ? failureCode : 'DSH_UNKNOWN';
    if (code === 'DSH_ABORTED') return false;
    const prevSuccess = rec.lastSuccessAt ? Date.parse(rec.lastSuccessAt) : 0;
    if (atMs < prevSuccess) return false;
    const prevFailure = rec.lastFailureAt ? Date.parse(rec.lastFailureAt) : 0;
    rec.consecutiveFailures = (rec.consecutiveFailures || 0) + 1;
    if (atMs >= prevFailure) {
      rec.lastFailureAt = atIso;
      rec.lastFailureCode = code;
      rec.lastSource = source;
    }
    const cdMs = computeCooldownMs(code, rec.consecutiveFailures);
    const cdUntil = Math.max(rec.cooldownUntil ? Date.parse(rec.cooldownUntil) : 0, atMs + cdMs);
    rec.cooldownUntil = new Date(cdUntil).toISOString();
    return true;
  }
  return false;
}

function ingestReceipts(ledger, opts = {}) {
  const reqDir = defaultRequestsDir(opts);
  if (!fs.existsSync(reqDir)) return 0;
  const seen = new Set(ledger.ingestedRequests);
  const events = [];
  for (const entry of fs.readdirSync(reqDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const resFile = path.join(reqDir, entry.name, 'result.json');
    const intentFile = path.join(reqDir, entry.name, 'intent.json');
    const st = fs.lstatSync(resFile, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 16384) continue;
    try {
      const result = JSON.parse(fs.readFileSync(resFile, 'utf8'));
      const reqId = typeof result.requestId === 'string' ? result.requestId : entry.name;
      if (seen.has(reqId)) continue;
      if (!Object.hasOwn(ROUTES, result.route)) continue;
      if (!['succeeded', 'failed'].includes(result.status)) continue;
      const finishedMs = Math.round(st.mtimeMs);
      let latencyMs = null;
      const ist = fs.lstatSync(intentFile, { throwIfNoEntry: false });
      if (ist && ist.isFile() && !ist.isSymbolicLink() && ist.size <= 16384) {
        try {
          const intent = JSON.parse(fs.readFileSync(intentFile, 'utf8'));
          const startMs = Date.parse(intent.at);
          if (Number.isFinite(startMs) && finishedMs >= startMs && finishedMs - startMs <= 300000) {
            latencyMs = finishedMs - startMs;
          }
        } catch {}
      }
      events.push({
        reqId,
        route: result.route,
        status: result.status,
        failureCode: result.failureCode || null,
        atMs: finishedMs,
        latencyMs,
        source: 'receipt:' + reqId.slice(0, 8)
      });
    } catch {}
  }
  events.sort((a, b) => a.atMs - b.atMs);
  let ingested = 0;
  for (const ev of events) {
    applyOutcome(ledger, ev);
    ledger.ingestedRequests.push(ev.reqId);
    seen.add(ev.reqId);
    ingested++;
  }
  return ingested;
}

function classifyRoute(routeId, rec, staticRes, { now = Date.now(), freshWindowMs = FRESH_WINDOW_MS } = {}) {
  const r = ROUTES[routeId];
  const baseFields = {
    route: routeId,
    provider: r.provider || null,
    carrier: carrierFor(r),
    antiProbe: Boolean(r.antiProbe),
    unlimited: Boolean(r.unlimited),
    tier: r.tier || 3,
    model: staticRes.ok ? staticRes.model : r.model,
    api: staticRes.ok ? staticRes.api : apiFor(r)
  };
  if (!staticRes.ok) {
    return {
      ...baseFields,
      state: 'UNCONFIGURED',
      eligible: false,
      needsProbe: false,
      reasonCode: staticRes.reasonCode,
      cooldownRemainingSec: 0,
      lastSuccessAt: rec.lastSuccessAt,
      lastFailureAt: rec.lastFailureAt,
      lastFailureCode: rec.lastFailureCode,
      consecutiveFailures: rec.consecutiveFailures,
      lastLatencyMs: rec.lastLatencyMs,
      endpointHash: null
    };
  }
  const cdUntilMs = rec.cooldownUntil ? Date.parse(rec.cooldownUntil) : 0;
  if (rec.consecutiveFailures > 0 && cdUntilMs > now) {
    return {
      ...baseFields,
      state: 'OPEN',
      eligible: false,
      needsProbe: false,
      reasonCode: rec.lastFailureCode || 'DSH_UNKNOWN',
      cooldownRemainingSec: Math.ceil((cdUntilMs - now) / 1000),
      lastSuccessAt: rec.lastSuccessAt,
      lastFailureAt: rec.lastFailureAt,
      lastFailureCode: rec.lastFailureCode,
      consecutiveFailures: rec.consecutiveFailures,
      lastLatencyMs: rec.lastLatencyMs,
      endpointHash: staticRes.endpointHash
    };
  }
  if (rec.consecutiveFailures > 0 && cdUntilMs <= now) {
    return {
      ...baseFields,
      state: 'HALF_OPEN',
      eligible: true,
      needsProbe: true,
      reasonCode: 'COOLDOWN_ELAPSED',
      cooldownRemainingSec: 0,
      lastSuccessAt: rec.lastSuccessAt,
      lastFailureAt: rec.lastFailureAt,
      lastFailureCode: rec.lastFailureCode,
      consecutiveFailures: rec.consecutiveFailures,
      lastLatencyMs: rec.lastLatencyMs,
      endpointHash: staticRes.endpointHash
    };
  }
  const lastOkMs = rec.lastSuccessAt ? Date.parse(rec.lastSuccessAt) : 0;
  if (lastOkMs > 0 && now - lastOkMs <= freshWindowMs) {
    return {
      ...baseFields,
      state: 'HEALTHY',
      eligible: true,
      needsProbe: false,
      reasonCode: 'VERIFIED_FRESH',
      cooldownRemainingSec: 0,
      lastSuccessAt: rec.lastSuccessAt,
      lastFailureAt: rec.lastFailureAt,
      lastFailureCode: null,
      consecutiveFailures: 0,
      lastLatencyMs: rec.lastLatencyMs,
      endpointHash: staticRes.endpointHash
    };
  }
  return {
    ...baseFields,
    state: 'UNKNOWN',
    eligible: true,
    needsProbe: true,
    reasonCode: lastOkMs > 0 ? 'VERIFIED_STALE' : 'NEVER_VERIFIED',
    cooldownRemainingSec: 0,
    lastSuccessAt: rec.lastSuccessAt,
    lastFailureAt: rec.lastFailureAt,
    lastFailureCode: rec.lastFailureCode,
    consecutiveFailures: 0,
    lastLatencyMs: rec.lastLatencyMs,
    endpointHash: staticRes.endpointHash
  };
}

function rankCandidates(ledger, opts = {}) {
  const now = opts.now ?? Date.now();
  const freshWindowMs = opts.freshWindowMs ?? FRESH_WINDOW_MS;
  const preferred = opts.preferredRoute && Object.hasOwn(ROUTES, opts.preferredRoute) ? opts.preferredRoute : null;
  const order = preferred ? [preferred, ...DEFAULT_ORDER.filter(r => r !== preferred)] : [...DEFAULT_ORDER];
  const staticChecker = opts.staticCheck || (id => staticCheckRoute(id, opts));
  const stateRank = { HEALTHY: 0, UNKNOWN: 1, HALF_OPEN: 2, OPEN: 3, UNCONFIGURED: 4 };
  const items = order.map((id, idx) => {
    const c = classifyRoute(id, ledger.routes[id] || emptyRouteRecord(id), staticChecker(id), { now, freshWindowMs });
    return { ...c, _orderIdx: idx };
  });
  items.sort((a, b) => {
    if (stateRank[a.state] !== stateRank[b.state]) return stateRank[a.state] - stateRank[b.state];
    if (a.state === 'HEALTHY') {
      if (preferred && a.route === preferred) return -1;
      if (preferred && b.route === preferred) return 1;
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.unlimited && b.unlimited) {
        const ta = a.lastSuccessAt ? Date.parse(a.lastSuccessAt) : 0;
        const tb = b.lastSuccessAt ? Date.parse(b.lastSuccessAt) : 0;
        if (ta !== tb) return ta - tb;
      }
      return a._orderIdx - b._orderIdx;
    }
    if (a.state === 'UNKNOWN') {
      if (preferred && a.route === preferred) return -1;
      if (preferred && b.route === preferred) return 1;
      if (a.tier !== b.tier) return a.tier - b.tier;
      const ha = a.lastSuccessAt ? 1 : 0;
      const hb = b.lastSuccessAt ? 1 : 0;
      if (ha !== hb) return hb - ha;
    }
    if (a.state === 'HALF_OPEN') {
      if (preferred && a.route === preferred) return -1;
      if (preferred && b.route === preferred) return 1;
      if (a.tier !== b.tier) return a.tier - b.tier;
    }
    return a._orderIdx - b._orderIdx;
  });
  return items.map(({ _orderIdx, ...rest }) => rest);
}

function defaultProbeTls(routeId, opts = {}) {
  const mat = resolveMaterialInternal(routeId, opts);
  if (!mat.ok) return Promise.resolve({ ok: false, failureCode: 'DSH_PREFLIGHT', latencyMs: 0 });
  const timeoutMs = opts.tlsTimeoutMs ?? 4000;
  const start = Date.now();
  return new Promise(resolve => {
    let done = false;
    const finish = (ok, failureCode = null) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve({ ok, failureCode, latencyMs: Date.now() - start });
    };
    const sock = tls.connect({
      host: mat._hostname,
      port: mat._port,
      servername: mat._hostname,
      rejectUnauthorized: true
    }, () => {
      if (sock.authorized) finish(true, null);
      else finish(false, 'DSH_NETWORK_UNKNOWN');
    });
    sock.setTimeout(timeoutMs, () => finish(false, 'DSH_TIMEOUT'));
    sock.once('error', () => finish(false, 'DSH_NETWORK_UNKNOWN'));
  });
}

async function defaultProbeDsh(routeId, opts = {}) {
  const mat = resolveMaterialInternal(routeId, opts);
  if (!mat.ok) return { ok: false, failureCode: 'DSH_PREFLIGHT', latencyMs: 0 };
  const start = Date.now();
  try {
    if (mat.carrier === 'codex-cli') {
      const carrierPath = opts.codexCarrierPath || path.join(__dirname, 'codex-relay-carrier.cjs');
      const { runCodexRelay } = require(carrierPath);
      await runCodexRelay({
        endpoint: mat._endpoint,
        key: mat._key,
        model: mat.model,
        prompt: 'TeamStudio 连通性预检（无私人数据）：仅回复 OK。',
        responses: mat.responses,
        timeoutMs: opts.probeTimeoutMs ?? 60000
      });
    } else {
      const harnessPath = opts.dshHarnessPath || path.join(__dirname, 'dsh-harness.cjs');
      const { runDsh } = require(harnessPath);
      await runDsh({
        endpoint: mat._endpoint,
        key: mat._key,
        model: mat.model,
        prompt: 'TeamStudio 连通性预检（无私人数据）：仅回复 OK。',
        responses: mat.responses,
        timeoutMs: opts.probeTimeoutMs ?? 25000
      });
    }
    return { ok: true, failureCode: null, latencyMs: Date.now() - start };
  } catch (e) {
    return { ok: false, failureCode: e?.dshCode || 'DSH_UNKNOWN', latencyMs: Date.now() - start };
  }
}

async function selectRoute(opts = {}) {
  const now = opts.now ?? Date.now();
  const persist = opts.persist !== false;
  const ledger = loadLedger(opts);
  const ingested = ingestReceipts(ledger, opts);
  let dirty = ingested > 0;
  const candidates = rankCandidates(ledger, { ...opts, now });
  const tlsProbe = opts.probeTls || (id => defaultProbeTls(id, opts));
  const dshProbe = opts.probeDsh || (id => defaultProbeDsh(id, opts));
  const probesRun = [];
  const deadEndpointHashes = new Set();
  const antiProbeHostFailure = new Map();
  const preferred = opts.preferredRoute && Object.hasOwn(ROUTES, opts.preferredRoute) ? opts.preferredRoute : null;
  const bestHealthy = candidates.find(c => c.state === 'HEALTHY') || null;
  const outranksHealthy = (cand, healthy) => {
    if (!healthy) return true;
    if (preferred && healthy.route === preferred) return false;
    if (preferred && cand.route === preferred) return true;
    return cand.tier < healthy.tier;
  };
  const isAntiProbe = cand => Boolean(cand.antiProbe || cand.carrier === 'codex-cli');
  // Honor pre-existing OPEN siblings on anti-probe hosts so a second sweep never probes sibling keys during cooldown.
  for (const cand of candidates) {
    if (cand.state === 'OPEN' && isAntiProbe(cand) && cand.endpointHash && !antiProbeHostFailure.has(cand.endpointHash)) {
      antiProbeHostFailure.set(cand.endpointHash, cand.lastFailureCode || 'DSH_HTTP_STATUS');
    }
  }

  const probeCandidate = async cand => {
    if (cand.endpointHash && deadEndpointHashes.has(cand.endpointHash)) {
      applyOutcome(ledger, { route: cand.route, status: 'failed', failureCode: 'DSH_NETWORK_UNKNOWN', atMs: now, source: 'tls-shared-host' });
      dirty = true;
      return null;
    }
    if (isAntiProbe(cand) && cand.endpointHash && antiProbeHostFailure.has(cand.endpointHash)) {
      applyOutcome(ledger, { route: cand.route, status: 'failed', failureCode: antiProbeHostFailure.get(cand.endpointHash), atMs: now, source: 'anti-probe-shared-host' });
      dirty = true;
      return null;
    }
    const t = await tlsProbe(cand.route);
    probesRun.push({ route: cand.route, kind: 'tls', ok: t.ok, failureCode: t.failureCode, latencyMs: t.latencyMs });
    if (!t.ok) {
      if (cand.endpointHash && ['DSH_NETWORK_UNKNOWN', 'DSH_TIMEOUT'].includes(t.failureCode)) {
        deadEndpointHashes.add(cand.endpointHash);
      }
      if (isAntiProbe(cand) && cand.endpointHash) {
        antiProbeHostFailure.set(cand.endpointHash, t.failureCode || 'DSH_NETWORK_UNKNOWN');
      }
      applyOutcome(ledger, { route: cand.route, status: 'failed', failureCode: t.failureCode, atMs: now, source: 'tls-preflight' });
      dirty = true;
      return null;
    }
    const d = await dshProbe(cand.route);
    probesRun.push({ route: cand.route, kind: cand.carrier === 'codex-cli' ? 'codex-cli' : 'dsh', ok: d.ok, failureCode: d.failureCode, latencyMs: d.latencyMs });
    if (d.ok) {
      applyOutcome(ledger, { route: cand.route, status: 'succeeded', atMs: now, latencyMs: d.latencyMs, source: cand.carrier === 'codex-cli' ? 'codex-preflight' : 'dsh-preflight' });
      dirty = true;
      if (persist) saveLedger(ledger, { ...opts, now });
      return {
        ok: true,
        route: cand.route,
        provider: cand.provider,
        carrier: cand.carrier,
        tier: cand.tier,
        model: cand.model,
        api: cand.api,
        reason: 'probed_healthy',
        switchedFromPreferred: Boolean(opts.preferredRoute && opts.preferredRoute !== cand.route),
        probesRun,
        candidates: rankCandidates(ledger, { ...opts, now })
      };
    }
    if (isAntiProbe(cand) && cand.endpointHash) {
      antiProbeHostFailure.set(cand.endpointHash, d.failureCode || 'DSH_HTTP_STATUS');
    }
    applyOutcome(ledger, { route: cand.route, status: 'failed', failureCode: d.failureCode, atMs: now, source: cand.carrier === 'codex-cli' ? 'codex-preflight' : 'dsh-preflight' });
    dirty = true;
    return null;
  };

  // When allowProbe is true and a higher-priority (or preferred) HALF_OPEN route's cooldown
  // has elapsed (or an explicitly preferred UNKNOWN route is requested), probe it before settling.
  if (opts.allowProbe && bestHealthy) {
    for (const cand of candidates.filter(c =>
      (c.state === 'HALF_OPEN' || (preferred && c.route === preferred && c.state === 'UNKNOWN')) &&
      outranksHealthy(c, bestHealthy)
    )) {
      const hit = await probeCandidate(cand);
      if (hit) return hit;
    }
  }

  for (const cand of candidates.filter(c => c.state === 'HEALTHY')) {
    if (opts.allowTlsCheck) {
      if (cand.endpointHash && deadEndpointHashes.has(cand.endpointHash)) {
        applyOutcome(ledger, { route: cand.route, status: 'failed', failureCode: 'DSH_NETWORK_UNKNOWN', atMs: now, source: 'tls-shared-host' });
        dirty = true;
        continue;
      }
      const t = await tlsProbe(cand.route);
      probesRun.push({ route: cand.route, kind: 'tls', ok: t.ok, failureCode: t.failureCode, latencyMs: t.latencyMs });
      if (!t.ok) {
        if (cand.endpointHash && ['DSH_NETWORK_UNKNOWN', 'DSH_TIMEOUT'].includes(t.failureCode)) {
          deadEndpointHashes.add(cand.endpointHash);
        }
        applyOutcome(ledger, { route: cand.route, status: 'failed', failureCode: t.failureCode, atMs: now, source: 'tls-preflight' });
        dirty = true;
        continue;
      }
    }
    if (dirty && persist) saveLedger(ledger, { ...opts, now });
    return {
      ok: true,
      route: cand.route,
      provider: cand.provider,
      carrier: cand.carrier,
      tier: cand.tier,
      model: cand.model,
      api: cand.api,
      reason: opts.allowTlsCheck ? 'healthy_tls_verified' : 'healthy_cached',
      switchedFromPreferred: Boolean(opts.preferredRoute && opts.preferredRoute !== cand.route),
      probesRun,
      candidates: rankCandidates(ledger, { ...opts, now })
    };
  }

  if (opts.allowProbe) {
    for (const cand of candidates.filter(c => c.state === 'UNKNOWN' || c.state === 'HALF_OPEN')) {
      const hit = await probeCandidate(cand);
      if (hit) return hit;
    }
  }

  if (dirty && persist) saveLedger(ledger, { ...opts, now });
  const finalCandidates = rankCandidates(ledger, { ...opts, now });
  const hasUnprobed = finalCandidates.some(c => c.state === 'UNKNOWN' || c.state === 'HALF_OPEN');
  return {
    ok: false,
    code: hasUnprobed && !opts.allowProbe ? 'PROBE_REQUIRED' : 'NO_HEALTHY_RELAY',
    message: hasUnprobed && !opts.allowProbe
      ? '当前无已验证健康的中转站；存在待预检通道，请加 --allow-probe 预检后再派活，禁止盲派空转通道。'
      : '当前所有中转站均处于熔断冷却或配置不可用状态，已阻止派活，避免空转。',
    probesRun,
    candidates: finalCandidates
  };
}

function getStatus(opts = {}) {
  const now = opts.now ?? Date.now();
  const ledger = loadLedger(opts);
  const ingested = ingestReceipts(ledger, opts);
  if (ingested > 0 && opts.persist) saveLedger(ledger, { ...opts, now });
  const candidates = rankCandidates(ledger, { ...opts, now });
  const recommended = candidates.find(c => c.state === 'HEALTHY') || null;
  return {
    at: new Date(now).toISOString(),
    freshWindowSec: Math.round((opts.freshWindowMs ?? FRESH_WINDOW_MS) / 1000),
    ingestedReceipts: ingested,
    totalRoutes: candidates.length,
    configuredRoutes: candidates.filter(c => c.state !== 'UNCONFIGURED').length,
    recommendedRoute: recommended ? recommended.route : null,
    recommendedModel: recommended ? recommended.model : null,
    candidates
  };
}

function recordDispatchOutcome({ route, status, failureCode = null, latencyMs = null, requestId = null }, opts = {}) {
  const now = opts.now ?? Date.now();
  const ledger = loadLedger(opts);
  ingestReceipts(ledger, opts);
  if (requestId && !ledger.ingestedRequests.includes(requestId)) {
    applyOutcome(ledger, {
      route,
      status,
      failureCode,
      atMs: now,
      latencyMs,
      source: 'dispatch:' + String(requestId).slice(0, 8)
    });
    ledger.ingestedRequests.push(requestId);
  } else if (!requestId) {
    applyOutcome(ledger, { route, status, failureCode, atMs: now, latencyMs, source: 'dispatch' });
  }
  if (opts.persist !== false) saveLedger(ledger, { ...opts, now });
  return ledger;
}

function pickUnlimitedRoute(candidates, { model = null, tried = new Set() } = {}) {
  const openAntiProbeHosts = new Set();
  for (const c of candidates) {
    if (c.state === 'OPEN' && (c.antiProbe || c.carrier === 'codex-cli') && c.endpointHash) {
      openAntiProbeHosts.add(c.endpointHash);
    }
  }
  const pool = candidates.filter(c =>
    c.unlimited &&
    c.state !== 'UNCONFIGURED' &&
    c.state !== 'OPEN' &&
    !tried.has(c.route) &&
    (!model || c.model === model) &&
    !(c.endpointHash && openAntiProbeHosts.has(c.endpointHash))
  );
  if (!pool.length) return null;
  const anyUnlimitedHealthy = pool.some(c => c.state === 'HEALTHY');
  const anyOtherHealthy = candidates.some(c =>
    !c.unlimited && c.state === 'HEALTHY' && !tried.has(c.route) && (!model || c.model === model)
  );
  if (!anyUnlimitedHealthy && anyOtherHealthy) return null;
  pool.sort((a, b) => {
    const ta = a.lastSuccessAt ? Date.parse(a.lastSuccessAt) : 0;
    const tb = b.lastSuccessAt ? Date.parse(b.lastSuccessAt) : 0;
    if (ta !== tb) return ta - tb;
    return DEFAULT_ORDER.indexOf(a.route) - DEFAULT_ORDER.indexOf(b.route);
  });
  return pool[0].route;
}

module.exports = {
  ROUTES,
  DEFAULT_ORDER,
  FRESH_WINDOW_MS,
  COOLDOWN_POLICY,
  parseCordisProviders,
  parseDshCredentialRefs,
  resolveMaterialInternal,
  staticCheckRoute,
  loadLedger,
  saveLedger,
  ingestReceipts,
  applyOutcome,
  classifyRoute,
  rankCandidates,
  pickUnlimitedRoute,
  selectRoute,
  getStatus,
  recordDispatchOutcome
};
