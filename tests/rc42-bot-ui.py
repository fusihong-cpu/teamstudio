"""Exercise the real built panel and isolated C2 storage. Only the provider boundary is intercepted."""
import datetime
import hashlib
import json
import os
import pathlib
import runpy
import subprocess
import tempfile
import uuid

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = ROOT / "evidence" / "rc42-bot-ui"
C2 = runpy.run_path(str(HERE / "c2-team-relay-ui.py"))
LAYOUT = runpy.run_path(str(HERE / "c4-ux-e2e.py"))["check_dialog_layout"]
NAME = "四岗 Bot 协作队"
TASK = "合成测试任务：完成四岗接力，交付符合 timeline.tsv 规格的分镜表。只用隔离测试环境。"
SPEC = {"required": True, "filename": "timeline.tsv", "format": "tsv", "rows": 2, "columns": 4,
        "durationMs": 10000, "cutPointsMs": [4000]}


def output(filename, content):
    path = OUT / filename
    assert path.resolve() == path and path.parent == OUT
    if path.exists():
        assert path.is_file() and path.stat().st_nlink == 1
    path.write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def status_fixture(saved_team, job_id, order_id, phase="botQueued", state="running", transport=None):
    team = json.loads(json.dumps(saved_team))
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    for i, stage in enumerate(team["stages"]):
        role = stage["roles"][0]
        stage["status"] = role["status"] = "succeeded" if i < 2 else state if i == 2 else "queued"
        if i < 3:
            role["startedAt"] = now
        if i < 2:
            role["text"] = "上游合成材料"
        if i == 2:
            role.update(taskOrder=order_id, taskPhase=phase)
            if transport:
                role.update(cloudReceipt={"transport": transport, "slot": 1, "orderId": order_id, "ref": "bot-ref-1", "recovered": True},
                            artifact={"verified": True, "filename": "timeline.tsv", "bytes": 40,
                                      "sha256": "a" * 64, "format": "tsv", "tsv": {"rows": 2, "columns": 4}},
                            text="合成回执")
    return {"teamName": NAME, "task": TASK, "id": job_id, "teamId": team["id"], "createdAt": now, "startedAt": now,
            "recordFormat": 4, "status": state, "stages": team["stages"]}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    assert OUT.resolve() == OUT
    checks, errors, external, recovery, shots = [], [], [], [], []
    panel_sha = hashlib.sha256((ROOT / "app/server/studio.html").read_bytes()).hexdigest()
    job_id, order_id = str(uuid.uuid4()), str(uuid.uuid4())
    fixture = None

    def ok(label, test, detail=""):
        if not test:
            raise AssertionError(f"{label} failed {detail}")
        checks.append(label)

    def shot(page, name):
        path = OUT / (name + ".png")
        assert path.resolve() == path and (not path.exists() or path.stat().st_nlink == 1)
        page.screenshot(path=str(path), full_page=False)
        shots.append(path.name)

    def layout(page, label, button):
        proof = LAYOUT(page, [button, '[data-do="cancel"]'])
        ok(label, not proof["pageOv"] and not proof["formOv"] and
           all(x["inViewport"] and x["unobstructed"] for x in proof["buttons"].values()), proof)

    seed = C2["build_seed_data"]()
    for n in range(3, 9):
        seed["nodes"].append({"id": "muse_web" + str(n), "name": "Muse " + str(n),
                              "models": ["muse-drive", "muse-auto"], "note": ""})

    with tempfile.TemporaryDirectory(prefix="rc42-bot-", dir=str(OUT)) as tmp:
        temp = pathlib.Path(tmp)
        log, source = temp / "rpc.jsonl", temp / "seed.json"
        source.write_text(json.dumps(seed, ensure_ascii=False), encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if k.upper() in (
            "SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "OS", "SYSTEMDRIVE")}
        env["TEMP"] = env["TMP"] = str(temp)
        proc = subprocess.Popen(["node", str(HERE / "c2-rpc-host.cjs"), "--root", str(temp), "--log", str(log),
                                 "--seed", str(source)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                encoding="utf-8", cwd=str(ROOT), env=env,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

        def rows(op):
            return [r for r in C2["read_log"](log) if r["op"] == op]

        try:
            ready = proc.stdout.readline().strip()
            if not ready.startswith("READY "):
                raise RuntimeError("C2 host failed " + proc.stderr.read()[:320])
            _, port, nonce = ready.split()
            base = "http://127.0.0.1:" + port

            def intercept(route):
                request = route.request
                if not request.url.startswith(base + "/"):
                    external.append(request.resource_type)
                    return route.abort()
                if request.url == base + "/rpc" and request.method == "POST":
                    body = request.post_data_json
                    name = body["name"]
                    if name == "recover_relay":
                        recovery.append(body["arguments"])
                        return route.fulfill(json={"isError": True, "content": [
                            {"type": "text", "text": "隔离测试已截停断点续取"}]})
                    if name == "list_team_runs" and fixture:
                        return route.fulfill(json={"structuredContent": {"jobs": [fixture], "unreadable": 0}})
                    if name not in {"load_studio", "save_studio", "list_teams", "list_team_runs", "run_relay_teams",
                                    "connection_summary", "list_projects", "project_quota", "quota_snapshot"}:
                        if name.startswith(("run_", "recover_", "workflow_", "cloud_", "web_", "open_")):
                            errors.append("unexpected route " + name)
                            return route.abort()
                return route.continue_()

            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge", headless=True, args=["--disable-background-networking"])
                try:
                    def editor(width, height, heading):
                        ctx = browser.new_context(viewport={"width": width, "height": height}, service_workers="block")
                        ctx.route("**/*", intercept)
                        page = ctx.new_page()
                        page.set_default_timeout(14000)
                        page.on("pageerror", lambda e: errors.append(str(e)))
                        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
                        page.goto(base + "/studio", wait_until="networkidle")
                        page.locator('.ds-nav[data-desk="editor"]').click()
                        page.locator("h1", has_text=heading).wait_for()
                        return page

                    def dispatch(page, revision):
                        page.locator('#root [data-do="dispatch"]').click()
                        page.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision " + str(revision)).wait_for()

                    page = editor(1440, 900, "原有纯文本队")
                    page.locator('[data-do="new"]').first.click()
                    select = page.locator('#dlg [name=template]')
                    preview = page.locator('#dlg #tplPreview')
                    ok("blank remains default", select.input_value() == "blank" and preview.is_hidden())
                    select.select_option("four_stage_relay")
                    ok("Drive template stays available", "muse-drive" in preview.inner_text() and
                       page.locator('#dlg [name=name]').input_value() == "四岗全流程协作队")
                    select.select_option("four_stage_bot")
                    ok("Bot preview names routes and delivery", all(s in preview.inner_text() for s in
                       ("WorkBuddy", "Gemini X", "muse_web1 / muse-bot", "Drive 只收成果和回执", "豆包", "timeline.tsv")))
                    ok("template auto name updated", page.locator('#dlg [name=name]').input_value() == NAME)
                    page.locator('#dlg [name=goal]').fill("保留手工内容")
                    select.select_option("four_stage_relay")
                    ok("switch back restores Drive and preserves edits", "muse-bot" not in preview.inner_text()
                       and "muse-drive" in preview.inner_text() and page.locator('#dlg [name=goal]').input_value() == "保留手工内容")
                    page.locator('#dlg [name=goal]').fill("")
                    select.select_option("four_stage_bot")
                    layout(page, "wide template actions visible", '[data-apply="true"]')
                    shot(page, "bot-template")
                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("h1", has_text=NAME).wait_for()
                    saved = C2["wait_saved_revision"](log, 2)["request"]["data"]
                    ok("saved without dispatch", not rows("run_relay_teams") and saved["teams"][0] == seed["teams"][0])
                    team = C2["find_team"](saved, NAME)
                    ok("qualified nodes", [s["roles"][0]["node"] for s in team["stages"]] ==
                       ["codebuddy", "gemini_web2", "muse_web1", "doubao"])
                    role = team["stages"][2]["roles"][0]
                    ok("saved Bot slot and required spec", role["model"] == "muse-bot" and role["artifactSpec"] == SPEC)
                    ok("director and gate saved", team["stages"][1]["roles"][0]["dispatchNode"] == "codebuddy"
                       and team["stages"][3]["roles"][0]["gate"] is True)
                    field = 'select[data-field=model][data-role="' + role["id"] + '"]'
                    edit = '[data-do=editRole][data-key="' + role["id"] + '"]'
                    page.context.close()

                    page = editor(1440, 900, NAME)
                    reopened = rows("load_studio")[-1]["response"]["structuredContent"]
                    actual = C2["find_team"](reopened["data"], NAME)
                    rev = reopened["revision"]
                    ok("new browser reads the precise saved team", rev == 2 and actual == team and
                       page.locator(field).input_value() == "muse-bot")
                    ok("legacy registry still offers Drive, Bot and dedicated window modes",
                       page.locator(field).locator("option").evaluate_all("(a)=>a.map(n=>n.value)") ==
                       ["", "muse-drive", "muse-bot", "muse-auto"])
                    dispatch(page, rev)
                    text = page.locator("#dlg #specSummary").inner_text()
                    ok("dispatch clearly separates Bot commands and Drive results", "Bot 后台接单" in text
                       and "Drive 交付" in text and "比特" not in text and "手动云单" not in text
                       and "Drive 只收成果和回执" in page.locator("#dlg #webInfo").inner_text())
                    ok("no manual action needed", "需手动" not in page.locator("#dlg #selected").inner_text() and
                       "自动接力（2 岗）" in page.locator('#dlg [data-do=submitRun]').inner_text())
                    ok("all four roles plus spec", all(t in text for t in
                       ("上游执行岗", "派单员 WorkBuddy", "槽位 2（X）", "timeline.tsv", "10000 ms", "4000", "独立验收")))
                    layout(page, "wide dispatch actions visible", "[data-do=submitRun]")
                    shot(page, "bot-dispatch-wide")
                    page.locator("#dlg [data-do=cancel]").first.click()
                    ok("cancel before submit has no effect", not rows("run_relay_teams"))
                    C2["post_control"](int(port), nonce, {"interceptDelayMs": 350})
                    dispatch(page, rev)
                    page.locator("#dlg [name=task]").fill(TASK)
                    page.locator("#dlg [data-do=submitRun]").evaluate("(b)=>{b.click();b.click()}")
                    page.locator("#dlg .err", has_text="隔离测试已截停").wait_for()
                    captured = rows("run_relay_teams")
                    ok("double submit intercepted exactly once", len(captured) == 1 and captured[0]["intercepted"]
                       and page.locator("#dlg [data-do=submitRun]").is_disabled())
                    req = captured[0]["request"]
                    ok("canonical Bot request references read-back team", set(req) == {"revision","task","request","teams","routes"}
                       and req["revision"] == rev and req["task"] == TASK and req["teams"] == [actual["id"]]
                       and req["routes"] == ["gemini_web2/codebuddy/", "muse_web1/muse-bot"]
                       and str(uuid.UUID(req["request"])) == req["request"])
                    registry = rows("list_teams")[-1]["response"]["structuredContent"]
                    summary = C2["find_team"](registry, NAME)
                    ok("registry reflects Bot and required artifact", registry["revision"] == rev and
                       summary["stages"][2]["roles"][0]["model"] == "muse-bot" and
                       summary["stages"][2]["roles"][0]["artifactSpec"] == SPEC)
                    output("team-with-revision.json", {"revision": rev, "team": actual})
                    output("relay-request.json", req)
                    output("saved-team.json", actual)
                    output("saved-spec.json", role["artifactSpec"])
                    output("rpc-log.json", C2["sanitize_log_rows"](C2["read_log"](log)))
                    page.context.close()

                    page = editor(390, 844, NAME)
                    page.locator(edit).first.click()
                    layout(page, "narrow role actions visible", "[data-apply=true]")
                    ok("role editor hint and model list", page.locator('#dlg .botHint').is_visible() and
                       page.locator("#known [value=muse-bot]").count() == 1)
                    page.locator("#dlg [name=specCutPointsMs]").scroll_into_view_if_needed()
                    shot(page, "bot-role-narrow")
                    page.locator("#dlg [name=node]").select_option("muse_web8")
                    page.locator("#dlg [name=model]").fill("muse-bot")
                    page.locator("#dlg [data-apply=true]").click()
                    ok("wrong slot rejected visibly before any save", "Bot 接单仅支持" in page.locator("#dlg .err").inner_text()
                       and page.locator("#dlg .err").evaluate("(e)=>e.clientHeight>0&&e.getBoundingClientRect().bottom<=innerHeight")
                       and len(rows("save_studio")) == 1)
                    page.locator("#dlg [name=node]").select_option("muse_web7")
                    page.locator("#dlg [name=model]").fill("muse-bot")
                    ok("slot 7 enables the same receiver", page.locator(".botHint").is_visible()
                       and not page.locator("#dlg .err").inner_text())
                    page.locator("#dlg [data-do=cancel]").first.click()
                    dispatch(page, rev)
                    layout(page, "narrow dispatch stays reachable", "[data-do=submitRun]")
                    page.locator("#dlg #webInfo").scroll_into_view_if_needed()
                    shot(page, "bot-dispatch-narrow")
                    page.locator("#dlg [data-do=cancel]").first.click()
                    page.context.close()

                    page = editor(1440, 900, NAME)
                    def show(record):
                        nonlocal fixture
                        fixture = record
                        if page.locator("#dlg[open]").count():
                            page.locator("#dlg [data-do=cancel]").first.click()
                        page.locator("#root [data-do=history]").first.click()
                        page.locator("#dlg .run").wait_for()
                        return page.locator("#dlg .run").inner_text()

                    for phase, wording in (("botDispatch","正在提交 Bot 指令"), ("botQueued","等待 Muse 领取"),
                                           ("botClaimed","Muse 已领取"), ("botRunning","后台执行"),
                                           ("botUploaded","正在核验 Drive 原件"), ("botRecovering","正在核对原指令"),
                                           ("museReady","已收齐 Muse 云端回执")):
                        record = status_fixture(actual, job_id, order_id, phase)
                        if phase == "botRunning":
                            record["stages"][2]["roles"][0]["handoff"] = {"id": str(uuid.uuid4()), "channel": "muse_web1"}
                        text = show(record)
                        ok(phase + " rendered without foreground actions", wording in text and "Bot 后台接单" in text
                           and "比特" not in text and "手动交接" not in text and "已核对 Drive 回执" not in text)
                    record = status_fixture(actual, job_id, order_id, "museReady", "succeeded", "bot-drive")
                    text = show(record)
                    ok("matching bot-drive receipt rendered as recovered", "原单续取" in text and "已核对 Drive 回执" in text
                       and "云附件已核" in text)
                    record["stages"][2]["roles"][0]["cloudReceipt"]["orderId"] = str(uuid.uuid4())
                    ok("mismatched receipt not credited", "已核对 Drive 回执" not in show(record))
                    record = status_fixture(actual, job_id, order_id, "botQueued", "cancelled")
                    ok("cancelled jobs never offer recovery", "断点续取并接力" not in show(record))
                    for kind in ("missing-id","child","prior-not-sealed","later-started"):
                        record = status_fixture(actual, job_id, order_id, "botRunning", "blocked")
                        if kind == "missing-id":
                            del record["stages"][2]["roles"][0]["taskOrder"]
                        if kind == "child":
                            record["recoveredSlot"] = {"stage": 2, "index": 0}
                        if kind == "prior-not-sealed":
                            record["stages"][1]["status"] = "failed"
                        if kind == "later-started":
                            record["stages"][3]["roles"][0]["startedAt"] = record["startedAt"]
                        ok(kind + " suppress recovery", "断点续取并接力" not in show(record))
                    record = status_fixture(actual, job_id, order_id, "botRunning", "failed")
                    text = show(record)
                    ok("failure only offers recovery from original", "断点续取并接力" in text and "不重复派单" in text
                       and "重新发起" not in text and "手动发起" not in text)
                    recovery_btn = page.locator("#dlg [data-do=recoverRelay]")
                    recovery_btn.scroll_into_view_if_needed()
                    shot(page, "bot-recovery")
                    recovery_btn.evaluate("(b)=>{b.click();b.click()}")
                    page.wait_for_timeout(200)
                    ok("one original recovery RPC, no dispatch or replay",
                       recovery == [{"id": job_id, "stage": 2, "index": 0}] and len(rows("run_relay_teams")) == 1 and
                       recovery_btn.is_disabled())
                    page.context.close()
                finally:
                    browser.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=6)
    ok("no external browser requests", not external, external)
    ok("no browser or script errors", not errors, errors)
    ok("panel unchanged", panel_sha == hashlib.sha256((ROOT / "app/server/studio.html").read_bytes()).hexdigest())
    report = {"passed": len(checks), "checks": checks, "external": len(external), "modelCalls": 0,
              "at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "htmlSha256": panel_sha,
              "scope": "real C2 store and panel, intercepted dispatch, synthetic read-only job history and recovery RPC",
              "viewports": ["1440x900","390x844"], "screenshots": shots, "errors": errors, "relayCaptured": len(captured),
              "recoveryRequests": recovery, "teamRevision": rev, "routes": req["routes"],
              "artifacts": {k: hashlib.sha256((OUT / k).read_bytes()).hexdigest() for k in
                            ["team-with-revision.json", "relay-request.json", "saved-spec.json", "rpc-log.json", *shots]}}
    output("summary.json", report)
    flat = ROOT / "evidence" / "rc42-bot-ui.json"
    assert flat.resolve() == flat and flat.parent == ROOT / "evidence"
    if flat.exists():
        assert flat.is_file() and flat.stat().st_nlink == 1
    flat.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"PASS {len(checks)} Bot UI checks, C2 revision={rev}, dispatch=1 recovery=1 external=0")


if __name__ == "__main__":
    main()
