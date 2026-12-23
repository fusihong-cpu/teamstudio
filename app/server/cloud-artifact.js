'use strict';
// Reusable attachment verification and import bound to a single cloud order,
// slot, ref, origin source and SHA-256. Rejects stale, wrong, tampered, linked
// or duplicate artifacts.
const fs = require('node:fs');
const p = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

class ArtifactError extends Error {}
const ensure = (ok, msg) => { if (!ok) throw new ArtifactError(msg); };
const hashValue = v => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const SAFE_NAME = /^[a-zA-Z0-9_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff._-]{0,120}$/;
const TEXT_EXT = new Set(['tsv', 'txt', 'md', 'json', 'csv']);
const SOURCES = new Set(['muse-private-chat', 'drive-queue', 'local-export', 'muse-auto']);

function regularFile(file, limit = 16 * 1024 * 1024) {
  ensure(typeof file === 'string' && p.isAbsolute(file), '请提供有效的本地文件绝对路径。');
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  ensure(st && st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size > 0 && st.size <= limit,
    '附件不存在、大小异常或包含链接/多硬链接，已拒绝。');
  return st;
}

function parseDeclaredSha(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const matches = new Set();
  for (const m of text.matchAll(/SHA-?256[:：\s]+([0-9a-f]{64})\b/gi)) matches.add(m[1].toLowerCase());
  for (const m of text.matchAll(/\b([0-9a-f]{64})\b/gi)) matches.add(m[1].toLowerCase());
  if (!matches.size) return null;
  ensure(matches.size === 1, '回执声明了多个冲突的 SHA-256 摘要，请人工核对。');
  return [...matches][0];
}

const SPEC_KEYS = ['required', 'filename', 'format', 'rows', 'columns', 'durationMs', 'cutPointsMs', 'segments'];
const RESERVED_NAME = /^(?:nul|aux|con|prn|lpt\d|com\d)(?:\.|$)/i;
function specInt(v, max, label) {
  ensure(Number.isSafeInteger(v) && v > 0 && v <= max, '附件规格字段无效：' + label + '。');
  return v;
}
// Order-bound attachment requirement. null means a plain text order (legacy behaviour).
function normalizeSpec(spec) {
  if (spec === null || spec === undefined) return null;
  ensure(typeof spec === 'object' && !Array.isArray(spec), '附件规格格式无效。');
  for (const k of Object.keys(spec)) ensure(SPEC_KEYS.includes(k), '附件规格含未知字段。');
  const required = spec.required === undefined ? true : spec.required;
  ensure(typeof required === 'boolean', '附件规格字段无效：required。');
  let filename;
  if (spec.filename !== undefined) {
    ensure(typeof spec.filename === 'string' && SAFE_NAME.test(spec.filename) && !RESERVED_NAME.test(spec.filename), '附件规格文件名不安全。');
    filename = spec.filename;
  }
  let format = spec.format;
  if (format !== undefined) ensure(['tsv', 'text', 'binary'].includes(format), '附件规格格式类型无效。');
  const tsvKeys = ['rows', 'columns', 'durationMs', 'cutPointsMs', 'segments'].filter(k => spec[k] !== undefined);
  if (tsvKeys.length) {
    ensure(format === undefined || format === 'tsv', '时轴要求只适用于 TSV 附件。');
    ensure(format === 'tsv' || !filename || /\.tsv$/i.test(filename), '时轴要求与文件扩展名不符。');
    format = 'tsv';
  }
  if (format === undefined && filename && /\.tsv$/i.test(filename)) format = 'tsv';
  const out = { required };
  if (filename) out.filename = filename;
  if (format) out.format = format;
  if (spec.rows !== undefined) out.rows = specInt(spec.rows, 10000, 'rows');
  if (spec.columns !== undefined) {
    ensure(Number.isInteger(spec.columns) && spec.columns >= 3 && spec.columns <= 16, '附件规格字段无效：columns。');
    out.columns = spec.columns;
  }
  if (spec.durationMs !== undefined) out.durationMs = specInt(spec.durationMs, 86400000, 'durationMs');
  if (spec.cutPointsMs !== undefined) {
    ensure(Array.isArray(spec.cutPointsMs) && spec.cutPointsMs.length <= 9999, '附件规格字段无效：cutPointsMs。');
    let last = 0;
    for (const c of spec.cutPointsMs) { specInt(c, 86400000, 'cutPointsMs'); ensure(c > last, '附件规格切点必须严格递增。'); last = c; }
    if (out.rows !== undefined) ensure(spec.cutPointsMs.length === out.rows - 1, '附件规格切点数与行数不符。');
    if (out.durationMs !== undefined) ensure(last < out.durationMs, '附件规格切点超出总时长。');
    out.cutPointsMs = [...spec.cutPointsMs];
  }
  if (spec.segments !== undefined) {
    ensure(Array.isArray(spec.segments) && spec.segments.length > 0 && spec.segments.length <= 10000, '附件规格字段无效：segments。');
    let cursor = 0;
    const segs = spec.segments.map((s, i) => {
      ensure(s && typeof s === 'object' && !Array.isArray(s) && Object.keys(s).every(k => ['id', 'startMs', 'endMs'].includes(k)), '附件规格分镜字段无效。');
      ensure(Number.isSafeInteger(s.startMs) && Number.isSafeInteger(s.endMs) && s.startMs === cursor && s.endMs > s.startMs && s.endMs <= 86400000, '附件规格分镜时轴不连续。');
      if (s.id !== undefined) ensure(typeof s.id === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(s.id), '附件规格分镜编号无效。');
      cursor = s.endMs;
      return { ...(s.id !== undefined ? { id: s.id } : {}), startMs: s.startMs, endMs: s.endMs };
    });
    if (out.rows !== undefined) ensure(out.rows === segs.length, '附件规格分镜数与行数不符。');
    if (out.durationMs !== undefined) ensure(out.durationMs === cursor, '附件规格分镜总时长与 durationMs 不符。');
    if (out.cutPointsMs !== undefined) ensure(JSON.stringify(out.cutPointsMs) === JSON.stringify(segs.slice(0, -1).map(s => s.endMs)), '附件规格切点与分镜不符。');
    out.segments = segs;
  }
  return out;
}

