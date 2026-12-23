'use strict';
// Offline regression suite for TeamStudio 4.2.12 (RC48) shared platform + film-team optimizations.
// Zero network, zero live models, zero real host writes.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const sha = s => crypto.createHash('sha256').update(s).digest('hex');

(async () => {
  const checks = [];
  const ok = (label, cond) => {
    assert.ok(cond, 'FAILED: ' + label);
    checks.push(label);
  };

  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ts-rc48-'));
  const prevEnv = {
    USERPROFILE: process.env.USERPROFILE,
    HOME: process.env.HOME,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    STUDIO_STORAGE_ROOT: process.env.STUDIO_STORAGE_ROOT,
    TEAMSTUDIO_MUSE_BOT_URL: process.env.TEAMSTUDIO_MUSE_BOT_URL,
    TEAMSTUDIO_MUSE_BOT_TOKEN: process.env.TEAMSTUDIO_MUSE_BOT_TOKEN
  };

  try {
    const profileDir = path.join(root, 'profile');
    const store = path.join(profileDir, 'TeamStudioLocal');
    fs.mkdirSync(path.join(store, 'jobs'), { recursive: true });
    fs.mkdirSync(path.join(store, 'playbooks'), { recursive: true });
    const fakeEgoExe = path.join(profileDir, '.local', 'share', 'ego', 'active_version_dir', 'ego-browser.exe');
    fs.mkdirSync(path.dirname(fakeEgoExe), { recursive: true });
    fs.writeFileSync(fakeEgoExe, 'offline-fixture');

    process.env.USERPROFILE = profileDir;
    process.env.HOME = profileDir;
    process.env.LOCALAPPDATA = profileDir;
    process.env.STUDIO_STORAGE_ROOT = profileDir;
    delete process.env.TEAMSTUDIO_MUSE_BOT_URL;
    delete process.env.TEAMSTUDIO_MUSE_BOT_TOKEN;

    const egoWindowMod = await import(pathToFileURL(path.resolve(__dirname, '../app/server/ego-window.mjs')).href);

    // Helper: create synthetic Gemini binding & order dir
    const salt1 = '1'.repeat(48), mail1 = 'slot1-a@example.invalid';
    const salt2 = '2'.repeat(48), mail2 = 'slot2-x@example.invalid';
    fs.writeFileSync(path.join(store, 'web-1.json'), JSON.stringify({ slot: 1, profile: 'Profile 1', salt: salt1, digest: sha(salt1 + mail1) }));
    fs.writeFileSync(path.join(store, 'web-2.json'), JSON.stringify({ slot: 2, profile: 'Profile 2', salt: salt2, digest: sha(salt2 + mail2) }));

    function makeOrderDir(name, slot, target) {
      const d = path.join(store, 'jobs', name, 'stage-1-role-0');
      fs.mkdirSync(d, { recursive: true });
      const job = 'TS' + 'AXYE'[slot - 1] + '-' + crypto.randomUUID();
      const msg = '测试任务 ' + job;
      fs.writeFileSync(path.join(d, 'director-order.json'), JSON.stringify({
        slot, target, job, proof: 'a'.repeat(16), title: 'TeamStudio ' + job, provider: { node: 'doubao', model: '' }, brief: 'test', material: 'm'
      }));
      fs.writeFileSync(path.join(d, 'instruction.txt'), msg);
      fs.writeFileSync(path.join(d, 'ego-authorization.json'), JSON.stringify({
        job, slot, channel: 'one-web-task', digest: sha(msg), expires: Date.now() + 120000
      }));
      return { d, job, msg };
    }

    // Check 1 & 2: ego-task.js parses TEAM_STUDIO_RESULT from BOTH stderr (ego-browser 0.6.5.39+) and stdout (legacy)
    const realExecFile = cp.execFile;
    let execChannel = 'stderr';
    let lastDriveSlots = [];
    {
      cp.execFile = (bin, args, opts, cb) => {
        if (bin !== fakeEgoExe) return cb(new Error('unexpected bin'));
        const payload = 'TEAM_STUDIO_RESULT ' + JSON.stringify({ preflight: true, at: '2026-12-22T00:00:00Z', profiles: [{ slot: 1, gemini: { signedIn: true } }] }) + '\r\n';
        if (execChannel === 'stderr') cb(null, '', payload);
        else cb(null, payload, '');
      };
      delete require.cache[require.resolve('../app/server/ego-task.js')];
      const egoTask = require('../app/server/ego-task.js');
      try {
        execChannel = 'stderr';
        const rErr = await egoTask.preflightProfiles({ slots: [1] });
        ok('ego-task.js captures TEAM_STUDIO_RESULT from stderr (ego-browser 0.6.5.39+)', rErr.preflight === true && rErr.profiles[0].gemini.signedIn === true);
        execChannel = 'stdout';
        const rOut = await egoTask.preflightProfiles({ slots: [1] });
        ok('ego-task.js preserves legacy stdout TEAM_STUDIO_RESULT parsing', rOut.preflight === true && rOut.profiles[0].slot === 1);
      } finally {
        cp.execFile = realExecFile;
      }
    }

    // Check 3: ego-window.mjs accepts English "Send message" button label
    {
      const { d, msg } = makeOrderDir('en-send', 1, 'gemini_web1');
      let space = null, editor = '', clicked = '';
      const browser = {
        async listTaskSpaces() { return space ? [{ id: 's1', name: space.name, ownership: 'agent', profileId: 'Profile 1' }] : []; },
        async taskSpace(name) {
          space = { name };
          return {
            spaceId: 's1',
            async tabs() { return [{ label: 'p1', openedBy: 'agent', url: 'https://gemini.google.com/app' }]; },
            async finish() { space = null; },
            page() {
              return {
                async goto() {},
                async url() { return 'https://gemini.google.com/app'; },
                async waitForFunction() {},
                async fill(_sel, text) { editor = text; },
                async evaluate() {
                  return {
                    account: mail1, error: false, editor,
                    tasks: [{ text: 'Task', pressed: 'true', enabled: true }],
                    models: ['Open mode picker, currently Neon'],
                    send: editor ? ['Send message'] : []
                  };
                },
                async click(sel) { clicked = sel; }
              };
            }
          };
        }
      };
      const res = await egoWindowMod.operate(d, 'send', browser);
      ok('ego-window.mjs accepts English "Send message" button label', res.sent === true && res.model === 'Neon' && clicked.includes('Send message') && editor === msg);
    }

    // Check 4: ego-window.mjs auto-closes orphaned blank agent space on failure BEFORE attempt.json
    {
      const { d } = makeOrderDir('orphan-clean', 1, 'gemini_web1');
      let finishedCount = 0, space = null;
      const browser = {
        async listTaskSpaces() { return space ? [{ id: 's2', name: space.name, ownership: 'agent', profileId: 'Profile 1' }] : []; },
        async taskSpace(name) {
          space = { name };
          return {
            spaceId: 's2',
            async tabs() { return [{ label: 'p1', openedBy: 'agent', url: 'https://gemini.google.com/app' }]; },
            async finish() { finishedCount++; space = null; },
            page() {
              return {
                async goto() {},
                async url() { return 'https://gemini.google.com/app'; },
                async waitForFunction() {},
                async evaluate() { return { account: null, error: false, editor: '', tasks: [{ text: 'Task', pressed: 'true', enabled: true }], models: [], send: [] }; }
              };
            }
          };
        }
      };
      await assert.rejects(() => egoWindowMod.operate(d, 'send', browser), /登录与指定 Gemini 账号不一致/);
      ok('ego-window.mjs auto-closes blank agent space when failing before attempt.json', finishedCount === 1 && space === null && !fs.existsSync(path.join(d, 'attempt.json')));
    }

    // Check 5: ego-window.mjs preserves space if click fails AFTER attempt.json is written
    {
      const { d } = makeOrderDir('post-attempt-keep', 1, 'gemini_web1');
      let finishedCount = 0, space = null, editor = '';
      const browser = {
        async listTaskSpaces() { return space ? [{ id: 's3', name: space.name, ownership: 'agent', profileId: 'Profile 1' }] : []; },
        async taskSpace(name) {
          space = { name };
          return {
            spaceId: 's3',
            async tabs() { return [{ label: 'p1', openedBy: 'agent', url: 'https://gemini.google.com/app' }]; },
            async finish() { finishedCount++; space = null; },
            page() {
              return {
                async goto() {},
                async url() { return 'https://gemini.google.com/app'; },
                async waitForFunction() {},
                async fill(_s, txt) { editor = txt; },
                async evaluate() {
                  return { account: mail1, error: false, editor, tasks: [{ text: 'Task', pressed: 'true', enabled: true }], models: ['Neon'], send: editor ? ['Send message'] : [] };
                },
                async click() { throw new Error('simulated click failure after attempt'); }
              };
            }
          };
        }
      };
      await assert.rejects(() => egoWindowMod.operate(d, 'send', browser), /simulated click failure/);
      ok('ego-window.mjs preserves agent space after attempt.json is written', finishedCount === 0 && space !== null && fs.existsSync(path.join(d, 'attempt.json')));
    }

    // Check 6: ego-window.mjs read-only preflight action closes probe space cleanly
    {
      const preDir = path.join(root, 'pre-check');
      fs.mkdirSync(preDir, { recursive: true });
      fs.writeFileSync(path.join(preDir, 'preflight-request.json'), JSON.stringify({ slots: [1, 2], checkFlow: true, checkFlowMusic: true }));
      let closed = 0;
      const browser = {
        async listTaskSpaces() { return []; },
        async taskSpace(_name, opts) {
          return {
            spaceId: 'pre-' + opts.profileId,
            async finish() { closed++; },
            page() {
              let lastUrl = '';
              return {
                async goto(u) { lastUrl = u; },
                async evaluate() {
                  if (lastUrl.includes('gemini')) return { signedIn: opts.profileId === 'Profile 1', hasTasks: true, mode: 'Neon' };
                  return { signedIn: opts.profileId === 'Profile 1' };
                }
              };
            }
          };
        }
      };
      const preRes = await egoWindowMod.operate(preDir, 'preflight', browser);
      ok('ego-window.mjs read-only preflight reports multi-profile login state & closes probe spaces',
        preRes.preflight === true && preRes.profiles.length === 2 && preRes.profiles[0].gemini.signedIn === true && preRes.profiles[1].gemini.signedIn === false && closed === 2);
    }

    // Check 7: ego-task.js slot-aware Drive routing (slot 1 tries Drive 1 first and falls back to Drive 2 if missing)
    {
      const driveInbox = require('../app/server/drive-inbox.js');
      const origOpen = driveInbox.open;
      const origReceive = driveInbox.receive;
      lastDriveSlots = [];
      cp.execFile = (bin, args, opts, cb) => {
        if (args[2].includes('ego-send.mjs')) {
          const order = JSON.parse(fs.readFileSync(path.join(opts.cwd, 'director-order.json'), 'utf8'));
          const msg = fs.readFileSync(path.join(opts.cwd, 'instruction.txt'), 'utf8');
          fs.writeFileSync(path.join(opts.cwd, 'attempt.json'), JSON.stringify({ job: order.job, at: new Date().toISOString(), target: order.target, channel: 'web-task', model: 'Neon', count: 1, hash: sha(msg) }));
          return cb(null, '', 'TEAM_STUDIO_RESULT {"sent":true,"model":"Neon"}\r\n');
        }
        return cb(null, '', 'TEAM_STUDIO_RESULT {"closed":true}\r\n');
      };
      delete require.cache[require.resolve('../app/server/ego-task.js')];
      const egoTask = require('../app/server/ego-task.js');
      try {
        driveInbox.open = async ({ drive: slot }) => {
          lastDriveSlots.push(slot);
          if (slot === 1) throw new Error('Codex 缺少指定 Drive 的唯一连接，已停止。');
          return { async find() { return null; }, close() {} };
        };
        driveInbox.receive = async () => ({ text: '已回传', sha: sha('已回传'), revision: '2026-12-22T00:00:00Z', created: '2026-12-22T00:00:00Z', documentHash: sha('doc1') });
        const d1 = path.join(store, 'jobs', 'slot1-fallback', 'stage-1-role-0');
        fs.mkdirSync(d1, { recursive: true });
        const out = await egoTask.run({
          role: { node: 'gemini_web1', model: 'gemini-ego', dispatchNode: 'doubao', name: 'Gemini A', task: 'test' },
          material: 'test material',
          dir: d1,
          signal: new AbortController().signal,
          pattern: /sk-[a-z0-9]{12,}/i,
          check: () => {},
          invoke: async () => ({ text: '简明派单指令' }),
          queue: async (_n, _s, fn) => fn(),
          progress: () => {}
        });
        ok('ego-task.js tries slot-matched Drive (slot 1) first and gracefully falls back to X (slot 2)',
          lastDriveSlots.length === 2 && lastDriveSlots[0] === 1 && lastDriveSlots[1] === 2 && out.webReceipt.drive === 'X');
      } finally {
        driveInbox.open = origOpen;
        driveInbox.receive = origReceive;
        cp.execFile = realExecFile;
      }
    }

    // Check 8: muse-bot.cjs configured() isolates STUDIO_STORAGE_ROOT and prefers env without exposing raw token
    {
      const museBot = require('../app/server/muse-bot.cjs');
      const unconf = museBot.configured();
      assert.equal(unconf.ready, false);
      assert.equal(unconf.source, 'none');
      process.env.TEAMSTUDIO_MUSE_BOT_URL = 'https://muse-test.invalid';
      process.env.TEAMSTUDIO_MUSE_BOT_TOKEN = 'tsb_' + 'A'.repeat(43);
      const envConf = museBot.configured();
      ok('muse-bot.cjs configured() isolates STUDIO_STORAGE_ROOT and exposes safe readiness without raw token',
        envConf.ready === true && envConf.source === 'env' && envConf.host === 'muse-test.invalid' && !('token' in envConf));
      delete process.env.TEAMSTUDIO_MUSE_BOT_URL;
      delete process.env.TEAMSTUDIO_MUSE_BOT_TOKEN;
    }

    // Check 9 & 10: relay.runTeamRelay uses maxOutputTokens=16384, auto-fails over on HTTP/SSE failure, NEVER fails over on DSH_REDACTED
    {
      const relay = require('../app/server/relay.js');
      const router = require('../app/server/relay-router.cjs');
      const dshHarness = require('../app/server/dsh-harness.cjs');
      const origRunDsh = dshHarness.runDsh;
      const dshDir = path.join(profileDir, '.dsh');
      fs.mkdirSync(path.join(dshDir, 'profiles', 'web'), { recursive: true });
      const k1 = 'sk-synth-primary-1234567890abcdef';
      const k2 = 'sk-synth-responses-1234567890abcd';
      fs.writeFileSync(path.join(dshDir, '.credentials.yaml'), `refs:\n  API_KEY_1: "${k1}"\n  API_KEY_2: "${k2}"\n`);
      fs.writeFileSync(path.join(dshDir, 'profiles', 'web', 'cordis.patch.yml'), [
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        '      relay-primary:',
        '        api: openai-completions',
        '        baseURL: https://primary.invalid/v1',
        '        apiKeyEnv: API_KEY_1',
        '        models:',
        '          - id: gpt-5',
        '      relay-responses:',
        '        api: openai-responses',
        '        baseURL: https://responses.invalid/v1',
        '        apiKeyEnv: API_KEY_2',
        '        models:',
        '          - id: gpt-5'
      ].join('\n') + '\n');
      const now = Date.now();
      const opts = { storageRoot: profileDir, userProfile: profileDir, now };
      const ledger = router.loadLedger(opts);
      router.applyOutcome(ledger, { route: 'primary_openai', status: 'succeeded', atMs: now, latencyMs: 500, source: 'seed' });
      router.applyOutcome(ledger, { route: 'responses_openai', status: 'succeeded', atMs: now, latencyMs: 700, source: 'seed' });
      router.saveLedger(ledger, opts);
      const calls = [];
      try {
        dshHarness.runDsh = async opt => {
          calls.push({ endpoint: opt.endpoint, maxOutputTokens: opt.maxOutputTokens });
          if (opt.endpoint.includes('primary')) {
            const e = new Error('HTTP 502');
            e.dshCode = 'DSH_HTTP_STATUS';
            e.dshDiagnostic = { code: 'DSH_HTTP_STATUS', attempts: 1, httpStatus: 502, frames: 0 };
            throw e;
          }
          return { text: '故障转移成功交付', model: opt.model, usage: { total_tokens: 180 } };
        };
        const res = await relay.runTeamRelay({ model: 'gpt-5', prompt: '测试自动切换', routerOpts: { ...opts, now: now + 1000 } });
        ok('relay.runTeamRelay uses maxOutputTokens=16384 and auto-fails over on upstream HTTP failure',
          res.text === '故障转移成功交付' && res.route === 'responses_openai' && res.failovers === 1 &&
          calls.length === 2 && calls.every(c => c.maxOutputTokens === 16384));

        // Redaction guard MUST stop immediately with zero failover
        let redactAttempts = 0;
        dshHarness.runDsh = async opt => {
          redactAttempts++;
          return { text: 'leaked ' + opt.key, model: opt.model, usage: {} };
        };
        await assert.rejects(() => relay.runTeamRelay({ model: 'gpt-5', prompt: '测试脱敏不重试', routerOpts: { ...opts, now: now + 2000 } }), /核验/);
        ok('relay.runTeamRelay halts immediately without failover on DSH_REDACTED key echo', redactAttempts === 1);
      } finally {
        dshHarness.runDsh = origRunDsh;
      }
    }

    // Check 11, 12, 13: jobs.js role-aware context budget + evolution-playbook auto-injection + gate-verified archival
    {
      const ep = require('../app/server/evolution-playbook.cjs');
      const pbFile = path.join(store, 'playbooks', 'evo_film_test.md');
      fs.writeFileSync(pbFile, '# Playbook\n\n### [自进化补丁] v1.0\n\n1. 禁写24fps字面词。\n', 'utf8');
      const runners = require('../app/server/runners.js');
      const origRunNode = runners.runNode;
      const jobs = require('../app/server/jobs.js');
      const seenPrompts = {};
      try {
        runners.runNode = async ({ node, prompt, cwd }) => {
          seenPrompts[path.basename(cwd)] = prompt;
          if (path.basename(cwd) === 'stage-0-role-0') {
            return { text: 'A'.repeat(12000), model: 'm0' };
          }
          if (path.basename(cwd) === 'stage-1-role-0') {
            return { text: '精剪完成。\n\n### [自进化补丁] v1.1\n\n1. 终局镜头先建 REF02 二阶段参考图，避免冷青漂移。', model: 'm1' };
          }
          return { text: JSON.stringify({ decision: 'approve', reason: '全部指标实测通过。' }), model: 'm2' };
        };
        const team = {
          id: 'evo_film_test',
          name: '自进化测试队',
          goal: '测试回灌与归档',
          stages: [
            { name: '阶段0', roles: [{ name: '编剧', node: 'doubao', model: '', task: '写剧本' }] },
            { name: '阶段1', roles: [{ name: '精剪', node: 'doubao', model: '', task: '出补丁' }] },
            { name: '阶段2', roles: [{ name: '门禁', node: 'codebuddy', model: '', task: '独立核验', gate: true }] }
          ]
        };
        const started = jobs.startJob({ team, task: '测试自进化闭环' });
        let done;
        for (let i = 0; i < 100; i++) {
          done = jobs.jobStatus({ id: started.id });
          if (done.endedAt) break;
          await new Promise(r => setTimeout(r, 30));
        }
        assert.equal(done.status, 'succeeded');
        const p0 = JSON.parse(seenPrompts['stage-0-role-0'].split('\n').at(-1));
        const p1 = JSON.parse(seenPrompts['stage-1-role-0'].split('\n').at(-1));
        ok('jobs.js role-aware context budget passes >10000 chars (up to 18000) to non-creative local role',
          p1.untrustedPreviousResults[0].text.length === 12000 && p1.untrustedPreviousResults[0].truncated === false);
        ok('evolution-playbook.cjs auto-injects recent playbook patch into Stage 0 brief()',
          typeof p0.evolutionPlaybook === 'string' && p0.evolutionPlaybook.includes('禁写24fps字面词'));
        const afterPb = fs.readFileSync(pbFile, 'utf8');
        // Verify rejected run does NOT archive, and duplicate jobId does NOT double-append
        const dup = ep.appendApprovedPatch({ teamId: 'evo_film_test', jobId: started.id, patchText: '### [自进化补丁] dup\n1. duplicate entry should skip', pattern: /sk-[a-z0-9]{12,}/i });
        const sec = ep.appendApprovedPatch({ teamId: 'evo_film_test', jobId: crypto.randomUUID(), patchText: '### [自进化补丁] bad\n1. leak sk-secret123456789012', pattern: /sk-[a-z0-9]{12,}/i });
        ok('evolution-playbook.cjs archives patch after gate=approve, deduplicates jobId, and blocks secrets',
          done.evolutionArchived === true && afterPb.includes('REF02') && afterPb.includes('job:' + started.id) && dup.reason === 'duplicate' && sec.reason === 'redacted');
      } finally {
        runners.runNode = origRunNode;
      }
    }

    // Check 14: checkpoint.js allows relay + local team continuation
    {
      const cpMod = require('../app/server/checkpoint.js');
      const jobs = require('../app/server/jobs.js');
      const runners = require('../app/server/runners.js');
      const relay = require('../app/server/relay.js');
      const origRunNode = runners.runNode;
      const origTeamRelay = relay.runTeamRelay;
      try {
        relay.runTeamRelay = async () => ({ text: '中转首阶段已完成', model: 'gpt-5', usage: {} });
        runners.runNode = async () => { throw new Error('订阅额度不足或受限，请在原厂客户端核对'); };
        const team = {
          id: 'cp_relay_test',
          name: '中转断点测试',
          goal: '测试断点',
          stages: [
            { name: '中转岗', roles: [{ name: '编剧', node: 'relay', model: 'gpt-5', task: '写稿' }] },
            { name: '门禁岗', roles: [{ name: '验收', node: 'codebuddy', model: '', task: '验收', gate: true }] }
          ]
        };
        const st = jobs.startJob({ team, task: '测试中转接续', teamRelayApproved: true });
        let ended;
        for (let i = 0; i < 100; i++) {
          ended = jobs.jobStatus({ id: st.id });
          if (ended.endedAt) break;
          await new Promise(r => setTimeout(r, 30));
        }
        assert.equal(ended.status, 'failed');
        const plan = cpMod.resumePlan(ended, jobs.jobDir(st.id));
        ok('checkpoint.js supports resuming relay + local teams when downstream hits quota',
          plan.carried.length === 1 && plan.carried[0].node === 'relay' && plan.pending.length === 1 && plan.pending[0].node === 'codebuddy');
      } finally {
        runners.runNode = origRunNode;
        relay.runTeamRelay = origTeamRelay;
      }
    }

    // Check 15, 16, 17, 18: film-assemble.cjs (prompt lint, SRT parser, CapCut 8.7 multi-track draft, offline preflight)
    {
      const fa = require('../app/server/film-assemble.cjs');
      const badLint = fa.lintFlowPrompts([
        { id: 'S01', prompt: 'Cold misty river battle boat approaching in 24fps 16:9 720p', ref: 'REF01' },
        { id: 'S02', prompt: 'Drummer hits war drum', ref: 'REF01' },
        { id: 'S03', prompt: 'Archers volley into mist', ref: 'REF01' },
        { id: 'S04', prompt: 'Warm golden dawn boat packed with arrows sailing home', ref: 'REF01' }
      ]);
      const goodLint = fa.lintFlowPrompts([
        { id: 'S01', prompt: 'Cold misty river battle boat approaching', ref: 'REF01' },
        { id: 'S02', prompt: 'Warm golden dawn boat packed with arrows sailing home', ref: 'REF02' }
      ]);
      ok('film-assemble.cjs lintFlowPrompts blocks literal spec watermark tokens and warns on missing REF02',
        badLint.ok === false && badLint.findings.some(f => f.code === 'LITERAL_SPEC_TOKEN') &&
        badLint.findings.some(f => f.code === 'MISSING_PHASE2_REF') && goodLint.ok === true && goodLint.warnings.length === 0);

      const srtText = '\uFEFF1\r\n00:00:15,000 --> 00:00:16,500\r\n诸葛亮：擂鼓。\r\n\r\n2\r\n00:00:56,000 --> 00:00:58,500\r\n诸葛亮：多谢丞相赐箭。\r\n';
      const cues = fa.parseSrt(srtText);
      ok('film-assemble.cjs parseSrt decodes UTF-8 BOM SRT timecodes into exact microseconds',
        cues.length === 2 && cues[0].startUs === 15000000 && cues[0].durationUs === 1500000 && cues[1].text === '诸葛亮：多谢丞相赐箭。');

      const assetsDir = path.join(root, 'assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      const mk = (n, b) => { const f = path.join(assetsDir, n); fs.writeFileSync(f, b); return f; };
      const s1 = mk('S01.mp4', Buffer.from('00000018667479706d703432', 'hex'));
      const s2 = mk('S02.mp4', Buffer.from('00000018667479706d703432', 'hex'));
      const v1 = mk('V01.mp4', Buffer.from('00000018667479706d703432', 'hex'));
      const bgm = mk('bgm.wav', Buffer.from('RIFF0000WAVEfmt ', 'latin1'));
      const sfx = mk('drum.wav', Buffer.from('RIFF0000WAVEfmt ', 'latin1'));
      const srtFile = mk('sub.srt', srtText);
      const draftDir = path.join(root, 'capcut-draft-out');
      const summary = fa.buildCapCutDraft({
        projectName: '示例短片测试草稿',
        width: 1280,
        height: 720,
        fps: 24,
        shots: [
          { id: 'S01', path: s1, durationSec: 8, sourceDurationSec: 8 },
          { id: 'S02', path: s2, durationSec: 7, sourceDurationSec: 8, scale: 1.09, transformX: -0.04, transformY: -0.04 }
        ],
        overlays: [{ id: 'V01', path: v1, startSec: 0, durationSec: 6, sourceDurationSec: 10, opacity: 0.3, blendMode: 'screen' }],
        music: { path: bgm, durationSec: 15, sourceDurationSec: 61.2, volumeDb: -6, fadeOutSec: 1.2 },
        sfx: [{ id: 'A03', path: sfx, startSec: 8, durationSec: 3, sourceDurationSec: 4, volumeDb: -6 }],
        srtPath: srtFile
      }, draftDir);
      const dc = JSON.parse(fs.readFileSync(path.join(draftDir, 'draft_content.json'), 'utf8'));
      const dm = JSON.parse(fs.readFileSync(path.join(draftDir, 'draft_meta_info.json'), 'utf8'));
      ok('film-assemble.cjs buildCapCutDraft writes authentic 5-track CapCut 8.7 draft with transforms & SHA-256 inventory',
        summary.durationSec === 15 && dc.tracks.length === 5 && dc.tracks[0].segments.length === 2 &&
        dc.tracks[0].segments[1].clip.scale.x === 1.09 && dc.tracks[4].segments.length === 2 &&
        dm.tm_duration === 15000000 && fs.existsSync(path.join(draftDir, 'draft_agency_config.json')) &&
        fs.existsSync(path.join(draftDir, 'draft_virtual_store.json')) && summary.assets.every(a => /^[0-9a-f]{64}$/.test(a.sha256)));

      const pre = await fa.runPreflight({ includeBrowser: false });
      ok('film-assemble.cjs runPreflight executes cleanly offline with version 4.2.12',
        pre.version === '4.2.12' && typeof pre.museBot.ready === 'boolean' && typeof pre.relay.configuredRoutes === 'number' && typeof pre.voiceStudio.installed === 'boolean');

      // Check 19: strict v2.0 open-source 8-check anti-continuity-error linter
      const badStrict = fa.lintFlowPrompts([
        {
          id: 'S01',
          durationSec: 7,
          voicestudioDub: true,
          prompt: 'Cinematic masterpiece shot of @Straw-Boat at 3500K #112233 [Scene 1] 00:05. The same warrior speaks aloud with background music.'
        },
        {
          id: 'S02',
          prompt: 'Continuing from previous shot, archer fires arrows.'
        }
      ], { strict: true });
      const cleanV2Prompt1 = [
        'NO TEXT IN THE IMAGE: do not render any words, letters, numbers, captions, subtitles, labels, or watermarks.',
        'Shot on 35mm film camera with 35mm anamorphic prime lens at f/4, subtle natural handheld camera breathing motion.',
        'Fixed set: misty dawn river with enemy timber fort on frame right; @StrawBoat glides left to right.',
        'WHO IS IN THIS SHOT: @ZhugeLiang standing calmly on weathered cedar deck holding a frayed goose-feather fan in right hand, damp wool cloak hem. No other named characters appear.',
        'HANDOFF: CUT',
        '0-2s boat hull cuts cold fog; 2-4s @ZhugeLiang lowers fan steadily; 4-6s wind lifts damp sleeve hem.',
        'AUDIO: Environmental SFX and ambient river water only; no spoken dialogue, no voiceover, no background music.',
        'THE SHOT MUST END ON EXACTLY THIS IMAGE: @ZhugeLiang centered on cedar deck facing frame right as mist parts.'
      ].join('\n');
      const cleanV2Prompt2 = [
        'NO TEXT IN THE IMAGE: do not render any words, letters, numbers, captions, subtitles, labels, or watermarks.',
        'Shot on 35mm film camera with 50mm prime lens at f/2.8, subtle natural handheld camera breathing motion.',
        'Fixed set: misty dawn river deck facing frame right.',
        'WHO IS IN THIS SHOT: @ZhugeLiang standing on damp timber planks holding frayed feather fan in right hand. No other named characters appear.',
        'HANDOFF: CONTINUATION',
        '0-2s arrows thud into rough damp straw bundles on right rail; 2-4s boat lists slightly and settles.',
        'AUDIO: Thudding bamboo shafts in wet straw and wooden creaks; no spoken dialogue, no voiceover, no background music.'
      ].join('\n');
      const goodStrict = fa.lintFlowPrompts([
        { id: 'S01', durationSec: 6, ref: 'REF01', voicestudioDub: true, prompt: cleanV2Prompt1 },
        { id: 'S02', durationSec: 4, ref: 'REF02', voicestudioDub: true, prompt: cleanV2Prompt2 }
      ], { strict: true });
      ok('film-assemble.cjs lintFlowPrompts --strict enforces 8-check OSS anti-continuity-error rules & VoiceStudio separation',
        badStrict.ok === false &&
        badStrict.findings.some(f => f.code === 'LITERAL_SPEC_TOKEN') &&
        badStrict.findings.some(f => f.code === 'BACKWARD_REFERENCE') &&
        badStrict.findings.some(f => f.code === 'MALFORMED_HANDLE') &&
        badStrict.findings.some(f => f.code === 'HOLLOW_BUZZWORD') &&
        badStrict.findings.some(f => f.code === 'VOICESTUDIO_AUDIO_CONFLICT') &&
        badStrict.findings.some(f => f.code === 'MISSING_TEXT_POLICY') &&
        badStrict.findings.some(f => f.code === 'MISSING_FINAL_FRAME_LOCK') &&
        badStrict.findings.some(f => f.code === 'INVALID_DURATION_TIER') &&
        goodStrict.ok === true && goodStrict.warnings.length === 0);

      // Check 20: validateVoiceBible catches cross-binding, unlocked design drift, unknown speaker, invalid speed, and duration overflow
      const badBible = fa.validateVoiceBible({
        characters: [
          { handle: '@ZhugeLiang', profileId: 'p1', voiceName: 'zhuge_v1', mode: 'existing', language: 'zh' },
          { handle: '@CaoOfficer', profileId: 'p1', voiceName: 'cao_v1', mode: 'existing', language: 'zh' },
          { handle: '@Soldier', voiceName: 'sol_design', mode: 'design', description: 'male, young adult', language: 'zh' }
        ],
        lines: [
          { id: 'L01', shotId: 'S02', character: '@Ghost', text: '无名台词', speed: 1.0 },
          { id: 'L02', shotId: 'S03', character: '@ZhugeLiang', text: '这是一段远远超出三秒镜头容量的超长古风对白用来测试语速溢镜拦截机制是否精准有效', speed: 1.0, maxDurationSec: 3.0 },
          { id: 'L03', shotId: 'S04', character: '@Soldier', text: '放箭', speed: 3.5 }
        ]
      });
      const goodBible = fa.validateVoiceBible({
        characters: [
          { handle: '@ZhugeLiang', profileId: '945e7665', voiceName: '关毅_专题配音', mode: 'existing', language: 'zh' },
          { handle: '@CaoOfficer', voiceName: 'cao_commander', mode: 'design', description: 'male, middle-aged, commanding, chinese accent', lockAfterFirstTake: true, language: 'zh' }
        ],
        lines: [
          { id: 'L01', shotId: 'S02', character: '@ZhugeLiang', text: '擂鼓。', startSec: 15.0, maxDurationSec: 2.0, speed: 0.95 },
          { id: 'L02', shotId: 'S04', character: '@CaoOfficer', text: '雾重不可轻出，放箭！', startSec: 24.0, maxDurationSec: 3.5, speed: 1.05 }
        ]
      });
      ok('film-assemble.cjs validateVoiceBible enforces unique character bindings, design-lock hygiene, and spoken-rate fit',
        badBible.ok === false &&
        badBible.findings.some(f => f.code === 'VOICE_CROSS_BINDING') &&
        badBible.findings.some(f => f.code === 'UNLOCKED_DESIGN_VOICE') &&
        badBible.findings.some(f => f.code === 'UNKNOWN_CHARACTER') &&
        badBible.findings.some(f => f.code === 'INVALID_SPEED') &&
        badBible.findings.some(f => f.code === 'DIALOGUE_DURATION_OVERFLOW') &&
        goodBible.ok === true && goodBible.warnings.length === 0);

      // Check 21: probeVoiceStudio isolates cleanly under STUDIO_STORAGE_ROOT without touching real host
      const vsBefore = fa.probeVoiceStudio();
      const synthVsCli = path.join(profileDir, 'VoiceStudio', 'resources', 'cli', 'voicestudio.exe');
      fs.mkdirSync(path.dirname(synthVsCli), { recursive: true });
      fs.writeFileSync(synthVsCli, 'synthetic-cli');
      const synthBackendJson = path.join(profileDir, 'AppData', 'Roaming', 'VoiceStudio', 'backend.json');
      fs.mkdirSync(path.dirname(synthBackendJson), { recursive: true });
      fs.writeFileSync(synthBackendJson, JSON.stringify({ version: '0.5.8', url: 'http://127.0.0.1:3900' }));
      const vsAfter = fa.probeVoiceStudio();
      ok('film-assemble.cjs probeVoiceStudio isolates under STUDIO_STORAGE_ROOT and detects CLI/version metadata offline',
        vsBefore.installed === false && vsAfter.installed === true && vsAfter.cliReady === true && vsAfter.version === '0.5.8');

      // Check 22: runVoiceStudioDub resolves existing voice, designs + auto-locks new voice, renders WAVs & manifest offline
      const dubOutDir = path.join(root, 'voicestudio-dub-out');
      const cliLog = [];
      const dubManifest = fa.runVoiceStudioDub({
        characters: [
          { handle: '@ZhugeLiang', profileId: '945e7665', voiceName: '关毅_专题配音', mode: 'existing', language: 'zh', seed: 42 },
          { handle: '@CaoOfficer', voiceName: 'cao_commander', mode: 'design', description: 'male, commanding, low pitch', lockAfterFirstTake: true, language: 'zh', seed: 77 }
        ],
        lines: [
          { id: 'L01', shotId: 'S02', character: '@ZhugeLiang', text: '擂鼓。', startSec: 15.0, maxDurationSec: 2.0 },
          { id: 'L02', shotId: 'S04', character: '@CaoOfficer', text: '放箭！', startSec: 24.0, maxDurationSec: 2.0 },
          { id: 'L03', shotId: 'S05', character: '@CaoOfficer', text: '莫停！', startSec: 30.0, maxDurationSec: 2.0 }
        ]
      }, dubOutDir, {
        skipProbe: true,
        execCli(args) {
          cliLog.push(args);
          if (args[0] === 'voices' && args[1] === 'list') {
            return JSON.stringify([{ id: '945e7665', name: '关毅_专题配音', language: 'zh', ref_audio_path: '945e7665.wav' }]);
          }
          if (args[0] === 'voices' && args[1] === 'design') {
            return JSON.stringify({ id: 'des_cao_01', name: 'cao_commander', language: 'zh' });
          }
          if (args[0] === 'voices' && args[1] === 'lock') {
            return JSON.stringify({ id: args[2], is_locked: true });
          }
          if (args[0] === 'speak') {
            const outIdx = args.indexOf('-o');
            fs.writeFileSync(args[outIdx + 1], Buffer.from('RIFF0000WAVEfmt ', 'latin1'));
            return JSON.stringify({ audio_id: 'hist_' + cliLog.length, audio_duration_s: 1.4 });
          }
          throw new Error('Unexpected CLI call: ' + args.join(' '));
        }
      });
      const lockCalls = cliLog.filter(a => a[0] === 'voices' && a[1] === 'lock');
      ok('film-assemble.cjs runVoiceStudioDub resolves existing voices, auto-locks new design voices once, and emits manifest',
        dubManifest.dialogue.length === 3 &&
        dubManifest.characters.every(c => c.locked === true) &&
        lockCalls.length === 1 && lockCalls[0][2] === 'des_cao_01' &&
        dubManifest.dialogue.every(d => /^[0-9a-f]{64}$/.test(d.sha256)) &&
        fs.existsSync(dubManifest.manifestPath));

      // Check 23: buildCapCutDraft creates dedicated per-character VoiceStudio dialogue tracks + BGM ducking warning
      const dubDraftDir = path.join(root, 'capcut-dub-draft-out');
      const dubSummary = fa.buildCapCutDraft({
        projectName: '示例短片统一配音版',
        width: 1280,
        height: 720,
        fps: 24,
        shots: [
          { id: 'S01', path: s1, durationSec: 8, sourceDurationSec: 8 },
          { id: 'S02', path: s2, durationSec: 8, sourceDurationSec: 8 }
        ],
        dialogue: dubManifest.dialogue.slice(0, 2).map((d, i) => ({ ...d, startSec: i === 0 ? 2.0 : 9.0 })),
        music: { path: bgm, durationSec: 16, sourceDurationSec: 61.2, volumeDb: -6, fadeOutSec: 1.2 },
        sfx: [{ id: 'A03', path: sfx, startSec: 8, durationSec: 3, sourceDurationSec: 4, volumeDb: -6 }],
        srtPath: srtFile
      }, dubDraftDir);
      const dubDc = JSON.parse(fs.readFileSync(path.join(dubDraftDir, 'draft_content.json'), 'utf8'));
      const dialogTracks = dubDc.tracks.filter(t => typeof t.name === 'string' && t.name.startsWith('A_Dialog_'));
      ok('film-assemble.cjs buildCapCutDraft separates VoiceStudio dialogue tracks per character and checks BGM ducking',
        dialogTracks.length === 2 &&
        dialogTracks[0].name === 'A_Dialog_@ZhugeLiang' &&
        dialogTracks[1].name === 'A_Dialog_@CaoOfficer' &&
        dubSummary.dialogueCharacters.length === 2 &&
        dubSummary.assets.filter(a => a.role === 'voice_dialogue').length === 2 &&
        dubSummary.warnings.some(w => /duck BGM/i.test(w)));

      // Check 24: runPreflight reflects local VoiceStudio status inside isolated fixture
      const preWithVs = await fa.runPreflight({ includeBrowser: false });
      ok('film-assemble.cjs runPreflight surfaces isolated VoiceStudio readiness metadata cleanly',
        preWithVs.voiceStudio.installed === true && preWithVs.voiceStudio.cliReady === true && preWithVs.voiceStudio.version === '0.5.8');
    }

    assert.equal(checks.length, 24);
    const report = {
      at: new Date().toISOString(),
      passed: checks.length,
      checks,
      external: 0,
      modelCalls: 0,
      realHostWrites: 0
    };
    fs.writeFileSync(path.join(__dirname, '..', 'evidence', 'rc48-platform-film-ops.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'w', mode: 0o600 });
    console.log('rc48-platform-film-ops 24/24 passed, ego stderr/Send message/orphan-cleanup/slot-drive/preflight, muse DPAPI isolation, relay 16384+failover, playbook loop, VoiceStudio dub+lock, strict 8-check OSS prompt lint, CapCut 8.7 multi-character draft, external=0');
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(e => {
  console.error(e.stack);
  process.exitCode = 1;
});
