import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import {
  type BlockId,
  type CameraMove,
  DEFAULT_AUDIO_SPEC,
  DEFAULT_CANVAS_SPEC,
  type Shot,
  type Storyboard,
  type StyleId,
  type SubtitleCue,
  type VoiceProfileId,
  countWords,
} from "../schemas/storyboard.ts";
import { compileStyleAnchor, loadBloodStoryboard, pickEmphasisWord } from "./blood-bridge.ts";

export const ResearchSourceSchema = z.object({
  title: z.string().min(1),
  url: z.string().url(),
  snippet: z.string().min(1),
  markdown: z.string().optional(),
});
export type ResearchSource = z.infer<typeof ResearchSourceSchema>;

export const ResearchBriefSchema = z.object({
  topic: z.string().min(1),
  titleLine1: z.string().min(1),
  titleLine2: z.string().min(1),
  year: z.string().min(1),
  location: z.string().min(1),
  keyFigure: z.string().min(1),
  coldDataAnalogy: z.string().min(1),
  presentImpact: z.string().min(1),
  mode: z.enum(["firecrawl_api", "offline"]),
  sources: z.array(ResearchSourceSchema).min(1),
});
export type ResearchBrief = z.infer<typeof ResearchBriefSchema>;

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface FirecrawlAdapterOptions {
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

const FirecrawlSearchResponseSchema = z.object({
  success: z.boolean(),
  data: z
    .array(
      z.object({
        url: z.string().url(),
        title: z.string().optional(),
        description: z.string().optional(),
        markdown: z.string().optional(),
      }),
    )
    .default([]),
});

const FirecrawlScrapeResponseSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      markdown: z.string().optional(),
      metadata: z
        .object({
          title: z.string().optional(),
          description: z.string().optional(),
          sourceURL: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

interface OfflineCaseFile {
  match: RegExp;
  brief: Omit<ResearchBrief, "topic" | "mode">;
}

const OFFLINE_KNOWLEDGE_BASE: ReadonlyArray<OfflineCaseFile> = [
  {
    match: /(tefl[oó]n|c8|pfoa|dupont|sart[eé]n)/i,
    brief: {
      titleLine1: "EL VENENO EN TU SARTÉN",
      titleLine2: "(1998 — TEFLÓN / C8)",
      year: "1998",
      location: "Parkersburg, West Virginia",
      keyFigure: "Robert Bilott y el granjero Wilbur Tennant",
      coldDataAnalogy:
        "7.100 toneladas de residuos tóxicos equivalen a llenar 280 piscinas olímpicas junto al río Ohio",
      presentImpact:
        "Hoy el 99% de la sangre humana analizada en el planeta contiene rastros de C8",
      sources: [
        {
          title: "Parkersburg PFOA Contamination Historical Archive (1998)",
          url: "https://archive.example.org/history/parkersburg-c8-1998",
          snippet:
            "In 1998, West Virginia farmer Wilbur Tennant documented 190 dead cattle near Dry Run landfill, triggering attorney Robert Bilott's discovery of internal DuPont PFOA (C8) memos.",
        },
        {
          title: "C8 Science Panel Epidemiological Findings",
          url: "https://archive.example.org/science/c8-panel-report",
          snippet:
            "Independent studies of 69,000 residents linked PFOA exposure to six serious medical conditions while blood tests revealed near-universal global persistence.",
        },
      ],
    },
  },
  {
    match: /(radium|radio|chicas del radio|pintura)/i,
    brief: {
      titleLine1: "LA PINTURA QUE BRILLABA",
      titleLine2: "(1922 — RADIUM GIRLS)",
      year: "1922",
      location: "Orange, New Jersey",
      keyFigure: "Grace Fryer y las obreras de US Radium",
      coldDataAnalogy:
        "Cada pincel lamido depositaba radiación que tarda 1.600 años en reducirse a la mitad",
      presentImpact:
        "Su juicio fundó las leyes modernas de seguridad laboral que protegen a millones hoy",
      sources: [
        {
          title: "US Radium Corporation Dial Painters Dossier (1922)",
          url: "https://archive.example.org/history/radium-girls-1922",
          snippet:
            "Factory workers were instructed to lip-point brushes dipped in luminous radium paint while company executives handled the same compound behind lead shields.",
        },
      ],
    },
  },
];

export class FirecrawlResearchAdapter {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: FirecrawlAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.FIRECRAWL_API_KEY;
    this.baseUrl = (options.baseUrl ?? "https://api.firecrawl.dev").replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  hasApiKey(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  async scrapeUrl(url: string): Promise<ResearchSource> {
    if (!this.apiKey) {
      return {
        title: `Offline Archive Snapshot: ${url}`,
        url,
        snippet: "Deterministic offline scrape snapshot (FIRECRAWL_API_KEY not configured).",
      };
    }

    const response = await this.fetchImpl(`${this.baseUrl}/v1/scrape`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        url,
        formats: ["markdown"],
        onlyMainContent: true,
      }),
    });

    if (!response.ok) {
      throw new Error(`Firecrawl /v1/scrape failed with HTTP ${response.status}`);
    }

    const rawJson: unknown = await response.json();
    const parsed = FirecrawlScrapeResponseSchema.parse(rawJson);
    const markdown = parsed.data?.markdown ?? "";
    return {
      title: parsed.data?.metadata?.title ?? url,
      url: parsed.data?.metadata?.sourceURL ?? url,
      snippet: parsed.data?.metadata?.description ?? markdown.slice(0, 240),
      markdown,
    };
  }

  async researchTopic(topic: string, limit = 3): Promise<ResearchBrief> {
    const offlineMatch = OFFLINE_KNOWLEDGE_BASE.find((entry) => entry.match.test(topic));

    if (this.apiKey) {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          query: `${topic} dark history documentary archive facts`,
          limit,
          scrapeOptions: {
            formats: ["markdown"],
            onlyMainContent: true,
          },
        }),
      });

      if (!response.ok) {
        throw new Error(`Firecrawl /v1/search failed with HTTP ${response.status}`);
      }

      const rawJson: unknown = await response.json();
      const parsed = FirecrawlSearchResponseSchema.parse(rawJson);
      const sources: ResearchSource[] = parsed.data.map((item) => ({
        title: item.title ?? item.url,
        url: item.url,
        snippet: item.description ?? item.markdown?.slice(0, 220) ?? "Scraped primary source.",
        markdown: item.markdown,
      }));

      if (sources.length > 0) {
        const base = offlineMatch?.brief ?? buildGenericBriefMeta(topic);
        return {
          ...base,
          topic,
          mode: "firecrawl_api",
          sources,
        };
      }
    }

    if (offlineMatch) {
      return {
        ...offlineMatch.brief,
        topic,
        mode: "offline",
      };
    }

    const generic = buildGenericBriefMeta(topic);
    return {
      ...generic,
      topic,
      mode: "offline",
    };
  }
}

