import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BloodCoreBridge } from "../adapters/blood-bridge.ts";
import type { FactoryStage, WorkBoard, WorkItem } from "./schemas.ts";

export interface FactoryTransitionResult {
  valid: boolean;
  engineSource: "blood" | "fallback";
  fromStage: FactoryStage;
  toStage: FactoryStage;
  errors: string[];
}

export interface FactoryWorkItemValidation {
  valid: boolean;
  engineSource: "blood" | "fallback";
  stage: FactoryStage;
  errors: string[];
}

export interface FactoryBoardValidation {
  valid: boolean;
  engineSource: "blood" | "fallback";
  totalItems: number;
  stageCounts: Record<FactoryStage, number>;
  errors: string[];
}

const ALLOWED_TRANSITIONS: Record<FactoryStage, ReadonlyArray<FactoryStage>> = {
  intake: ["triage"],
  triage: ["planning"],
  planning: ["building"],
  building: ["review"],
  review: ["building", "done"],
  done: [],
};

export function toBloodWorkItemPayload(item: WorkItem): Record<string, unknown> {
  const lastBuilding = item.buildingSessionIds[item.buildingSessionIds.length - 1] ?? "";
  const lastReview = item.reviewSessionIds[item.reviewSessionIds.length - 1] ?? "";
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    stage: item.stage,
    intake_source: item.intakeSource,
    auto_approve: item.approvals.autoApprove,
    triage_approved: item.approvals.triageApproved,
    plan_approved: item.approvals.planApproved,
    review_approved: item.approvals.reviewApproved,
    building_session_id: lastBuilding,
    review_session_id: lastReview,
    evidence_checks_passed: item.evidenceChecksPassed,
    review_loops: item.reviewLoops,
    acceptance_criteria: item.acceptanceCriteria,
    context_trail: item.contextTrail.map((c) => `${c.stage}:${c.actor}:${c.summary}`),
    lessons_recorded: item.lessonsRecorded,
  };
}

export function validateTransitionLocal(
  fromStage: FactoryStage,
  toStage: FactoryStage,
  item: WorkItem,
): FactoryTransitionResult {
  const errors: string[] = [];
  const allowed = ALLOWED_TRANSITIONS[fromStage];

  if (!allowed.includes(toStage)) {
    errors.push(`Illegal stage transition '${fromStage}' -> '${toStage}'.`);
  }

  const requiresGate = item.kind !== "bug" && !item.approvals.autoApprove;
  if (
    fromStage === "triage" &&
    toStage === "planning" &&
    requiresGate &&
    !item.approvals.triageApproved
  ) {
    errors.push("Human gate: triage_approved must be true before transitioning to planning.");
  }
  if (
    fromStage === "planning" &&
    toStage === "building" &&
    requiresGate &&
    !item.approvals.planApproved
  ) {
    errors.push("Human gate: plan_approved must be true before transitioning to building.");
  }
  if (fromStage === "review" && toStage === "done") {
    if (requiresGate && !item.approvals.reviewApproved) {
      errors.push("Human gate: review_approved must be true before transitioning to done.");
    }
    const lastBuild = item.buildingSessionIds[item.buildingSessionIds.length - 1] ?? "";
    const lastRev = item.reviewSessionIds[item.reviewSessionIds.length - 1] ?? "";
    if (!lastRev || lastRev === lastBuild) {
      errors.push(
        "Independent review invariant violated: review_session_id must be non-empty and distinct from building_session_id.",
      );
    }
    if (!item.evidenceChecksPassed) {
      errors.push("Review evidence checks must pass before transitioning to done.");
    }
    if (item.lessonsRecorded.length === 0) {
      errors.push("Learning invariant: at least one lesson must be recorded before done.");
    }
  }

  return {
    valid: errors.length === 0,
    engineSource: "fallback",
    fromStage,
    toStage,
    errors,
  };
}

export function validateWorkItemLocal(item: WorkItem): FactoryWorkItemValidation {
  const errors: string[] = [];
  if (!item.intakeSource) {
    errors.push("Work item missing intake_source.");
  }
  if (item.contextTrail.length === 0) {
    errors.push("Work item context_trail cannot be empty (Context Follows the Task).");
  }
  if (
    (item.stage === "building" || item.stage === "review" || item.stage === "done") &&
    item.acceptanceCriteria.length === 0
  ) {
    errors.push("Work item must define acceptance_criteria before building/review/done.");
  }
  if (item.stage === "done") {
    const lastBuild = item.buildingSessionIds[item.buildingSessionIds.length - 1] ?? "";
    const lastRev = item.reviewSessionIds[item.reviewSessionIds.length - 1] ?? "";
    if (!lastRev || lastRev === lastBuild) {
      errors.push("Done item must have an independent review_session_id != building_session_id.");
    }
    if (!item.evidenceChecksPassed) {
      errors.push("Done item must have evidence_checks_passed == true.");
    }
    if (item.lessonsRecorded.length === 0) {
      errors.push("Done item must record lessons_recorded.");
    }
  }

  return {
    valid: errors.length === 0,
    engineSource: "fallback",
    stage: item.stage,
    errors,
  };
}

