import { z } from "zod";
import {
  type AudioSpec,
  type Shot,
  type StyleId,
  type VoiceProfileId,
} from "../schemas/storyboard.ts";
import { compileStyleAnchor, lintI2VMotionPrompt } from "./blood-bridge.ts";

export interface WordTimestamp {
  word: string;
  startSec: number;
  endSec: number;
}

export interface VoiceSynthesisResult {
  shotNumber: number;
  profile: VoiceProfileId;
  provider: "elevenlabs_api" | "local_fallback";
  stability: number;
  similarityBoost: number;
  highPassHz: number;
  vintageCompression: boolean;
  audioUri: string;
  durationSec: number;
  wordTimestamps: WordTimestamp[];
}

export interface ImageGenResult {
  shotNumber: number;
  style: StyleId;
  provider: "fal_flux_api" | "local_fallback";
  compiledPrompt: string;
  width: number;
  height: number;
  imageUri: string;
}

export type I2VProviderName = "kling" | "hailuo" | "runway";

export interface I2VResult {
  shotNumber: number;
  provider: I2VProviderName;
  mode: "remote_api" | "local_fallback";
  motionPrompt: string;
  cameraMove: string;
  durationSec: number;
  clipUri: string;
}

export type LipSyncProviderName = "hedra" | "kling_lipsync" | "sync_labs";

export interface LipSyncResult {
  shotNumber: number;
  provider: LipSyncProviderName;
  mode: "remote_api" | "local_fallback";
  applied: boolean;
  outputUri: string;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface AdapterHttpOptions {
  apiKey?: string;
  fetchImpl?: FetchLike;
}

const ElevenLabsTimestampResponseSchema = z.object({
  audio_base64: z.string().optional(),
  alignment: z
    .object({
      characters: z.array(z.string()),
      character_start_times_seconds: z.array(z.number()),
      character_end_times_seconds: z.array(z.number()),
    })
    .optional(),
});

export class ElevenLabsAdapter {
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly modelId: string;

  constructor(options: AdapterHttpOptions & { modelId?: string } = {}) {
    this.apiKey = options.apiKey ?? process.env.ELEVENLABS_API_KEY;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.modelId = options.modelId ?? "eleven_multilingual_v2";
  }

