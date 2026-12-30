import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { BloodCoreBridge } from "../adapters/blood-bridge.ts";

export const ExperimentMetricsSchema = z.object({
  complianceScore: z.number().min(0).max(1),
  subtitlePacingScore: z.number().min(0).max(1),
  styleConsistencyScore: z.number().min(0).max(1),
  audioSpecScore: z.number().min(0).max(1),
  compositeAuc: z.number().min(0).max(1),
});
export type ExperimentMetrics = z.infer<typeof ExperimentMetricsSchema>;

export const BloodRegistryRunSchema = z.object({
  run_id: z.string().min(1),
  model_version: z.string().min(1),
  prompt_template_version: z.string().min(1),
  auc_score: z.number().min(0).max(1),
  quality_score: z.number().min(0).max(1),
  status: z.enum(["champion", "challenger", "archived", "rejected", "rolled_back"]),
  notes: z.string().default(""),
});
export type BloodRegistryRun = z.infer<typeof BloodRegistryRunSchema>;

export const BloodRegistryStoreSchema = z.object({
  pipeline_name: z.string().min(1),
  champion_run_id: z.string().min(1),
  challenger_run_id: z.string().default(""),
  min_auc_delta: z.number().nonnegative().default(0.01),
  min_quality_delta: z.number().nonnegative().default(0.01),
  runs: z.array(BloodRegistryRunSchema),
});
export type BloodRegistryStore = z.infer<typeof BloodRegistryStoreSchema>;

export interface PromotionResult {
  promoted: boolean;
  engineSource: "blood" | "fallback";
  reason: string;
  championRunId: string;
  challengerRunId: string | null;
  championAuc: number | null;
  challengerAuc: number;
}

export function computeCompositeAuc(
  complianceScore: number,
  subtitlePacingScore: number,
  styleConsistencyScore: number,
  audioSpecScore: number,
): ExperimentMetrics {
  const compositeAuc = Number(
    (
      complianceScore * 0.4 +
      subtitlePacingScore * 0.2 +
      styleConsistencyScore * 0.25 +
      audioSpecScore * 0.15
    ).toFixed(4),
  );
  return {
    complianceScore,
    subtitlePacingScore,
    styleConsistencyScore,
    audioSpecScore,
    compositeAuc,
  };
}

export function createInitialRegistry(): BloodRegistryStore {
  return {
    pipeline_name: "noir-shorts-factory",
    champion_run_id: "run_10",
    challenger_run_id: "run_11",
    min_auc_delta: 0.01,
    min_quality_delta: 0.01,
    runs: [
      {
        run_id: "run_10",
        model_version: "noir-pipeline-v1.0",
        prompt_template_version: "5block-v1.0",
        auc_score: 0.84,
        quality_score: 0.86,
        status: "champion",
        notes: "Baseline 5-block Rubber Hose pipeline",
      },
      {
        run_id: "run_11",
        model_version: "noir-pipeline-v1.1",
        prompt_template_version: "5block-v1.2",
        auc_score: 0.92,
        quality_score: 0.94,
        status: "challenger",
        notes: "Challenger with locked Style 1/2 negative suffixes and >120Hz narrator HPF",
      },
    ],
  };
}

export class ModelRegistryClient {
  private readonly storePath: string;
  private readonly bridge: BloodCoreBridge;

  constructor(storePath: string, options: { repoRoot?: string; preferFallback?: boolean } = {}) {
    this.storePath = storePath;
    this.bridge = new BloodCoreBridge({
      repoRoot: options.repoRoot,
      preferFallback: options.preferFallback,
    });
  }

  private ensureStoreExists(): void {
    if (!existsSync(this.storePath)) {
      this.save(createInitialRegistry());
    }
  }

  load(): BloodRegistryStore {
    this.ensureStoreExists();
    const bloodRes = this.bridge.runBloodSubcommandSync(["registry", "status", this.storePath]);
    if (bloodRes.ok && bloodRes.stdout.startsWith("{")) {
      const parsed = BloodRegistryStoreSchema.safeParse(JSON.parse(bloodRes.stdout));
      if (parsed.success) {
        return parsed.data;
      }
    }
    const raw: unknown = JSON.parse(readFileSync(this.storePath, "utf-8"));
    return BloodRegistryStoreSchema.parse(raw);
  }

