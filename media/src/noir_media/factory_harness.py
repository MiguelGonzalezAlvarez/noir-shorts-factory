"""Independent Factory Review Evidence Harness (`noir-media factory-check`).

Designed for the Mastra AI Software Factory Review stage:
- Runs `ffprobe` technical spec checks (1080x1920, 30fps, H.264, 75-105s, audio, <=50MB)
- Runs `ffmpeg ebur128=peak=true` loudness & true-peak telemetry (-14 LUFS target, <= -1.0 dBTP)
- Verifies HyperFrames shot still clips (`output/clips/shot_01.png..shot_N.png`)
- Emits a structured JSON Review Evidence Report (`passed`, `checks`, `telemetry`,
  `findings`, `suggested_lessons`) consumed by the Factory Review Board & Learning Memory.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from typing import Any

from noir_media.compositor import verify_short_spec
from noir_media.render_sample import load_storyboard_from_json


def measure_audio_loudness(media_path: str | Path) -> dict[str, float | None]:
    """Run `ffmpeg -af ebur128=peak=true` and parse Integrated LUFS, LRA, and True Peak (dBFS)."""
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-i",
            str(media_path),
            "-af",
            "ebur128=peak=true",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
    )
    stderr = proc.stderr or ""

    # Parse the final Summary block emitted by ebur128
    summary_idx = stderr.rfind("Summary:")
    section = stderr[summary_idx:] if summary_idx != -1 else stderr

    def _extract(pattern: str) -> float | None:
        m = re.search(pattern, section)
        if not m:
            return None
        try:
            return round(float(m.group(1)), 2)
        except ValueError:
            return None

    return {
        "integrated_lufs": _extract(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS"),
        "loudness_range_lu": _extract(r"LRA:\s*(-?\d+(?:\.\d+)?)\s*LU"),
        "true_peak_dbfs": _extract(r"Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS"),
    }


def run_factory_check(
    video_path: str | Path,
    *,
    storyboard_path: str | Path | None = None,
    evidence_out: str | Path | None = None,
    clips_dir: str | Path | None = None,
    max_true_peak_dbfs: float = -1.0,
) -> dict[str, Any]:
    """Run full independent Review Evidence checks on a rendered short MP4."""
    vpath = Path(video_path)
    findings: list[dict[str, str]] = []
    suggested_lessons: list[str] = []

    if not vpath.is_file():
        report = {
            "harness": "noir-media:factory-check",
            "video": str(vpath),
            "passed": False,
            "checks": {"video_exists": False},
            "telemetry": {},
            "findings": [
                {
                    "severity": "CRITICAL",
                    "check": "video_exists",
                    "message": f"Rendered video not found at {vpath}",
                }
            ],
            "suggested_lessons": [
                "Always run `uv run noir-media render-sample` during the Building stage before transitioning to Review."
            ],
        }
        if evidence_out:
            out = Path(evidence_out)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        return report

    try:
        spec = verify_short_spec(vpath)
    except (subprocess.CalledProcessError, ValueError, OSError) as exc:
        report = {
            "harness": "noir-media:factory-check",
            "video": str(vpath),
            "storyboard": str(storyboard_path) if storyboard_path else None,
            "passed": False,
            "checks": {"video_exists": True, "video_readable": False},
            "telemetry": {},
            "findings": [
                {
                    "severity": "CRITICAL",
                    "check": "video_readable",
                    "message": f"ffprobe failed to inspect video at {vpath}: {exc}",
                }
            ],
            "suggested_lessons": [
                "Ensure FFmpeg render exits cleanly (exit code 0) and writes the MP4 moov atom before Review."
            ],
        }
        if evidence_out:
            out = Path(evidence_out)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        return report

    loudness = measure_audio_loudness(vpath)

    expected_clips = 30
    storyboard_duration: float | None = None
    if storyboard_path and Path(storyboard_path).is_file():
        sb = load_storyboard_from_json(storyboard_path)
        expected_clips = len(sb.shots)
        storyboard_duration = sb.total_duration

    resolved_clips_dir = Path(clips_dir) if clips_dir else vpath.parent / "clips"
    present_clips = sum(
        1
        for i in range(1, expected_clips + 1)
        if (resolved_clips_dir / f"shot_{i:02d}.png").is_file()
        and (resolved_clips_dir / f"shot_{i:02d}.png").stat().st_size > 0
    )

    i_lufs = loudness["integrated_lufs"]
    tp_dbfs = loudness["true_peak_dbfs"]

    checks: dict[str, bool] = {
        **spec["checks"],
        "lufs_near_minus_14": i_lufs is not None and -16.5 <= i_lufs <= -12.0,
        "true_peak_headroom": tp_dbfs is not None and tp_dbfs <= max_true_peak_dbfs,
        "hyperframes_clips_present": present_clips == expected_clips,
    }
    if storyboard_duration is not None:
        checks["storyboard_duration_match"] = abs(spec["duration_sec"] - storyboard_duration) <= 1.5

    # Build actionable findings & factory learning lessons for any failing check
    if not spec["checks"].get("max_size_50mb", True):
        findings.append(
            {
                "severity": "MAJOR",
                "check": "max_size_50mb",
                "message": f"MP4 size {spec['size_mb']} MB exceeds 50 MB limit.",
            }
        )
        suggested_lessons.append(
            "Enforce subtle luma-only 16mm grain (sigma<=7) and H.264 VBV cap (-maxrate 3500k) to prevent MP4 bloat."
        )

    if not checks["lufs_near_minus_14"]:
        findings.append(
            {
                "severity": "MAJOR",
                "check": "lufs_near_minus_14",
                "message": f"Integrated loudness {i_lufs} LUFS is outside [-16.5, -12.0] LUFS target band.",
            }
        )
        suggested_lessons.append(
            "Apply final-bus loudnorm=I=-14.0:TP=-1.5:LRA=9 after mixing voice, BGM, and SFX."
        )

    if not checks["true_peak_headroom"]:
        findings.append(
            {
                "severity": "MAJOR",
                "check": "true_peak_headroom",
                "message": f"True peak {tp_dbfs} dBFS exceeds {max_true_peak_dbfs:.1f} dBFS headroom limit.",
            }
        )
        suggested_lessons.append(
            "Place a -1.5 dBTP limiter (alimiter=limit=0.84) on the master mix bus so AAC encoding never clips above -1.0 dBFS."
        )

    if not checks["hyperframes_clips_present"]:
        findings.append(
            {
                "severity": "MAJOR",
                "check": "hyperframes_clips_present",
                "message": f"Found {present_clips}/{expected_clips} shot PNGs in {resolved_clips_dir}.",
            }
        )
        suggested_lessons.append(
            "Ensure render-sample exports all shot_01.png..shot_30.png frames to output/clips/ for HyperFrames media binding."
        )

    for key in ("width_1080", "height_1920", "fps_30", "codec_h264", "duration_75_to_105s", "has_audio"):
        if not spec["checks"].get(key, False):
            findings.append(
                {
                    "severity": "CRITICAL",
                    "check": key,
                    "message": f"Core video spec check failed: {key}",
                }
            )
            suggested_lessons.append(f"Enforce core FFmpeg render spec invariant `{key}` before Review.")

    passed = all(checks.values())
    if passed and not suggested_lessons:
        suggested_lessons.append(
            "Verified 1080x1920@30fps H.264 render (<50MB), -14 LUFS loudness with <=-1.0 dBTP headroom, and complete 30-clip HyperFrames export."
        )

    report: dict[str, Any] = {
        "harness": "noir-media:factory-check",
        "video": str(vpath),
        "storyboard": str(storyboard_path) if storyboard_path else None,
        "passed": passed,
        "checks": checks,
        "telemetry": {
            "width": spec["width"],
            "height": spec["height"],
            "fps": spec["fps"],
            "video_codec": spec["video_codec"],
            "audio_codec": spec["audio_codec"],
            "duration_sec": spec["duration_sec"],
            "size_bytes": spec["size_bytes"],
            "size_mb": spec["size_mb"],
            "integrated_lufs": i_lufs,
            "loudness_range_lu": loudness["loudness_range_lu"],
            "true_peak_dbfs": tp_dbfs,
            "clips_present": present_clips,
            "clips_expected": expected_clips,
        },
        "findings": findings,
        "suggested_lessons": suggested_lessons,
    }

    if evidence_out:
        out = Path(evidence_out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    return report
