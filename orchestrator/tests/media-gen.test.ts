import { describe, expect, test } from "bun:test";
import {
  FirecrawlResearchAdapter,
  generateFiveBlockStoryboard,
} from "../src/adapters/firecrawl.ts";
import {
  ElevenLabsAdapter,
  FluxFalAdapter,
  I2VAdapter,
  LipSyncAdapter,
} from "../src/adapters/media-gen.ts";

describe("Media Generation Adapters (ElevenLabs, Flux/Fal, I2V, LipSync)", () => {
  test("ElevenLabs enforces stability [0.40, 0.50], similarity 0.75, and word timestamps", async () => {
    const research = new FirecrawlResearchAdapter({ apiKey: "" });
    const sb = generateFiveBlockStoryboard(await research.researchTopic("Teflon C8 1998"));
    const narratorShot = sb.shots.find((s) => s.speaker === "narrator");
    expect(narratorShot).toBeDefined();

    const el = new ElevenLabsAdapter({ apiKey: "" });
    const res = await el.synthesizeShot(narratorShot!, sb.audio);
    expect(res.provider).toBe("local_fallback");
    expect(res.stability).toBeGreaterThanOrEqual(0.4);
    expect(res.stability).toBeLessThanOrEqual(0.5);
    expect(res.similarityBoost).toBe(0.75);
    expect(res.highPassHz).toBeGreaterThanOrEqual(120);
    expect(res.vintageCompression).toBe(true);
    expect(res.wordTimestamps.length).toBeGreaterThan(0);
  });

  test("FluxFalAdapter compiles Style 1 & Style 2 suffixes at 1080x608", async () => {
    const research = new FirecrawlResearchAdapter({ apiKey: "" });
    const sb = generateFiveBlockStoryboard(await research.researchTopic("Teflon C8 1998"));
    const flux = new FluxFalAdapter({ apiKey: "" });

    const introShot = sb.shots[0]!;
    const bodyShot = sb.shots[5]!;

    const introImg = await flux.generateKeyframe(introShot);
    expect(introImg.width).toBe(1080);
    expect(introImg.height).toBe(608);
    expect(introImg.compiledPrompt).toContain("--no photorealistic, 3d render");

    const bodyImg = await flux.generateKeyframe(bodyShot);
    expect(bodyImg.compiledPrompt).toContain("--no modern colors, 3d, smooth digital art");
  });

  test("I2VAdapter rejects invalid multi-camera motion prompts", async () => {
    const research = new FirecrawlResearchAdapter({ apiKey: "" });
    const sb = generateFiveBlockStoryboard(await research.researchTopic("Teflon C8 1998"));
    const i2v = new I2VAdapter({ provider: "kling", apiKey: "" });

    const validClip = await i2v.animateShot(sb.shots[0]!, "output/frames/shot_01.png");
    expect(validClip.provider).toBe("kling");

    const badShot = structuredClone(sb.shots[0]!);
    badShot.i2vMotionPromptEn = "character jumps, slow push-in camera and pan left";
    await expect(i2v.animateShot(badShot, "output/frames/shot_01.png")).rejects.toThrow(
      "I2V prompt rejected",
    );
  });

  test("LipSyncAdapter applies only to intro (Block 1) and outro (Block 5) dialogue shots", async () => {
    const research = new FirecrawlResearchAdapter({ apiKey: "" });
    const sb = generateFiveBlockStoryboard(await research.researchTopic("Teflon C8 1998"));
    const lipSync = new LipSyncAdapter({ provider: "hedra", apiKey: "" });

    const introRes = await lipSync.applyLipSync(sb.shots[0]!, "clip1.mp4", "audio1.wav");
    expect(introRes.applied).toBe(true);

    const bodyShot = sb.shots.find((s) => s.block === 3)!;
    const bodyRes = await lipSync.applyLipSync(bodyShot, "clip10.mp4", "audio10.wav");
    expect(bodyRes.applied).toBe(false);
    expect(bodyRes.outputUri).toBe("clip10.mp4");
  });
});
