'use strict';
// Engine-native self-evolution playbook loader & gate-verified patch archiver.
// Only touches regular, non-symlink files inside TeamStudioLocal/playbooks/<teamId>.md.
// Never injects or persists credentials, raw URLs with creds, or unapproved patches.
const fs = require('node:fs');
const path = require('node:path');
const lock = require('./studio-lock');

const TEAM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
const MAX_PLAYBOOK_BYTES = 262144;
const MAX_INJECT_CHARS = 2200;
const MAX_PATCH_CHARS = 2400;

function playbooksDir() {
  const root = process.env.STUDIO_STORAGE_ROOT || process.env.LOCALAPPDATA;
  if (!root || !path.isAbsolute(root)) return null;
  return path.join(root, 'TeamStudioLocal', 'playbooks');
}

function safePlaybookFile(teamId) {
  if (typeof teamId !== 'string' || !TEAM_ID_RE.test(teamId)) return null;
  const dir = playbooksDir();
  if (!dir) return null;
  const stDir = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stDir || !stDir.isDirectory() || stDir.isSymbolicLink()) return null;
  const file = path.join(dir, teamId + '.md');
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size === 0 || st.size > MAX_PLAYBOOK_BYTES) {
    return null;
  }
  const realDir = fs.realpathSync.native(dir);
  const realFile = fs.realpathSync.native(file);
  if (path.dirname(realFile) !== realDir) return null;
  return file;
}

function loadContext(teamId, pattern, maxChars = MAX_INJECT_CHARS) {
  try {
    const file = safePlaybookFile(teamId);
    if (!file) return null;
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.trim() || raw.includes('\0') || (pattern && pattern.test(raw))) return null;
    // Extract latest [自进化补丁] section(s) from the tail + concise baseline header if space permits.
    const markerRe = /^###\s*\[自进化补丁\][^\r\n]*/gm;
    const matches = [];
    let m;
    while ((m = markerRe.exec(raw)) !== null) matches.push(m.index);
    let summary = '';
    if (matches.length > 0) {
      const recentStart = matches[Math.max(0, matches.length - 2)];
      summary = raw.slice(recentStart).trim();
    } else {
      summary = raw.trim();
    }
    if (summary.length > maxChars) {
      summary = summary.slice(summary.length - maxChars).trim();
    }
    return summary || null;
  } catch {
    return null;
  }
}

function extractPatch(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const idx = text.search(/(?:^|\n)(?:#{1,4}\s*)?\[自进化补丁\]/);
  if (idx < 0) return null;
  let body = text.slice(idx).trim();
  // Stop if a new unrelated top-level section begins after the patch block.
  const nextSection = body.slice(12).search(/\n#{1,2}\s+(?!\[自进化补丁\])/);
  if (nextSection > 0) body = body.slice(0, nextSection + 12).trim();
  if (body.length < 24) return null;
  if (body.length > MAX_PATCH_CHARS) body = body.slice(0, MAX_PATCH_CHARS).trim();
  return body;
}

function appendApprovedPatch({ teamId, jobId, patchText, pattern }) {
  if (!patchText || typeof jobId !== 'string' || !/^[a-f0-9-]{36}$/i.test(jobId)) return { appended: false, reason: 'invalid_input' };
  const file = safePlaybookFile(teamId);
  if (!file) return { appended: false, reason: 'no_playbook' };
  if (patchText.includes('\0') || (pattern && pattern.test(patchText))) {
    return { appended: false, reason: 'redacted' };
  }
  const existing = fs.readFileSync(file, 'utf8');
  if (existing.includes('job:' + jobId)) return { appended: false, reason: 'duplicate' };
  const stamp = new Date().toISOString().slice(0, 10);
  const normalized = patchText.startsWith('###') ? patchText : `### [自进化补丁] ${stamp} (job:${jobId})\n\n${patchText}`;
  const entry = normalized.includes('job:' + jobId) ? normalized : `${normalized}\n\n<!-- job:${jobId} -->`;
  const updated = existing.trimEnd() + '\n\n---\n\n' + entry + '\n';
  if (Buffer.byteLength(updated, 'utf8') > MAX_PLAYBOOK_BYTES) return { appended: false, reason: 'size_limit' };
  const tmp = file + '.' + jobId.slice(0, 8) + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, updated, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  lock.replaceSynced(tmp, file, updated);
  return { appended: true, file };
}

module.exports = { loadContext, extractPatch, appendApprovedPatch, safePlaybookFile };
