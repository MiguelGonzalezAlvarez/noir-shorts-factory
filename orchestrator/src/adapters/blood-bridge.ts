import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  BLOCK_NAMES,
  type BlockId,
  type Storyboard,
  StoryboardSchema,
  type StyleId,
  countWords,
} from "../schemas/storyboard.ts";

export const STYLE_SUFFIXES: Record<StyleId, string> = {
  modern_2d:
    "Modern 2D flat editorial cartoon illustration, clean bold ink outlines, warm muted palette, subtle paper texture, 16:9 composition --no photorealistic, 3d render",
  rubber_hose_1930s:
    "1930s Fleischer Studios rubber hose vintage cartoon animation, sepia monochrome ink and halftone grain, expressive pie-cut eyes, dark noir shadows, 16:9 composition --no modern colors, 3d, smooth digital art",
};

export interface I2VLintResult {
  valid: boolean;
  errors: string[];
  detectedCameraMoves: string[];
}

export interface ValidationMetrics {
  shotCount: number;
  totalDurationSec: number;
  wordCount: number;
  blocksPresent: BlockId[];
  sfxShotCount: number;
  complianceScore: number;
}

export interface BloodValidationResult {
  valid: boolean;
  engineSource: "blood" | "fallback";
  errors: string[];
  warnings: string[];
  metrics: ValidationMetrics;
}

export interface BloodBridgeOptions {
  repoRoot?: string;
  binaryPath?: string;
  preferFallback?: boolean;
}

const CAMERA_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: "push_in", regex: /\b(push[\s-]?in|dolly[\s-]?in|zoom[\s-]?in)\b/i },
  { name: "zoom_out", regex: /\b(zoom[\s-]?out|pull[\s-]?back|dolly[\s-]?out)\b/i },
  { name: "pan_left", regex: /\bpan[\s-]?left\b/i },
  { name: "pan_right", regex: /\bpan[\s-]?right\b/i },
  { name: "tilt", regex: /\b(tilt[\s-]?up|tilt[\s-]?down)\b/i },
  { name: "orbit", regex: /\b(orbit|360|spin\s+around|whip[\s-]?pan)\b/i },
  { name: "static_hold", regex: /\b(static\s+camera|locked[\s-]?off|static\s+hold)\b/i },
];

const MULTI_ACTION_CONJUNCTIONS =
  /\b(and\s+then|while\s+simultaneously|suddenly\s+cuts\s+to|followed\s+by\s+a\s+second)\b/i;

export function compileStyleAnchor(
  style: StyleId,
  basePrompt: string,
  characterRef?: string,
): string {
  const cleanBase = basePrompt.trim().replace(/\s+/g, " ");
  const suffix = STYLE_SUFFIXES[style];
  const withChar = characterRef ? `${characterRef.trim()}, ${cleanBase}` : cleanBase;

  const mandatoryNoTag =
    style === "modern_2d"
      ? "--no photorealistic, 3d render"
      : "--no modern colors, 3d, smooth digital art";

  if (withChar.includes(mandatoryNoTag)) {
    return withChar;
  }
  return `${withChar}, ${suffix}`;
}

