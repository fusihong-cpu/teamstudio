'use strict';
// Genuine interactive Codex CLI (ConPTY) carrier for relays that strictly admit
// official interactive coding clients. Zero client spoofing:
// runs the verified installed codex.exe in a locked-down disposable CODEX_HOME
// outside %TEMP%, with stream_max_retries=0, read-only sandbox, and zero tools/MCP.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const helperScript = path.join(__dirname, 'codex-conpty-helper.py');
const acceptedModel = /^[a-z0-9][a-z0-9_.:-]{0,89}$/i;
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  path.isAbsolute(a) && path.isAbsolute(b) && path.relative(a, b) === '';

const ALL_CODES = new Set([
  'DSH_PREFLIGHT', 'DSH_NETWORK_UNKNOWN', 'DSH_HTTP_STATUS', 'DSH_SSE_INCOMPLETE',
  'DSH_SSE_INVALID', 'DSH_MODEL_MISMATCH', 'DSH_REDACTED', 'DSH_TIMEOUT',
  'DSH_OUTPUT_INVALID', 'DSH_EXIT', 'DSH_CLEANUP_BUSY', 'DSH_ABORTED', 'DSH_UNKNOWN'
]);
const diagnostics = new WeakMap();

function normalizeDiagnostic(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  if (typeof d.code !== 'string' || !ALL_CODES.has(d.code)) return null;
  if (!Number.isInteger(d.attempts) || d.attempts < 0 || d.attempts > 9) return null;
  if (d.httpStatus !== null && (!Number.isInteger(d.httpStatus) || d.httpStatus < 100 || d.httpStatus > 599)) return null;
  if (!Number.isInteger(d.frames) || d.frames < 0 || d.frames > 65535) return null;
  return Object.freeze({ code: d.code, attempts: d.attempts, httpStatus: d.httpStatus, frames: d.frames });
}

function formatDiagnostic(d) {
  const s = d.httpStatus === null ? '' : `，HTTP ${d.httpStatus}`;
  const a = `已发请求 ${d.attempts}`;
  switch (d.code) {
    case 'DSH_PREFLIGHT': return `Codex 中转本地预检未通过（DSH_PREFLIGHT，${a}）。请核对原单，未重发。`;
    case 'DSH_NETWORK_UNKNOWN': return `Codex 中转网络连接异常（DSH_NETWORK_UNKNOWN，${a}）。请核对原单，未重发。`;
    case 'DSH_HTTP_STATUS': return `Codex 中转上游状态异常（DSH_HTTP_STATUS，${a}${s}）。请核对原单，未重发。`;
    case 'DSH_MODEL_MISMATCH': return `Codex 中转返回模型与授权不一致（DSH_MODEL_MISMATCH，${a}${s}）。请核对原单，未重发。`;
    case 'DSH_REDACTED': return `Codex 中转回件触发敏感信息拦截（DSH_REDACTED，${a}${s}）。请核对原单，未重发。`;
    case 'DSH_TIMEOUT': return `Codex 中转执行超时（DSH_TIMEOUT，${a}${s}）。请核对原单，未重发。`;
    case 'DSH_OUTPUT_INVALID': return `Codex 中转输出核验未通过（DSH_OUTPUT_INVALID，${a}${s}）。请核对原单，未重发。`;
    case 'DSH_EXIT': return `Codex 中转进程异常退出（DSH_EXIT，${a}${s}）。请核对原单，未重发。`;
    case 'DSH_CLEANUP_BUSY': return `Codex 中转隔离目录暂被占用，已停止（DSH_CLEANUP_BUSY，${a}${s}）。请核对原单，未重发。`;
    case 'DSH_ABORTED': return `Codex 中转已取消（DSH_ABORTED，${a}${s}）。请核对原单，未重发。`;
    default: return 'Codex 中转未确认本次完成（DSH_UNKNOWN）。请核对原单，未重发。';
  }
}

function makeFailure(raw, aborted = false) {
  const diag = normalizeDiagnostic(raw) || Object.freeze({
    code: aborted ? 'DSH_ABORTED' : 'DSH_UNKNOWN', attempts: 0, httpStatus: null, frames: 0
  });
  const err = new Error(formatDiagnostic(diag));
  if (aborted || diag.code === 'DSH_ABORTED') err.name = 'AbortError';
  err.dshCode = diag.code;
  err.dshDiagnostic = diag;
  diagnostics.set(err, diag);
  return err;
}

