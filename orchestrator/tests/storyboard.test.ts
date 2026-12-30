import { describe, expect, test } from "bun:test";
import {
  FirecrawlResearchAdapter,
  generateFiveBlockStoryboard,
} from "../src/adapters/firecrawl.ts";
import {
  DEFAULT_AUDIO_SPEC,
  DEFAULT_CANVAS_SPEC,
  StoryboardSchema,
  SubtitleCueSchema,
  countWords,
} from "../src/schemas/storyboard.ts";

describe("Storyboard & Technical Spec Schemas", () => {
  test("generated 5-block storyboard satisfies strict Zod schema", async () => {
    const adapter = new FirecrawlResearchAdapter({ apiKey: "" });
    const brief = await adapter.researchTopic("Teflon C8 1998 Parkersburg DuPont");
    const storyboard = generateFiveBlockStoryboard(brief);

    const parsed = StoryboardSchema.safeParse(storyboard);
    expect(parsed.success).toBe(true);
    expect(storyboard.canvas).toEqual(DEFAULT_CANVAS_SPEC);
    expect(storyboard.audio).toEqual(DEFAULT_AUDIO_SPEC);
    expect(storyboard.shots.length).toBeGreaterThanOrEqual(28);
    expect(storyboard.shots.length).toBeLessThanOrEqual(35);
    expect(storyboard.totalDurationSec).toBeGreaterThanOrEqual(75);
    expect(storyboard.totalDurationSec).toBeLessThanOrEqual(105);
    expect(storyboard.wordCount).toBeGreaterThanOrEqual(220);
    expect(storyboard.wordCount).toBeLessThanOrEqual(280);
  });

  test("subtitle cue rejects more than 5 words", () => {
    const tooLong = SubtitleCueSchema.safeParse({
      text: "THIS SUBTITLE HAS WAY TOO MANY WORDS",
      highlightWord: "TOO",
      startSec: 0,
      endSec: 1.5,
    });
    expect(tooLong.success).toBe(false);

    const valid = SubtitleCueSchema.safeParse({
      text: "EL QUÍMICO JAMÁS MUERE",
      highlightWord: "JAMÁS",
      startSec: 0,
      endSec: 1.5,
    });
    expect(valid.success).toBe(true);
  });

  test("countWords counts Spanish/English words accurately", () => {
    expect(countWords("¿Sabías que tu sartén esconde un secreto?")).toBe(7);
    expect(countWords("   uno   dos   tres  ")).toBe(3);
  });
});
