import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runPipeline } from "../src/pipeline/runner.ts";
import { ModelRegistryClient, computeCompositeAuc } from "../src/registry/model-registry.ts";

describe("Model Registry Lifecycle & End-to-End Pipeline", () => {
  test("ModelRegistryClient enforces challenger > champion gate via Blood engine and supports rollback", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "noir-reg-"));
    const repoRoot = resolve(import.meta.dir, "../..");
    try {
      const storePath = join(tmpDir, "registry.json");
      const client = new ModelRegistryClient(storePath, { repoRoot });

      // Baseline has run_10 (champion, AUC 0.84) and run_11 (challenger, AUC 0.92)
      const promo1 = client.evaluateAndPromote("run_11");
      expect(promo1.promoted).toBe(true);
      expect(promo1.engineSource).toBe("blood");
      expect(promo1.championRunId).toBe("run_11");

      // Log a weaker challenger -> must be rejected by Blood validation gate
      client.logExperiment({
        runId: "run_12_weak",
        modelName: "noir-weak-v3",
        storyboardId: "sb_weak",
        metrics: computeCompositeAuc(0.7, 0.7, 0.7, 0.7),
      });
      const promoWeak = client.evaluateAndPromote("run_12_weak");
      expect(promoWeak.promoted).toBe(false);
      expect(promoWeak.championRunId).toBe("run_11");

      // Rollback champion back to run_10 via Blood CLI
      const rb = client.rollbackChampion("run_10");
      expect(rb.rolledBackTo).toBe("run_10");
      expect(rb.previous).toBe("run_11");
      expect(rb.engineSource).toBe("blood");
      expect(client.load().champion_run_id).toBe("run_10");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("runPipeline executes full offline flow without mutating repo template when --out is set", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "noir-pipe-"));
    const repoRoot = resolve(import.meta.dir, "../..");
    try {
      const outDir = join(tmpDir, "out");
      const report = await runPipeline({
        topic: "Teflon C8 1998 Parkersburg DuPont",
        repoRoot,
        outDir,
        registryStorePath: join(tmpDir, "registry.json"),
        offline: true,
        autoPromote: true,
      });

      expect(report.validation.valid).toBe(true);
      expect(report.validation.engineSource).toBe("blood");
      expect(report.storyboard.id).toBe("teflon-c8-1998");
      expect(report.storyboard.shots.length).toBe(30);
      expect(report.mediaManifest.voices.length).toBe(30);
      expect(report.mediaManifest.keyframes.length).toBe(30);
      expect(report.mediaManifest.i2vClips.length).toBe(30);
      expect(report.mediaManifest.lipSyncClips.filter((c) => c.applied).length).toBe(7);
      expect(report.hyperFrames.audit.valid).toBe(true);
      expect(report.hyperFrames.manifestPath).toBe(join(outDir, "hyperframes.json"));
      expect(report.registry.promotion?.promoted).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
