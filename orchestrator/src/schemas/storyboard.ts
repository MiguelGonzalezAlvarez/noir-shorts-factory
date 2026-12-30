import { z } from "zod";

export const StyleIdSchema = z.enum(["modern_2d", "rubber_hose_1930s"]);
export type StyleId = z.infer<typeof StyleIdSchema>;

export const BlockIdSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);
export type BlockId = z.infer<typeof BlockIdSchema>;

export const BLOCK_NAMES: Record<BlockId, string> = {
  1: "Dialogue Hook (0:00-0:08)",
  2: "Historical Anchor (0:08-0:25)",
  3: "Conflict & Cold Data Analogy (0:25-0:55)",
  4: "Present & Global Connection (0:55-1:15)",
  5: "Closing & CTA (1:15-end)",
};

export const VoiceProfileIdSchema = z.enum(["naive", "skeptic", "narrator"]);
export type VoiceProfileId = z.infer<typeof VoiceProfileIdSchema>;

export const CameraMoveSchema = z.enum([
  "slow_push_in",
  "slow_pan_left",
  "slow_pan_right",
  "subtle_zoom_out",
  "static_hold",
]);
export type CameraMove = z.infer<typeof CameraMoveSchema>;

export const SubtitleColorModeSchema = z.enum(["muted_yellow", "light_gray"]);
export type SubtitleColorMode = z.infer<typeof SubtitleColorModeSchema>;

export const SubtitleCueSchema = z
  .object({
    text: z.string().min(1),
    highlightWord: z.string().min(1),
    startSec: z.number().nonnegative(),
    endSec: z.number().positive(),
  })
  .refine(
    (cue) => {
      const words = cue.text.trim().split(/\s+/).filter(Boolean);
      return words.length >= 1 && words.length <= 5;
    },
    { message: "Subtitle cue must contain between 1 and 5 words" },
  )
  .refine((cue) => cue.endSec > cue.startSec, {
    message: "Subtitle cue endSec must be greater than startSec",
  });
export type SubtitleCue = z.infer<typeof SubtitleCueSchema>;

export const ShotSchema = z
  .object({
    shotNumber: z.number().int().positive(),
    block: BlockIdSchema,
    startSec: z.number().nonnegative(),
    endSec: z.number().positive(),
    durationSec: z.number().min(2.5).max(4.0),
    speaker: VoiceProfileIdSchema,
    narration: z.string().min(1),
    style: StyleIdSchema,
    imagePromptEn: z.string().min(10),
    i2vMotionPromptEn: z.string().min(10),
    cameraMove: CameraMoveSchema,
    lipSyncRequired: z.boolean(),
    sfxCue: z.string().nullable(),
    subtitles: z.array(SubtitleCueSchema).min(1),
  })
  .refine((shot) => shot.endSec > shot.startSec, {
    message: "Shot endSec must be greater than startSec",
  });
export type Shot = z.infer<typeof ShotSchema>;

export const CanvasSpecSchema = z.object({
  width: z.literal(1080),
  height: z.literal(1920),
  fps: z.literal(30),
  codec: z.literal("h264"),
  container: z.literal("mp4"),
  backgroundHex: z.literal("#000000"),
  videoWindow: z.object({
    width: z.literal(1080),
    height: z.literal(608),
    centered: z.literal(true),
  }),
  filmGrainOpacity: z.number().min(0.08).max(0.12),
  vignetteEnabled: z.literal(true),
  subtitleHighlightHex: z.literal("#FFD400"),
  headerLine2Mode: SubtitleColorModeSchema,
});
export type CanvasSpec = z.infer<typeof CanvasSpecSchema>;

export const VoiceProfileSpecSchema = z.object({
  id: VoiceProfileIdSchema,
  voiceId: z.string().min(1),
  stability: z.number().min(0.4).max(0.5),
  similarityBoost: z.literal(0.75),
  highPassHz: z.number().int().nonnegative(),
  vintageCompression: z.boolean(),
});
export type VoiceProfileSpec = z.infer<typeof VoiceProfileSpecSchema>;

export const AudioSpecSchema = z.object({
  voiceTargetLufs: z.literal(-14),
  voicePeakDb: z.literal(-6),
  bgmGenre: z.string().min(1),
  bgmRelativeDb: z.number().min(-26).max(-22),
  maxSilenceGapSec: z.number().max(0.15),
  sfxIntervalShots: z.number().int().min(2).max(3),
  profiles: z.object({
    naive: VoiceProfileSpecSchema,
    skeptic: VoiceProfileSpecSchema,
    narrator: VoiceProfileSpecSchema,
  }),
});
export type AudioSpec = z.infer<typeof AudioSpecSchema>;

export const StoryboardSchema = z.object({
  id: z.string().min(1),
  titleLine1: z.string().min(3),
  titleLine2: z.string().min(3),
  topic: z.string().min(3),
  language: z.string().min(2).default("es"),
  totalDurationSec: z.number().min(75).max(105),
  wordCount: z.number().int().min(220).max(280),
  canvas: CanvasSpecSchema,
  audio: AudioSpecSchema,
  shots: z.array(ShotSchema).min(28).max(35),
  sources: z
    .array(
      z.object({
        title: z.string().min(1),
        url: z.string().url(),
        snippet: z.string().min(1),
      }),
    )
    .default([]),
});
export type Storyboard = z.infer<typeof StoryboardSchema>;

export const DEFAULT_CANVAS_SPEC: CanvasSpec = {
  width: 1080,
  height: 1920,
  fps: 30,
  codec: "h264",
  container: "mp4",
  backgroundHex: "#000000",
  videoWindow: {
    width: 1080,
    height: 608,
    centered: true,
  },
  filmGrainOpacity: 0.1,
  vignetteEnabled: true,
  subtitleHighlightHex: "#FFD400",
  headerLine2Mode: "muted_yellow",
};

export const DEFAULT_AUDIO_SPEC: AudioSpec = {
  voiceTargetLufs: -14,
  voicePeakDb: -6,
  bgmGenre: "dark_vintage_jazz_swing",
  bgmRelativeDb: -24,
  maxSilenceGapSec: 0.15,
  sfxIntervalShots: 2,
  profiles: {
    naive: {
      id: "naive",
      voiceId: "el_voice_naive_01",
      stability: 0.42,
      similarityBoost: 0.75,
      highPassHz: 80,
      vintageCompression: false,
    },
    skeptic: {
      id: "skeptic",
      voiceId: "el_voice_skeptic_02",
      stability: 0.46,
      similarityBoost: 0.75,
      highPassHz: 80,
      vintageCompression: false,
    },
    narrator: {
      id: "narrator",
      voiceId: "el_voice_narrator_03",
      stability: 0.45,
      similarityBoost: 0.75,
      highPassHz: 140,
      vintageCompression: true,
    },
  },
};

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}
