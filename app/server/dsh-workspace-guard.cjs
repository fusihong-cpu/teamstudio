'use strict';
// Loaded in a disposable workspace-write DSH process before provider modules import.
// Locks network egress strictly to the single authorized relay endpoint & model,
// blocks credential reflection (DSH_REDACTED) and HTTP redirects, while permitting
// bounded multi-turn tool calls inside the authorized workspace-write sandbox.
const fs = require('node:fs');
const path = require('node:path');

const target = process.env.TS_DSH_URL;
const model = process.env.TS_DSH_MODEL;
const key = process.env.TEAMSTUDIO_DSH_KEY;
const metaDir = process.env.TS_DSH_META_DIR;
const maxCalls = process.env.TS_DSH_MAX_CALLS ? Number(process.env.TS_DSH_MAX_CALLS) : 40;
const maxBody = process.env.TS_DSH_MAX_BODY ? Number(process.env.TS_DSH_MAX_BODY) : 2 * 1024 * 1024;
const host = new URL(target).hostname.toLowerCase();

if (!target || !model || !key || !metaDir || !path.isAbsolute(metaDir) ||
    !Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > 64 ||
    !Number.isInteger(maxBody) || maxBody < 4096 || maxBody > 8 * 1024 * 1024) {
  throw Error('DSH workspace boundary rejected');
}

let failure = 'DSH_PREFLIGHT';
let attempts = 0;
let httpStatus = null;
let framesSeen = 0;
let calls = 0;
const usageTotals = { input_tokens: 0, output_tokens: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

const check = (v, code) => { if (!v) reject(code); };
function reject(code) { if (code) failure = code; throw Error('DSH workspace boundary rejected'); }

const diagPath = path.join(metaDir, 'diagnostic.ndjson');
const proofPath = path.join(metaDir, 'proof.json');
const fd = fs.openSync(diagPath, 'wx', 0o600);
function checkpoint(code) {
  fs.writeSync(fd, JSON.stringify({ code, attempts: Math.min(9, attempts), httpStatus, frames: Math.min(65535, framesSeen) }) + '\n');
  fs.fsyncSync(fd);
}
checkpoint('DSH_EXIT');
process.once('exit', () => { try { fs.closeSync(fd); } catch {} });

function writeProof() {
  const tmp = path.join(metaDir, `proof.${calls}.tmp`);
  const usage = Object.fromEntries(Object.entries(usageTotals).filter(([, v]) => v > 0));
  fs.writeFileSync(tmp, JSON.stringify({ ok: true, calls, model, usage }), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, proofPath);
}

function accumulateUsage(rawText) {
  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    framesSeen++;
    let row;
    try { row = JSON.parse(payload); } catch { continue; }
    const m = row?.response?.model ?? row?.model;
    if (m != null && m !== model) reject('DSH_MODEL_MISMATCH');
    const u = row?.response?.usage ?? row?.usage;
    if (u && typeof u === 'object') {
      for (const field of Object.keys(usageTotals)) {
        if (Number.isSafeInteger(u[field]) && u[field] >= 0) usageTotals[field] += u[field];
      }
    }
  }
}

const fetchImpl = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (++calls > maxCalls) reject('DSH_OUTPUT_INVALID');
  try {
    checkpoint('DSH_PREFLIGHT');
    const req = new Request(input, init);
    check(req.url === target && req.method === 'POST' && req.headers.get('authorization') === 'Bearer ' + key, 'DSH_PREFLIGHT');
    const body = await req.clone().text();
    check(body.length <= maxBody && !body.includes(key), 'DSH_REDACTED');
    const parsed = JSON.parse(body);
    check(parsed && parsed.model === model && parsed.store !== true, 'DSH_PREFLIGHT');
    attempts++;
    failure = 'DSH_NETWORK_UNKNOWN';
    checkpoint(failure);
    const res = await fetchImpl(req, { redirect: 'manual' });
    httpStatus = res.status;
    if (!res.ok) {
      failure = 'DSH_HTTP_STATUS';
      try { await res.body?.cancel(); } catch {}
      reject('DSH_HTTP_STATUS');
    }
    failure = 'DSH_SSE_INCOMPLETE';
    checkpoint(failure);
    check(res.body, 'DSH_SSE_INVALID');
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      check(size <= 8 * 1024 * 1024, 'DSH_SSE_INVALID');
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    check(!decoded.includes(key) && !decoded.toLowerCase().includes(host), 'DSH_REDACTED');
    accumulateUsage(decoded);
    failure = 'DSH_EXIT';
    checkpoint(failure);
    writeProof();
    const contentType = res.headers.get('content-type') || 'text/event-stream';
    return new Response(raw, { status: res.status, headers: { 'content-type': contentType } });
  } catch {
    try { checkpoint(failure); } catch {}
    throw Error('DSH workspace boundary rejected');
  }
};