function parseDeclaredBytes(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const found = new Set();
  // Explicit labels may use spaces. A trailing digit of a hexadecimal digest
  // followed by a byte-count label is not itself a byte declaration.
  // Consume the entire number, including a possible range, exponent or
  // thousands separators. Never compare a numeric prefix or suffix alone.
  const token = String.raw`[+-]?\d+(?:[.,/]\d+)*(?:e[+-]?\d+)?`;
  const number = new RegExp(String.raw`(?:\bbytes|字节数?)(?:\s*[:：=]\s*|\s+)(${token})\b|(?<![\w.+-])(${token})\s*(?:字节(?!数)|bytes?\b)`, 'gi');
  for (const m of text.matchAll(number)) {
    const digits = m[1] ?? m[2], n = Number(digits.replaceAll(',', ''));
    ensure(/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(digits) && Number.isSafeInteger(n) && n > 0,
      '回执中的附件字节声明无效。');
    found.add(n);
  }
  if (!found.size) return null;
  ensure(found.size === 1, '回执声明了多个冲突的字节数，请人工核对。');
  return [...found][0];
}

function inspectTsv(buf, opts = {}, declared = null) {
  ensure(Buffer.isBuffer(buf) && buf.length > 0, 'TSV 文件为空。');
  ensure(!(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), 'TSV 含 UTF-8 BOM，已拒绝。');
  ensure(!buf.includes(0x0d) && !buf.includes(0x00), 'TSV 含 CR 回车或空字节，必须为 LF。');
  ensure(buf[buf.length - 1] === 0x0a, 'TSV 末行必须换行（LF）。');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new ArtifactError('TSV 不是有效的 UTF-8 编码。');
  }
  const lines = text.slice(0, -1).split('\n');
  ensure(lines.length > 0 && lines.every(l => l.length > 0), 'TSV 含空行。');
  const cols = Number.isInteger(opts.columns) ? opts.columns : 4;
  let cursor = 0;
  const rows = [];
  for (const [idx, line] of lines.entries()) {
    const parts = line.split('\t');
    ensure(parts.length === cols, `TSV 第 ${idx + 1} 行列数不是 ${cols} 列（发现额外列或缺失列）。`);
    const [id, startStr, endStr, ...rest] = parts;
    ensure(/^[A-Za-z0-9_-]{1,32}$/.test(id) && /^\d+$/.test(startStr) && /^\d+$/.test(endStr),
      `TSV 第 ${idx + 1} 行编号或时间戳格式错误。`);
    const start = Number(startStr), end = Number(endStr);
    ensure(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < end,
      `TSV 第 ${idx + 1} 行起止时间无效。`);
    if (idx === 0) ensure(start === 0, 'TSV 首行起始时间必须为 0。');
    else ensure(start === cursor, `TSV 第 ${idx + 1} 行与前一行存在断档或重叠（${start} !== ${cursor}）。`);
    ensure(rest.every(v => v.trim().length > 0), `TSV 第 ${idx + 1} 行存在空字段。`);
    cursor = end;
    rows.push(parts);
  }
  // The order and the sender's claims are independent constraints, including
  // segment IDs beyond the 128-row limit of the public summary.
  const checks = [opts];
  if (declared) {
    const fields = ['rows', 'columns', 'durationMs', 'cutPointsMs', 'segments'];
    const pairs = fields.filter(k => declared[k] !== undefined).map(k => [k,declared[k]]);
    if (pairs.length) checks.push(normalizeSpec(Object.fromEntries(pairs)));
  }
  for (const spec of checks) {
    const wantRows = Number.isInteger(spec.rows) ? spec.rows : spec.expectedRows;
    const wantDuration = Number.isInteger(spec.durationMs) ? spec.durationMs : spec.expectedDurationMs;
    if (Number.isInteger(spec.columns)) ensure(cols === spec.columns, 'TSV 列数与要求不符。');
    if (Number.isInteger(wantRows)) ensure(rows.length === wantRows, 'TSV 行数与要求不符。');
    if (Number.isInteger(wantDuration)) ensure(cursor === wantDuration, 'TSV 总时长与要求不符。');
    if (Array.isArray(spec.cutPointsMs)) {
      ensure(rows.length === spec.cutPointsMs.length + 1, 'TSV 切点数与要求不符。');
      spec.cutPointsMs.forEach((c, i) => ensure(Number(rows[i][2]) === c, `TSV 第 ${i + 1} 个切点与要求不符。`));
    }
    if (Array.isArray(spec.segments)) {
      ensure(rows.length === spec.segments.length, 'TSV 分镜数与要求不符。');
      spec.segments.forEach((s, i) => ensure(Number(rows[i][1]) === s.startMs && Number(rows[i][2]) === s.endMs && (!s.id || rows[i][0] === s.id),
        `TSV 第 ${i + 1} 个分镜与要求不符。`));
    }
  }
  return {
    rows: rows.length,
    durationMs: cursor,
    columns: cols,
    cutPointsMs: rows.slice(0, -1).map(r => Number(r[2])),
    ...(rows.length <= 128 ? { segments: rows.map(r => ({ id: r[0], startMs: Number(r[1]), endMs: Number(r[2]) })) } : {})
  };
}

