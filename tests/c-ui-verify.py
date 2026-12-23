"""Isolated C2 UI verification using loopback mock RPC + headless Microsoft Edge."""
import datetime
import hashlib
import functools
import http.server
import json
import pathlib
import re
import socketserver
import threading

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
STUDIO_HTML = SRC_ROOT / "app" / "server" / "studio.html"
EVIDENCE_DIR = SRC_ROOT / "evidence"
NONCE = "a1b2c3d4" * 8


def build_fixtures():
    nodes = [
        {"id": "flow_music", "name": "Flow Music", "models": [], "note": ""},
        {"id": "flow_video", "name": "Flow 视频", "models": [], "note": ""},
        {"id": "stitch_ui", "name": "Stitch", "models": [], "note": ""},
        {"id": "pomelli", "name": "Pomelli", "models": [], "note": ""},
        {"id": "muse_web1", "name": "Muse 1", "models": ["muse-drive"], "note": ""},
        {"id": "muse_web2", "name": "Muse 2", "models": ["muse-drive"], "note": ""},
        {"id": "muse_web3", "name": "Muse 3", "models": ["muse-drive"], "note": ""},
        {"id": "doubao", "name": "豆包", "models": [], "note": ""},
    ]
    teams = [
        {
            "id": "team_c2_ok",
            "name": "创作与云端联合核验队",
            "goal": "验证无 verified 的创作媒体、HTML 结构与云端 TSV 附件展示",
            "stages": [
                {
                    "id": "st1",
                    "name": "创作产物",
                    "roles": [
                        {"id": "r_wav", "name": "音频成曲", "node": "flow_music", "task": "交付 WAV", "model": "", "access": "只读"},
                        {"id": "r_mp4", "name": "宣传短片", "node": "flow_video", "task": "交付 MP4", "model": "", "access": "只读"},
                        {"id": "r_html", "name": "界面原型", "node": "stitch_ui", "task": "交付 HTML", "model": "", "access": "只读"},
                    ],
                },
                {
                    "id": "st2",
                    "name": "云端分镜",
                    "roles": [
                        {"id": "r_tsv", "name": "Muse 分镜表", "node": "muse_web1", "task": "交付 TSV", "model": "muse-drive", "access": "只读"},
                    ],
                },
                {
                    "id": "st3",
                    "name": "独立验收",
                    "roles": [
                        {"id": "r_gate", "name": "豆包验收", "node": "doubao", "task": "验收全套交付", "model": "", "access": "只读", "gate": True},
                    ],
                },
            ],
        }
    ]

    job1_id = "11111111-1111-4111-8111-111111111111"
    job2_id = "22222222-2222-4222-8222-222222222222"
    job3_id = "33333333-3333-4333-8333-333333333333"
    job4_id = "44444444-4444-4444-8444-444444444444"

    jobs = {
        job1_id: {
            "id": job1_id,
            "teamId": "team_c2_ok",
            "teamName": "创作与云端联合核验队",
            "goal": "展示已解码、HTML 结构已核、云附件已核",
            "task": "制作主题配乐、宣传视频、页面原型及时间轴表格",
            "status": "succeeded",
            "recordFormat": 4,
            "createdAt": "2026-12-16T00:01:00.000Z",
            "startedAt": "2026-12-16T00:01:02.000Z",
            "endedAt": "2026-12-16T00:03:10.000Z",
            "stages": [
                {
                    "name": "创作产物",
                    "status": "succeeded",
                    "roles": [
                        {
                            "name": "音频成曲",
                            "node": "flow_music",
                            "model": "",
                            "access": "只读",
                            "status": "succeeded",
                            "startedAt": "2026-12-16T00:01:02.000Z",
                            "endedAt": "2026-12-16T00:01:22.000Z",
                            "text": "Flow Music 本机文件验收记录。仅证明文件特征，不证明来源或内容质量。",
                            "resultDigest": "1" * 64,
                            "artifact": {
                                "path": "C:\\Users\\fake_user_hidden\\exports\\deliverable.wav",
                                "format": "wav",
                                "bytes": 105918,
                                "audioCodec": "pcm_s16le",
                                "sampleRate": 44100,
                                "seconds": 1.2,
                                "kind": "可解码音频",
                                "sha256": "a" * 64,
                            },
                        },
                        {
                            "name": "宣传短片",
                            "node": "flow_video",
                            "model": "",
                            "access": "只读",
                            "status": "succeeded",
                            "startedAt": "2026-12-16T00:01:02.000Z",
                            "endedAt": "2026-12-16T00:01:30.000Z",
                            "text": "Flow 视频 本机文件验收记录。",
                            "resultDigest": "2" * 64,
                            "artifact": {
                                "path": "C:\\Users\\fake_user_hidden\\exports\\deliverable.mp4",
                                "format": "mp4",
                                "bytes": 12343,
                                "width": 320,
                                "height": 240,
                                "seconds": 1.0,
                                "audioCodec": "aac",
                                "sampleRate": 44100,
                                "kind": "可解码视频",
                                "sha256": "b" * 64,
                            },
                        },
                        {
                            "name": "界面原型",
                            "node": "stitch_ui",
                            "model": "",
                            "access": "只读",
                            "status": "succeeded",
                            "startedAt": "2026-12-16T00:01:02.000Z",
                            "endedAt": "2026-12-16T00:01:15.000Z",
                            "text": "Stitch 本机文件验收记录。仅核根结构，未执行脚本。",
                            "resultDigest": "3" * 64,
                            "artifact": {
                                "path": "C:\\Users\\fake_user_hidden\\exports\\deliverable.html",
                                "format": "html",
                                "bytes": 207,
                                "kind": "网页源码，只核结构，未执行",
                                "sha256": "c" * 64,
                            },
                        },
                    ],
                    "receipt": {"at": "2026-12-16T00:01:31.000Z", "digest": "a0" * 32},
                },
                {
                    "name": "云端分镜",
                    "status": "succeeded",
                    "roles": [
                        {
                            "name": "Muse 分镜表",
                            "node": "muse_web1",
                            "model": "muse-drive",
                            "access": "只读",
                            "status": "succeeded",
                            "startedAt": "2026-12-16T00:01:32.000Z",
                            "endedAt": "2026-12-16T00:02:40.000Z",
                            "text": "timeline.tsv 96字节",
                            "resultDigest": "4" * 64,
                            "artifactSpec": {"required": True, "filename": "timeline.tsv", "format": "tsv", "rows": 2, "columns": 4, "durationMs": 10000},
                            "artifact": {
                                "filename": "timeline.tsv",
                                "format": "tsv",
                                "bytes": 512,
                                "sha256": "d" * 64,
                                "verified": True,
                                "source": "drive-queue",
                                "tsv": {"rows": 2, "columns": 4, "durationMs": 10000, "cutPointsMs": [4000]},
                            },
                        }
                    ],
                    "receipt": {"at": "2026-12-16T00:02:41.000Z", "digest": "b0" * 32},
                },
                {
                    "name": "独立验收",
                    "status": "succeeded",
                    "roles": [
                        {
                            "name": "豆包验收",
                            "node": "doubao",
                            "model": "",
                            "gate": True,
                            "verdict": "approve",
                            "access": "只读",
                            "status": "succeeded",
                            "startedAt": "2026-12-16T00:02:42.000Z",
                            "endedAt": "2026-12-16T00:03:10.000Z",
                            "text": "通过。全阶段交付已通过实测解码与规格校验。",
                            "resultDigest": "5" * 64,
                        }
                    ],
                    "receipt": {"at": "2026-12-16T00:03:10.000Z", "digest": "c0" * 32},
                },
            ],
        },
        job2_id: {
            "id": job2_id,
            "teamId": "team_c2_wait",
            "teamName": "等候交件与缺件示例队",
            "goal": "展示等待交件与必交附件等待态",
            "task": "导出视觉主海报并补交时间轴表格",
            "status": "running",
            "recordFormat": 4,
            "createdAt": "2026-12-16T00:04:00.000Z",
            "startedAt": "2026-12-16T00:04:01.000Z",
            "stages": [
                {
                    "name": "等待导出",
                    "status": "running",
                    "roles": [
                        {
                            "name": "主视觉海报",
                            "node": "pomelli",
                            "model": "",
                            "access": "只读",
                            "status": "running",
                            "taskPhase": "creativeWait",
                            "startedAt": "2026-12-16T00:04:01.000Z",
                            "creation": {
                                "issuedAt": "2026-12-16T00:04:01.000Z",
                                "name": "Pomelli",
                                "guide": "C:\\Users\\secret_alice\\guide\\SKILL.md",
                                "order": "C:\\Users\\secret_alice\\jobs\\creative-order.json",
                                "folder": "C:\\Users\\secret_alice\\exports",
                                "help": "由授权执行者使用 Pomelli 按工单操作。\n工单 C:\\Users\\secret_alice\\jobs\\creative-order.json\n请导出到 C:\\Users\\secret_alice\\exports\\deliverable.png",
                            },
                        },
                        {
                            "name": "必交分镜附件",
                            "node": "muse_web2",
                            "model": "muse-drive",
                            "access": "只读",
                            "status": "running",
                            "taskPhase": "pollingDrive",
                            "startedAt": "2026-12-16T00:04:01.000Z",
                            "artifactSpec": {"required": True, "filename": "timeline.tsv", "format": "tsv", "durationMs": 8000},
                        },
                    ],
                }
            ],
        },
        job3_id: {
            "id": job3_id,
            "teamId": "team_c2_fail",
            "teamName": "异常拦截与证据不足队",
            "goal": "验证校验失败、证据不足、XSS 转义及敏感信息脱敏",
            "task": "排查 https://drive.google.com/file/d/abc?token=TOPSECRET999 账号 alice@example.com 凭据 sk-secretkey1234567890",
            "status": "failed",
            "reason": "阶段内校验失败：请检查 C:\\Users\\secret_alice\\private\\clip.mp4",
            "recordFormat": 4,
            "createdAt": "2026-12-16T00:05:00.000Z",
            "startedAt": "2026-12-16T00:05:01.000Z",
            "endedAt": "2026-12-16T00:05:20.000Z",
            "stages": [
                {
                    "name": "媒体与云件校验",
                    "status": "failed",
                    "roles": [
                        {
                            "name": "短片解码校核",
                            "node": "flow_video",
                            "model": "",
                            "access": "只读",
                            "status": "failed",
                            "startedAt": "2026-12-16T00:05:01.000Z",
                            "endedAt": "2026-12-16T00:05:10.000Z",
                            "reason": "未找到可播放的视频画面。路径 C:\\Users\\secret_alice\\private\\<img src=x onerror=\"window.__c2_xss=1\">clip.mp4，账号 alice@example.com",
                        },
                        {
                            "name": "云端坏件拦截",
                            "node": "muse_web3",
                            "model": "muse-drive",
                            "access": "只读",
                            "status": "failed",
                            "startedAt": "2026-12-16T00:05:01.000Z",
                            "endedAt": "2026-12-16T00:05:12.000Z",
                            "reason": "<script>window.__c2_xss=2</script> 未通过校验 sk-secretkey1234567890",
                            "artifactSpec": {"required": True, "filename": "timeline.tsv", "format": "tsv"},
                            "artifact": {
                                "filename": "<img src=x onerror=\"window.__c2_xss=1\">clip.mp4",
                                "format": "tsv",
                                "bytes": 256,
                                "sha256": "e" * 64,
                                "verified": False,
                            },
                        },
                    ],
                },
                {
                    "name": "复核结论",
                    "status": "failed",
                    "roles": [
                        {
                            "name": "证据核对员",
                            "node": "doubao",
                            "model": "",
                            "gate": True,
                            "verdict": "insufficient",
                            "access": "只读",
                            "status": "failed",
                            "startedAt": "2026-12-16T00:05:13.000Z",
                            "endedAt": "2026-12-16T00:05:20.000Z",
                            "text": "证据不足。仅见文本摘要，缺少可解码视频与授权依据。",
                            "reason": "独立验收判定证据不足，已阻止后续接力。",
                        }
                    ],
                },
            ],
        },
        job4_id: {
            "id": job4_id,
            "teamId": "team_c2_legacy",
            "teamName": "旧版历史归档任务",
            "goal": "测试旧记录缺字段可读性与安全脱敏",
            "task": "v2 旧版历史创作导出查看",
            "status": "succeeded",
            "recordFormat": 2,
            "createdAt": "2025-11-01T10:00:00.000Z",
            "startedAt": "2025-11-01T10:00:02.000Z",
            "endedAt": "2025-11-01T10:02:00.000Z",
            "stages": [
                {
                    "name": "历史输出",
                    "status": "succeeded",
                    "roles": [
                        {
                            "name": "旧海报成品",
                            "node": "pomelli",
                            "model": "",
                            "access": "只读",
                            "status": "succeeded",
                            "startedAt": "2025-11-01T10:00:02.000Z",
                            "endedAt": "2025-11-01T10:02:00.000Z",
                            "text": "旧版记录导出路径 C:\\Users\\legacy_bob\\exports\\old.png",
                            "artifact": {
                                "path": "C:\\Users\\legacy_bob\\exports\\old.png",
                            },
                        }
                    ],
                }
            ],
        },
    }

    traces = {}
    for jid, j in jobs.items():
        rows = []
        for si, st in enumerate(j["stages"]):
            for ri, role in enumerate(st["roles"]):
                rows.append({
                    "at": role.get("endedAt") or role.get("startedAt") or j["createdAt"],
                    "type": "failed" if role["status"] == "failed" else "done",
                    "stage": si,
                    "index": ri,
                    "message": role.get("reason") or (role["name"] + " 状态：" + role["status"]),
                })
        traces[jid] = {
            "id": jid,
            "format": j.get("recordFormat", 4),
            "rows": rows,
            "accepted": sum(len(s["roles"]) for s in j["stages"]) if j.get("recordFormat", 4) >= 4 else 0,
            "verified": sum(1 for s in j["stages"] if s["status"] == "succeeded") if j.get("recordFormat", 4) >= 4 else 0,
            "missing": [],
            "reconciliation": [],
            "continuation": None,
        }
    return {"version": 1, "nodes": nodes, "teams": teams}, jobs, traces


