'use strict';
// Deterministic local film, VoiceStudio 0.5.8 dubbing & CapCut 8.7 assembly toolkit for TeamStudio 4.2.12.
// Handles:
//   (1) preflight readiness audit (FFmpeg, Muse Bot, Relay Router, Playbooks, VoiceStudio, optional Browser),
//   (2) v2.0 open-source anti-continuity-error Flow/Veo prompt linter (backward refs, text-bleed, handles, strict 8-check),
//   (3) VoiceStudio 0.5.8 voice-bible validator & deterministic unified character dubbing orchestrator,
//   (4) SRT parsing & authentic CapCut PC 8.7 multi-track draft generation (V1, V2, per-character A_Dialog, A1 BGM, A2 SFX, T1 SRT),
//   (5) SHA-256-pinned FFmpeg media probing.
// Never invokes paid LLMs, never bypasses CAPTCHAs, never modifies existing user drafts.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');

const PINNED_FFMPEG_NAME = 'ffmpeg-win-x86_64-v9.0.2.exe';
const PINNED_FFMPEG_SHA = '3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec';
const LITERAL_SPEC_RE = /(?:\b(?:24\s*fps|25\s*fps|30\s*fps|60\s*fps|16\s*:\s*9|9\s*:\s*16|4\s*:\s*3|1080p|720p|4k|8k|uhd|\d{4}\s*K)\b|#[0-9a-f]{6}\b|\[\s*(?:Scene|Shot|Seg(?:ment)?)\s*\d+[^\]]*\]|\b\d{2}:\d{2}(?::\d{2})?\b)/gi;
const BACKWARD_REF_RE = /\b(?:the\s+same|as\s+before|previously|continuing\s+from|from\s+(?:the\s+)?(?:previous|last)\s+(?:shot|scene|segment)|from\s+segment\s+\d+|still\s+wearing|once\s+again)\b/gi;
const MALFORMED_HANDLE_RE = /(?:^|[\s(,])(@[A-Za-z][A-Za-z0-9]*[-_][A-Za-z0-9_-]+)/g;
const HOLLOW_BUZZWORD_RE = /(?:\b(?:cinematic\s+masterpiece|ultra[\s-]?realistic|hyper[\s-]?realistic|epic\s+cinematic|stunning\s+visuals|breathtaking\s+cinematic)\b|电影感|史诗感|质感拉满|视觉震撼)/gi;
const TEXT_POLICY_RE = /^\s*(?:NO TEXT IN THE IMAGE:|INTENTIONAL TEXT IN THE IMAGE:)/i;
const FINAL_FRAME_RE = /\bTHE SHOT MUST END ON EXACTLY THIS IMAGE:/i;
const HANDOFF_RE = /\bHANDOFF:\s*(?:CUT|CONTINUATION)\b/i;
const CAST_FENCE_RE = /\bWHO IS IN THIS SHOT:/i;
const AUDIO_POLICY_RE = /\bAUDIO:/i;
const VALID_HANDLE_RE = /^@[A-Z][A-Za-z0-9]{1,39}$/;
const VALID_DURATION_TIERS = new Set([4, 6, 8, 10]);
const GEMINI_WEB_SAFE_CHARS = 7500;

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(65536);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function resolvePinnedFfmpeg() {
  const root = process.env.STUDIO_STORAGE_ROOT || process.env.LOCALAPPDATA;
  if (!root || !path.isAbsolute(root)) return { ok: false, reason: 'missing_local_root' };
  const f = path.join(root, 'TeamStudioLocal', 'media-runtime.json');
  const st = fs.lstatSync(f, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 1500) {
    return { ok: false, reason: 'missing_media_runtime' };
  }
  const { exe } = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (typeof exe !== 'string' || path.basename(exe) !== PINNED_FFMPEG_NAME || !fs.existsSync(exe)) {
    return { ok: false, reason: 'missing_ffmpeg_binary' };
  }
  const actualSha = sha256File(exe);
  if (actualSha !== PINNED_FFMPEG_SHA) return { ok: false, reason: 'ffmpeg_sha_mismatch' };
  return { ok: true, exe, sha256: actualSha };
}

function stripNegatedAudioClauses(text) {
  // Remove explicit negative audio constraints like "no spoken dialogue", "no voiceover", "no background music"
  // before testing whether the prompt mistakenly asks Flow to generate dialogue or music.
  return String(text || '')
    .replace(/\b(?:no|without|zero|avoid)\s+(?:spoken\s+)?(?:dialogue|speech|voiceover|narration|background\s+music|music|soundtrack|score)\b/gi, ' ')
    .replace(/(?:禁止|不要|无)(?:人声|对白|旁白|配乐|背景音乐)/g, ' ');
}

function lintFlowPrompts(shots, opts = {}) {
  if (!Array.isArray(shots) || !shots.length) {
    return { ok: false, errors: ['shots array is empty'], warnings: [], findings: [] };
  }
  const findings = [];
  const errors = [];
  const warnings = [];
  const strict = opts.strict === true || opts.standard === 'v2';
  const maxPromptChars = opts.maxPromptChars ?? 2600;
  const refCount = new Set();

  for (const [idx, shot] of shots.entries()) {
    const id = shot?.id || `S${String(idx + 1).padStart(2, '0')}`;
    const text = String(shot?.prompt || shot?.englishPrompt || '');
    if (!text.trim()) {
      errors.push(`${id}: empty prompt`);
      findings.push({ id, severity: 'error', code: 'EMPTY_PROMPT' });
      continue;
    }

    // 1. Literal technical spec / color-temp / hex / bracketed scene tags (watermark bleed risk)
    const specHits = Array.from(new Set(text.match(LITERAL_SPEC_RE) || []));
    if (specHits.length) {
      const msg = `${id}: literal spec tokens [${specHits.join(', ')}] in visual prompt risk burned-in corner watermark (move to Flow UI settings)`;
      errors.push(msg);
      findings.push({ id, severity: 'error', code: 'LITERAL_SPEC_TOKEN', tokens: specHits });
    }

    // 2. Backward references break standalone prompt isolation (agbelemi Continuity Auditor Check 1)
    const backHits = Array.from(new Set(text.match(BACKWARD_REF_RE) || []));
    if (backHits.length) {
      const msg = `${id}: backward reference tokens [${backHits.join(', ')}] break standalone prompt isolation (re-state physical state explicitly)`;
      errors.push(msg);
      findings.push({ id, severity: 'error', code: 'BACKWARD_REFERENCE', tokens: backHits });
    }

    // 3. Malformed @Handle (must be @PascalCase with no hyphens/underscores)
    const badHandles = [];
    for (const m of text.matchAll(MALFORMED_HANDLE_RE)) {
      if (m[1]) badHandles.push(m[1]);
    }
    if (badHandles.length) {
      const uniq = Array.from(new Set(badHandles));
      errors.push(`${id}: malformed asset handles [${uniq.join(', ')}] (use canonical @PascalCase without hyphens or underscores)`);
      findings.push({ id, severity: 'error', code: 'MALFORMED_HANDLE', tokens: uniq });
    }

    // 4. Hollow hype adjectives (Mx-Shell Hard Rule: replace with concrete camera/lens + tactile imperfections)
    const buzzHits = Array.from(new Set(text.match(HOLLOW_BUZZWORD_RE) || []));
    if (buzzHits.length) {
      warnings.push(`${id}: hollow buzzwords [${buzzHits.join(', ')}] detected; replace with concrete camera/lens optics and tactile imperfections`);
      findings.push({ id, severity: 'warning', code: 'HOLLOW_BUZZWORD', tokens: buzzHits });
    }

    // 5. VoiceStudio audio-separation guard (prevent Flow random voices/BGM clashing with VoiceStudio dry dialogue)
    const hasDub = shot?.voicestudioDub === true || (Array.isArray(shot?.dialogue) && shot.dialogue.length > 0);
    if (hasDub) {
      const cleaned = stripNegatedAudioClauses(text);
      const conflictHits = Array.from(new Set(cleaned.match(/\b(?:speaks\s+aloud|delivers\s+dialogue|with\s+voiceover|spoken\s+narration|background\s+music|orchestral\s+soundtrack|dramatic\s+score)\b/gi) || []));
      if (conflictHits.length) {
        errors.push(`${id}: VoiceStudio-dubbed shot asks Flow for conflicting audio [${conflictHits.join(', ')}]; keep Flow AUDIO to environmental SFX only`);
        findings.push({ id, severity: 'error', code: 'VOICESTUDIO_AUDIO_CONFLICT', tokens: conflictHits });
      }
      if (strict && !/\bno\s+(?:spoken\s+)?(?:dialogue|voiceover|speech)\b/i.test(text)) {
        errors.push(`${id}: VoiceStudio-dubbed shot in strict mode must explicitly declare "no spoken dialogue" / "no voiceover" in AUDIO block`);
        findings.push({ id, severity: 'error', code: 'MISSING_DUB_AUDIO_SEPARATION' });
      }
    }

    // 6. Strict v2.0 8-Check Adversarial Continuity Auditor structural gates
    if (strict) {
      if (!TEXT_POLICY_RE.test(text)) {
        errors.push(`${id}: strict v2.0 requires line 1 to declare "NO TEXT IN THE IMAGE:" or "INTENTIONAL TEXT IN THE IMAGE:"`);
        findings.push({ id, severity: 'error', code: 'MISSING_TEXT_POLICY' });
      }
      if (shots.length >= 2 && idx < shots.length - 1 && !FINAL_FRAME_RE.test(text) && !shot?.endFrame) {
        errors.push(`${id}: strict v2.0 requires standalone "THE SHOT MUST END ON EXACTLY THIS IMAGE:" lock for multi-shot chain integrity`);
        findings.push({ id, severity: 'error', code: 'MISSING_FINAL_FRAME_LOCK' });
      }
      if (shots.length >= 2 && idx > 0 && !HANDOFF_RE.test(text) && !shot?.handoff) {
        warnings.push(`${id}: strict v2.0 recommends explicit "HANDOFF: CUT" or "HANDOFF: CONTINUATION"`);
        findings.push({ id, severity: 'warning', code: 'MISSING_HANDOFF_MODE' });
      }
      if (!CAST_FENCE_RE.test(text)) {
        warnings.push(`${id}: strict v2.0 recommends "WHO IS IN THIS SHOT:" cast fence to prevent phantom extras`);
        findings.push({ id, severity: 'warning', code: 'MISSING_CAST_FENCE' });
      }
      if (!AUDIO_POLICY_RE.test(text)) {
        warnings.push(`${id}: strict v2.0 recommends explicit "AUDIO:" block separating SFX, ambient, and exclusions`);
        findings.push({ id, severity: 'warning', code: 'MISSING_AUDIO_POLICY' });
      }
      if (shot?.durationSec !== undefined && !VALID_DURATION_TIERS.has(Number(shot.durationSec))) {
        warnings.push(`${id}: durationSec=${shot.durationSec} is outside Flow/Veo standard tiers (4, 6, 8, 10s)`);
        findings.push({ id, severity: 'warning', code: 'INVALID_DURATION_TIER', durationSec: shot.durationSec });
      }
    }

    if (text.length > maxPromptChars) {
      warnings.push(`${id}: prompt length ${text.length} > ${maxPromptChars} chars`);
      findings.push({ id, severity: 'warning', code: 'PROMPT_TOO_LONG', length: text.length });
    }
    if (shot?.ref) refCount.add(String(shot.ref));
    else if (shot?.useRef === true) refCount.add('REF01');
  }

  // Multi-phase anchor rule: detect major lighting/prop/damage shift in late shots reusing only REF01
  const lateShiftRe = /\b(warm\s+gold|golden\s+dawn|sunrise|sunset|packed\s+with\s+arrows|full\s+of\s+arrows|covered\s+in\s+arrows|bristling\s+with\s+arrows|burning|flames|soaked|mud-spattered|shattered|blood-stained)\b/i;
  if (shots.length >= 4 && refCount.size <= 1) {
    const lastShot = shots[shots.length - 1];
    const firstText = String(shots[0]?.prompt || shots[0]?.englishPrompt || '');
    const lastText = String(lastShot?.prompt || lastShot?.englishPrompt || '');
    if (!lateShiftRe.test(firstText) && lateShiftRe.test(lastText)) {
      const id = lastShot?.id || `S${String(shots.length).padStart(2, '0')}`;
      warnings.push(`${id}: late lighting/prop state shift detected while reusing single REF01; generate a second-phase REF02 anchor first`);
      findings.push({ id, severity: 'warning', code: 'MISSING_PHASE2_REF' });
    }
  }

  const totalChars = shots.reduce((n, s) => n + String(s?.prompt || s?.englishPrompt || '').length, 0);
  if (totalChars > GEMINI_WEB_SAFE_CHARS && !strict) {
    warnings.push(`combined prompt payload ${totalChars} chars exceeds Gemini Web safe chunk limit (${GEMINI_WEB_SAFE_CHARS})`);
    findings.push({ id: 'ALL', severity: 'warning', code: 'EXCEEDS_GEMINI_WEB_CHUNK', totalChars });
  }

  return { ok: errors.length === 0, strict, errors, warnings, findings, shotCount: shots.length, refCount: refCount.size };
}

function estimateSpokenSeconds(text, language = 'zh', speed = 1.0) {
  const clean = String(text || '').replace(/[\s，。！？、；：“”‘’（）()《》【】,.!?;:'"\-—…]+/g, ' ').trim();
  if (!clean) return 0;
  const sp = Number.isFinite(Number(speed)) && Number(speed) > 0 ? Number(speed) : 1.0;
  const cjkCount = (clean.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latinWords = clean.replace(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  const isCjkDominant = cjkCount >= latinWords || /^zh|^ja|^ko/i.test(String(language || ''));
  const speechSec = isCjkDominant
    ? (cjkCount / 4.6 + latinWords / 2.7) / sp
    : (latinWords / 2.7 + cjkCount / 4.6) / sp;
  return Number((speechSec + 0.35).toFixed(2));
}

function validateVoiceBible(plan) {
  const errors = [];
  const warnings = [];
  const findings = [];
  if (!plan || typeof plan !== 'object') {
    return { ok: false, errors: ['voice plan must be a JSON object'], warnings, findings };
  }
  const characters = Array.isArray(plan.characters) ? plan.characters : [];
  const lines = Array.isArray(plan.lines) ? plan.lines : [];
  if (!characters.length) {
    errors.push('voice plan requires at least one character in characters[]');
    findings.push({ id: 'BIBLE', severity: 'error', code: 'EMPTY_CHARACTERS' });
  }

  const charMap = new Map();
  const bindingOwners = new Map();

  for (const [idx, ch] of characters.entries()) {
    const handle = String(ch?.handle || '').trim();
    const id = handle || `CHAR_${idx + 1}`;
    if (!VALID_HANDLE_RE.test(handle)) {
      errors.push(`${id}: character handle must be canonical @PascalCase (e.g. @ZhugeLiang)`);
      findings.push({ id, severity: 'error', code: 'INVALID_CHARACTER_HANDLE' });
    } else if (charMap.has(handle)) {
      errors.push(`${handle}: duplicate character definition in voice-bible`);
      findings.push({ id: handle, severity: 'error', code: 'DUPLICATE_CHARACTER' });
    } else {
      charMap.set(handle, ch);
    }

    const mode = String(ch?.mode || (ch?.profileId ? 'existing' : ch?.refAudioPath ? 'clone' : ch?.description ? 'design' : 'existing')).toLowerCase();
    const bindingKey = ch?.profileId
      ? `id:${String(ch.profileId).trim()}`
      : ch?.voiceName
        ? `name:${String(ch.voiceName).trim().toLowerCase()}`
        : null;

    if (!bindingKey) {
      errors.push(`${id}: character must specify profileId or voiceName`);
      findings.push({ id, severity: 'error', code: 'MISSING_VOICE_BINDING' });
    } else if (!ch?.sharedVoice) {
      if (bindingOwners.has(bindingKey)) {
        const other = bindingOwners.get(bindingKey);
        errors.push(`${id}: voice binding "${bindingKey}" cross-binds with ${other} (each speaking character needs a distinct locked voice)`);
        findings.push({ id, severity: 'error', code: 'VOICE_CROSS_BINDING', other, bindingKey });
      } else {
        bindingOwners.set(bindingKey, id);
      }
    }

    if (mode === 'design' && !ch?.profileId && ch?.locked !== true && ch?.lockAfterFirstTake !== true) {
      warnings.push(`${id}: VoiceStudio design voice will drift across takes unless locked via "voices lock" (set lockAfterFirstTake: true or use a cloned/locked profile)`);
      findings.push({ id, severity: 'warning', code: 'UNLOCKED_DESIGN_VOICE' });
    }
    if (mode === 'clone' && !ch?.refAudioPath && !ch?.profileId) {
      errors.push(`${id}: clone mode requires refAudioPath (or existing profileId)`);
      findings.push({ id, severity: 'error', code: 'MISSING_CLONE_REF' });
    }
    if (mode === 'design' && !ch?.description && !ch?.profileId) {
      errors.push(`${id}: design mode requires description (or existing profileId)`);
      findings.push({ id, severity: 'error', code: 'MISSING_DESIGN_DESCRIPTION' });
    }
  }

  for (const [idx, line] of lines.entries()) {
    const lineId = String(line?.id || `L${String(idx + 1).padStart(2, '0')}`);
    const charHandle = String(line?.character || '').trim();
    const text = String(line?.text || '').trim();
    if (!charMap.has(charHandle)) {
      errors.push(`${lineId}: speaker "${charHandle}" is not registered in voice-bible characters[]`);
      findings.push({ id: lineId, severity: 'error', code: 'UNKNOWN_CHARACTER', character: charHandle });
    }
    if (!text) {
      errors.push(`${lineId}: empty dialogue text`);
      findings.push({ id: lineId, severity: 'error', code: 'EMPTY_LINE_TEXT' });
    }
    const speed = line?.speed !== undefined ? Number(line.speed) : 1.0;
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2.0) {
      errors.push(`${lineId}: speed=${line?.speed} must be between 0.5 and 2.0`);
      findings.push({ id: lineId, severity: 'error', code: 'INVALID_SPEED' });
    }
    const lang = line?.language || charMap.get(charHandle)?.language || 'zh';
    const estSec = estimateSpokenSeconds(text, lang, speed);
    if (line?.maxDurationSec !== undefined) {
      const cap = Number(line.maxDurationSec);
      if (Number.isFinite(cap) && cap > 0 && estSec > cap) {
        warnings.push(`${lineId} (${charHandle}): estimated ${estSec}s exceeds maxDurationSec=${cap}s; trim copy or adjust shot duration`);
        findings.push({ id: lineId, severity: 'warning', code: 'DIALOGUE_DURATION_OVERFLOW', estimatedSec: estSec, maxDurationSec: cap });
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    findings,
    characterCount: characters.length,
    lineCount: lines.length
  };
}

function probeVoiceStudio(opts = {}) {
  const customRoot = process.env.STUDIO_STORAGE_ROOT;
  const userProfile = opts.userProfile || (customRoot ? customRoot : process.env.USERPROFILE);
  const appData = opts.appData || (customRoot ? path.join(customRoot, 'AppData', 'Roaming') : process.env.APPDATA);
  const installDir = opts.installDir || (userProfile ? path.join(userProfile, 'VoiceStudio') : null);
  const cliExe = installDir ? path.join(installDir, 'resources', 'cli', 'voicestudio.exe') : null;
  const appExe = installDir ? path.join(installDir, 'VoiceStudio.exe') : null;
  const backendJsonPath = appData ? path.join(appData, 'VoiceStudio', 'backend.json') : null;
  const dbPath = appData ? path.join(appData, 'OmniVoice', 'omnivoice.db') : null;

  const hasCli = Boolean(cliExe && fs.existsSync(cliExe));
  const hasApp = Boolean(appExe && fs.existsSync(appExe));
  const hasDb = Boolean(dbPath && fs.existsSync(dbPath));
  let version = null;
  let backendUrl = 'http://127.0.0.1:3900';

  if (backendJsonPath && fs.existsSync(backendJsonPath)) {
    try {
      const st = fs.lstatSync(backendJsonPath);
      if (st.isFile() && !st.isSymbolicLink() && st.size < 8192) {
        const meta = JSON.parse(fs.readFileSync(backendJsonPath, 'utf8'));
        if (typeof meta?.version === 'string') version = meta.version;
        if (typeof meta?.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(meta.url)) backendUrl = meta.url;
      }
    } catch {}
  }

  let running = null;
  if (opts.checkLive === true && hasCli) {
    try {
      const r = cp.spawnSync(cliExe, ['status', '--json'], {
        windowsHide: true, encoding: 'utf8', timeout: 8000, maxBuffer: 65536
      });
      if (r.status === 0 && r.stdout) {
        const parsed = JSON.parse(r.stdout);
        running = Boolean(parsed.running);
      } else {
        running = false;
      }
    } catch {
      running = false;
    }
  }

  return {
    installed: hasCli || hasApp,
    cliReady: hasCli,
    appReady: hasApp,
    hasProfileDb: hasDb,
    version,
    backendUrl,
    running,
    cliExe: hasCli ? cliExe : null
  };
}

function defaultExecVoiceStudioCli(cliExe, args, timeoutMs = 180000) {
  const r = cp.spawnSync(cliExe, args, {
    windowsHide: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const detail = String(r.stderr || r.stdout || '').trim().slice(0, 400);
    throw new Error(`voicestudio ${args[0]} failed (exit ${r.status}): ${detail}`);
  }
  return String(r.stdout || '').trim();
}

function runVoiceStudioDub(plan, outputDir, opts = {}) {
  const check = validateVoiceBible(plan);
  if (!check.ok) {
    throw new Error('Voice bible validation failed: ' + check.errors.join('; '));
  }
  if (typeof outputDir !== 'string' || !path.isAbsolute(outputDir)) {
    throw new Error('outputDir must be an absolute path');
  }

  const probe = probeVoiceStudio(opts);
  const execCli = typeof opts.execCli === 'function'
    ? opts.execCli
    : (args, timeoutMs) => {
        if (!probe.cliReady || !probe.cliExe) {
          throw new Error('Local VoiceStudio CLI (voicestudio.exe) not found');
        }
        return defaultExecVoiceStudioCli(probe.cliExe, args, timeoutMs);
      };

  const urlArgs = opts.url ? ['--url', opts.url] : [];
  const parseJsonOut = raw => {
    const text = String(raw || '').trim();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return { raw: text }; }
  };

  // 1. Discover existing saved voice profiles
  const listed = parseJsonOut(execCli([...urlArgs, 'voices', 'list', '--json']));
  const savedProfiles = Array.isArray(listed) ? listed : (Array.isArray(listed?.profiles) ? listed.profiles : (Array.isArray(listed?.voices) ? listed.voices : []));

  const resolvedCharacters = {};
  fs.mkdirSync(outputDir, { recursive: true });

  // 2. Resolve or create & lock each character's unique voice profile
  for (const ch of plan.characters) {
    const mode = String(ch.mode || (ch.profileId ? 'existing' : ch.refAudioPath ? 'clone' : ch.description ? 'design' : 'existing')).toLowerCase();
    let match = savedProfiles.find(p =>
      (ch.profileId && String(p.id) === String(ch.profileId)) ||
      (ch.voiceName && String(p.name || '').toLowerCase() === String(ch.voiceName).toLowerCase())
    );
    let created = false;
    let locked = Boolean(match?.locked_audio_path || match?.is_locked || match?.ref_audio_path);

    if (!match) {
      if (mode === 'clone') {
        const args = [...urlArgs, 'voices', 'clone', '--name', ch.voiceName || ch.handle.slice(1), '--audio', ch.refAudioPath, '--json'];
        if (ch.language) args.push('--language', ch.language);
        if (ch.refText) args.push('--ref-text', ch.refText);
        if (ch.engine) args.push('--engine', ch.engine);
        match = parseJsonOut(execCli(args));
        created = true;
        locked = true;
      } else if (mode === 'design') {
        const args = [...urlArgs, 'voices', 'design', '--name', ch.voiceName || ch.handle.slice(1), '--description', ch.description, '--json'];
        if (ch.language) args.push('--language', ch.language);
        if (ch.engine) args.push('--engine', ch.engine);
        match = parseJsonOut(execCli(args));
        created = true;
        locked = false;
      } else {
        throw new Error(`Saved VoiceStudio profile not found for ${ch.handle} (${ch.profileId || ch.voiceName})`);
      }
    }

    const voiceId = String(match?.id || ch.profileId || ch.voiceName);
    const voiceName = String(match?.name || ch.voiceName || voiceId);
    resolvedCharacters[ch.handle] = {
      handle: ch.handle,
      profileId: voiceId,
      voiceName,
      language: ch.language || match?.language || 'zh',
      mode,
      seed: ch.seed ?? null,
      defaultInstruct: ch.defaultInstruct || '',
      created,
      locked,
      lockPending: mode === 'design' && !locked && ch.lockAfterFirstTake !== false
    };
  }

  // 3. Synthesize each dialogue line to a deterministic WAV stem (auto-locking newly designed voices after take 1)
  const dialogue = [];
  for (const [idx, line] of (plan.lines || []).entries()) {
    const lineId = String(line.id || `L${String(idx + 1).padStart(2, '0')}`);
    const charMeta = resolvedCharacters[line.character];
    const safeChar = charMeta.handle.replace(/[^A-Za-z0-9]/g, '');
    const safeLine = lineId.replace(/[^A-Za-z0-9_-]/g, '_');
    const outFile = path.join(outputDir, `${safeLine}_${safeChar}.wav`);

    const speakArgs = [
      ...urlArgs, 'speak',
      '--voice', charMeta.profileId,
      '--language', line.language || charMeta.language || 'zh',
      '--speed', String(line.speed ?? 1.0),
      '-o', outFile,
      '--overwrite',
      '--json'
    ];
    const seed = line.seed ?? charMeta.seed;
    if (seed !== null && seed !== undefined) speakArgs.push('--seed', String(seed));
    const instruct = line.instruct || charMeta.defaultInstruct;
    if (instruct) speakArgs.push('--instruct', instruct);
    if (line.engine) speakArgs.push('--engine', line.engine);
    speakArgs.push(line.text);

    const speakOut = parseJsonOut(execCli(speakArgs));
    if (!fs.existsSync(outFile)) {
      throw new Error(`VoiceStudio did not write expected WAV output: ${outFile}`);
    }

    // Auto-lock newly created design voice immediately after its first take so later lines keep identical timbre
    if (charMeta.lockPending) {
      const historyId = speakOut?.audio_id || speakOut?.history_id || speakOut?.id;
      if (historyId) {
        const lockArgs = [...urlArgs, 'voices', 'lock', charMeta.profileId, '--field', `history_id=${historyId}`, '--json'];
        if (seed !== null && seed !== undefined) lockArgs.push('--field', `seed=${seed}`);
        execCli(lockArgs);
        charMeta.locked = true;
      }
      charMeta.lockPending = false;
    }

    const st = fs.statSync(outFile);
    let durationSec = Number(speakOut?.audio_duration_s || speakOut?.duration_s || 0);
    let sampleRate = null;
    if (!opts.skipProbe && resolvePinnedFfmpeg().ok) {
      try {
        const probed = probeMedia(outFile);
        if (probed.ok && probed.seconds) durationSec = probed.seconds;
        if (probed.audio?.sampleRate) sampleRate = probed.audio.sampleRate;
      } catch {}
    }
    if (!durationSec) durationSec = estimateSpokenSeconds(line.text, line.language || charMeta.language, line.speed ?? 1.0);

    dialogue.push({
      id: lineId,
      shotId: line.shotId || null,
      character: charMeta.handle,
      profileId: charMeta.profileId,
      voiceName: charMeta.voiceName,
      text: line.text,
      path: outFile,
      bytes: st.size,
      sha256: sha256File(outFile),
      startSec: Number(line.startSec ?? 0),
      durationSec,
      sourceDurationSec: durationSec,
      sampleRate,
      volumeDb: line.volumeDb !== undefined ? Number(line.volumeDb) : 0
    });
  }

  const manifest = {
    at: new Date().toISOString(),
    generator: 'TeamStudio-4.2.12-VoiceStudio-Dub',
    outputDir,
    characters: Object.values(resolvedCharacters),
    dialogue,
    validation: { warnings: check.warnings }
  };
  const manifestPath = path.join(outputDir, 'voice-dub-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { ...manifest, manifestPath };
}

function parseSrtTimeToUs(ts) {
  const m = /^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(String(ts || '').trim());
  if (!m) return null;
  const ms = ((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) + Number(m[4]);
  return ms * 1000;
}

function parseSrt(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const blocks = raw.replace(/^\uFEFF/, '').trim().split(/\r?\n\r?\n+/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const timeLineIdx = lines[0].includes('-->') ? 0 : 1;
    const parts = (lines[timeLineIdx] || '').split('-->');
    if (parts.length !== 2) continue;
    const startUs = parseSrtTimeToUs(parts[0]);
    const endUs = parseSrtTimeToUs(parts[1]);
    if (startUs === null || endUs === null || endUs <= startUs) continue;
    const text = lines.slice(timeLineIdx + 1).join('\n').trim();
    if (!text) continue;
    cues.push({ startUs, endUs, durationUs: endUs - startUs, text });
  }
  return cues;
}

function dbToGain(db) {
  if (typeof db !== 'number' || !Number.isFinite(db)) return 1.0;
  return Number(Math.max(0, Math.min(2, Math.pow(10, db / 20))).toFixed(4));
}

function uid() {
  return crypto.randomUUID().toUpperCase();
}

function checkAssetPath(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Asset path must be absolute: ' + file);
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('Asset must be a regular file: ' + file);
  return { path: file, bytes: st.size, sha256: sha256File(file) };
}

function buildCapCutDraft(spec, outputDir) {
  if (!spec || typeof spec !== 'object') throw new Error('Invalid CapCut assembly spec');
  if (!Array.isArray(spec.shots) || !spec.shots.length) throw new Error('Assembly spec requires at least one shot');
  if (typeof outputDir !== 'string' || !path.isAbsolute(outputDir)) throw new Error('outputDir must be an absolute path');

  const projectName = String(spec.projectName || 'TeamStudio-Film-Draft').slice(0, 80);
  const width = Number.isInteger(spec.width) && spec.width > 0 ? spec.width : 1280;
  const height = Number.isInteger(spec.height) && spec.height > 0 ? spec.height : 720;
  const fps = Number.isFinite(spec.fps) && spec.fps > 0 ? spec.fps : 24;
  const nowSec = Math.floor(Date.now() / 1000);
  const nowUs = Date.now() * 1000;
  const draftId = uid();

  const materials = {
    ai_translates: [], audio_balances: [], audio_effects: [], audio_fades: [], audio_track_indexes: [],
    audios: [], beats: [], canvases: [], chromas: [], color_curves: [], digital_humans: [], drafts: [],
    effects: [], flowers: [], green_screens: [], handwrites: [], hsl: [], images: [], log_color_wheels: [],
    loudnesses: [], manual_deformations: [], masks: [], material_animations: [], material_colors: [],
    multi_language_refs: [], placeholders: [], plugin_effects: [], primary_color_wheels: [], realtime_denoises: [],
    shapes: [], smart_crops: [], smart_relights: [], sound_channel_mappings: [], speeds: [], stickers: [],
    tail_leaders: [], text_templates: [], texts: [], time_marks: [], transitions: [], video_effects: [],
    video_trackings: [], videos: [], vocal_beautifys: [], vocal_separations: []
  };

  const inventory = [];
  const warnings = [];
  const mainVideoSegments = [];
  let timelineUs = 0;

  // Track 0: Main Video Track (V1)
  for (const [idx, shot] of spec.shots.entries()) {
    const asset = checkAssetPath(shot.path);
    const id = shot.id || `S${String(idx + 1).padStart(2, '0')}`;
    const srcStartUs = Math.round((Number(shot.trimStartSec) || 0) * 1_000_000);
    const durUs = Math.round((Number(shot.durationSec) || 7.5) * 1_000_000);
    const fullDurUs = Math.round((Number(shot.sourceDurationSec) || Number(shot.durationSec) || 8.0) * 1_000_000);
    const matId = uid(), speedId = uid(), canvasId = uid(), mapId = uid();

    materials.videos.push({
      id: matId,
      material_name: path.basename(asset.path),
      path: asset.path.replace(/\\/g, '/'),
      type: 'video',
      width: shot.width || width,
      height: shot.height || height,
      duration: fullDurUs,
      has_audio: shot.hasAudio !== false,
      category_name: 'local'
    });
    materials.speeds.push({ id: speedId, mode: 0, speed: Number(shot.speed) || 1.0, type: 'speed' });
    materials.canvases.push({ id: canvasId, type: 'canvas_color', color: '#000000' });
    materials.sound_channel_mappings.push({ id: mapId, type: '', audio_channel_mapping: 0, is_config_open: false });

    const scale = Number(shot.scale) || 1.0;
    const tx = Number(shot.transformX) || 0.0;
    const ty = Number(shot.transformY) || 0.0;
    mainVideoSegments.push({
      id: uid(),
      material_id: matId,
      extra_material_refs: [speedId, canvasId, mapId],
      source_timerange: { start: srcStartUs, duration: durUs },
      target_timerange: { start: timelineUs, duration: durUs },
      volume: shot.volumeDb !== undefined ? dbToGain(shot.volumeDb) : 1.0,
      visible: true,
      speed: Number(shot.speed) || 1.0,
      clip: {
        alpha: 1.0,
        flip: { horizontal: false, vertical: false },
        rotation: 0.0,
        scale: { x: scale, y: scale },
        transform: { x: tx, y: ty }
      },
      hdr_settings: { intensity: 1.0, mode: 1, nits: 1000 },
      render_index: 0,
      track_render_index: 0
    });
    inventory.push({ role: 'video_shot', id, ...asset, targetStartUs: timelineUs, durationUs: durUs });
    timelineUs += durUs;
  }

  const tracks = [{ id: uid(), type: 'video', flag: 0, attribute: 0, segments: mainVideoSegments }];

  // Optional Overlay VFX Track (V2)
  if (Array.isArray(spec.overlays) && spec.overlays.length) {
    const overlaySegments = [];
    for (const [idx, ov] of spec.overlays.entries()) {
      const asset = checkAssetPath(ov.path);
      const startUs = Math.round((Number(ov.startSec) || 0) * 1_000_000);
      const durUs = Math.round((Number(ov.durationSec) || 6.0) * 1_000_000);
      const fullDurUs = Math.round((Number(ov.sourceDurationSec) || Number(ov.durationSec) || 10.0) * 1_000_000);
      const matId = uid(), speedId = uid();
      materials.videos.push({
        id: matId,
        material_name: path.basename(asset.path),
        path: asset.path.replace(/\\/g, '/'),
        type: 'video',
        width: ov.width || width,
        height: ov.height || height,
        duration: fullDurUs,
        has_audio: false,
        category_name: 'local'
      });
      materials.speeds.push({ id: speedId, mode: 0, speed: 1.0, type: 'speed' });
      overlaySegments.push({
        id: uid(),
        material_id: matId,
        extra_material_refs: [speedId],
        source_timerange: { start: 0, duration: Math.min(durUs, fullDurUs) },
        target_timerange: { start: startUs, duration: Math.min(durUs, fullDurUs) },
        volume: 0.0,
        visible: true,
        speed: 1.0,
        clip: {
          alpha: typeof ov.opacity === 'number' ? ov.opacity : 0.35,
          flip: { horizontal: false, vertical: false },
          rotation: 0.0,
          scale: { x: 1.0, y: 1.0 },
          transform: { x: 0.0, y: 0.0 }
        },
        blend_mode: ov.blendMode || 'screen',
        render_index: 1,
        track_render_index: 1
      });
      inventory.push({ role: 'vfx_overlay', id: ov.id || `V${idx + 1}`, ...asset, targetStartUs: startUs, durationUs: durUs });
    }
    tracks.push({ id: uid(), type: 'video', flag: 0, attribute: 0, segments: overlaySegments });
  }

  // Optional Per-Character VoiceStudio Dry Dialogue Tracks (A_Dialog_<Character>)
  const dialogueCharacters = [];
  if (Array.isArray(spec.dialogue) && spec.dialogue.length) {
    const byChar = new Map();
    for (const item of spec.dialogue) {
      const charKey = String(item?.character || '@Speaker').trim();
      if (!byChar.has(charKey)) byChar.set(charKey, []);
      byChar.get(charKey).push(item);
    }
    for (const [charKey, charLines] of byChar.entries()) {
      const dialogSegments = [];
      for (const [idx, item] of charLines.entries()) {
        const asset = checkAssetPath(item.path);
        const startUs = Math.round((Number(item.startSec) || 0) * 1_000_000);
        const durUs = Math.round((Number(item.durationSec) || 2.0) * 1_000_000);
        const fullDurUs = Math.round((Number(item.sourceDurationSec) || Number(item.durationSec) || 2.0) * 1_000_000);
        const matId = uid(), speedId = uid();
        materials.audios.push({
          id: matId,
          name: `${charKey}_${path.basename(asset.path)}`,
          path: asset.path.replace(/\\/g, '/'),
          type: 'sound',
          duration: fullDurUs,
          category_name: 'local'
        });
        materials.speeds.push({ id: speedId, mode: 0, speed: 1.0, type: 'speed' });
        dialogSegments.push({
          id: uid(),
          material_id: matId,
          extra_material_refs: [speedId],
          source_timerange: { start: Math.round((Number(item.trimStartSec) || 0) * 1_000_000), duration: Math.min(durUs, fullDurUs) },
          target_timerange: { start: startUs, duration: Math.min(durUs, fullDurUs) },
          volume: item.volumeDb !== undefined ? dbToGain(item.volumeDb) : 1.0,
          visible: true,
          speed: 1.0
        });
        inventory.push({
          role: 'voice_dialogue',
          id: item.id || `D_${charKey}_${idx + 1}`,
          character: charKey,
          profileId: item.profileId || null,
          shotId: item.shotId || null,
          ...asset,
          targetStartUs: startUs,
          durationUs: Math.min(durUs, fullDurUs)
        });
      }
      dialogueCharacters.push(charKey);
      tracks.push({
        id: uid(),
        type: 'audio',
        name: `A_Dialog_${charKey}`,
        flag: 0,
        attribute: 0,
        segments: dialogSegments
      });
    }
    if (spec.music?.path && (spec.music.volumeDb === undefined || Number(spec.music.volumeDb) > -9)) {
      warnings.push('BGM track volumeDb > -9 dB while VoiceStudio dialogue tracks exist; duck BGM to -12..-18 dB under dialogue in CapCut');
    }
  }

  // Original BGM Music Track (A1)
  if (spec.music?.path) {
    const asset = checkAssetPath(spec.music.path);
    const trimDurUs = Math.min(
      Math.round((Number(spec.music.durationSec) || (timelineUs / 1_000_000)) * 1_000_000),
      timelineUs
    );
    const fullDurUs = Math.round((Number(spec.music.sourceDurationSec) || Number(spec.music.durationSec) || (timelineUs / 1_000_000)) * 1_000_000);
    const matId = uid(), speedId = uid(), fadeId = uid();
    materials.audios.push({
      id: matId,
      name: path.basename(asset.path),
      path: asset.path.replace(/\\/g, '/'),
      type: 'extract_music',
      duration: fullDurUs,
      category_name: 'local'
    });
    materials.speeds.push({ id: speedId, mode: 0, speed: 1.0, type: 'speed' });
    materials.audio_fades.push({
      id: fadeId,
      fade_in_duration: Math.round((Number(spec.music.fadeInSec) || 0) * 1_000_000),
      fade_out_duration: Math.round((Number(spec.music.fadeOutSec) || 1.2) * 1_000_000),
      fade_type: 0,
      type: 'audio_fade'
    });
    tracks.push({
      id: uid(),
      type: 'audio',
      flag: 0,
      attribute: 0,
      segments: [{
        id: uid(),
        material_id: matId,
        extra_material_refs: [speedId, fadeId],
        source_timerange: { start: Math.round((Number(spec.music.trimStartSec) || 0) * 1_000_000), duration: trimDurUs },
        target_timerange: { start: 0, duration: trimDurUs },
        volume: spec.music.volumeDb !== undefined ? dbToGain(spec.music.volumeDb) : 0.72,
        visible: true,
        speed: 1.0
      }]
    });
    inventory.push({ role: 'bgm_music', id: 'BGM', ...asset, targetStartUs: 0, durationUs: trimDurUs });
  }

  // Royalty-Free SFX Track (A2)
  if (Array.isArray(spec.sfx) && spec.sfx.length) {
    const sfxSegments = [];
    for (const [idx, item] of spec.sfx.entries()) {
      const asset = checkAssetPath(item.path);
      const startUs = Math.round((Number(item.startSec) || 0) * 1_000_000);
      const durUs = Math.round((Number(item.durationSec) || 4.0) * 1_000_000);
      const fullDurUs = Math.round((Number(item.sourceDurationSec) || Number(item.durationSec) || 5.0) * 1_000_000);
      const matId = uid(), speedId = uid();
      materials.audios.push({
        id: matId,
        name: path.basename(asset.path),
        path: asset.path.replace(/\\/g, '/'),
        type: 'sound',
        duration: fullDurUs,
        category_name: 'local'
      });
      materials.speeds.push({ id: speedId, mode: 0, speed: 1.0, type: 'speed' });
      sfxSegments.push({
        id: uid(),
        material_id: matId,
        extra_material_refs: [speedId],
        source_timerange: { start: Math.round((Number(item.trimStartSec) || 0) * 1_000_000), duration: Math.min(durUs, fullDurUs) },
        target_timerange: { start: startUs, duration: Math.min(durUs, fullDurUs) },
        volume: item.volumeDb !== undefined ? dbToGain(item.volumeDb) : 0.5,
        visible: true,
        speed: 1.0
      });
      inventory.push({ role: 'sfx', id: item.id || `A${idx + 1}`, ...asset, targetStartUs: startUs, durationUs: durUs });
    }
    tracks.push({ id: uid(), type: 'audio', flag: 0, attribute: 0, segments: sfxSegments });
  }

  // Subtitles Track (T1)
  let cues = [];
  if (typeof spec.srtPath === 'string' && spec.srtPath) {
    const srtAsset = checkAssetPath(spec.srtPath);
    cues = parseSrt(fs.readFileSync(srtAsset.path, 'utf8'));
    inventory.push({ role: 'subtitles_srt', id: 'SRT', ...srtAsset });
  } else if (Array.isArray(spec.subtitles)) {
    cues = spec.subtitles.map(c => ({
      startUs: Math.round(Number(c.startSec) * 1_000_000),
      endUs: Math.round(Number(c.endSec) * 1_000_000),
      durationUs: Math.round((Number(c.endSec) - Number(c.startSec)) * 1_000_000),
      text: String(c.text || '').trim()
    })).filter(c => c.text && c.durationUs > 0);
  }
  if (cues.length) {
    const textSegments = [];
    for (const cue of cues) {
      const matId = uid();
      const contentJson = JSON.stringify({
        text: cue.text,
        styles: [{
          fill: { content: { solid: { color: [1, 1, 1] } } },
          strokes: [{ content: { solid: { color: [0, 0, 0] } }, width: 0.08 }],
          size: 7.0,
          range: [0, cue.text.length]
        }]
      });
      materials.texts.push({
        id: matId,
        type: 'subtitle',
        content: contentJson,
        alignment: 1,
        font_size: 7.0,
        global_alpha: 1.0
      });
      textSegments.push({
        id: uid(),
        material_id: matId,
        extra_material_refs: [],
        source_timerange: null,
        target_timerange: { start: cue.startUs, duration: cue.durationUs },
        visible: true,
        clip: { alpha: 1.0, flip: { horizontal: false, vertical: false }, rotation: 0.0, scale: { x: 1.0, y: 1.0 }, transform: { x: 0.0, y: -0.78 } },
        render_index: 14000
      });
    }
    tracks.push({ id: uid(), type: 'text', flag: 0, attribute: 0, segments: textSegments });
  }

  const draftContent = {
    canvas_config: { height, ratio: `${width}:${height}`, width },
    color_space: 0,
    config: { maintrack_adsorb: true, original_sound_last_index: 1, subtitle_recognition_id: '' },
    cover: null,
    create_time: nowSec,
    duration: timelineUs,
    extra_info: { generated_by: 'TeamStudio-4.2.12-film-assemble' },
    fps,
    free_render_index_mode_on: false,
    group_container: null,
    id: draftId,
    keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
    materials,
    name: projectName,
    new_version: '110.0.0',
    platform: { app_id: 359289, app_source: 'cc', app_version: '8.7.0', os: 'windows' },
    render_index_track_mode_on: false,
    tracks,
    update_time: nowSec,
    version: 360000
  };

  const draftMeta = {
    draft_cloud_capcut_purchase_info: '',
    draft_cover: 'draft_cover.jpg',
    draft_fold_path: outputDir.replace(/\\/g, '/'),
    draft_id: draftId,
    draft_is_ai_packaging_used: false,
    draft_is_invisible: false,
    draft_materials: [{ type: 0, value: inventory.filter(x => x.role === 'video_shot' || x.role === 'vfx_overlay').map(x => ({ create_time: nowSec, duration: x.durationUs || 0, extra_info: path.basename(x.path), file_Path: x.path.replace(/\\/g, '/'), height, width, id: uid(), metetype: 'video' })) }],
    draft_name: projectName,
    draft_removable_storage_device: '',
    draft_root_path: path.dirname(outputDir).replace(/\\/g, '/'),
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: timelineUs
  };

  fs.mkdirSync(outputDir, { recursive: true });
  const writeJson = (name, obj) => {
    const file = path.join(outputDir, name);
    fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    return { name, bytes: fs.statSync(file).size, sha256: sha256File(file) };
  };

  const written = [
    writeJson('draft_content.json', draftContent),
    writeJson('draft_meta_info.json', draftMeta),
    writeJson('draft_agency_config.json', { is_auto_agency_enabled: false, is_auto_agency_popup: false, is_single_agency_mode: false, mabs: [] }),
    writeJson('draft_virtual_store.json', { draft_materials: [], draft_virtual_store: [{ type: 0, value: [{ creation_time: nowSec, display_name: '', filter_type: 0, id: '', import_time: nowSec, import_time_us: nowUs, sort_sub_type: 0, sort_type: 0 }] }] })
  ];
  const summary = {
    projectName,
    draftId,
    outputDir,
    canvas: { width, height, fps },
    durationSec: Number((timelineUs / 1_000_000).toFixed(3)),
    trackSummary: tracks.map(t => ({ type: t.type, ...(t.name ? { name: t.name } : {}), segments: t.segments.length })),
    dialogueCharacters,
    warnings,
    assetCount: inventory.length,
    written,
    assets: inventory
  };
  writeJson('capcut-import-summary.json', summary);
  return summary;
}

function probeMedia(file) {
  const ff = resolvePinnedFfmpeg();
  if (!ff.ok) throw new Error('Pinned ffmpeg unavailable: ' + ff.reason);
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('Not a regular media file');
  const r = cp.spawnSync(ff.exe, ['-nostdin', '-hide_banner', '-protocol_whitelist', 'file', '-i', file, '-f', 'null', '-'], {
    windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 2 * 1024 * 1024
  });
  const log = String(r.stderr || '');
  const video = /Video:\s*([a-zA-Z0-9_]+).*?\b([1-9]\d{1,4})x([1-9]\d{1,4})\b/.exec(log);
  const audio = /Audio:\s*([a-zA-Z0-9_]+).*?(\d+)\s*Hz/.exec(log);
  const time = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
  return {
    path: file,
    bytes: st.size,
    sha256: sha256File(file),
    ok: r.status === 0,
    seconds: time ? Number((Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3])).toFixed(3)) : null,
    video: video ? { codec: video[1], width: Number(video[2]), height: Number(video[3]) } : null,
    audio: audio ? { codec: audio[1], sampleRate: Number(audio[2]) } : null
  };
}

async function runPreflight({ includeBrowser = false, checkFlow = false, checkFlowMusic = false, checkVoiceStudio = false } = {}) {
  const ffmpeg = resolvePinnedFfmpeg();
  const muse = require('./muse-bot.cjs').configured();
  const rr = require('./relay-router.cjs').getStatus({ persist: false });
  const ep = require('./evolution-playbook.cjs');
  const voiceStudio = probeVoiceStudio({ checkLive: checkVoiceStudio });
  const playbooks = {
    film_full_pipeline: Boolean(ep.safePlaybookFile('film_full_pipeline')),
    film_mv_pipeline: Boolean(ep.safePlaybookFile('film_mv_pipeline'))
  };
  let browser = null;
  if (includeBrowser) {
    try {
      browser = await require('./ego-task.js').preflightProfiles({ slots: [1, 2, 3, 4], checkFlow, checkFlowMusic });
    } catch (e) {
      browser = { preflight: false, error: e.message };
    }
  }
  return {
    at: new Date().toISOString(),
    version: '4.2.12',
    ffmpeg: { ok: ffmpeg.ok, reason: ffmpeg.reason || null },
    voiceStudio: {
      installed: voiceStudio.installed,
      cliReady: voiceStudio.cliReady,
      hasProfileDb: voiceStudio.hasProfileDb,
      version: voiceStudio.version,
      running: voiceStudio.running
    },
    museBot: muse,
    relay: {
      configuredRoutes: rr.configuredRoutes,
      recommendedRoute: rr.recommendedRoute,
      recommendedModel: rr.recommendedModel,
      healthyCount: rr.candidates.filter(c => c.state === 'HEALTHY').length,
      halfOpenCount: rr.candidates.filter(c => c.state === 'HALF_OPEN').length
    },
    playbooks,
    browser
  };
}

if (require.main === module) {
  (async () => {
    const argv = process.argv.slice(2);
    const [cmd, a1, a2] = argv;
    if (cmd === '--preflight') {
      const args = argv.slice(1);
      const res = await runPreflight({
        includeBrowser: args.includes('--browser'),
        checkFlow: args.includes('--check-flow'),
        checkFlowMusic: args.includes('--check-music'),
        checkVoiceStudio: args.includes('--check-voicestudio')
      });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === '--voicestudio-status') {
      const res = probeVoiceStudio({ checkLive: !argv.includes('--offline') });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === '--lint-prompts') {
      const strict = argv.includes('--strict');
      const fileArg = argv.slice(1).find(x => !x.startsWith('--'));
      const data = JSON.parse(fs.readFileSync(fileArg, 'utf8'));
      const shots = Array.isArray(data) ? data : data.shots;
      const res = lintFlowPrompts(shots, { strict });
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exit(2);
    } else if (cmd === '--lint-voice-bible') {
      const plan = JSON.parse(fs.readFileSync(a1, 'utf8'));
      const res = validateVoiceBible(plan);
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exit(2);
    } else if (cmd === '--voicestudio-dub') {
      const plan = JSON.parse(fs.readFileSync(a1, 'utf8'));
      const res = runVoiceStudioDub(plan, path.resolve(a2));
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === '--capcut-draft') {
      const spec = JSON.parse(fs.readFileSync(a1, 'utf8'));
      const res = buildCapCutDraft(spec, path.resolve(a2));
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === '--probe') {
      console.log(JSON.stringify(probeMedia(path.resolve(a1)), null, 2));
    } else {
      console.error('Usage: node film-assemble.cjs [--preflight [--browser] [--check-flow] [--check-music] [--check-voicestudio] | --voicestudio-status | --lint-prompts [--strict] <shots.json> | --lint-voice-bible <voice-plan.json> | --voicestudio-dub <voice-plan.json> <outDir> | --capcut-draft <assembly.json> <outDir> | --probe <mediaFile>]');
      process.exit(1);
    }
  })().catch(e => { console.error(e.message); process.exit(1); });
}

module.exports = {
  resolvePinnedFfmpeg,
  lintFlowPrompts,
  estimateSpokenSeconds,
  validateVoiceBible,
  probeVoiceStudio,
  runVoiceStudioDub,
  parseSrt,
  parseSrtTimeToUs,
  dbToGain,
  buildCapCutDraft,
  probeMedia,
  runPreflight,
  GEMINI_WEB_SAFE_CHARS
};