function assertMatchesSpec(summary, spec) {
  const s = normalizeSpec(spec);
  if (!s) return true;
  ensure(summary && summary.verified !== false && typeof summary.sha256 === 'string' && /^[0-9a-f]{64}$/.test(summary.sha256) &&
    Number.isSafeInteger(summary.bytes) && summary.bytes > 0, '附件缺少已核验的字节数或 SHA-256。');
  if (s.filename) ensure(summary.filename === s.filename, '拒绝错件：附件文件名与工单要求不一致。');
  if (s.format) ensure(summary.format === s.format, '拒绝错件：附件格式与工单要求不一致。');
  if (s.format === 'tsv') {
    ensure(summary.tsv && typeof summary.tsv === 'object', '附件缺少时轴检查结果。');
    if (s.rows !== undefined) ensure(summary.tsv.rows === s.rows, 'TSV 行数与要求不符。');
    if (s.columns !== undefined) ensure(summary.tsv.columns === s.columns, 'TSV 列数与要求不符。');
    if (s.durationMs !== undefined) ensure(summary.tsv.durationMs === s.durationMs, 'TSV 总时长与要求不符。');
    if (s.cutPointsMs) {
      ensure(Array.isArray(summary.tsv.cutPointsMs) && JSON.stringify(summary.tsv.cutPointsMs) === JSON.stringify(s.cutPointsMs), 'TSV 切点与要求不符。');
    }
    if (s.segments) {
      ensure(summary.tsv.rows === s.segments.length && summary.tsv.durationMs === s.segments[s.segments.length - 1].endMs, 'TSV 分镜数或总时长与要求不符。');
      if (Array.isArray(summary.tsv.cutPointsMs)) {
        ensure(JSON.stringify(summary.tsv.cutPointsMs) === JSON.stringify(s.segments.slice(0, -1).map(seg => seg.endMs)), 'TSV 切点与分镜要求不符。');
      }
      if (s.segments.length <= 128 || Array.isArray(summary.tsv.segments)) {
        ensure(Array.isArray(summary.tsv.segments) && summary.tsv.segments.length === s.segments.length, 'TSV 缺少分镜明细。');
        s.segments.forEach((seg, i) => {
          const got = summary.tsv.segments[i];
          ensure(got && got.startMs === seg.startMs && got.endMs === seg.endMs && (!seg.id || got.id === seg.id), 'TSV 分镜时轴或编号与要求不符。');
        });
      }
    }
  }
  return true;
}

