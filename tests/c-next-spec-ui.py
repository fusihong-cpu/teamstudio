"""Headless Edge Playwright suite verifying C1/C2 editable artifactSpec workflow."""
import datetime
import json
import pathlib
import subprocess
import tempfile
import urllib.request

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
C_ROOT = SRC_ROOT.parent
EVIDENCE_DIR = C_ROOT / "evidence"
TRIAD_ROOT = C_ROOT.parent
FIXTURE_PATH = TRIAD_ROOT / "fixture.json"
TIMELINE_TSV = TRIAD_ROOT / "timeline.tsv"


def build_seed_data():
    return {
        "version": 1,
        "active": "team_alpha",
        "nodes": [
            {"id": "codebuddy", "name": "WorkBuddy", "models": [], "note": ""},
            {"id": "muse_web1", "name": "Muse 1", "models": ["muse-drive", "muse-auto"], "note": ""},
            {"id": "muse_web2", "name": "Muse 2", "models": ["muse-drive", "muse-auto"], "note": ""},
            {"id": "muse_web8", "name": "Muse 8（未绑定）", "models": [], "note": ""},
            {"id": "doubao", "name": "豆包", "models": [], "note": ""},
            {"id": "codex_main", "name": "Codex 主号", "models": [], "note": ""},
        ],
        "teams": [
            {
                "id": "team_alpha",
                "name": "主测试四岗队",
                "goal": "配置 Muse 1 必交 TSV 规格并验收",
                "stages": [
                    {
                        "id": "st_a1",
                        "name": "简报",
                        "roles": [
                            {"id": "r_a_brief", "name": "整理需求", "node": "codebuddy", "task": "梳理分镜目标", "model": "", "access": "只读"}
                        ],
                    },
                    {
                        "id": "st_a2",
                        "name": "云端制作",
                        "roles": [
                            {"id": "r_a_muse", "name": "分镜脚本导出", "node": "muse_web1", "task": "导出 timeline.tsv", "model": "muse-drive", "access": "只读"}
                        ],
                    },
                    {
                        "id": "st_a3",
                        "name": "独立验收",
                        "roles": [
                            {"id": "r_a_gate", "name": "独立审查", "node": "doubao", "task": "核对附件与交付", "model": "", "access": "只读", "gate": True}
                        ],
                    },
                ],
            },
            {
                "id": "team_legacy_seg",
                "name": "旧版与分镜兼容队",
                "goal": "验证已有 segments 与无规格旧角色兼容",
                "stages": [
                    {
                        "id": "st_l1",
                        "name": "老文本岗",
                        "roles": [
                            {"id": "r_l_plain", "name": "旧纯文本", "node": "codebuddy", "task": "只交文字", "model": "", "access": "只读"}
                        ],
                    },
                    {
                        "id": "st_l2",
                        "name": "带分镜云岗",
                        "roles": [
                            {
                                "id": "r_l_muse2",
                                "name": "分镜 Muse2",
                                "node": "muse_web2",
                                "task": "保持 segments",
                                "model": "muse-drive",
                                "access": "只读",
                                "artifactSpec": {
                                    "required": True,
                                    "filename": "timeline.tsv",
                                    "format": "tsv",
                                    "rows": 2,
                                    "columns": 4,
                                    "durationMs": 10000,
                                    "cutPointsMs": [4000],
                                    "segments": [
                                        {"id": "S01", "startMs": 0, "endMs": 4000},
                                        {"id": "S02", "startMs": 4000, "endMs": 10000},
                                    ],
                                },
                            }
                        ],
                    },
                ],
            },
        ],
    }


def read_log(log_path: pathlib.Path):
    if not log_path.exists():
        return []
    return [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]


def wait_saved_revision(log_path: pathlib.Path, target_rev: int, timeout_s: float = 8.0):
    import time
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
    import time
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


