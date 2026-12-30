# Noir Shorts Factory

Automated dark-history YouTube Shorts / Reels production factory combining a **Blood** core validation & ML lifecycle engine, a **Bun 1.5 / strict TypeScript** pipeline orchestrator with **HeyGen HyperFrames** motion graphics, and a **Python (`uv`)** multi-tool audio/video compositor.

## Architecture

```text
noir-shorts-factory/
├── engine/                 # Blood Core Engine (spec validator, style anchor compiler, I2V linter, audio spec, ML registry)
├── registry/               # Single-source-of-truth storyboards & Model Registry (@champion vs @challenger)
├── orchestrator/           # Bun + strict TypeScript pipeline orchestrator, Firecrawl/ElevenLabs/Flux/Kling/Hedra adapters
├── templates/hyperframes/  # HeyGen HyperFrames 1080x1920 9:16 noir canvas & deterministic timeline template
├── media/                  # Python (uv) media pipeline (yt-dlp, faster-whisper, whisper.cpp, whisperX, DeepFilterNet, auto-editor, rembg, video-use, FFmpeg)
├── output/                 # Rendered MP4 short, shot frames, and ffprobe verification telemetry
└── .github/workflows/      # ML Lifecycle CI/CD (Blood check/lint/test/build/gate, Bun lint/check/fmt/test, Python ruff/pytest)
```

## Integrated Open-Source Tools & ML Lifecycle