function publicFailure(e) {
  if (e && typeof e === 'object' && diagnostics.has(e)) return makeFailure(diagnostics.get(e), e.name === 'AbortError');
  if (e?.name === 'AbortError') return makeFailure({ code: 'DSH_ABORTED', attempts: 0, httpStatus: null, frames: 0 }, true);
  return makeFailure({ code: 'DSH_UNKNOWN', attempts: 0, httpStatus: null, frames: 0 }, false);
}

const check = v => { if (!v) throw Error('CODEX_PREFLIGHT'); };

function checkedFile(file) {
  const s = fs.lstatSync(file);
  check(s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && samePath(fs.realpathSync.native(file), file));
  return file;
}

function installedCodex() {
  const npm = path.join(process.env.APPDATA || '', 'npm');
  const root = fs.realpathSync.native(npm);
  const customNpm = String(process.env.TEAMSTUDIO_NPM_PREFIX || '').trim();
  check(samePath(root, npm) || (customNpm && path.isAbsolute(customNpm) && samePath(root, customNpm)));
  const pkg = path.join(root, 'node_modules', '@openai', 'codex');
  const meta = JSON.parse(fs.readFileSync(checkedFile(path.join(pkg, 'package.json')), 'utf8'));
  check(meta.name === '@openai/codex' && typeof meta.version === 'string' && /^\d+\.\d+\.\d+/.test(meta.version));
  const exe = path.join(
    pkg, 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'
  );
  return checkedFile(exe);
}

function findPython() {
  const candidates = [];
  for (const part of String(process.env.PATH || '').split(path.delimiter)) {
    const trimmed = part.trim().replace(/^"|"$/g, '');
    if (trimmed) candidates.push(path.join(trimmed, 'python.exe'));
  }
  const userProfile = process.env.USERPROFILE || '';
  if (path.isAbsolute(userProfile)) {
    candidates.push(path.join(userProfile, 'miniconda3', 'python.exe'));
  }
  for (const cand of candidates) {
    try {
      if (!fs.existsSync(cand)) continue;
      const real = fs.realpathSync.native(cand);
      const st = fs.lstatSync(real);
      if (st.isFile() && !st.isSymbolicLink() && st.size > 0 && !/\\windowsapps\\/i.test(real) &&
          path.basename(real).toLowerCase() === 'python.exe') {
        return real;
      }
    } catch {}
  }
  throw Error('PYTHON_NOT_FOUND');
}

function buildConfigToml(endpoint, model, workDir, opts = {}) {
  const ws = opts?.workspaceWrite === true;
  const lines = [
    'model_provider = "OpenAI"',
    'model = ' + JSON.stringify(model),
    'approval_policy = "never"',
    'sandbox_mode = ' + JSON.stringify(ws ? 'workspace-write' : 'read-only'),
    'check_for_update_on_startup = false',
    'web_search = "disabled"',
    'project_doc_max_bytes = 0',
    'notify = []',
    ''
  ];
  if (ws) {
    lines.push('[sandbox_workspace_write]', 'network_access = true', '');
  }
  lines.push(
    '[mcp_servers]',
    '',
    '[plugins]',
    '',
    '[features]',
    'apps = false',
    'plugins = false',
    'hooks = false',
    'memories = false',
    'multi_agent = false',
    'shell_tool = ' + (ws ? 'true' : 'false'),
    'unified_exec = ' + (ws ? 'true' : 'false'),
    '',
    '[model_providers.OpenAI]',
    'name = "OpenAI"',
    'base_url = ' + JSON.stringify(endpoint),
    'wire_api = "responses"',
    'requires_openai_auth = true',
    'stream_max_retries = 0',
    '',
    '[projects.' + JSON.stringify(workDir) + ']',
    'trust_level = "trusted"'
  );
  return lines.join('\n') + '\n';
}

function collectRolloutRows(sessionsDir) {
  const rows = [];
  if (!fs.existsSync(sessionsDir)) return rows;
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (/^rollout-.*\.jsonl$/.test(entry.name)) {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.nlink !== 1 || st.size > 2 * 1024 * 1024) continue;
        for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
          const t = line.trim();
          if (!t) continue;
          try { rows.push(JSON.parse(t)); } catch {}
        }
      }
    }
  };
  walk(sessionsDir);
  return rows;
}

