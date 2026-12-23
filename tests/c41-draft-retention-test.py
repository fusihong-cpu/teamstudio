"""R4.1 draft retention & control comparison regression suite.

Covers:
1. All 9 draft-retention scenarios from B-side REVIEW.md (6 defect cases + 3 controls).
2. Same-name multi-team partial failure & full-acceptance isolation (no teamName confusion).
3. Closed-modal partial-failure toast notification.
4. Control comparison against read-only R4 C4 studio.html when available (verifying old C4 HTML
   fails on the exact 6 cases while new C4.1 studio.html passes all scenarios with zero draft loss).

JSON evidence strictly separates real simulated host runs (logged by c4-ux-host.cjs) from
UI-layer reply injections (simulated partial/total start failures).
"""
import argparse
import hashlib
import json
import pathlib
import subprocess
import tempfile
import threading
import time
import urllib.request
import uuid
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
LANE_ROOT = SRC_ROOT.parent
EVIDENCE_DIR = LANE_ROOT / "evidence"
HOST_SCRIPT = HERE / "c4-ux-host.cjs"
NEW_HTML = SRC_ROOT / "app/server/studio.html"

CASES_9 = [
    "only-A",
    "both",
    "partial",
    "only-B",
    "edited-in-flight",
    "switch-in-flight",
    "switch-stale",
    "none-started",
    "alpha-fails",
]
EXPECTED_OLD_FAIL = ["both", "partial", "only-B", "edited-in-flight", "switch-in-flight", "alpha-fails"]
EXPECTED_OLD_PASS = ["only-A", "switch-stale", "none-started"]


def find_old_c4_html(explicit: str | None) -> pathlib.Path | None:
    if explicit:
        p = pathlib.Path(explicit).resolve(strict=True)
        return p
    if len(SRC_ROOT.parents) > 3:
        candidate = SRC_ROOT.parents[3] / "C3/R4/v/src/app/server/studio.html"
        if candidate.is_file():
            return candidate.resolve()
    return None


def make_team(team_id: str, name: str, is_beta: bool = False) -> dict:
    a = {
        "id": team_id,
        "name": name,
        "goal": "WorkBuddy 拆解 → Gemini 网页 X → Muse 1 (4000ms) → 豆包独立验收",
        "stages": [
            {"id": str(uuid.uuid4()), "name": "任务拆解", "roles": [{"id": str(uuid.uuid4()), "name": "WorkBuddy 拆解", "node": "codebuddy", "task": "拆解 brief", "model": "", "access": "只读"}]},
            {"id": str(uuid.uuid4()), "name": "Gemini 网页创作", "roles": [{"id": str(uuid.uuid4()), "name": "Gemini 网页 X 创作", "node": "gemini_web2", "task": "槽位 2 创作", "model": "gemini-ego", "access": "只读", "dispatchNode": "codebuddy", "dispatchModel": ""}]},
            {"id": str(uuid.uuid4()), "name": "Muse 云端交付", "roles": [{"id": str(uuid.uuid4()), "name": "Muse 1 云端交付", "node": "muse_web1", "task": "交付 timeline.tsv", "model": "muse-drive", "access": "只读", "artifactSpec": {"required": True, "filename": "timeline.tsv", "format": "tsv", "rows": 2, "columns": 4, "durationMs": 10000, "cutPointsMs": [4000]}}]},
            {"id": str(uuid.uuid4()), "name": "豆包独立验收", "roles": [{"id": str(uuid.uuid4()), "name": "豆包独立验收", "node": "doubao", "task": "独立验收", "model": "", "access": "只读", "gate": True}]},
        ],
    }
    if not is_beta:
        return a
    b = deepcopy(a)
    b["goal"] = "Codex 主号 → Gemini 网页 A → Muse 2 (6000ms) → 豆包独立验收"
    for st in b["stages"]:
        for r in st["roles"]:
            for k in ("name", "task", "node", "dispatchNode"):
                if k in r:
                    for old, new in [
                        ("codebuddy", "codex_main"),
                        ("gemini_web2", "gemini_web1"),
                        ("muse_web1", "muse_web2"),
                        ("WorkBuddy", "Codex 主号"),
                        ("网页 X", "网页 A"),
                        ("槽位 2", "槽位 1"),
                        ("Muse 1", "Muse 2"),
                    ]:
                        r[k] = r[k].replace(old, new)
            if "artifactSpec" in r:
                r["artifactSpec"]["cutPointsMs"] = [6000]
    return b