function buildGenericBriefMeta(topic: string): Omit<ResearchBrief, "topic" | "mode"> {
  const cleanTitle = topic.trim().toUpperCase().slice(0, 32);
  return {
    titleLine1: cleanTitle || "EL SECRETO OCULTO",
    titleLine2: "(ARCHIVO HISTÓRICO DESCLASIFICADO)",
    year: "1964",
    location: "Archivo Industrial Federal",
    keyFigure: "un investigador anónimo y tres testigos clave",
    coldDataAnalogy: "los documentos sellados superaban en altura a un edificio de doce pisos",
    presentImpact: "las consecuencias de aquella decisión siguen activas en nuestra vida cotidiana",
    sources: [
      {
        title: `Historical Dossier: ${topic}`,
        url: "https://archive.example.org/history/declassified-dossier",
        snippet: `Compiled archival notes regarding ${topic}, internal corporate records, and public impact.`,
      },
    ],
  };
}

interface ShotTemplate {
  block: BlockId;
  speaker: VoiceProfileId;
  narration: string;
  highlightWord: string;
  sceneEn: string;
  actionEn: string;
  cameraMove: CameraMove;
  sfxCue: string | null;
}

const CAMERA_PHRASE: Record<CameraMove, string> = {
  slow_push_in: "slow push-in camera",
  slow_pan_left: "slow pan left camera",
  slow_pan_right: "slow pan right camera",
  subtle_zoom_out: "slow zoom out camera",
  static_hold: "static camera",
};

