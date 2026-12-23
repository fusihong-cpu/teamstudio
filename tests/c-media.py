"""C-lane acceptance script: isolated real FFmpeg media decoding (C1) and UI verification (C2)."""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile

import imageio_ffmpeg
from PIL import Image, ImageDraw

HERE = pathlib.Path(__file__).resolve().parent
SRC_ROOT = HERE.parent
C_ROOT = SRC_ROOT.parent
EVIDENCE_DIR = SRC_ROOT / "evidence"
EXPECTED_FFMPEG_NAME = "ffmpeg-win-x86_64-v9.0.2.exe"
EXPECTED_FFMPEG_SHA256 = "3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec"


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def run_checked(cmd, env=None, label="cmd"):
    res = subprocess.run(cmd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace",
                         timeout=150, stdin=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
    if res.returncode != 0:
        raise RuntimeError(
            f"{label} failed (exit {res.returncode}): {' '.join(map(str, cmd))}\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
        )
    return res


def isolated_env(iso_root: pathlib.Path) -> dict:
    env = os.environ.copy()
    root_str = str(iso_root)
    for k in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "STUDIO_STORAGE_ROOT"):
        env[k] = root_str
    return env


def verify_and_stage_ffmpeg(iso_root: pathlib.Path) -> dict:
    exe = imageio_ffmpeg.get_ffmpeg_exe()
    exe_path = pathlib.Path(exe)
    if exe_path.name != EXPECTED_FFMPEG_NAME:
        raise RuntimeError(f"FFmpeg basename mismatch: {exe_path.name} != {EXPECTED_FFMPEG_NAME}")
    actual_sha = sha256_file(exe_path)
    if actual_sha != EXPECTED_FFMPEG_SHA256:
        raise RuntimeError(f"FFmpeg SHA-256 mismatch: {actual_sha} != {EXPECTED_FFMPEG_SHA256}")
    ver = run_checked([exe, "-version"], label="ffmpeg -version")
    first_line = (ver.stdout or ver.stderr).splitlines()[0]
    cfg_dir = iso_root / "TeamStudioLocal"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    cfg_file = cfg_dir / "media-runtime.json"
    cfg_file.write_text(json.dumps({"exe": str(exe_path)}, ensure_ascii=False), encoding="utf-8")
    return {
        "exeBasename": exe_path.name,
        "sha256": actual_sha,
        "version": first_line,
    }