def build_seed() -> dict:
    t_a = make_team("11111111-1111-4111-8111-11111111111a", "团队甲", is_beta=False)
    t_b = make_team("22222222-2222-4222-8222-22222222222b", "团队乙", is_beta=True)
    return {
        "version": 1,
        "active": t_b["id"],
        "nodes": [
            {"id": "codebuddy", "name": "WorkBuddy", "models": [], "note": ""},
            {"id": "codex_main", "name": "Codex 主号", "models": [], "note": ""},
            {"id": "doubao", "name": "豆包", "models": [], "note": ""},
            {"id": "gemini_web1", "name": "Gemini 网页 A", "models": ["gemini-ego"], "note": ""},
            {"id": "gemini_web2", "name": "Gemini 网页 X", "models": ["gemini-ego"], "note": ""},
            {"id": "muse_web1", "name": "Muse 1", "models": ["muse-drive"], "note": ""},
            {"id": "muse_web2", "name": "Muse 2", "models": ["muse-drive"], "note": ""},
        ],
        "teams": [t_a, t_b],
    }


def make_proxy(html_bytes: bytes, host_port: int, nonce: str, case_state: dict):
    headed = html_bytes.decode("utf-8")
    if "<head" not in headed.lower():
        headed = headed.replace("<html>", "<html><head>", 1)
    served_html = (
        headed.replace("connect-src 'none'", "connect-src 'self'")
        .replace("<head>", f'<head><script>window.__studioNonce="{nonce}";</script>', 1)
        .encode("utf-8")
    )

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def do_GET(self):
            if self.path != "/studio":
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(served_html)))
            self.end_headers()
            self.wfile.write(served_html)

        def do_POST(self):
            if self.path != "/rpc":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            raw_req = self.rfile.read(length)
            op = json.loads(raw_req.decode("utf-8"))
            req = urllib.request.Request(
                f"http://127.0.0.1:{host_port}/rpc",
                data=raw_req,
                headers={"Content-Type": "application/json", "X-Studio-Nonce": self.headers.get("X-Studio-Nonce", "")},
                method="POST",
            )
            if op.get("name") == "run_relay_teams":
                case_name = case_state["case"]
                case_state["outgoingAt"] = time.monotonic()
                with urllib.request.urlopen(req, timeout=15) as resp:
                    raw_resp = resp.read()
                    status = resp.status
                case_state["receivedAt"] = time.monotonic()
                body = json.loads(raw_resp.decode("utf-8"))
                jobs = (body.get("structuredContent") or {}).get("jobs", [])
                case_state["originalJobIds"] = len([j for j in jobs if j.get("id")])
                case_state["hostRejected"] = bool(body.get("isError"))
                if case_name in ("switch-in-flight", "partial-closed-toast"):
                    time.sleep(1.9)
                if case_name in ("partial", "alpha-fails", "none-started", "partial-closed-toast"):
                    assert len(jobs) == 2 and jobs[0]["teamName"] == "团队甲" and jobs[1]["teamName"] == "团队乙"
                    for j in jobs:
                        if case_name == "none-started" or (case_name in ("partial", "partial-closed-toast") and j["teamName"] == "团队乙") or (case_name == "alpha-fails" and j["teamName"] == "团队甲"):
                            j.pop("id", None)
                            j["status"] = "failed"
                            j["reason"] = "模拟未启动"
                    case_state["injections"].append({"suite": case_state["suite"], "case": case_name, "type": "UI only - simulated start failure", "jobs": jobs})
                    raw_resp = json.dumps(body, ensure_ascii=False).encode("utf-8")
                elif case_name in ("same-name-partial", "same-name-all-accepted"):
                    assert len(jobs) == 2 and jobs[0]["teamName"] == "团队甲" and jobs[1]["teamName"] == "团队乙"
                    # Simulate colliding teamName returned in receipt (both report "团队乙", matching the non-owner team!)
                    jobs[0]["teamName"] = "团队乙"
                    jobs[1]["teamName"] = "团队乙"
                    if case_name == "same-name-partial":
                        jobs[1].pop("id", None)
                        jobs[1]["status"] = "failed"
                        jobs[1]["reason"] = "模拟未启动"
                    case_state["injections"].append({"suite": case_state["suite"], "case": case_name, "type": "UI only - simulated colliding teamName receipt", "jobs": jobs})
                    raw_resp = json.dumps(body, ensure_ascii=False).encode("utf-8")
                case_state["deliveredAt"] = time.monotonic()
            else:
                with urllib.request.urlopen(req, timeout=15) as resp:
                    raw_resp = resp.read()
                    status = resp.status
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw_resp)))
            self.end_headers()
            self.wfile.write(raw_resp)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv


