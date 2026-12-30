import { z } from "zod";

export const FactoryStageSchema = z.enum([
  "intake",
  "triage",
  "planning",
  "building",
  "review",
  "done",
]);
export type FactoryStage = z.infer<typeof FactoryStageSchema>;

export const FACTORY_STAGES: ReadonlyArray<FactoryStage> = [
  "intake",
  "triage",
  "planning",
  "building",
  "review",
  "done",
];

export const IntakeSourceSchema = z.enum(["github", "linear", "slack", "sentry", "cli"]);
export type IntakeSource = z.infer<typeof IntakeSourceSchema>;

export const WorkItemKindSchema = z.enum(["feature", "bug", "short", "refactor", "ops"]);
export type WorkItemKind = z.infer<typeof WorkItemKindSchema>;

export const ContextTrailEntrySchema = z.object({
  timestamp: z.string().min(1),
  stage: FactoryStageSchema,
  actor: z.string().min(1),
  summary: z.string().min(1),
  data: z.record(z.unknown()).optional(),
});
export type ContextTrailEntry = z.infer<typeof ContextTrailEntrySchema>;

export const ApprovalStateSchema = z.object({
  autoApprove: z.boolean().default(false),
  triageApproved: z.boolean().default(false),
  planApproved: z.boolean().default(false),
  reviewApproved: z.boolean().default(false),
  pausedAwaitingStage: FactoryStageSchema.nullable().default(null),
});
export type ApprovalState = z.infer<typeof ApprovalStateSchema>;

export const WorkItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  topic: z.string().min(1),
  description: z.string().default(""),
  kind: WorkItemKindSchema.default("short"),
  intakeSource: IntakeSourceSchema,
  externalRef: z.string().nullable().default(null),
  stage: FactoryStageSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  approvals: ApprovalStateSchema,
  acceptanceCriteria: z.array(z.string()).default([]),
  injectedLessonIds: z.array(z.string()).default([]),
  lessonsRecorded: z.array(z.string()).default([]),
  buildingSessionIds: z.array(z.string()).default([]),
  reviewSessionIds: z.array(z.string()).default([]),
  reviewLoops: z.number().int().nonnegative().default(0),
  evidenceChecksPassed: z.boolean().default(false),
  artifacts: z
    .object({
      storyboardPath: z.string().optional(),
      hyperFramesManifestPath: z.string().optional(),
      mediaVideoPath: z.string().optional(),
      mediaEvidencePath: z.string().optional(),
      registryRunId: z.string().optional(),
    })
    .default({}),
  contextTrail: z.array(ContextTrailEntrySchema).default([]),
});
export type WorkItem = z.infer<typeof WorkItemSchema>;

export const BuildingSessionSchema = z.object({
  sessionId: z.string().min(1),
  workItemId: z.string().min(1),
  attempt: z.number().int().positive(),
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1),
  addressedFeedback: z.array(z.string()).default([]),
  commands: z.array(z.string()).default([]),
  toolCalls: z.array(z.string()).default([]),
  artifactsProduced: z.array(z.string()).default([]),
  checksPassed: z.boolean(),
  summary: z.string().min(1),
});
export type BuildingSession = z.infer<typeof BuildingSessionSchema>;

export const ReviewFindingSchema = z.object({
  severity: z.enum(["critical", "major", "minor"]),
  area: z.string().min(1),
  message: z.string().min(1),
  suggestedFix: z.string().optional(),
});
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

export const ReviewSessionSchema = z.object({
  sessionId: z.string().min(1),
  workItemId: z.string().min(1),
  buildingSessionId: z.string().min(1),
  attempt: z.number().int().positive(),
  reviewedAt: z.string().min(1),
  verdict: z.enum(["approved", "changes_requested"]),
  evidenceChecksPassed: z.boolean(),
  checks: z.object({
    bloodValidationPassed: z.boolean(),
    hyperFramesValid: z.boolean(),
    mediaHarnessPassed: z.boolean(),
    registryGatePassed: z.boolean(),
  }),
  findings: z.array(ReviewFindingSchema).default([]),
  summary: z.string().min(1),
});
export type ReviewSession = z.infer<typeof ReviewSessionSchema>;

export const ReviewCardSchema = z.object({
  cardId: z.string().min(1),
  workItemId: z.string().min(1),
  workItemTitle: z.string().min(1),
  reviewSessionId: z.string().min(1),
  buildingSessionId: z.string().min(1),
  attempt: z.number().int().positive(),
  verdict: z.enum(["approved", "changes_requested"]),
  evidenceChecksPassed: z.boolean(),
  findingsCount: z.number().int().nonnegative(),
  summary: z.string().min(1),
  createdAt: z.string().min(1),
});
export type ReviewCard = z.infer<typeof ReviewCardSchema>;

export const WorkBoardSchema = z.object({
  factoryName: z.string().min(1),
  updatedAt: z.string().min(1),
  items: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      kind: WorkItemKindSchema,
      intakeSource: IntakeSourceSchema,
      stage: FactoryStageSchema,
      reviewLoops: z.number().int().nonnegative(),
      pausedAwaitingStage: FactoryStageSchema.nullable(),
      updatedAt: z.string().min(1),
    }),
  ),
});
export type WorkBoard = z.infer<typeof WorkBoardSchema>;

export const ReviewBoardSchema = z.object({
  factoryName: z.string().min(1),
  updatedAt: z.string().min(1),
  cards: z.array(ReviewCardSchema),
});
export type ReviewBoard = z.infer<typeof ReviewBoardSchema>;

export const LearningEntrySchema = z.object({
  id: z.string().min(1),
  category: z.enum([
    "convention",
    "architecture",
    "failure_pattern",
    "review_feedback",
    "champion_promotion",
  ]),
  tags: z.array(z.string()).default([]),
  lesson: z.string().min(1),
  sourceWorkItemId: z.string().nullable().default(null),
  createdAt: z.string().min(1),
});
export type LearningEntry = z.infer<typeof LearningEntrySchema>;

export const LearningMemorySchema = z.object({
  factoryName: z.string().min(1),
  updatedAt: z.string().min(1),
  entries: z.array(LearningEntrySchema),
});
export type LearningMemory = z.infer<typeof LearningMemorySchema>;
