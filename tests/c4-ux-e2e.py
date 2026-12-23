"""R4 end-to-end UX acceptance suite: 4 viewports, dual-team journey, error/recovery UI."""
import datetime
import hashlib
import json
import pathlib
import subprocess
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
LANE_ROOT = SRC_ROOT.parent
EVIDENCE_DIR = LANE_ROOT / "evidence"
R4_ROOT = LANE_ROOT.parent
FIXTURE_PATH = R4_ROOT / "fixture.json"
TIMELINE_TSV = R4_ROOT / "timeline.tsv"


def build_seed_data():
    return {
        "version": 1,
        "active": "team_base",
        "nodes": [
            {"id": "codebuddy", "name": "WorkBuddy", "models": [], "note": ""},
            {"id": "codex_main", "name": "Codex 主号", "models": [], "note": ""},
            {"id": "codex_acc1", "name": "Codex 分身", "models": [], "note": ""},
            {"id": "doubao", "name": "豆包", "models": [], "note": ""},
            {"id": "gemini_web1", "name": "Gemini 网页 A", "models": ["gemini-ego", "gemini-tasks"], "note": ""},
            {"id": "gemini_web2", "name": "Gemini 网页 X", "models": ["gemini-ego", "gemini-tasks"], "note": ""},
            {"id": "gemini_web3", "name": "Gemini 网页 Y", "models": ["gemini-ego", "gemini-tasks"], "note": ""},
            {"id": "agy_acc1", "name": "Antigravity 1", "models": ["gemini-2.5-pro"], "note": "独立桌面通道"},
            {"id": "agy_acc2", "name": "Antigravity 2", "models": ["gemini-2.5-pro"], "note": "独立桌面通道"},
            {"id": "agy_acc3", "name": "Antigravity 3", "models": ["gemini-2.5-pro"], "note": "独立桌面通道"},
            {"id": "muse_web1", "name": "Muse 1", "models": ["muse-drive", "muse-auto"], "note": ""},
            {"id": "muse_web2", "name": "Muse 2", "models": ["muse-drive", "muse-auto"], "note": ""},
            {"id": "muse_web8", "name": "Muse 8（未绑定）", "models": [], "note": ""},
        ],
        "teams": [
            {
                "id": "team_base",
                "name": "原有保留队",
                "goal": "验证新建与切换双团队不会覆盖原有配置",
                "stages": [
                    {
                        "id": "st_b1",
                        "name": "纯文本起草",
                        "roles": [
                            {"id": "r_b1", "name": "保留起草岗", "node": "codebuddy", "task": "保持原样", "model": "", "access": "只读"}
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


def check_button_clickable(page, selector: str):
    return page.evaluate(
        """(sel) => {
          const el = document.querySelector(sel);
          if (!el) return { exists: false };
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const topEl = (r.width > 0 && r.height > 0) ? document.elementFromPoint(cx, cy) : null;
          const unobstructed = !!topEl && (el === topEl || el.contains(topEl));
          return {
            exists: true,
            inViewport: r.width > 0 && r.height > 0 && r.top >= -1 && r.left >= -1 && r.bottom <= window.innerHeight + 1 && r.right <= window.innerWidth + 1,
            unobstructed,
            rect: { top: r.top, left: r.left, bottom: r.bottom, right: r.right, width: r.width, height: r.height },
            topTag: topEl ? topEl.tagName + (topEl.id ? '#' + topEl.id : '') : null,
          };
        }""",
        selector,
    )


def check_dialog_layout(page, action_selectors: list[str]):
    return page.evaluate(
        """(sels) => {
          const dlg = document.querySelector('#dlg');
          const form = dlg?.querySelector('.form');
          const pageOv = document.documentElement.scrollWidth > window.innerWidth + 2;
          const formOv = form ? (form.scrollWidth > form.clientWidth + 2) : false;
          const scrollable = form ? (form.scrollHeight >= form.clientHeight) : false;
          const buttons = {};
          for (const sel of sels) {
            const el = dlg?.querySelector(sel);
            if (!el) { buttons[sel] = { exists: false }; continue; }
            const r = el.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const topEl = (r.width > 0 && r.height > 0) ? document.elementFromPoint(cx, cy) : null;
            buttons[sel] = {
              exists: true,
              inViewport: r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight + 1 && r.right <= window.innerWidth + 1,
              unobstructed: !!topEl && (el === topEl || el.contains(topEl)),
              rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
            };
          }
          return { pageOv, formOv, scrollable, formScrollHeight: form?.scrollHeight || 0, formClientHeight: form?.clientHeight || 0, buttons };
        }""",
        action_selectors,
    )


def main():
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    checks = []
    console_errors = []
    page_errors = []
    screenshots = []
    expect_http_500 = [False]

    def on_console(m):
        if m.type == "error":
            if expect_http_500[0] and "status of 500" in m.text:
                return
            console_errors.append(m.text)

    def ok(name: str, cond: bool, detail: str = ""):
        if not cond:
            raise AssertionError(f"{name} failed" + (f": {detail}" if detail else ""))
        checks.append({"name": name, "passed": True})

    def snap(page, filename: str, full_page: bool = False):
        p = EVIDENCE_DIR / filename
        page.screenshot(path=str(p), full_page=full_page)
        screenshots.append({"file": f"evidence/{filename}", "sha256": hashlib.sha256(p.read_bytes()).hexdigest()})

    with tempfile.TemporaryDirectory(prefix="ts-c4-ux-e2e-") as tmp:
        tmp_dir = pathlib.Path(tmp).resolve()
        seed_path = tmp_dir / "seed.json"
        log_path = tmp_dir / "rpc.jsonl"
        seed_path.write_text(json.dumps(build_seed_data(), ensure_ascii=False), encoding="utf-8")

        host_proc = subprocess.Popen(
            ["node", str(HERE / "c4-ux-host.cjs"), "--root", str(tmp_dir), "--log", str(log_path), "--seed", str(seed_path)],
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
                    # Part 1: Dual-Team Creation, Role/Spec Config & Antigravity Separation
                    # ===============================================================
                    ctx1 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    page = ctx1.new_page()
                    page.on("console", on_console)
                    page.on("pageerror", lambda e: page_errors.append(str(e)))
                    page.goto(base_url, wait_until="networkidle")
                    page.locator('.ds-nav[data-desk="models"]').wait_for(timeout=8000)

                    # Verify Gemini Web and Antigravity are independent nodes in Nodes view
                    page.locator('.ds-nav[data-desk="models"]').click()
                    page.locator("h1", has_text="节点与模型").wait_for(timeout=5000)
                    nodes_txt = page.locator("#root .wrap").inner_text()
                    ok(
                        "U1_gemini_antigravity_nodes_independent",
                        all(lbl in nodes_txt for lbl in ["Gemini 网页 A", "Gemini 网页 X", "Gemini 网页 Y", "Antigravity 1", "Antigravity 2", "Antigravity 3"]),
                        nodes_txt[:300],
                    )

                    # Switch to editor and create Team Alpha via 4-stage template then rename
                    page.locator('[data-do="back"]').click()
                    page.locator("h1", has_text="原有保留队").wait_for(timeout=5000)
                    page.locator('[data-do="new"]').first.click()
                    page.locator('#dlg[open] [name="template"]').select_option("four_stage_relay")
                    page.locator('#dlg [name="name"]').fill("团队甲·WorkBuddy接力")
                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    save_r2 = wait_saved_revision(log_path, 2)
                    alpha_team = find_team(save_r2["request"]["data"], "团队甲·WorkBuddy接力")
                    alpha_id = alpha_team["id"]
                    ok(
                        "U2_team_alpha_created_and_saved",
                        alpha_team["stages"][0]["roles"][0]["node"] == "codebuddy"
                        and alpha_team["stages"][1]["roles"][0]["node"] == "gemini_web2"
                        and alpha_team["stages"][1]["roles"][0]["model"] == "gemini-ego"
                        and alpha_team["stages"][1]["roles"][0]["dispatchNode"] == "codebuddy"
                        and alpha_team["stages"][2]["roles"][0]["node"] == "muse_web1"
                        and alpha_team["stages"][2]["roles"][0]["model"] == "muse-drive"
                        and alpha_team["stages"][2]["roles"][0]["artifactSpec"]["cutPointsMs"] == [4000]
                        and alpha_team["stages"][3]["roles"][0]["node"] == "doubao"
                        and alpha_team["stages"][3]["roles"][0]["gate"] is True,
                    )

                    # Create Team Beta from blank template via full UI journey
                    page.locator('[data-do="new"]').first.click()
                    page.locator('#dlg[open] [name="name"]').fill("团队乙·Codex接力")
                    page.locator('#dlg [name="goal"]').fill("Codex 主号 → Gemini 网页 A → Muse 2 (6000ms) → 豆包独立验收")
                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    wait_saved_revision(log_path, 3)

                    def add_stage(stage_name: str):
                        page.locator('[data-do="addStage"]').click()
                        page.locator('#dlg[open] [name="name"]').fill(stage_name)
                        page.locator('#dlg [data-apply="true"]').click()
                        page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)

                    add_stage("需求拆解")
                    wait_saved_revision(log_path, 4)
                    add_stage("Gemini 网页 A 创作")
                    wait_saved_revision(log_path, 5)
                    add_stage("Muse 2 云端交付")
                    wait_saved_revision(log_path, 6)
                    add_stage("豆包独立验收")
                    save_r7 = wait_saved_revision(log_path, 7)
                    beta_stages = find_team(save_r7["request"]["data"], "团队乙·Codex接力")["stages"]

                    # Add Role 1: Codex 主号
                    page.locator(f'[data-do="addRole"][data-key="{beta_stages[0]["id"]}"]').first.click()
                    page.locator('#dlg[open] [name="name"]').fill("Codex 主号拆解")
                    page.locator('#dlg [name="node"]').select_option("codex_main")
                    page.locator('#dlg [name="task"]').fill("拆解目标并交付下游。")
                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    wait_saved_revision(log_path, 8)

                    # Add Role 2: Gemini 网页 A (gemini_web1 / gemini-ego / dispatchNode=codex_main)
                    page.locator(f'[data-do="addRole"][data-key="{beta_stages[1]["id"]}"]').first.click()
                    page.locator('#dlg[open] [name="name"]').fill("Gemini 网页 A 创作")
                    page.locator('#dlg [name="node"]').select_option("gemini_web1")
                    ok(
                        "U3a_gemini_a_selects_ego_and_codex_main",
                        page.locator('#dlg [name="model"]').input_value() == "gemini-ego"
                        and page.locator('#dlg [name="dispatchNode"]').input_value() == "codex_main",
                    )
                    page.locator('#dlg [name="task"]').fill("由 Codex 主号代派至 Gemini 网页 A（槽位 1）。")
                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    wait_saved_revision(log_path, 9)

                    # Add Role 3: Muse 2 (muse_web2 / muse-drive / timeline.tsv 6000ms)
                    page.locator(f'[data-do="addRole"][data-key="{beta_stages[2]["id"]}"]').first.click()
                    page.locator('#dlg[open] [name="name"]').fill("Muse 2 云端交付")
                    page.locator('#dlg [name="node"]').select_option("muse_web2")
                    # Set model and spec in roleForm
                    page.locator('#dlg [name="model"]').fill("muse-drive")
                    page.locator('#dlg [name="specMode"]').select_option("required")
                    page.locator('#dlg [name="specFilename"]').fill("timeline.tsv")
                    page.locator('#dlg [name="specFormat"]').select_option("tsv")
                    page.locator('#dlg [name="specRows"]').fill("2")
                    page.locator('#dlg [name="specColumns"]').fill("4")
                    page.locator('#dlg [name="specDurationMs"]').fill("10000")
                    page.locator('#dlg [name="specCutPointsMs"]').fill("6000")
                    page.locator('#dlg [name="task"]').fill("交付 6000ms 切点 timeline.tsv。")
                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    wait_saved_revision(log_path, 10)

                    # Add Role 4: 豆包独立验收 (doubao / gate=true)
                    page.locator(f'[data-do="addRole"][data-key="{beta_stages[3]["id"]}"]').first.click()
                    page.locator('#dlg[open] [name="name"]').fill("豆包独立验收")
                    page.locator('#dlg [name="node"]').select_option("doubao")
                    page.locator('#dlg [name="gate"]').check()
                    page.locator('#dlg [name="task"]').fill("独立验收 6000ms timeline.tsv。")
                    page.locator('#dlg [data-apply="true"]').click()
                    page.locator("#dlg[open]").wait_for(state="hidden", timeout=5000)
                    save_r11 = wait_saved_revision(log_path, 11)

                    saved_all = save_r11["request"]["data"]
                    beta_team = find_team(saved_all, "团队乙·Codex接力")
                    beta_id = beta_team["id"]
                    orig_team = find_team(saved_all, "原有保留队")
                    node_ids = {n["id"] for n in saved_all["nodes"]}
                    ok(
                        "U3b_team_beta_saved_and_nodes_isolated",
                        beta_team["stages"][0]["roles"][0]["node"] == "codex_main"
                        and beta_team["stages"][1]["roles"][0]["node"] == "gemini_web1"
                        and beta_team["stages"][1]["roles"][0]["dispatchNode"] == "codex_main"
                        and beta_team["stages"][2]["roles"][0]["node"] == "muse_web2"
                        and beta_team["stages"][2]["roles"][0]["model"] == "muse-drive"
                        and beta_team["stages"][2]["roles"][0]["artifactSpec"]["cutPointsMs"] == [6000]
                        and beta_team["stages"][3]["roles"][0]["node"] == "doubao"
                        and beta_team["stages"][3]["roles"][0]["gate"] is True
                        and len(orig_team["stages"]) == 1
                        and {"gemini_web1", "gemini_web2", "gemini_web3", "agy_acc1", "agy_acc2", "agy_acc3"}.issubset(node_ids),
                    )
                    ctx1.close()

                    # ===============================================================
                    # Part 2: Fresh Context Reopen, Team Switching, Dirty Cross-Contam Check & Dual Relay Run
                    # ===============================================================
                    ctx2 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    page2 = ctx2.new_page()
                    page2.on("console", on_console)
                    page2.on("pageerror", lambda e: page_errors.append(str(e)))
                    page2.goto(base_url, wait_until="networkidle")
                    page2.locator('.ds-nav[data-desk="editor"]').wait_for(timeout=8000)
                    page2.locator('.ds-nav[data-desk="editor"]').click()
                    page2.locator("#root h1", has_text="团队乙·Codex接力").wait_for(timeout=8000)

                    # Switch to Team Alpha, open dispatch, type draft task, cancel, switch to Team Beta
                    page2.locator('nav [data-do="pick"]', has_text="团队甲·WorkBuddy接力").click()
                    page2.locator("#root h1", has_text="团队甲·WorkBuddy接力").wait_for(timeout=5000)
                    wait_saved_revision(log_path, 12)

                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision 12").wait_for(timeout=5000)
                    alpha_sum = page2.locator("#dlg #specSummary").inner_text()
                    ok(
                        "U4a_team_alpha_dispatch_summary",
                        "WorkBuddy" in alpha_sum and "槽位 2（X）" in alpha_sum and "切点 4000 ms" in alpha_sum and "豆包独立验收" in alpha_sum,
                        alpha_sum,
                    )
                    page2.locator('#dlg [name="task"]').fill("团队甲专属任务：4000ms 分镜测试草稿")
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    page2.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)
                    ok("U4b_cancel_dispatch_zero_runs", len([r for r in read_log(log_path) if r.get("op") == "run_relay_teams"]) == 0)

                    # Switch to Team Beta -> check no dirty draftTask bleed from Team Alpha!
                    page2.locator('nav [data-do="pick"]', has_text="团队乙·Codex接力").click()
                    page2.locator("#root h1", has_text="团队乙·Codex接力").wait_for(timeout=5000)
                    wait_saved_revision(log_path, 13)
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision 13").wait_for(timeout=5000)
                    beta_draft = page2.locator('#dlg [name="task"]').input_value()
                    beta_sum = page2.locator("#dlg #specSummary").inner_text()
                    ok(
                        "U4c_team_switch_no_dirty_task_bleed",
                        "团队甲专属任务" not in beta_draft and beta_draft == "",
                        f"leaked draftTask={beta_draft!r}",
                    )
                    ok(
                        "U4d_team_beta_dispatch_summary",
                        "Codex 主号" in beta_sum and "槽位 1（A）" in beta_sum and "切点 6000 ms" in beta_sum and "4000 ms" not in beta_sum,
                        beta_sum,
                    )

                    # Run Team Beta simulated relay
                    page2.locator('#dlg [name="task"]').fill("团队乙执行任务：按 6000ms 切点交付 timeline.tsv")
                    page2.locator('#dlg [data-do="submitRun"]').click()
                    page2.locator('#dlg[open] .runhead', has_text="团队乙·Codex接力").wait_for(timeout=8000)
                    dlg_beta_run = page2.locator("#dlg").inner_text()
                    ok(
                        "U5a_team_beta_run_result_in_modal",
                        "已完成" in dlg_beta_run and "切点 6000 ms" in dlg_beta_run and "云附件已核" in dlg_beta_run,
                        dlg_beta_run[:400],
                    )
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    page2.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)

                    # Switch to Team Alpha, run Team Alpha simulated relay
                    page2.locator('nav [data-do="pick"]', has_text="团队甲·WorkBuddy接力").click()
                    page2.locator("#root h1", has_text="团队甲·WorkBuddy接力").wait_for(timeout=5000)
                    wait_saved_revision(log_path, 14)
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本 revision 14").wait_for(timeout=5000)
                    page2.locator('#dlg [name="task"]').fill("团队甲执行任务：按 4000ms 切点交付 timeline.tsv")
                    page2.locator('#dlg [data-do="submitRun"]').click()
                    page2.locator('#dlg[open] .runhead', has_text="团队甲·WorkBuddy接力").wait_for(timeout=8000)
                    dlg_alpha_run = page2.locator("#dlg").inner_text()
                    ok(
                        "U5b_team_alpha_run_result_in_modal",
                        "已完成" in dlg_alpha_run and "切点 4000 ms" in dlg_alpha_run and "云附件已核" in dlg_alpha_run,
                        dlg_alpha_run[:400],
                    )
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    page2.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)

                    relay_runs = [r for r in read_log(log_path) if r.get("op") == "run_relay_teams" and r.get("simulated")]
                    ok(
                        "U5c_dual_team_relay_payloads_distinct",
                        len(relay_runs) == 2
                        and relay_runs[0]["request"]["teams"] == [beta_id]
                        and relay_runs[0]["request"]["routes"] == ["gemini_web1/codex_main/", "muse_web2/muse-drive"]
                        and relay_runs[1]["request"]["teams"] == [alpha_id]
                        and relay_runs[1]["request"]["routes"] == ["gemini_web2/codebuddy/", "muse_web1/muse-drive"],
                    )

                    # Navigate to Run Console (运行台) and verify both runs visible & inspectable
                    page2.locator('header [data-desk="home"]').click()
                    page2.locator('#deskHistory [data-desk="pick"]', has_text="团队甲·WorkBuddy接力").wait_for(timeout=8000)
                    page2.locator('#deskHistory [data-desk="pick"]', has_text="团队乙·Codex接力").wait_for(timeout=8000)
                    page2.locator('#deskHistory [data-desk="pick"]', has_text="团队甲·WorkBuddy接力").click()
                    page2.locator('#deskContent h1', has_text="团队甲·WorkBuddy接力").wait_for(timeout=5000)
                    ok("U5d_home_console_displays_alpha_and_beta_runs", "已交付 4 / 4 岗" in page2.locator("#deskContent").inner_text())

                    # ===============================================================
                    # Part 3: Exception Interactions (Double-click, Stale, Save Fail, Ticket Mismatch, RPC/Network Error)
                    # ===============================================================
                    page2.locator('.ds-nav[data-desk="editor"]').click()
                    page2.locator("#root h1", has_text="团队甲·WorkBuddy接力").wait_for(timeout=5000)

                    # 3a. Rapid double-click dedup
                    post_control(port, nonce, {"relayMode": "intercept", "interceptDelayMs": 350})
                    before_cnt = len([r for r in read_log(log_path) if r.get("op") == "run_relay_teams"])
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本").wait_for(timeout=5000)
                    page2.locator('#dlg [name="task"]').fill("重复点击去重测试")
                    page2.evaluate("""() => {
                      const b = document.querySelector('#dlg [data-do="submitRun"]');
                      b.click();
                      b.click();
                    }""")
                    page2.locator('#dlg .err', has_text="隔离测试已截停").wait_for(timeout=5000)
                    time.sleep(0.1)
                    after_cnt = len([r for r in read_log(log_path) if r.get("op") == "run_relay_teams"])
                    ok("E1_double_click_single_dispatch", after_cnt == before_cnt + 1 and page2.locator('#dlg [data-do="submitRun"]').is_disabled())
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"relayMode": "simulate", "interceptDelayMs": 0})

                    # 3b. Stale version intercept
                    post_control(port, nonce, {"staleListTeams": True})
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #saveGuard', has_text="不一致").wait_for(timeout=5000)
                    ok("E2_stale_version_blocks_dispatch", page2.locator('#dlg [data-do="submitRun"]').is_disabled())
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"staleListTeams": False})

                    # 3c. Ticket mismatch prompt
                    post_control(port, nonce, {"relayMode": "ticket_mismatch"})
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本").wait_for(timeout=5000)
                    page2.locator('#dlg [name="task"]').fill("工单错配测试")
                    page2.locator('#dlg [data-do="submitRun"]').click()
                    page2.locator('#dlg .err', has_text="工单错配").wait_for(timeout=5000)
                    ok("E3_ticket_mismatch_prompt_clear", "工单错配" in page2.locator("#dlg .err").inner_text())
                    page2.locator('#dlg [data-do="cancel"]').first.click()

                    # 3d. RPC error prompt on submitRun
                    post_control(port, nonce, {"relayMode": "rpc_error"})
                    page2.locator('#root [data-do="dispatch"]').click()
                    page2.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本").wait_for(timeout=5000)
                    page2.locator('#dlg [name="task"]').fill("RPC 异常提示测试")
                    page2.locator('#dlg [data-do="submitRun"]').click()
                    page2.locator('#dlg .err', has_text="本地模拟 RPC 异常").wait_for(timeout=5000)
                    ok("E4_rpc_error_prompt_clear", "本地模拟 RPC 异常" in page2.locator("#dlg .err").inner_text())
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    post_control(port, nonce, {"relayMode": "simulate"})

                    # 3e. Network/HTTP 500 error prompt in Run Console
                    page2.locator('header [data-desk="home"]').click()
                    page2.locator('#deskContent h1').wait_for(timeout=5000)
                    expect_http_500[0] = True
                    post_control(port, nonce, {"httpErrorOp": "list_team_runs"})
                    page2.locator('#desk [data-desk="refresh"]').first.click()
                    page2.locator('#deskContent .ds-alert', has_text="本机服务未能完成请求").wait_for(timeout=5000)
                    expect_http_500[0] = False
                    ok("E5_network_http500_prompt_in_console", "未同步" in page2.locator("#deskLive").inner_text())
                    # Recover refresh
                    page2.locator('#deskContent .ds-alert [data-desk="refresh"]').click()
                    page2.locator('#deskContent .ds-alert').wait_for(state="detached", timeout=5000)

                    # 3f. Save failure prompt blocks launch (test in dedicated context so blocked flag doesn't affect recovery part)
                    ctx_fail = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    fpage = ctx_fail.new_page()
                    fpage.on("console", on_console)
                    fpage.on("pageerror", lambda e: page_errors.append(str(e)))
                    fpage.goto(base_url, wait_until="networkidle")
                    fpage.locator('.ds-nav[data-desk="editor"]').click()
                    fpage.locator("#root h1", has_text="团队甲·WorkBuddy接力").wait_for(timeout=5000)
                    post_control(port, nonce, {"failNextSave": True})
                    fpage.locator('.member .role', has_text="WorkBuddy 任务拆解").first.click()
                    fpage.locator('#dlg[open] [name="task"]').fill("保存失败测试修改")
                    fpage.locator('#dlg [data-apply="true"]').click()
                    fpage.locator('aside .state.warn', has_text="未保存").wait_for(timeout=5000)
                    toast_fail = fpage.locator("#msg").inner_text()
                    fpage.locator('#root [data-do="dispatch"]').click()
                    fpage.locator('#dlg[open] #saveGuard', has_text="未保存").wait_for(timeout=5000)
                    ok(
                        "E6_save_failure_prompt_and_guard",
                        "模拟保存拒绝" in toast_fail and "未保存" in fpage.locator("#dlg #saveGuard").inner_text()
                        and fpage.locator('#dlg [data-do="submitRun"]').is_disabled(),
                    )
                    ctx_fail.close()

                    # ===============================================================
                    # Part 4: Checkpoint Recovery UI State (Blocked recovery + Succeeded recovery)
                    # ===============================================================
                    # 4a. Seed interrupted Alpha job, recover with blocked gate outcome -> verify NOT misleading as succeeded
                    res_int1 = post_control(port, nonce, {"seedInterruptedTeamId": alpha_id, "seedTask": "断点中断且恢复后退回验证", "nextRecoverOutcome": "blocked"})
                    int1_id = res_int1["jobId"]
                    page2.locator('#desk [data-desk="refresh"]').first.click()
                    page2.locator(f'#deskHistory [data-desk="pick"][data-value="{int1_id}"]').wait_for(timeout=5000)
                    page2.locator(f'#deskHistory [data-desk="pick"][data-value="{int1_id}"]').click()
                    page2.locator('#deskContent .ds-banner .ds-tag', has_text="需核对").wait_for(timeout=5000)
                    int1_txt = page2.locator("#deskContent").inner_text()
                    ok("R1_interrupted_job_not_misleading_as_succeeded", "需核对" in int1_txt and "已完成" not in page2.locator("#deskContent .ds-banner").inner_text())

                    # Open full record modal -> see breakpoint recovery banner -> click recoverRelay
                    page2.locator('.ds-banner [data-desk="original"]').click()
                    page2.locator('#dlg[open] [data-do="recoverRelay"]').wait_for(timeout=5000)
                    ok("R2_recovery_banner_visible_in_modal", "自动接力在「Muse 云端交付」中断" in page2.locator("#dlg").inner_text())
                    page2.locator('#dlg [data-do="recoverRelay"]').click()
                    page2.locator('#dlg[open] .runhead .runlabel', has_text="受阻").wait_for(timeout=5000)
                    snap(page2, "c4-ux-recovery-modal-blocked.png", full_page=False)
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    page2.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)

                    # On deskContent, verify resumed blocked child job shows 复核退回, 沿用原件, 已关联原运行
                    page2.locator('#deskContent .ds-banner .ds-tag', has_text="复核退回").wait_for(timeout=5000)
                    child1_txt = page2.locator("#deskContent").inner_text()
                    ok(
                        "R3_resumed_blocked_child_shows_carried_and_parent_without_misleading",
                        "复核退回" in child1_txt and "沿用原件" in child1_txt and "查看原运行" in child1_txt and "已完成" not in page2.locator("#deskContent .ds-banner").inner_text(),
                        child1_txt[:400],
                    )
                    snap(page2, "c4-ux-recovery-home-blocked.png", full_page=False)

                    # 4b. Seed interrupted Beta job, recover with succeeded outcome -> verify parent<->child link
                    res_int2 = post_control(port, nonce, {"seedInterruptedTeamId": beta_id, "seedTask": "断点中断并成功恢复验证", "nextRecoverOutcome": "succeeded"})
                    int2_id = res_int2["jobId"]
                    page2.locator('#desk [data-desk="refresh"]').first.click()
                    page2.locator(f'#deskHistory [data-desk="pick"][data-value="{int2_id}"]').wait_for(timeout=5000)
                    page2.locator(f'#deskHistory [data-desk="pick"][data-value="{int2_id}"]').click()
                    page2.locator('#deskContent .ds-banner .ds-tag', has_text="需核对").wait_for(timeout=5000)
                    page2.locator('.ds-banner [data-desk="original"]').click()
                    page2.locator('#dlg[open] [data-do="recoverRelay"]').wait_for(timeout=5000)
                    page2.locator('#dlg [data-do="recoverRelay"]').click()
                    page2.locator('#dlg[open] .runhead .runlabel', has_text="已完成").wait_for(timeout=5000)
                    page2.locator('#dlg [data-do="cancel"]').first.click()
                    page2.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)

                    page2.locator('#deskContent .ds-diagnostic', has_text="查看原运行").wait_for(timeout=5000)
                    child2_txt = page2.locator("#deskContent").inner_text()
                    ok(
                        "R4_resumed_succeeded_child_shows_carried_and_parent_link",
                        "沿用原件" in child2_txt and f"已关联原运行 {int2_id[:8]}" in child2_txt,
                        child2_txt[:400],
                    )
                    snap(page2, "c4-ux-recovery-home-succeeded.png", full_page=False)
                    # Click 查看原运行 -> parent shows 查看接续任务
                    page2.locator('#deskContent .ds-diagnostic', has_text="查看原运行").click()
                    page2.locator('#deskContent .ds-diagnostic', has_text="查看接续任务").wait_for(timeout=5000)
                    ok("R5_parent_shows_continuation_link", "已复用 2 份原件" in page2.locator("#deskContent").inner_text())

                    # ===============================================================
                    # Part 5: 4-Viewport Responsive Checks (1440x900, 1280x720, 1024x768, 390x844)
                    # ===============================================================
                    viewports = [
                        ("1440x900", 1440, 900),
                        ("1280x720", 1280, 720),
                        ("1024x768", 1024, 768),
                        ("390x844", 390, 844),
                    ]
                    ctx2.close()

                    for label, vw, vh in viewports:
                        vctx = browser.new_context(viewport={"width": vw, "height": vh}, device_scale_factor=1)
                        vpage = vctx.new_page()
                        vpage.on("console", on_console)
                        vpage.on("pageerror", lambda e: page_errors.append(str(e)))
                        vpage.goto(base_url, wait_until="networkidle")
                        vpage.locator('#deskContent h1').wait_for(timeout=8000)

                        # 5a. Run Console overview responsiveness
                        home_ov = vpage.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 2")
                        new_btn = check_button_clickable(vpage, '#desk [data-do="dispatch"]')
                        ok(f"V_{label}_home_no_overflow", not home_ov, f"scrollWidth overflow at {label}")
                        ok(f"V_{label}_home_dispatch_reachable", new_btn["exists"] and new_btn["inViewport"] and new_btn["unobstructed"], str(new_btn))
                        snap(vpage, f"c4-ux-{label}-home.png", full_page=False)

                        # 5b. Team Editor responsiveness
                        vpage.locator('.ds-nav[data-desk="editor"]').click()
                        vpage.locator('#root h1').wait_for(timeout=5000)
                        ed_ov = vpage.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 2")
                        ed_btn = check_button_clickable(vpage, '#root [data-do="dispatch"]')
                        ok(f"V_{label}_editor_no_overflow", not ed_ov)
                        ok(f"V_{label}_editor_dispatch_reachable", ed_btn["exists"] and ed_btn["inViewport"] and ed_btn["unobstructed"], str(ed_btn))
                        if label in ("1440x900", "390x844"):
                            snap(vpage, f"c4-ux-{label}-editor.png", full_page=False)

                        # 5c. Tallest Role Form (Muse 1 with artifactSpec) responsiveness & footer reachability
                        vpage.locator('.member .role', has_text="Muse 1 云端交付").first.click()
                        vpage.locator('#dlg[open] .specOpts').wait_for(timeout=5000)
                        role_lay = check_dialog_layout(vpage, ['[data-apply="true"]', '[data-do="cancel"]'])
                        ok(
                            f"V_{label}_role_dialog_responsive",
                            not role_lay["pageOv"]
                            and not role_lay["formOv"]
                            and role_lay["buttons"]['[data-apply="true"]']["inViewport"]
                            and role_lay["buttons"]['[data-apply="true"]']["unobstructed"]
                            and role_lay["buttons"]['[data-do="cancel"]']["inViewport"]
                            and role_lay["buttons"]['[data-do="cancel"]']["unobstructed"],
                            str(role_lay),
                        )
                        if label in ("1280x720", "390x844"):
                            snap(vpage, f"c4-ux-{label}-role.png", full_page=False)
                        vpage.locator('#dlg [data-do="cancel"]').first.click()
                        vpage.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)

                        # 5d. Dispatch Modal responsiveness & footer reachability
                        vpage.locator('#root [data-do="dispatch"]').click()
                        vpage.locator('#dlg[open] #specSummary', has_text="已读取本机保存版本").wait_for(timeout=5000)
                        disp_lay = check_dialog_layout(vpage, ['[data-do="submitRun"]', '[data-do="cancel"]'])
                        ok(
                            f"V_{label}_dispatch_dialog_responsive",
                            not disp_lay["pageOv"]
                            and not disp_lay["formOv"]
                            and disp_lay["buttons"]['[data-do="submitRun"]']["inViewport"]
                            and disp_lay["buttons"]['[data-do="submitRun"]']["unobstructed"]
                            and disp_lay["buttons"]['[data-do="cancel"]']["inViewport"]
                            and disp_lay["buttons"]['[data-do="cancel"]']["unobstructed"],
                            str(disp_lay),
                        )
                        snap(vpage, f"c4-ux-{label}-dispatch.png", full_page=False)
                        vpage.locator('#dlg [data-do="cancel"]').first.click()
                        vpage.locator("#dlg[open]").wait_for(state="hidden", timeout=4000)

                        vctx.close()
                finally:
                    browser.close()
        finally:
            host_proc.terminate()
            try:
                host_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                host_proc.kill()

    ok("G1_zero_console_errors", len(console_errors) == 0, str(console_errors))
    ok("G2_zero_page_errors", len(page_errors) == 0, str(page_errors))

    report = {
        "completedAt": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M +08:00"),
        "script": "tests/c4-ux-e2e.py",
        "passed": len(checks),
        "total": len(checks),
        "external": 0,
        "offlineIsolated": True,
        "consoleErrors": console_errors,
        "pageErrors": page_errors,
        "viewports": ["1440x900", "1280x720", "1024x768", "390x844"],
        "checks": checks,
        "screenshots": screenshots,
    }
    (EVIDENCE_DIR / "c4-ux-e2e.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"PASS {len(checks)}/{len(checks)} c4-ux-e2e checks (4 viewports, dual-team, errors & recovery, external=0, consoleErrors=0)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
