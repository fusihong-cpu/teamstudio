'use strict';
// Offline regression suite for TeamStudio relay-router.cjs (generic open-source routes).
// Verifies cordis.patch.yml + .credentials.yaml parsing, health ledger persistence,
// circuit-breaker cooldowns, anti-probe shared-host protection, unlimited LRU rotation,
// and zero secret/hostname/email leakage. External calls = 0.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const router = require('../app/server/relay-router.cjs');

const tmpBase = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ts-router-oss-'));
const checks = [];
function ok(name, cond) {
  assert.ok(cond, 'FAILED: ' + name);
  checks.push(name);
}

function makeFixture(dirName, providers, credMap) {
  const prof = path.join(tmpBase, dirName);
  const dsh = path.join(prof, '.dsh');
  const patchDir = path.join(dsh, 'profiles', 'web');
  const store = path.join(tmpBase, dirName + '-store');
  fs.mkdirSync(patchDir, { recursive: true });
  fs.mkdirSync(path.join(store, 'TeamStudioLocal'), { recursive: true });

  const patchLines = ['- id: llm-pi-ai', '  config:', '    providers:'];
  for (const [name, api, baseURL, apiKeyEnv, models] of providers) {
    patchLines.push(`      ${name}:`);
    patchLines.push(`        api: ${api}`);
    patchLines.push(`        baseURL: ${baseURL}`);
    patchLines.push(`        apiKeyEnv: ${apiKeyEnv}`);
    patchLines.push('        models:');
    for (const m of models) patchLines.push(`          - id: ${m}`);
  }
  fs.writeFileSync(path.join(patchDir, 'cordis.patch.yml'), patchLines.join('\n') + '\n', 'utf8');

  const credLines = ['version: 1', 'refs:'];
  for (const [k, v] of Object.entries(credMap)) credLines.push(`  ${k}: "${v}"`);
  fs.writeFileSync(path.join(dsh, '.credentials.yaml'), credLines.join('\n') + '\n', 'utf8');

  return { userProfile: prof, dshHome: dsh, storageRoot: store };
}

