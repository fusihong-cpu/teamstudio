"""Extract and verify C3 relay order from current round UI evidence without hardcoding or using fixed inputs."""
import argparse
import hashlib
import json
import pathlib
import re
import stat
import sys

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
LANE_ROOT = SRC_ROOT.parent
DEFAULT_EVIDENCE = LANE_ROOT / "evidence"

UUID_RE = re.compile(r"^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$")
MODEL_RE = re.compile(r"^[a-z0-9][a-z0-9_.:-]{0,115}$", re.I)
SAFE_FILENAME_RE = re.compile(r"^[a-zA-Z0-9_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff._-]{0,120}$")
RESERVED_NAME_RE = re.compile(r"^(?:nul|aux|con|prn|lpt\d|com\d)(?:\.|$)", re.I)
AGY_NODE_RE = re.compile(r"^(?:antigravity|agy_acc[123]|agydesk[123])$", re.I)


def fail(reason: str) -> None:
    raise ValueError(reason)


def is_reparse_point(path: pathlib.Path) -> bool:
    try:
        st = path.lstat()
        return bool(st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    except OSError:
        return False


def ensure_safe_input(path: pathlib.Path, label: str) -> pathlib.Path:
    if not path.exists():
        fail(f"missing {label}: {path}")
    if is_reparse_point(path):
        fail(f"reparse point forbidden for {label}: {path}")
    resolved = path.resolve(strict=True)
    if not resolved.is_file():
        fail(f"{label} is not a regular file: {resolved}")
    if resolved.stat().st_nlink != 1:
        fail(f"hardlink forbidden for {label}: {resolved}")
    parts_lower = [part.lower() for part in resolved.parts]
    if "inputs" in parts_lower:
        fail(f"fixed inputs sample forbidden for {label}: {resolved}")
    return resolved


def load_json(path: pathlib.Path, label: str):
    resolved = ensure_safe_input(path, label)
    raw = resolved.read_bytes()
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        fail(f"invalid utf-8/json in {label}: {exc}")
    return data, hashlib.sha256(raw).hexdigest(), resolved


def account_group(node_id: str) -> str:
    k = str(node_id or "").lower()
    if k in ("codex_main", "codex_acc1"):
        return "codex"
    if re.fullmatch(r"(?:agy_acc|agydesk)[123]", k):
        return "agy"
    return k


def is_valid_int(val, max_val: int = 1000) -> bool:
    return isinstance(val, int) and not isinstance(val, bool) and 1 <= val <= max_val


def validate_spec(spec: dict) -> None:
    if not isinstance(spec, dict):
        fail("saved-spec must be an object")
    if spec.get("required") is not True:
        fail("saved-spec must have required=true")
    fn = spec.get("filename")
    if not isinstance(fn, str) or not SAFE_FILENAME_RE.fullmatch(fn) or RESERVED_NAME_RE.match(fn):
        fail(f"invalid artifactSpec filename: {fn!r}")
    if spec.get("format") != "tsv":
        fail(f"saved-spec format must be tsv, got {spec.get('format')!r}")
    for key, max_v in (("rows", 1000), ("columns", 100), ("durationMs", 3600000)):
        if not is_valid_int(spec.get(key), max_v):
            fail(f"invalid artifactSpec {key}: {spec.get(key)!r}")
    if spec.get("columns", 0) < 3:
        fail("artifactSpec columns must be >= 3")
    cuts = spec.get("cutPointsMs")
    if not isinstance(cuts, list) or len(cuts) != spec["rows"] - 1:
        fail("artifactSpec cutPointsMs length must equal rows - 1")
    prev = 0
    for c in cuts:
        if not is_valid_int(c, spec["durationMs"] - 1) or c <= prev:
            fail(f"invalid or non-increasing cutPointMs: {c!r}")
        prev = c


def output_check(path: pathlib.Path, protected) -> None:
    if is_reparse_point(path) or path.resolve() in protected:
        fail(f"protected output target: {path}")
    if path.exists() and (not path.is_file() or path.stat().st_nlink != 1):
        fail(f"not a single regular output file: {path}")


def save_evidence(path: pathlib.Path, payload: bytes) -> None:
    # Repeating the same export is harmless. Never truncate a different artifact.
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with path.open("xb") as stream:
            stream.write(payload)
    except FileExistsError:
        output_check(path, set())
        if path.stat().st_size != len(payload) or path.read_bytes() != payload:
            fail(f"output exists with different content: {path}")


def validate_and_extract(
    team_path: pathlib.Path,
    spec_path: pathlib.Path,
    req_path: pathlib.Path,
    log_path: pathlib.Path,
    out_path: pathlib.Path,
    dry_run: bool = False,
) -> dict:
    team, team_sha, team_resolved = load_json(team_path, "saved-team.json")
    spec, spec_sha, spec_resolved = load_json(spec_path, "saved-spec.json")
    req, req_sha, req_resolved = load_json(req_path, "relay-request.json")
    log_rows, log_sha, log_resolved = load_json(log_path, "c2-rpc-log.json")

    if not isinstance(team, dict) or not isinstance(req, dict) or not isinstance(log_rows, list):
        fail("unexpected top-level json type")
    if not log_rows:
        fail("c2-rpc-log.json is empty")

    # 1. Locate the unique intercepted run_relay_teams and ensure zero unintercepted runs
    unintercepted = [
        i for i, r in enumerate(log_rows)
        if isinstance(r, dict) and r.get("op") == "run_relay_teams" and r.get("intercepted") is not True
    ]
    if unintercepted:
        fail(f"unintercepted run_relay_teams found at index {unintercepted}")

    intercepted_indices = [
        i for i, r in enumerate(log_rows)
        if isinstance(r, dict)
        and r.get("op") == "run_relay_teams"
        and r.get("intercepted") is True
    ]
    if len(intercepted_indices) != 1:
        fail(f"expected exactly 1 intercepted run_relay_teams, found {len(intercepted_indices)}")
    intercept_idx = intercepted_indices[0]
    intercept_row = log_rows[intercept_idx]
    if intercept_row.get("simulatedError", False) is not False:
        fail("intercepted run_relay_teams did not succeed")

    resp_text = str(intercept_row.get("responseText") or "")
    if "隔离测试已截停" not in resp_text or "未转发至真实执行器" not in resp_text:
        fail(f"unexpected interception responseText: {resp_text!r}")

    # 2. Strictly use successful load_studio & list_teams BEFORE the intercepted run_relay_teams
    pre_rows = log_rows[:intercept_idx]
    valid_loads = [
        r for r in pre_rows
        if isinstance(r, dict)
        and r.get("op") == "load_studio"
        and not r.get("simulatedError")
        and isinstance(r.get("responseSummary"), dict)
    ]
    valid_lists = [
        r for r in pre_rows
        if isinstance(r, dict)
        and r.get("op") == "list_teams"
        and not r.get("simulatedError")
        and isinstance(r.get("responseSummary"), dict)
    ]
    if not valid_loads:
        fail("missing successful load_studio before intercepted run_relay_teams")
    if not valid_lists:
        fail("missing successful list_teams before intercepted run_relay_teams")

    latest_load = valid_loads[-1]["responseSummary"]
    latest_list = valid_lists[-1]["responseSummary"]
    load_rev = latest_load.get("revision")
    list_rev = latest_list.get("revision")
    if not is_valid_int(load_rev) or not is_valid_int(list_rev):
        fail(f"invalid readback revisions: load={load_rev!r}, list={list_rev!r}")
    if load_rev != list_rev:
        fail(f"readback revision mismatch before run_relay_teams: load_studio={load_rev}, list_teams={list_rev}")
    readback_rev = load_rev

    # 3. Verify original team preserved & saved team present in both pre-intercept readbacks
    load_names = latest_load.get("teamNames")
    list_names = latest_list.get("teamNames")
    if not isinstance(load_names, list) or not isinstance(list_names, list):
        fail("responseSummary.teamNames must be lists")
    if load_names != list_names:
        fail(f"teamNames mismatch between load_studio {load_names} and list_teams {list_names}")
    team_name = team.get("name")
    if not isinstance(team_name, str) or not team_name.strip():
        fail("saved-team.json missing name")
    if team_name not in load_names:
        fail(f"saved team {team_name!r} not in readback teamNames {load_names}")
    if "原有纯文本队" not in load_names or len(load_names) < 2:
        fail(f"original team missing or not preserved in readback teamNames: {load_names}")

    # 4. Verify request content matches intercepted log and readback revision
    if sorted(req.keys()) != ["request", "revision", "routes", "task", "teams"]:
        fail(f"unexpected relay-request keys: {sorted(req.keys())}")
    if intercept_row.get("request") != req:
        fail("relay-request.json does not match intercepted run_relay_teams log request")
    if type(req.get("revision")) is not int or req["revision"] != readback_rev:
        fail(f"request revision drift: request={req.get('revision')!r}, readback={readback_rev!r}")

    team_id = team.get("id")
    if not isinstance(team_id, str) or not team_id.strip():
        fail("saved-team.json missing id")
    if req.get("teams") != [team_id]:
        fail(f"team ID mismatch: request.teams={req.get('teams')!r}, saved-team.id={team_id!r}")
    if not isinstance(req.get("request"), str) or not UUID_RE.fullmatch(req["request"]):
        fail(f"invalid request UUID: {req.get('request')!r}")
    if not isinstance(req.get("task"), str) or req["task"].strip() != req["task"] or not (1 <= len(req["task"]) <= 8000):
        fail("invalid request task")

    # 5. Validate 4-stage roles, Gemini X vs Antigravity independent node & route rules, and Muse spec readback
    stages = team.get("stages")
    if not isinstance(stages, list) or len(stages) != 4 or any(not isinstance(s, dict) or not isinstance(s.get("roles"), list) or len(s["roles"]) != 1 for s in stages):
        fail("saved-team must have exactly 4 stages with 1 role per stage")
    roles = [s["roles"][0] for s in stages]
    r0, r1, r2, r3 = roles

    if r0.get("node") != "codebuddy" or r0.get("gate") is True:
        fail(f"stage 1 role invalid: {r0!r}")

    # Gemini X + WorkBuddy director + Antigravity independence checks
    g_node = r1.get("node")
    g_model = r1.get("model")
    d_node = r1.get("dispatchNode") or "codex_main"
    d_model = r1.get("dispatchModel") or ""
    if AGY_NODE_RE.match(str(g_node or "")) or AGY_NODE_RE.match(str(d_node)):
        fail(f"Antigravity node cannot be confused with Gemini X or WorkBuddy director: node={g_node!r}, dispatchNode={d_node!r}")
    if g_node != "gemini_web2" or g_model != "gemini-ego" or r1.get("gate") is True:
        fail(f"stage 2 must be Gemini X (gemini_web2/gemini-ego, non-gate), got {r1!r}")
    if d_node not in ("codex_main", "codex_acc1", "codebuddy", "doubao"):
        fail(f"invalid director node for Gemini X: {d_node!r}")
    if d_node != "codebuddy":
        fail(f"expected WorkBuddy (codebuddy) director for Gemini X, got {d_node!r}")
    if not isinstance(d_model, str) or (d_model and not MODEL_RE.fullmatch(d_model)):
        fail(f"invalid dispatchModel: {d_model!r}")
    if account_group(g_node) in ("agy", "antigravity") or account_group(d_node) in ("agy", "antigravity"):
        fail("Gemini X and Antigravity account groups must stay isolated")

    # Muse 1 + post-save artifactSpec readback
    validate_spec(spec)
    if r2.get("node") != "muse_web1" or r2.get("model") != "muse-drive" or r2.get("gate") is True:
        fail(f"stage 3 must be Muse 1 (muse_web1/muse-drive, non-gate), got {r2!r}")
    if r2.get("artifactSpec") != spec:
        fail("Muse artifactSpec in saved-team.json does not match saved-spec.json readback")

    # Doubao independent gate
    if r3.get("node") != "doubao" or r3.get("gate") is not True:
        fail(f"stage 4 must be independent doubao gate, got {r3!r}")
    earlier_groups = {
        account_group(r0["node"]),
        account_group(g_node),
        account_group(d_node),
        account_group(r2["node"]),
    }
    if account_group(r3["node"]) in earlier_groups:
        fail("gate account group conflicts with earlier producers/directors")

    # Routes verification
    expected_routes = sorted([f"{g_node}/{d_node}/{d_model}", f"{r2['node']}/{r2['model']}"])
    actual_routes = req.get("routes")
    if actual_routes != expected_routes:
        fail(f"routes mismatch: actual={actual_routes!r}, expected={expected_routes!r}")
    if any(re.search(r"(?:antigravity|agy_acc|agydesk|gemini_web3/codebuddy)", str(rt), re.I) for rt in actual_routes):
        fail(f"forbidden Antigravity or Gemini Y+WorkBuddy route detected: {actual_routes!r}")

    output_obj = {"revision": readback_rev, "team": team}
    out_bytes = (json.dumps(output_obj, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    out_sha = hashlib.sha256(out_bytes).hexdigest()

    if not dry_run:
        output_check(out_path, {team_resolved, spec_resolved, req_resolved, log_resolved})
        save_evidence(out_path, out_bytes)

    return {
        "ok": True,
        "revision": readback_rev,
        "loadStudioRevision": load_rev,
        "listTeamsRevision": list_rev,
        "interceptLogIndex": intercept_idx,
        "preInterceptLoadCount": len(valid_loads),
        "preInterceptListCount": len(valid_lists),
        "teamId": team_id,
        "teamName": team_name,
        "preservedTeams": load_names,
        "requestId": req["request"],
        "routes": actual_routes,
        "geminiNode": g_node,
        "directorNode": d_node,
        "antigravityIndependent": True,
        "museSpec": spec,
        "gateNode": r3["node"],
        "inputs": {
            "savedTeamSha256": team_sha,
            "savedSpecSha256": spec_sha,
            "relayRequestSha256": req_sha,
            "rpcLogSha256": log_sha,
        },
        "outputPath": str(out_path) if not dry_run else None,
        "teamWithRevisionSha256": out_sha,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract verified team-with-revision.json from current-round UI evidence.")
    parser.add_argument("--team", default=str(DEFAULT_EVIDENCE / "saved-team.json"))
    parser.add_argument("--spec", default=str(DEFAULT_EVIDENCE / "saved-spec.json"))
    parser.add_argument("--request", default=str(DEFAULT_EVIDENCE / "relay-request.json"))
    parser.add_argument("--log", default=str(DEFAULT_EVIDENCE / "c2-rpc-log.json"))
    parser.add_argument("--out", default=str(DEFAULT_EVIDENCE / "team-with-revision.json"))
    parser.add_argument("--summary-out", default="")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    try:
        if args.summary_out:
            protected = {pathlib.Path(p).resolve() for p in (args.team, args.spec, args.request, args.log, args.out)}
            output_check(pathlib.Path(args.summary_out), protected)
        summary = validate_and_extract(
            pathlib.Path(args.team),
            pathlib.Path(args.spec),
            pathlib.Path(args.request),
            pathlib.Path(args.log),
            pathlib.Path(args.out),
            dry_run=args.dry_run,
        )
        if args.summary_out:
            data = (json.dumps(summary, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            save_evidence(pathlib.Path(args.summary_out), data)
    except (ValueError, OSError) as exc:
        print(f"REJECTED: {exc}", file=sys.stderr)
        return 2

    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
