import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { Storyboard } from "../schemas/storyboard.ts";

export const HyperFramesManifestSchema = z.object({
  compositionId: z.string().min(1),
  framework: z.literal("heygen-com/hyperframes"),
  width: z.literal(1080),
  height: z.literal(1920),
  fps: z.literal(30),
  durationSec: z.number().positive(),
  backgroundHex: z.literal("#000000"),
  header: z.object({
    line1: z.string().min(1),
    line2: z.string().min(1),
    line2ColorHex: z.enum(["#D4C46A", "#B8B8B8"]),
  }),
  videoWindow: z.object({
    width: z.literal(1080),
    height: z.literal(608),
    topPx: z.literal(656),
    filmGrainOpacity: z.number().min(0.08).max(0.12),
    vignetteEnabled: z.literal(true),
  }),
  subtitleStyle: z.object({
    maxWordsPerScreen: z.literal(5),
    textColorHex: z.literal("#FFFFFF"),
    highlightColorHex: z.literal("#FFD400"),
  }),
  clips: z.array(
    z.object({
      id: z.string().min(1),
      shotNumber: z.number().int().positive(),
      trackIndex: z.number().int().nonnegative(),
      startSec: z.number().nonnegative(),
      durationSec: z.number().positive(),
      style: z.enum(["modern_2d", "rubber_hose_1930s"]),
      speaker: z.enum(["naive", "skeptic", "narrator"]),
      cameraMove: z.string().min(1),
      mediaSrc: z.string().min(1),
      captionLabel: z.string().min(1),
    }),
  ),
  subtitles: z.array(
    z.object({
      id: z.string().min(1),
      text: z.string().min(1),
      highlightWord: z.string().min(1),
      startSec: z.number().nonnegative(),
      endSec: z.number().positive(),
    }),
  ),
});

export type HyperFramesManifest = z.infer<typeof HyperFramesManifestSchema>;

export interface HyperFramesAuditResult {
  valid: boolean;
  errors: string[];
  compositionId: string | null;
}

export function buildHyperFramesManifest(storyboard: Storyboard): HyperFramesManifest {
  const line2ColorHex = storyboard.canvas.headerLine2Mode === "light_gray" ? "#B8B8B8" : "#D4C46A";

  const clips = storyboard.shots.map((shot) => ({
    id: `clip-${String(shot.shotNumber).padStart(2, "0")}`,
    shotNumber: shot.shotNumber,
    trackIndex: 0,
    startSec: shot.startSec,
    durationSec: shot.durationSec,
    style: shot.style,
    speaker: shot.speaker,
    cameraMove: shot.cameraMove,
    mediaSrc: `../../output/clips/shot_${String(shot.shotNumber).padStart(2, "0")}.png`,
    captionLabel: `SHOT ${String(shot.shotNumber).padStart(2, "0")} · B${shot.block} · ${shot.style === "modern_2d" ? "MODERN 2D" : "1930s RUBBER HOSE"}`,
  }));

  const subtitles = storyboard.shots.flatMap((shot) =>
    shot.subtitles.map((cue, idx) => ({
      id: `sub-${shot.shotNumber}-${idx + 1}`,
      text: cue.text,
      highlightWord: cue.highlightWord,
      startSec: cue.startSec,
      endSec: cue.endSec,
    })),
  );

  return HyperFramesManifestSchema.parse({
    compositionId: "noir-shorts-factory",
    framework: "heygen-com/hyperframes",
    width: 1080,
    height: 1920,
    fps: 30,
    durationSec: storyboard.totalDurationSec,
    backgroundHex: "#000000",
    header: {
      line1: storyboard.titleLine1,
      line2: storyboard.titleLine2,
      line2ColorHex,
    },
    videoWindow: {
      width: 1080,
      height: 608,
      topPx: 656,
      filmGrainOpacity: storyboard.canvas.filmGrainOpacity,
      vignetteEnabled: true,
    },
    subtitleStyle: {
      maxWordsPerScreen: 5,
      textColorHex: "#FFFFFF",
      highlightColorHex: "#FFD400",
    },
    clips,
    subtitles,
  });
}

export function writeHyperFramesManifest(
  manifest: HyperFramesManifest,
  templateDir: string,
): string {
  mkdirSync(templateDir, { recursive: true });
  const targetPath = resolve(templateDir, "hyperframes.json");
  writeFileSync(targetPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
  return targetPath;
}

export function auditHyperFramesTemplate(templateDir: string): HyperFramesAuditResult {
  const errors: string[] = [];
  const htmlPath = resolve(templateDir, "index.html");
  const cssPath = resolve(templateDir, "styles.css");
  const jsPath = resolve(templateDir, "timeline.js");
  const jsonPath = resolve(templateDir, "hyperframes.json");

  for (const filePath of [htmlPath, cssPath, jsPath, jsonPath]) {
    if (!existsSync(filePath)) {
      errors.push(`Missing required HyperFrames file: ${filePath}`);
    }
  }
  if (errors.length > 0) {
    return { valid: false, errors, compositionId: null };
  }

  const html = readFileSync(htmlPath, "utf-8");
  const css = readFileSync(cssPath, "utf-8");
  const js = readFileSync(jsPath, "utf-8");
  const manifestRaw: unknown = JSON.parse(readFileSync(jsonPath, "utf-8"));

  const compIdMatch = /data-composition-id="([^"]+)"/.exec(html);
  const compositionId = compIdMatch?.[1] ?? null;

  if (!compositionId) {
    errors.push("index.html missing required HyperFrames attribute data-composition-id.");
  }
  if (!html.includes('data-width="1080"') || !html.includes('data-height="1920"')) {
    errors.push('index.html must declare data-width="1080" and data-height="1920".');
  }
  if (
    !html.includes('class="clip"') ||
    !html.includes("data-start=") ||
    !html.includes("data-duration=")
  ) {
    errors.push(
      'index.html must contain timed clip elements with class="clip", data-start, and data-duration.',
    );
  }
  if (!css.includes("#000000") || !css.includes("608px") || !css.includes("#FFD400")) {
    errors.push(
      "styles.css must enforce #000000 background, 608px video window height, and #FFD400 highlight.",
    );
  }
  if (!js.includes("__timelines")) {
    errors.push("timeline.js must register a deterministic paused timeline on window.__timelines.");
  }
  if (!js.includes("mediaSrc")) {
    errors.push("timeline.js must bind clip.mediaSrc to real <img>/<video> elements.");
  }

  const manifestResult = HyperFramesManifestSchema.safeParse(manifestRaw);
  if (!manifestResult.success) {
    for (const issue of manifestResult.error.issues) {
      errors.push(`hyperframes.json ${issue.path.join(".")}: ${issue.message}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    compositionId,
  };
}
