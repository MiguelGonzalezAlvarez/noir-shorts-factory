import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  FirecrawlResearchAdapter,
  generateFiveBlockStoryboard,
} from "../src/adapters/firecrawl.ts";
import {
  auditHyperFramesTemplate,
  buildHyperFramesManifest,
  writeHyperFramesManifest,
} from "../src/adapters/hyperframes.ts";

describe("HeyGen HyperFrames Composition", () => {
  test("builds valid manifest and passes Rule-of-Three template audit", async () => {
    const repoRoot = resolve(import.meta.dir, "../..");
    const templateDir = resolve(repoRoot, "templates/hyperframes");

    const research = new FirecrawlResearchAdapter({ apiKey: "" });
    const sb = generateFiveBlockStoryboard(await research.researchTopic("Teflon C8 1998"));
    const manifest = buildHyperFramesManifest(sb);

    expect(manifest.width).toBe(1080);
    expect(manifest.height).toBe(1920);
    expect(manifest.videoWindow.width).toBe(1080);
    expect(manifest.videoWindow.height).toBe(608);
    expect(manifest.backgroundHex).toBe("#000000");
    expect(manifest.subtitleStyle.highlightColorHex).toBe("#FFD400");
    expect(manifest.clips.length).toBe(30);
    expect(manifest.clips[0]?.mediaSrc).toBe("../../output/clips/shot_01.png");
    expect(manifest.subtitles.length).toBeGreaterThanOrEqual(30);
    const stopwords = new Set(["QUE", "A", "Y", "DE", "NO", "LA", "EL", "EN", "UN", "UNA"]);
    for (const sub of manifest.subtitles) {
      expect(stopwords.has(sub.highlightWord.toUpperCase())).toBe(false);
    }

    writeHyperFramesManifest(manifest, templateDir);
    const audit = auditHyperFramesTemplate(templateDir);
    expect(audit.errors).toEqual([]);
    expect(audit.valid).toBe(true);
    expect(audit.compositionId).toBe("noir-shorts-factory");
  });
});