function readStable(filePath, limit = 16 * 1024 * 1024) {
  const before = regularFile(filePath, limit);
  const buf = fs.readFileSync(filePath);
  const after = regularFile(filePath, limit);
  ensure(before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs && buf.length === before.size,
    '读取附件期间文件发生变化，已停止。');
  return { buf, stat: after };
}

function sealRecord(order, role, body) {
  return { ...body, seal: hashValue([order.checksum, role.ref, role.slot, body]) };
}

function readJsonRegular(file, limit = 512000) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  ensure(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size > 0 && st.size <= limit, '附件凭据损坏或包含链接。');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function preview({ folder, order, role, filePath, source = 'muse-private-chat', expectedSha256 = '', expectedBytes = null, format = 'auto', artifactSpec = null, pattern = null }) {
  ensure(order?.checksum && role?.ref && Number.isInteger(role.slot), '工单或岗位参数无效。');
  const spec = normalizeSpec(artifactSpec || role?.artifactSpec || null);
  ensure(role.ack && role.receipt, '请先确认已交单并收到回执，再核验附件。');
  ensure(typeof source === 'string' && SOURCES.has(source), '未知的附件来源。');
  ensure(!fs.existsSync(p.join(folder, role.slot + '.artifact.json')), '该岗位已有绑定附件，禁止重复导入，请使用校验功能。');
  const filename = p.basename(filePath || '');
  ensure(SAFE_NAME.test(filename) && !/^(?:nul|aux|con|prn|lpt\d|com\d)(?:\.|$)/i.test(filename), '附件文件名不安全或包含非法字符。');
  if (spec?.filename) ensure(filename === spec.filename, '拒绝错件：附件文件名与工单要求不一致。');
  if (spec?.format) ensure(format === 'auto' || format === spec.format, '拒绝错件：附件格式与工单要求不一致。');
  const { buf, stat } = readStable(filePath);
  const createdMs = Date.parse(order.created);
  const ackMs = Date.parse(role.ack);
  ensure(Number.isFinite(createdMs) && stat.mtimeMs >= createdMs - 2000, '拒绝旧件：附件修改时间早于工单创建时间。');
  if (Number.isFinite(ackMs)) {
    ensure(stat.mtimeMs >= ackMs - 120000, '拒绝旧件：附件修改时间早于本次交单时间。');
  }
  const digest = sha256(buf);
  if (expectedSha256) {
    ensure(/^[0-9a-f]{64}$/i.test(expectedSha256) && digest === expectedSha256.toLowerCase(),
      '拒绝错件：附件 SHA-256 与预期摘要不一致。');
  }
  const declared = parseDeclaredSha(role.receipt?.text);
  if (declared) {
    ensure(digest === declared, '拒绝错件：附件 SHA-256 与回执声明的摘要不一致。');
  }
  if (spec?.required) ensure(Boolean(expectedSha256 || declared), '拒绝无摘要附件：必交附件必须提供 SHA-256 校验值。');
  if (expectedBytes !== null && expectedBytes !== undefined) {
    ensure(Number.isSafeInteger(expectedBytes) && expectedBytes > 0 && buf.length === expectedBytes, '拒绝错件：附件字节数与声明不一致。');
  }
  const declaredBytes = parseDeclaredBytes(role.receipt?.text);
  if (declaredBytes !== null) ensure(buf.length === declaredBytes, '拒绝错件：附件字节数与回执声明不一致。');
  if (spec?.required) ensure((expectedBytes !== null && expectedBytes !== undefined) || declaredBytes !== null, '拒绝无字节声明附件：必交附件必须核对精确字节数。');
  const ext = p.extname(filename).slice(1).toLowerCase();
  const effectiveFormat = spec?.format || (format === 'auto' ? (ext === 'tsv' ? 'tsv' : TEXT_EXT.has(ext) ? 'text' : 'binary') : format);
  ensure(['tsv', 'text', 'binary'].includes(effectiveFormat), '不支持的附件格式校验类型。');
  let tsv = null, textPreview = '';
  if (effectiveFormat === 'tsv') {
    tsv = inspectTsv(buf, spec || {}, role.receipt?.artifact);
    const decodedTsv = buf.toString('utf8');
    if (pattern) ensure(!pattern.test(decodedTsv), '附件含疑似敏感凭据，已阻止导入。');
    textPreview = decodedTsv.slice(0, 1500);
  } else if (effectiveFormat === 'text' || TEXT_EXT.has(ext)) {
    let decoded;
    try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { throw new ArtifactError('文本附件不是有效 UTF-8 编码。'); }
    ensure(!decoded.includes('\0'), '文本附件包含空字节，已拒绝。');
    if (pattern) ensure(!pattern.test(decoded), '附件含疑似敏感凭据，已阻止导入。');
    textPreview = decoded.slice(0, 1500);
  }
  const summary = {
    job: order.id,
    slot: role.slot,
    ref: role.ref,
    source,
    filename,
    bytes: buf.length,
    sha256: digest,
    format: effectiveFormat,
    ...(tsv ? { tsv } : {}),
    mtime: new Date(stat.mtimeMs).toISOString(),
    receiptDigest: hashValue(role.receipt.text)
  };
  const key = hashValue([order.checksum, role.ref, role.slot, summary]);
  return { ...summary, key, textPreview };
}

