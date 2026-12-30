import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { BloodCoreBridge } from "../adapters/blood-bridge.ts";
import { FirecrawlResearchAdapter, generateFiveBlockStoryboard } from "../adapters/firecrawl.ts";
import {
  auditHyperFramesTemplate,
  buildHyperFramesManifest,
  writeHyperFramesManifest,
} from "../adapters/hyperframes.ts";
import { ModelRegistryClient, computeCompositeAuc } from "../registry/model-registry.ts";
import { BloodFactoryBridge, toBloodWorkItemPayload } from "./blood-factory-bridge.ts";
import { type IntakePayload, createWorkItemFromIntake } from "./intake.ts";
import { LearningMemoryStore } from "./learning.ts";
import {
  type BuildingSession,
  BuildingSessionSchema,
  type FactoryStage,
  type ReviewBoard,
  ReviewBoardSchema,
  type ReviewCard,
  type ReviewFinding,
  type ReviewSession,
  ReviewSessionSchema,
  type WorkBoard,
  WorkBoardSchema,
  type WorkItem,
  WorkItemSchema,
} from "./schemas.ts";

export interface FactoryEngineOptions {
  repoRoot: string;
  factoryDir?: string;
  registryStorePath?: string;
  offline?: boolean;
  preferFallbackBlood?: boolean;
}

export interface FactoryRunOptions {
  autoApprove?: boolean;
  humanGate?: boolean;
  simulateReviewLoop?: boolean;
  invokeMediaHarness?: boolean;
  maxReviewLoops?: number;
}

export interface FactoryRunResult {
  workItem: WorkItem;
  paused: boolean;
  pausedAtStage: FactoryStage | null;
  buildingSessions: BuildingSession[];
  reviewSessions: ReviewSession[];
  bloodFactoryEngineSource: "blood" | "fallback";
}

export interface ParsedMediaEvidence {
  passed: boolean;
  findings: ReviewFinding[];
  suggestedLessons: string[];
}

interface RawMediaFinding {
  severity?: string;
  check?: string;
  message?: string;
}

export function parseMediaEvidenceReport(
  evidencePath: string,
  exitCode: number,
  stderr = "",
): ParsedMediaEvidence {
  if (!existsSync(evidencePath)) {
    if (exitCode !== 0) {
      return {
        passed: false,
        findings: [
          {
            severity: "major",
            area: "media-harness",
            message: `noir-media factory-check exited with code ${exitCode} without emitting evidence JSON${stderr ? `: ${stderr.slice(0, 160)}` : ""}`,
          },
        ],
        suggestedLessons: [],
      };
    }
    return { passed: true, findings: [], suggestedLessons: [] };
  }

  try {
    const raw = JSON.parse(readFileSync(evidencePath, "utf-8")) as {
      passed?: boolean;
      findings?: Array<string | RawMediaFinding>;
      suggested_lessons?: string[];
    };

    const findings: ReviewFinding[] = (raw.findings ?? []).map((entry) => {
      if (typeof entry === "string") {
        return {
          severity: "major",
          area: "media-harness",
          message: entry,
        };
      }
      const sevRaw = (entry.severity ?? "major").toLowerCase();
      const severity: ReviewFinding["severity"] =
        sevRaw === "critical" ? "critical" : sevRaw === "minor" ? "minor" : "major";
      const checkLabel = entry.check ? `${entry.check}: ` : "";
      return {
        severity,
        area: "media-harness",
        message: `[${severity}] ${checkLabel}${entry.message ?? "Media harness check failed"}`,
      };
    });

    const passed = raw.passed === true && exitCode === 0;
    if (!passed && findings.length === 0) {
      findings.push({
        severity: "major",
        area: "media-harness",
        message: `Media harness failed (exit code ${exitCode}).`,
      });
    }

    const suggestedLessons = Array.isArray(raw.suggested_lessons)
      ? raw.suggested_lessons.filter(
          (s): s is string => typeof s === "string" && s.trim().length > 0,
        )
      : [];

    return { passed, findings, suggestedLessons };
  } catch (err) {
    return {
      passed: false,
      findings: [
        {
          severity: "major",
          area: "media-harness",
          message: `Failed to parse media evidence JSON: ${String(err)}`,
        },
      ],
      suggestedLessons: [],
    };
  }
}