| Stage | Tool / Project | Role in Pipeline |
| --- | --- | --- |
| **Core Engine & Registry** | [anomalyco/blood](https://github.com/anomalyco/blood) (`v0.0.28`) | Native compiled spec validator, style anchor compiler, I2V linter, audio spec, and `@champion`/`@challenger` Model Registry CLI |
| **Orchestration** | [Bun](https://bun.sh) (`v1.5+`) | Strict TypeScript pipeline runner, native `bun test`, `bun run check`, `bun run lint`, `bun run fmt` |
| **Research** | [firecrawl/firecrawl](https://github.com/firecrawl/firecrawl) | Web search & scraping (`/v1/search`, `/v1/scrape`) feeding 5-block dark-history storyboard synthesis |
| **Reference Study** | [yt-dlp/yt-dlp](https://github.com/yt-dlp/yt-dlp) | Reference video download & metadata extraction (`study_downloader.py`) |
| **Transcription** | [SYSTRAN/faster-whisper](https://github.com/SYSTRAN/faster-whisper) & [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) | Dual-backend reference speech transcription (`transcriber.py`) |
| **Forced Alignment** | [m-bain/whisperX](https://github.com/m-bain/whisperX) | Word-level forced alignment for exact 3–5 word `#FFD400` subtitle cues (`aligner.py`) |
| **Voice Cleaning & DSP** | [Rikorose/DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) | Denoising + Narrator `>120Hz` HPF, vintage compression, `-14 LUFS` mastering (`audio_cleaner.py`) |
| **Silence Removal** | [WyattBlue/auto-editor](https://github.com/WyattBlue/auto-editor) | Automatic pause removal keeping gaps `<0.15s` (`pause_remover.py`) |
| **Cutouts** | [danielgatis/rembg](https://github.com/danielgatis/rembg) | Character background removal for motion-graphics compositing (`bg_remover.py`) |
| **Smart Editing** | [browser-use/video-use](https://github.com/browser-use/video-use) | Prompt-driven transcript EDL & 30ms audio fades at cut boundaries (`video_editor.py`) |
| **Motion Graphics** | [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | Frame-accurate `1080x1920` HTML/CSS/JS noir composition (`templates/hyperframes/`) |
| **Final Compositor** | [FFmpeg/FFmpeg](https://github.com/FFmpeg/FFmpeg) | `1080x1920@30fps` H.264/MP4 encoding, 16mm grain, vignette, audio mix, and `ffprobe` verification (`compositor.py`) |

## Technical & Creative Spec (Enforced by Blood)

- **Canvas & Video:** `1080x1920` (9:16), `30fps`, `H.264/MP4`, pure `#000000` background, centered `1080x608` (16:9) video window.
- **Top Header Band:** Uppercase bold sans-serif white line 1 + parenthesized line 2 `(...)` in light gray/muted yellow.
- **Visual Treatment:** `8-12%` subtle 16mm film grain + soft edge vignette.
- **Subtitles:** `3-5` words max per screen, bold sans-serif with black outline/shadow, `#FFD400` non-stopword keyword highlight.
- **Pacing:** `75-105s` total duration, `220-280` words, `28-35` shots at `2.5-4.0s` each.
- **5-Block Narrative Structure:**
  1. **Dialogue Hook** (`0:00-0:08`) — Naive vs Skeptic (Style 1: Modern 2D cartoon, `--no photorealistic, 3d render`)
  2. **Historical Anchor** (`0:08-0:25`) — Year / Place / Person (Style 2: 1930s Fleischer Rubber Hose, `--no modern colors, 3d, smooth digital art`)
  3. **Conflict & Cold Data Analogy** (`0:25-0:55`) — Style 2 Rubber Hose
  4. **Present / Global Connection** (`0:55-1:15`) — Style 2 Rubber Hose
  5. **Closing & CTA** (`1:15-end`) — Style 1 Modern 2D return
- **I2V Motion Prompt Linter:** enforces single action + single camera move per shot.
- **Audio Spec:** 3 ElevenLabs voices (`Naive`, `Skeptic`, `Narrator` with `>120Hz` HPF + vintage compression, stability `0.40-0.50`, similarity `0.75`), dark jazz/swing BGM at `-22` to `-26 dB` relative to `-6 dB` / `-14 LUFS` voice, SFX at least once every `2-3` shots, `<0.15s` silence gaps.

---

## Quickstart

### 1. Blood Core Engine (`engine/`)

Requires [Blood](https://blood-lang.org) (`v0.0.28+`):

```bash
cd engine
blood check
blood lint
blood test
mkdir -p target && blood build -o target/noir-engine
```

CLI usage:

```bash
# Validate storyboard against full technical, header, 5-block, style, I2V, SFX cadence, and audio specs
./engine/target/noir-engine validate-spec registry/sample_teflon_c8.json

# Compile Style 1 / Style 2 anchors + negative suffixes and lint all I2V prompts
./engine/target/noir-engine compile-styles registry/sample_teflon_c8.json

# Generate Markdown storyboard table
./engine/target/noir-engine storyboard-table registry/sample_teflon_c8.json

# Print canonical Audio Spec JSON
./engine/target/noir-engine audio-spec

# Model Registry & ML Lifecycle (@champion vs @challenger)
./engine/target/noir-engine registry status registry/model_registry.json
./engine/target/noir-engine registry register registry/model_registry.json run_13 noir-pipeline-v1.3 0.96 0.97 "Notes"
./engine/target/noir-engine registry promote registry/model_registry.json
./engine/target/noir-engine registry rollback registry/model_registry.json run_10
```

### 2. Bun Orchestrator & HyperFrames (`orchestrator/`, `templates/hyperframes/`)

Requires [Bun](https://bun.sh) (`v1.5+`):

```bash
bun install
bun run lint
bun run check
bun run fmt
bun test

# Run full offline E2E pipeline (Blood validation -> HyperFrames manifest -> Model Registry gate)
bun run pipeline run --topic "Teflon C8 1998 Parkersburg DuPont" --offline --promote

# Run full E2E pipeline including Python FFmpeg MP4 render
bun run pipeline run --topic "Teflon C8 1998 Parkersburg DuPont" --offline --render

# Model Registry CLI (backed by Blood engine + registry/model_registry.json)
bun run registry status
bun run registry promote
bun run registry rollback --run-id run_10
```

Open `templates/hyperframes/index.html` in any browser (or render via HeyGen HyperFrames CLI) to preview the `1080x1920` 9:16 composition driven by `templates/hyperframes/hyperframes.json`.

### 3. Python Media Pipeline (`media/`)

Requires [`uv`](https://docs.astral.sh/uv/) and `ffmpeg`:

```bash
cd media
uv sync --extra dev
uv run ruff check src tests
uv run pytest -v

# Check installed media tool backends
uv run noir-media status

# Render the canonical 90s 1080x1920@30fps H.264/MP4 dark-history short from registry/sample_teflon_c8.json
uv run noir-media render-sample --storyboard ../registry/sample_teflon_c8.json --output ../output/teflon_c8_short.mp4

# Verify rendered MP4 telemetry with ffprobe
uv run noir-media verify ../output/teflon_c8_short.mp4
```

### 4. Environment Variables (Live API Mode)

All external API adapters support deterministic offline fallback when keys are unset. To enable live API calls, export:

```bash
export FIRECRAWL_API_KEY="fc-..."     # Firecrawl research (/v1/search, /v1/scrape)
export ELEVENLABS_API_KEY="..."       # ElevenLabs 3-voice synthesis + word timestamps
export FAL_KEY="..."                  # Flux / Fal.ai Style 1 & Style 2 image generation
export KLING_API_KEY="..."            # Kling / Hailuo / Runway I2V video generation
export HEDRA_API_KEY="..."            # Hedra / Sync Labs lip-sync (Blocks 1 & 5)
```

## AI Software Factory Architecture (Mastra)

This repository is built and operated using the [Mastra AI Software Factory](https://mastra.ai/articles/what-is-ai-software-factory) architecture across all four foundational approaches:

1. **Goal-Driven Execution** — work items carry explicit `acceptance_criteria` and target specs validated deterministically by Blood, Bun, and FFprobe.
2. **Staged Automation (6-Stage State Machine)** — enforced natively by `engine/factory.blood`:
   - `intake` -> `triage` -> `planning` -> `building` -> `review` -> `done`
   - Explicit **`review` -> `building` feedback loop** when independent review sessions return defects; illegal stage skips (`intake -> building`, `planning -> done`, `building -> done`) are rejected.
3. **Learning Infrastructure** — `factory/learning/memory.json` records repo conventions, recurring failure patterns, and `@champion` promotion lessons, injecting them into `triage` & `planning` and requiring `lessons_recorded` before `done`.
4. **Human Workflow Redesign** — **Work Board** (6 columns) + separate **Review Board** with **independent review sessions** (`review_session_id != building_session_id`), **Context Follows the Task** (`intake_source` + `context_trail`), and human approval gates (`triage_approved`, `plan_approved`, `review_approved`) with `--human-gate` pause/resume and `--auto-approve` CI modes.

### Blood Factory CLI

```bash
./engine/target/noir-engine factory validate-work-item registry/factory_sample_item.json
./engine/target/noir-engine factory validate-transition review done registry/factory_sample_item.json
./engine/target/noir-engine factory validate-board factory/blood_board.json
```

### Bun Factory Runtime & Dashboard

```bash
bun run factory intake --source github --title "Teflon C8 1998"
bun run factory run --auto-approve
bun run factory run --human-gate --factory-dir /tmp/my-factory
bun run factory run --auto-approve --simulate-review-loop
bun run factory approve <work-id> --stage planning
bun run factory dashboard
bun run factory export-dashboard --out output/factory_dashboard.html
```

## ML Lifecycle & Model Registry (`registry/`)

`registry/model_registry.json` tracks experiment runs (`run_10`, `run_11`, `run_12`, ...) with `@champion` and `@challenger` tags. Promotion requires the challenger to beat the current champion on both AUC and quality score thresholds; rollback moves the `@champion` tag back to any prior verified run instantly. CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit/integration tests, native build, storyboard validation, and registry promotion/rollback gates on every push and PR.
