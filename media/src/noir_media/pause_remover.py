"""Silence and dead-pause removal adapter keeping gaps <0.15s.

Integrates official `WyattBlue/auto-editor` CLI (`auto-editor --edit audio:threshold=... --margin ...`)
with an FFmpeg `silenceremove` fallback when needed.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

from noir_media.config import MAX_SILENCE_GAP_SEC
from noir_media.models import AdapterResult


def find_auto_editor_binary() -> str | None:
    """Locate the `auto-editor` executable (checking current venv first)."""
    venv_bin = Path(sys.executable).parent / "auto-editor"
    if venv_bin.is_file():
        return str(venv_bin)
    return shutil.which("auto-editor")


def is_auto_editor_available() -> bool:
    """Return True if `auto-editor` CLI is available."""
    return find_auto_editor_binary() is not None


def remove_pauses(
    input_media: str | Path,
    output_media: str | Path,
    *,
    audio_threshold: float = 0.04,
    max_gap_sec: float = MAX_SILENCE_GAP_SEC,
    prefer_auto_editor: bool = True,
) -> AdapterResult:
    """Remove silent pauses longer than `max_gap_sec` (<0.15s) using auto-editor or FFmpeg."""
    src = Path(input_media)
    dst = Path(output_media)
    dst.parent.mkdir(parents=True, exist_ok=True)

    if not src.is_file():
        return AdapterResult(
            tool="auto-editor",
            backend="none",
            success=False,
            message=f"Input media not found: {src}",
        )

    # Half the max gap on each side of speech keeps total inter-word silence < 0.15s
    margin_sec = round(min(max_gap_sec, 0.14) / 2.0, 3)

    ae_bin = find_auto_editor_binary()
    if prefer_auto_editor and ae_bin:
        cmd = [
            ae_bin,
            str(src),
            "--edit",
            f"audio:threshold={audio_threshold}",
            "--margin",
            f"{margin_sec}s",
            "--no-open",
            "-o",
            str(dst),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode == 0 and dst.is_file():
            return AdapterResult(
                tool="auto-editor",
                backend=ae_bin,
                success=True,
                used_fallback=False,
                output_path=str(dst),
                metadata={
                    "audio_threshold": audio_threshold,
                    "margin_sec": margin_sec,
                    "max_gap_sec": max_gap_sec,
                },
                message=f"Removed pauses via auto-editor (margin={margin_sec}s, gaps<{max_gap_sec}s)",
            )

    # Fallback: FFmpeg silenceremove preserving short natural breath (<0.15s)
    stop_dur = round(min(max_gap_sec, 0.14), 3)
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(src),
        "-af",
        f"silenceremove=stop_periods=-1:stop_duration={stop_dur}:stop_threshold=-38dB",
        str(dst),
    ]
    subprocess.run(cmd, check=True, capture_output=True, text=True)
    return AdapterResult(
        tool="auto-editor",
        backend="ffmpeg:silenceremove",
        success=True,
        used_fallback=True,
        output_path=str(dst),
        metadata={"stop_duration": stop_dur, "max_gap_sec": max_gap_sec},
        message=f"Removed pauses via FFmpeg silenceremove fallback (gaps<{stop_dur}s)",
    )