export class BloodFactoryBridge {
  private readonly bridge: BloodCoreBridge;

  constructor(options: { repoRoot?: string; preferFallback?: boolean } = {}) {
    this.bridge = new BloodCoreBridge(options);
  }

  validateTransition(
    fromStage: FactoryStage,
    toStage: FactoryStage,
    item: WorkItem,
  ): FactoryTransitionResult {
    const local = validateTransitionLocal(fromStage, toStage, item);
    if (!this.bridge.getBinaryPath()) {
      return local;
    }

    const tmpPath = join(tmpdir(), `factory_item_${item.id}.json`);
    writeFileSync(tmpPath, `${JSON.stringify(toBloodWorkItemPayload(item), null, 2)}\n`, "utf-8");

    const res = this.bridge.runBloodSubcommandSync([
      "factory",
      "validate-transition",
      fromStage,
      toStage,
      tmpPath,
    ]);

    if (res.engineSource === "blood" && res.stdout.startsWith("{")) {
      try {
        const parsed = JSON.parse(res.stdout) as { valid?: boolean; errors?: string[] };
        if (typeof parsed.valid === "boolean") {
          return {
            valid: parsed.valid && local.valid,
            engineSource: "blood",
            fromStage,
            toStage,
            errors: Array.from(new Set([...(parsed.errors ?? []), ...local.errors])),
          };
        }
      } catch {
        // Fall through to local result
      }
    }

    return local;
  }

  validateWorkItem(item: WorkItem): FactoryWorkItemValidation {
    const local = validateWorkItemLocal(item);
    if (!this.bridge.getBinaryPath()) {
      return local;
    }

    const tmpPath = join(tmpdir(), `factory_item_${item.id}.json`);
    writeFileSync(tmpPath, `${JSON.stringify(toBloodWorkItemPayload(item), null, 2)}\n`, "utf-8");

    const res = this.bridge.runBloodSubcommandSync(["factory", "validate-work-item", tmpPath]);
    if (res.engineSource === "blood" && res.stdout.startsWith("{")) {
      try {
        const parsed = JSON.parse(res.stdout) as { valid?: boolean; errors?: string[] };
        if (typeof parsed.valid === "boolean") {
          return {
            valid: parsed.valid && local.valid,
            engineSource: "blood",
            stage: item.stage,
            errors: Array.from(new Set([...(parsed.errors ?? []), ...local.errors])),
          };
        }
      } catch {
        // Fall through to local result
      }
    }

    return local;
  }

  validateBoard(board: WorkBoard, items: WorkItem[]): FactoryBoardValidation {
    const stageCounts: Record<FactoryStage, number> = {
      intake: 0,
      triage: 0,
      planning: 0,
      building: 0,
      review: 0,
      done: 0,
    };
    const errors: string[] = [];

    for (const entry of board.items) {
      stageCounts[entry.stage] += 1;
    }
    for (const item of items) {
      const check = validateWorkItemLocal(item);
      if (!check.valid) {
        errors.push(...check.errors.map((e) => `${item.id}: ${e}`));
      }
    }

    if (this.bridge.getBinaryPath()) {
      const tmpPath = join(tmpdir(), "factory_board_check.json");
      writeFileSync(
        tmpPath,
        `${JSON.stringify(
          {
            factory_name: board.factoryName,
            items: items.map((i) => toBloodWorkItemPayload(i)),
          },
          null,
          2,
        )}\n`,
        "utf-8",
      );
      const res = this.bridge.runBloodSubcommandSync(["factory", "validate-board", tmpPath]);
      if (res.engineSource === "blood" && res.stdout.startsWith("{")) {
        try {
          const parsed = JSON.parse(res.stdout) as { valid?: boolean; errors?: string[] };
          if (typeof parsed.valid === "boolean") {
            return {
              valid: parsed.valid && errors.length === 0,
              engineSource: "blood",
              totalItems: board.items.length,
              stageCounts,
              errors: Array.from(new Set([...(parsed.errors ?? []), ...errors])),
            };
          }
        } catch {
          // Fall through
        }
      }
    }

    return {
      valid: errors.length === 0,
      engineSource: "fallback",
      totalItems: board.items.length,
      stageCounts,
      errors,
    };
  }
}