export function lintI2VMotionPrompt(prompt: string): I2VLintResult {
  const errors: string[] = [];
  const trimmed = prompt.trim();

  if (trimmed.length < 10) {
    errors.push("I2V motion prompt is too short (minimum 10 characters).");
  }

  const detectedCameraMoves = CAMERA_PATTERNS.filter((p) => p.regex.test(trimmed)).map(
    (p) => p.name,
  );

  if (detectedCameraMoves.length === 0) {
    errors.push(
      "I2V motion prompt must declare exactly one explicit camera move (e.g., slow push-in, pan left, static hold).",
    );
  } else if (detectedCameraMoves.length > 1) {
    errors.push(
      `I2V motion prompt violates single-camera-move rule (detected: ${detectedCameraMoves.join(", ")}).`,
    );
  }

  if (MULTI_ACTION_CONJUNCTIONS.test(trimmed)) {
    errors.push(
      "I2V motion prompt violates single-action rule (avoid chained or simultaneous multi-actions).",
    );
  }

  const clauseSeparators = trimmed.split(";").filter((part) => part.trim().length > 0);
  if (clauseSeparators.length > 2) {
    errors.push(
      "I2V motion prompt has too many clauses; keep to 1 subject action + 1 camera move.",
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    detectedCameraMoves,
  };
}

export function discoverBloodBinary(repoRoot: string, explicitPath?: string): string | null {
  const envPath = process.env.BLOOD_ENGINE_BIN;
  const candidates = [
    explicitPath,
    envPath,
    resolve(repoRoot, "engine/target/noir-engine"),
    resolve(repoRoot, "engine/noir-engine"),
    resolve(repoRoot, "engine/target/release/noir-engine"),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function validateStoryboardLocal(storyboard: Storyboard): BloodValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const parsed = StoryboardSchema.safeParse(storyboard);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issue.path.join(".")}: ${issue.message}`);
    }
  }

  const blocksPresentSet = new Set<BlockId>();
  let totalWords = 0;
  let sfxShotCount = 0;

  for (const shot of storyboard.shots) {
    blocksPresentSet.add(shot.block);
    totalWords += countWords(shot.narration);
    if (shot.sfxCue) {
      sfxShotCount += 1;
    }

    // Style enforcement: Block 1 & 5 -> modern_2d; Block 2, 3, 4 -> rubber_hose_1930s
    const expectedStyle: StyleId =
      shot.block === 1 || shot.block === 5 ? "modern_2d" : "rubber_hose_1930s";
    if (shot.style !== expectedStyle) {
      errors.push(
        `Shot ${shot.shotNumber} (Block ${shot.block}) must use style '${expectedStyle}', got '${shot.style}'.`,
      );
    }

    // Mandatory style negative prompt suffix check
    const requiredNoTag =
      shot.style === "modern_2d"
        ? "--no photorealistic, 3d render"
        : "--no modern colors, 3d, smooth digital art";
    if (!shot.imagePromptEn.includes(requiredNoTag)) {
      errors.push(
        `Shot ${shot.shotNumber} imagePromptEn missing mandatory style suffix '${requiredNoTag}'.`,
      );
    }

    // I2V single-action + single-camera-move lint
    const i2vLint = lintI2VMotionPrompt(shot.i2vMotionPromptEn);
    if (!i2vLint.valid) {
      for (const err of i2vLint.errors) {
        errors.push(`Shot ${shot.shotNumber} I2V: ${err}`);
      }
    }

    // Subtitle checks
    for (const cue of shot.subtitles) {
      const cueWords = countWords(cue.text);
      if (cueWords > 5) {
        errors.push(
          `Shot ${shot.shotNumber} subtitle '${cue.text}' exceeds 5-word maximum (${cueWords} words).`,
        );
      }
      if (!cue.text.toLowerCase().includes(cue.highlightWord.toLowerCase())) {
        warnings.push(
          `Shot ${shot.shotNumber} highlightWord '${cue.highlightWord}' not found verbatim in subtitle '${cue.text}'.`,
        );
      }
    }
  }

  const allBlocks: BlockId[] = [1, 2, 3, 4, 5];
  for (const b of allBlocks) {
    if (!blocksPresentSet.has(b)) {
      errors.push(`Missing mandatory narrative block ${b}.`);
    }
  }

  if (totalWords < 220 || totalWords > 280) {
    errors.push(`Total narration word count (${totalWords}) outside [220, 280] target range.`);
  }

  if (storyboard.audio.profiles.narrator.highPassHz < 120) {
    errors.push("Narrator voice profile must enforce high-pass filter >= 120Hz.");
  }

  const minExpectedSfx = Math.floor(storyboard.shots.length / 3);
  if (sfxShotCount < minExpectedSfx) {
    warnings.push(
      `SFX density is low (${sfxShotCount} cues across ${storyboard.shots.length} shots; target every 2-3 shots).`,
    );
  }

  const penalty = errors.length * 0.1 + warnings.length * 0.02;
  const complianceScore = Number(Math.max(0, Math.min(1, 1 - penalty)).toFixed(4));

  return {
    valid: errors.length === 0,
    engineSource: "fallback",
    errors,
    warnings,
    metrics: {
      shotCount: storyboard.shots.length,
      totalDurationSec: storyboard.totalDurationSec,
      wordCount: totalWords,
      blocksPresent: Array.from(blocksPresentSet).sort((a, b) => a - b),
      sfxShotCount,
      complianceScore,
    },
  };
}

export function toBloodEnginePayload(storyboard: Storyboard): Record<string, unknown> {
  const speakerName = (speaker: string): string =>
    speaker === "naive" ? "Naive" : speaker === "skeptic" ? "Skeptic" : "Narrator";

  const blocks: BlockId[] = [1, 2, 3, 4, 5];
  const blockEntries = blocks.map((blockIdx) => {
    const blockShots = storyboard.shots.filter((s) => s.block === blockIdx);
    const startSec = blockShots[0]?.startSec ?? 0;
    const endSec = blockShots[blockShots.length - 1]?.endSec ?? startSec;
    return {
      block_index: blockIdx,
      name: BLOCK_NAMES[blockIdx],
      start_sec: startSec,
      end_sec: endSec,
      required_elements: [BLOCK_NAMES[blockIdx]],
      summary: blockShots
        .map((s) => s.narration)
        .join(" ")
        .slice(0, 140),
    };
  });

  return {
    id: storyboard.id,
    title_line_1: storyboard.titleLine1,
    title_line_2: storyboard.titleLine2,
    topic: storyboard.topic,
    language: storyboard.language,
    tech_spec: {
      width: storyboard.canvas.width,
      height: storyboard.canvas.height,
      aspect_ratio: "9:16",
      fps: storyboard.canvas.fps,
      codec: "H.264",
      container: storyboard.canvas.container,
      background_hex: storyboard.canvas.backgroundHex,
      window_width: storyboard.canvas.videoWindow.width,
      window_height: storyboard.canvas.videoWindow.height,
      window_aspect: "16:9",
      window_centered: storyboard.canvas.videoWindow.centered,
      film_grain_pct: Number((storyboard.canvas.filmGrainOpacity * 100).toFixed(1)),
      vignette_enabled: storyboard.canvas.vignetteEnabled,
      subtitle_max_words: 5,
      subtitle_highlight_hex: storyboard.canvas.subtitleHighlightHex,
      target_duration_sec: storyboard.totalDurationSec,
    },
    audio_spec: {
      voices: [
        {
          role: "Naive",
          provider: "ElevenLabs",
          voice_name: storyboard.audio.profiles.naive.voiceId,
          stability: storyboard.audio.profiles.naive.stability,
          similarity_boost: storyboard.audio.profiles.naive.similarityBoost,
          high_pass_hz: storyboard.audio.profiles.naive.highPassHz,
          vintage_compression: storyboard.audio.profiles.naive.vintageCompression,
        },
        {
          role: "Skeptic",
          provider: "ElevenLabs",
          voice_name: storyboard.audio.profiles.skeptic.voiceId,
          stability: storyboard.audio.profiles.skeptic.stability,
          similarity_boost: storyboard.audio.profiles.skeptic.similarityBoost,
          high_pass_hz: storyboard.audio.profiles.skeptic.highPassHz,
          vintage_compression: storyboard.audio.profiles.skeptic.vintageCompression,
        },
        {
          role: "Narrator",
          provider: "ElevenLabs",
          voice_name: storyboard.audio.profiles.narrator.voiceId,
          stability: storyboard.audio.profiles.narrator.stability,
          similarity_boost: storyboard.audio.profiles.narrator.similarityBoost,
          high_pass_hz: storyboard.audio.profiles.narrator.highPassHz,
          vintage_compression: storyboard.audio.profiles.narrator.vintageCompression,
        },
      ],
      bgm_genre: storyboard.audio.bgmGenre,
      bgm_level_db: storyboard.audio.bgmRelativeDb,
      voice_peak_db: storyboard.audio.voicePeakDb,
      voice_lufs: storyboard.audio.voiceTargetLufs,
      sfx_cadence_shots: storyboard.audio.sfxIntervalShots,
      max_silence_gap_sec: storyboard.audio.maxSilenceGapSec,
    },
    blocks: blockEntries,
    shots: storyboard.shots.map((shot) => ({
      shot_id: shot.shotNumber,
      block_index: shot.block,
      start_sec: shot.startSec,
      end_sec: shot.endSec,
      speaker: speakerName(shot.speaker),
      narration: shot.narration,
      subtitle_text: shot.subtitles[0]?.text ?? shot.narration.split(/\s+/).slice(0, 4).join(" "),
      highlight_word: shot.subtitles[0]?.highlightWord ?? "",
      style: shot.style === "modern_2d" ? "Modern" : "RubberHose",
      image_prompt_en: shot.imagePromptEn,
      i2v_motion_prompt_en: shot.i2vMotionPromptEn,
      sfx: shot.sfxCue ?? "",
    })),
  };
}

export class BloodCoreBridge {
  private readonly repoRoot: string;
  private readonly binaryPath: string | null;
  private readonly preferFallback: boolean;

  constructor(options: BloodBridgeOptions = {}) {
    this.repoRoot = options.repoRoot ?? process.cwd();
    this.preferFallback = options.preferFallback ?? false;
    this.binaryPath = this.preferFallback
      ? null
      : discoverBloodBinary(this.repoRoot, options.binaryPath);
  }

  getBinaryPath(): string | null {
    return this.binaryPath;
  }

  async validateStoryboard(
    storyboard: Storyboard,
    storyboardFilePath?: string,
  ): Promise<BloodValidationResult> {
    const localResult = validateStoryboardLocal(storyboard);

    if (!this.binaryPath) {
      return localResult;
    }

    const bloodInputPath =
      storyboardFilePath &&
      storyboardFilePath.endsWith(".blood.json") &&
      existsSync(storyboardFilePath)
        ? storyboardFilePath
        : join(tmpdir(), `${storyboard.id}.blood.json`);

    if (!storyboardFilePath || !storyboardFilePath.endsWith(".blood.json")) {
      writeFileSync(
        bloodInputPath,
        `${JSON.stringify(toBloodEnginePayload(storyboard), null, 2)}\n`,
        "utf-8",
      );
    }

    try {
      const proc = Bun.spawn([this.binaryPath, "validate-spec", bloodInputPath], {
        cwd: this.repoRoot,
        stdout: "pipe",
        stderr: "pipe",
      });
      const exitCode = await proc.exited;
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();

      if (exitCode === 0) {
        return {
          ...localResult,
          engineSource: "blood",
        };
      }

      const bloodError = (stderr || stdout).trim() || `Blood engine exited with code ${exitCode}`;
      return {
        ...localResult,
        valid: false,
        engineSource: "blood",
        errors: [...localResult.errors, `Blood engine: ${bloodError}`],
      };
    } catch {
      return localResult;
    }
  }

  async runBloodSubcommand(args: string[]): Promise<{
    ok: boolean;
    engineSource: "blood" | "fallback";
    stdout: string;
    stderr: string;
  }> {
    if (!this.binaryPath) {
      return {
        ok: false,
        engineSource: "fallback",
        stdout: "",
        stderr: "Blood engine binary not built yet; using TypeScript fallback.",
      };
    }
    const proc = Bun.spawn([this.binaryPath, ...args], {
      cwd: this.repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    return {
      ok: exitCode === 0,
      engineSource: "blood",
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    };
  }

  compileStyle(style: StyleId, basePrompt: string, characterRef?: string): string {
    return compileStyleAnchor(style, basePrompt, characterRef);
  }

  lintI2V(motionPrompt: string): I2VLintResult {
    return lintI2VMotionPrompt(motionPrompt);
  }
}
