'use strict';
// Loopback RPC host for C2 UI & relay-request capture tests.
// Delegates studio load/save/list to unmodified app/server/index.js in an isolated temp root,
// while intercepting run_* / workflow_dispatch so no external executor or account is ever invoked.
const http = require('node:http');
const fs = require('node:fs');
const p = require('node:path');
const { randomBytes } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');

function argVal(flag) {
  const i = process.argv.indexOf(flag);
  if (i < 0 || i + 1 >= process.argv.length) throw new Error('Missing flag ' + flag);
  return process.argv[i + 1];
}

const isoRoot = p.resolve(argVal('--root'));
const logFile = p.resolve(argVal('--log'));
const seedIdx = process.argv.indexOf('--seed');
const seedFile = seedIdx >= 0 ? p.resolve(process.argv[seedIdx + 1]) : null;

for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'STUDIO_STORAGE_ROOT']) {
  process.env[k] = isoRoot;
}
fs.mkdirSync(p.dirname(logFile), { recursive: true });

const serverIndex = require('../app/server/index.js');
const studioHtmlRaw = fs.readFileSync(p.join(__dirname, '../app/server/studio.html'), 'utf8');
const nonce = randomBytes(32).toString('hex');
const headed = /<head\b/i.test(studioHtmlRaw) ? studioHtmlRaw : studioHtmlRaw.replace(/<html\b[^>]*>/i, '$&<head>');
const htmlDoc = headed
  .replace(/connect-src\s+'none'/gi, "connect-src 'self'")
  .replace(/<head\b[^>]*>/i, tag => tag + '<script>window.__studioNonce="' + nonce + '";</script>');

const ctrl = { saveDelayMs: 0, failNextSave: false, staleListTeams: false, interceptDelayMs: 0 };

function logEvent(entry) {
  fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
}

async function init() {
  if (seedFile) {
    const seedData = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const res = await serverIndex.call({ name: 'save_studio', arguments: { revision: 0, data: seedData } }, true);
    if (res?.isError) throw new Error('Seed save_studio failed: ' + JSON.stringify(res));
    logEvent({ op: 'seed_save', request: { revision: 0, data: seedData }, response: res });
  }

  const srv = http.createServer((req, res) => {
    const reply = (code, ctype, body) => {
      res.writeHead(code, {
        'Content-Type': ctype,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      });
      res.end(body);
    };

    if (req.method === 'GET' && req.url === '/studio') {
      return reply(200, 'text/html; charset=utf-8', htmlDoc);
    }

    if (req.headers['x-studio-nonce'] !== nonce) {
      return reply(403, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: 'bad nonce' }] }));
    }

    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (req.method === 'POST' && req.url === '/__control') {
          if (typeof body.saveDelayMs === 'number') ctrl.saveDelayMs = body.saveDelayMs;
          if (typeof body.failNextSave === 'boolean') ctrl.failNextSave = body.failNextSave;
          if (typeof body.staleListTeams === 'boolean') ctrl.staleListTeams = body.staleListTeams;
          if (typeof body.interceptDelayMs === 'number') ctrl.interceptDelayMs = body.interceptDelayMs;
          if (body.reset === true) {
            ctrl.saveDelayMs = 0;
            ctrl.failNextSave = false;
            ctrl.staleListTeams = false;
            ctrl.interceptDelayMs = 0;
          }
          return reply(200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, ctrl }));
        }

        if (req.method === 'POST' && req.url === '/rpc') {
          const { name, arguments: args = {} } = body;
          if (typeof name !== 'string') {
            return reply(400, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: 'bad op' }] }));
          }
          if (name.startsWith('run_') || name === 'workflow_dispatch' || name === 'workflow_trial') {
            if (ctrl.interceptDelayMs > 0) await pause(ctrl.interceptDelayMs);
            const err = {
              isError: true,
              content: [{ type: 'text', text: '隔离测试已截停：已捕获 ' + name + ' 请求，未转发至真实执行器。' }]
            };
            logEvent({ op: name, intercepted: true, request: args, response: err });
            return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
          }
          if (name === 'save_studio') {
            if (ctrl.saveDelayMs > 0) await pause(ctrl.saveDelayMs);
            if (ctrl.failNextSave) {
              ctrl.failNextSave = false;
              const err = { isError: true, content: [{ type: 'text', text: '模拟保存拒绝：用于验证未保存拦截保护。' }] };
              logEvent({ op: 'save_studio', simulatedError: true, request: args, response: err });
              return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
            }
          }
          let out = await serverIndex.call({ name, arguments: args }, true);
          if (name === 'list_teams' && ctrl.staleListTeams && out?.structuredContent) {
            const stale = structuredClone(out.structuredContent);
            stale.revision = Math.max(0, (stale.revision || 1) - 1);
            if (stale.teams) {
              for (const t of stale.teams) {
                for (const s of t.stages || []) {
                  for (const r of s.roles || []) delete r.artifactSpec;
                }
              }
            }
            out = { ...out, structuredContent: stale };
          }
          if (['save_studio', 'load_studio', 'list_teams'].includes(name)) {
            logEvent({ op: name, request: args, response: out });
          }
          return reply(200, 'application/json; charset=utf-8', JSON.stringify(out));
        }

        return reply(404, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: 'not found' }] }));
      } catch (e) {
        return reply(500, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: e.message }] }));
      }
    });
  });

  srv.listen(0, '127.0.0.1', () => {
    const port = srv.address().port;
    process.stdout.write(`READY ${port} ${nonce}\n`);
  });

  const close = () => srv.close(() => process.exit(0));
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}

init().catch(e => {
  console.error(e.stack || e);
  process.exit(1);
});
