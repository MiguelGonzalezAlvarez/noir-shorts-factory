import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

export const ExperimentMetricsSchema = z.object({
  complianceScore: z.number().min(0).max(1),
  subtitlePacingScore: z.number().min(0).max(1),
  styleConsistencyScore: z.number().min(0).max(1),
  audioSpecScore: z.number().min(0).max(1),
  compositeAuc: z.number().min(0).max(1),
});
export type ExperimentMetrics = z.infer<typeof ExperimentMetricsSchema>;

export const ExperimentRunSchema = z.object({
  runId: z.string().min(1),
  modelName: z.string().min(1),
  version: z.number().int().positive(),
  createdAt: z.string().min(1),
  storyboardId: z.string().min(1),
  metrics: ExperimentMetricsSchema,
  tags: z.array(z.string()).default([]),
  status: z.enum(["candidate", "promoted", "archived", "rejected"]),
});
export type ExperimentRun = z.infer<typeof ExperimentRunSchema>;

export const RegistryStoreSchema = z.object({
  registryName: z.string().min(1),
  championRunId: z.string().nullable(),
  previousChampionRunId: z.string().nullable(),
  challengerRunId: z.string().nullable(),
  runs: z.array(ExperimentRunSchema),
});
export type RegistryStore = z.infer<typeof RegistryStoreSchema>;

export interface PromotionResult {
  promoted: boolean;
  reason: string;
  championRunId: string | null;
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

export function createInitialRegistry(): RegistryStore {
  return {
    registryName: "noir-shorts-model-registry",
    championRunId: "run_10",
    previousChampionRunId: null,
    challengerRunId: "run_11",
    runs: [
      {
        runId: "run_10",
        modelName: "noir-pipeline-prompt-v1",
        version: 1,
        createdAt: "2026-12-01T10:00:00Z",
        storyboardId: "sb_1998_teflon_baseline",
        metrics: computeCompositeAuc(0.88, 0.85, 0.9, 0.86),
        tags: ["@champion"],
        status: "promoted",
      },
      {
        runId: "run_11",
        modelName: "noir-pipeline-prompt-v2",
        version: 2,
        createdAt: "2026-12-15T12:00:00Z",
        storyboardId: "sb_1998_teflon_challenger",
        metrics: computeCompositeAuc(0.96, 0.95, 0.98, 0.97),
        tags: ["@challenger"],
        status: "candidate",
      },
    ],
  };
}

export class ModelRegistryClient {
  private readonly storePath: string;

  constructor(storePath: string) {
    this.storePath = storePath;
  }

  load(): RegistryStore {
    if (!existsSync(this.storePath)) {
      return createInitialRegistry();
    }
    const raw: unknown = JSON.parse(readFileSync(this.storePath, "utf-8"));
    return RegistryStoreSchema.parse(raw);
  }

  save(store: RegistryStore): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, `${JSON.stringify(store, null, 2)}\n`, "utf-8");
  }

  logExperiment(input: {
    runId: string;
    modelName: string;
    storyboardId: string;
    metrics: ExperimentMetrics;
  }): ExperimentRun {
    const store = this.load();
    const maxVersion = store.runs.reduce((max, r) => Math.max(max, r.version), 0);

    // Strip previous @challenger tag
    for (const run of store.runs) {
      run.tags = run.tags.filter((t) => t !== "@challenger");
    }

    const newRun: ExperimentRun = {
      runId: input.runId,
      modelName: input.modelName,
      version: maxVersion + 1,
      createdAt: new Date().toISOString(),
      storyboardId: input.storyboardId,
      metrics: input.metrics,
      tags: ["@challenger"],
      status: "candidate",
    };

    store.runs.push(newRun);
    store.challengerRunId = newRun.runId;
    this.save(store);
    return newRun;
  }

  evaluateAndPromote(challengerRunId?: string): PromotionResult {
    const store = this.load();
    const targetId = challengerRunId ?? store.challengerRunId;
    if (!targetId) {
      throw new Error("No challenger run available to evaluate.");
    }

    const challenger = store.runs.find((r) => r.runId === targetId);
    if (!challenger) {
      throw new Error(`Challenger run '${targetId}' not found in registry.`);
    }

    const champion = store.championRunId
      ? store.runs.find((r) => r.runId === store.championRunId)
      : undefined;

    const championAuc = champion ? champion.metrics.compositeAuc : null;
    const challengerAuc = challenger.metrics.compositeAuc;

    if (champion && challengerAuc <= championAuc!) {
      challenger.status = "rejected";
      this.save(store);
      return {
        promoted: false,
        reason: `Validation gate failed: challenger ${challenger.runId} (AUC ${challengerAuc}) did not beat champion ${champion.runId} (AUC ${championAuc}).`,
        championRunId: champion.runId,
        challengerRunId: challenger.runId,
        championAuc,
        challengerAuc,
      };
    }

    if (champion) {
      champion.tags = champion.tags.filter((t) => t !== "@champion");
      champion.status = "archived";
      store.previousChampionRunId = champion.runId;
    }

    challenger.tags = Array.from(
      new Set([...challenger.tags.filter((t) => t !== "@challenger"), "@champion"]),
    );
    challenger.status = "promoted";
    store.championRunId = challenger.runId;
    store.challengerRunId = null;
    this.save(store);

    return {
      promoted: true,
      reason: `Promoted ${challenger.runId} (AUC ${challengerAuc}) to @champion over ${champion ? `${champion.runId} (AUC ${championAuc})` : "none"}.`,
      championRunId: challenger.runId,
      challengerRunId: null,
      championAuc,
      challengerAuc,
    };
  }

  rollbackChampion(): { rolledBackTo: string; previous: string | null } {
    const store = this.load();
    if (!store.previousChampionRunId) {
      throw new Error("No previous @champion recorded for rollback.");
    }

    const currentChampion = store.runs.find((r) => r.runId === store.championRunId);
    const prevChampion = store.runs.find((r) => r.runId === store.previousChampionRunId);
    if (!prevChampion) {
      throw new Error(`Previous champion '${store.previousChampionRunId}' missing from registry.`);
    }

    const previousId = currentChampion?.runId ?? null;
    if (currentChampion) {
      currentChampion.tags = currentChampion.tags.filter((t) => t !== "@champion");
      currentChampion.status = "archived";
    }

    prevChampion.tags = Array.from(new Set([...prevChampion.tags, "@champion"]));
    prevChampion.status = "promoted";
    store.championRunId = prevChampion.runId;
    store.previousChampionRunId = previousId;
    this.save(store);

    return {
      rolledBackTo: prevChampion.runId,
      previous: previousId,
    };
  }
}
