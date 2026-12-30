"""CLI entry point for `noir-media`."""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

from noir_media.aligner import align_transcript, build_subtitle_cues, is_whisperx_available
from noir_media.audio_cleaner import clean_and_master_voice, is_deepfilternet_available
from noir_media.bg_remover import is_rembg_available, remove_background
from noir_media.compositor import verify_short_spec
from noir_media.factory_harness import run_factory_check
from noir_media.models import TranscriptSegment
from noir_media.pause_remover import is_auto_editor_available, remove_pauses
from noir_media.render_sample import render_sample_video
from noir_media.study_downloader import (
    download_reference_video,
    fetch_reference_metadata,
    is_yt_dlp_available,
)
from noir_media.transcriber import (
    find_whisper_cpp_binary,
    is_faster_whisper_available,
    transcribe_audio,
)
from noir_media.video_editor import apply_smart_edit, find_video_use_helpers, plan_smart_cuts


def tool_status() -> dict[str, object]:
    """Inspect availability of all 8 integrated media tools."""
    return {
        "yt_dlp": is_yt_dlp_available(),
        "faster_whisper": is_faster_whisper_available(),
        "whisper_cpp": find_whisper_cpp_binary() is not None,
        "whisperx": is_whisperx_available(),
        "deepfilternet": is_deepfilternet_available(),
        "auto_editor": is_auto_editor_available(),
        "rembg": is_rembg_available(),
        "video_use_local_helpers": find_video_use_helpers() is not None,
        "ffmpeg": shutil.which("ffmpeg") is not None,
        "ffprobe": shutil.which("ffprobe") is not None,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="noir-media",
        description="Noir Shorts Factory — Audio/Video Processing Pipeline CLI",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="Show availability of all integrated media tools")

    p_render = sub.add_parser("render-sample", help="Render the 90s Teflon/C8 sample short MP4")
    p_render.add_argument(
        "-s",
        "--storyboard",
        default=None,
        help="Path to canonical storyboard JSON (defaults to ../registry/sample_teflon_c8.json)",
    )
    p_render.add_argument(
        "-o",
        "--output",
        default=str(Path(__file__).resolve().parents[3] / "output" / "teflon_c8_short.mp4"),
        help="Output MP4 path",
    )

    p_verify = sub.add_parser("verify", help="Verify an MP4 against Noir Shorts Factory specs via ffprobe")
    p_verify.add_argument("video", help="Path to MP4 file")

    p_fcheck = sub.add_parser(
        "factory-check",
        help="Run AI Software Factory independent Review Evidence Harness on a rendered MP4",
    )
    p_fcheck.add_argument("--video", required=True, help="Path to rendered MP4 file")
    p_fcheck.add_argument("--storyboard", default=None, help="Optional storyboard JSON for duration/clip alignment")
    p_fcheck.add_argument("--evidence", default=None, help="Optional output path for JSON Review Evidence Report")
    p_fcheck.add_argument("--clips-dir", default=None, help="Optional clips directory (defaults to <video_dir>/clips)")

    p_study = sub.add_parser("study", help="Fetch reference video metadata or download via yt-dlp")
    p_study.add_argument("url", help="Reference video URL")
    p_study.add_argument("--download-dir", help="Download into this directory instead of metadata-only")
    p_study.add_argument("--audio-only", action="store_true")

    p_transcribe = sub.add_parser("transcribe", help="Transcribe audio via faster-whisper or whisper.cpp")
    p_transcribe.add_argument("audio", help="Input audio/video file")
    p_transcribe.add_argument("--backend", choices=["auto", "faster-whisper", "whisper.cpp"], default="auto")
    p_transcribe.add_argument("--language", default="es")

    p_align = sub.add_parser("align", help="Word-level align transcript via whisperX + build 3-5 word cues")
    p_align.add_argument("audio", help="Input audio file")
    p_align.add_argument("--text", required=True, help="Transcript text to align")
    p_align.add_argument("--duration", type=float, default=3.0)

    p_clean = sub.add_parser("clean-voice", help="Denoise (DeepFilterNet) + >120Hz HPF + vintage EQ")
    p_clean.add_argument("input_audio")
    p_clean.add_argument("output_audio")

    p_pause = sub.add_parser("remove-pauses", help="Remove pauses >0.14s via auto-editor")
    p_pause.add_argument("input_media")
    p_pause.add_argument("output_media")

    p_bg = sub.add_parser("remove-bg", help="Remove character background via rembg")
    p_bg.add_argument("input_image")
    p_bg.add_argument("output_image")

    p_edit = sub.add_parser("smart-edit", help="Prompt-driven transcript cut assembly (video-use)")
    p_edit.add_argument("input_video")
    p_edit.add_argument("output_video")
    p_edit.add_argument("--prompt", default="Cut filler words and dead space, keep tight pacing.")
    p_edit.add_argument("--text", required=True, help="Transcript text for EDL planning")
    p_edit.add_argument("--duration", type=float, default=5.0)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "status":
        print(json.dumps(tool_status(), indent=2))
        return 0

    if args.command == "render-sample":
        result = render_sample_video(args.output, storyboard_path=args.storyboard)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 0 if result["all_passed"] else 1

    if args.command == "verify":
        result = verify_short_spec(args.video)
        print(json.dumps(result, indent=2))
        return 0 if result["all_passed"] else 1

    if args.command == "factory-check":
        result = run_factory_check(
            args.video,
            storyboard_path=args.storyboard,
            evidence_out=args.evidence,
            clips_dir=args.clips_dir,
        )
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 0 if result["passed"] else 1

    if args.command == "study":
        res = (
            download_reference_video(args.url, args.download_dir, audio_only=args.audio_only)
            if args.download_dir
            else fetch_reference_metadata(args.url)
        )
        print(res.model_dump_json(indent=2))
        return 0 if res.success else 1

    if args.command == "transcribe":
        segs, res = transcribe_audio(args.audio, backend=args.backend, language=args.language)
        print(json.dumps({"adapter": res.model_dump(), "segments": [s.model_dump() for s in segs]}, indent=2))
        return 0 if res.success else 1

    if args.command == "align":
        seg = TranscriptSegment(text=args.text, start=0.0, end=args.duration)
        words, res = align_transcript(args.audio, [seg])
        cues = build_subtitle_cues(words)
        print(
            json.dumps(
                {
                    "adapter": res.model_dump(),
                    "words": [w.model_dump() for w in words],
                    "cues": [c.model_dump() for c in cues],
                },
                indent=2,
            )
        )
        return 0

    if args.command == "clean-voice":
        res = clean_and_master_voice(args.input_audio, args.output_audio)
        print(res.model_dump_json(indent=2))
        return 0 if res.success else 1

    if args.command == "remove-pauses":
        res = remove_pauses(args.input_media, args.output_media)
        print(res.model_dump_json(indent=2))
        return 0 if res.success else 1

    if args.command == "remove-bg":
        res = remove_background(args.input_image, args.output_image)
        print(res.model_dump_json(indent=2))
        return 0 if res.success else 1

    if args.command == "smart-edit":
        seg = TranscriptSegment(text=args.text, start=0.0, end=args.duration)
        words, _ = align_transcript(args.input_video, [seg])
        cuts = plan_smart_cuts(words, prompt=args.prompt)
        res = apply_smart_edit(args.input_video, args.output_video, cuts)
        print(res.model_dump_json(indent=2))
        return 0 if res.success else 1

    return 1


if __name__ == "__main__":
    sys.exit(main())
