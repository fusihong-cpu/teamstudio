'use strict';
// Loopback host for R4 UX E2E tests.
// Delegates studio persistence to unmodified app/server/index.js inside an isolated root,
// while providing local simulated relay/trace/recovery endpoints with zero external calls.
const http = require('node:http');
const fs = require('node:fs');
const p = require('node:path');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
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

const sha = v => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');

const ctrl = {
  saveDelayMs: 0,
  failNextSave: false,
  staleListTeams: false,
  interceptDelayMs: 0,
  relayMode: 'simulate', // 'simulate' | 'intercept' | 'ticket_mismatch' | 'rpc_error'
  httpErrorOp: '',
  nextRecoverOutcome: 'succeeded', // 'succeeded' | 'blocked'
};

const simJobs = new Map();
const simTraces = new Map();
const jobOrder = [];

function logEvent(entry) {
  fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
}

function buildSimJob(team, task, mode = 'succeeded', parentJob = null) {
  const id = randomUUID();
  const baseMs = Date.parse('2026-12-17T08:00:00.000Z') + jobOrder.length * 60000;
  const iso = offsetMs => new Date(baseMs + offsetMs).toISOString();
  const stages = [];
  const rows = [{ type: 'created', at: iso(0), stage: -1, index: -1, message: '任务已在本机登记（本地模拟）' }];
  let blockedAt = -1;

  for (let si = 0; si < team.stages.length; si++) {
    const st = team.stages[si];
    const t0 = 1000 + si * 5000;
    const t1 = t0 + 4000;
    const simRoles = [];
    let stageStatus = 'succeeded';

    if (mode === 'interrupted_muse' && si === 2) {
      blockedAt = si;
      stageStatus = 'failed';
      const r = st.roles[0];
      simRoles.push({
        id: r.id,
        name: r.name,
        node: r.node,
        model: r.model || '',
        access: r.access || '只读',
        status: 'failed',
        startedAt: iso(t0),
        endedAt: iso(t1),
        taskPhase: 'pollingDrive',
        reason: 'Drive 云队列轮询超时，未收到完整回件（本地模拟中断，原外部请求未重发）',
        ...(r.artifactSpec ? { artifactSpec: r.artifactSpec } : {}),
      });
      rows.push({ type: 'started', at: iso(t0), stage: si, index: 0, message: '开始本机处理' });
      rows.push({ type: 'failed', at: iso(t1), stage: si, index: 0, message: 'Drive 云队列轮询超时，已保留断点' });
    } else if (mode === 'interrupted_muse' && si > 2) {
      stageStatus = 'failed';
      for (const [ri, r] of st.roles.entries()) {
        simRoles.push({
          id: r.id,
          name: r.name,
          node: r.node,
          model: r.model || '',
          access: r.access || '只读',
          status: 'failed',
          ...(r.gate ? { gate: true } : {}),
          reason: '前序阶段未完成，本岗位尚未启动',
        });
      }
    } else if (parentJob && si < 2) {
      // Carried over from parent job
      for (const [ri, r] of st.roles.entries()) {
        const orig = parentJob.stages[si].roles[ri];
        const cloned = structuredClone(orig);
        delete cloned.startedAt;
        delete cloned.intake;
        cloned.carried = { source: parentJob.id, at: iso(500), digest: orig.resultDigest };
        simRoles.push(cloned);
        rows.push({ type: 'carried', at: iso(500), stage: si, index: ri, message: '沿用已核对的原件，本次未调用', digest: orig.resultDigest });
      }
    } else if (mode === 'blocked_after_resume' && si === 3) {
      stageStatus = 'blocked';
      const r = st.roles[0];
      simRoles.push({
        id: r.id,
        name: r.name,
        node: r.node,
        model: r.model || '',
        access: r.access || '只读',
        gate: true,
        verdict: 'reject',
        status: 'blocked',
        startedAt: iso(t0),
        endedAt: iso(t1),
        reason: '独立验收退回：恢复后的交付与预期摘要存在偏差，已阻止放行',
        text: '复核退回：恢复后仍需人工核对。',
        resultDigest: sha(id + ':' + si + ':reject'),
      });
      rows.push({ type: 'started', at: iso(t0), stage: si, index: 0, message: '开始独立复核' });
      rows.push({ type: 'blocked', at: iso(t1), stage: si, index: 0, message: '复核退回，已阻止后续派发' });
    } else {
      for (const [ri, r] of st.roles.entries()) {
        const digest = sha(id + ':' + si + ':' + ri + ':' + r.node);
        const roleObj = {
          id: r.id,
          name: r.name,
          node: r.node,
          model: r.model || '',
          access: r.access || '只读',
          status: 'succeeded',
          startedAt: iso(t0),
          endedAt: iso(t1),
          text: `${r.name}（${r.node}）本地模拟完成：${task.slice(0, 40)}`,
          resultDigest: digest,
          intake: { at: iso(t0), previous: si > 0 ? sha(id + ':stage:' + (si - 1)) : '', input: sha(task + ':' + si) },
          ...(r.dispatchNode ? { dispatchNode: r.dispatchNode, dispatchModel: r.dispatchModel || '' } : {}),
          ...(r.gate ? { gate: true, verdict: 'approve' } : {}),
          ...(r.artifactSpec ? { artifactSpec: r.artifactSpec } : {}),
        };
        if (r.model === 'gemini-ego') {
          roleObj.taskOrder = 'ego-' + id.slice(0, 8);
          roleObj.webTaskModel = 'gemini-ego';
          roleObj.webReceipt = {
            slot: r.node,
            director: r.dispatchNode || 'codex_main',
            receiptId: 'drive-rcpt-' + id.slice(0, 8),
            recovered: !!parentJob,
          };
        }
        if (r.artifactSpec) {
          roleObj.artifact = {
            filename: r.artifactSpec.filename || 'timeline.tsv',
            format: r.artifactSpec.format || 'tsv',
            bytes: 128,
            sha256: sha(id + ':tsv:' + JSON.stringify(r.artifactSpec)),
            verified: true,
            source: 'local-loopback-drive',
            tsv: {
              rows: r.artifactSpec.rows || 2,
              columns: r.artifactSpec.columns || 4,
              durationMs: r.artifactSpec.durationMs || 10000,
              cutPointsMs: r.artifactSpec.cutPointsMs || [4000],
            },
          };
        }
        simRoles.push(roleObj);
        rows.push({ type: 'started', at: iso(t0), stage: si, index: ri, message: '开始本机处理' });
        rows.push({ type: r.gate ? 'approved' : 'result', at: iso(t1), stage: si, index: ri, message: r.gate ? '独立复核通过' : '本地模拟交付完成', digest });
      }
      rows.push({ type: 'sealed', at: iso(t1 + 100), stage: si, index: -1, message: '上游交付已校验并保存', digest: sha(id + ':stage:' + si) });
    }

    stages.push({
      id: st.id,
      name: st.name,
      status: stageStatus,
      startedAt: iso(t0),
      endedAt: stageStatus === 'succeeded' || blockedAt === si ? iso(t1) : undefined,
      roles: simRoles,
      ...(stageStatus === 'succeeded' ? { receipt: { at: iso(t1 + 100), digest: sha(id + ':stage:' + si) } } : {}),
    });
  }

  const finalStatus = mode === 'interrupted_muse' ? 'failed' : mode === 'blocked_after_resume' ? 'blocked' : 'succeeded';
  const job = {
    id,
    teamId: team.id,
    teamName: team.name,
    goal: team.goal,
    task,
    status: finalStatus,
    recordFormat: 4,
    deliveryProtocol: 1,
    createdAt: iso(0),
    startedAt: iso(500),
    endedAt: iso(team.stages.length * 5000),
    ...(finalStatus === 'failed' ? { reason: 'Muse 云端交付阶段中断，可从断点只读恢复并接力。' } : {}),
    ...(finalStatus === 'blocked' ? { reason: '恢复后独立验收退回，未通过放行。' } : {}),
    ...(parentJob ? { parent: { id: parentJob.id, digest: sha(parentJob.id) } } : {}),
    stages,
  };

  rows.push({
    type: finalStatus === 'succeeded' ? 'done' : finalStatus,
    at: job.endedAt,
    stage: -1,
    index: -1,
    message: finalStatus === 'succeeded' ? '本次运行已完成' : job.reason,
  });

  const trace = {
    id,
    format: 4,
    accepted: stages.flatMap(s => s.roles).filter(r => !r.carried && r.intake).length,
    verified: stages.filter(s => s.status === 'succeeded').length,
    missing: [],
    reconciliation: [],
    rows,
  };

  simJobs.set(id, job);
  simTraces.set(id, trace);
  jobOrder.unshift(id);
  return job;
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
          if (typeof body.relayMode === 'string') ctrl.relayMode = body.relayMode;
          if (typeof body.httpErrorOp === 'string') ctrl.httpErrorOp = body.httpErrorOp;
          if (typeof body.nextRecoverOutcome === 'string') ctrl.nextRecoverOutcome = body.nextRecoverOutcome;
          if (body.seedInterruptedTeamId) {
            const loaded = await serverIndex.call({ name: 'load_studio', arguments: {} }, true);
            const team = loaded.structuredContent.data.teams.find(t => t.id === body.seedInterruptedTeamId);
            if (!team) return reply(404, 'application/json; charset=utf-8', JSON.stringify({ error: 'team not found' }));
            const job = buildSimJob(team, body.seedTask || '模拟断点中断与恢复测试任务', 'interrupted_muse');
            return reply(200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, jobId: job.id }));
          }
          if (body.reset === true) {
            ctrl.saveDelayMs = 0;
            ctrl.failNextSave = false;
            ctrl.staleListTeams = false;
            ctrl.interceptDelayMs = 0;
            ctrl.relayMode = 'simulate';
            ctrl.httpErrorOp = '';
            ctrl.nextRecoverOutcome = 'succeeded';
          }
          return reply(200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, ctrl }));
        }

        if (req.method === 'POST' && req.url === '/rpc') {
          const { name, arguments: args = {} } = body;
          if (typeof name !== 'string') {
            return reply(400, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: 'bad op' }] }));
          }
          if (ctrl.httpErrorOp && ctrl.httpErrorOp === name) {
            ctrl.httpErrorOp = '';
            logEvent({ op: name, simulatedHttpError: true, request: args });
            return reply(500, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: 'simulated 500' }] }));
          }
          if (name === 'run_relay_teams') {
            if (ctrl.interceptDelayMs > 0) await pause(ctrl.interceptDelayMs);
            if (ctrl.relayMode === 'intercept') {
              const err = { isError: true, content: [{ type: 'text', text: '隔离测试已截停：已捕获 run_relay_teams 请求，未转发至真实执行器。' }] };
              logEvent({ op: name, intercepted: true, request: args, response: err });
              return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
            }
            if (ctrl.relayMode === 'ticket_mismatch') {
              const err = { isError: true, content: [{ type: 'text', text: '工单错配：提交的团队配置、交付规格或路由与本机已保存工单不一致，已拒绝启动。' }] };
              logEvent({ op: name, simulatedTicketMismatch: true, request: args, response: err });
              return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
            }
            if (ctrl.relayMode === 'rpc_error') {
              const err = { isError: true, content: [{ type: 'text', text: '本地模拟 RPC 异常：通道暂时不可达，请核对运行记录勿重复派单。' }] };
              logEvent({ op: name, simulatedRpcError: true, request: args, response: err });
              return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
            }
            const loaded = await serverIndex.call({ name: 'load_studio', arguments: {} }, true);
            const sc = loaded.structuredContent;
            if (args.revision !== sc.revision) {
              const err = { isError: true, content: [{ type: 'text', text: '工单错配：版本已过期（预期 ' + sc.revision + '，收到 ' + args.revision + '）。' }] };
              logEvent({ op: name, simulatedTicketMismatch: true, request: args, response: err });
              return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
            }
            const created = [];
            for (const tid of args.teams || []) {
              const team = sc.data.teams.find(t => t.id === tid);
              if (!team) {
                const err = { isError: true, content: [{ type: 'text', text: '工单错配：未找到团队 ' + tid }] };
                return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
              }
              const job = buildSimJob(team, args.task, 'succeeded');
              created.push({ id: job.id, teamName: team.name, status: job.status });
            }
            const out = { structuredContent: { jobs: created } };
            logEvent({ op: name, simulated: true, request: args, response: out });
            return reply(200, 'application/json; charset=utf-8', JSON.stringify(out));
          }
          if (name.startsWith('run_') || name === 'workflow_dispatch' || name === 'workflow_trial') {
            if (ctrl.interceptDelayMs > 0) await pause(ctrl.interceptDelayMs);
            const err = { isError: true, content: [{ type: 'text', text: '隔离测试已截停：已捕获 ' + name + ' 请求。' }] };
            logEvent({ op: name, intercepted: true, request: args, response: err });
            return reply(200, 'application/json; charset=utf-8', JSON.stringify(err));
          }
          if (name === 'list_team_runs') {
            const jobs = jobOrder.map(id => {
              const j = simJobs.get(id);
              const { stages, goal, ...meta } = j;
              return { ...meta, task: meta.task.slice(0, 150), stageCount: stages.length, stagesDone: stages.filter(s => s.status === 'succeeded').length };
            });
            return reply(200, 'application/json; charset=utf-8', JSON.stringify({ structuredContent: { jobs, unreadable: 0 } }));
          }
          if (name === 'team_status') {
            const j = simJobs.get(args.id);
            if (!j) return reply(200, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: '未找到可读取的运行记录。' }] }));
            return reply(200, 'application/json; charset=utf-8', JSON.stringify({ structuredContent: j }));
          }
          if (name === 'team_trace') {
            const t = simTraces.get(args.id);
            if (!t) return reply(200, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: '无法核对该运行的交接记录。' }] }));
            return reply(200, 'application/json; charset=utf-8', JSON.stringify({ structuredContent: t }));
          }
          if (name === 'recover_relay') {
            const parent = simJobs.get(args.id);
            if (!parent) return reply(200, 'application/json; charset=utf-8', JSON.stringify({ isError: true, content: [{ type: 'text', text: '原运行不存在。' }] }));
            const loaded = await serverIndex.call({ name: 'load_studio', arguments: {} }, true);
            const team = loaded.structuredContent.data.teams.find(t => t.id === parent.teamId) || { id: parent.teamId, name: parent.teamName, goal: parent.goal, stages: parent.stages };
            const outcome = ctrl.nextRecoverOutcome === 'blocked' ? 'blocked_after_resume' : 'succeeded';
            const child = buildSimJob(team, parent.task, outcome, parent);
            const pt = simTraces.get(parent.id);
            pt.continuation = { id: child.id, carried: 2 };
            logEvent({ op: 'recover_relay', request: args, childId: child.id, outcome });
            return reply(200, 'application/json; charset=utf-8', JSON.stringify({ structuredContent: { id: child.id, teamName: child.teamName, status: child.status } }));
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
