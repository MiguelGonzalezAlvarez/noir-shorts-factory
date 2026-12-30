"""Comprehensive pytest suite for Noir Media Pipeline adapters and renderer."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from PIL import Image

from noir_media.aligner import align_segments_fallback, align_transcript, build_subtitle_cues
from noir_media.audio_cleaner import clean_and_master_voice
from noir_media.audio_synth import (
    _write_stereo_wav,
    render_master_audio,
    synthesize_noir_bgm,
    synthesize_sfx_track,
    synthesize_voice_track,
)
from noir_media.bg_remover import remove_background
from noir_media.cli import main as cli_main
from noir_media.cli import tool_status
from noir_media.compositor import composite_window_clip, probe_media
from noir_media.config import CANVAS_HEIGHT, CANVAS_WIDTH, WINDOW_HEIGHT, WINDOW_WIDTH
from noir_media.factory_harness import measure_audio_loudness, run_factory_check
from noir_media.frame_renderer import (
    compose_full_frame,
    extract_window_frame,
    render_shot_base_image,
    render_static_header_canvas,
)
from noir_media.models import TranscriptSegment, WordTiming
from noir_media.pause_remover import remove_pauses
from noir_media.render_sample import (
    DEFAULT_STORYBOARD_PATH,
    build_all_subtitle_cues,
    build_teflon_c8_storyboard,
    load_storyboard_from_json,
)
from noir_media.study_downloader import download_reference_video, fetch_reference_metadata
from noir_media.transcriber import transcribe_audio
from noir_media.video_editor import apply_smart_edit, plan_smart_cuts


def test_storyboard_meets_noir_specs() -> None:
    sb = build_teflon_c8_storyboard()
    assert len(sb.shots) == 30
    assert 75.0 <= sb.total_duration <= 105.0
    assert 220 <= sb.total_words <= 280
    blocks = {s.block for s in sb.shots}
    assert blocks == {
        "dialogue_hook",
        "historical_anchor",
        "conflict_data",
        "present_connection",
        "closing_cta",
    }
    styles = {s.style for s in sb.shots}
    assert styles == {"Modern2D", "RubberHose1930s"}
    # Intro and outro are Modern2D; body is RubberHose1930s
    assert sb.shots[0].style == "Modern2D"
    assert sb.shots[-1].style == "Modern2D"
    assert sb.shots[10].style == "RubberHose1930s"


def test_aligner_and_subtitle_cues_3_to_5_words() -> None:
    sb = build_teflon_c8_storyboard()
    cues = build_all_subtitle_cues(sb)
    assert len(cues) >= 60
    for cue in cues:
        assert 1 <= len(cue.words) <= 5
        assert 0 <= cue.highlight_index < len(cue.words)
        assert cue.end > cue.start

    seg = TranscriptSegment(
        text="En 1998 descubrieron el secreto del químico C8 en Virginia Occidental.",
        start=0.0,
        end=3.0,
    )
    words, res = align_transcript("nonexistent.wav", [seg])
    assert res.success
    assert len(words) == 11
    built = build_subtitle_cues(words, preferred_keyword="1998")
    assert all(3 <= len(c.words) <= 5 for c in built)
    assert built[0].words[built[0].highlight_index] == "1998"


def test_study_downloader_offline_fallback(tmp_path: Path) -> None:
    meta = fetch_reference_metadata("https://example.invalid/video", offline_fallback=True)
    assert meta.success
    assert meta.tool == "yt-dlp"
    assert meta.used_fallback

    dl = download_reference_video("https://example.invalid/video", tmp_path, offline_fallback=True)
    assert dl.success
    assert dl.output_path is not None
    assert Path(dl.output_path).is_file()


def test_transcriber_dual_backend_fallback(tmp_path: Path) -> None:
    wav_path = tmp_path / "sample.wav"
    sb = build_teflon_c8_storyboard()
    short_sb = sb.model_copy(update={"shots": sb.shots[:1]})
    _write_stereo_wav(wav_path, synthesize_voice_track(short_sb))

    segs, res = transcribe_audio(
        wav_path,
        backend="auto",
        local_files_only=True,
        fallback_text=short_sb.shots[0].narration,
    )
    assert res.success
    assert len(segs) == 1
    assert len(segs[0].words) == len(short_sb.shots[0].narration.split())


def test_audio_cleaner_and_pause_remover_real_ffmpeg(tmp_path: Path) -> None:
    sb = build_teflon_c8_storyboard()
    mini_sb = sb.model_copy(update={"shots": sb.shots[:2]})
    raw_wav = tmp_path / "raw_voice.wav"
    cleaned_wav = tmp_path / "cleaned_voice.wav"
    tight_wav = tmp_path / "tight_voice.wav"

    _write_stereo_wav(raw_wav, synthesize_voice_track(mini_sb))

    clean_res = clean_and_master_voice(raw_wav, cleaned_wav, use_deepfilternet=False)
    assert clean_res.success
    assert cleaned_wav.is_file()
    assert clean_res.metadata["hpf_hz"] > 120.0

    pause_res = remove_pauses(cleaned_wav, tight_wav, prefer_auto_editor=True)
    assert pause_res.success
    assert tight_wav.is_file()


def test_bg_remover_cutout_rgba(tmp_path: Path) -> None:
    src = tmp_path / "character.png"
    dst = tmp_path / "cutout.png"
    img = Image.new("RGB", (128, 128), (20, 220, 40))
    for y in range(32, 96):
        for x in range(32, 96):
            img.putpixel((x, y), (220, 50, 40))
    img.save(src)

    res = remove_background(src, dst, use_rembg=False)
    assert res.success
    assert dst.is_file()
    out_img = Image.open(dst)
    assert out_img.mode == "RGBA"
    # Corner pixel should be transparent, center pixel opaque
    assert out_img.getpixel((0, 0))[3] == 0
    assert out_img.getpixel((64, 64))[3] == 255


def test_video_editor_smart_cuts_and_30ms_fades(tmp_path: Path) -> None:
    words = [
        WordTiming(word="Todo", start=0.0, end=0.4),
        WordTiming(word="umm", start=0.4, end=0.7),
        WordTiming(word="estalló", start=1.5, end=2.0),
        WordTiming(word="en", start=2.0, end=2.2),
        WordTiming(word="1998.", start=2.2, end=2.8),
    ]
    cuts = plan_smart_cuts(words, prompt="Cut filler words and dead space with 30ms fades.")
    assert len(cuts) == 2
    assert cuts[0].end == 0.4
    assert cuts[1].start == 1.5

    # Generate a tiny 3-second test MP4 via FFmpeg and run apply_smart_edit on it
    src_mp4 = tmp_path / "raw.mp4"
    dst_mp4 = tmp_path / "edited.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=320x180:d=3:r=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(src_mp4),
        ],
        check=True,
        capture_output=True,
    )
    res = apply_smart_edit(src_mp4, dst_mp4, cuts, fade_ms=30.0)
    assert res.success
    assert dst_mp4.is_file()
    info = probe_media(dst_mp4)
    assert float(info["format"]["duration"]) < 2.2


def test_compositor_and_frame_renderer(tmp_path: Path) -> None:
    sb = build_teflon_c8_storyboard()
    header = render_static_header_canvas(sb.title_line1, sb.title_line2)
    assert header.size == (CANVAS_WIDTH, CANVAS_HEIGHT)
    assert header.getpixel((5, 5)) == (0, 0, 0)

    for shot in (sb.shots[0], sb.shots[5]):
        base = render_shot_base_image(shot)
        win = extract_window_frame(base, shot, progress=0.5, frame_index=3)
        assert win.shape == (WINDOW_HEIGHT, WINDOW_WIDTH, 3)
        cue = build_subtitle_cues(
            align_segments_fallback([TranscriptSegment(text=shot.narration, start=0.0, end=3.0)])
        )[0]
        raw = compose_full_frame(header, win, cue, 0.5)
        assert len(raw) == CANVAS_WIDTH * CANVAS_HEIGHT * 3

    # Test compositor on a tiny 1-second clip
    win_mp4 = tmp_path / "win.mp4"
    voice_wav = tmp_path / "voice.wav"
    out_mp4 = tmp_path / "comp.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=gray:s=640x360:d=1:r=30",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(win_mp4),
        ],
        check=True,
        capture_output=True,
    )
    mini_sb = sb.model_copy(update={"shots": sb.shots[:1]})
    _write_stereo_wav(voice_wav, synthesize_voice_track(mini_sb))
    comp_res = composite_window_clip(win_mp4, voice_wav, out_mp4)
    assert comp_res.success
    info = probe_media(out_mp4)
    v_stream = next(s for s in info["streams"] if s["codec_type"] == "video")
    assert int(v_stream["width"]) == CANVAS_WIDTH
    assert int(v_stream["height"]) == CANVAS_HEIGHT


def test_audio_synth_tracks_and_cli_status(tmp_path: Path) -> None:
    sb = build_teflon_c8_storyboard()
    mini_sb = sb.model_copy(update={"shots": [sb.shots[0], sb.shots[5]]})
    bgm = synthesize_noir_bgm(6.0)
    sfx = synthesize_sfx_track(mini_sb)
    assert bgm.shape[1] == 2
    assert sfx.shape[1] == 2

    mixed = render_master_audio(mini_sb, tmp_path / "mixed.wav")
    assert mixed.is_file()
    assert mixed.stat().st_size > 10000

    status = tool_status()
    assert status["ffmpeg"] is True
    assert status["ffprobe"] is True
    assert status["yt_dlp"] is True
    assert status["faster_whisper"] is True
    assert status["auto_editor"] is True
    assert status["rembg"] is True
    assert cli_main(["status"]) == 0


def test_load_canonical_storyboard_json_and_gap_free_subtitles() -> None:
    assert DEFAULT_STORYBOARD_PATH.is_file()
    sb = load_storyboard_from_json(DEFAULT_STORYBOARD_PATH)
    assert len(sb.shots) == 30
    assert 75.0 <= sb.total_duration <= 105.0
    assert 220 <= sb.total_words <= 280
    cues = build_all_subtitle_cues(sb)
    # Verify t=84.0s (Block 5 active speech) is covered by an active subtitle cue
    assert any(c.start <= 84.0 <= c.end for c in cues)
    # Verify Block 2 never uses the Block 3 toxic_river scene
    for shot in sb.shots:
        if shot.block == "historical_anchor":
            assert shot.scene_key != "toxic_river"


def test_factory_harness_missing_and_failing_evidence(tmp_path: Path) -> None:
    # 1. Missing video -> CRITICAL finding + suggested lesson + written evidence JSON
    missing_ev = tmp_path / "missing_evidence.json"
    rep_missing = run_factory_check(tmp_path / "nope.mp4", evidence_out=missing_ev)
    assert rep_missing["passed"] is False
    assert missing_ev.is_file()
    assert rep_missing["findings"][0]["severity"] == "CRITICAL"
    assert len(rep_missing["suggested_lessons"]) >= 1

    # 2. Short non-compliant 2s video (wrong resolution, wrong duration, missing clips)
    bad_mp4 = tmp_path / "bad.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=320x180:d=2:r=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(bad_mp4),
        ],
        check=True,
        capture_output=True,
    )
    bad_ev = tmp_path / "bad_evidence.json"
    rep_bad = run_factory_check(bad_mp4, evidence_out=bad_ev)
    assert rep_bad["passed"] is False
    assert bad_ev.is_file()
    assert rep_bad["checks"]["width_1080"] is False
    assert rep_bad["checks"]["hyperframes_clips_present"] is False
    assert len(rep_bad["findings"]) >= 3
    assert len(rep_bad["suggested_lessons"]) >= 2


def test_master_audio_true_peak_headroom(tmp_path: Path) -> None:
    sb = build_teflon_c8_storyboard()
    mini_sb = sb.model_copy(update={"shots": [sb.shots[0], sb.shots[5]]})
    mixed = render_master_audio(mini_sb, tmp_path / "master_tp.wav")
    loudness = measure_audio_loudness(mixed)
    assert loudness["integrated_lufs"] is not None
    assert loudness["true_peak_dbfs"] is not None
    assert loudness["true_peak_dbfs"] <= -1.0


def test_factory_harness_passing_evidence_and_cli(tmp_path: Path, monkeypatch) -> None:
    import noir_media.factory_harness as fh

    video = tmp_path / "compliant_short.mp4"
    video.write_bytes(b"mock-mp4-bytes")
    clips_dir = tmp_path / "clips"
    clips_dir.mkdir()
    for idx in range(1, 31):
        (clips_dir / f"shot_{idx:02d}.png").write_bytes(b"png-bytes")

    monkeypatch.setattr(
        fh,
        "verify_short_spec",
        lambda _p: {
            "path": str(video),
            "width": 1080,
            "height": 1920,
            "fps": 30.0,
            "video_codec": "h264",
            "audio_codec": "aac",
            "duration_sec": 90.0,
            "size_bytes": 38_000_000,
            "size_mb": 36.24,
            "checks": {
                "width_1080": True,
                "height_1920": True,
                "fps_30": True,
                "codec_h264": True,
                "duration_75_to_105s": True,
                "has_audio": True,
                "max_size_50mb": True,
            },
            "all_passed": True,
        },
    )
    monkeypatch.setattr(
        fh,
        "measure_audio_loudness",
        lambda _p: {
            "integrated_lufs": -14.1,
            "loudness_range_lu": 6.4,
            "true_peak_dbfs": -1.45,
        },
    )

    ev_path = tmp_path / "passing_evidence.json"
    rc = cli_main(
        [
            "factory-check",
            "--video",
            str(video),
            "--clips-dir",
            str(clips_dir),
            "--evidence",
            str(ev_path),
        ]
    )
    assert rc == 0
    assert ev_path.is_file()
    report = json.loads(ev_path.read_text(encoding="utf-8"))
    assert report["passed"] is True
    assert report["findings"] == []
    assert report["checks"]["lufs_near_minus_14"] is True
    assert report["checks"]["true_peak_headroom"] is True
    assert report["checks"]["hyperframes_clips_present"] is True
    assert report["telemetry"]["true_peak_dbfs"] == -1.45
    assert len(report["suggested_lessons"]) == 1


def test_factory_harness_corrupt_video_returns_critical_report(tmp_path: Path) -> None:
    corrupt = tmp_path / "corrupt.mp4"
    corrupt.write_bytes(b"not-a-valid-mp4")
    ev_path = tmp_path / "corrupt_evidence.json"
    report = run_factory_check(corrupt, evidence_out=ev_path)
    assert report["passed"] is False
    assert ev_path.is_file()
    assert report["checks"]["video_readable"] is False
    assert report["findings"][0]["severity"] == "CRITICAL"
    assert len(report["suggested_lessons"]) == 1
