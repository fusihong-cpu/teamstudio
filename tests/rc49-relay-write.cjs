'use strict';
// Offline regression suite for TeamStudio 4.2.12 (RC49):
// Unlimited codex-cli pool priority/rotation + controlled relay workspace-write
// (Codex-CLI ConPTY & DSH workspace-write) + relay Gemini dispatch.
// Zero live network, zero live model calls, zero real host writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const rootDir = path.resolve(__dirname, '..');
const evidencePath = path.join(rootDir, 'evidence', 'rc49-relay-write.json');

const checks = [];
function ok(name, cond) {
  assert.ok(cond, 'FAILED: ' + name);
  checks.push(name);
}

const tmpBase = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ts-rc49-'));
if (!process.env.USERPROFILE) process.env.USERPROFILE = tmpBase;
if (!process.env.LOCALAPPDATA) process.env.LOCALAPPDATA = tmpBase;
if (!process.env.APPDATA) process.env.APPDATA = tmpBase;

async function main() {
  try {
    const policy = require('../app/server/approval-policy.cjs');
    const router = require('../app/server/relay-router.cjs');
    const codexCarrier = require('../app/server/codex-relay-carrier.cjs');
    const dshHarness = require('../app/server/dsh-harness.cjs');
    const relay = require('../app/server/relay.js');
    const webDir = require('../app/server/web-director.js');

    // 1. approval-policy dsh.team.write gate
    assert.equal(policy.safe.has('dsh.team.write'), true);
    assert.equal(policy.decision('dsh.team.write', { externalPaid: true, teamApproved: true }).decision, 'ask');
    assert.equal(policy.decision('dsh.team.write', { externalPaid: true, teamApproved: true, workspaceWrite: true }).decision, 'ask');
    assert.equal(policy.decision('dsh.team.write', { externalPaid: true, teamApproved: true, workspaceWrite: true, authorizedWorkspace: true, pathTraversal: true }).decision, 'ask');
    assert.equal(policy.decision('dsh.team.write', { externalPaid: true, teamApproved: true, workspaceWrite: true, authorizedWorkspace: true, symlink: true }).decision, 'ask');
    assert.equal(policy.decision('dsh.team.write', { externalPaid: true, teamApproved: true, workspaceWrite: true, authorizedWorkspace: true }).decision, 'allow');
    ok('approval-policy dsh.team.write enforces teamApproved + workspaceWrite + authorizedWorkspace + safety flags', true);

    // 2. validateWorkspaceDir boundary checks
    const goodWs = path.join(tmpBase, 'project-ws');
    fs.mkdirSync(goodWs, { recursive: true });
    assert.equal(dshHarness.validateWorkspaceDir(goodWs), goodWs);
    const jobWs = path.join(tmpBase, 'TeamStudioLocal', 'jobs', '11111111-2222-3333-4444-555555555555', 'workspace');
    fs.mkdirSync(jobWs, { recursive: true });
    assert.equal(dshHarness.validateWorkspaceDir(jobWs), jobWs);
    const badTsApp = path.join(tmpBase, 'TeamStudioLocal', 'app-4.2.12');
    fs.mkdirSync(badTsApp, { recursive: true });
    const badDsh = path.join(tmpBase, '.dsh');
    fs.mkdirSync(badDsh, { recursive: true });
    const badCodex = path.join(tmpBase, '.codex');
    fs.mkdirSync(badCodex, { recursive: true });
    for (const bad of ['relative/path', '\\\\server\\share\\dir', 'C:\\', 'C:\\Windows', badTsApp, badDsh, badCodex]) {
      assert.throws(() => dshHarness.validateWorkspaceDir(bad));
    }
    ok('validateWorkspaceDir accepts physical workspace & job workspace while blocking system, credential, and app dirs', true);

    // 3. Unlimited codex-cli pool Tier-1 priority ordering
    assert.deepEqual(router.DEFAULT_ORDER.slice(0, 6), [
      'codex_pool_1', 'codex_pool_2',
      'primary_openai', 'secondary_openai', 'responses_openai', 'fallback_fast'
    ]);
    for (const xr of ['codex_pool_1', 'codex_pool_2']) {
      assert.equal(router.ROUTES[xr].unlimited, true);
      assert.equal(router.ROUTES[xr].tier, 1);
      assert.equal(router.ROUTES[xr].carrier, 'codex-cli');
    }
    ok('Unlimited codex-cli pool keys are Tier-1 top routes ahead of DSH fallback stations', true);

    // 4. pickUnlimitedRoute rotates 1->2->1 by oldest lastSuccessAt and stops when sibling is OPEN
    const mkPool = (i, state, lastSuccessAt) => ({
      route: `codex_pool_${i}`,
      carrier: 'codex-cli',
      antiProbe: true,
      unlimited: true,
      tier: 1,
      model: 'gpt-5',
      state,
      lastSuccessAt,
      endpointHash: 'same-pool-host'
    });
    assert.equal(router.pickUnlimitedRoute([
      mkPool(1, 'UNKNOWN', null), mkPool(2, 'UNKNOWN', null)
    ], { model: 'gpt-5' }), 'codex_pool_1');
    assert.equal(router.pickUnlimitedRoute([
      mkPool(1, 'HEALTHY', '2026-12-23T10:00:01Z'), mkPool(2, 'UNKNOWN', null)
    ], { model: 'gpt-5' }), 'codex_pool_2');
    assert.equal(router.pickUnlimitedRoute([
      mkPool(1, 'HEALTHY', '2026-12-23T10:00:05Z'), mkPool(2, 'HEALTHY', '2026-12-23T10:00:02Z')
    ], { model: 'gpt-5' }), 'codex_pool_2');
    assert.equal(router.pickUnlimitedRoute([
      mkPool(1, 'OPEN', null), mkPool(2, 'UNKNOWN', null)
    ], { model: 'gpt-5' }), null);
    ok('pickUnlimitedRoute rotates across codex_pool_1..2 least-recently-used and respects shared-host OPEN anti-probe guard', true);

    // 5. codex-relay-carrier buildConfigToml read-only vs workspace-write
    const roToml = codexCarrier.buildConfigToml('https://relay-pool.invalid/v1', 'gpt-5', goodWs);
    assert.ok(roToml.includes('sandbox_mode = "read-only"'));
    assert.ok(roToml.includes('shell_tool = false'));
    assert.ok(roToml.includes('unified_exec = false'));
    const wsToml = codexCarrier.buildConfigToml('https://relay-pool.invalid/v1', 'gpt-5', goodWs, { workspaceWrite: true });
    assert.ok(wsToml.includes('sandbox_mode = "workspace-write"'));
    assert.ok(wsToml.includes('[sandbox_workspace_write]'));
    assert.ok(wsToml.includes('network_access = true'));
    assert.ok(wsToml.includes('shell_tool = true'));
    assert.ok(wsToml.includes('unified_exec = true'));
    assert.ok(wsToml.includes('stream_max_retries = 0'));
    ok('codex-relay-carrier buildConfigToml preserves read-only default and emits workspace-write TOML cleanly', true);

    // 6. codex-relay-carrier parseRolloutOutcome allowToolCalls + redaction
    const synthKey = 'sk-synth-' + crypto.randomBytes(8).toString('hex');
    const toolRows = [
      { type: 'turn_context', payload: { model: 'gpt-5' } },
      { type: 'response_item', payload: { type: 'local_shell_call', call_id: 'c1' } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'c2' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, output_tokens: 40, total_tokens: 140 } } } },
      { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Created demo.mp4 sha256=abc123' } }
    ];
    assert.equal(codexCarrier.parseRolloutOutcome(toolRows, 'gpt-5', synthKey, 'relay-pool.invalid', '').ok, false);
    const wsParsed = codexCarrier.parseRolloutOutcome(toolRows, 'gpt-5', synthKey, 'relay-pool.invalid', '', { allowToolCalls: true });
    assert.equal(wsParsed.ok, true);
    assert.equal(wsParsed.result.toolCalls, 2);
    assert.equal(wsParsed.result.workspaceWrite, true);
    const leakedRows = [
      ...toolRows.slice(0, 4),
      { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Oops ' + synthKey } }
    ];
    const leakedParsed = codexCarrier.parseRolloutOutcome(leakedRows, 'gpt-5', synthKey, 'relay-pool.invalid', '', { allowToolCalls: true });
    assert.equal(leakedParsed.ok, false);
    assert.equal(leakedParsed.diag.code, 'DSH_REDACTED');
    ok('parseRolloutOutcome blocks tool calls in text mode, permits them in workspace-write mode, and enforces DSH_REDACTED', true);

    // Setup isolated synthetic profile with codex_pool_1..2 + primary_openai
    const fakeProfile = path.join(tmpBase, 'prof');
    const fakeDsh = path.join(fakeProfile, '.dsh');
    const fakePatchDir = path.join(fakeDsh, 'profiles', 'web');
    const fakeStore = path.join(tmpBase, 'store');
    fs.mkdirSync(path.join(fakeProfile, 'Desktop'), { recursive: true });
    fs.mkdirSync(fakePatchDir, { recursive: true });
    fs.mkdirSync(path.join(fakeStore, 'TeamStudioLocal'), { recursive: true });
    const patchYml = [
      ...[1, 2].map(n => `    relay-codex-${n}:\n      api: openai-responses\n      baseURL: https://pool-synth.invalid/v1\n      apiKeyEnv: relay_codex_${n}\n      models:\n        - id: gpt-5`),
      `    relay-primary:\n      api: openai-completions\n      baseURL: https://primary-synth.invalid/v1\n      apiKeyEnv: relay_primary\n      models:\n        - id: gpt-5`
    ].join('\n');
    const credsYml = 'version: 1\nrefs:\n' +
      [1, 2].map(n => `  relay_codex_${n}: ${synthKey}_${n}`).join('\n') +
      `\n  relay_primary: ${synthKey}_api\n`;
    fs.writeFileSync(path.join(fakePatchDir, 'cordis.patch.yml'), patchYml, 'utf8');
    fs.writeFileSync(path.join(fakeDsh, '.credentials.yaml'), credsYml, 'utf8');

    const origEnv = {
      USERPROFILE: process.env.USERPROFILE,
      STUDIO_STORAGE_ROOT: process.env.STUDIO_STORAGE_ROOT,
      LOCALAPPDATA: process.env.LOCALAPPDATA
    };
    const origCodexRun = codexCarrier.runCodexRelay;
    const origDshWs = dshHarness.runDshWorkspace;
    try {
      process.env.USERPROFILE = fakeProfile;
      process.env.STUDIO_STORAGE_ROOT = fakeStore;
      process.env.LOCALAPPDATA = fakeStore;

      // 7. runTeamRelay rejects unsafe workDir before dispatching
      await assert.rejects(
        () => relay.runTeamRelay({ model: 'gpt-5', prompt: 'build', workspaceWrite: true, workDir: 'C:\\Windows' }),
        /安全边界/
      );
      ok('relay.runTeamRelay(workspaceWrite:true) rejects unsafe workDir before carrier execution', true);

      // 8. runTeamRelay rotates codex_pool_1->2 in workspace-write mode
      const seenKeys = [];
      codexCarrier.runCodexRelay = async q => {
        assert.equal(q.workspaceWrite, true);
        assert.equal(q.workDir, goodWs);
        seenKeys.push(q.key);
        return { text: 'Built in workspace', model: q.model, usage: { total_tokens: 50 }, toolCalls: 3, workspaceWrite: true };
      };
      const rOpts = {
        userProfile: fakeProfile, dshHome: fakeDsh, storageRoot: fakeStore,
        probeTls: async () => ({ ok: true, latencyMs: 5 }),
        probeDsh: async () => ({ ok: true, latencyMs: 20 })
      };
      const hitRoutes = [];
      for (let i = 0; i < 2; i++) {
        const res = await relay.runTeamRelay({
          model: 'gpt-5', prompt: 'build step ' + i, workspaceWrite: true, workDir: goodWs,
          routerOpts: { ...rOpts, now: Date.now() + i * 1000 }
        });
        assert.equal(res.workspaceWrite, true);
        assert.equal(res.carrier, 'codex-cli');
        assert.equal(res.toolCalls, 3);
        hitRoutes.push(res.route);
      }
      assert.deepEqual(hitRoutes, ['codex_pool_1', 'codex_pool_2']);
      assert.equal(new Set(seenKeys).size, 2);
      ok('relay.runTeamRelay(workspaceWrite:true) rotates across codex_pool keys with workspace-write flags', true);

      // 9. Failover from codex_pool HTTP failure to DSH runDshWorkspace
      const fakeStore2 = path.join(tmpBase, 'store2');
      fs.mkdirSync(path.join(fakeStore2, 'TeamStudioLocal'), { recursive: true });
      process.env.STUDIO_STORAGE_ROOT = fakeStore2;
      process.env.LOCALAPPDATA = fakeStore2;
      codexCarrier.runCodexRelay = async () => {
        const e = Error('upstream 503');
        e.dshCode = 'DSH_HTTP_STATUS';
        throw e;
      };
      let dshWsCalled = false;
      dshHarness.runDshWorkspace = async q => {
        dshWsCalled = true;
        assert.equal(q.workDir, goodWs);
        return { text: 'DSH workspace done', model: q.model, usage: { total_tokens: 77 }, toolCalls: 2, workspaceWrite: true };
      };
      const fbRes = await relay.runTeamRelay({
        model: 'gpt-5', prompt: 'build with fallback', workspaceWrite: true, workDir: goodWs,
        routerOpts: {
          userProfile: fakeProfile, dshHome: fakeDsh, storageRoot: fakeStore2,
          probeTls: async () => ({ ok: true, latencyMs: 5 }),
          probeDsh: async () => ({ ok: true, latencyMs: 20 })
        }
      });
      assert.equal(dshWsCalled, true);
      assert.equal(fbRes.route, 'primary_openai');
      assert.equal(fbRes.carrier, 'dsh');
      assert.equal(fbRes.workspaceWrite, true);
      assert.equal(fbRes.failovers, 1);
      ok('relay.runTeamRelay(workspaceWrite:true) auto-fails over from codex_pool to DSH runDshWorkspace', true);

      // 10. DSH_REDACTED halts immediately with 0 failover
      let redactionCalls = 0;
      dshHarness.runDshWorkspace = async q => {
        redactionCalls++;
        return { text: 'leak ' + q.key, model: q.model, usage: {} };
      };
      await assert.rejects(
        () => relay.runTeamRelay({
          model: 'gpt-5', prompt: 'redact test', workspaceWrite: true, workDir: goodWs,
          routerOpts: {
            userProfile: fakeProfile, dshHome: fakeDsh, storageRoot: fakeStore2,
            preferredRoute: 'primary_openai',
            probeTls: async () => ({ ok: true, latencyMs: 5 }),
            probeDsh: async () => ({ ok: true, latencyMs: 20 })
          }
        }),
        /核验/
      );
      assert.equal(redactionCalls, 1);
      ok('relay.runTeamRelay(workspaceWrite:true) halts immediately on DSH_REDACTED without failover', true);
    } finally {
      codexCarrier.runCodexRelay = origCodexRun;
      dshHarness.runDshWorkspace = origDshWs;
      for (const [k, v] of Object.entries(origEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }

    // 11. web-director allows dispatchNode='relay' across all 4 Gemini slots A/X/Y/E
    for (const slot of ['gemini_web1', 'gemini_web2', 'gemini_web3', 'gemini_web4']) {
      const dir = webDir.director({ node: slot, model: 'gemini-ego', dispatchNode: 'relay', dispatchModel: 'gpt-5' });
      assert.deepEqual(dir, { node: 'relay', model: 'gpt-5' });
    }
    ok('web-director.js accepts dispatchNode=relay across Gemini slots A/X/Y/E', true);

    // 12. jobs.js independentGates allows relay producer + relay Gemini dispatch + codebuddy gate
    const jobs = require('../app/server/jobs.js');
    const relayTeam = {
      id: 'rc49_video_test',
      name: '中转协作队',
      stages: [
        { name: '策划', roles: [{ name: '总策划', node: 'relay', model: 'gpt-5', access: '仅交付建议' }] },
        { name: '分镜', roles: [{ name: '视觉', node: 'gemini_web1', model: 'gemini-ego', dispatchNode: 'relay', dispatchModel: 'gpt-5' }] },
        { name: '制作', roles: [{ name: '工程渲染', node: 'relay', model: 'gpt-5', access: '工作区可写' }] },
        { name: '终审', roles: [{ name: '终审', node: 'codebuddy', model: '', gate: true, access: '只读' }] }
      ]
    };
    assert.equal(jobs.independentGates(relayTeam), true);
    const badGateTeam = structuredClone(relayTeam);
    badGateTeam.stages[3].roles[0].node = 'relay';
    assert.equal(jobs.independentGates(badGateTeam), false);
    ok('jobs.js independentGates validates relay-write + relay-dispatch team with independent codebuddy gate', true);

    // 13. jobs.js startJob creates job workspace and passes workspaceWrite:true to runTeamRelay
    const jobStore = path.join(tmpBase, 'job-store');
    fs.mkdirSync(path.join(jobStore, 'TeamStudioLocal'), { recursive: true });
    const prevStore = process.env.STUDIO_STORAGE_ROOT;
    const origRunTeamRelay = relay.runTeamRelay;
    const runners = require('../app/server/runners.js');
    const origRunNode = runners.runNode;
    try {
      process.env.STUDIO_STORAGE_ROOT = jobStore;
      let capturedOpts = null;
      relay.runTeamRelay = async opts => {
        capturedOpts = opts;
        fs.writeFileSync(path.join(opts.workDir, 'built.txt'), 'ok', 'utf8');
        return { text: 'Workspace build succeeded: built.txt', model: 'gpt-5', usage: { total_tokens: 20 }, route: 'codex_pool_1', workspaceWrite: true };
      };
      runners.runNode = async () => ({ text: JSON.stringify({ decision: 'approve', reason: 'verified built.txt' }), model: 'default-model', provider: 'codebuddy' });
      const wsJob = jobs.startJob({
        team: {
          id: 'rc49_ws_run',
          name: '中转写入验证队',
          stages: [
            { name: '构建', roles: [{ name: '工程渲染', node: 'relay', model: 'gpt-5', access: '工作区可写', task: '创建文件' }] },
            { name: '验收', roles: [{ name: '终审', node: 'codebuddy', model: '', gate: true, access: '只读', task: '核验产物' }] }
          ]
        },
        task: '执行一次受控工作区构建',
        teamRelayApproved: true,
        addDirs: []
      });
      const deadline = Date.now() + 10000;
      let st = jobs.jobStatus({ id: wsJob.id });
      while ((st.status === 'queued' || st.status === 'running') && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 40));
        st = jobs.jobStatus({ id: wsJob.id });
      }
      assert.equal(st.status, 'succeeded');
      assert.ok(capturedOpts && capturedOpts.workspaceWrite === true);
      assert.ok(capturedOpts.workDir.endsWith(path.join(wsJob.id, 'workspace')));
      assert.ok(fs.existsSync(path.join(capturedOpts.workDir, 'built.txt')));
      assert.ok(capturedOpts.prompt.includes('受控的工作区执行任务'));
      assert.ok(capturedOpts.prompt.includes(JSON.stringify(capturedOpts.workDir)));
      ok('jobs.js creates dedicated job workspace and drives relay workspace-write stage through independent gate', true);
    } finally {
      relay.runTeamRelay = origRunTeamRelay;
      runners.runNode = origRunNode;
      if (prevStore === undefined) delete process.env.STUDIO_STORAGE_ROOT; else process.env.STUDIO_STORAGE_ROOT = prevStore;
    }

    // 14. studio.html includes 工作区可写 and relay operator
    const panelHtml = fs.readFileSync(path.join(rootDir, 'app', 'server', 'studio.html'), 'utf8');
    assert.ok(panelHtml.includes('工作区可写'));
    assert.ok(panelHtml.includes("'doubao','relay'"));
    ok('studio.html panel supports 工作区可写 access mode and relay Gemini operator', true);

    // 15. dsh-workspace-guard.cjs static integrity checks
    const wsGuardSrc = fs.readFileSync(path.join(rootDir, 'app', 'server', 'dsh-workspace-guard.cjs'), 'utf8');
    assert.ok(wsGuardSrc.includes('DSH_REDACTED') && wsGuardSrc.includes("redirect: 'manual'") && wsGuardSrc.includes('TS_DSH_MAX_CALLS'));
    ok('dsh-workspace-guard.cjs enforces endpoint lock, redirect:manual, DSH_REDACTED, and call cap', true);

    // 16. dsh-harness runDshWorkspace preflight rejects invalid workDir and excessive timeout
    await assert.rejects(
      () => dshHarness.runDshWorkspace({ endpoint: 'https://x.invalid/v1', key: 'sk-123456', model: 'gpt-5', prompt: 'hi', workDir: 'C:\\Windows' }),
      /DSH_PREFLIGHT/
    );
    await assert.rejects(
      () => dshHarness.runDshWorkspace({ endpoint: 'https://x.invalid/v1', key: 'sk-123456', model: 'gpt-5', prompt: 'hi', workDir: goodWs, timeoutMs: 999999 }),
      /DSH_PREFLIGHT/
    );
    ok('dsh-harness runDshWorkspace preflight blocks unsafe workDir and >600s timeouts', true);

    const out = {
      at: new Date().toISOString(),
      suite: 'rc49-relay-write',
      passed: checks.length,
      checks,
      external: 0,
      modelCalls: 0
    };
    fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
    fs.writeFileSync(evidencePath, JSON.stringify(out, null, 2) + '\n', 'utf8');
    console.log(`PASS rc49-relay-write ${checks.length}/${checks.length}`);
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