def post_control(port: int, nonce: str, payload: dict):
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/__control",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-Studio-Nonce": nonce},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.load(resp)


def run_suite(html_path: pathlib.Path, cases_list: list[str], suite_name: str, is_new: bool) -> dict:
    html_bytes = html_path.read_bytes()
    html_sha = hashlib.sha256(html_bytes).hexdigest()
    results = []
    external_urls = []
    console_errors = []
    page_errors = []

    with tempfile.TemporaryDirectory(prefix=f"ts-c41-{suite_name}-") as tmp:
        tmp_dir = pathlib.Path(tmp).resolve()
        seed_path = tmp_dir / "seed.json"
        log_path = tmp_dir / "rpc.jsonl"
        seed_path.write_text(json.dumps(build_seed(), ensure_ascii=False), encoding="utf-8")

        host_proc = subprocess.Popen(
            ["node", str(HOST_SCRIPT), "--root", str(tmp_dir), "--log", str(log_path), "--seed", str(seed_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            cwd=str(SRC_ROOT),
        )
        proxy_srv = None
        case_state = {"suite": suite_name, "case": "", "injections": [], "outgoingAt": None, "receivedAt": None, "deliveredAt": None, "originalJobIds": 0, "hostRejected": False}
        try:
            ready = host_proc.stdout.readline().strip()
            if not ready.startswith("READY "):
                raise RuntimeError(f"Host failed: {ready} / {host_proc.stderr.read()}")
            _, port_s, nonce = ready.split()
            host_port = int(port_s)
            proxy_srv = make_proxy(html_bytes, host_port, nonce, case_state)
            proxy_port = proxy_srv.server_address[1]
            studio_url = f"http://127.0.0.1:{proxy_port}/studio"

            with sync_playwright() as p:
                browser = p.chromium.launch(channel="msedge", headless=True)
                try:
                    for k in cases_list:
                        case_state["case"] = k
                        case_state["outgoingAt"] = None
                        case_state["receivedAt"] = None
                        case_state["deliveredAt"] = None
                        case_state["originalJobIds"] = 0
                        case_state["hostRejected"] = False
                        post_control(host_port, nonce, {"relayMode": "simulate", "interceptDelayMs": 1800 if k in ("edited-in-flight", "switch-stale") else 0})

                        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                        page = ctx.new_page()
                        page.on("console", lambda m: console_errors.append(f"{suite_name}/{k}: {m.text}") if m.type == "error" else None)
                        page.on("pageerror", lambda e: page_errors.append(f"{suite_name}/{k}: {e}"))
                        page.on("request", lambda req: external_urls.append(req.url) if not req.url.startswith((f"http://127.0.0.1:{proxy_port}/", "data:")) else None)

                        page.goto(studio_url, wait_until="networkidle")
                        page.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                        page.locator('.ds-nav[data-desk="editor"]').click()
                        page.locator("#root h1", has_text="团队").wait_for(timeout=5000)

                        def pick_idx(index: int, expected_name: str):
                            page.locator("nav [data-do=pick]").nth(index).click()
                            page.locator("#root h1", has_text=expected_name).wait_for(timeout=5000)
                            time.sleep(0.55)

                        def open_dlg():
                            page.locator("#root [data-do=dispatch]").click()
                            page.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision").wait_for(timeout=5000)
                            return page.locator('#dlg [name=task]')

                        def cancel_dlg():
                            page.locator('#dlg [data-do=cancel]').first.click()
                            page.locator('#dlg[open]').wait_for(state="hidden", timeout=5000)

                        if k in ("same-name-partial", "same-name-all-accepted"):
                            a_text = f"甲队提交同名回执测试 {k}"
                            b_text = f"乙队未提交独立草稿 {k}"

                            pick_idx(1, "团队乙")
                            open_dlg().fill(b_text)
                            cancel_dlg()

                            pick_idx(0, "团队甲")
                            ta = open_dlg()
                            a_before = ta.input_value()
                            ta.fill(a_text)
                            page.locator("#dlg label.pickteam", has_text="团队乙").locator("input").click()
                            checked = page.evaluate("[...document.querySelectorAll('#dlg [name=teamId]:checked')].map(x=>x.value)")
                            page.locator('#dlg [data-do=submitRun]:not([disabled])').wait_for(timeout=5000)
                            page.locator('#dlg [data-do=submitRun]').click()
                            page.locator('#dlg[open] .runhead').first.wait_for(timeout=8000)
                            dlg_text = page.locator("#dlg").inner_text()
                            cancel_dlg()

                            pick_idx(1, "团队乙")
                            b_after = open_dlg().input_value()
                            cancel_dlg()

                            pick_idx(0, "团队甲")
                            a_after = open_dlg().input_value()
                            cancel_dlg()

                            checks = {
                                "initialIsolation": a_before == "",
                                "preservesTeamBetaDraft": b_after == b_text,
                            }
                            if k == "same-name-partial":
                                checks["preservesOwnerOnPartialFailure"] = a_after == a_text
                                checks["showsFailedNoticeInModal"] = "团队乙 · 模拟未启动" in dlg_text
                            else:
                                checks["clearsOwnerOnAllAccepted"] = a_after == ""
                            results.append({
                                "case": k,
                                "checkedTeams": checked,
                                "alphaAfter": a_after,
                                "betaAfter": b_after,
                                "checks": checks,
                                "allPassed": all(checks.values()),
                            })
                            ctx.close()
                            continue

                        a_text = f"甲队本次提交的任务 {k}"
                        b_text = f"乙队未提交的独立草稿 {k}"
                        new_text = f"等待回执时新写的内容 {k}"

                        pick_idx(1, "团队乙")
                        open_dlg().fill(b_text)
                        cancel_dlg()
                        beta_after_cancel = None
                        if k == "both":
                            beta_after_cancel = open_dlg().input_value()
                            cancel_dlg()

                        pick_idx(0, "团队甲")
                        ta = open_dlg()
                        alpha_before = ta.input_value()
                        ta.fill(a_text)
                        if k in ("both", "partial", "only-B", "alpha-fails", "none-started", "partial-closed-toast"):
                            page.locator("#dlg label.pickteam", has_text="团队乙").locator("input").click()
                        if k == "only-B":
                            page.locator("#dlg label.pickteam", has_text="团队甲").locator("input").click()
                        checked = page.evaluate("[...document.querySelectorAll('#dlg [name=teamId]:checked')].map(x=>x.value)")

                        page.locator('#dlg [data-do=submitRun]:not([disabled])').wait_for(timeout=5000)
                        page.locator('#dlg [data-do=submitRun]').click()

                        deadline = time.monotonic() + 8.0
                        if k in ("switch-in-flight", "partial-closed-toast"):
                            while case_state["receivedAt"] is None and time.monotonic() < deadline:
                                time.sleep(0.03)
                        else:
                            while case_state["outgoingAt"] is None and time.monotonic() < deadline:
                                time.sleep(0.03)

                        editable = None
                        actual_new_text = None
                        switched_t = None
                        switched_before_response = None
                        dlg_ack_text = ""
                        toast_text = ""

                        if k == "edited-in-flight":
                            editable = page.evaluate("!document.querySelector('#dlg [name=task]').readOnly && !document.querySelector('#dlg [name=task]').disabled")
                            if editable:
                                page.locator('#dlg [name=task]').fill(new_text)
                                actual_new_text = page.locator('#dlg [name=task]').input_value()

                        if k in ("switch-in-flight", "switch-stale", "partial-closed-toast"):
                            if k in ("switch-in-flight", "partial-closed-toast"):
                                assert case_state["receivedAt"] is not None
                            cancel_dlg()
                            pick_idx(1, "团队乙")
                            switched_t = time.monotonic()
                            switched_before_response = case_state["deliveredAt"] is None
                            deadline2 = time.monotonic() + 8.0
                            while case_state["deliveredAt"] is None and time.monotonic() < deadline2:
                                time.sleep(0.05)
                            time.sleep(0.3)
                            toast_text = page.locator("#msg").inner_text()
                        elif k == "none-started":
                            page.locator('#dlg .err', has_text="模拟未启动").wait_for(timeout=8000)
                            cancel_dlg()
                        else:
                            page.locator('#dlg[open] .runhead').first.wait_for(timeout=8000)
                            dlg_ack_text = page.locator("#dlg").inner_text()
                            cancel_dlg()

                        pick_idx(1, "团队乙")
                        beta_after = open_dlg().input_value()
                        cancel_dlg()

                        pick_idx(0, "团队甲")
                        alpha_after = open_dlg().input_value()
                        cancel_dlg()

                        checks = {
                            "initialIsolation": alpha_before == "",
                            "preservesOtherDraft": beta_after == b_text,
                        }
                        if k == "both":
                            checks["controlReopen"] = beta_after_cancel == b_text
                            if is_new:
                                checks["clearsSubmittedOwner"] = alpha_after == ""
                        if k == "only-A":
                            checks["clearsSubmittedUnchanged"] = alpha_after == ""
                        if k == "none-started":
                            checks["noAcceptedPreserveSource"] = alpha_after == a_text
                        if k == "edited-in-flight":
                            checks["editProtected"] = (not editable) or (alpha_after == new_text)
                        if k == "switch-in-flight":
                            checks["switchWhileWaiting"] = (
                                case_state["originalJobIds"] == 1
                                and case_state["receivedAt"] < switched_t < case_state["deliveredAt"]
                            )
                            checks["clearsSubmittedOwner"] = alpha_after == ""
                            if is_new:
                                checks["toastShown"] = "任务已提交，可在运行记录中查看。" in toast_text
                        if k == "switch-stale":
                            checks["staleGuardPreserves"] = switched_before_response is True and case_state["hostRejected"] and alpha_after == a_text
                        if k == "only-B":
                            checks["clearsSubmittedOwner"] = alpha_after == ""
                        if k in ("partial", "alpha-fails") and is_new:
                            expected_failed_label = "团队乙 · 模拟未启动" if k == "partial" else "团队甲 · 模拟未启动"
                            checks["preservesOwnerOnPartialFailure"] = alpha_after == a_text
                            checks["showsFailedNoticeInModal"] = expected_failed_label in dlg_ack_text
                        if k == "partial-closed-toast":
                            checks["preservesOwnerOnPartialFailure"] = alpha_after == a_text
                            checks["partialToastShown"] = "部分团队已提交，未启动项请核对运行记录。" in toast_text

                        results.append({
                            "case": k,
                            "checkedTeams": checked,
                            "alphaBefore": alpha_before,
                            "alphaAfter": alpha_after,
                            "betaExpected": b_text,
                            "betaAfter": beta_after,
                            "newText": actual_new_text,
                            "checks": checks,
                            "allPassed": all(checks.values()),
                        })
                        ctx.close()
                finally:
                    browser.close()
        finally:
            if proxy_srv:
                proxy_srv.shutdown()
                proxy_srv.server_close()
            if host_proc.poll() is None:
                host_proc.terminate()
            host_proc.wait(timeout=5)

        records = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
        run_records = [r for r in records if r.get("op", "").startswith("run_")]

    return {
        "suite": suite_name,
        "targetHtml": str(html_path),
        "targetHtmlSha256": html_sha,
        "externalRequests": external_urls,
        "consoleErrors": console_errors,
        "pageErrors": page_errors,
        "simulatedHostRuns": run_records,
        "uiReplyInjections": case_state["injections"],
        "passedCases": [r["case"] for r in results if r["allPassed"]],
        "failedCases": [r["case"] for r in results if not r["allPassed"]],
        "cases": results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="R4.1 draft retention & control comparison tests.")
    parser.add_argument("--old-html", default=None, help="Optional path to old R4 C4 studio.html for control comparison.")
    parser.add_argument("--out", default=str(EVIDENCE_DIR / "c41-draft-retention.json"))
    args = parser.parse_args()

    new_cases = CASES_9 + ["same-name-partial", "same-name-all-accepted", "partial-closed-toast"]
    new_res = run_suite(NEW_HTML, new_cases, "new_c41", is_new=True)
    assert not new_res["externalRequests"], f"External requests detected: {new_res['externalRequests']}"
    assert not new_res["consoleErrors"], f"Console errors: {new_res['consoleErrors']}"
    assert not new_res["pageErrors"], f"Page errors: {new_res['pageErrors']}"
    assert len(new_res["failedCases"]) == 0, f"New C4.1 HTML failed cases: {new_res['failedCases']}"

    old_html = find_old_c4_html(args.old_html)
    old_res = None
    if old_html is not None:
        old_res = run_suite(old_html, CASES_9, "old_c4_control", is_new=False)
        assert not old_res["externalRequests"]
        assert not old_res["consoleErrors"]
        assert not old_res["pageErrors"]
        assert set(old_res["failedCases"]) == set(EXPECTED_OLD_FAIL), f"Expected old C4 HTML to fail {EXPECTED_OLD_FAIL}, got {old_res['failedCases']}"
        assert set(old_res["passedCases"]) == set(EXPECTED_OLD_PASS), f"Expected old C4 HTML controls to pass {EXPECTED_OLD_PASS}, got {old_res['passedCases']}"

    payload = {
        "script": "tests/c41-draft-retention-test.py",
        "external": 0,
        "newC41": {
            "targetHtml": new_res["targetHtml"],
            "targetHtmlSha256": new_res["targetHtmlSha256"],
            "passedCount": len(new_res["passedCases"]),
            "totalCount": len(new_cases),
            "passedCases": new_res["passedCases"],
            "failedCases": new_res["failedCases"],
            "simulatedHostRunCount": len(new_res["simulatedHostRuns"]),
            "uiReplyInjectionCount": len(new_res["uiReplyInjections"]),
            "cases": new_res["cases"],
        },
        "oldC4Control": None if old_res is None else {
            "targetHtml": old_res["targetHtml"],
            "targetHtmlSha256": old_res["targetHtmlSha256"],
            "expectedFailedCases": EXPECTED_OLD_FAIL,
            "actualFailedCases": old_res["failedCases"],
            "expectedPassedCases": EXPECTED_OLD_PASS,
            "actualPassedCases": old_res["passedCases"],
            "matchesExpectedDefects": True,
            "simulatedHostRunCount": len(old_res["simulatedHostRuns"]),
            "uiReplyInjectionCount": len(old_res["uiReplyInjections"]),
            "cases": old_res["cases"],
        },
        "simulatedHostRuns": {
            "newC41": new_res["simulatedHostRuns"],
            "oldC4Control": [] if old_res is None else old_res["simulatedHostRuns"],
        },
        "uiReplyInjections": {
            "newC41": new_res["uiReplyInjections"],
            "oldC4Control": [] if old_res is None else old_res["uiReplyInjections"],
        },
    }

    out_path = pathlib.Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    old_msg = f", old-C4-control failed={len(old_res['failedCases'])}/9" if old_res else ""
    print(f"PASS {len(new_res['passedCases'])}/{len(new_cases)} C4.1 draft-retention cases (external=0{old_msg})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
