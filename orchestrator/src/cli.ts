import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BloodCoreBridge } from "./adapters/blood-bridge.ts";
import { FirecrawlResearchAdapter } from "./adapters/firecrawl.ts";
import {
  auditHyperFramesTemplate,
  buildHyperFramesManifest,
  writeHyperFramesManifest,
} from "./adapters/hyperframes.ts";
import { runPipeline } from "./pipeline/runner.ts";
import { ModelRegistryClient } from "./registry/model-registry.ts";
import { StoryboardSchema } from "./schemas/storyboard.ts";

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

  switch (command) {
    case "run": {
      const topic = getArg(args, "--topic") ?? "Teflon C8 1998 Parkersburg DuPont";
      const offline = hasFlag(args, "--offline");
      const autoPromote = hasFlag(args, "--promote");
      const invokeMediaPipeline = hasFlag(args, "--render") || hasFlag(args, "--invoke-media");
      const outDir = getArg(args, "--out");
      const registryStore = getArg(args, "--store");
      const report = await runPipeline({
        topic,
        repoRoot,
        outDir: outDir ? resolve(repoRoot, outDir) : undefined,
        registryStorePath: registryStore ? resolve(repoRoot, registryStore) : undefined,
        offline,
        autoPromote,
        invokeMediaPipeline,
      });
      console.log(
        JSON.stringify(
          {
            runId: report.runId,
            storyboardId: report.storyboard.id,
            shots: report.storyboard.shots.length,
            durationSec: report.storyboard.totalDurationSec,
            wordCount: report.storyboard.wordCount,
            bloodValid: report.validation.valid,
            bloodEngineSource: report.validation.engineSource,
            hyperFramesValid: report.hyperFrames.audit.valid,
            hyperFramesManifestPath: report.hyperFrames.manifestPath,
            pythonMediaPipelineInvoked: report.pythonMediaPipelineInvoked,
            compositeAuc: report.registry.compositeAuc,
            promotion: report.registry.promotion,
          },
          null,
          2,
        ),
      );
      break;
    }

    case "research": {
      const topic = getArg(args, "--topic") ?? "Teflon C8 1998";
      const adapter = new FirecrawlResearchAdapter();
      const brief = await adapter.researchTopic(topic);
      console.log(JSON.stringify(brief, null, 2));
      break;
    }

    case "validate": {
      const storyboardPath = getArg(args, "--storyboard");
      if (!storyboardPath) {
        console.error("Missing required --storyboard <path.json>");
        process.exit(1);
      }
      const absPath = resolve(repoRoot, storyboardPath);
      const raw: unknown = JSON.parse(readFileSync(absPath, "utf-8"));
      const storyboard = StoryboardSchema.parse(raw);
      const bridge = new BloodCoreBridge({ repoRoot });
      const result = await bridge.validateStoryboard(storyboard, absPath);
      console.log(JSON.stringify(result, null, 2));
      if (!result.valid) {
        process.exit(1);
      }
      break;
    }

    case "hyperframes": {
      const templateDir = resolve(repoRoot, getArg(args, "--dir") ?? "templates/hyperframes");
      const storyboardPath = getArg(args, "--storyboard");
      if (storyboardPath) {
        const raw: unknown = JSON.parse(readFileSync(resolve(repoRoot, storyboardPath), "utf-8"));
        const storyboard = StoryboardSchema.parse(raw);
        const manifest = buildHyperFramesManifest(storyboard);
        writeHyperFramesManifest(manifest, templateDir);
      }
      const audit = auditHyperFramesTemplate(templateDir);
      console.log(JSON.stringify(audit, null, 2));
      if (!audit.valid) {
        process.exit(1);
      }
      break;
    }

    case "registry": {
      const sub = args[1] ?? "status";
      const storePath = resolve(
        repoRoot,
        getArg(args, "--store") ?? "registry/model_registry.json",
      );
      const client = new ModelRegistryClient(storePath, { repoRoot });
      if (sub === "status") {
        console.log(JSON.stringify(client.load(), null, 2));
      } else if (sub === "promote") {
        const runId = getArg(args, "--run");
        console.log(JSON.stringify(client.evaluateAndPromote(runId), null, 2));
      } else if (sub === "rollback") {
        const runId = getArg(args, "--run");
        console.log(JSON.stringify(client.rollbackChampion(runId), null, 2));
      } else {
        console.error(`Unknown registry subcommand: ${sub}`);
        process.exit(1);
      }
      break;
    }

    default: {
      console.log(
        [
          "noir-shorts-factory Bun Orchestrator CLI",
          "",
          "Usage:",
          '  bun run pipeline run --topic "Teflon C8 1998" [--offline] [--promote] [--render] [--out dir]',
          '  bun run pipeline research --topic "Radium Girls 1922"',
          "  bun run pipeline validate --storyboard registry/sample_teflon_c8.json",
          "  bun run pipeline hyperframes [--storyboard path.json]",
          "  bun run pipeline registry <status|promote|rollback> [--store registry/model_registry.json]",
        ].join("\n"),
      );
    }
  }
}

if (import.meta.main) {
  await main();
}