function extractHttpStatus(text) {
  if (!text) return null;
  const clean = String(text)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, ' ')
    .replace(/\x1b\[[0-9;?<>!=]*[a-zA-Z~]/g, ' ');
  const patterns = [
    /\bunexpected status\s+([45]\d{2})\b/i,
    /\bHTTP\s+([45]\d{2})\b/i,
    /\bstatus(?:_code| code)?[:=\s]+([45]\d{2})\b/i,
    /\b(401|403|404|408|429|500|502|503|504)\s+(?:Unauthorized|Forbidden|Not Found|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b/i
  ];
  for (const re of patterns) {
    const m = re.exec(clean);
    if (m) {
      const code = Number(m[1]);
      if (code >= 400 && code <= 599) return code;
    }
  }
  return null;
}

function parseRolloutOutcome(rows, model, key, hostname, ptyTail, opts = {}) {
  const allowToolCalls = opts?.allowToolCalls === true;
  let seenModel = null;
  let completedText = null;
  let usage = {};
  let sawToolCall = false;
  let toolCalls = 0;
  const errorTexts = [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.type === 'turn_context' && typeof row.payload?.model === 'string') {
      seenModel = row.payload.model;
    }
    if (row.type === 'response_item') {
      const rt = row.payload?.type;
      if (rt === 'function_call' || rt === 'custom_tool_call' || rt === 'web_search_call' || rt === 'local_shell_call') {
        sawToolCall = true;
        toolCalls++;
      }
    }
    if (row.type === 'event_msg' && row.payload) {
      const p = row.payload;
      if (p.type === 'task_complete' && typeof p.last_agent_message === 'string') {
        completedText = p.last_agent_message;
      } else if (p.type === 'token_count' && p.info) {
        const u = p.info.last_token_usage || p.info.total_token_usage;
        if (u && typeof u === 'object') {
          usage = Object.fromEntries(
            ['input_tokens', 'output_tokens', 'total_tokens']
              .filter(k => Number.isSafeInteger(u[k]) && u[k] >= 0)
              .map(k => [k, u[k]])
          );
        }
      } else if (p.type === 'error' || p.type === 'turn_aborted') {
        if (typeof p.message === 'string') errorTexts.push(p.message);
        if (typeof p.reason === 'string') errorTexts.push(p.reason);
      }
    }
  }

  if (sawToolCall && !allowToolCalls) {
    return { ok: false, diag: { code: 'DSH_OUTPUT_INVALID', attempts: 1, httpStatus: 200, frames: 0 } };
  }
  if (completedText !== null) {
    if (completedText.includes(key) || completedText.toLowerCase().includes(hostname.toLowerCase())) {
      return { ok: false, diag: { code: 'DSH_REDACTED', attempts: 1, httpStatus: 200, frames: 0 } };
    }
    if (seenModel !== model) {
      return { ok: false, diag: { code: 'DSH_MODEL_MISMATCH', attempts: 1, httpStatus: 200, frames: 0 } };
    }
    const trimmed = completedText.trim();
    if (!trimmed || trimmed.length > 32000 || trimmed.includes('\0')) {
      return { ok: false, diag: { code: 'DSH_OUTPUT_INVALID', attempts: 1, httpStatus: 200, frames: 0 } };
    }
    return { ok: true, result: allowToolCalls ? { text: trimmed, model, usage, toolCalls, workspaceWrite: true } : { text: trimmed, model, usage } };
  }

  const combinedDiag = errorTexts.join('\n') + '\n' + String(ptyTail || '');
  const status = extractHttpStatus(combinedDiag);
  if (status !== null) {
    return { ok: false, diag: { code: 'DSH_HTTP_STATUS', attempts: 1, httpStatus: status, frames: 0 } };
  }
  if (/tls|certificate|connection refused|dns|econnreset|network|connect error|stream disconnected/i.test(combinedDiag)) {
    return { ok: false, diag: { code: 'DSH_NETWORK_UNKNOWN', attempts: 1, httpStatus: null, frames: 0 } };
  }
  return { ok: false, diag: { code: 'DSH_EXIT', attempts: rows.length > 0 ? 1 : 0, httpStatus: null, frames: 0 } };
}