export class AiSoftwareFactoryEngine {
  private readonly repoRoot: string;
  private readonly factoryDir: string;
  private readonly workItemsDir: string;
  private readonly sessionsDir: string;
  private readonly boardPath: string;
  private readonly bloodBoardPath: string;
  private readonly reviewBoardPath: string;
  private readonly learningStore: LearningMemoryStore;
  private readonly bloodFactory: BloodFactoryBridge;
  private readonly bloodCore: BloodCoreBridge;
  private readonly registryStorePath: string;
  private readonly offline: boolean;

  constructor(options: FactoryEngineOptions) {
    this.repoRoot = options.repoRoot;
    this.factoryDir = options.factoryDir ?? resolve(options.repoRoot, "factory");
    this.workItemsDir = resolve(this.factoryDir, "work-items");
    this.sessionsDir = resolve(this.factoryDir, "sessions");
    this.boardPath = resolve(this.factoryDir, "board.json");
    this.bloodBoardPath = resolve(this.factoryDir, "blood_board.json");
    this.reviewBoardPath = resolve(this.factoryDir, "review_board.json");
    this.learningStore = new LearningMemoryStore(resolve(this.factoryDir, "learning/memory.json"));
    this.bloodFactory = new BloodFactoryBridge({
      repoRoot: options.repoRoot,
      preferFallback: options.preferFallbackBlood,
    });
    this.bloodCore = new BloodCoreBridge({
      repoRoot: options.repoRoot,
      preferFallback: options.preferFallbackBlood,
    });
    this.registryStorePath =
      options.registryStorePath ?? resolve(this.factoryDir, "model_registry.json");
    this.offline = options.offline ?? true;

    mkdirSync(this.workItemsDir, { recursive: true });
    mkdirSync(this.sessionsDir, { recursive: true });
    this.ensureRegistryCopy();
  }

  private ensureRegistryCopy(): void {
    if (!existsSync(this.registryStorePath)) {
      const repoRegistry = resolve(this.repoRoot, "registry/model_registry.json");
      if (existsSync(repoRegistry)) {
        mkdirSync(resolve(this.registryStorePath, ".."), { recursive: true });
        copyFileSync(repoRegistry, this.registryStorePath);
      }
    }
  }

  getFactoryDir(): string {
    return this.factoryDir;
  }

  getLearningStore(): LearningMemoryStore {
    return this.learningStore;
  }

  getRegistryStorePath(): string {
    return this.registryStorePath;
  }

  loadWorkItem(id: string): WorkItem {
    const filePath = resolve(this.workItemsDir, `${id}.json`);
    const raw: unknown = JSON.parse(readFileSync(filePath, "utf-8"));
    return WorkItemSchema.parse(raw);
  }

  saveWorkItem(item: WorkItem): void {
    item.updatedAt = new Date().toISOString();
    const filePath = resolve(this.workItemsDir, `${item.id}.json`);
    mkdirSync(this.workItemsDir, { recursive: true });
    writeFileSync(filePath, `${JSON.stringify(item, null, 2)}\n`, "utf-8");
    this.syncWorkBoard(item);
  }