function splitIntoSubtitleCues(
  narration: string,
  highlightWord: string,
  startSec: number,
  endSec: number,
): SubtitleCue[] {
  const words = narration.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 4) {
    chunks.push(words.slice(i, i + 4).join(" "));
  }
  const chunkDuration = (endSec - startSec) / Math.max(1, chunks.length);
  return chunks.map((chunk, idx) => {
    const cueStart = Number((startSec + idx * chunkDuration).toFixed(2));
    const cueEnd = Number((startSec + (idx + 1) * chunkDuration).toFixed(2));
    const pickedHighlight = pickEmphasisWord(chunk, highlightWord);
    return {
      text: chunk.toUpperCase(),
      highlightWord: pickedHighlight,
      startSec: cueStart,
      endSec: cueEnd > cueStart ? cueEnd : Number((cueStart + 0.25).toFixed(2)),
    };
  });
}

export function generateFiveBlockStoryboard(
  brief: ResearchBrief,
  options: { repoRoot?: string } = {},
): Storyboard {
  // Single Source of Truth: for the canonical Teflon/C8 topic, load registry/sample_teflon_c8.json when available
  const repoRoot = options.repoRoot ?? resolve(import.meta.dir, "../../..");
  const canonicalPath = resolve(repoRoot, "registry/sample_teflon_c8.json");
  if (/(tefl[oó]n|c8|pfoa|dupont|sart[eé]n)/i.test(brief.topic) && existsSync(canonicalPath)) {
    const canonical = loadBloodStoryboard(canonicalPath);
    return {
      ...canonical,
      sources: brief.sources.map((s) => ({
        title: s.title,
        url: s.url,
        snippet: s.snippet,
      })),
    };
  }
  const shotTemplates: ShotTemplate[] = [
    // Block 1: Dialogue Hook (0:00 - 0:09, 3 shots, modern_2d)
    {
      block: 1,
      speaker: "naive",
      narration: "¿Sabías que tu sartén esconde un secreto oscuro?",
      highlightWord: "SECRETO",
      sceneEn: "Naive character holding a shiny frying pan in a cozy kitchen, wide curious eyes",
      actionEn: "character tilts frying pan gently toward viewer",
      cameraMove: "slow_push_in",
      sfxCue: "projector_click",
    },
    {
      block: 1,
      speaker: "skeptic",
      narration: "Eso suena a exageración de internet otra vez.",
      highlightWord: "EXAGERACIÓN",
      sceneEn: "Skeptic character crossing arms at a café table with raised eyebrow and coffee mug",
      actionEn: "character shakes head dismissively",
      cameraMove: "static_hold",
      sfxCue: null,
    },
    {
      block: 1,
      speaker: "naive",
      narration: "No. En mil novecientos noventa y ocho explotó.",
      highlightWord: "EXPLOTÓ",
      sceneEn: "Naive character sliding a manila evidence folder across the table dramatically",
      actionEn: "hand slides folder forward onto table",
      cameraMove: "slow_push_in",
      sfxCue: "stamp_slam",
    },

    // Block 2: Historical Anchor (0:09 - 0:27, 6 shots, rubber_hose_1930s)
    {
      block: 2,
      speaker: "narrator",
      narration: `Todo comenzó en ${brief.year}, en ${brief.location}.`,
      highlightWord: brief.year,
      sceneEn: "Vintage 1930s map of industrial valley with towering smokestacks on the horizon",
      actionEn: "ink smoke curls upward from factory chimneys",
      cameraMove: "slow_pan_right",
      sfxCue: null,
    },
    {
      block: 2,
      speaker: "narrator",
      narration: "Un granjero notó que su ganado moría inexplicablemente.",
      highlightWord: "MORÍA",
      sceneEn: "Somber rubber-hose farmer standing beside a dark creek looking at eerie white foam",
      actionEn: "thick white foam drifts slowly across dark water",
      cameraMove: "slow_pan_left",
      sfxCue: "low_boom",
    },
    {
      block: 2,
      speaker: "narrator",
      narration: "El arroyo junto a su finca echaba espuma blanca.",
      highlightWord: "ESPUMA",
      sceneEn: "Close-up of industrial drainage pipe pouring bubbling gray liquid into a stream",
      actionEn: "bubbling liquid flows steadily from iron pipe",
      cameraMove: "slow_push_in",
      sfxCue: null,
    },
    {
      block: 2,
      speaker: "narrator",
      narration: "Nadie en el pueblo quería enfrentar al gigante.",
      highlightWord: "GIGANTE",
      sceneEn: "Massive silhouetted chemical factory looming over tiny vintage houses at dusk",
      actionEn: "factory searchlight sweeps slowly across dark sky",
      cameraMove: "subtle_zoom_out",
      sfxCue: null,
    },
    {
      block: 2,
      speaker: "narrator",
      narration: "Hasta que el abogado Robert Bilott aceptó investigar.",
      highlightWord: "INVESTIGAR",
      sceneEn: "Noir 1930s lawyer at wooden desk lit by banker lamp holding a battered VHS tape",
      actionEn: "lawyer leans forward adjusting glasses",
      cameraMove: "slow_push_in",
      sfxCue: "typewriter_ding",
    },
    {
      block: 2,
      speaker: "narrator",
      narration: "Pidió documentos internos y recibió ciento diez mil páginas.",
      highlightWord: "PÁGINAS",
      sceneEn: "Towering stacks of cardboard archive boxes filling a dim narrow office room",
      actionEn: "dust motes drift through a single window beam",
      cameraMove: "slow_pan_right",
      sfxCue: null,
    },

    // Block 3: Conflict & Cold Data Analogy (0:27 - 0:57, 10 shots, rubber_hose_1930s)
    {
      block: 3,
      speaker: "narrator",
      narration: "Entre esos papeles apareció un código repetido: C8.",
      highlightWord: "C8",
      sceneEn: "Magnifying glass hovering over faded typed memo stamped CONFIDENTIAL C8",
      actionEn: "magnifying glass glides steadily across paper",
      cameraMove: "slow_push_in",
      sfxCue: "stamp_slam",
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "Un químico sintético usado para fabricar recubrimientos antiadherentes.",
      highlightWord: "QUÍMICO",
      sceneEn: "Vintage cartoon laboratory flasks bubbling over Bunsen burners in heavy shadow",
      actionEn: "bubbles rise steadily inside glass flasks",
      cameraMove: "static_hold",
      sfxCue: null,
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "Los archivos probaban que la empresa conocía riesgos.",
      highlightWord: "RIESGOS",
      sceneEn: "Shadowy boardroom executives gathered around a long table hiding black folders",
      actionEn: "executive slides stamped folder into briefcase",
      cameraMove: "slow_pan_left",
      sfxCue: null,
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "Desde los años sesenta sus pruebas internas fallaban.",
      highlightWord: "FALLABAN",
      sceneEn: "1930s scientist staring grimly at a dark chalkboard covered in warning triangles",
      actionEn: "scientist underlines warning symbol with chalk",
      cameraMove: "slow_push_in",
      sfxCue: "low_boom",
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "Aun así vertieron siete mil cien toneladas contaminadas.",
      highlightWord: "TONELADAS",
      sceneEn: "Row of rusting vintage metal drums stacked along an endless muddy riverbank",
      actionEn: "raindrops fall steadily over corroded barrels",
      cameraMove: "slow_pan_right",
      sfxCue: null,
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "Equivale a doscientas ochenta piscinas olímpicas de veneno.",
      highlightWord: "VENENO",
      sceneEn:
        "Surreal 1930s infographic showing endless rows of dark olympic pools stretching to horizon",
      actionEn: "dark liquid ripples gently across pool surfaces",
      cameraMove: "subtle_zoom_out",
      sfxCue: "whoosh_transition",
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "El compuesto jamás se degrada en la naturaleza.",
      highlightWord: "JAMÁS",
      sceneEn: "Indestructible molecular chain hovering like iron shackles over a sepia globe",
      actionEn: "molecular chain rotates slowly in place",
      cameraMove: "static_hold",
      sfxCue: null,
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "Viajó por el agua, la lluvia y cultivos.",
      highlightWord: "LLUVIA",
      sceneEn: "Dark storm clouds raining heavy ink droplets over vintage farms and rivers",
      actionEn: "rain streaks fall continuously across sky",
      cameraMove: "slow_pan_left",
      sfxCue: null,
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "El negocio generaba mil millones cada solo año.",
      highlightWord: "MILLONES",
      sceneEn: "Vintage cash register spitting endless paper receipts into a towering pile",
      actionEn: "paper receipt tape scrolls upward continuously",
      cameraMove: "slow_push_in",
      sfxCue: "cash_register",
    },
    {
      block: 3,
      speaker: "narrator",
      narration: "Y la multa inicial apenas rozó sus ganancias.",
      highlightWord: "MULTA",
      sceneEn: "Tiny coin dropping onto a colossal balance scale outweighed by gold bars",
      actionEn: "scale arm barely budges under tiny coin",
      cameraMove: "static_hold",
      sfxCue: null,
    },

    // Block 4: Present & Global Connection (0:57 - 1:18, 7 shots, rubber_hose_1930s)
    {
      block: 4,
      speaker: "narrator",
      narration: "Cuando estudiaron a sesenta y nueve mil vecinos.",
      highlightWord: "VECINOS",
      sceneEn: "Long queue of 1930s townspeople waiting outside a stark brick clinic",
      actionEn: "vintage clinic clock pendulum swings steadily",
      cameraMove: "slow_pan_right",
      sfxCue: "projector_click",
    },
    {
      block: 4,
      speaker: "narrator",
      narration: "Confirmaron seis enfermedades graves ligadas al compuesto C8.",
      highlightWord: "ENFERMEDADES",
      sceneEn: "Medical ledger book open on wooden desk stamped with six bold dark seals",
      actionEn: "page edge flutters softly under desk lamp",
      cameraMove: "slow_push_in",
      sfxCue: null,
    },
    {
      block: 4,
      speaker: "narrator",
      narration: "Luego buscaron sangre humana sin rastro del químico.",
      highlightWord: "SANGRE",
      sceneEn: "Vintage microscope lens illuminating glowing test tubes in a dark archive",
      actionEn: "microscope dial turns slowly into focus",
      cameraMove: "static_hold",
      sfxCue: null,
    },
    {
      block: 4,
      speaker: "narrator",
      narration: "Tuvieron que recurrir a muestras guardadas desde 1950.",
      highlightWord: "1950",
      sceneEn: "Frosty steel vault door opening to reveal antique glass vials from 1950",
      actionEn: "cold mist drifts slowly out of vault",
      cameraMove: "slow_push_in",
      sfxCue: "low_boom",
    },
    {
      block: 4,
      speaker: "narrator",
      narration: "Hoy el noventa y nueve porciento lo llevamos.",
      highlightWord: "NOVENTA",
      sceneEn: "Sepia world map covered in glowing ink dots spanning every continent",
      actionEn: "ink dots pulse softly across continents",
      cameraMove: "subtle_zoom_out",
      sfxCue: null,
    },
    {
      block: 4,
      speaker: "narrator",
      narration: "Incluso en osos polares del remoto Ártico helado.",
      highlightWord: "ÁRTICO",
      sceneEn: "Lonely rubber-hose polar bear standing on a drifting ice floe under dark stars",
      actionEn: "ice floe drifts gently across dark sea",
      cameraMove: "slow_pan_left",
      sfxCue: null,
    },
    {
      block: 4,
      speaker: "narrator",
      narration: "Cambiaron el nombre químico, pero la familia sigue.",
      highlightWord: "SIGUE",
      sceneEn: "Factory worker pasting a fresh white label over an old hazard barrel",
      actionEn: "hand smooths new label over barrel",
      cameraMove: "slow_push_in",
      sfxCue: "stamp_slam",
    },

    // Block 5: Closing & CTA (1:18 - 1:30, 4 shots, modern_2d)
    {
      block: 5,
      speaker: "skeptic",
      narration: "Espera... entonces esto no terminó en los noventa.",
      highlightWord: "TERMINÓ",
      sceneEn: "Skeptic character staring wide-eyed at the open evidence dossier on café table",
      actionEn: "character sets coffee mug down slowly",
      cameraMove: "slow_push_in",
      sfxCue: null,
    },
    {
      block: 5,
      speaker: "naive",
      narration: "Para nada. Miles de químicos eternos siguen activos.",
      highlightWord: "ACTIVOS",
      sceneEn: "Naive character pointing solemnly at a modern kitchen shelf of cookware",
      actionEn: "character gestures calmly toward kitchen shelf",
      cameraMove: "static_hold",
      sfxCue: null,
    },
    {
      block: 5,
      speaker: "skeptic",
      narration: "Qué locura que casi nadie conozca esta historia.",
      highlightWord: "HISTORIA",
      sceneEn: "Both characters looking seriously toward viewer in warm editorial lighting",
      actionEn: "both characters nod slowly in agreement",
      cameraMove: "subtle_zoom_out",
      sfxCue: "whoosh_transition",
    },
    {
      block: 5,
      speaker: "naive",
      narration: "Comenta qué otro caso oscuro debemos destapar ahora.",
      highlightWord: "COMENTA",
      sceneEn: "Naive character holding vintage microphone with bold graphic arrow pointing down",
      actionEn: "character taps microphone gently once",
      cameraMove: "slow_push_in",
      sfxCue: "projector_click",
    },
  ];

  const shotDurationSec = 3.0;
  const shots: Shot[] = shotTemplates.map((tpl, index) => {
    const startSec = Number((index * shotDurationSec).toFixed(2));
    const endSec = Number(((index + 1) * shotDurationSec).toFixed(2));
    const style: StyleId = tpl.block === 1 || tpl.block === 5 ? "modern_2d" : "rubber_hose_1930s";
    const imagePromptEn = compileStyleAnchor(style, tpl.sceneEn);
    const i2vMotionPromptEn = `${tpl.actionEn}, ${CAMERA_PHRASE[tpl.cameraMove]}`;
    const lipSyncRequired = tpl.block === 1 || tpl.block === 5;

    return {
      shotNumber: index + 1,
      block: tpl.block,
      startSec,
      endSec,
      durationSec: shotDurationSec,
      speaker: tpl.speaker,
      narration: tpl.narration,
      style,
      imagePromptEn,
      i2vMotionPromptEn,
      cameraMove: tpl.cameraMove,
      lipSyncRequired,
      sfxCue: tpl.sfxCue,
      subtitles: splitIntoSubtitleCues(tpl.narration, tpl.highlightWord, startSec, endSec),
    };
  });

  const totalDurationSec = Number((shots.length * shotDurationSec).toFixed(2));
  const wordCount = shots.reduce((acc, s) => acc + countWords(s.narration), 0);

  return {
    id: `sb_${brief.year}_${brief.topic
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 24)}`,
    titleLine1: brief.titleLine1,
    titleLine2: brief.titleLine2,
    topic: brief.topic,
    language: "es",
    totalDurationSec,
    wordCount,
    canvas: DEFAULT_CANVAS_SPEC,
    audio: DEFAULT_AUDIO_SPEC,
    shots,
    sources: brief.sources.map((s) => ({
      title: s.title,
      url: s.url,
      snippet: s.snippet,
    })),
  };
}
