"""Procedural multi-track audio synthesis for Noir Shorts Factory.

Generates:
- 3 distinct formant-synthesized voice profiles (naive, skeptic, narrator)
  paced to exact shot timings with <0.15s gaps
- Dark vintage noir jazz / upright bass / Rhodes piano BGM with subtle vinyl warmth
- Synthesized SFX (projector_click, stamp_slam, low_boom, record_scratch, whoosh)
- Multi-track mastering via `audio_cleaner.clean_and_master_voice` (>120Hz HPF,
  vintage compression, -14 LUFS) + BGM mixed at -24 dB relative to voice
"""

from __future__ import annotations

import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np

from noir_media.audio_cleaner import clean_and_master_voice
from noir_media.config import BGM_RELATIVE_DB, SAMPLE_RATE, TARGET_LUFS
from noir_media.models import SfxType, StoryboardSpec, VoiceRole


def _write_stereo_wav(path: Path, stereo: np.ndarray, sr: int = SAMPLE_RATE) -> None:
    """Write float32 [-1, 1] stereo array (N, 2) to 16-bit PCM WAV."""
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(stereo, -0.98, 0.98)
    pcm = (clipped * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def _synth_voice_utterance(
    duration_sec: float,
    word_count: int,
    role: VoiceRole,
    seed: int,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """Synthesize a speech-like formant vocal cadence for a single shot."""
    n = max(1, int(duration_sec * sr))
    t = np.linspace(0.0, duration_sec, n, endpoint=False, dtype=np.float64)
    rng = np.random.default_rng(seed)

    if role == "naive":
        base_f0 = 198.0
        formants = [(540.0, 1.0), (1680.0, 0.52), (2750.0, 0.25)]
    elif role == "skeptic":
        base_f0 = 148.0
        formants = [(450.0, 1.0), (1320.0, 0.55), (2400.0, 0.28)]
    else:  # narrator (deep noir documentary baritone)
        base_f0 = 108.0
        formants = [(360.0, 1.0), (1120.0, 0.58), (2200.0, 0.24)]

    # Build syllable envelope matching word count with short <0.10s breath gaps
    syllables = max(3, int(word_count * 1.9))
    env = np.zeros(n, dtype=np.float64)
    active_span = max(0.2, duration_sec - 0.08)
    syl_dur = active_span / syllables
    for i in range(syllables):
        s0 = int((0.03 + i * syl_dur) * sr)
        s1 = min(n, int((0.03 + (i + 0.84) * syl_dur) * sr))
        if s1 <= s0:
            continue
        seg_len = s1 - s0
        x = np.linspace(0.0, np.pi, seg_len, dtype=np.float64)
        stress = 0.72 + 0.28 * float(rng.random())
        env[s0:s1] = np.sin(x) ** 0.7 * stress

    # Smooth pitch contour (slight falling declarative cadence per shot)
    pitch_mod = 1.0 + 0.06 * np.sin(2.0 * np.pi * 1.3 * t) - 0.08 * (t / max(duration_sec, 0.1))
    inst_phase = 2.0 * np.pi * np.cumsum(base_f0 * pitch_mod) / sr

    # Rich glottal-like harmonic source + resonant formant coloring
    signal = np.zeros(n, dtype=np.float64)
    for k in range(1, 11):
        signal += (1.0 / (k**0.85)) * np.sin(k * inst_phase)
    for f_hz, amp in formants:
        f_wobble = f_hz * (1.0 + 0.04 * np.sin(2.0 * np.pi * 2.7 * t + seed))
        f_phase = 2.0 * np.pi * np.cumsum(f_wobble) / sr
        signal += amp * 0.45 * np.sin(f_phase) * (0.5 + 0.5 * np.sin(inst_phase))

    # Add light consonant breathiness
    breath = rng.normal(0.0, 0.03, n)
    out = (signal * 0.18 + breath) * env

    # 30ms fade-in / fade-out at shot boundary
    fade = min(int(0.030 * sr), n // 4)
    if fade > 1:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float64)
        out[:fade] *= ramp
        out[-fade:] *= ramp[::-1]

    return out.astype(np.float32)


def synthesize_voice_track(
    storyboard: StoryboardSpec,
    sr: int = SAMPLE_RATE,
    *,
    roles: set[VoiceRole] | None = None,
) -> np.ndarray:
    """Synthesize stereo voice track aligned to shots matching `roles` (all roles if None)."""
    total_samples = int(np.ceil(storyboard.total_duration * sr))
    mono = np.zeros(total_samples, dtype=np.float32)

    for shot in storyboard.shots:
        if roles is not None and shot.speaker not in roles:
            continue
        start_idx = int(shot.start * sr)
        end_idx = min(total_samples, int(shot.end * sr))
        dur = max(0.1, (end_idx - start_idx) / sr)
        utt = _synth_voice_utterance(
            duration_sec=dur,
            word_count=len(shot.narration.split()),
            role=shot.speaker,
            seed=shot.shot_id * 97 + 13,
            sr=sr,
        )
        length = min(len(utt), total_samples - start_idx)
        mono[start_idx : start_idx + length] += utt[:length]

    peak = float(np.max(np.abs(mono)))
    if peak > 0.0:
        mono = (mono / peak) * 0.72
    return np.stack([mono, mono], axis=1)


def synthesize_noir_bgm(duration_sec: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Synthesize a dark vintage noir jazz/piano BGM loop with upright bass & vinyl crackle."""
    n = int(np.ceil(duration_sec * sr))
    t = np.arange(n, dtype=np.float64) / sr
    rng = np.random.default_rng(1938)

    # 8-second noir chord cycle: Dm9 -> Gm9 -> A7b9 -> Dm9 (2s per bar, 120 BPM swing feel)
    chords = [
        (73.42, [146.83, 174.61, 220.00, 261.63, 329.63]),  # Dm9
        (98.00, [196.00, 233.08, 293.66, 349.23, 440.00]),  # Gm9
        (55.00, [110.00, 138.59, 164.81, 196.00, 233.08]),  # A7b9
        (73.42, [146.83, 174.61, 220.00, 261.63, 329.63]),  # Dm9
    ]

    left = np.zeros(n, dtype=np.float64)
    right = np.zeros(n, dtype=np.float64)
    bar_sec = 2.0
    num_bars = int(np.ceil(duration_sec / bar_sec))

    for bar_idx in range(num_bars):
        b0 = int(bar_idx * bar_sec * sr)
        b1 = min(n, int((bar_idx + 1) * bar_sec * sr))
        if b1 <= b0:
            continue
        bt = np.arange(b1 - b0, dtype=np.float64) / sr
        bass_hz, notes = chords[bar_idx % len(chords)]

        # Warm walking upright bass (2 plucks per bar)
        bass = np.zeros_like(bt)
        for beat in range(4):
            beat_t = bt - beat * 0.5
            mask = beat_t >= 0.0
            step_mult = [1.0, 1.122, 1.189, 1.335][beat]
            env = np.where(mask, np.exp(-beat_t * 4.5), 0.0)
            freq = bass_hz * step_mult
            bass += env * (np.sin(2.0 * np.pi * freq * bt) + 0.3 * np.sin(4.0 * np.pi * freq * bt))

        # Melancholic vintage Rhodes / dark piano chord pad
        pad = np.zeros_like(bt)
        pad_env = np.exp(-bt * 0.9) * (1.0 - np.exp(-bt * 18.0))
        for idx, freq in enumerate(notes):
            detune = 1.0 + (idx - 2) * 0.0012
            pad += 0.22 * pad_env * (
                np.sin(2.0 * np.pi * freq * detune * bt)
                + 0.25 * np.sin(4.0 * np.pi * freq * bt)
            )

        left[b0:b1] += 0.42 * bass + 0.32 * pad
        right[b0:b1] += 0.42 * bass + 0.30 * np.roll(pad, 220)

    # Subtle 1930s vinyl crackle / room hiss
    hiss = rng.normal(0.0, 0.008, n)
    pops = (rng.random(n) < 0.00015).astype(np.float64) * rng.uniform(-0.18, 0.18, n)
    # Slow dramatic swell
    swell = 0.85 + 0.15 * np.sin(2.0 * np.pi * t / 18.0)

    left = (left * swell) + hiss + pops
    right = (right * swell) + hiss + pops

    stereo = np.stack([left, right], axis=1)
    peak = float(np.max(np.abs(stereo))) or 1.0
    return ((stereo / peak) * 0.65).astype(np.float32)


def _synth_sfx(sfx_type: SfxType, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Synthesize a crisp short noir SFX clip."""
    rng = np.random.default_rng(42)
    if sfx_type == "projector_click":
        dur = 0.14
        n = int(dur * sr)
        t = np.arange(n) / sr
        env = np.exp(-t * 48.0)
        sig = (rng.normal(0.0, 0.7, n) + np.sin(2.0 * np.pi * 1650.0 * t)) * env
    elif sfx_type == "stamp_slam":
        dur = 0.28
        n = int(dur * sr)
        t = np.arange(n) / sr
        thud = np.sin(2.0 * np.pi * (120.0 * np.exp(-t * 8.0)) * t) * np.exp(-t * 14.0)
        slap = rng.normal(0.0, 0.5, n) * np.exp(-t * 32.0)
        sig = 0.85 * thud + 0.45 * slap
    elif sfx_type == "low_boom":
        dur = 0.65
        n = int(dur * sr)
        t = np.arange(n) / sr
        freq = 68.0 * np.exp(-t * 1.8) + 28.0
        phase = 2.0 * np.pi * np.cumsum(freq) / sr
        sig = np.sin(phase) * np.exp(-t * 4.2) * (1.0 - np.exp(-t * 80.0))
    elif sfx_type == "record_scratch":
        dur = 0.24
        n = int(dur * sr)
        t = np.arange(n) / sr
        freq = 420.0 + 780.0 * np.sin(2.0 * np.pi * 9.0 * t)
        phase = 2.0 * np.pi * np.cumsum(freq) / sr
        sig = (0.65 * np.sin(phase) + 0.35 * rng.normal(0.0, 0.5, n)) * np.sin(np.pi * t / dur)
    elif sfx_type == "whoosh":
        dur = 0.32
        n = int(dur * sr)
        t = np.arange(n) / sr
        noise = rng.normal(0.0, 1.0, n)
        # Simple moving average for soft airy sweep
        kernel = np.ones(18) / 18.0
        soft = np.convolve(noise, kernel, mode="same")
        sig = soft * (np.sin(np.pi * t / dur) ** 1.5)
    else:
        return np.zeros((1, 2), dtype=np.float32)

    peak = float(np.max(np.abs(sig))) or 1.0
    sig = (sig / peak) * 0.55
    return np.stack([sig, sig], axis=1).astype(np.float32)


def synthesize_sfx_track(storyboard: StoryboardSpec, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Place shot-boundary SFX across the timeline."""
    total_samples = int(np.ceil(storyboard.total_duration * sr))
    track = np.zeros((total_samples, 2), dtype=np.float32)
    for shot in storyboard.shots:
        if shot.sfx == "none":
            continue
        clip = _synth_sfx(shot.sfx, sr=sr)
        idx = int(shot.start * sr)
        length = min(len(clip), total_samples - idx)
        if length > 0:
            track[idx : idx + length] += clip[:length]
    return np.clip(track, -0.95, 0.95)


def render_master_audio(
    storyboard: StoryboardSpec,
    output_wav: str | Path,
    *,
    bgm_relative_db: float = BGM_RELATIVE_DB,
    target_lufs: float = TARGET_LUFS,
) -> Path:
    """Synthesize per-role Voice buses + BGM (-24 dB) + SFX, mastering Narrator with >120Hz HPF & vintage EQ."""
    out = Path(output_wav)
    out.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        narrator_raw = tmp / "narrator_raw.wav"
        narrator_master = tmp / "narrator_master.wav"
        dialogue_raw = tmp / "dialogue_raw.wav"
        dialogue_master = tmp / "dialogue_master.wav"
        bgm_wav = tmp / "bgm.wav"
        sfx_wav = tmp / "sfx.wav"

        _write_stereo_wav(narrator_raw, synthesize_voice_track(storyboard, roles={"narrator"}))
        _write_stereo_wav(
            dialogue_raw,
            synthesize_voice_track(storyboard, roles={"naive", "skeptic"}),
        )
        _write_stereo_wav(bgm_wav, synthesize_noir_bgm(storyboard.total_duration))
        _write_stereo_wav(sfx_wav, synthesize_sfx_track(storyboard))

        # Narrator bus: mandatory >120Hz HPF (125Hz) + vintage radio EQ/compression + -14 LUFS
        clean_and_master_voice(
            narrator_raw,
            narrator_master,
            hpf_hz=125.0,
            target_lufs=target_lufs,
            vintage_narrator_eq=True,
            use_deepfilternet=False,
        )
        # Modern 2D Dialogue bus (Naive & Skeptic): clean voice without vintage radio EQ
        clean_and_master_voice(
            dialogue_raw,
            dialogue_master,
            hpf_hz=80.0,
            target_lufs=target_lufs,
            vintage_narrator_eq=False,
            use_deepfilternet=False,
        )

        # Mix Narrator + Modern Dialogue + BGM (-24 dB) + SFX (-10 dB) via FFmpeg
        # Master bus enforces -14 LUFS target and <= -1.5 dBTP true-peak ceiling
        # so AAC encoding always retains >= 1.0 dB true-peak headroom (zero clipping).
        filter_complex = (
            f"[0:a]volume=0dB[vn];"
            f"[1:a]volume=0dB[vd];"
            f"[2:a]volume={bgm_relative_db:.1f}dB[b];"
            f"[3:a]volume=-10dB[s];"
            f"[vn][vd][b][s]amix=inputs=4:duration=first:normalize=0,"
            f"loudnorm=I={target_lufs:.1f}:TP=-1.5:LRA=9,"
            f"alimiter=limit=0.84:level=false[out]"
        )
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(narrator_master),
                "-i",
                str(dialogue_master),
                "-i",
                str(bgm_wav),
                "-i",
                str(sfx_wav),
                "-filter_complex",
                filter_complex,
                "-map",
                "[out]",
                "-ar",
                str(SAMPLE_RATE),
                "-ac",
                "2",
                str(out),
            ],
            check=True,
            capture_output=True,
            text=True,
        )

    return out
