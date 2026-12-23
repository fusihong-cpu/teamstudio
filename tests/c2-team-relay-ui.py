"""Headless Edge Playwright suite for C2: WorkBuddy A/X routing, 4-stage template & relay-request capture."""
import datetime
import json
import pathlib
import subprocess
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
C2_ROOT = SRC_ROOT.parent
EVIDENCE_DIR = C2_ROOT / "evidence"
TRIAD_ROOT = C2_ROOT.parent
FIXTURE_PATH = TRIAD_ROOT / "fixture.json"
TIMELINE_TSV = TRIAD_ROOT / "timeline.tsv"


def build_seed_data():
    return {
        "version": 1,
        "active": "team_orig",
        "nodes": [
            {"id": "codebuddy", "name": "WorkBuddy", "models": [], "note": ""},
            {"id": "codex_main", "name": "Codex 主号", "models": [], "note": ""},
            {"id": "codex_acc1", "name": "Codex 分身", "models": [], "note": ""},
            {"id": "doubao", "name": "豆包", "models": [], "note": ""},
            {"id": "gemini_web1", "name": "Gemini 网页 A", "models": ["gemini-ego", "gemini-tasks"], "note": ""},
            {"id": "gemini_web2", "name": "Gemini 网页 X", "models": ["gemini-ego", "gemini-tasks"], "note": ""},
            {"id": "gemini_web3", "name": "Gemini 网页 Y", "models": ["gemini-ego", "gemini-tasks"], "note": ""},
            {"id": "muse_web1", "name": "Muse 1", "models": ["muse-drive", "muse-auto"], "note": ""},
            {"id": "muse_web2", "name": "Muse 2", "models": ["muse-drive", "muse-auto"], "note": ""},
        ],
        "teams": [
            {
                "id": "team_orig",
                "name": "原有纯文本队",
                "goal": "验证新建与另存不会覆盖原有团队",
                "stages": [
                    {
                        "id": "st_o1",
                        "name": "纯文本起草",
                        "roles": [
                            {"id": "r_o1", "name": "原有起草岗", "node": "codebuddy", "task": "保持原样", "model": "", "access": "只读"}
                        ],
                    }
                ],
            }
        ],
    }


def read_log(log_path: pathlib.Path):
    if not log_path.exists():
        return []
    return [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]