  save(store: BloodRegistryStore): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, `${JSON.stringify(store, null, 2)}\n`, "utf-8");
  }

  logExperiment(input: {
    runId: string;
    modelName: string;
    storyboardId: string;
    metrics: ExperimentMetrics;
  }): BloodRegistryRun {
    this.ensureStoreExists();
    const aucStr = input.metrics.compositeAuc.toFixed(4);
    const qualStr = input.metrics.complianceScore.toFixed(4);
    const notes = `Storyboard ${input.storyboardId}`;

    const bloodRes = this.bridge.runBloodSubcommandSync([
      "registry",
      "register",
      this.storePath,
      input.runId,
      input.modelName,
      aucStr,
      qualStr,
      notes,
    ]);

    if (bloodRes.ok) {
      const updated = this.load();
      const created = updated.runs.find((r) => r.run_id === input.runId);
      if (created) return created;
    }

    // Fallback pure-TS implementation matching Blood engine semantics
    const store = this.load();
    for (const run of store.runs) {
      if (run.status === "challenger") {
        run.status = "archived";
      }
    }
    const newRun: BloodRegistryRun = {
      run_id: input.runId,
      model_version: input.modelName,
      prompt_template_version: "5block-v1.3",
      auc_score: input.metrics.compositeAuc,
      quality_score: input.metrics.complianceScore,
      status: "challenger",
      notes,
    };
    store.runs.push(newRun);
    store.challenger_run_id = newRun.run_id;
    this.save(store);
    return newRun;
  }

  evaluateAndPromote(challengerRunId?: string): PromotionResult {
    const before = this.load();
    const targetId = challengerRunId ?? before.challenger_run_id;
    if (!targetId) {
      throw new Error("No challenger run available to evaluate.");
    }

    const challenger = before.runs.find((r) => r.run_id === targetId);
    if (!challenger) {
      throw new Error(`Challenger run '${targetId}' not found in registry.`);
    }
    const champion = before.runs.find((r) => r.run_id === before.champion_run_id);
    const championAuc = champion ? champion.auc_score : null;
    const challengerAuc = challenger.auc_score;

    // Ensure targetId is active challenger if caller specified it explicitly
    if (before.challenger_run_id !== targetId) {
      before.challenger_run_id = targetId;
      this.save(before);
    }

    const bloodRes = this.bridge.runBloodSubcommandSync(["registry", "promote", this.storePath]);
    if (bloodRes.engineSource === "blood" && bloodRes.stdout.startsWith("{")) {
      const after = this.load();
      const promoted = after.champion_run_id === targetId;
      return {
        promoted,
        engineSource: "blood",
        reason: promoted
          ? `Blood gate passed: promoted ${targetId} (AUC ${challengerAuc}) to @champion.`
          : `Blood gate rejected: challenger ${targetId} (AUC ${challengerAuc}) did not beat champion ${before.champion_run_id} (AUC ${championAuc}).`,
        championRunId: after.champion_run_id,
        challengerRunId: after.challenger_run_id || null,
        championAuc,
        challengerAuc,
      };
    }

    // Fallback pure-TS promotion gate
    const aucPass = !champion || challenger.auc_score >= champion.auc_score + before.min_auc_delta;
    const qualPass =
      !champion || challenger.quality_score >= champion.quality_score + before.min_quality_delta;

    if (!aucPass || !qualPass) {
      challenger.status = "rejected";
      this.save(before);
      return {
        promoted: false,
        engineSource: "fallback",
        reason: `Validation gate failed: challenger ${challenger.run_id} (AUC ${challengerAuc}) did not beat champion ${before.champion_run_id} (AUC ${championAuc}).`,
        championRunId: before.champion_run_id,
        challengerRunId: challenger.run_id,
        championAuc,
        challengerAuc,
      };
    }

    if (champion) {
      champion.status = "archived";
    }
    challenger.status = "champion";
    before.champion_run_id = challenger.run_id;
    before.challenger_run_id = "";
    this.save(before);

    return {
      promoted: true,
      engineSource: "fallback",
      reason: `Promoted ${challenger.run_id} (AUC ${challengerAuc}) to @champion.`,
      championRunId: challenger.run_id,
      challengerRunId: null,
      championAuc,
      challengerAuc,
    };
  }

  rollbackChampion(targetRunId?: string): {
    rolledBackTo: string;
    previous: string;
    engineSource: "blood" | "fallback";
  } {
    const store = this.load();
    const previous = store.champion_run_id;
    const archivedRuns = store.runs.filter((r) => r.run_id !== previous && r.status === "archived");
    const chosenId = targetRunId ?? archivedRuns[archivedRuns.length - 1]?.run_id;

    if (!chosenId) {
      throw new Error("No archived run available for rollback.");
    }

    const bloodRes = this.bridge.runBloodSubcommandSync([
      "registry",
      "rollback",
      this.storePath,
      chosenId,
    ]);
    if (bloodRes.ok) {
      return {
        rolledBackTo: chosenId,
        previous,
        engineSource: "blood",
      };
    }

    const target = store.runs.find((r) => r.run_id === chosenId);
    if (!target) {
      throw new Error(`Rollback target '${chosenId}' not found in registry.`);
    }
    const current = store.runs.find((r) => r.run_id === previous);
    if (current) current.status = "archived";
    target.status = "champion";
    store.champion_run_id = target.run_id;
    this.save(store);

    return {
      rolledBackTo: target.run_id,
      previous,
      engineSource: "fallback",
    };
  }
}
