"""Isolated negative & positive-control tests for c3-export.py inside sandbox/tmp."""
import argparse
import copy
import datetime
import json
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
LANE_ROOT = SRC_ROOT.parent
EVIDENCE_DIR = LANE_ROOT / "evidence"
SANDBOX_TMP = LANE_ROOT / "sandbox" / "tmp"
EXPORT_SCRIPT = HERE / "c3-export.py"


def load_base_evidence() -> dict:
    return {
        "team": json.loads((EVIDENCE_DIR / "saved-team.json").read_text(encoding="utf-8")),
        "spec": json.loads((EVIDENCE_DIR / "saved-spec.json").read_text(encoding="utf-8")),
        "request": json.loads((EVIDENCE_DIR / "relay-request.json").read_text(encoding="utf-8")),
        "log": json.loads((EVIDENCE_DIR / "c2-rpc-log.json").read_text(encoding="utf-8")),
    }


def run_export(case_dir: pathlib.Path, extra_args=None) -> subprocess.CompletedProcess:
    cmd = [
        sys.executable,
        "-I",
        "-B",
        "-X",
        "utf8",
        str(EXPORT_SCRIPT),
        "--team",
        str(case_dir / "saved-team.json"),
        "--spec",
        str(case_dir / "saved-spec.json"),
        "--request",
        str(case_dir / "relay-request.json"),
        "--log",
        str(case_dir / "c2-rpc-log.json"),
        "--out",
        str(case_dir / "team-with-revision.json"),
    ]
    if extra_args:
        cmd.extend(extra_args)
    return subprocess.run(cmd, cwd=str(SRC_ROOT), capture_output=True, text=True, encoding="utf-8")


def write_case_files(case_dir: pathlib.Path, bundle: dict, omit_log: bool = False) -> None:
    case_dir.mkdir(parents=True, exist_ok=True)
    (case_dir / "saved-team.json").write_text(json.dumps(bundle["team"], ensure_ascii=False, indent=2), encoding="utf-8")
    (case_dir / "saved-spec.json").write_text(json.dumps(bundle["spec"], ensure_ascii=False, indent=2), encoding="utf-8")
    (case_dir / "relay-request.json").write_text(json.dumps(bundle["request"], ensure_ascii=False, indent=2), encoding="utf-8")
    if not omit_log:
        (case_dir / "c2-rpc-log.json").write_text(json.dumps(bundle["log"], ensure_ascii=False, indent=2), encoding="utf-8")