def generate_samples(exe: str, samples_dir: pathlib.Path) -> dict:
    samples_dir.mkdir(parents=True, exist_ok=True)

    sine_wav = samples_dir / "sine.wav"
    sine_mp3 = samples_dir / "sine.mp3"
    color_mp4 = samples_dir / "color.mp4"
    color_mov = samples_dir / "color.mov"
    audio_only_mp4 = samples_dir / "audio_only.mp4"

    run_checked(
        [exe, "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=1.2", "-c:a", "pcm_s16le", str(sine_wav)],
        label="synth sine.wav",
    )
    run_checked(
        [exe, "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=1.2", "-c:a", "libmp3lame", "-b:a", "128k", str(sine_mp3)],
        label="synth sine.mp3",
    )
    run_checked(
        [
            exe, "-y",
            "-f", "lavfi", "-i", "color=c=0x176656:s=320x240:d=1.0:r=24",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=1.0",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            str(color_mp4),
        ],
        label="synth color.mp4",
    )
    run_checked(
        [
            exe, "-y",
            "-f", "lavfi", "-i", "color=c=0xaa4b2e:s=320x240:d=1.0:r=24",
            "-f", "lavfi", "-i", "sine=frequency=523:sample_rate=44100:duration=1.0",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            str(color_mov),
        ],
        label="synth color.mov",
    )
    run_checked(
        [exe, "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=1.0", "-vn", "-c:a", "aac", str(audio_only_mp4)],
        label="synth audio_only.mp4",
    )

    img = Image.new("RGB", (240, 160), (251, 250, 246))
    draw = ImageDraw.Draw(img)
    draw.rectangle((16, 16, 224, 144), fill=(23, 102, 86), outline=(170, 75, 46), width=4)
    draw.ellipse((88, 48, 152, 112), fill=(236, 202, 134))
    card_png = samples_dir / "card.png"
    card_jpg = samples_dir / "card.jpg"
    card_webp = samples_dir / "card.webp"
    img.save(card_png, format="PNG")
    img.save(card_jpg, format="JPEG", quality=90)
    img.save(card_webp, format="WEBP", quality=90)

    page_html = samples_dir / "page.html"
    page_html.write_text(
        "<!DOCTYPE html>\n<html lang=\"zh-Hans\">\n<head><meta charset=\"utf-8\"><title>C1 Stitch</title></head>\n"
        "<body><main><h1>Synthetic UI</h1></main><script>globalThis.__c1_html_exec=true;</script></body>\n</html>\n",
        encoding="utf-8",
    )
    bad_html = samples_dir / "bad.html"
    bad_html.write_text("<html><body><main><p>incomplete html structure missing closing root</p></main></body>", encoding="utf-8")

    # Truncated files keeping valid headers/magic bytes
    mp4_bytes = color_mp4.read_bytes()
    (samples_dir / "truncated.mp4").write_bytes(mp4_bytes[: max(64, len(mp4_bytes) // 3)])
    png_bytes = card_png.read_bytes()
    (samples_dir / "truncated.png").write_bytes(png_bytes[: max(48, len(png_bytes) // 3)])
    wav_bytes = sine_wav.read_bytes()
    (samples_dir / "truncated.wav").write_bytes(wav_bytes[: max(64, len(wav_bytes) // 3)])

    return {
        p.name: {"bytes": p.stat().st_size, "sha256": sha256_file(p)}
        for p in sorted(samples_dir.iterdir())
        if p.is_file()
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--c1-only", action="store_true", help="Run C1 real media decoding verification only")
    arg = parser.parse_args()

    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    c1_out = EVIDENCE_DIR / "c-media-c1-tmp.json"
    final_out = EVIDENCE_DIR / "c-media.json"

    with tempfile.TemporaryDirectory(prefix="ts-c-media-") as tmp:
        iso_root = pathlib.Path(tmp).resolve()
        samples_dir = iso_root / "samples"
        env = isolated_env(iso_root)

        ff_meta = verify_and_stage_ffmpeg(iso_root)
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        sample_inventory = generate_samples(exe, samples_dir)

        harness = HERE / "c-media-harness.cjs"
        res_c1 = run_checked(
            ["node", str(harness), "--root", str(iso_root), "--samples", str(samples_dir), "--out", str(c1_out)],
            env=env,
            label="c-media-harness.cjs",
        )
        print(res_c1.stdout.strip())
        c1_data = json.loads(c1_out.read_text(encoding="utf-8"))
        c1_out.unlink(missing_ok=True)

        ui_summary = None
        build_verify_out = None
        if not arg.c1_only:
            bv = run_checked(
                ["node", str(SRC_ROOT / "build-view.cjs"), "--verify"],
                env=env,
                label="build-view.cjs --verify",
            )
            build_verify_out = bv.stdout.strip()
            print(build_verify_out)

            ui_env = os.environ.copy()
            ui_env["STUDIO_STORAGE_ROOT"] = str(iso_root)
            ui_script = HERE / "c-ui-verify.py"
            res_ui = run_checked(
                [sys.executable, "-I", "-B", "-X", "utf8", str(ui_script)],
                env=ui_env,
                label="c-ui-verify.py",
            )
            print(res_ui.stdout.strip())
            ui_json_path = EVIDENCE_DIR / "c-ui.json"
            ui_summary = json.loads(ui_json_path.read_text(encoding="utf-8"))

        now_str = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M +08:00")
        summary = {
            "completedAt": now_str,
            "mode": "c1-only" if arg.c1_only else "c1+c2",
            "offlineIsolated": True,
            "external": 0,
            "ffmpeg": ff_meta,
            "samples": sample_inventory,
            "c1": c1_data,
            **({"buildVerify": build_verify_out} if build_verify_out else {}),
            **({"c2Ui": ui_summary} if ui_summary else {}),
        }
        final_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"PASS c-media.py ({summary['mode']}): c1={c1_data['passed']} checks" + (f", c2={ui_summary['passed']} checks" if ui_summary else ""))


if __name__ == "__main__":
    main()
