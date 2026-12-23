'use strict';
// Cross-platform offline CI runner (Windows, macOS, Linux).
// Verifies self-contained UI bundle, isolated empty-store MCP stdio handshake,
// local panel loopback startup, and core offline test suites. Zero live network/model calls.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(root, 'evidence'), { recursive: true });

function runCmd(args, label) {
  const t0 = Date.now();
  const r = cp.spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 90000,
    env: { ...process.env, NO_PROXY: '127.0.0.1,localhost' }
  });
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status !== 0) {
    console.error(`[FAIL ${dt}s] ${label}`);
    console.error((r.stderr || r.stdout || '').slice(-800));
    process.exit(1);
  }
  const line = (r.stdout || '').trim().split(/\r?\n/).pop() || 'OK';
  console.log(`[PASS ${dt}s] ${label} :: ${line.slice(0, 100)}`);
}

async function mcpSmoke() {
  const t0 = Date.now();
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ts-ci-mcp-'));
  try {
    const env = { ...process.env, STUDIO_STORAGE_ROOT: tmp, LOCALAPPDATA: tmp, USERPROFILE: tmp };
    const srv = cp.spawn(process.execPath, [path.join(root, 'app', 'server', 'index.js')], {
      env, stdio: ['pipe', 'pipe', 'pipe']
    });
    const msgs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'ci-smoke', version: '1.0' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_teams', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'connection_summary', arguments: {} } },
    ];
    let buf = '';
    const replies = new Map();
    const done = new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.stdout.on('data', chunk => {
        buf += chunk.toString('utf8');
        for (let idx; (idx = buf.indexOf('\n')) >= 0; ) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const obj = JSON.parse(line);
          replies.set(obj.id, obj);
          if (replies.size === msgs.length) srv.stdin.end();
        }
      });
      srv.once('close', code => resolve(code));
    });
    for (const m of msgs) srv.stdin.write(JSON.stringify(m) + '\n');
    const code = await done;
    assert.equal(code, 0);
    assert.equal(replies.get(1)?.result?.serverInfo?.version, '4.2.12');
    assert.equal((replies.get(2)?.result?.tools || []).length, 11);
    const teams = JSON.parse(replies.get(3)?.result?.content?.[0]?.text || '{}');
    assert.equal(Array.isArray(teams.teams) ? teams.teams.length : -1, 0);
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[PASS ${dt}s] mcp-stdio-smoke :: version=4.2.12 tools=11 savedTeams=0`);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

async function localPanelSmoke() {
  const t0 = Date.now();
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ts-ci-panel-'));
  let srv;
  try {
    const env = { ...process.env, STUDIO_STORAGE_ROOT: tmp, STUDIO_TEST_NO_OPEN: '1' };
    srv = cp.spawn(process.execPath, [path.join(root, 'app', 'server', 'local.js')], {
      env, stdio: ['pipe', 'pipe', 'pipe']
    });
    const url = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('local.js startup timeout')), 15000);
      srv.once('error', reject);
      srv.stdout.on('data', c => {
        out += c.toString('utf8');
        if (out.includes('\n')) {
          clearTimeout(timer);
          resolve(out.trim().split('\n')[0]);
        }
      });
    });
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/studio\/[a-f0-9]{64}$/);
    const res = await fetch(url);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('TeamStudio') && html.includes('window.__studioNonce'));
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[PASS ${dt}s] local-panel-smoke :: HTTP 200 (${Buffer.byteLength(html)} bytes)`);
  } finally {
    if (srv && srv.exitCode === null) try { srv.kill(); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

async function main() {
  console.log(`TeamStudio CI Runner | platform=${process.platform} | node=${process.version}`);
  runCmd(['build-view.cjs', '--verify'], 'build-view --verify');
  await mcpSmoke();
  await localPanelSmoke();

  const crossPlatformSuites = [
    'tests/planner.cjs',
    'tests/capability.cjs',
    'tests/first-run.cjs',
    'tests/ui-save.cjs',
    'tests/settings.cjs',
    'tests/quota.cjs',
    'tests/room-model.cjs',
    'tests/evidence-labels.cjs',
    'tests/historical-tsv.cjs',
    'tests/cloud-verdict-artifact.cjs',
    'tests/rc42-bot-engine.cjs',
    'tests/rc42-command-broker.cjs',
    'tests/rc43-relay-router.cjs',
    'tests/rc49-relay-write.cjs',
    'tests/relay-harness-only.cjs',
    'tests/drive-relay-auto.cjs',
    'tests/relay-timeout.cjs',
    'tests/ts-423-bfix.cjs',
    'tests/ts-423-bfix-r2.cjs',
  ];

  const windowsExtraSuites = [
    'tests/config-save-race.cjs',
    'tests/replace.cjs',
    'tests/templates.cjs',
    'tests/guard.cjs',
    'tests/dispatch.cjs',
    'tests/managed.cjs',
    'tests/ordinary-gates.cjs',
    'tests/role-resources.cjs',
    'tests/workflow-trial.cjs',
    'tests/project-guard.cjs',
    'tests/dot.cjs',
    'tests/rooms.cjs',
    'tests/room-panel.cjs',
    'tests/schedule.cjs',
    'tests/schedule-panel.cjs',
    'tests/settings-recovery.cjs',
    'tests/buddy-pipe.cjs',
    'tests/rc42-agy-parallel.cjs',
    'tests/rc48-platform-film-ops.cjs',
  ];

  const list = process.platform === 'win32'
    ? [...crossPlatformSuites, ...windowsExtraSuites]
    : crossPlatformSuites;

  for (const s of list) runCmd([s], s);
  console.log(`\nALL CI SUITES PASSED (${list.length + 3} checks on ${process.platform})`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
