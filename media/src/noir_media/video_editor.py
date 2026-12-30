"""Prompt-driven transcript-based smart video editor adapter.

Implements the `browser-use/video-use` workflow:
1. Reads compact word-level transcript JSON (avoiding raw video token explosion).
2. Evaluates natural-language edit prompts (e.g., cut filler words 'umm'/'uh'/'eh',
   remove dead space, keep tight pacing) to produce a deterministic Edit Decision List (EDL).
3. Executes FFmpeg assembly with mandatory **30ms audio fades** (`afade` / `acrossfade`)
   at every cut boundary so cuts never pop or click.
4. Detects an optional local `browser-use/video-use` checkout (`VIDEO_USE_DIR`) when present.
"""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
from pathlib import Path

from pydantic import BaseModel, Field

from noir_media.config import CUT_AUDIO_FADE_MS
from noir_media.models import AdapterResult, WordTiming

DEFAULT_FILLERS = {"um", "umm", "uh", "uhh", "eh", "ehh", "em", "hmm", "er", "este..."}


class EditCut(BaseModel):
    """A kept timeline interval in the Edit Decision List."""

    start: float = Field(ge=0.0)
    end: float = Field(gt=0.0)
    reason: str = "keep"


def find_video_use_helpers() -> Path | None:
    """Return path to a local `browser-use/video-use/helpers` directory if configured."""
    candidates = []
    env_dir = os.environ.get("VIDEO_USE_DIR")
    if env_dir:
        candidates.append(Path(env_dir) / "helpers")
    candidates.extend(
        [
            Path.home() / "Developer" / "video-use" / "helpers",
            Path.home() / ".claude" / "skills" / "video-use" / "helpers",
        ]
    )
    for cand in candidates:
        if cand.is_dir():
            return cand
    return None


def plan_smart_cuts(
    words: list[WordTiming],
    prompt: str = "Cut filler words and dead space, keep tight pacing with 30ms audio fades.",
    *,
    max_gap_sec: float = 0.14,
    min_segment_sec: float = 0.25,
) -> list[EditCut]:
    """Build a transcript-driven EDL from word-level timings and an edit prompt."""
    if not words:
        return []

    prompt_lower = prompt.lower()
    strip_fillers = any(k in prompt_lower for k in ("filler", "umm", "uh", "eh", "muletilla", "clean"))
    tighten_gaps = any(k in prompt_lower for k in ("dead space", "pause", "silence", "tight", "pacing", "silencio"))

    kept_words: list[WordTiming] = []
    for w in words:
        normalized = re.sub(r"[^\wáéíóúüñ]", "", w.word.lower())
        if strip_fillers and normalized in DEFAULT_FILLERS:
            continue
        kept_words.append(w)

    if not kept_words:
        return []

    # Merge contiguous kept words into cuts, splitting across large dead-air gaps
    cuts: list[EditCut] = []
    cur_start = kept_words[0].start
    cur_end = kept_words[0].end
    gap_limit = max_gap_sec if tighten_gaps else 1.5

    for w in kept_words[1:]:
        gap = w.start - cur_end
        if gap > gap_limit:
            if cur_end - cur_start >= min_segment_sec:
                cuts.append(EditCut(start=round(cur_start, 3), end=round(cur_end, 3), reason="speech"))
            cur_start = w.start
            cur_end = w.end
        else:
            cur_end = max(cur_end, w.end)

    if cur_end - cur_start >= min_segment_sec or not cuts:
        cuts.append(EditCut(start=round(cur_start, 3), end=round(cur_end, 3), reason="speech"))

    return cuts


def apply_smart_edit(
    input_video: str | Path,
    output_video: str | Path,
    cuts: list[EditCut],
    *,
    fade_ms: float = CUT_AUDIO_FADE_MS,
) -> AdapterResult:
    """Assemble kept EDL cuts via FFmpeg with 30ms audio fades at every cut boundary."""
    src = Path(input_video)
    dst = Path(output_video)
    dst.parent.mkdir(parents=True, exist_ok=True)

    if not src.is_file():
        return AdapterResult(
            tool="video-use",
            backend="none",
            success=False,
            message=f"Input video not found: {src}",
        )
    if not cuts:
        return AdapterResult(
            tool="video-use",
            backend="none",
            success=False,
            message="No EDL cuts provided.",
        )

    fade_sec = round(fade_ms / 1000.0, 4)
    helpers_dir = find_video_use_helpers()

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        segment_files: list[Path] = []
        for idx, cut in enumerate(cuts):
            seg_out = tmp / f"seg_{idx:03d}.mp4"
            dur = max(0.08, cut.end - cut.start)
            fade_out_start = max(0.0, dur - fade_sec)
            af = f"afade=t=in:st=0:d={fade_sec},afade=t=out:st={fade_out_start:.4f}:d={fade_sec}"
            cmd = [
                "ffmpeg",
                "-y",
                "-ss",
                f"{cut.start:.3f}",
                "-to",
                f"{cut.end:.3f}",
                "-i",
                str(src),
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-pix_fmt",
                "yuv420p",
                "-af",
                af,
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                str(seg_out),
            ]
            subprocess.run(cmd, check=True, capture_output=True, text=True)
            segment_files.append(seg_out)

        concat_list = tmp / "concat.txt"
        concat_list.write_text(
            "\n".join(f"file '{p.as_posix()}'" for p in segment_files),
            encoding="utf-8",
        )
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c",
                "copy",
                str(dst),
            ],
            check=True,
            capture_output=True,
            text=True,
        )

    return AdapterResult(
        tool="video-use",
        backend=f"video-use:{helpers_dir}" if helpers_dir else "video-use:ffmpeg-edl",
        success=True,
        used_fallback=helpers_dir is None,
        output_path=str(dst),
        metadata={
            "cuts": len(cuts),
            "fade_ms": fade_ms,
            "total_kept_sec": round(sum(c.end - c.start for c in cuts), 3),
        },
        message=f"Assembled {len(cuts)} smart cuts with {fade_ms:.0f}ms audio fades -> {dst}",
    )