function save({ folder, order, role, filePath, source = 'muse-private-chat', expectedSha256 = '', expectedBytes = null, format = 'auto', artifactSpec = null, key = '', pattern = null }) {
  const checked = preview({ folder, order, role, filePath, source, expectedSha256, expectedBytes, format, artifactSpec, pattern });
  ensure(typeof key === 'string' && key === checked.key, '附件预览确认码不匹配或文件已变化，请重新核验。');
  const binPath = p.join(folder, role.slot + '.artifact.bin');
  const metaPath = p.join(folder, role.slot + '.artifact.json');
  // Only a checked, previously sealed Drive receipt can finish an interrupted
  // metadata commit. Never overwrite or remove a pre-existing byte copy.
  const reserved = role.receipt?.attachment, existing = fs.existsSync(binPath);
  const resume = checked.source === 'drive-queue' && role.receipt?.seal &&
    role.receipt.job === order.id && role.receipt.ref === role.ref && role.receipt.slot === role.slot &&
    reserved && ['sha256','bytes','filename','format'].every(k => checked[k] === reserved[k]);
  ensure(!fs.existsSync(metaPath) && (!existing || resume), '该岗位已绑定附件，禁止重复导入。');
  let copied = false;
  try {
    if (!existing) {
      fs.copyFileSync(filePath, binPath, fs.constants.COPYFILE_EXCL);
      copied = true;
    }
    const { buf } = readStable(binPath);
    ensure(buf.length === checked.bytes && sha256(buf) === checked.sha256, '落盘后的附件副本字节或摘要校验失败。');
    const recordBody = {
      job: order.id,
      slot: role.slot,
      ref: role.ref,
      source: checked.source,
      filename: checked.filename,
      bytes: checked.bytes,
      sha256: checked.sha256,
      format: checked.format,
      ...(checked.tsv ? { tsv: checked.tsv } : {}),
      mtime: checked.mtime,
      importedAt: new Date().toISOString(),
      orderChecksum: order.checksum,
      receiptDigest: checked.receiptDigest,
      textPreview: checked.textPreview
    };
    const sealed = sealRecord(order, role, recordBody);
    const tmp = p.join(folder, role.slot + '.artifact.' + randomUUID() + '.draft');
    fs.writeFileSync(tmp, JSON.stringify(sealed), { flag: 'wx', mode: 0o600 });
    try { fs.linkSync(tmp, metaPath); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
    return verify({ folder, order, role, artifactSpec });
  } catch (e) {
    if (copied && !fs.existsSync(metaPath)) try { fs.unlinkSync(binPath); } catch {}
    if (e instanceof ArtifactError) throw e;
    if (e?.code === 'EEXIST') throw new ArtifactError('该岗位已绑定附件，禁止重复导入。');
    throw new ArtifactError('附件保存失败，请核对原件与权限。');
  }
}

function verify({ folder, order, role, artifactSpec = null, historical = false }) {
  const spec = normalizeSpec(artifactSpec || role?.artifactSpec || null);
  const metaPath = p.join(folder, role.slot + '.artifact.json');
  const binPath = p.join(folder, role.slot + '.artifact.bin');
  const raw = readJsonRegular(metaPath);
  if (!raw) return null;
  const { seal, ...body } = raw;
  ensure(seal === sealRecord(order, role, body).seal, '附件记录校验码不匹配，可能已被篡改。');
  ensure(body.job === order.id && body.slot === role.slot && body.ref === role.ref &&
    body.orderChecksum === order.checksum, '附件绑定与当前工单或岗位不符。');
  if (role.receipt?.text) {
    ensure(body.receiptDigest === hashValue(role.receipt.text), '回执正文已变化，请核对原件。');
    const declared = parseDeclaredSha(role.receipt.text);
    if (declared) ensure(body.sha256 === declared, '附件与回执声明的 SHA-256 不一致。');
    const declaredBytes = parseDeclaredBytes(role.receipt.text);
    if (declaredBytes !== null) ensure(body.bytes === declaredBytes, '附件与回执声明的字节数不一致。');
  }
  const { buf } = readStable(binPath);
  ensure(buf.length === body.bytes && sha256(buf) === body.sha256, '附件副本文件字节或摘要已变化。');
  if (spec) {
    if (spec.filename) ensure(body.filename === spec.filename, '拒绝错件：附件文件名与工单要求不一致。');
    if (spec.format) ensure(body.format === spec.format, '拒绝错件：附件格式与工单要求不一致。');
  }
  let verifiedTsv = body.tsv;
  if (body.format === 'tsv') {
    const freshTsv = inspectTsv(buf, spec || {});
    if (body.tsv) {
      ensure(body.tsv.rows === freshTsv.rows && body.tsv.durationMs === freshTsv.durationMs && body.tsv.columns === freshTsv.columns,
        '附件时轴摘要与副本内容不一致。');
    }
    // 4.2.3 sealed only rows, columns and duration. Re-read all bytes above,
    // then compare exactly what was sealed. A live delivery always uses freshTsv.
    const oldShape = historical === true && spec === null && body.tsv &&
      Object.keys(body.tsv).sort().join(',') === 'columns,durationMs,rows';
    if (body.tsv && !oldShape) {
      for (const key of ['cutPointsMs', 'segments']) {
        if (Object.hasOwn(body.tsv,key)) ensure(require('node:util').isDeepStrictEqual(body.tsv[key],freshTsv[key]),
          '附件分镜记录与原件不一致。');
      }
    }
    verifiedTsv = oldShape ? body.tsv : freshTsv;
  }
  return { ...body, ...(verifiedTsv ? { tsv: verifiedTsv } : {}), verified: true };
}

module.exports = { ArtifactError, preview, save, verify, inspectTsv, parseDeclaredSha, parseDeclaredBytes, normalizeSpec, assertMatchesSpec, sha256 };
