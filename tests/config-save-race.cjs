'use strict';
// Offline test verifying index.js save_studio uses studio-lock.replaceSynced
// to survive transient Windows EPERM rename locks without losing or corrupting config.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const p = require('node:path');
const os = require('node:os');

const temp = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(p.join(temp, 'ts-save-race-'));
for (const k of ['LOCALAPPDATA', 'USERPROFILE', 'APPDATA', 'HOME', 'STUDIO_STORAGE_ROOT']) process.env[k] = root;

const checks = [];
const ok = (name, cond) => { assert.ok(cond, name); checks.push(name); };

async function main() {
  const base = p.join(root, 'TeamStudioLocal');
  fs.mkdirSync(base, { recursive: true });
  const target = p.join(base, 'studio-v41.json');

  // Inject transient EPERM on renameSync to target for first 2 attempts per save
  const origRename = fs.renameSync;
  let injected = 0, callMod = 0;
  fs.renameSync = function patchedRename(src, dst) {
    if (p.resolve(dst) === p.resolve(target)) {
      callMod++;
      if (callMod % 3 !== 0) {
        injected++;
        const e = Error('EPERM: operation not permitted, rename');
        e.code = 'EPERM';
        throw e;
      }
    }
    return origRename.call(this, src, dst);
  };

  const app = require('../app/server/index');
  let rev = 0;
  for (let i = 0; i < 8; i++) {
    const res = await app.call({
      name: 'save_studio',
      arguments: {
        revision: rev,
        data: { version: 1, teams: [{ id: 't1', name: '队 ' + i, goal: 'g', stages: [] }], nodes: [], active: 't1' }
      }
    }, true);
    assert.ok(!res.isError, res.content?.[0]?.text);
    rev = res.structuredContent.revision;
  }
  fs.renameSync = origRename;

  ok('all 8 save_studio calls succeeded despite transient EPERM', rev === 8 && injected >= 10);
  const final = app.readStudio();
  ok('final studio-v41.json readback matches revision 8', final.revision === 8 && final.data.teams[0].name === '队 7');
  ok('no orphaned temp files remain in TeamStudioLocal', fs.readdirSync(base).every(f => !f.endsWith('.tmp') && f !== 'studio.lock'));

  const report = { passed: checks.length, checks, injectedEperm: injected, external: 0 };
  fs.writeFileSync(p.join(__dirname, '../evidence/config-save-race.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('PASS', checks.length, 'config-save-race checks');
}

main().catch(e => { console.error(e.stack); process.exitCode = 1; }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