class Handler(http.server.BaseHTTPRequestHandler):
    def __init__(self, *args, html_doc="", studio_data=None, jobs=None, traces=None, **kwargs):
        self.html_doc = html_doc
        self.studio_data = studio_data
        self.jobs = jobs
        self.traces = traces
        super().__init__(*args, **kwargs)

    def log_message(self, format, *args):
        return

    def _send(self, code, ctype, body_bytes):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        )
        self.send_header("Content-Length", str(len(body_bytes)))
        self.end_headers()
        self.wfile.write(body_bytes)

    def do_GET(self):
        if self.path == "/studio":
            self._send(200, "text/html; charset=utf-8", self.html_doc.encode("utf-8"))
        else:
            self._send(404, "text/plain; charset=utf-8", b"not found")

    def do_POST(self):
        if self.path != "/rpc" or self.headers.get("X-Studio-Nonce") != NONCE:
            self._send(403, "application/json; charset=utf-8", json.dumps({"isError": True, "content": [{"type": "text", "text": "forbidden"}]}).encode("utf-8"))
            return
        ln = int(self.headers.get("Content-Length", "0"))
        req = json.loads(self.rfile.read(ln).decode("utf-8"))
        name = req.get("name")
        args = req.get("arguments") or {}

        if name == "load_studio":
            sc = {"revision": 1, "data": {**self.studio_data, "active": "team_c2_ok"}}
        elif name == "list_team_runs":
            sc = {"jobs": list(self.jobs.values()), "unreadable": 0}
        elif name == "team_status":
            sc = self.jobs[args["id"]]
        elif name == "team_trace":
            sc = self.traces[args["id"]]
        elif name == "list_projects":
            sc = {"projects": []}
        elif name == "quota_status":
            sc = {"providers": []}
        elif name == "connection_summary":
            sc = {"version": "4.2.5", "drive": {"mounted": False, "matched": False}}
        else:
            sc = {}
        self._send(200, "application/json; charset=utf-8", json.dumps({"structuredContent": sc}, ensure_ascii=False).encode("utf-8"))


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


