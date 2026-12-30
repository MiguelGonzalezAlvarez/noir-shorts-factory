import { describe, expect, test } from "bun:test";
import {
  BloodCoreBridge,
  compileStyleAnchor,
  lintI2VMotionPrompt,
  validateStoryboardLocal,
} from "../src/adapters/blood-bridge.ts";
import {
  FirecrawlResearchAdapter,
  generateFiveBlockStoryboard,
} from "../src/adapters/firecrawl.ts";

describe("Blood Core Bridge, Style Anchor Compiler & I2V Linter", () => {
  test("compileStyleAnchor appends mandatory negative prompt suffixes", () => {
    const modern = compileStyleAnchor("modern_2d", "Two friends at a café table");
    expect(modern).toContain("--no photorealistic, 3d render");
    expect(modern).toContain("Modern 2D");

    const vintage = compileStyleAnchor(
      "rubber_hose_1930s",
      "Dark factory billowing smoke",
      "Recurring 1930s farmer",
    );
    expect(vintage).toContain("Recurring 1930s farmer");
    expect(vintage).toContain("--no modern colors, 3d, smooth digital art");
    expect(vintage).toContain("Fleischer");
  });

  test("lintI2VMotionPrompt accepts single-action + single-camera-move", () => {
    const ok = lintI2VMotionPrompt("character tilts frying pan gently, slow push-in camera");
    expect(ok.valid).toBe(true);
    expect(ok.detectedCameraMoves).toEqual(["push_in"]);
  });

  test("lintI2VMotionPrompt rejects multiple camera moves or chained actions", () => {
    const multiCam = lintI2VMotionPrompt("smoke rises, slow push-in camera then pan left rapidly");
    expect(multiCam.valid).toBe(false);
    expect(multiCam.errors.some((e) => e.includes("single-camera-move"))).toBe(true);

    const multiAction = lintI2VMotionPrompt(
      "lawyer opens folder and then runs out the door, static hold camera",
    );
    expect(multiAction.valid).toBe(false);
    expect(multiAction.errors.some((e) => e.includes("single-action"))).toBe(true);
  });

  test("validateStoryboardLocal catches style mismatches across blocks", async () => {
    const adapter = new FirecrawlResearchAdapter({ apiKey: "" });
    const storyboard = generateFiveBlockStoryboard(await adapter.researchTopic("Teflon C8 1998"));

    const validRes = validateStoryboardLocal(storyboard);
    expect(validRes.valid).toBe(true);
    expect(validRes.metrics.blocksPresent).toEqual([1, 2, 3, 4, 5]);
    expect(validRes.metrics.complianceScore).toBeGreaterThanOrEqual(0.95);

    // Break Block 1 style on purpose
    const broken = structuredClone(storyboard);
    const firstShot = broken.shots[0];
    if (firstShot) {
      firstShot.style = "rubber_hose_1930s";
    }
    const invalidRes = validateStoryboardLocal(broken);
    expect(invalidRes.valid).toBe(false);
    expect(invalidRes.errors.some((e) => e.includes("must use style 'modern_2d'"))).toBe(true);
  });

  test("BloodCoreBridge supports fallback mode cleanly", async () => {
    const bridge = new BloodCoreBridge({ preferFallback: true });
    expect(bridge.getBinaryPath()).toBeNull();

    const adapter = new FirecrawlResearchAdapter({ apiKey: "" });
    const storyboard = generateFiveBlockStoryboard(await adapter.researchTopic("Teflon C8 1998"));
    const result = await bridge.validateStoryboard(storyboard);
    expect(result.valid).toBe(true);
    expect(result.engineSource).toBe("fallback");
  });
});
