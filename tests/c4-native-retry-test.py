"""Independent verification of bounded retry cleanup in build-desktop.py (WebViewScratch)."""
import argparse
import json
import os
import pathlib
import runpy
import tempfile
from unittest.mock import patch

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
LANE_ROOT = SRC_ROOT.parent
EVIDENCE_DIR = LANE_ROOT / "evidence"


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify WebViewScratch bounded retry cleanup.")
    parser.add_argument("--out", default=str(EVIDENCE_DIR / "c4-native-retry.json"))
    args = parser.parse_args()

    mod = runpy.run_path(str(SRC_ROOT / "build-desktop.py"))
    scratch_cls = mod["WebViewScratch"]
    parent = pathlib.Path(tempfile.gettempdir()).resolve()
    assert parent == pathlib.Path(os.environ["TEMP"]).resolve(), f"TEMP mismatch: {parent}"

    original_cleanup = tempfile.TemporaryDirectory.cleanup
    results = []

    def run_probe(name: str, winerrors: list[int], expected_attempts: int, expect_remaining: bool, expected_delays: list[float]):
        obj = scratch_cls(prefix="ts-c4-retry-")
        path = pathlib.Path(obj.name).resolve()
        assert path.parent == parent, f"Unexpected parent {path.parent} != {parent}"
        (path / "canary.txt").write_bytes(b"c4-retry-canary")
        attempts = []

        def fake_cleanup(self):
            assert self is obj
            attempts.append(len(attempts) + 1)
            idx = len(attempts) - 1
            if idx < len(winerrors):
                err = PermissionError(f"synthetic winerror {winerrors[idx]}")
                err.winerror = winerrors[idx]
                raise err
            return original_cleanup(self)

        observed_err = None
        try:
            with patch.object(tempfile.TemporaryDirectory, "cleanup", fake_cleanup), patch("time.sleep") as sleep_mock:
                try:
                    obj.cleanup()
                except PermissionError as exc:
                    observed_err = getattr(exc, "winerror", None)
                actual_delays = [call.args[0] for call in sleep_mock.call_args_list]
            assert actual_delays == expected_delays, f"{name}: delays {actual_delays} != {expected_delays}"
            assert len(attempts) == expected_attempts, f"{name}: attempts {len(attempts)} != {expected_attempts}"
            assert path.exists() == expect_remaining, f"{name}: path.exists()={path.exists()} != {expect_remaining}"
            if expect_remaining:
                assert observed_err == winerrors[-1], f"{name}: err {observed_err} != {winerrors[-1]}"
                assert (path / "canary.txt").read_bytes() == b"c4-retry-canary"
            else:
                assert observed_err is None, f"{name}: unexpected err {observed_err}"
            results.append({
                "mode": name,
                "injectedWinErrors": winerrors,
                "attempts": len(attempts),
                "delays": actual_delays,
                "totalDelaySeconds": round(sum(actual_delays), 4),
                "reportedWinError": observed_err,
                "dirRemainingBeforeFinalCleanup": expect_remaining,
                "passed": True,
            })
        finally:
            if path.exists():
                original_cleanup(obj)
            assert not path.exists(), f"{name}: failed to clean up {path}"

    # 1. Normal (no lock)
    run_probe("normal_no_lock", [], 1, False, [])
    # 2. Transient WinError 32 (sharing violation) recovers
    run_probe("transient_winerror_32_single", [32], 2, False, [0.1])
    # 3. Transient WinError 33 (lock violation) recovers
    run_probe("transient_winerror_33_single", [33], 2, False, [0.1])
    # 4. Multi-retry mixed 32/33 recovers on 6th (last) attempt
    run_probe("transient_mixed_32_33_max_recover", [32, 33, 32, 33, 32], 6, False, [0.1, 0.25, 0.5, 1, 2])
    # 5. Persistent WinError 32 fails truthfully after bounded retries
    run_probe("persistent_winerror_32_fails", [32] * 6, 6, True, [0.1, 0.25, 0.5, 1, 2])
    # 6. Persistent WinError 33 fails truthfully after bounded retries
    run_probe("persistent_winerror_33_fails", [33] * 6, 6, True, [0.1, 0.25, 0.5, 1, 2])
    # 7. WinError 5 (Access Denied) is NOT retried and fails immediately
    run_probe("winerror_5_access_denied_no_retry", [5], 1, True, [])

    # 8. Test body error is preserved and never re-executed
    body_runs = 0
    captured_exc = None
    body_path = None
    try:
        with scratch_cls(prefix="ts-c4-body-err-") as td:
            body_path = pathlib.Path(td).resolve()
            body_runs += 1
            raise RuntimeError("synthetic test body failure")
    except RuntimeError as exc:
        captured_exc = str(exc)
    assert body_runs == 1, f"Expected body_runs == 1, got {body_runs}"
    assert captured_exc == "synthetic test body failure", f"Unexpected exc: {captured_exc}"
    assert body_path is not None and not body_path.exists(), "Scratch dir not cleaned after body failure"
    results.append({
        "mode": "test_body_error_not_masked_or_replayed",
        "attempts": body_runs,
        "reportedError": captured_exc,
        "dirRemaining": body_path.exists(),
        "passed": True,
    })

    payload = {
        "script": "tests/c4-native-retry-test.py",
        "target": "build-desktop.py:WebViewScratch",
        "passed": len(results),
        "total": len(results),
        "allPassed": all(r["passed"] for r in results),
        "external": 0,
        "tests": results,
    }
    out_path = pathlib.Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"PASS {len(results)}/{len(results)} c4-native-retry tests (external=0)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