function spawnHelper({ pythonExe, spec, env, signal, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const proc = cp.spawn(pythonExe, ['-I', '-B', '-X', 'utf8', checkedFile(helperScript)], {
      cwd: spec.cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore']
    });
    let settled = false;
    let timedOut = false;
    let aborted = false;
    const killTree = () => {
      if (proc.pid && proc.exitCode === null) {
        const taskkill = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        cp.execFile(taskkill, ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 3500 }, () => {
          if (proc.exitCode === null) try { proc.kill(); } catch {}
        });
      }
    };
    const finish = (ok, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      ok ? resolve(val) : reject(val);
    };
    const onAbort = () => { aborted = true; killTree(); };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs + 5000);
    signal?.addEventListener('abort', onAbort, { once: true });
    proc.once('error', () => finish(false, { code: 'DSH_EXIT', timedOut: false, aborted }));
    proc.stdin.on('error', () => {});
    proc.once('close', exitCode => finish(true, { exitCode, timedOut, aborted }));
    if (signal?.aborted) {
      aborted = true;
      killTree();
      return;
    }
    proc.stdin.end(JSON.stringify(spec), 'utf8');
  });
}

async function runCodexRelay({ endpoint, key, model, prompt, responses = true, signal, timeoutMs = 70000, maxPromptLength = 1300, workspaceWrite = false, workDir: explicitWorkDir = null, addDirs = [] }) {
  let dir = null;
  let storageBase = null;
  let stage = 'preflight';
  let lastDiag = null;
  try {
    signal?.throwIfAborted();
    const url = new URL(endpoint);
    const ws = workspaceWrite === true;
    const maxTimeout = ws ? 600000 : 180000;
    const dshHelpers = ws ? require('./dsh-harness.cjs') : null;
    const validatedWorkDir = ws ? dshHelpers.validateWorkspaceDir(explicitWorkDir) : null;
    const validatedAddDirs = ws ? (Array.isArray(addDirs) ? addDirs : []).map(d => dshHelpers.validateWorkspaceDir(d)) : [];
    check(
      url.protocol === 'https:' &&
      url.origin + '/v1' === endpoint &&
      !url.username && !url.password &&
      typeof key === 'string' && /^[A-Za-z0-9_.:-]{6,1024}$/.test(key) &&
      responses === true &&
      typeof model === 'string' && acceptedModel.test(model) &&
      Number.isInteger(maxPromptLength) && maxPromptLength >= 1 && maxPromptLength <= 24000 &&
      typeof prompt === 'string' && prompt.trim().length > 0 && prompt.length <= maxPromptLength &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(prompt) &&
      !prompt.includes(key) &&
      Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= maxTimeout
    );

    const codexExe = installedCodex();
    const pythonExe = findPython();
    checkedFile(helperScript);

    // CODEX_HOME MUST sit outside %TEMP% (codex.exe 0.177.3 rejects/warns on %TEMP%).
    const storeRoot = process.env.STUDIO_STORAGE_ROOT || process.env.LOCALAPPDATA;
    check(typeof storeRoot === 'string' && path.isAbsolute(storeRoot));
    const storeDir = path.join(storeRoot, 'TeamStudioLocal');
    if (!fs.existsSync(storeDir)) fs.mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    const storeSt = fs.lstatSync(storeDir);
    storageBase = fs.realpathSync.native(storeDir);
    check(storeSt.isDirectory() && !storeSt.isSymbolicLink() && samePath(storageBase, storeDir));
    dir = fs.mkdtempSync(path.join(storageBase, 'tmp-codex-'));
    check(samePath(fs.realpathSync.native(dir), dir) && samePath(path.dirname(dir), storageBase));

    const mkSub = name => {
      const p = path.join(dir, name);
      fs.mkdirSync(p, { mode: 0o700 });
      return p;
    };
    const homeDir = mkSub('home');
    const codexHome = mkSub('codex-home');
    const workDir = ws ? validatedWorkDir : mkSub('work');
    const tmpDir = mkSub('tmp');
    const resultFile = path.join(dir, 'pty-result.json');

    fs.writeFileSync(path.join(codexHome, 'config.toml'), buildConfigToml(endpoint, model, workDir, { workspaceWrite: ws }), { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: key }), { flag: 'wx', mode: 0o600 });

    const env = {};
    for (const k of ['SystemRoot', 'WINDIR', 'SystemDrive', 'ComSpec', 'OS', 'PATHEXT', 'PROCESSOR_ARCHITECTURE']) {
      if (process.env[k]) env[k] = process.env[k];
    }
    if (ws) {
      Object.assign(env, dshHelpers.safeMediaEnv());
    }
    Object.assign(env, {
      HOME: homeDir,
      USERPROFILE: homeDir,
      APPDATA: mkSub('roaming'),
      LOCALAPPDATA: mkSub('local'),
      TEMP: tmpDir,
      TMP: tmpDir,
      TMPDIR: tmpDir,
      CODEX_HOME: codexHome,
      TERM: 'xterm-256color',
      NO_COLOR: '1',
      PATH: ws
        ? dshHelpers.buildWorkspacePath([path.dirname(codexExe), path.dirname(pythonExe)])
        : [path.dirname(codexExe), path.join(env.SystemRoot || 'C:\\Windows', 'System32')].join(path.delimiter)
    });

    const addDirArgs = [];
    for (const d of validatedAddDirs) addDirArgs.push('--add-dir', d);
    const args = ws
      ? ['--no-daemon', '--no-alt-screen', '-s', 'workspace-write', '-a', 'never', '-C', workDir, ...addDirArgs, '-m', model, '--', prompt]
      : ['--no-daemon', '--no-alt-screen', '-s', 'read-only', '-a', 'never', '-m', model, '--', prompt];
    const spec = { exe: codexExe, args, cwd: workDir, codexHome, timeoutMs, resultFile };

    stage = 'spawn';
    const runRes = await spawnHelper({ pythonExe, spec, env, signal, timeoutMs });
    if (signal?.aborted || runRes.aborted) {
      lastDiag = { code: 'DSH_ABORTED', attempts: 1, httpStatus: null, frames: 0 };
      throw makeFailure(lastDiag, true);
    }

    let helperOut = null;
    if (fs.existsSync(resultFile)) {
      try {
        checkedFile(resultFile);
        helperOut = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      } catch {}
    }

    const rows = collectRolloutRows(path.join(codexHome, 'sessions'));
    const parsed = parseRolloutOutcome(rows, model, key, url.hostname, helperOut?.ptyTail || '', { allowToolCalls: ws });
    if (parsed.ok) return parsed.result;

    if (runRes.timedOut || helperOut?.timedOut) {
      if (parsed.diag.code === 'DSH_HTTP_STATUS') {
        lastDiag = parsed.diag;
      } else {
        lastDiag = { code: 'DSH_TIMEOUT', attempts: 1, httpStatus: null, frames: 0 };
      }
      throw makeFailure(lastDiag, false);
    }
    lastDiag = parsed.diag;
    throw makeFailure(lastDiag, false);
  } catch (e) {
    if (e && diagnostics.has(e)) throw e;
    if (signal?.aborted || e?.name === 'AbortError') {
      lastDiag = { code: 'DSH_ABORTED', attempts: stage === 'preflight' ? 0 : 1, httpStatus: null, frames: 0 };
      throw makeFailure(lastDiag, true);
    }
    if (stage === 'preflight') {
      lastDiag = { code: 'DSH_PREFLIGHT', attempts: 0, httpStatus: null, frames: 0 };
      throw makeFailure(lastDiag, false);
    }
    lastDiag = { code: 'DSH_EXIT', attempts: 1, httpStatus: null, frames: 0 };
    throw makeFailure(lastDiag, false);
  } finally {
    if (dir && storageBase && fs.existsSync(dir)) {
      if (samePath(path.dirname(dir), storageBase) && /^tmp-codex-[A-Za-z0-9]{6}$/.test(path.basename(dir)) && samePath(fs.realpathSync.native(dir), dir)) {
        try {
          fs.rmSync(dir, { recursive: true, force: false, maxRetries: 6, retryDelay: 150 });
        } catch {
          const d = lastDiag || { code: 'DSH_CLEANUP_BUSY', attempts: 1, httpStatus: null, frames: 0 };
          throw makeFailure({ ...d, code: 'DSH_CLEANUP_BUSY' }, false);
        }
      }
    }
  }
}

module.exports = {
  runCodexRelay,
  publicFailure,
  buildConfigToml,
  parseRolloutOutcome,
  extractHttpStatus
};
