import type { IntakeSource, WorkItem, WorkItemKind } from "./schemas.ts";

export interface IntakePayload {
  source: IntakeSource;
  title: string;
  topic?: string;
  description?: string;
  kind?: WorkItemKind;
  externalRef?: string | null;
  autoApprove?: boolean;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  body?: string;
  url?: string;
  labels?: Array<{ name: string }>;
}

export function createWorkItemFromIntake(payload: IntakePayload): WorkItem {
  const now = new Date().toISOString();
  const slug = payload.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  const id = `wf-${slug || "item"}-${Date.now().toString(36)}`;
  const kind: WorkItemKind = payload.kind ?? "short";
  const topic = payload.topic ?? payload.title;

  return {
    id,
    title: payload.title,
    topic,
    description: payload.description ?? `Dark-history short production request: ${topic}`,
    kind,
    intakeSource: payload.source,
    externalRef: payload.externalRef ?? null,
    stage: "intake",
    createdAt: now,
    updatedAt: now,
    approvals: {
      autoApprove: payload.autoApprove ?? false,
      triageApproved: false,
      planApproved: false,
      reviewApproved: false,
      pausedAwaitingStage: null,
    },
    acceptanceCriteria: [],
    injectedLessonIds: [],
    lessonsRecorded: [],
    buildingSessionIds: [],
    reviewSessionIds: [],
    reviewLoops: 0,
    evidenceChecksPassed: false,
    artifacts: {},
    contextTrail: [
      {
        timestamp: now,
        stage: "intake",
        actor: `intake:${payload.source}`,
        summary: `Work item ingested from ${payload.source}: "${payload.title}"`,
        data: {
          kind,
          externalRef: payload.externalRef ?? null,
        },
      },
    ],
  };
}

export function normalizeExternalIntake(
  source: IntakeSource,
  rawEvent: Record<string, unknown>,
  autoApprove = false,
): WorkItem {
  const title =
    typeof rawEvent.title === "string"
      ? rawEvent.title
      : typeof rawEvent.summary === "string"
        ? rawEvent.summary
        : typeof rawEvent.text === "string"
          ? rawEvent.text.slice(0, 80)
          : `Untitled ${source} request`;

  const description =
    typeof rawEvent.body === "string"
      ? rawEvent.body
      : typeof rawEvent.description === "string"
        ? rawEvent.description
        : typeof rawEvent.text === "string"
          ? rawEvent.text
          : "";

  const externalRef =
    typeof rawEvent.url === "string"
      ? rawEvent.url
      : typeof rawEvent.id === "string" || typeof rawEvent.id === "number"
        ? `${source}#${String(rawEvent.id)}`
        : null;

  const kind: WorkItemKind =
    source === "sentry" || /bug|fix|error|crash/i.test(title) ? "bug" : "short";

  return createWorkItemFromIntake({
    source,
    title,
    topic: title,
    description,
    kind,
    externalRef,
    autoApprove,
  });
}

export function fetchGitHubIssues(repo?: string, limit = 5): GitHubIssueSummary[] {
  const args = [
    "issue",
    "list",
    "--limit",
    String(limit),
    "--json",
    "number,title,body,url,labels",
  ];
  if (repo) {
    args.push("--repo", repo);
  }
  const proc = Bun.spawnSync(["gh", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    return [];
  }
  try {
    const parsed = JSON.parse(proc.stdout.toString("utf-8")) as GitHubIssueSummary[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