async function main() {
  try {
    const synthKey = 'sk-synth-' + crypto.randomBytes(8).toString('hex');

    // 1. Default generic routes exist without private provider names
    assert.deepEqual(Object.keys(router.ROUTES), [
      'codex_pool_1', 'codex_pool_2',
      'primary_openai', 'secondary_openai', 'responses_openai', 'fallback_fast'
    ]);
    ok('generic built-in route catalog is clean and ordered', true);

    // 2. Parse cordis providers and credential refs accurately
    const f = makeFixture('basic', [
      ['relay-codex-1', 'openai-responses', 'https://pool.invalid/v1', 'KEY_POOL_1', ['gpt-5']],
      ['relay-codex-2', 'openai-responses', 'https://pool.invalid/v1', 'KEY_POOL_2', ['gpt-5']],
      ['relay-primary', 'openai-completions', 'https://primary.invalid/v1', 'KEY_PRI', ['gpt-5']],
      ['relay-secondary', 'openai-completions', 'https://secondary.invalid/v1', 'KEY_SEC', ['gpt-5-mini']],
      ['relay-responses', 'openai-responses', 'https://resp.invalid/v1', 'KEY_RESP', ['gpt-5']],
      ['relay-fallback', 'openai-completions', 'https://fallback.invalid/v1', 'KEY_FB', ['gpt-4.1-mini']]
    ], {
      KEY_POOL_1: synthKey + '_p1',
      KEY_POOL_2: synthKey + '_p2',
      KEY_PRI: synthKey + '_pri',
      KEY_SEC: synthKey + '_sec',
      KEY_RESP: synthKey + '_resp',
      KEY_FB: synthKey + '_fb'
    });

    for (const r of Object.keys(router.ROUTES)) {
      const check = router.staticCheckRoute(r, f);
      assert.equal(check.ok, true, 'static check failed for ' + r);
      assert.ok(check.endpointHash && !JSON.stringify(check).includes(synthKey));
      assert.ok(!JSON.stringify(check).includes('.invalid'));
    }
    ok('staticCheckRoute resolves all configured routes without leaking secrets or hostnames', true);

    // 3. Missing credentials mark route UNCONFIGURED
    const emptyOpts = makeFixture('empty', [], {});
    const stEmpty = router.getStatus({ ...emptyOpts, persist: false });
    assert.equal(stEmpty.configuredRoutes, 0);
    assert.equal(stEmpty.recommendedRoute, null);
    ok('unconfigured environment reports 0 configured routes and no recommendation', true);

    // 4. Fresh healthy route selection without network probe
    const now = Date.now();
    const ledger = router.loadLedger(f);
    router.applyOutcome(ledger, { route: 'primary_openai', status: 'succeeded', atMs: now, latencyMs: 120, source: 'test' });
    router.saveLedger(ledger, { ...f, now });
    const selHealthy = await router.selectRoute({ ...f, now: now + 1000, allowProbe: false });
    assert.equal(selHealthy.ok, true);
    assert.equal(selHealthy.route, 'primary_openai');
    assert.equal(selHealthy.reason, 'healthy_cached');
    ok('selectRoute picks fresh HEALTHY route from ledger without probing', true);

    // 5. Failure triggers OPEN circuit breaker with cooldown and failover to next healthy route
    router.recordDispatchOutcome({ route: 'primary_openai', status: 'failed', failureCode: 'DSH_HTTP_STATUS', latencyMs: 80, requestId: 'req-1' }, { ...f, now: now + 2000 });
    router.recordDispatchOutcome({ route: 'secondary_openai', status: 'succeeded', latencyMs: 90, requestId: 'req-2' }, { ...f, now: now + 2100 });
    const stAfterFail = router.getStatus({ ...f, now: now + 3000, persist: false });
    const priCand = stAfterFail.candidates.find(c => c.route === 'primary_openai');
    assert.equal(priCand.state, 'OPEN');
    assert.ok(priCand.cooldownRemainingSec > 0);
    const selFailover = await router.selectRoute({ ...f, now: now + 3000, allowProbe: false });
    assert.equal(selFailover.ok, true);
    assert.equal(selFailover.route, 'secondary_openai');
    ok('HTTP failure opens circuit breaker and automatically fails over to healthy standby', true);

    // 6. After cooldown elapses, route transitions to HALF_OPEN and recovers on probe
    const afterCooldown = now + 3000 + priCand.cooldownRemainingSec * 1000 + 5000;
    const stHalf = router.getStatus({ ...f, now: afterCooldown, persist: false });
    assert.equal(stHalf.candidates.find(c => c.route === 'primary_openai').state, 'HALF_OPEN');
    // Put other configured routes into OPEN or probe failure so HALF_OPEN primary_openai is exercised directly
    const selRecovered = await router.selectRoute({
      ...f,
      now: afterCooldown,
      allowProbe: true,
      preferredRoute: 'primary_openai',
      probeTls: async r => ({ ok: r === 'primary_openai', latencyMs: 10, failureCode: r === 'primary_openai' ? null : 'DSH_NETWORK_UNKNOWN' }),
      probeDsh: async r => ({ ok: r === 'primary_openai', latencyMs: 30, failureCode: r === 'primary_openai' ? null : 'DSH_HTTP_STATUS' })
    });
    assert.equal(selRecovered.ok, true);
    assert.equal(selRecovered.route, 'primary_openai');
    ok('HALF_OPEN route recovers cleanly via probe after cooldown expires', true);

    // 7. Unlimited pool LRU rotation + shared-host OPEN anti-probe guard
    const cands = [
      { route: 'codex_pool_1', carrier: 'codex-cli', antiProbe: true, unlimited: true, tier: 1, model: 'gpt-5', state: 'HEALTHY', lastSuccessAt: '2026-12-23T10:00:10Z', endpointHash: 'host-pool' },
      { route: 'codex_pool_2', carrier: 'codex-cli', antiProbe: true, unlimited: true, tier: 1, model: 'gpt-5', state: 'HEALTHY', lastSuccessAt: '2026-12-23T10:00:05Z', endpointHash: 'host-pool' }
    ];
    assert.equal(router.pickUnlimitedRoute(cands, { model: 'gpt-5' }), 'codex_pool_2');
    const blockedCands = [
      { ...cands[0], state: 'OPEN' },
      { ...cands[1], state: 'UNKNOWN', lastSuccessAt: null }
    ];
    assert.equal(router.pickUnlimitedRoute(blockedCands, { model: 'gpt-5' }), null);
    ok('pickUnlimitedRoute balances LRU and blocks sibling probes when shared host is OPEN', true);

    // 8. Persisted ledger contains zero secrets or raw hostnames
    const ledgerRaw = fs.readFileSync(path.join(f.storageRoot, 'TeamStudioLocal', 'relay-health.json'), 'utf8');
    assert.ok(!ledgerRaw.includes(synthKey) && !ledgerRaw.includes('.invalid'));
    ok('persisted relay-health.json contains zero secrets or raw endpoints', true);

    console.log(`PASS rc43-relay-router ${checks.length}/${checks.length}`);
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