  async synthesizeShot(shot: Shot, audioSpec: AudioSpec): Promise<VoiceSynthesisResult> {
    const profile = audioSpec.profiles[shot.speaker];
    if (profile.stability < 0.4 || profile.stability > 0.5) {
      throw new Error(
        `ElevenLabs stability (${profile.stability}) must be within [0.40, 0.50] for profile '${profile.id}'.`,
      );
    }
    if (profile.similarityBoost !== 0.75) {
      throw new Error(
        `ElevenLabs similarity_boost (${profile.similarityBoost}) must equal 0.75 for profile '${profile.id}'.`,
      );
    }

    if (this.apiKey) {
      const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${profile.voiceId}/with-timestamps`;
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "xi-api-key": this.apiKey,
        },
        body: JSON.stringify({
          text: shot.narration,
          model_id: this.modelId,
          voice_settings: {
            stability: profile.stability,
            similarity_boost: profile.similarityBoost,
          },
        }),
      });

      if (!response.ok) {
        throw new Error(`ElevenLabs API failed with HTTP ${response.status}`);
      }

      const json: unknown = await response.json();
      const parsed = ElevenLabsTimestampResponseSchema.parse(json);
      const timestamps = buildWordTimestampsFromAlignment(
        shot.narration,
        shot.startSec,
        shot.durationSec,
        parsed.alignment,
      );

      return {
        shotNumber: shot.shotNumber,
        profile: profile.id,
        provider: "elevenlabs_api",
        stability: profile.stability,
        similarityBoost: profile.similarityBoost,
        highPassHz: profile.highPassHz,
        vintageCompression: profile.vintageCompression,
        audioUri: `output/audio/shot_${String(shot.shotNumber).padStart(2, "0")}_${profile.id}.mp3`,
        durationSec: shot.durationSec,
        wordTimestamps: timestamps,
      };
    }

    return {
      shotNumber: shot.shotNumber,
      profile: profile.id,
      provider: "local_fallback",
      stability: profile.stability,
      similarityBoost: profile.similarityBoost,
      highPassHz: profile.highPassHz,
      vintageCompression: profile.vintageCompression,
      audioUri: `output/audio/shot_${String(shot.shotNumber).padStart(2, "0")}_${profile.id}.wav`,
      durationSec: shot.durationSec,
      wordTimestamps: estimateWordTimestamps(shot.narration, shot.startSec, shot.durationSec),
    };
  }
}

function estimateWordTimestamps(
  narration: string,
  startSec: number,
  durationSec: number,
): WordTimestamp[] {
  const words = narration.trim().split(/\s+/).filter(Boolean);
  const perWord = durationSec / Math.max(1, words.length);
  return words.map((word, idx) => ({
    word,
    startSec: Number((startSec + idx * perWord).toFixed(3)),
    endSec: Number((startSec + (idx + 1) * perWord).toFixed(3)),
  }));
}

function buildWordTimestampsFromAlignment(
  narration: string,
  shotStartSec: number,
  durationSec: number,
  alignment?: {
    characters: string[];
    character_start_times_seconds: number[];
    character_end_times_seconds: number[];
  },
): WordTimestamp[] {
  if (!alignment || alignment.characters.length === 0) {
    return estimateWordTimestamps(narration, shotStartSec, durationSec);
  }
  const words: WordTimestamp[] = [];
  let currentWord = "";
  let wordStart: number | null = null;
  let wordEnd = shotStartSec;

  for (let i = 0; i < alignment.characters.length; i++) {
    const ch = alignment.characters[i] ?? "";
    const cStart = alignment.character_start_times_seconds[i] ?? 0;
    const cEnd = alignment.character_end_times_seconds[i] ?? cStart;

    if (/\s/.test(ch)) {
      if (currentWord.length > 0 && wordStart !== null) {
        words.push({
          word: currentWord,
          startSec: Number((shotStartSec + wordStart).toFixed(3)),
          endSec: Number((shotStartSec + wordEnd).toFixed(3)),
        });
        currentWord = "";
        wordStart = null;
      }
    } else {
      if (wordStart === null) {
        wordStart = cStart;
      }
      currentWord += ch;
      wordEnd = cEnd;
    }
  }
  if (currentWord.length > 0 && wordStart !== null) {
    words.push({
      word: currentWord,
      startSec: Number((shotStartSec + wordStart).toFixed(3)),
      endSec: Number((shotStartSec + wordEnd).toFixed(3)),
    });
  }
  return words.length > 0 ? words : estimateWordTimestamps(narration, shotStartSec, durationSec);
}

const FalImageResponseSchema = z.object({
  images: z
    .array(
      z.object({
        url: z.string().url(),
      }),
    )
    .optional(),
  request_id: z.string().optional(),
});

export class FluxFalAdapter {
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly modelPath: string;

  constructor(options: AdapterHttpOptions & { modelPath?: string } = {}) {
    this.apiKey = options.apiKey ?? process.env.FAL_KEY;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.modelPath = options.modelPath ?? "fal-ai/flux/dev";
  }

  async generateKeyframe(shot: Shot): Promise<ImageGenResult> {
    const compiledPrompt = compileStyleAnchor(shot.style, shot.imagePromptEn);

    if (this.apiKey) {
      const response = await this.fetchImpl(`https://queue.fal.run/${this.modelPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Key ${this.apiKey}`,
        },
        body: JSON.stringify({
          prompt: compiledPrompt,
          image_size: { width: 1080, height: 608 },
          num_images: 1,
        }),
      });

      if (!response.ok) {
        throw new Error(`Fal.ai Flux API failed with HTTP ${response.status}`);
      }

      const rawJson: unknown = await response.json();
      const parsed = FalImageResponseSchema.parse(rawJson);
      const imageUri =
        parsed.images?.[0]?.url ?? `fal://queue/${parsed.request_id ?? `shot_${shot.shotNumber}`}`;

      return {
        shotNumber: shot.shotNumber,
        style: shot.style,
        provider: "fal_flux_api",
        compiledPrompt,
        width: 1080,
        height: 608,
        imageUri,
      };
    }

    return {
      shotNumber: shot.shotNumber,
      style: shot.style,
      provider: "local_fallback",
      compiledPrompt,
      width: 1080,
      height: 608,
      imageUri: `output/frames/shot_${String(shot.shotNumber).padStart(2, "0")}_${shot.style}.png`,
    };
  }
}

