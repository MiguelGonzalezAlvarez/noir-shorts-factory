import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type LearningEntry, type LearningMemory, LearningMemorySchema } from "./schemas.ts";

export function createSeedLearningMemory(): LearningMemory {
  const now = new Date().toISOString();
  return {
    factoryName: "noir-shorts-factory",
    updatedAt: now,
    entries: [
      {
        id: "learn-001",
        category: "convention",
        tags: ["storyboard", "blood", "single-source-of-truth"],
        lesson:
          "Always anchor Teflon/C8 and canonical shorts to registry/sample_teflon_c8.json so Blood, Bun, HyperFrames, and FFmpeg share identical timing and subtitles.",
        sourceWorkItemId: null,
        createdAt: now,
      },
      {
        id: "learn-002",
        category: "failure_pattern",
        tags: ["i2v", "camera", "blood"],
        lesson:
          "I2V motion prompts must declare exactly one subject action and one camera move (slow push-in, slow zoom out, static camera, slow pan) to pass engine/styles.blood.",
        sourceWorkItemId: null,
        createdAt: now,
      },
      {
        id: "learn-003",
        category: "failure_pattern",
        tags: ["grain", "ffmpeg", "size", "video"],
        lesson:
          "Use subtle luma-only 16mm film grain (sigma ~7) and libx264 -crf 24 -maxrate 3500k -bufsize 7000k to keep 90s 1080x1920 shorts under 50 MB without obscuring the soft radial vignette.",
        sourceWorkItemId: null,
        createdAt: now,
      },
      {
        id: "learn-004",
        category: "review_feedback",
        tags: ["subtitles", "hyperframes", "spanish"],
        lesson:
          "Filter Spanish stopwords (que, a, y, de, no, la, el, en) when selecting #FFD400 highlight keywords and ensure zero subtitle gaps during active Block 5 speech.",
        sourceWorkItemId: null,
        createdAt: now,
      },
      {
        id: "learn-005",
        category: "architecture",
        tags: ["audio", "elevenlabs", "dsp"],
        lesson:
          "Apply >120Hz high-pass filter and vintage radio compression exclusively to the Narrator voice bus while keeping Naive and Skeptic clean Modern 2D voices at -14 LUFS.",
        sourceWorkItemId: null,
        createdAt: now,
      },
    ],
  };
}

export class LearningMemoryStore {
  private readonly memoryPath: string;

  constructor(memoryPath: string) {
    this.memoryPath = memoryPath;
  }

  load(): LearningMemory {
    if (!existsSync(this.memoryPath)) {
      const seed = createSeedLearningMemory();
      this.save(seed);
      return seed;
    }
    const raw: unknown = JSON.parse(readFileSync(this.memoryPath, "utf-8"));
    return LearningMemorySchema.parse(raw);
  }

  save(memory: LearningMemory): void {
    mkdirSync(dirname(this.memoryPath), { recursive: true });
    memory.updatedAt = new Date().toISOString();
    writeFileSync(this.memoryPath, `${JSON.stringify(memory, null, 2)}\n`, "utf-8");
  }

  queryRelevantLessons(topic: string, limit = 5): LearningEntry[] {
    const memory = this.load();
    const tokens = topic
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2);

    const scored = memory.entries.map((entry) => {
      const haystack = `${entry.lesson} ${entry.tags.join(" ")} ${entry.category}`.toLowerCase();
      let score = entry.category === "convention" || entry.category === "failure_pattern" ? 1 : 0;
      for (const tok of tokens) {
        if (haystack.includes(tok)) score += 2;
      }
      return { entry, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.entry);
  }

  recordLesson(input: {
    category: LearningEntry["category"];
    tags: string[];
    lesson: string;
    sourceWorkItemId: string | null;
  }): LearningEntry {
    const memory = this.load();
    const existing = memory.entries.find(
      (e) => e.lesson.toLowerCase() === input.lesson.toLowerCase(),
    );
    if (existing) {
      return existing;
    }

    const entry: LearningEntry = {
      id: `learn-${String(memory.entries.length + 1).padStart(3, "0")}`,
      category: input.category,
      tags: input.tags,
      lesson: input.lesson,
      sourceWorkItemId: input.sourceWorkItemId,
      createdAt: new Date().toISOString(),
    };
    memory.entries.push(entry);
    this.save(memory);
    return entry;
  }
}
