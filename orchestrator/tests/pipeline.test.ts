import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runPipeline } from "../src/pipeline/runner.ts";
import { ModelRegistryClient, computeCompositeAuc } from "../src/registry/model-registry.ts";

describe("Model Registry Lifecycle & End-to-End Pipeline", () => {
  test("ModelRegistryClient enforces challenger > champion gate and supports rollback", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "noir-reg-"));
    try {
      const storePath = join(tmpDir, "registry.json");
      const client = new ModelRegistryClient(storePath);

      // Baseline has run_10 (@champion, AUC ~0.8755) and run_11 (@challenger, AUC ~0.9655)
      const promo1 = client.evaluateAndPromote("run_11");
      expect(promo1.promoted).toBe(true);
      expect(promo1.championRunId).toBe("run_11");

      // Log a weaker challenger -> must be rejected
      client.logExperiment({
        runId: "run_12_weak",
        modelName: "noir-weak-v3",
        storyboardId: "sb_weak",
        metrics: computeCompositeAuc(0.7, 0.7, 0.7, 0.7),
      });
      const promoWeak = client.evaluateAndPromote("run_12_weak");
      expect(promoWeak.promoted).toBe(false);
      expect(promoWeak.championRunId).toBe("run_11");

      // Rollback champion back to run_10
      const rb = client.rollbackChampion();
      expect(rb.rolledBackTo).toBe("run_10");
      expect(rb.previous).toBe("run_11");
      expect(client.load().championRunId).toBe("run_10");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("runPipeline executes full offline flow (Firecrawl -> Blood -> Media -> HyperFrames -> Registry)", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "noir-pipe-"));
    const repoRoot = resolve(import.meta.dir, "../..");
    try {
      const report = await runPipeline({
        topic: "Teflon C8 1998 Parkersburg DuPont",
        repoRoot,
        outDir: join(tmpDir, "out"),
        templateDir: resolve(repoRoot, "templates/hyperframes"),
        registryStorePath: join(tmpDir, "registry.json"),
        offline: true,
        autoPromote: true,
      });

      expect(report.validation.valid).toBe(true);
      expect(report.validation.engineSource).toBe("blood");
      expect(report.storyboard.shots.length).toBe(30);
      expect(report.mediaManifest.voices.length).toBe(30);
      expect(report.mediaManifest.keyframes.length).toBe(30);
      expect(report.mediaManifest.i2vClips.length).toBe(30);
      expect(report.mediaManifest.lipSyncClips.filter((c) => c.applied).length).toBe(7);
      expect(report.hyperFrames.audit.valid).toBe(true);
      expect(report.registry.promotion?.promoted).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
