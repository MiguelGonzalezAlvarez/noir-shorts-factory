"""yt-dlp adapter for reference video download and pacing/metadata study.

Integrates official `yt-dlp/yt-dlp` Python API (`yt_dlp.YoutubeDL`).
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import Any

from noir_media.models import AdapterResult


def is_yt_dlp_available() -> bool:
    """Return True if `yt_dlp` Python package is installed."""
    return importlib.util.find_spec("yt_dlp") is not None


def fetch_reference_metadata(
    url: str,
    *,
    offline_fallback: bool = True,
) -> AdapterResult:
    """Extract reference video metadata (duration, title, chapters, uploader) via yt-dlp."""
    if is_yt_dlp_available():
        import yt_dlp

        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "extract_flat": False,
        }
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=False)
            meta = {
                "id": info.get("id"),
                "title": info.get("title"),
                "duration": info.get("duration"),
                "uploader": info.get("uploader"),
                "fps": info.get("fps"),
                "width": info.get("width"),
                "height": info.get("height"),
                "subtitles_langs": list((info.get("subtitles") or {}).keys()),
                "url": url,
            }
            return AdapterResult(
                tool="yt-dlp",
                backend="yt_dlp.YoutubeDL",
                success=True,
                used_fallback=False,
                metadata=meta,
                message=f"Extracted metadata for {meta.get('title') or url}",
            )
        except Exception as exc:
            if not offline_fallback:
                return AdapterResult(
                    tool="yt-dlp",
                    backend="yt_dlp.YoutubeDL",
                    success=False,
                    used_fallback=False,
                    message=f"yt-dlp metadata extraction failed: {exc}",
                )

    return AdapterResult(
        tool="yt-dlp",
        backend="offline-stub",
        success=True,
        used_fallback=True,
        metadata={
            "id": "offline_reference",
            "title": "Reference Dark-History Short (Offline Study Stub)",
            "duration": 90,
            "fps": 30,
            "width": 1080,
            "height": 1920,
            "url": url,
        },
        message="Returned offline reference metadata stub (network/yt-dlp unavailable).",
    )


def download_reference_video(
    url: str,
    output_dir: str | Path,
    *,
    audio_only: bool = False,
    write_subtitles: bool = True,
    offline_fallback: bool = True,
) -> AdapterResult:
    """Download a reference video (or audio track) using yt-dlp for pacing study."""
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    if is_yt_dlp_available():
        import yt_dlp

        outtmpl = str(out_dir / "%(id)s.%(ext)s")
        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "outtmpl": outtmpl,
            "writesubtitles": write_subtitles,
            "writeautomaticsub": write_subtitles,
            "format": "bestaudio/best" if audio_only else "bestvideo[height<=1080]+bestaudio/best",
            "merge_output_format": "mp4" if not audio_only else None,
        }
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=True)
                downloaded = Path(ydl.prepare_filename(info))
            return AdapterResult(
                tool="yt-dlp",
                backend="yt_dlp.YoutubeDL",
                success=True,
                used_fallback=False,
                output_path=str(downloaded),
                metadata={
                    "id": info.get("id"),
                    "title": info.get("title"),
                    "duration": info.get("duration"),
                    "audio_only": audio_only,
                },
                message=f"Downloaded reference media to {downloaded}",
            )
        except Exception as exc:
            if not offline_fallback:
                return AdapterResult(
                    tool="yt-dlp",
                    backend="yt_dlp.YoutubeDL",
                    success=False,
                    used_fallback=False,
                    message=f"yt-dlp download failed: {exc}",
                )

    # Graceful offline fallback: write a study manifest JSON so downstream stages stay testable
    manifest = out_dir / "reference_study_manifest.json"
    payload = {
        "source_url": url,
        "audio_only": audio_only,
        "status": "offline_fallback",
        "reference_spec": {
            "target_duration_sec": 90,
            "shot_count": 30,
            "avg_shot_sec": 3.0,
            "format": "1080x1920@30fps",
        },
    }
    manifest.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return AdapterResult(
        tool="yt-dlp",
        backend="offline-stub",
        success=True,
        used_fallback=True,
        output_path=str(manifest),
        metadata=payload,
        message=f"Wrote offline study manifest to {manifest}",
    )
