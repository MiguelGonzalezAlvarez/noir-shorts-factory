"""Voice noise cleaning & Noir narrator mastering adapter.

Integrates `Rikorose/DeepFilterNet` (`df.enhance` Python API or `deepFilter` CLI)
followed by FFmpeg narrator mastering:
- >120Hz high-pass filter (`highpass=f=125`)
- Vintage broadcast EQ + compression (`acompressor`)
- Loudness normalization (`loudnorm=I=-14:TP=-1.5:LRA=9`)
"""

from __future__ import annotations

import importlib.util
import shutil
import subprocess
import tempfile
from pathlib import Path

from noir_media.config import NARRATOR_HPF_HZ, SAMPLE_RATE, TARGET_LUFS
from noir_media.models import AdapterResult


def is_deepfilternet_available() -> bool:
    """Return True if DeepFilterNet Python module (`df.enhance`) or `deepFilter` CLI is installed."""
    if shutil.which("deepFilter"):
        return True
    return importlib.util.find_spec("df") is not None


def _run_deepfilternet(input_wav: Path, denoised_wav: Path) -> str | None:
    """Run DeepFilterNet via Python API or CLI; return backend label if successful."""
    try:
        from df.enhance import enhance, init_df, load_audio, save_audio

        model, df_state, _ = init_df()
        audio, _ = load_audio(str(input_wav), sr=df_state.sr())
        enhanced = enhance(model, df_state, audio)
        save_audio(str(denoised_wav), enhanced, sr=df_state.sr())
        if denoised_wav.is_file():
            return "df.enhance:DeepFilterNet3"
    except Exception:
        pass

    cli = shutil.which("deepFilter")
    if cli:
        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                subprocess.run(
                    [cli, "-o", tmpdir, str(input_wav)],
                    check=True,
                    capture_output=True,
                    text=True,
                )
                candidates = list(Path(tmpdir).glob("*.wav"))
                if candidates:
                    shutil.copy2(candidates[0], denoised_wav)
                    return f"deepFilter:{cli}"
        except Exception:
            pass
    return None


def clean_and_master_voice(
    input_audio: str | Path,
    output_audio: str | Path,
    *,
    hpf_hz: float = NARRATOR_HPF_HZ,
    target_lufs: float = TARGET_LUFS,
    vintage_narrator_eq: bool = True,
    use_deepfilternet: bool = True,
) -> AdapterResult:
    """Clean background noise (DeepFilterNet or FFmpeg afftdn) and apply narrator HPF + compression."""
    src = Path(input_audio)
    dst = Path(output_audio)
    dst.parent.mkdir(parents=True, exist_ok=True)

    if not src.is_file():
        return AdapterResult(
            tool="DeepFilterNet",
            backend="none",
            success=False,
            message=f"Input audio not found: {src}",
        )

    dfn_backend: str | None = None
    work_input = src
    tmp_dir_ctx = tempfile.TemporaryDirectory()
    try:
        tmp_dir = Path(tmp_dir_ctx.name)
        if use_deepfilternet and is_deepfilternet_available():
            denoised = tmp_dir / "dfn_clean.wav"
            dfn_backend = _run_deepfilternet(src, denoised)
            if dfn_backend and denoised.is_file():
                work_input = denoised

        filters: list[str] = []
        if not dfn_backend:
            # Graceful fallback denoiser when DeepFilterNet weights/package are not installed
            filters.append("afftdn=nf=-25")

        # Mandatory >120Hz narrator high-pass filter
        filters.append(f"highpass=f={hpf_hz:.1f}:poles=2")

        if vintage_narrator_eq:
            # Vintage noir documentary voice character: warm chest + crisp mid presence + rolled-off hiss
            filters.extend(
                [
                    "equalizer=f=240:t=q:w=1.2:g=2.0",
                    "equalizer=f=2800:t=q:w=1.4:g=2.5",
                    "lowpass=f=9500",
                    "acompressor=threshold=-20dB:ratio=3.2:attack=8:release=110:makeup=3",
                ]
            )

        filters.append(f"loudnorm=I={target_lufs:.1f}:TP=-1.5:LRA=9")
        filters.append("alimiter=limit=0.84:level=false")
        filter_chain = ",".join(filters)

        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            str(work_input),
            "-af",
            filter_chain,
            "-ar",
            str(SAMPLE_RATE),
            "-ac",
            "2",
            str(dst),
        ]
        subprocess.run(cmd, check=True, capture_output=True, text=True)

        return AdapterResult(
            tool="DeepFilterNet",
            backend=dfn_backend or "ffmpeg:afftdn+hpf+vintage_comp",
            success=True,
            used_fallback=dfn_backend is None,
            output_path=str(dst),
            metadata={
                "hpf_hz": hpf_hz,
                "target_lufs": target_lufs,
                "vintage_narrator_eq": vintage_narrator_eq,
                "filter_chain": filter_chain,
            },
            message=f"Mastered voice audio to {dst} (HPF>{hpf_hz:.0f}Hz, {target_lufs:.0f} LUFS)",
        )
    finally:
        tmp_dir_ctx.cleanup()
