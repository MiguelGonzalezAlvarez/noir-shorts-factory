import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ModelRegistryClient } from "../registry/model-registry.ts";
import type { AiSoftwareFactoryEngine } from "./engine.ts";
import { FACTORY_STAGES, type FactoryStage } from "./schemas.ts";

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderFactoryDashboardHtml(engine: AiSoftwareFactoryEngine): string {
  const board = engine.loadWorkBoard();
  const reviewBoard = engine.loadReviewBoard();
  const workItems = engine.listWorkItems();
  const learning = engine.getLearningStore().load();
  const registry = new ModelRegistryClient(engine.getRegistryStorePath(), {
    preferFallback: true,
  }).load();

  const stageLabels: Record<FactoryStage, string> = {
    intake: "1. Intake",
    triage: "2. Triage",
    planning: "3. Planning",
    building: "4. Building",
    review: "5. Review",
    done: "6. Done",
  };

  const columnsHtml = FACTORY_STAGES.map((stage) => {
    const cards = board.items.filter((i) => i.stage === stage);
    const cardsHtml =
      cards.length === 0
        ? `<div class="empty-slot">No active items</div>`
        : cards
            .map(
              (c) => `
          <article class="work-card">
            <div class="card-meta">
              <span class="badge source">${escapeHtml(c.intakeSource.toUpperCase())}</span>
              <span class="badge kind">${escapeHtml(c.kind)}</span>
              ${c.reviewLoops > 0 ? `<span class="badge loop">loops: ${c.reviewLoops}</span>` : ""}
              ${c.pausedAwaitingStage ? `<span class="badge gate">gate: ${escapeHtml(c.pausedAwaitingStage)}</span>` : ""}
            </div>
            <h4>${escapeHtml(c.title)}</h4>
            <code>${escapeHtml(c.id)}</code>
          </article>`,
            )
            .join("\n");

    return `
      <section class="kanban-col" data-stage="${stage}">
        <header class="col-header">
          <span>${stageLabels[stage]}</span>
          <span class="count">${cards.length}</span>
        </header>
        <div class="col-body">${cardsHtml}</div>
      </section>`;
  }).join("\n");

  const reviewCardsHtml =
    reviewBoard.cards.length === 0
      ? `<div class="empty-slot">No independent review cards yet.</div>`
      : reviewBoard.cards
          .slice()
          .reverse()
          .map(
            (rc) => `
        <article class="review-card ${rc.verdict === "approved" ? "is-pass" : "is-loop"}">
          <div class="card-meta">
            <span class="badge ${rc.verdict === "approved" ? "pass" : "loop"}">${escapeHtml(rc.verdict.toUpperCase())}</span>
            <span class="badge">attempt #${rc.attempt}</span>
            <span class="badge">findings: ${rc.findingsCount}</span>
          </div>
          <h4>${escapeHtml(rc.workItemTitle)}</h4>
          <p>${escapeHtml(rc.summary)}</p>
          <div class="session-pair">
            <span>Build: <code>${escapeHtml(rc.buildingSessionId)}</code></span>
            <span>Review: <code>${escapeHtml(rc.reviewSessionId)}</code></span>
          </div>
        </article>`,
          )
          .join("\n");

  const trailHtml = workItems
    .slice(-3)
    .reverse()
    .map((item) => {
      const steps = item.contextTrail
        .map(
          (t) =>
            `<li><span class="trail-stage">${escapeHtml(t.stage)}</span> <strong>${escapeHtml(t.actor)}</strong> — ${escapeHtml(t.summary)}</li>`,
        )
        .join("");
      return `
        <div class="trail-block">
          <h4>${escapeHtml(item.title)} <code>${escapeHtml(item.id)}</code></h4>
          <ul class="trail-list">${steps}</ul>
        </div>`;
    })
    .join("\n");

  const learningHtml = learning.entries
    .slice()
    .reverse()
    .slice(0, 8)
    .map(
      (l) => `
      <li class="lesson-item">
        <span class="badge">${escapeHtml(l.category)}</span>
        <strong>${escapeHtml(l.id)}</strong>: ${escapeHtml(l.lesson)}
      </li>`,
    )
    .join("\n");

  const runsHtml = registry.runs
    .slice(-5)
    .reverse()
    .map(
      (r) => `
      <tr>
        <td><code>${escapeHtml(r.run_id)}</code></td>
        <td>${escapeHtml(r.model_version)}</td>
        <td>${r.auc_score.toFixed(3)}</td>
        <td>${r.quality_score.toFixed(3)}</td>
        <td><span class="badge ${r.status === "champion" ? "pass" : ""}">${escapeHtml(r.status)}</span></td>
      </tr>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Noir Shorts Factory — AI Software Factory Dashboard</title>
    <style>
      :root {
        --bg: #090b10;
        --panel: #111520;
        --card: #171c2b;
        --border: #252c40;
        --text: #eef2ff;
        --muted: #98a2b3;
        --gold: #ffd400;
        --green: #22c55e;
        --amber: #f59e0b;
        --blue: #38bdf8;
      }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        background: var(--bg);
        color: var(--text);
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
        padding: 24px;
        line-height: 1.45;
      }
      .top-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        border-bottom: 1px solid var(--border);
        padding-bottom: 16px;
        margin-bottom: 24px;
      }
      .top-bar h1 { font-size: 22px; letter-spacing: 0.04em; text-transform: uppercase; }
      .top-bar h1 span { color: var(--gold); }
      .subtitle { color: var(--muted); font-size: 13px; margin-top: 4px; }
      .stats { display: flex; gap: 12px; }
      .stat-pill {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 8px 14px;
        font-size: 12px;
      }
      .stat-pill strong { color: var(--gold); margin-left: 6px; }
      h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); margin-bottom: 12px; }
      .kanban {
        display: grid;
        grid-template-columns: repeat(6, minmax(170px, 1fr));
        gap: 12px;
        margin-bottom: 28px;
        overflow-x: auto;
      }
      @media (max-width: 1080px) {
        .kanban {
          grid-template-columns: repeat(2, minmax(220px, 1fr));
        }
        .grid-2 {
          grid-template-columns: 1fr;
        }
        .top-bar {
          flex-direction: column;
          align-items: flex-start;
          gap: 12px;
        }
      }
      .kanban-col {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 10px;
        display: flex;
        flex-direction: column;
        min-height: 220px;
      }
      .col-header {
        display: flex;
        justify-content: space-between;
        padding: 10px 12px;
        border-bottom: 1px solid var(--border);
        font-size: 12px;
        font-weight: 700;
        text-transform: uppercase;
      }
      .col-header .count { color: var(--gold); }
      .col-body { padding: 10px; display: flex; flex-direction: column; gap: 8px; }
      .work-card, .review-card {
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 10px;
        font-size: 12px;
      }
      .review-card.is-pass { border-left: 3px solid var(--green); }
      .review-card.is-loop { border-left: 3px solid var(--amber); }
      .work-card h4, .review-card h4 { font-size: 13px; margin: 6px 0 4px; }
      .work-card code, .review-card code { color: var(--blue); font-size: 11px; }
      .card-meta { display: flex; flex-wrap: wrap; gap: 4px; }
      .badge {
        display: inline-block;
        padding: 2px 6px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 700;
        background: #1f273c;
        color: var(--text);
      }
      .badge.pass { background: rgba(34, 197, 94, 0.2); color: var(--green); }
      .badge.loop { background: rgba(245, 158, 11, 0.2); color: var(--amber); }
      .badge.gate { background: rgba(255, 212, 0, 0.2); color: var(--gold); }
      .badge.source { background: rgba(56, 189, 248, 0.18); color: var(--blue); }
      .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 24px; }
      .panel {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 16px;
      }
      .review-grid { display: grid; gap: 10px; }
      .session-pair { display: flex; justify-content: space-between; margin-top: 8px; font-size: 11px; color: var(--muted); }
      .trail-block { margin-bottom: 12px; }
      .trail-list { list-style: none; margin-top: 6px; display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
      .trail-stage {
        display: inline-block;
        min-width: 68px;
        color: var(--gold);
        font-weight: 700;
        text-transform: uppercase;
        font-size: 10px;
      }
      .lesson-list { list-style: none; display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); }
      th { color: var(--muted); font-size: 11px; text-transform: uppercase; }
      .empty-slot { color: var(--muted); font-size: 12px; font-style: italic; padding: 8px; }
    </style>
  </head>
  <body>
    <header class="top-bar">
      <div>
        <h1>NOIR SHORTS <span>AI SOFTWARE FACTORY</span></h1>
        <p class="subtitle">Mastra 6-Stage Staged Automation · Blood Policy Core · Independent Review Sessions · Learning Memory</p>
      </div>
      <div class="stats">
        <div class="stat-pill">Work Items<strong>${board.items.length}</strong></div>
        <div class="stat-pill">Review Cards<strong>${reviewBoard.cards.length}</strong></div>
        <div class="stat-pill">Lessons<strong>${learning.entries.length}</strong></div>
        <div class="stat-pill">@champion<strong>${escapeHtml(registry.champion_run_id)}</strong></div>
      </div>
    </header>

    <h2>Work Board (6 Stages: Intake → Triage → Planning → Building ↔ Review → Done)</h2>
    <section class="kanban">${columnsHtml}</section>

    <section class="grid-2">
      <div class="panel">
        <h2>Independent Review Board</h2>
        <div class="review-grid">${reviewCardsHtml}</div>
      </div>
      <div class="panel">
        <h2>Context Trail &amp; Session Inspector</h2>
        ${trailHtml || `<div class="empty-slot">No context trails recorded yet.</div>`}
      </div>
    </section>

    <section class="grid-2">
      <div class="panel">
        <h2>Learning Infrastructure (factory/learning/memory.json)</h2>
        <ul class="lesson-list">${learningHtml}</ul>
      </div>
      <div class="panel">
        <h2>Model Registry (@champion / @challenger)</h2>
        <table>
          <thead>
            <tr><th>Run ID</th><th>Model</th><th>AUC</th><th>Quality</th><th>Status</th></tr>
          </thead>
          <tbody>${runsHtml}</tbody>
        </table>
      </div>
    </section>
  </body>
</html>
`;
}

export function exportDashboardHtml(engine: AiSoftwareFactoryEngine, outPath: string): string {
  const html = renderFactoryDashboardHtml(engine);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html, "utf-8");
  return outPath;
}

export function serveFactoryDashboard(engine: AiSoftwareFactoryEngine, port = 4173): void {
  const server = Bun.serve({
    port,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/board") {
        return Response.json({
          workBoard: engine.loadWorkBoard(),
          reviewBoard: engine.loadReviewBoard(),
          learning: engine.getLearningStore().load(),
        });
      }
      return new Response(renderFactoryDashboardHtml(engine), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    },
  });
  console.log(`AI Software Factory Dashboard running at http://localhost:${server.port}`);
}
