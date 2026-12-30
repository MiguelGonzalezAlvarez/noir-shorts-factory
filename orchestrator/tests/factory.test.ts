import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  BloodFactoryBridge,
  validateTransitionLocal,
} from "../src/factory/blood-factory-bridge.ts";
import { exportDashboardHtml, renderFactoryDashboardHtml } from "../src/factory/dashboard.ts";
import { AiSoftwareFactoryEngine, parseMediaEvidenceReport } from "../src/factory/engine.ts";
import { createWorkItemFromIntake, normalizeExternalIntake } from "../src/factory/intake.ts";

describe("Mastra AI Software Factory (6-Stage Automation, Review Loop, Human Gates & Learning)", () => {
  test("rejects illegal stage skips and enforces independent review session invariant", () => {
    const item = createWorkItemFromIntake({
      source: "github",
      title: "Teflon C8 1998 Short",
      kind: "short",
      autoApprove: true,
    });

    // Illegal skip: intake -> building
    const skipCheck = validateTransitionLocal("intake", "building", item);
    expect(skipCheck.valid).toBe(false);
    expect(skipCheck.errors.some((e) => e.includes("Illegal stage transition"))).toBe(true);

    // Independent review session check: review -> done with same session id must fail
    item.stage = "review";
    item.buildingSessionIds = ["sess-1"];
    item.reviewSessionIds = ["sess-1"];
    item.evidenceChecksPassed = true;
    item.lessonsRecorded = ["learn-001"];
    const sameSessCheck = validateTransitionLocal("review", "done", item);
    expect(sameSessCheck.valid).toBe(false);
    expect(sameSessCheck.errors.some((e) => e.includes("Independent review invariant"))).toBe(true);
  });

  test("executes full 6-stage loop with review -> building feedback loop and learning capture", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "noir-factory-loop-"));
    const repoRoot = resolve(import.meta.dir, "../..");
    try {
      const engine = new AiSoftwareFactoryEngine({
        repoRoot,
        factoryDir: join(tmpDir, "factory"),
        offline: true,
      });

      const created = engine.intake({
        source: "linear",
        title: "El Veneno en Tu Sartén (1998)",
        topic: "Teflon C8 1998 Parkersburg DuPont",
        kind: "short",
        autoApprove: true,
      });

      const result = await engine.runWorkItem(created.id, {
        autoApprove: true,
        simulateReviewLoop: true,
        invokeMediaHarness: false,
      });

      expect(result.paused).toBe(false);
      expect(result.workItem.stage).toBe("done");
      expect(result.workItem.reviewLoops).toBe(1);
      expect(result.buildingSessions.length).toBe(2);
      expect(result.reviewSessions.length).toBe(2);
      expect(result.reviewSessions[0]?.verdict).toBe("changes_requested");
      expect(result.reviewSessions[1]?.verdict).toBe("approved");
      // Independent review sessions must have distinct IDs from building sessions
      expect(result.reviewSessions[1]?.sessionId).not.toBe(
        result.reviewSessions[1]?.buildingSessionId,
      );
      // Context follows the task across all 6 stages
      const stagesVisited = new Set(result.workItem.contextTrail.map((c) => c.stage));
      expect(stagesVisited.has("intake")).toBe(true);
      expect(stagesVisited.has("triage")).toBe(true);
      expect(stagesVisited.has("planning")).toBe(true);
      expect(stagesVisited.has("building")).toBe(true);
      expect(stagesVisited.has("review")).toBe(true);
      expect(stagesVisited.has("done")).toBe(true);
      // Learning memory injected and new lessons recorded
      expect(result.workItem.injectedLessonIds.length).toBeGreaterThan(0);
      expect(result.workItem.lessonsRecorded.length).toBeGreaterThanOrEqual(2);

      // Work Board & Review Board populated
      const board = engine.loadWorkBoard();
      const reviewBoard = engine.loadReviewBoard();
      expect(board.items.length).toBe(1);
      expect(board.items[0]?.stage).toBe("done");
      expect(reviewBoard.cards.length).toBe(2);

      // Blood Factory board validation
      const bridge = new BloodFactoryBridge({ repoRoot });
      const boardCheck = bridge.validateBoard(board, engine.listWorkItems());
      expect(boardCheck.valid).toBe(true);
      expect(boardCheck.stageCounts.done).toBe(1);

      // Dashboard HTML rendering & export
      const html = renderFactoryDashboardHtml(engine);
      expect(html).toContain("NOIR SHORTS");
      expect(html).toContain("Work Board");
      expect(html).toContain("Independent Review Board");
      expect(html).toContain("Learning Infrastructure");

      const exportedPath = exportDashboardHtml(engine, join(tmpDir, "dashboard.html"));
      expect(existsSync(exportedPath)).toBe(true);
      expect(readFileSync(exportedPath, "utf-8")).toContain(created.id);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("enforces human approval gates (pause at triage, planning, review -> approve -> resume)", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "noir-factory-gate-"));
    const repoRoot = resolve(import.meta.dir, "../..");
    try {
      const engine = new AiSoftwareFactoryEngine({
        repoRoot,
        factoryDir: join(tmpDir, "factory"),
        offline: true,
      });

      const item = engine.intake({
        source: "slack",
        title: "Radium Girls 1922 Short",
        topic: "Radium Girls 1922",
        kind: "short",
        autoApprove: false,
      });

      // Pause #1: triage gate
      const r1 = await engine.runWorkItem(item.id, {
        humanGate: true,
        invokeMediaHarness: false,
      });
      expect(r1.paused).toBe(true);
      expect(r1.pausedAtStage).toBe("triage");

      engine.approveStage(item.id, "triage");

      // Pause #2: planning gate
      const r2 = await engine.runWorkItem(item.id, {
        humanGate: true,
        invokeMediaHarness: false,
      });
      expect(r2.paused).toBe(true);
      expect(r2.pausedAtStage).toBe("planning");

      engine.approveStage(item.id, "planning");

      // Pause #3: review gate
      const r3 = await engine.runWorkItem(item.id, {
        humanGate: true,
        invokeMediaHarness: false,
      });
      expect(r3.paused).toBe(true);
      expect(r3.pausedAtStage).toBe("review");

      engine.approveStage(item.id, "review");

      // Final resume -> done
      const r4 = await engine.runWorkItem(item.id, {
        humanGate: true,
        invokeMediaHarness: false,
      });
      expect(r4.paused).toBe(false);
      expect(r4.workItem.stage).toBe("done");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("normalizes external Sentry/GitHub/Linear/Slack intake events", () => {
    const sentryBug = normalizeExternalIntake("sentry", {
      id: "SEN-902",
      title: "FFmpeg audio true-peak clipping error",
      description: "True peak hit 0.0 dBFS",
    });
    expect(sentryBug.intakeSource).toBe("sentry");
    expect(sentryBug.kind).toBe("bug");
    expect(sentryBug.externalRef).toBe("sentry#SEN-902");
  });

  test("parseMediaEvidenceReport catches failing exit code, formats object findings, and extracts lessons", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "noir-ev-"));
    try {
      const evPath = join(tmpDir, "evidence.json");
      writeFileSync(
        evPath,
        JSON.stringify({
          passed: false,
          findings: [
            {
              severity: "major",
              check: "true_peak_headroom",
              message: "True peak exceeded -1.0 dBFS (got 0.0 dBFS)",
            },
          ],
          suggested_lessons: ["Always apply -1.5 dBTP loudnorm + alimiter on master audio bus."],
        }),
        "utf-8",
      );

      const parsed = parseMediaEvidenceReport(evPath, 1);
      expect(parsed.passed).toBe(false);
      expect(parsed.findings.length).toBe(1);
      expect(parsed.findings[0]?.message).toContain("true_peak_headroom");
      expect(parsed.findings[0]?.message).not.toContain("[object Object]");
      expect(parsed.suggestedLessons).toEqual([
        "Always apply -1.5 dBTP loudnorm + alimiter on master audio bus.",
      ]);

      // Missing evidence file with non-zero exit code must also fail (never silently pass)
      const missingFail = parseMediaEvidenceReport(join(tmpDir, "missing.json"), 1, "boom");
      expect(missingFail.passed).toBe(false);
      expect(missingFail.findings[0]?.message).toContain("exited with code 1");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