export class I2VAdapter {
  private readonly provider: I2VProviderName;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: FetchLike;

  constructor(options: AdapterHttpOptions & { provider?: I2VProviderName } = {}) {
    this.provider = options.provider ?? "kling";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.apiKey =
      options.apiKey ??
      (this.provider === "kling"
        ? process.env.KLING_API_KEY
        : this.provider === "hailuo"
          ? process.env.HAILUO_API_KEY
          : process.env.RUNWAY_API_KEY);
  }

  async animateShot(shot: Shot, keyframeUri: string): Promise<I2VResult> {
    const lint = lintI2VMotionPrompt(shot.i2vMotionPromptEn);
    if (!lint.valid) {
      throw new Error(
        `I2V prompt rejected for shot ${shot.shotNumber}: ${lint.errors.join(" | ")}`,
      );
    }

    if (this.apiKey) {
      const endpoints: Record<I2VProviderName, string> = {
        kling: "https://api.klingai.com/v1/videos/image2video",
        hailuo: "https://api.minimaxi.chat/v1/video_generation",
        runway: "https://api.dev.runwayml.com/v1/image_to_video",
      };

      const response = await this.fetchImpl(endpoints[this.provider], {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          image_url: keyframeUri,
          prompt: shot.i2vMotionPromptEn,
          duration: Math.round(shot.durationSec),
          aspect_ratio: "16:9",
        }),
      });

      if (!response.ok) {
        throw new Error(`I2V (${this.provider}) API failed with HTTP ${response.status}`);
      }

      return {
        shotNumber: shot.shotNumber,
        provider: this.provider,
        mode: "remote_api",
        motionPrompt: shot.i2vMotionPromptEn,
        cameraMove: shot.cameraMove,
        durationSec: shot.durationSec,
        clipUri: `output/clips/shot_${String(shot.shotNumber).padStart(2, "0")}_${this.provider}.mp4`,
      };
    }

    return {
      shotNumber: shot.shotNumber,
      provider: this.provider,
      mode: "local_fallback",
      motionPrompt: shot.i2vMotionPromptEn,
      cameraMove: shot.cameraMove,
      durationSec: shot.durationSec,
      clipUri: `output/clips/shot_${String(shot.shotNumber).padStart(2, "0")}_${this.provider}.mp4`,
    };
  }
}

export class LipSyncAdapter {
  private readonly provider: LipSyncProviderName;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: FetchLike;

  constructor(options: AdapterHttpOptions & { provider?: LipSyncProviderName } = {}) {
    this.provider = options.provider ?? "hedra";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.apiKey =
      options.apiKey ??
      (this.provider === "hedra"
        ? process.env.HEDRA_API_KEY
        : this.provider === "kling_lipsync"
          ? process.env.KLING_API_KEY
          : process.env.SYNC_LABS_API_KEY);
  }

  async applyLipSync(shot: Shot, videoClipUri: string, audioUri: string): Promise<LipSyncResult> {
    if (!shot.lipSyncRequired || (shot.block !== 1 && shot.block !== 5)) {
      return {
        shotNumber: shot.shotNumber,
        provider: this.provider,
        mode: "local_fallback",
        applied: false,
        outputUri: videoClipUri,
      };
    }

    if (this.apiKey) {
      const endpoints: Record<LipSyncProviderName, string> = {
        hedra: "https://mercury.dev.dream-ai.com/api/v1/characters",
        kling_lipsync: "https://api.klingai.com/v1/videos/lip-sync",
        sync_labs: "https://api.sync.so/v2/generate",
      };

      const response = await this.fetchImpl(endpoints[this.provider], {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          video_url: videoClipUri,
          audio_url: audioUri,
        }),
      });

      if (!response.ok) {
        throw new Error(`LipSync (${this.provider}) API failed with HTTP ${response.status}`);
      }

      return {
        shotNumber: shot.shotNumber,
        provider: this.provider,
        mode: "remote_api",
        applied: true,
        outputUri: `output/lipsync/shot_${String(shot.shotNumber).padStart(2, "0")}_${this.provider}.mp4`,
      };
    }

    return {
      shotNumber: shot.shotNumber,
      provider: this.provider,
      mode: "local_fallback",
      applied: true,
      outputUri: `output/lipsync/shot_${String(shot.shotNumber).padStart(2, "0")}_${this.provider}.mp4`,
    };
  }
}