def find_intercept_idx(log_rows: list) -> int:
    return next(i for i, r in enumerate(log_rows) if r.get("op") == "run_relay_teams" and r.get("intercepted") is True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run isolated negative tests for c3-export.py.")
    parser.add_argument("--out", default=str(EVIDENCE_DIR / "c3-export-test.json"))
    parser.add_argument("--no-write", action="store_true")
    args = parser.parse_args()

    SANDBOX_TMP.mkdir(parents=True, exist_ok=True)
    base = load_base_evidence()
    results = []

    with tempfile.TemporaryDirectory(prefix="ts-c3-export-test-", dir=str(SANDBOX_TMP)) as tmp:
        tmp_root = pathlib.Path(tmp).resolve()

        def test_negative(name: str, mutate_fn, expected_substr: str, omit_log: bool = False):
            bundle = copy.deepcopy(base)
            mutate_fn(bundle)
            cdir = tmp_root / name
            write_case_files(cdir, bundle, omit_log=omit_log)
            proc = run_export(cdir)
            out_exists = (cdir / "team-with-revision.json").exists()
            ok = proc.returncode != 0 and (expected_substr in proc.stderr) and not out_exists
            results.append({
                "name": name,
                "kind": "negative",
                "expectedRejected": True,
                "passed": ok,
                "exitCode": proc.returncode,
                "outputWritten": out_exists,
                "detail": proc.stderr.strip() or proc.stdout.strip(),
            })
            if not ok:
                raise AssertionError(f"Negative case {name} failed: rc={proc.returncode}, out_exists={out_exists}, stderr={proc.stderr!r}")

        # 1. Missing c2-rpc-log.json
        test_negative("missing_log", lambda b: None, "missing c2-rpc-log.json", omit_log=True)

        # 2. No intercepted run_relay_teams
        def mut_no_intercept(b):
            b["log"] = [r for r in b["log"] if r.get("op") != "run_relay_teams"]
        test_negative("no_intercepted_run", mut_no_intercept, "expected exactly 1 intercepted run_relay_teams, found 0")

        # 3. Duplicate intercepted run_relay_teams
        def mut_dup_intercept(b):
            idx = find_intercept_idx(b["log"])
            b["log"].insert(idx + 1, copy.deepcopy(b["log"][idx]))
        test_negative("duplicate_intercepted_run", mut_dup_intercept, "expected exactly 1 intercepted run_relay_teams, found 2")

        # 4. Unintercepted run_relay_teams present
        def mut_unintercepted(b):
            idx = find_intercept_idx(b["log"])
            extra = copy.deepcopy(b["log"][idx])
            extra["intercepted"] = False
            b["log"].insert(idx + 1, extra)
        test_negative("unintercepted_run_present", mut_unintercepted, "unintercepted run_relay_teams found")

        # 5. Missing load_studio before intercepted run_relay_teams
        def mut_no_pre_load(b):
            idx = find_intercept_idx(b["log"])
            b["log"] = [r for i, r in enumerate(b["log"]) if not (i < idx and r.get("op") == "load_studio")]
        test_negative("missing_pre_load_studio", mut_no_pre_load, "missing successful load_studio before intercepted run_relay_teams")

        # 6. Missing list_teams before intercepted run_relay_teams
        def mut_no_pre_list(b):
            idx = find_intercept_idx(b["log"])
            b["log"] = [r for i, r in enumerate(b["log"]) if not (i < idx and r.get("op") == "list_teams")]
        test_negative("missing_pre_list_teams", mut_no_pre_list, "missing successful list_teams before intercepted run_relay_teams")

        # 7. Readback revision mismatch (load_studio vs list_teams)
        def mut_rev_mismatch(b):
            idx = find_intercept_idx(b["log"])
            for i in range(idx - 1, -1, -1):
                if b["log"][i].get("op") == "list_teams" and not b["log"][i].get("simulatedError"):
                    b["log"][i]["responseSummary"]["revision"] += 1
                    break
        test_negative("readback_revision_mismatch", mut_rev_mismatch, "readback revision mismatch before run_relay_teams")

        # 8. Request revision drift (readback=2, request=3)
        def mut_req_rev_drift(b):
            idx = find_intercept_idx(b["log"])
            b["request"]["revision"] += 1
            b["log"][idx]["request"]["revision"] += 1
        test_negative("request_revision_drift", mut_req_rev_drift, "request revision drift")

        # 9. Request vs intercepted log mismatch
        def mut_req_log_mismatch(b):
            b["request"]["task"] = b["request"]["task"] + "（篡改）"
        test_negative("request_log_mismatch", mut_req_log_mismatch, "does not match intercepted run_relay_teams log request")

        # 10. Wrong team ID
        def mut_wrong_team(b):
            idx = find_intercept_idx(b["log"])
            b["request"]["teams"] = ["wrong-team-id"]
            b["log"][idx]["request"]["teams"] = ["wrong-team-id"]
        test_negative("wrong_team_id", mut_wrong_team, "team ID mismatch")

        # 11. Wrong spec (saved-spec != team Muse artifactSpec)
        def mut_wrong_spec(b):
            b["spec"]["durationMs"] = 12000
        test_negative("wrong_spec", mut_wrong_spec, "does not match saved-spec.json readback")

        # 12. Original team lost in pre-intercept readback
        def mut_orig_lost(b):
            idx = find_intercept_idx(b["log"])
            for i in range(idx):
                if b["log"][i].get("op") in ("load_studio", "list_teams") and "responseSummary" in b["log"][i]:
                    b["log"][i]["responseSummary"]["teamNames"] = [b["team"]["name"]]
        test_negative("original_team_lost", mut_orig_lost, "original team missing or not preserved")

        # 13. Antigravity node substituted for Gemini X
        def mut_agy_node(b):
            idx = find_intercept_idx(b["log"])
            b["team"]["stages"][1]["roles"][0]["node"] = "agy_acc1"
            b["request"]["routes"][0] = "agy_acc1/codebuddy/"
            b["log"][idx]["request"]["routes"][0] = "agy_acc1/codebuddy/"
        test_negative("antigravity_node_rejected", mut_agy_node, "Antigravity node cannot be confused")

        # 14. Gemini Y + WorkBuddy route violation
        def mut_gemini_y_wb(b):
            idx = find_intercept_idx(b["log"])
            b["team"]["stages"][1]["roles"][0]["node"] = "gemini_web3"
            b["request"]["routes"][0] = "gemini_web3/codebuddy/"
            b["log"][idx]["request"]["routes"][0] = "gemini_web3/codebuddy/"
        test_negative("gemini_y_workbuddy_rejected", mut_gemini_y_wb, "stage 2 must be Gemini X")

        # 15. Reject reading fixed inputs/ directory
        inputs_dir = LANE_ROOT / "inputs"
        if inputs_dir.exists():
            cdir = tmp_root / "inputs_sample_rejected"
            write_case_files(cdir, base)
            cmd = [
                sys.executable, "-I", "-B", "-X", "utf8", str(EXPORT_SCRIPT),
                "--team", str(inputs_dir / "saved-team.json") if (inputs_dir / "saved-team.json").exists() else str(cdir / "saved-team.json"),
                "--spec", str(inputs_dir / "saved-spec.json") if (inputs_dir / "saved-spec.json").exists() else str(cdir / "saved-spec.json"),
                "--request", str(cdir / "relay-request.json"),
                "--log", str(cdir / "c2-rpc-log.json"),
                "--out", str(cdir / "team-with-revision.json"),
            ]
            # Use any existing file in inputs_dir to verify path rejection
            any_input = next((p for p in inputs_dir.iterdir() if p.is_file()), None)
            if any_input is not None:
                cmd[cmd.index("--team") + 1] = str(any_input)
                proc = subprocess.run(cmd, cwd=str(SRC_ROOT), capture_output=True, text=True, encoding="utf-8")
                ok = proc.returncode != 0 and ("fixed inputs sample forbidden" in proc.stderr)
                results.append({
                    "name": "reject_fixed_inputs_path",
                    "kind": "negative",
                    "expectedRejected": True,
                    "passed": ok,
                    "exitCode": proc.returncode,
                    "outputWritten": (cdir / "team-with-revision.json").exists(),
                    "detail": proc.stderr.strip(),
                })
                if not ok:
                    raise AssertionError(f"inputs rejection failed: rc={proc.returncode}, stderr={proc.stderr!r}")

        # Count all attempts, even if a duplicate was marked as a simulated failure.
        def extra_attempt(bundle, **fields):
            duplicate = copy.deepcopy(bundle["log"][find_intercept_idx(bundle["log"])])
            duplicate.update(fields)
            bundle["log"].append(duplicate)

        test_negative("failed_second_attempt", lambda b: extra_attempt(b, simulatedError=True),
                      "expected exactly 1 intercepted run_relay_teams, found 2")
        test_negative("nonboolean_interception", lambda b: extra_attempt(b, intercepted="true"),
                      "unintercepted run_relay_teams found")
        test_negative("failed_only_attempt", lambda b: b["log"][find_intercept_idx(b["log"])].update(simulatedError=True),
                      "intercepted run_relay_teams did not succeed")

        def wrong_revision_type(bundle):
            fake_rev = float(bundle["request"]["revision"])
            bundle["request"]["revision"] = fake_rev
            bundle["log"][find_intercept_idx(bundle["log"])]["request"]["revision"] = fake_rev

        test_negative("float_revision", wrong_revision_type, "request revision drift")
        for option, file in [("--out", "saved-spec.json"), ("--summary-out", "saved-team.json"),
                             ("--summary-out", "team-with-revision.json")]:
            name = option[2:] + "_collision_" + file
            cdir = tmp_root / name
            write_case_files(cdir, base)
            before = {f.name: f.read_bytes() for f in cdir.iterdir()}
            proc = run_export(cdir, [option, str(cdir / file)])
            after = {f.name: f.read_bytes() for f in cdir.iterdir()}
            ok = proc.returncode == 2 and "protected output target" in proc.stderr and before == after
            results.append(dict(name=name, kind="negative", expectedRejected=True, passed=ok, exitCode=proc.returncode))
            if not ok:
                raise AssertionError(f"collision check failed: {name} {proc.stderr!r}")

        # 16. Positive control: non-2 revision (revision=5) extracted dynamically from pre-intercept readback, ignoring post-intercept rev=7
        pos_bundle = copy.deepcopy(base)
        idx = find_intercept_idx(pos_bundle["log"])
        for i in range(idx - 1, -1, -1):
            if pos_bundle["log"][i].get("op") in ("load_studio", "list_teams") and "responseSummary" in pos_bundle["log"][i]:
                pos_bundle["log"][i]["responseSummary"]["revision"] = 5
                # update the latest load_studio and latest list_teams before intercept
        # Ensure specifically the last load_studio and last list_teams before intercept have rev=5
        for op_name in ("load_studio", "list_teams"):
            for i in range(idx - 1, -1, -1):
                if pos_bundle["log"][i].get("op") == op_name and not pos_bundle["log"][i].get("simulatedError"):
                    pos_bundle["log"][i]["responseSummary"]["revision"] = 5
                    break
        pos_bundle["request"]["revision"] = 5
        pos_bundle["log"][idx]["request"]["revision"] = 5
        cdir_pos = tmp_root / "positive_dynamic_rev5"
        write_case_files(cdir_pos, pos_bundle)
        proc_pos = run_export(cdir_pos)
        exported_pos = json.loads((cdir_pos / "team-with-revision.json").read_text(encoding="utf-8"))
        pos_ok = proc_pos.returncode == 0 and exported_pos.get("revision") == 5 and exported_pos.get("team") == pos_bundle["team"]
        results.append({
            "name": "positive_dynamic_non2_revision",
            "kind": "positive_control",
            "expectedRejected": False,
            "passed": pos_ok,
            "exitCode": proc_pos.returncode,
            "extractedRevision": exported_pos.get("revision"),
        })
        if not pos_ok:
            raise AssertionError(f"Positive control failed: rc={proc_pos.returncode}, exported_rev={exported_pos.get('revision')}")

    report = {
        "completedAt": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S UTC+8"),
        "sandboxDir": str(SANDBOX_TMP),
        "total": len(results),
        "passed": sum(1 for r in results if r["passed"]),
        "negativeCases": sum(1 for r in results if r["kind"] == "negative"),
        "negativeRejected": sum(1 for r in results if r["kind"] == "negative" and r["passed"]),
        "positiveControls": sum(1 for r in results if r["kind"] == "positive_control" and r["passed"]),
        "external": 0,
        "cases": results,
    }
    if not args.no_write:
        out_p = pathlib.Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"PASS {report['passed']}/{report['total']} c3-export tests (negativeRejected={report['negativeRejected']}/{report['negativeCases']}, external=0)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
