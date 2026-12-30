# Noir Media Pipeline (`noir-media`)

Python (`uv`-managed) audio/video processing pipeline for **Noir Shorts Factory**.

Integrates:
- `yt-dlp/yt-dlp` (`study_downloader.py`): Reference video download & metadata study
- `SYSTRAN/faster-whisper` & `ggml-org/whisper.cpp` (`transcriber.py`): Dual-backend speech transcription
- `m-bain/whisperX` (`aligner.py`): Word-level forced alignment & 3-5 word `#FFD400` subtitle chunking
- `Rikorose/DeepFilterNet` (`audio_cleaner.py`): Voice denoising, >120Hz narrator HPF, vintage compression & -14 LUFS loudness normalization
- `WyattBlue/auto-editor` (`pause_remover.py`): Silence/pause removal keeping gaps <0.15s
- `danielgatis/rembg` (`bg_remover.py`): Background removal for character cutouts over motion graphics
- `browser-use/video-use` (`video_editor.py`): Prompt-driven transcript-based smart cutting with 30ms audio fades at cut boundaries
- `FFmpeg/FFmpeg` (`compositor.py`): Final 1080x1920, 30fps, H.264/MP4 compositor