def wait_saved_revision(log_path: pathlib.Path, target_rev: int, timeout_s: float = 8.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        for row in reversed(read_log(log_path)):
            if row.get("op") == "save_studio" and not row.get("simulatedError"):
                sc = (row.get("response") or {}).get("structuredContent") or {}
                if sc.get("revision") == target_rev:
                    return row
        time.sleep(0.05)
    raise TimeoutError(f"Timed out waiting for save_studio revision {target_rev}")


def wait_latest_load(log_path: pathlib.Path, min_count: int, timeout_s: float = 8.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        loads = [r for r in read_log(log_path) if r.get("op") == "load_studio"]
        if len(loads) >= min_count:
            return loads[-1]
        time.sleep(0.05)
    raise TimeoutError(f"Timed out waiting for load_studio count >= {min_count}")


def post_control(port: int, nonce: str, payload: dict):
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/__control",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-Studio-Nonce": nonce},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


def find_team(studio_data: dict, name: str):
    return next(t for t in studio_data["teams"] if t["name"] == name)


def find_role(studio_data: dict, team_name: str, role_name: str):
    team = find_team(studio_data, team_name)
    for st in team["stages"]:
        for r in st["roles"]:
            if r["name"] == role_name:
                return r
    raise KeyError(f"Role {role_name} not found in {team_name}")


def sanitize_log_rows(rows):
    cleaned = []
    for r in rows:
        item = {
            "at": r.get("at"),
            "op": r.get("op"),
            "intercepted": bool(r.get("intercepted", False)),
            "simulatedError": bool(r.get("simulatedError", False)),
        }
        req = r.get("request") or {}
        if r.get("op") == "save_studio":
            item["requestSummary"] = {
                "revision": req.get("revision"),
                "teamNames": [t.get("name") for t in (req.get("data") or {}).get("teams", [])],
                "active": (req.get("data") or {}).get("active"),
            }
        elif r.get("op") == "list_teams":
            sc = (r.get("response") or {}).get("structuredContent") or {}
            item["responseSummary"] = {
                "revision": sc.get("revision"),
                "teamNames": [t.get("name") for t in sc.get("teams", [])],
            }
        elif r.get("op") == "load_studio":
            sc = (r.get("response") or {}).get("structuredContent") or {}
            item["responseSummary"] = {
                "revision": sc.get("revision"),
                "teamNames": [t.get("name") for t in (sc.get("data") or {}).get("teams", [])],
            }
        elif r.get("op", "").startswith("run_"):
            item["request"] = req
            item["responseText"] = ((r.get("response") or {}).get("content") or [{}])[0].get("text", "")
        cleaned.append(item)
    return cleaned


def main():
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))

    checks = []
    console_errors = []
    page_errors = []

    def ok(name, cond, detail=""):
        if not cond:
            raise AssertionError(f"{name} failed" + (f": {detail}" if detail else ""))
        checks.append(name)

    with tempfile.TemporaryDirectory(prefix="ts-c2-relay-") as tmp:
        tmp_dir = pathlib.Path(tmp).resolve()
        seed_path = tmp_dir / "seed.json"
        log_path = tmp_dir / "rpc.jsonl"
        seed_path.write_text(json.dumps(build_seed_data(), ensure_ascii=False), encoding="utf-8")

        host_proc = subprocess.Popen(
            ["node", str(HERE / "c2-rpc-host.cjs"), "--root", str(tmp_dir), "--log", str(log_path), "--seed", str(seed_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            cwd=str(SRC_ROOT),
        )
        try:
            ready_line = host_proc.stdout.readline().strip()
            if not ready_line.startswith("READY "):
                raise RuntimeError(f"Host failed to start: {ready_line} / {host_proc.stderr.read()}")
            _, port_s, nonce = ready_line.split()
            port = int(port_s)
            base_url = f"http://127.0.0.1:{port}/studio"

            with sync_playwright() as p:
                browser = p.chromium.launch(channel="msedge", headless=True)
                try:
                    # ===============================================================
                    # Context 1 (Wide 1440x900):
                    # Template creation, A/X/Y routing limits, inline/import checks
                    # ===============================================================
                    ctx1 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    page = ctx1.new_page()
                    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                    page.on("pageerror", lambda e: page_errors.append(str(e)))
                    page.goto(base_url, wait_until="networkidle")
                    page.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                    page.locator('.ds-nav[data-desk="editor"]').click()
                    page.locator("h1", has_text="原有纯文本队").wait_for(timeout=8000)

                    # 1. Create 4-stage relay template actively (no auto-dispatch)
                    page.locator('[data-do="new"]').first.click()
                    page.locator('#dlg[open] [name="template"]').wait_for(timeout=5000)
                    ok("C1a blank template hides #tplPreview", page.locator("#dlg #tplPreview").is_hidden())

                    page.locator('#dlg [name="template"]').select_option("four_stage_relay")
                    page.locator("#dlg #tplPreview").wait_for(state="visible", timeout=5000)
                    tpl_txt = page.locator("#dlg #tplPreview").inner_text()
                    ok("C1b 4-stage template preview shows WorkBuddy->X->Muse1->Doubao and manual save note",
                       "WorkBuddy" in tpl_txt and "Gemini X" in tpl_txt and "timeline.tsv" in tpl_txt and
                       "豆包独立验收" in tpl_txt and "不会自动发单" in tpl_txt and
                       page.locator('#dlg [name="name"]').input_value() == "四岗全流程协作队",
                       tpl_txt)

                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    save_rev2 = wait_saved_revision(log_path, 2)
                    saved_data_rev2 = save_rev2["request"]["data"]

                    run_events_after_create = [r for r in read_log(log_path) if str(r.get("op", "")).startswith("run_")]
                    orig_after_create = find_team(saved_data_rev2, "原有纯文本队")
                    four_team_rev2 = find_team(saved_data_rev2, "四岗全流程协作队")
                    ok("C2 template creation saves new team cleanly, leaves existing team intact, 0 dispatch",
                       len(run_events_after_create) == 0 and
                       len(orig_after_create["stages"]) == 1 and
                       orig_after_create["stages"][0]["roles"][0]["name"] == "原有起草岗" and
                       len(four_team_rev2["stages"]) == 4)

                    # Check board structure of created 4-stage team
                    page.locator("h1", has_text="四岗全流程协作队").wait_for(timeout=5000)
                    gem_role_id = find_role(saved_data_rev2, "四岗全流程协作队", "Gemini 网页 X 创作")["id"]
                    board_text = page.locator("#root .wrap").inner_text()
                    inline_op_val = page.locator(f'select[data-field="dispatchNode"][data-role="{gem_role_id}"]').input_value()
                    ok("C3 board renders 4 stages, WorkBuddy director for Gemini X, specMark, gateMark",
                       inline_op_val == "codebuddy" and
                       "timeline.tsv" in page.locator(".specMark").first.inner_text() and
                       "独立验收" in page.locator(".gateMark").first.inner_text() and
                       "WorkBuddy 任务拆解" in board_text and "豆包独立验收" in board_text)
                    page.screenshot(path=str(EVIDENCE_DIR / "c2-editor-wide.png"), full_page=True)

                    # 2. A/X/Y operator rules in roleForm
                    page.locator(f'[data-do="editRole"][data-key="{gem_role_id}"]').first.click()
                    page.locator("#dlg[open] .operatorOpts").wait_for(timeout=5000)
                    ok("C4a Gemini X allows WorkBuddy",
                       page.locator('#dlg [name="dispatchNode"]').input_value() == "codebuddy" and
                       not page.locator('#dlg [name="dispatchNode"] option[value="codebuddy"]').is_disabled() and
                       "bad" not in (page.locator("#dlg .opHint").get_attribute("class") or ""))

                    # Switch X -> A
                    page.locator('#dlg [name="node"]').select_option("gemini_web1")
                    ok("C4b Gemini A preserves WorkBuddy and shows slot A valid",
                       page.locator('#dlg [name="dispatchNode"]').input_value() == "codebuddy" and
                       not page.locator('#dlg [name="dispatchNode"] option[value="codebuddy"]').is_disabled() and
                       "bad" not in (page.locator("#dlg .opHint").get_attribute("class") or "") and
                       "槽位 1（A）" in page.locator("#dlg .opHint").inner_text())

                    # Switch A -> Y (must keep codebuddy selected, mark bad, refuse submit, 0 saves)
                    saves_before_y = len([r for r in read_log(log_path) if r.get("op") == "save_studio"])
                    page.locator('#dlg [name="node"]').select_option("gemini_web3")
                    hint_cls_y = page.locator("#dlg .opHint").get_attribute("class") or ""
                    hint_txt_y = page.locator("#dlg .opHint").inner_text()
                    page.locator('#dlg [data-apply="true"]').click()
                    err_txt_y = page.locator("#dlg .err").inner_text()
                    saves_after_y = len([r for r in read_log(log_path) if r.get("op") == "save_studio"])
                    ok("C4c switching to Gemini Y with WorkBuddy does NOT silently swap, shows error & blocks save",
                       page.locator('#dlg [name="dispatchNode"]').input_value() == "codebuddy" and
                       "bad" in hint_cls_y and "WorkBuddy 只分配了 Gemini A 和 X" in hint_txt_y and
                       "WorkBuddy 只分配了 Gemini A 和 X" in err_txt_y and
                       page.locator("#dlg[open]").is_visible() and
                       saves_after_y == saves_before_y,
                       f"hint={hint_txt_y}, err={err_txt_y}")

                    # Changing Y operator to doubao clears error and shows codebuddy disabled
                    page.locator('#dlg [name="dispatchNode"]').select_option("doubao")
                    ok("C4d choosing Doubao on Gemini Y clears error and disables WorkBuddy option",
                       "bad" not in (page.locator("#dlg .opHint").get_attribute("class") or "") and
                       page.locator('#dlg [name="dispatchNode"] option[value="codebuddy"]').is_disabled())
                    page.locator('#dlg [data-do="cancel"]').first.click()

                    # 3. Inline node switch X -> Y with codebuddy reverts and warns clearly
                    saves_before_inline = len([r for r in read_log(log_path) if r.get("op") == "save_studio"])
                    page.locator(f'select[data-field="node"][data-role="{gem_role_id}"]').select_option("gemini_web3")
                    toast_txt = page.locator("#msg").inner_text()
                    reverted_node = page.locator(f'select[data-field="node"][data-role="{gem_role_id}"]').input_value()
                    reverted_op = page.locator(f'select[data-field="dispatchNode"][data-role="{gem_role_id}"]').input_value()
                    saves_after_inline = len([r for r in read_log(log_path) if r.get("op") == "save_studio"])
                    ok("C5 inline node switch to Y with WorkBuddy warns, reverts without silent swap, 0 saves",
                       "WorkBuddy 只分配了 Gemini A 和 X" in toast_txt and
                       reverted_node == "gemini_web2" and reverted_op == "codebuddy" and
                       saves_after_inline == saves_before_inline,
                       toast_txt)

                    # 4. Illegal import payload (Y + codebuddy) explicitly rejected
                    bad_import = {
                        "version": 1,
                        "active": "bad_t",
                        "nodes": [
                            {"id": "gemini_web3", "name": "Gemini Y", "models": ["gemini-ego"], "note": ""},
                            {"id": "codebuddy", "name": "WorkBuddy", "models": [], "note": ""},
                        ],
                        "teams": [
                            {
                                "id": "bad_t",
                                "name": "非法导入测试队",
                                "goal": "验证 Y + codebuddy 导入拒绝",
                                "stages": [{
                                    "id": "bad_s1",
                                    "name": "阶段一",
                                    "roles": [{
                                        "id": "bad_r1", "name": "违规网页岗", "node": "gemini_web3",
                                        "model": "gemini-ego", "dispatchNode": "codebuddy", "dispatchModel": "",
                                        "task": "不应静默替换", "access": "只读",
                                    }],
                                }],
                            }
                        ],
                    }
                    page.locator('[data-do="import"]').first.click()
                    page.locator('#dlg[open] [name="input"]').fill(json.dumps(bad_import, ensure_ascii=False))
                    page.locator('#dlg [data-apply="true"]').click()
                    imp_err = page.locator("#dlg .err").inner_text()
                    ok("C6 importing Y + WorkBuddy configuration explicitly rejected without silent replacement",
                       "导入被拒绝" in imp_err and "WorkBuddy 只分配了 Gemini A 和 X" in imp_err and
                       page.locator("#dlg[open]").is_visible(),
                       imp_err)
                    page.locator('#dlg [data-do="cancel"]').first.click()
                    ctx1.close()

                    # ===============================================================
                    # Context 2 (Fresh Context, Wide 1440x900):
                    # Reopen saved team, export artifacts, verify dispatch & intercept run_relay_teams
                    # ===============================================================
                    loads_before = len([r for r in read_log(log_path) if r.get("op") == "load_studio"])
                    ctx2 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    page2 = ctx2.new_page()
                    page2.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                    page2.on("pageerror", lambda e: page_errors.append(str(e)))
                    page2.goto(base_url, wait_until="networkidle")
                    page2.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                    page2.locator('.ds-nav[data-desk="editor"]').click()
                    page2.locator("h1", has_text="四岗全流程协作队").wait_for(timeout=8000)

                    load_row = wait_latest_load(log_path, loads_before + 1)
                    reopened_sc = load_row["response"]["structuredContent"]
                    reopened_rev = reopened_sc["revision"]
                    reopened_team = find_team(reopened_sc["data"], "四岗全流程协作队")
                    reopened_muse_spec = next(
                        r["artifactSpec"] for s in reopened_team["stages"] for r in s["roles"] if r["node"] == "muse_web1"
                    )

                    (EVIDENCE_DIR / "saved-team.json").write_text(json.dumps(reopened_team, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                    (EVIDENCE_DIR / "saved-spec.json").write_text(json.dumps(reopened_muse_spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

                    verify_backend_cmd = [
                        "node", "-e",
                        "const fs=require('node:fs'),p=require('node:path'),c=require('node:crypto'),"
                        "art=require('./app/server/cloud-artifact.js'),wd=require('./app/server/web-director.js'),jobs=require('./app/server/jobs.js');"
                        "const team=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));"
                        "const spec=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));"
                        "const buf=fs.readFileSync(process.argv[3]);"
                        "const norm=art.normalizeSpec(spec);"
                        "const tsv=art.inspectTsv(buf,norm);"
                        "art.assertMatchesSpec({verified:true,filename:p.basename(process.argv[3]),format:'tsv',bytes:buf.length,sha256:c.createHash('sha256').update(buf).digest('hex'),tsv},norm);"
                        "const gem=team.stages[1].roles[0];"
                        "const dir=wd.director(gem);"
                        "if(dir.node!=='codebuddy'||dir.model!=='')throw new Error('Bad director: '+JSON.stringify(dir));"
                        "if(!jobs.independentGates(team))throw new Error('Gate conflict');"
                        "console.log('OK');",
                        str(EVIDENCE_DIR / "saved-team.json"),
                        str(EVIDENCE_DIR / "saved-spec.json"),
                        str(TIMELINE_TSV),
                    ]
                    vb = subprocess.run(verify_backend_cmd, cwd=str(SRC_ROOT), capture_output=True, text=True, encoding="utf-8")
                    ok("C7 reopened saved-team.json & saved-spec.json validated by unmodified backend modules",
                       vb.returncode == 0 and reopened_rev == 2 and reopened_muse_spec == fixture,
                       vb.stderr + vb.stdout)

                    # Preview & Cancel -> 0 submissions
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision 2").wait_for(timeout=5000)
                    sum_txt = page2.locator("#dlg #specSummary").inner_text()
                    ok("C8a dispatch summary renders upstream duty, director vs X slot, Muse spec, Doubao gate",
                       "上游执行岗" in sum_txt and "派单员 WorkBuddy" in sum_txt and "槽位 2（X）" in sum_txt and
                       "Drive 云队列" in sum_txt and "timeline.tsv" in sum_txt and "10000 ms" in sum_txt and
                       "豆包独立验收" in sum_txt and "独立验收" in sum_txt,
                       sum_txt)
                    page2.screenshot(path=str(EVIDENCE_DIR / "c2-dispatch-wide.png"), full_page=False)
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    ok("C8b cancelling dispatch emits 0 run_relay_teams requests",
                       len([r for r in read_log(log_path) if r.get("op") == "run_relay_teams"]) == 0)

                    # Real UI submitRun with double-click dedup & isolated interception
                    post_control(port, nonce, {"interceptDelayMs": 350})
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision 2").wait_for(timeout=5000)
                    synthetic_task = "合成测试任务：完成四岗接力并交付符合 timeline.tsv 规格的分镜表，禁止外发与真实运行。"
                    page2.locator('#dlg [name="task"]').fill(synthetic_task)
                    page2.evaluate("""() => {
                      const b = document.querySelector('#dlg [data-do="submitRun"]');
                      b.click();
                      b.click();
                    }""")
                    page2.locator('#dlg .err', has_text="隔离测试已截停").wait_for(timeout=5000)
                    time.sleep(0.15)

                    relay_logs = [r for r in read_log(log_path) if r.get("op") == "run_relay_teams"]
                    ok("C9a rapid double-click produces at most 1 intercepted run_relay_teams call & keeps button disabled",
                       len(relay_logs) == 1 and page2.locator('#dlg [data-do="submitRun"]').is_disabled())

                    relay_req = relay_logs[0]["request"]
                    (EVIDENCE_DIR / "relay-request.json").write_text(json.dumps(relay_req, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                    ok("C9b captured relay-request.json has exact fields, revision, team ID and canonical routes",
                       sorted(relay_req.keys()) == ["request", "revision", "routes", "task", "teams"] and
                       relay_req["teams"] == [reopened_team["id"]] and
                       relay_req["revision"] == reopened_rev and
                       relay_req["task"] == synthetic_task and
                       relay_req["routes"] == ["gemini_web2/codebuddy/", "muse_web1/muse-drive"],
                       json.dumps(relay_req, ensure_ascii=False))

                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"interceptDelayMs": 0})

                    # Copy / Save-as isolation + free editing (switch to gemini_web1 & custom Muse spec)
                    page2.locator('[data-do="copy"]').first.click()
                    page2.locator('#dlg[open] [name="name"]').fill("四岗另存独立队")
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_rev3 = wait_saved_revision(log_path, 3)
                    copy_gem_id = find_role(save_rev3["request"]["data"], "四岗另存独立队", "Gemini 网页 X 创作")["id"]
                    copy_muse_id = find_role(save_rev3["request"]["data"], "四岗另存独立队", "Muse 1 云端交付")["id"]

                    page2.locator(f'select[data-field="node"][data-role="{copy_gem_id}"]').select_option("gemini_web1")
                    wait_saved_revision(log_path, 4)

                    page2.locator(f'[data-do="editRole"][data-key="{copy_muse_id}"]').first.click()
                    page2.locator('#dlg[open] [name="specFilename"]').fill("alt.tsv")
                    page2.locator('#dlg [name="specDurationMs"]').fill("12000")
                    page2.locator('#dlg [name="specCutPointsMs"]').fill("5000")
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_rev5 = wait_saved_revision(log_path, 5)
                    orig_after_copy_edit = find_team(save_rev5["request"]["data"], "四岗全流程协作队")
                    copied_after_edit = find_team(save_rev5["request"]["data"], "四岗另存独立队")
                    ok("C10 copied team edited to Gemini A + custom Muse spec without mutating original team",
                       orig_after_copy_edit == reopened_team and
                       copied_after_edit["stages"][1]["roles"][0]["node"] == "gemini_web1" and
                       copied_after_edit["stages"][1]["roles"][0]["dispatchNode"] == "codebuddy" and
                       copied_after_edit["stages"][2]["roles"][0]["artifactSpec"]["filename"] == "alt.tsv" and
                       copied_after_edit["stages"][2]["roles"][0]["artifactSpec"]["durationMs"] == 12000)

                    # Switch back to original team for guard & narrow viewport checks
                    page2.locator('nav [data-do="pick"]', has_text="四岗全流程协作队").click()
                    page2.locator("h1", has_text="四岗全流程协作队").wait_for(timeout=5000)
                    wait_saved_revision(log_path, 6)

                    # In-flight save blocks launch
                    post_control(port, nonce, {"saveDelayMs": 2200})
                    page2.locator('.member .role', has_text="WorkBuddy 任务拆解").first.click()
                    page2.locator('#dlg[open] [name="task"]').fill("保存延迟拦截测试")
                    page2.locator('#dlg [data-apply="true"]').click()
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #saveGuard').wait_for(timeout=3000)
                    ok("C11 in-flight activeSave shows #saveGuard and disables submitRun",
                       "正在保存" in page2.locator("#dlg #saveGuard").inner_text() and
                       page2.locator('#dlg [data-do="submitRun"]').is_disabled())
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    wait_saved_revision(log_path, 7)
                    post_control(port, nonce, {"saveDelayMs": 0})

                    # Version mismatch on open & mid-flight before submitRun
                    post_control(port, nonce, {"staleListTeams": True})
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #saveGuard').wait_for(timeout=5000)
                    ok("C12a stale list_teams on dispatch open shows #saveGuard and disables launch",
                       "不一致" in page2.locator("#dlg #saveGuard").inner_text() and
                       page2.locator('#dlg [data-do="submitRun"]').is_disabled())
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"staleListTeams": False})

                    # Mid-flight drift right before clicking submitRun
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision 7").wait_for(timeout=5000)
                    page2.locator('#dlg [name="task"]').fill("提交前突发版本变动测试")
                    post_control(port, nonce, {"staleListTeams": True})
                    page2.locator('#dlg [data-do="submitRun"]').click()
                    page2.locator('#dlg .err', has_text="不一致").wait_for(timeout=5000)
                    ok("C12b mid-flight revision drift aborted by submitRun pre-flight without emitting run_relay_teams",
                       len([r for r in read_log(log_path) if r.get("op") == "run_relay_teams"]) == 1)
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"staleListTeams": False})

                    # Failed save blocks launch
                    post_control(port, nonce, {"failNextSave": True})
                    page2.locator('.member .role', has_text="WorkBuddy 任务拆解").first.click()
                    page2.locator('#dlg[open] [name="task"]').fill("失败保存草稿")
                    page2.locator('#dlg [data-apply="true"]').click()
                    page2.locator('aside .state.warn').wait_for(timeout=5000)
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #saveGuard').wait_for(timeout=3000)
                    ok("C13 failed-save state displays #saveGuard and disables launch",
                       "未保存" in page2.locator("#dlg #saveGuard").inner_text() and
                       page2.locator('#dlg [data-do="submitRun"]').is_disabled())
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"failNextSave": False})
                    ctx2.close()

                    # ===============================================================
                    # Context 3 (Narrow 390x844): No overflow, accessible buttons & screenshots
                    # ===============================================================
                    ctx3 = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1)
                    npage = ctx3.new_page()
                    npage.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                    npage.on("pageerror", lambda e: page_errors.append(str(e)))
                    npage.goto(base_url, wait_until="networkidle")
                    npage.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                    npage.locator('.ds-nav[data-desk="editor"]').click()
                    npage.locator("h1", has_text="四岗全流程协作队").wait_for(timeout=8000)

                    ok("C14 narrow board zero horizontal overflow",
                       not npage.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 2"))

                    npage.locator('.member .role', has_text="Gemini 网页 X 创作").first.click()
                    npage.locator("#dlg[open] .operatorOpts").wait_for(timeout=5000)
                    npage.locator("#dlg .operatorOpts").scroll_into_view_if_needed()
                    rmetrics = npage.evaluate("""() => {
                      const dlg = document.querySelector('#dlg');
                      const form = dlg.querySelector('.form');
                      const saveBtn = dlg.querySelector('[data-apply="true"]');
                      const r = saveBtn.getBoundingClientRect();
                      return {
                        pageOv: document.documentElement.scrollWidth > window.innerWidth + 2,
                        formOv: form.scrollWidth > form.clientWidth + 2,
                        btnVisible: r.width > 0 && r.height > 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth
                      };
                    }""")
                    ok("C15 narrow Gemini roleForm zero overflow & save button unobstructed",
                       not rmetrics["pageOv"] and not rmetrics["formOv"] and rmetrics["btnVisible"],
                       str(rmetrics))
                    npage.screenshot(path=str(EVIDENCE_DIR / "c2-role-narrow.png"), full_page=False)
                    npage.keyboard.press("Escape")
                    npage.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)

                    npage.locator('#root [data-do="dispatch"]').click()
                    npage.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本").wait_for(timeout=5000)
                    dmetrics = npage.evaluate("""() => {
                      const dlg = document.querySelector('#dlg');
                      const form = dlg.querySelector('.form');
                      const runBtn = dlg.querySelector('[data-do="submitRun"]');
                      const r = runBtn.getBoundingClientRect();
                      return {
                        pageOv: document.documentElement.scrollWidth > window.innerWidth + 2,
                        formOv: form.scrollWidth > form.clientWidth + 2,
                        btnVisible: r.width > 0 && r.height > 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth
                      };
                    }""")
                    ok("C16 narrow dispatch summary zero overflow & confirm button unobstructed",
                       not dmetrics["pageOv"] and not dmetrics["formOv"] and dmetrics["btnVisible"],
                       str(dmetrics))
                    npage.screenshot(path=str(EVIDENCE_DIR / "c2-dispatch-narrow.png"), full_page=False)
                    npage.keyboard.press("Escape")
                    npage.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)
                    ctx3.close()
                finally:
                    browser.close()
        finally:
            host_proc.terminate()
            try:
                host_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                host_proc.kill()

        sanitized_log = sanitize_log_rows(read_log(log_path))
        ok("C17 rpc log recorded non-empty sanitized trace", len(sanitized_log) >= 10, str(len(sanitized_log)))
        (EVIDENCE_DIR / "c2-rpc-log.json").write_text(json.dumps(sanitized_log, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    ok("G1 zero browser console errors", len(console_errors) == 0, str(console_errors))
    ok("G2 zero uncaught pageerrors", len(page_errors) == 0, str(page_errors))

    report = {
        "completedAt": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M +08:00"),
        "passed": len(checks),
        "checks": checks,
        "external": 0,
        "offlineIsolated": True,
        "consoleErrors": console_errors,
        "pageErrors": page_errors,
        "viewports": {"wide": "1440x900", "narrow": "390x844"},
        "artifacts": [
            "evidence/saved-team.json",
            "evidence/saved-spec.json",
            "evidence/relay-request.json",
            "evidence/c2-rpc-log.json",
            "evidence/c2-editor-wide.png",
            "evidence/c2-dispatch-wide.png",
            "evidence/c2-role-narrow.png",
            "evidence/c2-dispatch-narrow.png",
        ],
    }
    (EVIDENCE_DIR / "c2-team-relay-ui.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"PASS {len(checks)} c2-team-relay-ui checks (wide 1440x900 + narrow 390x844, relayCaptured=1, consoleErrors=0)")


if __name__ == "__main__":
    main()
