import { describe, expect, test } from "bun:test";
import {
  type FetchLike,
  FirecrawlResearchAdapter,
  generateFiveBlockStoryboard,
} from "../src/adapters/firecrawl.ts";

describe("Firecrawl Research Adapter", () => {
  test("offline mode resolves known dark-history case files deterministically", async () => {
    const adapter = new FirecrawlResearchAdapter({ apiKey: "" });
    expect(adapter.hasApiKey()).toBe(false);

    const brief = await adapter.researchTopic("Teflon C8 1998 Parkersburg");
    expect(brief.mode).toBe("offline");
    expect(brief.titleLine1).toBe("EL VENENO EN TU SARTÉN");
    expect(brief.year).toBe("1998");
    expect(brief.sources.length).toBeGreaterThanOrEqual(2);
  });

  test("API mode sends official Firecrawl /v1/search request with Bearer auth", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    let capturedBody = "";

    const mockFetch: FetchLike = async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("Authorization") ?? "";
      capturedBody = String(init?.body ?? "");

      return new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              url: "https://archive.example.org/pfoa-1998",
              title: "DuPont PFOA Internal Archive",
              description: "Declassified 1998 litigation documents.",
              markdown: "# DuPont PFOA Archive\nDetails on C8 contamination.",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const adapter = new FirecrawlResearchAdapter({
      apiKey: "fc-test-token",
      fetchImpl: mockFetch,
    });

    const brief = await adapter.researchTopic("Teflon C8 1998", 2);
    expect(brief.mode).toBe("firecrawl_api");
    expect(capturedUrl).toBe("https://api.firecrawl.dev/v1/search");
    expect(capturedAuth).toBe("Bearer fc-test-token");
    expect(capturedBody).toContain('"formats":["markdown"]');
    expect(brief.sources[0]?.url).toBe("https://archive.example.org/pfoa-1998");

    const storyboard = generateFiveBlockStoryboard(brief);
    expect(storyboard.shots.length).toBe(30);
    expect(
      storyboard.shots.filter((s) => s.block === 1).every((s) => s.style === "modern_2d"),
    ).toBe(true);
    expect(
      storyboard.shots.filter((s) => s.block === 3).every((s) => s.style === "rubber_hose_1930s"),
    ).toBe(true);
  });

  test("API mode sends official Firecrawl /v1/scrape request", async () => {
    const mockFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            markdown: "# Radium Girls 1922\nFactory records.",
            metadata: {
              title: "Radium Girls Archive",
              description: "Historical labor lawsuit",
              sourceURL: "https://archive.example.org/radium",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const adapter = new FirecrawlResearchAdapter({
      apiKey: "fc-test-token",
      fetchImpl: mockFetch,
    });

    const scraped = await adapter.scrapeUrl("https://archive.example.org/radium");
    expect(scraped.title).toBe("Radium Girls Archive");
    expect(scraped.markdown).toContain("Radium Girls 1922");
  });
});