def main():
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    raw = STUDIO_HTML.read_text(encoding="utf-8")
    headed = raw if re.search(r"<head\b", raw, re.I) else re.sub(r"<html\b[^>]*>", r"\g<0><head>", raw, count=1, flags=re.I)
    injected = re.sub(
        r"<head\b[^>]*>",
        lambda m: m.group(0) + f'<script>window.__studioNonce="{NONCE}";</script>',
        headed,
        count=1,
        flags=re.I,
    )
    injected = re.sub(r"connect-src\s+'none'", "connect-src 'self'", injected, flags=re.I)

    studio_data, jobs, traces = build_fixtures()
    handler = functools.partial(Handler, html_doc=injected, studio_data=studio_data, jobs=jobs, traces=traces)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    th = threading.Thread(target=server.serve_forever, daemon=True)
    th.start()

    checks = []
    console_errors = []
    page_errors = []
    outside = []
    def local_only(route):
        if route.request.url.startswith(f"http://127.0.0.1:{port}/"):
            return route.continue_()
        outside.append(route.request.resource_type)
        return route.abort()

    def check(label, cond, extra=""):
        if not cond:
            raise AssertionError(f"{label} failed" + (f": {extra}" if extra else ""))
        checks.append(label)

    forbidden = [
        "secret_alice",
        "legacy_bob",
        "fake_user_hidden",
        "alice@example.com",
        "TOPSECRET999",
        "sk-secretkey1234567890",
        "C:\\Users\\",
    ]

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, channel="msedge")
            try:
                # -------------------------------------------------------
                # 1) Wide desktop viewport (1440x900)
                # -------------------------------------------------------
                ctx_w = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                ctx_w.route("**/*", local_only)
                page = ctx_w.new_page()
                page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                page.on("pageerror", lambda e: page_errors.append(str(e)))
                page.goto(f"http://127.0.0.1:{port}/studio", wait_until="networkidle")
                page.wait_for_selector(".ds-station", timeout=10000)

                # Inspect Job 1 overview stations + modal
                overview_text = page.locator("#deskContent").inner_text()
                for expected_state in ["已解码", "HTML 结构已核", "云附件已核", "通过验收"]:
                    check(f"W1 overview renders '{expected_state}'", expected_state in overview_text, overview_text[:300])

                # Open flow_music (WAV) detail modal and save wide screenshot
                page.locator('.ds-station[data-desk="node"][data-value="0.0"]').click()
                page.wait_for_selector("#inspector[open] .af-card", timeout=5000)
                wav_text = page.locator("#inspector").inner_text()
                check("W2 flow_music WAV without verified renders as '已解码'",
                      "已解码" in wav_text and "校验失败" not in wav_text and "103.4 KB" in wav_text and "1.2 秒" in wav_text and "44100 Hz" in wav_text and "pcm_s16le" in wav_text,
                      wav_text)
                check("W3 decoded caveat present", "不等于创作质量" in wav_text, wav_text)
                page.screenshot(path=str(EVIDENCE_DIR / "c-ui-wide.png"), full_page=False)

                # Switch to proof tab and ensure no raw path leaked
                page.locator('#inspector [data-desk="tab"][data-value="0.0:proof"]').click()
                proof_text = page.locator("#inspector").inner_text()
                check("W4 proof tab shows deliverable filename & SHA-256 without raw C:\\Users",
                      "deliverable.wav" in proof_text and ("a" * 64) in proof_text and "fake_user_hidden" not in proof_text,
                      proof_text)

                # Check stitch_ui HTML detail modal
                page.locator('#inspector [data-desk="dismiss"]').click()
                page.locator('.ds-station[data-desk="node"][data-value="0.2"]').click()
                page.wait_for_selector("#inspector[open] .af-card", timeout=5000)
                html_text = page.locator("#inspector").inner_text()
                check("W5 stitch_ui HTML renders as 'HTML 结构已核' and unexecuted",
                      "HTML 结构已核" in html_text and "未执行" in html_text and "校验失败" not in html_text,
                      html_text)
                page.locator('#inspector [data-desk="dismiss"]').click()

                # Switch to Job 2 (waiting / missing spec)
                page.locator('#deskHistory [data-desk="pick"][data-value="22222222-2222-4222-8222-222222222222"]').click()
                page.locator('#deskContent h1', has_text='等候交件与缺件示例队').wait_for(timeout=10000)
                j2_text = page.locator("#deskContent").inner_text()
                check("W6 Job 2 renders '等待交件'", "等待交件" in j2_text, j2_text)
                page.locator('.ds-station[data-desk="node"][data-value="0.0"]').click()
                page.wait_for_selector("#inspector[open] .af-card", timeout=5000)
                j2_modal = page.locator("#inspector").inner_text()
                check("W7 Job 2 creation wait scrubs secret_alice path",
                      "等待交件" in j2_modal and "secret_alice" not in j2_modal and "C:\\Users\\" not in j2_modal,
                      j2_modal)
                page.locator('#inspector [data-desk="dismiss"]').click()

                # Switch to Job 3 (failed + insufficient + XSS + secret redaction)
                page.locator('#deskHistory [data-desk="pick"][data-value="33333333-3333-4333-8333-333333333333"]').click()
                page.locator('#deskContent h1', has_text='异常拦截与证据不足队').wait_for(timeout=10000)
                j3_text = page.locator("#deskContent").inner_text()
                check("W8 Job 3 renders both '校验失败' and '证据不足'",
                      "校验失败" in j3_text and "证据不足" in j3_text,
                      j3_text)

                # Open full record dialog (#dlg) on Job 3 to test jobCard rendering + XSS + redaction
                page.locator('.ds-banner [data-desk="original"]').click()
                page.wait_for_selector("#dlg[open] .af-card", timeout=5000)
                dlg_text_w = page.locator("#dlg").inner_text()
                check("W9 jobCard wide shows '校验失败' + '证据不足'",
                      "校验失败" in dlg_text_w and "证据不足" in dlg_text_w,
                      dlg_text_w)
                for bad_tok in forbidden:
                    check(f"W10 wide redacted/scrubbed '{bad_tok}'", bad_tok not in dlg_text_w and bad_tok not in page.locator("#deskContent").inner_text())
                xss_state_w = page.evaluate("() => ({xss: window.__c2_xss ?? null, injectedImg: document.querySelectorAll('img[src=\"x\"]').length, overflow: document.documentElement.scrollWidth > window.innerWidth + 2})")
                check("W11 zero XSS, zero injected img, zero wide overflow",
                      xss_state_w["xss"] is None and xss_state_w["injectedImg"] == 0 and not xss_state_w["overflow"],
                      str(xss_state_w))
                page.locator('#dlg [data-do="cancel"]').first.click()

                # Switch to Job 4 (legacy incomplete)
                page.locator('#deskHistory [data-desk="pick"][data-value="44444444-4444-4444-8444-444444444444"]').click()
                page.locator('#deskContent h1', has_text='旧版历史归档任务').wait_for(timeout=10000)
                page.locator('.ds-station[data-desk="node"][data-value="0.0"]').click()
                page.wait_for_selector("#inspector[open] .af-card", timeout=5000)
                j4_modal = page.locator("#inspector").inner_text()
                check("W12 Job 4 legacy missing fields renders '旧记录信息不全' cleanly without legacy_bob",
                      "旧记录信息不全" in j4_modal and "old.png" in j4_modal and "legacy_bob" not in j4_modal,
                      j4_modal)
                ctx_w.close()

                # -------------------------------------------------------
                # 2) Narrow mobile viewport (390x844)
                # -------------------------------------------------------
                ctx_n = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1)
                ctx_n.route("**/*", local_only)
                npage = ctx_n.new_page()
                npage.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                npage.on("pageerror", lambda e: page_errors.append(str(e)))
                npage.goto(f"http://127.0.0.1:{port}/studio", wait_until="networkidle")
                npage.wait_for_selector(".ds-station", timeout=10000)

                overflow_hub_n = npage.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 2")
                check("N1 narrow hub overview zero horizontal overflow", not overflow_hub_n)

                # Open full record then click "所有记录" inside #dlg to show all 4 jobs and inspect all 7 states
                npage.locator('.ds-banner [data-desk="original"]').click()
                npage.wait_for_selector("#dlg[open] [data-do='history']", timeout=5000)
                npage.locator("#dlg [data-do='history']").click()
                npage.locator("#dlg .run h1, #dlg .run strong", has_text="旧版历史归档任务").wait_for(timeout=5000)
                all_dlg_text = npage.locator("#dlg").inner_text()
                for state_label in ["等待交件", "已解码", "HTML 结构已核", "云附件已核", "校验失败", "证据不足", "旧记录信息不全"]:
                    check(f"N2 narrow history jobCard renders '{state_label}'", state_label in all_dlg_text)
                for bad_tok in forbidden:
                    check(f"N3 narrow redacted/scrubbed '{bad_tok}'", bad_tok not in all_dlg_text)

                # Scroll to Job 3 failure + insufficient section inside #dlg and check narrow layout + screenshot
                npage.locator("#dlg .run", has_text="异常拦截与证据不足队").scroll_into_view_if_needed()
                npage.wait_for_timeout(150)
                narrow_metrics = npage.evaluate("() => ({xss: window.__c2_xss ?? null, injectedImg: document.querySelectorAll('img[src=\"x\"]').length, pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 2, dlgOverflow: document.querySelector('#dlg .form').scrollWidth > document.querySelector('#dlg .form').clientWidth + 2})")
                check("N4 narrow dialog zero XSS & zero horizontal overflow",
                      narrow_metrics["xss"] is None and narrow_metrics["injectedImg"] == 0 and not narrow_metrics["pageOverflow"] and not narrow_metrics["dlgOverflow"],
                      str(narrow_metrics))
                npage.screenshot(path=str(EVIDENCE_DIR / "c-ui-narrow.png"), full_page=False)
                ctx_n.close()
            finally:
                browser.close()
    finally:
        server.shutdown()

    check("G1 zero browser console errors", len(console_errors) == 0, str(console_errors))
    check("G2 zero uncaught pageerrors", len(page_errors) == 0, str(page_errors))
    check("G3 isolated views requested loopback only", not outside, str(outside))

    report = {
        "completedAt": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M +08:00"),
        "passed": len(checks),
        "checks": checks,
        "external": 0,
        "offlineIsolated": True,
        "consoleErrors": console_errors,
        "pageErrors": page_errors,
        "viewports": {"wide": "1440x900", "narrow": "390x844"},
        "screenshots": ["evidence/c-ui-wide.png", "evidence/c-ui-narrow.png"],
        "screenshotHashes": {n:hashlib.sha256((EVIDENCE_DIR / f"c-ui-{n}.png").read_bytes()).hexdigest()
                            for n in ("wide", "narrow")},
        "panel": hashlib.sha256(STUDIO_HTML.read_bytes()).hexdigest(),
    }
    (EVIDENCE_DIR / "c-ui.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"PASS {len(checks)} C2 UI checks (wide 1440x900 + narrow 390x844, consoleErrors=0)")


if __name__ == "__main__":
    main()
