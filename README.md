# Noir Shorts Factory

Automated dark-history YouTube Shorts / Reels production factory built around a **Blood** core validation & ML lifecycle engine, a **Bun/TypeScript** pipeline orchestrator with **HeyGen HyperFrames** motion graphics, and a **Python (`uv`)** multi-tool audio/video compositor.

## Architecture

```text
noir-shorts-factory/
├── engine/                 # Blood Core Engine (spec validator, style anchor compiler, I2V linter, audio spec, ML registry)
├── registry/               # Model Registry (@champion vs @challenger) & validated sample storyboards
├── orchestrator/           # Bun + strict TypeScript pipeline orchestrator & API adapters
├── templates/hyperframes/  # HeyGen HyperFrames 1080x1920 9:16 noir canvas & motion graphics template
├── media/                  # Python (uv) media pipeline (yt-dlp, faster-whisper, whisperX, DeepFilterNet, auto-editor, rembg, FFmpeg)
└── .github/workflows/      # ML Lifecycle CI/CD (lint, check, test, build, validation gate)
```

## Technical & Creative Spec (Enforced by Blood)

- **Canvas & Video:** `1080x1920` (9:16), `30fps`, `H.264/MP4`, pure `#000000` background, centered `1080x608` (16:9) video window.
- **Visual Treatment:** `8-12%` 16mm film grain overlay + soft edge vignette.
- **Subtitles:** `3-5` words max per screen, bold sans-serif with hard outline/shadow, `#FFD400` keyword highlight.
- **Pacing:** `75-105s` total duration, `220-280` words, `28-35` shots at `2.5-4.0s` each.
- **5-Block Narrative Structure:**
  1. **Dialogue Hook** (`0:00-0:08`) — Naive vs Skeptic (Style 1: Modern 2D cartoon, `--no photorealistic, 3d render`)
  2. **Historical Anchor** (`0:08-0:25`) — Year / Place / Person (Style 2: 1930s Fleischer Rubber Hose, `--no modern colors, 3d, smooth digital art`)
  3. **Conflict & Cold Data Analogy** (`0:25-0:55`) — Style 2 Rubber Hose
  4. **Present / Global Connection** (`0:55-1:15`) — Style 2 Rubber Hose
  5. **Closing & CTA** (`1:15-end`) — Style 1 Modern 2D return
- **I2V Motion Prompt Linter:** enforces single action + single camera move per shot.
- **Audio Spec:** 3 ElevenLabs voices (`Naive`, `Skeptic`, `Narrator` with `>120Hz` HPF + vintage compression, stability `0.40-0.50`, similarity `0.75`), dark jazz/swing BGM at `-22` to `-26 dB` relative to `-6 dB` / `-14 LUFS` voice, SFX every `2-3` shots, `<0.15s` silence gaps.

## Blood Core Engine (`engine/`)

Requires [Blood](https://blood-lang.org) (`v0.0.28+`):

```bash
cd engine
blood check
blood lint
blood test
blood build -o target/noir-engine
```

### CLI Usage

```bash
# Validate storyboard against full technical, 5-block, style, I2V, and audio specs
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

## ML Lifecycle & Model Registry (`registry/`)

`registry/model_registry.json` tracks experiment runs (`run_10`, `run_11`, `run_12`, ...) with `@champion` and `@challenger` tags. Promotion requires the challenger to beat the current champion on both AUC and quality score thresholds; rollback moves the `@champion` tag back to any prior verified run instantly.