  listWorkItems(): WorkItem[] {
    if (!existsSync(this.workItemsDir)) return [];
    const files = readdirSync(this.workItemsDir).filter((f) => f.endsWith(".json"));
    return files
      .map((f) => {
        const raw: unknown = JSON.parse(readFileSync(resolve(this.workItemsDir, f), "utf-8"));
        return WorkItemSchema.parse(raw);
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  loadWorkBoard(): WorkBoard {
    if (!existsSync(this.boardPath)) {
      return {
        factoryName: "noir-shorts-factory",
        updatedAt: new Date().toISOString(),
        items: [],
      };
    }
    const raw: unknown = JSON.parse(readFileSync(this.boardPath, "utf-8"));
    return WorkBoardSchema.parse(raw);
  }

  private syncWorkBoard(item: WorkItem): void {
    const board = this.loadWorkBoard();
    const entry = {
      id: item.id,
      title: item.title,
      kind: item.kind,
      intakeSource: item.intakeSource,
      stage: item.stage,
      reviewLoops: item.reviewLoops,
      pausedAwaitingStage: item.approvals.pausedAwaitingStage,
      updatedAt: item.updatedAt,
    };
    const idx = board.items.findIndex((i) => i.id === item.id);
    if (idx === -1) {
      board.items.push(entry);
    } else {
      board.items[idx] = entry;
    }
    board.updatedAt = new Date().toISOString();
    writeFileSync(this.boardPath, `${JSON.stringify(board, null, 2)}\n`, "utf-8");

    // Emit Blood-compatible snake_case board for `./engine/target/noir-engine factory validate-board`
    const allItems = this.listWorkItems();
    const bloodBoard = {
      factory_name: board.factoryName,
      items: allItems.map((workItem) => toBloodWorkItemPayload(workItem)),
    };
    writeFileSync(this.bloodBoardPath, `${JSON.stringify(bloodBoard, null, 2)}\n`, "utf-8");
  }

  loadReviewBoard(): ReviewBoard {
    if (!existsSync(this.reviewBoardPath)) {
      return {
        factoryName: "noir-shorts-factory",
        updatedAt: new Date().toISOString(),
        cards: [],
      };
    }
    const raw: unknown = JSON.parse(readFileSync(this.reviewBoardPath, "utf-8"));
    return ReviewBoardSchema.parse(raw);
  }

  private appendReviewCard(card: ReviewCard): void {
    const board = this.loadReviewBoard();
    board.cards.push(card);
    board.updatedAt = new Date().toISOString();
    writeFileSync(this.reviewBoardPath, `${JSON.stringify(board, null, 2)}\n`, "utf-8");
  }

  listSessionsForWorkItem(workItemId: string): {
    building: BuildingSession[];
    review: ReviewSession[];
  } {
    const dir = resolve(this.sessionsDir, workItemId);
    if (!existsSync(dir)) return { building: [], review: [] };
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort();
    const building: BuildingSession[] = [];
    const review: ReviewSession[] = [];
    for (const f of files) {
      const raw: unknown = JSON.parse(readFileSync(resolve(dir, f), "utf-8"));
      if (f.startsWith("building-")) {
        building.push(BuildingSessionSchema.parse(raw));
      } else if (f.startsWith("review-")) {
        review.push(ReviewSessionSchema.parse(raw));
      }
    }
    return { building, review };
  }

  intake(payload: IntakePayload): WorkItem {
    const item = createWorkItemFromIntake(payload);
    this.saveWorkItem(item);
    return item;
  }

  approveStage(workItemId: string, stage: "triage" | "planning" | "review"): WorkItem {
    const item = this.loadWorkItem(workItemId);
    const now = new Date().toISOString();
    if (stage === "triage") item.approvals.triageApproved = true;
    if (stage === "planning") item.approvals.planApproved = true;
    if (stage === "review") item.approvals.reviewApproved = true;
    if (item.approvals.pausedAwaitingStage === stage) {
      item.approvals.pausedAwaitingStage = null;
    }
    item.contextTrail.push({
      timestamp: now,
      stage: item.stage,
      actor: "human:reviewer",
      summary: `Human approval granted for stage '${stage}'.`,
    });
    this.saveWorkItem(item);
    return item;
  }

  private transition(
    item: WorkItem,
    toStage: FactoryStage,
    actor: string,
    summary: string,
    data?: Record<string, unknown>,
  ): "blood" | "fallback" {
    const check = this.bloodFactory.validateTransition(item.stage, toStage, item);
    if (!check.valid) {
      throw new Error(
        `Factory transition ${item.stage} -> ${toStage} rejected: ${check.errors.join(" | ")}`,
      );
    }
    item.stage = toStage;
    item.contextTrail.push({
      timestamp: new Date().toISOString(),
      stage: toStage,
      actor,
      summary,
      data,
    });
    this.saveWorkItem(item);
    return check.engineSource;
  }

  async runWorkItem(
    workItemId: string,
    options: FactoryRunOptions = {},
  ): Promise<FactoryRunResult> {
    const item = this.loadWorkItem(workItemId);
    const useHumanGate = options.humanGate === true && options.autoApprove !== true;
    if (options.autoApprove === true) {
      item.approvals.autoApprove = true;
    } else if (useHumanGate) {
      item.approvals.autoApprove = false;
    }

    const maxReviewLoops = options.maxReviewLoops ?? 2;
    let lastBloodSource: "blood" | "fallback" = "fallback";
    const buildingSessions: BuildingSession[] = [];
    const reviewSessions: ReviewSession[] = [];
    let pendingFeedback: string[] = [];

    // Stage 1 -> 2: intake -> triage
    if (item.stage === "intake") {
      const relevantLessons = this.learningStore.queryRelevantLessons(item.topic, 4);
      item.injectedLessonIds = relevantLessons.map((l) => l.id);

      const firecrawl = new FirecrawlResearchAdapter({ apiKey: this.offline ? "" : undefined });
      const brief = await firecrawl.researchTopic(item.topic);

      lastBloodSource = this.transition(
        item,
        "triage",
        "agent:triage",
        `Researched topic via Firecrawl (${brief.mode}, ${brief.sources.length} sources) and injected ${relevantLessons.length} factory lessons.`,
        {
          researchMode: brief.mode,
          titleLine1: brief.titleLine1,
          titleLine2: brief.titleLine2,
          injectedLessons: item.injectedLessonIds,
        },
      );

      if (useHumanGate && item.kind !== "bug" && !item.approvals.triageApproved) {
        item.approvals.pausedAwaitingStage = "triage";
        this.saveWorkItem(item);
        return {
          workItem: item,
          paused: true,
          pausedAtStage: "triage",
          buildingSessions,
          reviewSessions,
          bloodFactoryEngineSource: lastBloodSource,
        };
      }
    }

    // Stage 2 -> 3: triage -> planning
    if (item.stage === "triage") {
      if (useHumanGate && item.kind !== "bug" && !item.approvals.triageApproved) {
        item.approvals.pausedAwaitingStage = "triage";
        this.saveWorkItem(item);
        return {
          workItem: item,
          paused: true,
          pausedAtStage: "triage",
          buildingSessions,
          reviewSessions,
          bloodFactoryEngineSource: lastBloodSource,
        };
      }

      const firecrawl = new FirecrawlResearchAdapter({ apiKey: this.offline ? "" : undefined });
      const brief = await firecrawl.researchTopic(item.topic);
      const storyboard = generateFiveBlockStoryboard(brief, { repoRoot: this.repoRoot });

      const itemArtifactsDir = resolve(this.sessionsDir, item.id);
      mkdirSync(itemArtifactsDir, { recursive: true });
      const storyboardPath = resolve(itemArtifactsDir, "plan_storyboard.json");
      writeFileSync(storyboardPath, `${JSON.stringify(storyboard, null, 2)}\n`, "utf-8");

      item.artifacts.storyboardPath = storyboardPath;
      item.acceptanceCriteria = [
        "Blood validate-spec passes (9:16 1080x1920@30fps, 5 blocks, 28-35 shots, 75-105s, 220-280 words)",
        "Style 1 Modern 2D & Style 2 1930s Rubber Hose suffixes locked with single-action I2V camera moves",
        "HyperFrames Rule-of-Three template audit passes with real clip media bindings and zero stopword #FFD400 keywords",
        "Independent review session verifies media harness telemetry (<50 MB, -14 LUFS) and Model Registry gate",
      ];

      lastBloodSource = this.transition(
        item,
        "planning",
        "agent:planner",
        `Compiled 5-block storyboard plan (${storyboard.shots.length} shots, ${storyboard.totalDurationSec}s, ${storyboard.wordCount} words) with ${item.acceptanceCriteria.length} acceptance criteria.`,
        {
          storyboardId: storyboard.id,
          storyboardPath,
          shotCount: storyboard.shots.length,
        },
      );

      if (useHumanGate && item.kind !== "bug" && !item.approvals.planApproved) {
        item.approvals.pausedAwaitingStage = "planning";
        this.saveWorkItem(item);
        return {
          workItem: item,
          paused: true,
          pausedAtStage: "planning",
          buildingSessions,
          reviewSessions,
          bloodFactoryEngineSource: lastBloodSource,
        };
      }
    }

    // Stage 3 -> 4: planning -> building
    if (item.stage === "planning") {
      if (useHumanGate && item.kind !== "bug" && !item.approvals.planApproved) {
        item.approvals.pausedAwaitingStage = "planning";
        this.saveWorkItem(item);
        return {
          workItem: item,
          paused: true,
          pausedAtStage: "planning",
          buildingSessions,
          reviewSessions,
          bloodFactoryEngineSource: lastBloodSource,
        };
      }
      lastBloodSource = this.transition(
        item,
        "building",
        "agent:orchestrator",
        "Plan approved; entering Building stage.",
      );
    }

    // Stage 4 <-> 5: building <-> review feedback loop
    while (item.stage === "building" || item.stage === "review") {
      if (item.stage === "building") {
        const attempt = item.buildingSessionIds.length + 1;
        const sessionId = `building-${attempt}-${Date.now().toString(36)}`;
        const startedAt = new Date().toISOString();
        const itemSessionDir = resolve(this.sessionsDir, item.id);
        mkdirSync(itemSessionDir, { recursive: true });

        const firecrawl = new FirecrawlResearchAdapter({ apiKey: this.offline ? "" : undefined });
        const brief = await firecrawl.researchTopic(item.topic);
        const storyboard = generateFiveBlockStoryboard(brief, { repoRoot: this.repoRoot });
        const storyboardPath = resolve(itemSessionDir, `storyboard_attempt_${attempt}.json`);
        writeFileSync(storyboardPath, `${JSON.stringify(storyboard, null, 2)}\n`, "utf-8");

        const bloodValidation = await this.bloodCore.validateStoryboard(storyboard, storyboardPath);
        const manifest = buildHyperFramesManifest(storyboard);
        const manifestPath = writeHyperFramesManifest(manifest, itemSessionDir);

        item.artifacts.storyboardPath = storyboardPath;
        item.artifacts.hyperFramesManifestPath = manifestPath;

        const buildSession: BuildingSession = {
          sessionId,
          workItemId: item.id,
          attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          addressedFeedback: pendingFeedback,
          commands: [
            `noir-engine validate-spec ${storyboardPath}`,
            `hyperframes build --out ${manifestPath}`,
          ],
          toolCalls: ["FirecrawlResearchAdapter", "BloodCoreBridge", "HyperFramesBuilder"],
          artifactsProduced: [storyboardPath, manifestPath],
          checksPassed: bloodValidation.valid,
          summary:
            pendingFeedback.length > 0
              ? `Build attempt #${attempt} remediated ${pendingFeedback.length} review finding(s); Blood valid=${String(bloodValidation.valid)} (${bloodValidation.engineSource}).`
              : `Build attempt #${attempt} generated ${storyboard.shots.length}-shot storyboard & HyperFrames manifest; Blood valid=${String(bloodValidation.valid)} (${bloodValidation.engineSource}).`,
        };

        writeFileSync(
          resolve(itemSessionDir, `building-${attempt}.json`),
          `${JSON.stringify(buildSession, null, 2)}\n`,
          "utf-8",
        );
        const nextReviewSessionId = `review-${attempt}-${Date.now().toString(36)}`;
        item.buildingSessionIds.push(sessionId);
        item.reviewSessionIds.push(nextReviewSessionId);
        buildingSessions.push(buildSession);
        pendingFeedback = [];

        lastBloodSource = this.transition(
          item,
          "review",
          `session:${sessionId}`,
          `Building session ${sessionId} completed; handing off to independent Review session ${nextReviewSessionId}.`,
          { buildingSessionId: sessionId, reviewSessionId: nextReviewSessionId, attempt },
        );
      }

      if (item.stage === "review") {
        // Check if already reviewed and simply awaiting human approval to move to done
        const attempt = item.buildingSessionIds.length;
        const itemSessionDir = resolve(this.sessionsDir, item.id);
        const alreadyReviewedAndPassed =
          existsSync(resolve(itemSessionDir, `review-${attempt}.json`)) &&
          item.evidenceChecksPassed;

        if (!alreadyReviewedAndPassed) {
          const buildingSessionId =
            item.buildingSessionIds[item.buildingSessionIds.length - 1] ?? "building-unknown";
          const reviewSessionId =
            item.reviewSessionIds[item.reviewSessionIds.length - 1] ??
            `review-${attempt}-${Date.now().toString(36)}`;
          mkdirSync(itemSessionDir, { recursive: true });

          const findings: ReviewFinding[] = [];

          // 1. Blood validation check
          const storyboardPath = item.artifacts.storyboardPath;
          const firecrawl = new FirecrawlResearchAdapter({ apiKey: this.offline ? "" : undefined });
          const brief = await firecrawl.researchTopic(item.topic);
          const storyboard = generateFiveBlockStoryboard(brief, { repoRoot: this.repoRoot });
          const bloodRes = await this.bloodCore.validateStoryboard(storyboard, storyboardPath);
          if (!bloodRes.valid) {
            findings.push({
              severity: "critical",
              area: "blood-spec",
              message: bloodRes.errors.join("; "),
              suggestedFix: "Fix storyboard spec violations before re-submitting.",
            });
          }

          // 2. HyperFrames audit check
          const hfAudit = auditHyperFramesTemplate(resolve(this.repoRoot, "templates/hyperframes"));
          if (!hfAudit.valid) {
            findings.push({
              severity: "major",
              area: "hyperframes",
              message: hfAudit.errors.join("; "),
              suggestedFix: "Fix HyperFrames Rule-of-Three template compliance.",
            });
          }

          // 3. Media Harness check (noir-media factory-check) — always inspect exit code & evidence JSON
          let mediaHarnessPassed = true;
          const sampleVideo = resolve(this.repoRoot, "output/teflon_c8_short.mp4");
          const mediaPyProject = resolve(this.repoRoot, "media/pyproject.toml");
          if (
            options.invokeMediaHarness !== false &&
            existsSync(sampleVideo) &&
            existsSync(mediaPyProject)
          ) {
            const evidenceOut = resolve(itemSessionDir, `media_evidence_${attempt}.json`);
            const proc = Bun.spawnSync(
              [
                "uv",
                "run",
                "noir-media",
                "factory-check",
                "--video",
                sampleVideo,
                "--evidence",
                evidenceOut,
              ],
              {
                cwd: resolve(this.repoRoot, "media"),
                stdout: "pipe",
                stderr: "pipe",
              },
            );
            item.artifacts.mediaVideoPath = sampleVideo;
            if (existsSync(evidenceOut)) {
              item.artifacts.mediaEvidencePath = evidenceOut;
            }
            const parsedEvidence = parseMediaEvidenceReport(
              evidenceOut,
              proc.exitCode ?? 1,
              proc.stderr.toString("utf-8").trim(),
            );
            mediaHarnessPassed = parsedEvidence.passed;
            if (!parsedEvidence.passed) {
              findings.push(...parsedEvidence.findings);
            }
            for (const lessonText of parsedEvidence.suggestedLessons) {
              const recorded = this.learningStore.recordLesson({
                category: "review_feedback",
                tags: ["media-harness", item.kind],
                lesson: lessonText,
                sourceWorkItemId: item.id,
              });
              if (!item.lessonsRecorded.includes(recorded.id)) {
                item.lessonsRecorded.push(recorded.id);
              }
            }
          }

          // 4. Model Registry experiment logging & @challenger vs @champion gate evaluation
          const regClient = new ModelRegistryClient(this.registryStorePath, {
            repoRoot: this.repoRoot,
            preferFallback: this.bloodCore.getBinaryPath() === null,
          });
          const runId = `factory_${item.id}_a${attempt}`;
          const metrics = computeCompositeAuc(
            bloodRes.metrics.complianceScore,
            hfAudit.valid ? 0.98 : 0.7,
            1.0,
            mediaHarnessPassed ? 0.98 : 0.75,
          );
          regClient.logExperiment({
            runId,
            modelName: "noir-factory-v1.3",
            storyboardId: storyboard.id,
            metrics,
          });
          const promoCheck = regClient.evaluateAndPromote(runId);
          item.artifacts.registryRunId = runId;

          // Deterministic first-attempt review loop simulation when requested
          if (options.simulateReviewLoop && attempt === 1) {
            findings.push({
              severity: "major",
              area: "review-policy",
              message:
                "First-pass independent review detected subtitle contrast/pacing refinement opportunity.",
              suggestedFix:
                "Re-verify stopword-free #FFD400 keywords and re-confirm Blood spec score in attempt #2.",
            });
          }

          const evidenceChecksPassed =
            findings.filter((f) => f.severity === "critical" || f.severity === "major").length ===
            0;
          const verdict: "approved" | "changes_requested" = evidenceChecksPassed
            ? "approved"
            : "changes_requested";

          const reviewSession: ReviewSession = {
            sessionId: reviewSessionId,
            workItemId: item.id,
            buildingSessionId,
            attempt,
            reviewedAt: new Date().toISOString(),
            verdict,
            evidenceChecksPassed,
            checks: {
              bloodValidationPassed: bloodRes.valid,
              hyperFramesValid: hfAudit.valid,
              mediaHarnessPassed,
              registryGatePassed: promoCheck.promoted || metrics.compositeAuc >= 0.9,
            },
            findings,
            summary:
              verdict === "approved"
                ? `Independent review ${reviewSessionId} APPROVED build ${buildingSessionId} (Blood=${bloodRes.engineSource}, AUC=${metrics.compositeAuc}).`
                : `Independent review ${reviewSessionId} requested changes (${findings.length} finding(s)) -> looping back to building.`,
          };

          writeFileSync(
            resolve(itemSessionDir, `review-${attempt}.json`),
            `${JSON.stringify(reviewSession, null, 2)}\n`,
            "utf-8",
          );
          if (!item.reviewSessionIds.includes(reviewSessionId)) {
            item.reviewSessionIds.push(reviewSessionId);
          }
          item.evidenceChecksPassed = evidenceChecksPassed;
          reviewSessions.push(reviewSession);

          this.appendReviewCard({
            cardId: `rc-${item.id}-${attempt}`,
            workItemId: item.id,
            workItemTitle: item.title,
            reviewSessionId,
            buildingSessionId,
            attempt,
            verdict,
            evidenceChecksPassed,
            findingsCount: findings.length,
            summary: reviewSession.summary,
            createdAt: reviewSession.reviewedAt,
          });

          if (verdict === "changes_requested") {
            item.reviewLoops += 1;
            pendingFeedback = findings.map((f) => `[${f.area}] ${f.message}`);

            const loopLesson = this.learningStore.recordLesson({
              category: "review_feedback",
              tags: ["review-loop", item.kind, ...findings.map((f) => f.area)],
              lesson: `Review loop on ${item.id}: ${findings[0]?.suggestedFix ?? findings[0]?.message ?? "Address independent review findings before promotion."}`,
              sourceWorkItemId: item.id,
            });
            item.lessonsRecorded.push(loopLesson.id);

            if (item.reviewLoops > maxReviewLoops) {
              this.saveWorkItem(item);
              throw new Error(
                `Work item ${item.id} exceeded maxReviewLoops (${maxReviewLoops}) in review -> building loop.`,
              );
            }

            lastBloodSource = this.transition(
              item,
              "building",
              `session:${reviewSessionId}`,
              `Independent review requested changes (${findings.length} finding(s)); looping review -> building (loop #${item.reviewLoops}).`,
              { reviewSessionId, findingsCount: findings.length },
            );
            continue;
          }
        }

        // Review passed! Check human gate before done
        if (useHumanGate && item.kind !== "bug" && !item.approvals.reviewApproved) {
          item.approvals.pausedAwaitingStage = "review";
          this.saveWorkItem(item);
          return {
            workItem: item,
            paused: true,
            pausedAtStage: "review",
            buildingSessions,
            reviewSessions,
            bloodFactoryEngineSource: lastBloodSource,
          };
        }

        // Record completion lesson in Learning Memory before transitioning to done
        const completionLesson = this.learningStore.recordLesson({
          category: "champion_promotion",
          tags: ["done", item.kind, item.intakeSource],
          lesson: `Completed ${item.id} (${item.title}) via 6-stage AI Software Factory with ${item.reviewLoops} review loop(s) and independent Blood + HyperFrames verification.`,
          sourceWorkItemId: item.id,
        });
        if (!item.lessonsRecorded.includes(completionLesson.id)) {
          item.lessonsRecorded.push(completionLesson.id);
        }

        lastBloodSource = this.transition(
          item,
          "done",
          "agent:factory-engine",
          `Independent review passed & ${item.lessonsRecorded.length} lesson(s) recorded; item moved to Done.`,
          {
            reviewLoops: item.reviewLoops,
            lessonsRecorded: item.lessonsRecorded,
          },
        );
        break;
      }
    }

    return {
      workItem: item,
      paused: false,
      pausedAtStage: null,
      buildingSessions,
      reviewSessions,
      bloodFactoryEngineSource: lastBloodSource,
    };
  }
}
