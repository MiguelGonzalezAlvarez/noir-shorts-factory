import { resolve } from "node:path";
import { exportDashboardHtml, serveFactoryDashboard } from "./dashboard.ts";
import { AiSoftwareFactoryEngine } from "./engine.ts";
import { fetchGitHubIssues } from "./intake.ts";
import {
  type IntakeSource,
  IntakeSourceSchema,
  type WorkItemKind,
  WorkItemKindSchema,
} from "./schemas.ts";

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "help";
  const repoRoot = process.cwd();
  const factoryDirArg = getArg(args, "--factory-dir");
  const engine = new AiSoftwareFactoryEngine({
    repoRoot,
    factoryDir: factoryDirArg ? resolve(repoRoot, factoryDirArg) : undefined,
    offline: !hasFlag(args, "--online"),
  });

  switch (command) {
    case "intake": {
      const sourceRaw = getArg(args, "--source") ?? "cli";
      const source: IntakeSource = IntakeSourceSchema.parse(sourceRaw);
      const kindRaw = getArg(args, "--kind") ?? "short";
      const kind: WorkItemKind = WorkItemKindSchema.parse(kindRaw);
      const title =
        getArg(args, "--title") ?? getArg(args, "--topic") ?? "Teflon C8 1998 Dark History Short";
      const topic = getArg(args, "--topic") ?? title;
      const autoApprove = hasFlag(args, "--auto-approve");

      if (source === "github" && hasFlag(args, "--sync")) {
        const issues = fetchGitHubIssues(getArg(args, "--repo"), 3);
        const created = issues.map((issue) =>
          engine.intake({
            source: "github",
            title: issue.title,
            topic: issue.title,
            description: issue.body ?? "",
            externalRef: issue.url ?? `github#${issue.number}`,
            kind,
            autoApprove,
          }),
        );
        console.log(JSON.stringify({ synced: created.length, items: created }, null, 2));
        break;
      }

      const item = engine.intake({
        source,
        title,
        topic,
        kind,
        externalRef: getArg(args, "--ref") ?? null,
        autoApprove,
      });
      console.log(JSON.stringify(item, null, 2));
      break;
    }

    case "run": {
      const existingId = getArg(args, "--id");
      const autoApprove = hasFlag(args, "--auto-approve") || !hasFlag(args, "--human-gate");
      const humanGate = hasFlag(args, "--human-gate");
      const simulateReviewLoop = hasFlag(args, "--simulate-review-loop");

      let workItemId = existingId;
      if (!workItemId) {
        const sourceRaw = getArg(args, "--source") ?? "cli";
        const source: IntakeSource = IntakeSourceSchema.parse(sourceRaw);
        const topic = getArg(args, "--topic") ?? "Teflon C8 1998 Parkersburg DuPont";
        const title = getArg(args, "--title") ?? topic;
        const created = engine.intake({
          source,
          title,
          topic,
          kind: "short",
          autoApprove,
        });
        workItemId = created.id;
      }

      const result = await engine.runWorkItem(workItemId, {
        autoApprove,
        humanGate,
        simulateReviewLoop,
        invokeMediaHarness: !hasFlag(args, "--skip-media-harness"),
      });

      console.log(
        JSON.stringify(
          {
            workItemId: result.workItem.id,
            stage: result.workItem.stage,
            paused: result.paused,
            pausedAtStage: result.pausedAtStage,
            reviewLoops: result.workItem.reviewLoops,
            buildingSessions: result.workItem.buildingSessionIds,
            reviewSessions: result.workItem.reviewSessionIds,
            evidenceChecksPassed: result.workItem.evidenceChecksPassed,
            lessonsRecorded: result.workItem.lessonsRecorded,
            bloodFactoryEngineSource: result.bloodFactoryEngineSource,
          },
          null,
          2,
        ),
      );
      break;
    }

    case "approve": {
      const id = args[1] ?? getArg(args, "--id");
      const stage = getArg(args, "--stage");
      if (!id || (stage !== "triage" && stage !== "planning" && stage !== "review")) {
        console.error(
          "Usage: bun run factory approve <work-item-id> --stage <triage|planning|review>",
        );
        process.exit(1);
      }
      const updated = engine.approveStage(id, stage);
      console.log(
        JSON.stringify(
          { id: updated.id, stage: updated.stage, approvals: updated.approvals },
          null,
          2,
        ),
      );
      break;
    }

    case "board": {
      console.log(
        JSON.stringify(
          {
            workBoard: engine.loadWorkBoard(),
            reviewBoard: engine.loadReviewBoard(),
          },
          null,
          2,
        ),
      );
      break;
    }

    case "learn": {
      const lesson = getArg(args, "--lesson");
      if (lesson) {
        const entry = engine.getLearningStore().recordLesson({
          category: "convention",
          tags: (getArg(args, "--tags") ?? "manual").split(","),
          lesson,
          sourceWorkItemId: getArg(args, "--id") ?? null,
        });
        console.log(JSON.stringify(entry, null, 2));
      } else {
        console.log(JSON.stringify(engine.getLearningStore().load(), null, 2));
      }
      break;
    }

    case "dashboard": {
      const port = Number(getArg(args, "--port") ?? "4173");
      serveFactoryDashboard(engine, port);
      break;
    }

    case "export-dashboard": {
      const outPath = resolve(repoRoot, getArg(args, "--out") ?? "output/factory_dashboard.html");
      const written = exportDashboardHtml(engine, outPath);
      console.log(JSON.stringify({ exported: written }, null, 2));
      break;
    }

    default: {
      console.log(
        [
          "noir-shorts-factory AI Software Factory CLI (Mastra 6-Stage Architecture)",
          "",
          "Usage:",
          '  bun run factory intake --source <github|linear|slack|sentry|cli> --topic "Teflon C8 1998" [--factory-dir dir]',
          '  bun run factory run --topic "Teflon C8 1998" [--auto-approve | --human-gate] [--simulate-review-loop] [--factory-dir dir]',
          "  bun run factory approve <id> --stage <triage|planning|review> [--factory-dir dir]",
          "  bun run factory board [--factory-dir dir]",
          "  bun run factory learn [--lesson '...'] [--factory-dir dir]",
          "  bun run factory dashboard [--port 4173] [--factory-dir dir]",
          "  bun run factory export-dashboard --out output/factory_dashboard.html [--factory-dir dir]",
        ].join("\n"),
      );
    }
  }
}

if (import.meta.main) {
  await main();
}