def find_role(studio_data: dict, team_name: str, role_name: str):
    team = next(t for t in studio_data["teams"] if t["name"] == team_name)
    for st in team["stages"]:
        for r in st["roles"]:
            if r["name"] == role_name:
                return r
    raise KeyError(f"Role {role_name} not found in {team_name}")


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

    with tempfile.TemporaryDirectory(prefix="ts-c-next-ui-") as tmp:
        tmp_dir = pathlib.Path(tmp).resolve()
        seed_path = tmp_dir / "seed.json"
        log_path = tmp_dir / "rpc.jsonl"
        seed_path.write_text(json.dumps(build_seed_data(), ensure_ascii=False), encoding="utf-8")

        host_proc = subprocess.Popen(
            ["node", str(HERE / "c-next-rpc-host.cjs"), "--root", str(tmp_dir), "--log", str(log_path), "--seed", str(seed_path)],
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

            with sync_playwright() as pw:
                browser = pw.chromium.launch(headless=True, channel="msedge")
                try:
                    # ===============================================================
                    # Context 1 (Wide 1440x900): Non-Muse hiding, invalid input blocks,
                    # enter fixture.json parameters, keyboard Enter submit & save
                    # ===============================================================
                    ctx1 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    page = ctx1.new_page()
                    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                    page.on("pageerror", lambda e: page_errors.append(str(e)))
                    page.goto(base_url, wait_until="networkidle")
                    page.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                    page.locator('.ds-nav[data-desk="editor"]').click()
                    page.locator("h1", has_text="主测试四岗队").wait_for(timeout=8000)

                    # 1. Non-Muse roles hide .specOpts (doubao gate + muse_web8 unbound)
                    page.locator('[data-do="editRole"][data-key="r_a_gate"]').first.click()
                    page.locator("#dlg[open] [name='name']").wait_for(timeout=5000)
                    ok("T1 non-Muse role doubao hides .specOpts", not page.locator("#dlg .specOpts").is_visible())
                    page.locator('#dlg [name="node"]').select_option("muse_web8")
                    ok("T2 muse_web8 hides .specOpts", not page.locator("#dlg .specOpts").is_visible())
                    page.locator('#dlg [data-do="cancel"]').first.click()

                    # Open muse_web1 role
                    page.locator('[data-do="editRole"][data-key="r_a_muse"]').first.click()
                    page.locator("#dlg[open] .specOpts").wait_for(timeout=5000)
                    ok("T3 muse_web1 reveals .specOpts with initial specMode=none",
                       page.locator("#dlg .specOpts").is_visible() and page.locator('#dlg [name="specMode"]').input_value() == "none")

                    # 2. Invalid and conflicting inputs show hints and refuse save
                    saves_before = len([r for r in read_log(log_path) if r.get("op") == "save_studio" and not r.get("simulatedError")])
                    invalid_cases = [
                        ("unsafe_path", {"specFilename": "../bad.tsv", "specFormat": "tsv", "specRows": "2", "specColumns": "4", "specDurationMs": "10000", "specCutPointsMs": "4000"}),
                        ("reserved_name", {"specFilename": "con.tsv"}),
                        ("text_vs_tsv_fields", {"specFilename": "timeline.tsv", "specFormat": "text", "specRows": "2"}),
                        ("columns_lt_3", {"specFilename": "timeline.tsv", "specFormat": "tsv", "specRows": "2", "specColumns": "2", "specDurationMs": "10000", "specCutPointsMs": "4000"}),
                        ("cutpoint_ge_duration", {"specColumns": "4", "specCutPointsMs": "12000"}),
                        ("cutpoints_count_mismatch", {"specCutPointsMs": "4000, 8000"}),
                        ("cutpoints_non_increasing", {"specRows": "3", "specCutPointsMs": "5000, 4000"}),
                        ("cutpoints_non_integer", {"specRows": "2", "specCutPointsMs": "4000,abc"}),
                    ]
                    page.locator('#dlg [name="specMode"]').select_option("required")
                    for cname, fields in invalid_cases:
                        for fk, fv in fields.items():
                            el = page.locator(f'#dlg [name="{fk}"]')
                            if fk == "specFormat":
                                el.select_option(fv)
                            else:
                                el.fill(fv)
                        hint_cls = page.locator("#dlg .specHint").get_attribute("class") or ""
                        hint_txt = page.locator("#dlg .specHint").inner_text()
                        page.locator('#dlg [data-apply="true"]').click()
                        err_txt = page.locator("#dlg .err").inner_text()
                        saves_now = len([r for r in read_log(log_path) if r.get("op") == "save_studio" and not r.get("simulatedError")])
                        ok(f"T4_{cname} shows live hint & submit error without saving",
                           "bad" in hint_cls and len(hint_txt) > 0 and page.locator("#dlg[open]").is_visible() and len(err_txt) > 0 and saves_now == saves_before,
                           f"hint={hint_txt}, err={err_txt}")

                    # 3. Type shared fixture.json values and submit via keyboard Enter
                    page.locator('#dlg [name="specMode"]').select_option("required" if fixture["required"] else "optional")
                    page.locator('#dlg [name="specFilename"]').fill(fixture["filename"])
                    page.locator('#dlg [name="specFormat"]').select_option(fixture["format"])
                    page.locator('#dlg [name="specRows"]').fill(str(fixture["rows"]))
                    page.locator('#dlg [name="specColumns"]').fill(str(fixture["columns"]))
                    page.locator('#dlg [name="specDurationMs"]').fill(str(fixture["durationMs"]))
                    page.locator('#dlg [name="specCutPointsMs"]').fill(", ".join(str(x) for x in fixture["cutPointsMs"]))

                    valid_hint = page.locator("#dlg .specHint").inner_text()
                    valid_cls = page.locator("#dlg .specHint").get_attribute("class") or ""
                    ok("T5 valid fixture preview clears bad flag and shows ms summary",
                       "bad" not in valid_cls and "10000 ms" in valid_hint and "4000 ms" in valid_hint,
                       valid_hint)

                    page.locator('#dlg [name="specCutPointsMs"]').press("Enter")
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    save_row_2 = wait_saved_revision(log_path, 2)
                    saved_req_role = find_role(save_row_2["request"]["data"], "主测试四岗队", "分镜脚本导出")
                    ok("T6 save_studio request persisted fixture.json artifactSpec cleanly at rev 2",
                       saved_req_role.get("artifactSpec") == fixture,
                       json.dumps(saved_req_role, ensure_ascii=False))
                    ctx1.close()

                    # ===============================================================
                    # Context 2 (Reopen in fresh browser context, wide 1440x900):
                    # Verify restore, capture screenshots, export saved-spec.json
                    # ===============================================================
                    loads_before = len([r for r in read_log(log_path) if r.get("op") == "load_studio"])
                    ctx2 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    page2 = ctx2.new_page()
                    page2.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                    page2.on("pageerror", lambda e: page_errors.append(str(e)))
                    page2.goto(base_url, wait_until="networkidle")
                    page2.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                    page2.locator('.ds-nav[data-desk="editor"]').click()
                    page2.locator("h1", has_text="主测试四岗队").wait_for(timeout=8000)
                    load_row = wait_latest_load(log_path, loads_before + 1)
                    reopened_data = load_row["response"]["structuredContent"]["data"]
                    reopened_role = find_role(reopened_data, "主测试四岗队", "分镜脚本导出")

                    ok("T7 reopened team board displays .specMark",
                       "timeline.tsv" in page2.locator(".specMark").first.inner_text() and "10000 ms" in page2.locator(".specMark").first.inner_text())

                    page2.locator('[data-do="editRole"][data-key="r_a_muse"]').first.click()
                    page2.locator("#dlg[open] .specOpts").wait_for(timeout=5000)
                    ok("T8 reopened roleForm restores exact fixture values",
                       page2.locator('#dlg [name="specMode"]').input_value() == "required" and
                       page2.locator('#dlg [name="specFilename"]').input_value() == fixture["filename"] and
                       page2.locator('#dlg [name="specFormat"]').input_value() == fixture["format"] and
                       page2.locator('#dlg [name="specRows"]').input_value() == str(fixture["rows"]) and
                       page2.locator('#dlg [name="specColumns"]').input_value() == str(fixture["columns"]) and
                       page2.locator('#dlg [name="specDurationMs"]').input_value() == str(fixture["durationMs"]) and
                       page2.locator('#dlg [name="specCutPointsMs"]').input_value() == "4000")

                    page2.screenshot(path=str(EVIDENCE_DIR / "c-next-wide.png"), full_page=False)
                    page2.locator('#dlg [data-do="cancel"]').first.click()

                    # Export real reopened artifactSpec (NOT copied from fixture!) + validate via backend module
                    reopened_spec = reopened_role["artifactSpec"]
                    (EVIDENCE_DIR / "saved-spec.json").write_text(json.dumps(reopened_spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                    (EVIDENCE_DIR / "c-next-readback-role.json").write_text(json.dumps({
                        "saveRequestRole": saved_req_role,
                        "reopenedLoadRole": reopened_role,
                        "saveRevision": 2,
                        "readbackRevision": load_row["response"]["structuredContent"]["revision"],
                    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

                    verify_cmd = [
                        "node", "-e",
                        "const fs=require('node:fs'),p=require('node:path'),c=require('node:crypto'),a=require('./app/server/cloud-artifact.js');"
                        "const spec=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));"
                        "const buf=fs.readFileSync(process.argv[2]);"
                        "const norm=a.normalizeSpec(spec);"
                        "const tsv=a.inspectTsv(buf,norm);"
                        "const summary={verified:true,filename:p.basename(process.argv[2]),format:'tsv',bytes:buf.length,sha256:c.createHash('sha256').update(buf).digest('hex'),tsv};"
                        "a.assertMatchesSpec(summary,norm);"
                        "console.log(JSON.stringify({norm,summary}));",
                        str(EVIDENCE_DIR / "saved-spec.json"),
                        str(TIMELINE_TSV),
                    ]
                    vr = subprocess.run(verify_cmd, cwd=str(SRC_ROOT), capture_output=True, text=True, encoding="utf-8")
                    ok("T9 exported saved-spec.json accepted by backend normalizeSpec & passes timeline.tsv",
                       vr.returncode == 0 and reopened_spec == fixture,
                       vr.stderr + vr.stdout)

                    # ===============================================================
                    # Test 选交 (optional) & 不指定 (none) modes, then restore 必交
                    # ===============================================================
                    page2.locator('[data-do="editRole"][data-key="r_a_muse"]').first.click()
                    page2.locator('#dlg [name="specMode"]').select_option("optional")
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_row_3 = wait_saved_revision(log_path, 3)
                    opt_role = find_role(save_row_3["request"]["data"], "主测试四岗队", "分镜脚本导出")
                    ok("T10 optional mode persists required:false", opt_role["artifactSpec"]["required"] is False)

                    page2.locator('[data-do="editRole"][data-key="r_a_muse"]').first.click()
                    page2.locator('#dlg [name="specMode"]').select_option("none")
                    ok("T11 specMode=none hides .specFields", not page2.locator("#dlg .specFields").is_visible())
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_row_4 = wait_saved_revision(log_path, 4)
                    none_role = find_role(save_row_4["request"]["data"], "主测试四岗队", "分镜脚本导出")
                    ok("T12 none mode clears artifactSpec cleanly", "artifactSpec" not in none_role)

                    # Restore required fixture before testing copy & dispatch
                    page2.locator('[data-do="editRole"][data-key="r_a_muse"]').first.click()
                    page2.locator('#dlg [name="specMode"]').select_option("required")
                    page2.locator('#dlg [name="specFilename"]').fill(fixture["filename"])
                    page2.locator('#dlg [name="specFormat"]').select_option(fixture["format"])
                    page2.locator('#dlg [name="specRows"]').fill(str(fixture["rows"]))
                    page2.locator('#dlg [name="specColumns"]').fill(str(fixture["columns"]))
                    page2.locator('#dlg [name="specDurationMs"]').fill(str(fixture["durationMs"]))
                    page2.locator('#dlg [name="specCutPointsMs"]').fill("4000")
                    page2.locator('#dlg [data-apply="true"]').click()
                    wait_saved_revision(log_path, 5)

                    # ===============================================================
                    # Team copy isolation & switching node off Muse strips artifactSpec
                    # ===============================================================
                    page2.locator('[data-do="copy"]').first.click()
                    page2.locator('#dlg[open] [name="name"]').wait_for(timeout=5000)
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_row_6 = wait_saved_revision(log_path, 6)
                    # Now active team is "主测试四岗队 副本"
                    page2.locator("h1", has_text="主测试四岗队 副本").wait_for(timeout=5000)
                    page2.locator('.member .role', has_text="分镜脚本导出").first.click()
                    page2.locator('#dlg [name="specFilename"]').fill("copy.tsv")
                    page2.locator('#dlg [name="specDurationMs"]').fill("12000")
                    page2.locator('#dlg [name="specCutPointsMs"]').fill("5000")
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_row_7 = wait_saved_revision(log_path, 7)
                    alpha_after_copy = find_role(save_row_7["request"]["data"], "主测试四岗队", "分镜脚本导出")
                    copy_after_edit = find_role(save_row_7["request"]["data"], "主测试四岗队 副本", "分镜脚本导出")
                    ok("T13 copied team edit stays isolated from original team",
                       alpha_after_copy["artifactSpec"] == fixture and
                       copy_after_edit["artifactSpec"]["filename"] == "copy.tsv" and
                       copy_after_edit["artifactSpec"]["durationMs"] == 12000 and
                       copy_after_edit["artifactSpec"]["cutPointsMs"] == [5000])

                    # Inline switch node of copy team's Muse role to doubao -> must strip artifactSpec
                    copy_muse_id = copy_after_edit["id"]
                    page2.locator(f'select[data-field="node"][data-role="{copy_muse_id}"]').select_option("doubao")
                    save_row_8 = wait_saved_revision(log_path, 8)
                    copy_after_node_switch = find_role(save_row_8["request"]["data"], "主测试四岗队 副本", "分镜脚本导出")
                    ok("T14 switching node to doubao strips artifactSpec cleanly",
                       copy_after_node_switch["node"] == "doubao" and "artifactSpec" not in copy_after_node_switch)

                    # Switch copy's doubao role back to muse_web1? Verify .specOpts was hidden on doubao too
                    page2.locator(f'[data-do="editRole"][data-key="{copy_muse_id}"]').first.click()
                    ok("T15 non-Muse switched role hides .specOpts", not page2.locator("#dlg .specOpts").is_visible())
                    page2.locator('#dlg [data-do="cancel"]').first.click()

                    # ===============================================================
                    # Legacy team & pre-existing segments compatibility
                    # ===============================================================
                    page2.locator('nav [data-do="pick"][data-key="team_legacy_seg"]').click()
                    page2.locator("h1", has_text="旧版与分镜兼容队").wait_for(timeout=5000)
                    wait_saved_revision(log_path, 9)  # db.active change triggers save

                    page2.locator('[data-do="editRole"][data-key="r_l_muse2"]').first.click()
                    page2.locator("#dlg .specSegNote").wait_for(timeout=5000)
                    # Edit only task -> segments MUST survive intact
                    page2.locator('#dlg [name="task"]').fill("保持 segments 并更新描述")
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_row_10 = wait_saved_revision(log_path, 10)
                    seg_preserved = find_role(save_row_10["request"]["data"], "旧版与分镜兼容队", "分镜 Muse2")
                    ok("T16 editing task preserves existing segments intact",
                       len(seg_preserved["artifactSpec"].get("segments", [])) == 2)

                    # Changing durationMs without checking specDropSegments MUST reject explicitly
                    page2.locator('[data-do="editRole"][data-key="r_l_muse2"]').first.click()
                    page2.locator('#dlg [name="specDurationMs"]').fill("12000")
                    page2.locator('#dlg [data-apply="true"]').click()
                    seg_err = page2.locator("#dlg .err").inner_text()
                    ok("T17 changing durationMs without dropping segments shows conflict & blocks",
                       "分镜" in seg_err and page2.locator("#dlg[open]").is_visible(),
                       seg_err)

                    # Checking specDropSegments allows saving updated durationMs and drops segments
                    page2.locator('#dlg [name="specDropSegments"]').check()
                    page2.locator('#dlg [data-apply="true"]').click()
                    save_row_11 = wait_saved_revision(log_path, 11)
                    seg_dropped = find_role(save_row_11["request"]["data"], "旧版与分镜兼容队", "分镜 Muse2")
                    plain_legacy = find_role(save_row_11["request"]["data"], "旧版与分镜兼容队", "旧纯文本")
                    ok("T18 dropping segments with explicit consent saves 12000 ms cleanly & preserves legacy plain role",
                       seg_dropped["artifactSpec"]["durationMs"] == 12000 and
                       "segments" not in seg_dropped["artifactSpec"] and
                       "artifactSpec" not in plain_legacy)

                    # ===============================================================
                    # Pre-launch summary & unsaved/mismatch guard in dispatch()
                    # ===============================================================
                    page2.locator('nav [data-do="pick"][data-key="team_alpha"]').click()
                    page2.locator("h1", has_text="主测试四岗队").wait_for(timeout=5000)
                    wait_saved_revision(log_path, 12)

                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary').wait_for(timeout=5000)
                    page2.locator('#dlg #specSummary', has_text="已读取本机保存版本").wait_for(timeout=5000)
                    sum_txt = page2.locator("#dlg #specSummary").inner_text()
                    page2.locator('#dlg [name="task"]').fill("验证发单前保存态规格展示")
                    submit_btn = page2.locator('#dlg [data-do="submitRun"]')
                    ok("T19 clean saved dispatch renders exact saved spec + gate & enables launch",
                       "timeline.tsv" in sum_txt and "必交附件" in sum_txt and "2 行 4 列" in sum_txt and
                       "10000 ms" in sum_txt and "4000 ms" in sum_txt and "独立验收" in sum_txt and
                       page2.locator("#dlg #saveGuard").is_hidden() and not submit_btn.is_disabled(),
                       sum_txt)
                    page2.screenshot(path=str(EVIDENCE_DIR / "c-next-dispatch-wide.png"), full_page=False)
                    page2.locator('#dlg [data-do="cancel"]').first.click()

                    # Test stale/mismatch saved config blocks launch
                    post_control(port, nonce, {"staleListTeams": True})
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #saveGuard').wait_for(timeout=5000)
                    guard_txt = page2.locator("#dlg #saveGuard").inner_text()
                    page2.locator('#dlg [name="task"]').fill("版本不一致测试")
                    ok("T20 stale/mismatch list_teams triggers #saveGuard and disables launch",
                       "不一致" in guard_txt and page2.locator('#dlg [data-do="submitRun"]').is_disabled(),
                       guard_txt)
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"staleListTeams": False})

                    # Test unsaved/delayed save blocks launch
                    post_control(port, nonce, {"saveDelayMs": 2200})
                    page2.locator('[data-do="editRole"][data-key="r_a_brief"]').first.click()
                    page2.locator('#dlg [name="task"]').fill("并发保存拦截测试")
                    page2.locator('#dlg [data-apply="true"]').click()
                    # Immediately open dispatch while activeSave is in flight
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #saveGuard').wait_for(timeout=3000)
                    active_guard_txt = page2.locator("#dlg #saveGuard").inner_text()
                    page2.locator('#dlg [name="task"]').fill("等待保存期间不应允许启动")
                    ok("T21 in-flight activeSave triggers #saveGuard and disables launch",
                       "正在保存" in active_guard_txt and page2.locator('#dlg [data-do="submitRun"]').is_disabled(),
                       active_guard_txt)
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    wait_saved_revision(log_path, 13)
                    post_control(port, nonce, {"saveDelayMs": 0})

                    # Test failNextSave -> blocked state guards launch clearly
                    post_control(port, nonce, {"failNextSave": True})
                    page2.locator('[data-do="editRole"][data-key="r_a_brief"]').first.click()
                    page2.locator('#dlg [name="task"]').fill("模拟失败草稿")
                    page2.locator('#dlg [data-apply="true"]').click()
                    page2.locator('aside .state.warn').wait_for(timeout=5000)
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #saveGuard').wait_for(timeout=3000)
                    fail_guard_txt = page2.locator("#dlg #saveGuard").inner_text()
                    page2.locator('#dlg [name="task"]').fill("失败草稿不应允许启动")
                    ok("T22 blocked failed-save state displays #saveGuard and disables launch",
                       "未保存" in fail_guard_txt and page2.locator('#dlg [data-do="submitRun"]').is_disabled(),
                       fail_guard_txt)
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"failNextSave": False})
                    ctx2.close()

                    # ===============================================================
                    # Context 3 (Narrow 390x844): Keyboard nav, no overlap, no overflow
                    # ===============================================================
                    ctx3 = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1)
                    npage = ctx3.new_page()
                    npage.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                    npage.on("pageerror", lambda e: page_errors.append(str(e)))
                    npage.goto(base_url, wait_until="networkidle")
                    npage.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                    npage.locator('.ds-nav[data-desk="editor"]').click()
                    npage.locator("h1", has_text="主测试四岗队").wait_for(timeout=8000)

                    page_ov = npage.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 2")
                    ok("T23 narrow board zero horizontal overflow", not page_ov)

                    npage.locator('[data-do="editRole"][data-key="r_a_muse"]').first.click()
                    npage.locator("#dlg[open] .specOpts").wait_for(timeout=5000)
                    npage.locator("#dlg .specOpts").scroll_into_view_if_needed()
                    nmetrics = npage.evaluate("""() => {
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
                    ok("T24 narrow roleForm zero horizontal overflow & footer button unobstructed",
                       not nmetrics["pageOv"] and not nmetrics["formOv"] and nmetrics["btnVisible"],
                       str(nmetrics))
                    npage.screenshot(path=str(EVIDENCE_DIR / "c-next-narrow.png"), full_page=False)

                    # Keyboard Tab & Escape closes dialog cleanly
                    npage.locator('#dlg [name="specMode"]').focus()
                    npage.keyboard.press("Tab")
                    active_name = npage.evaluate("() => document.activeElement?.getAttribute('name') || document.activeElement?.tagName")
                    npage.keyboard.press("Escape")
                    npage.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)
                    ok("T25 keyboard Tab & Escape works cleanly on roleForm",
                       bool(active_name) and not npage.locator("#dlg[open]").is_visible(),
                       str(active_name))
                    ctx3.close()
                finally:
                    browser.close()
        finally:
            host_proc.terminate()
            try:
                host_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                host_proc.kill()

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
        "screenshots": [
            "evidence/c-next-wide.png",
            "evidence/c-next-dispatch-wide.png",
            "evidence/c-next-narrow.png",
        ],
        "savedSpecPath": "evidence/saved-spec.json",
        "readbackRolePath": "evidence/c-next-readback-role.json",
    }
    (EVIDENCE_DIR / "c-next-spec-ui.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"PASS {len(checks)} c-next-spec-ui checks (wide 1440x900 + narrow 390x844, consoleErrors=0)")


if __name__ == "__main__":
    main()
