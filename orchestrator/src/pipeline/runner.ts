import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BloodCoreBridge, type BloodValidationResult } from "../adapters/blood-bridge.ts";
import {
  FirecrawlResearchAdapter,
  type ResearchBrief,
  generateFiveBlockStoryboard,
} from "../adapters/firecrawl.ts";
import {
  type HyperFramesAuditResult,
  type HyperFramesManifest,
  auditHyperFramesTemplate,
  buildHyperFramesManifest,
  writeHyperFramesManifest,
} from "../adapters/hyperframes.ts";
import {
  ElevenLabsAdapter,
  FluxFalAdapter,
  I2VAdapter,
  type I2VProviderName,
  type I2VResult,
  type ImageGenResult,
  LipSyncAdapter,
  type LipSyncProviderName,
  type LipSyncResult,
  type VoiceSynthesisResult,
} from "../adapters/media-gen.ts";
import {
  ModelRegistryClient,
  type PromotionResult,
  computeCompositeAuc,
} from "../registry/model-registry.ts";
import type { Storyboard } from "../schemas/storyboard.ts";

export interface PipelineOptions {
  topic: string;
  repoRoot: string;
  outDir?: string;
  templateDir?: string;
  registryStorePath?: string;
  offline?: boolean;
  i2vProvider?: I2VProviderName;
  lipSyncProvider?: LipSyncProviderName;
  autoPromote?: boolean;
  invokeMediaPipeline?: boolean;
}

export interface PipelineRunReport {
  runId: string;
  topic: string;
  research: ResearchBrief;
  storyboardPath: string;
  storyboard: Storyboard;
  validation: BloodValidationResult;
  mediaManifest: {
    voices: VoiceSynthesisResult[];
    keyframes: ImageGenResult[];
    i2vClips: I2VResult[];
    lipSyncClips: LipSyncResult[];
  };
  hyperFrames: {
    manifestPath: string;
    manifest: HyperFramesManifest;
    audit: HyperFramesAuditResult;
  };
  registry: {
    loggedRunId: string;
    compositeAuc: number;
    promotion: PromotionResult | null;
  };
  pythonMediaPipelineInvoked: boolean;
}

export async function runPipeline(options: PipelineOptions): Promise<PipelineRunReport> {
  const outDir = options.outDir ?? resolve(options.repoRoot, "output");
  const templateDir = options.templateDir ?? resolve(options.repoRoot, "templates/hyperframes");
  const manifestOutDir = options.outDir && !options.templateDir ? options.outDir : templateDir;
  const registryPath =
    options.registryStorePath ?? resolve(options.repoRoot, "registry/model_registry.json");

  mkdirSync(outDir, { recursive: true });

  // 1. Firecrawl Research -> 5-Block Storyboard (Single Source of Truth)
  const firecrawl = new FirecrawlResearchAdapter({
    apiKey: options.offline ? "" : undefined,
  });
  const research = await firecrawl.researchTopic(options.topic);
  const storyboard = generateFiveBlockStoryboard(research, { repoRoot: options.repoRoot });
  const storyboardPath = resolve(outDir, `${storyboard.id}.json`);
  writeFileSync(storyboardPath, `${JSON.stringify(storyboard, null, 2)}\n`, "utf-8");

  // 2. Blood Core Engine Validation
  const bloodBridge = new BloodCoreBridge({ repoRoot: options.repoRoot });
  const validation = await bloodBridge.validateStoryboard(storyboard, storyboardPath);
  if (!validation.valid) {
    throw new Error(`Storyboard failed Blood validation: ${validation.errors.join("; ")}`);
  }

  // 3. Media Generation Adapters (ElevenLabs, Flux/Fal, I2V, LipSync)
  const elevenLabs = new ElevenLabsAdapter({ apiKey: options.offline ? "" : undefined });
  const flux = new FluxFalAdapter({ apiKey: options.offline ? "" : undefined });
  const i2v = new I2VAdapter({
    provider: options.i2vProvider ?? "kling",
    apiKey: options.offline ? "" : undefined,
  });
  const lipSync = new LipSyncAdapter({
    provider: options.lipSyncProvider ?? "hedra",
    apiKey: options.offline ? "" : undefined,
  });

  const voices: VoiceSynthesisResult[] = [];
  const keyframes: ImageGenResult[] = [];
  const i2vClips: I2VResult[] = [];
  const lipSyncClips: LipSyncResult[] = [];

  for (const shot of storyboard.shots) {
    const voice = await elevenLabs.synthesizeShot(shot, storyboard.audio);
    const keyframe = await flux.generateKeyframe(shot);
    const clip = await i2v.animateShot(shot, keyframe.imageUri);
    const synced = await lipSync.applyLipSync(shot, clip.clipUri, voice.audioUri);

    voices.push(voice);
    keyframes.push(keyframe);
    i2vClips.push(clip);
    lipSyncClips.push(synced);
  }

  // 4. HyperFrames Composition Manifest & Audit
  const manifest = buildHyperFramesManifest(storyboard);
  const manifestPath = writeHyperFramesManifest(manifest, manifestOutDir);
  const audit = auditHyperFramesTemplate(templateDir);

  // 5. Optional Python Media Pipeline Hand-off (passes exact storyboard JSON + output MP4)
  let pythonMediaPipelineInvoked = false;
  const mediaPyProject = resolve(options.repoRoot, "media/pyproject.toml");
  if (options.invokeMediaPipeline && existsSync(mediaPyProject)) {
    const mp4OutputPath = resolve(outDir, `${storyboard.id}.mp4`);
    const proc = Bun.spawn(
      [
        "uv",
        "run",
        "noir-media",
        "render-sample",
        "--storyboard",
        storyboardPath,
        "--output",
        mp4OutputPath,
      ],
      {
        cwd: resolve(options.repoRoot, "media"),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const code = await proc.exited;
    pythonMediaPipelineInvoked = code === 0;
  }

  // 6. Model Registry Experiment Logging & Optional Promotion (Unified Blood Registry)
  const runId = `run_${Date.now()}`;
  const registryClient = new ModelRegistryClient(registryPath, { repoRoot: options.repoRoot });
  const metrics = computeCompositeAuc(
    validation.metrics.complianceScore,
    audit.valid ? 0.98 : 0.7,
    1.0,
    0.98,
  );

  registryClient.logExperiment({
    runId,
    modelName: "noir-shorts-orchestrator-v2",
    storyboardId: storyboard.id,
    metrics,
  });

  const promotion = options.autoPromote ? registryClient.evaluateAndPromote(runId) : null;

  return {
    runId,
    topic: options.topic,
    research,
    storyboardPath,
    storyboard,
    validation,
    mediaManifest: {
      voices,
      keyframes,
      i2vClips,
      lipSyncClips,
    },
    hyperFrames: {
      manifestPath,
      manifest,
      audit,
    },
    registry: {
      loggedRunId: runId,
      compositeAuc: metrics.compositeAuc,
      promotion,
    },
    pythonMediaPipelineInvoked,
  };
}
