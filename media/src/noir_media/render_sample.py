"""End-to-end sample short video generator (`noir-media render-sample`).

Produces a real, playable 90-second (30 shots x 3.0s) 1080x1920, 30fps, H.264/MP4
dark-history short:
  "EL VENENO EN TU SARTÉN (1998 — TEFLÓN / C8)"
"""

from __future__ import annotations

import json
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from PIL import Image

from noir_media.aligner import align_segments_fallback, build_subtitle_cues
from noir_media.audio_synth import render_master_audio
from noir_media.compositor import verify_short_spec
from noir_media.config import CANVAS_HEIGHT, CANVAS_WIDTH, FPS, PIXEL_FORMAT, VIDEO_CODEC
from noir_media.frame_renderer import (
    compose_full_frame,
    extract_window_frame,
    render_shot_base_image,
    render_static_header_canvas,
)
from noir_media.models import (
    NarrativeBlock,
    SfxType,
    ShotSpec,
    StoryboardSpec,
    SubtitleCue,
    TranscriptSegment,
    VisualStyle,
    VoiceRole,
)

DEFAULT_STORYBOARD_PATH = Path(__file__).resolve().parents[3] / "registry" / "sample_teflon_c8.json"

_BLOCK_MAP: dict[int, NarrativeBlock] = {
    1: "dialogue_hook",
    2: "historical_anchor",
    3: "conflict_data",
    4: "present_connection",
    5: "closing_cta",
}


def _infer_scene_key(block: NarrativeBlock, style: VisualStyle, text: str, prompt: str) -> str:
    """Strictly match visual scene to narrative block and shot content."""
    if style == "Modern2D" or block in ("dialogue_hook", "closing_cta"):
        return "kitchen_pan"
    blob = f"{text} {prompt}".lower()
    if block == "historical_anchor":
        if any(k in blob for k in ("vaca", "ganado", "cattle", "farm", "tennant", "granja", "arroyo", "creek")):
            return "cattle_field"
        if any(k in blob for k in ("abogado", "bilott", "lawyer", "página", "archivo", "dossier", "box")):
            return "secret_dossier"
        return "parkersburg_1998"
    if block == "conflict_data":
        if any(k in blob for k in ("río", "river", "ohio", "agua", "water", "tonelada", "piscina", "gota", "vert")):
            return "toxic_river"
        if any(k in blob for k in ("c8", "pfoa", "químic", "molécul", "flúor", "lab", "flask", "hígado", "científic")):
            return "lab_flask"
        if any(k in blob for k in ("planta", "fábrica", "factory", "humo", "producción")):
            return "factory_chimney"
        return "secret_dossier"
    # present_connection
    if any(k in blob for k in ("genx", "pfas", "sustituto", "químic", "lab")):
        return "lab_flask"
    if any(k in blob for k in ("sartén", "pan", "envase", "ropa")):
        return "pan_heat"
    if any(k in blob for k in ("multa", "tribunal", "juicio", "fine", "court")):
        return "courtroom_scale"
    return "blood_globe"


def _map_sfx(raw_sfx: str | None) -> SfxType:
    """Map arbitrary storyboard SFX names onto supported synthesized SFX types."""
    if not raw_sfx:
        return "none"
    s = raw_sfx.lower().strip()
    if s in ("none", "", "null"):
        return "none"
    if any(k in s for k in ("stamp", "slam", "gavel", "paper", "thud")):
        return "stamp_slam"
    if any(k in s for k in ("boom", "bass", "hit", "impact", "drop", "thunder")):
        return "low_boom"
    if any(k in s for k in ("scratch", "vinyl", "record")):
        return "record_scratch"
    if any(k in s for k in ("whoosh", "swish", "sweep", "sizzle", "wind")):
        return "whoosh"
    return "projector_click"


def load_storyboard_from_json(path: str | Path) -> StoryboardSpec:
    """Load a StoryboardSpec from Blood snake_case OR Bun camelCase JSON (single source of truth)."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))

    title1 = str(data.get("title_line_1") or data.get("titleLine1") or "EL VENENO EN TU SARTÉN")
    title2 = str(data.get("title_line_2") or data.get("titleLine2") or "(1998 — TEFLÓN / C8)")
    language = str(data.get("language") or "es")

    camera_cycle = ("push_in", "pan_right", "pull_out", "pan_left", "push_in")
    shots: list[ShotSpec] = []
    for idx, raw in enumerate(data.get("shots", []), start=1):
        shot_id = int(raw.get("shot_id") or raw.get("shotId") or idx)
        block_raw = raw.get("block_index") or raw.get("blockIndex") or raw.get("block") or 2
        if isinstance(block_raw, int):
            block: NarrativeBlock = _BLOCK_MAP.get(block_raw, "conflict_data")
        else:
            b_str = str(block_raw).lower()
            if "hook" in b_str or b_str == "1":
                block = "dialogue_hook"
            elif "hist" in b_str or "anchor" in b_str or b_str == "2":
                block = "historical_anchor"
            elif "conf" in b_str or "data" in b_str or b_str == "3":
                block = "conflict_data"
            elif "pres" in b_str or "glob" in b_str or b_str == "4":
                block = "present_connection"
            else:
                block = "closing_cta"

        start = float(raw.get("start_sec") if "start_sec" in raw else raw.get("startSec", raw.get("start", (idx - 1) * 3.0)))
        end = float(raw.get("end_sec") if "end_sec" in raw else raw.get("endSec", raw.get("end", start + 3.0)))

        speaker_raw = str(raw.get("speaker") or "narrator").lower()
        if "naive" in speaker_raw:
            speaker: VoiceRole = "naive"
        elif "skeptic" in speaker_raw:
            speaker = "skeptic"
        else:
            speaker = "narrator"

        style_raw = str(raw.get("style") or ("Modern" if block in ("dialogue_hook", "closing_cta") else "RubberHose")).lower()
        style: VisualStyle = "Modern2D" if "modern" in style_raw else "RubberHose1930s"

        narration = str(raw.get("narration") or "").strip()
        highlight = str(raw.get("highlight_word") or raw.get("highlightWord") or "").strip()
        img_prompt = str(raw.get("image_prompt_en") or raw.get("imagePromptEn") or "")
        mot_prompt = str(raw.get("i2v_motion_prompt_en") or raw.get("motionPromptEn") or "")
        sfx = _map_sfx(raw.get("sfx"))
        scene_key = _infer_scene_key(block, style, narration, img_prompt)

        shots.append(
            ShotSpec(
                shot_id=shot_id,
                block=block,
                start=round(start, 3),
                end=round(max(end, start + 0.5), 3),
                speaker=speaker,
                narration=narration,
                style=style,
                scene_key=scene_key,
                highlight_word=highlight,
                sfx=sfx,
                camera_move=camera_cycle[(idx - 1) % len(camera_cycle)],
                image_prompt_en=img_prompt,
                motion_prompt_en=mot_prompt,
            )
        )

    return StoryboardSpec(
        title_line1=title1,
        title_line2=title2,
        language=language,
        shots=shots,
    )


def build_teflon_c8_storyboard() -> StoryboardSpec:
    """Return the canonical 30-shot, 90.0s, 5-block dark-history storyboard (~242 words)."""
    raw_shots: list[dict[str, Any]] = [
        # Block 1: Dialogue Hook (0:00 - 0:09, Modern 2D Cartoon, Naive vs Skeptic)
        {
            "block": "dialogue_hook",
            "speaker": "naive",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "push_in",
            "sfx": "projector_click",
            "highlight": "TEFLÓN",
            "text": "Amo esta sartén de teflón, nunca pega nada.",
        },
        {
            "block": "dialogue_hook",
            "speaker": "skeptic",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "pan_left",
            "sfx": "record_scratch",
            "highlight": "SANGRE",
            "text": "¿Sabes que ese químico ya vive en tu sangre?",
        },
        {
            "block": "dialogue_hook",
            "speaker": "naive",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "push_in",
            "sfx": "none",
            "highlight": "OCULTARON",
            "text": "¿En mi sangre? ¿Qué demonios nos ocultaron siempre?",
        },
        # Block 2: Historical Anchor (0:09 - 0:27, 1930s Rubber Hose)
        {
            "block": "historical_anchor",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "parkersburg_1998",
            "camera_move": "push_in",
            "sfx": "low_boom",
            "highlight": "1998",
            "text": "Todo estalló en 1998 en Parkersburg, Virginia Occidental.",
        },
        {
            "block": "historical_anchor",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "cattle_field",
            "camera_move": "pan_right",
            "sfx": "none",
            "highlight": "TENNANT",
            "text": "El granjero Wilbur Tennant perdió casi todo su ganado.",
        },
        {
            "block": "historical_anchor",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "toxic_river",
            "camera_move": "push_in",
            "sfx": "projector_click",
            "highlight": "ESPUMA",
            "text": "Sus vacas bebían agua con extraña espuma blanca.",
        },
        {
            "block": "historical_anchor",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "factory_chimney",
            "camera_move": "pull_out",
            "sfx": "none",
            "highlight": "DUPONT",
            "text": "Río arriba operaba una enorme planta de DuPont.",
        },
        {
            "block": "historical_anchor",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "secret_dossier",
            "camera_move": "push_in",
            "sfx": "stamp_slam",
            "highlight": "BILOTT",
            "text": "El abogado Rob Bilott aceptó aquel caso imposible.",
        },
        {
            "block": "historical_anchor",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "secret_dossier",
            "camera_move": "pan_left",
            "sfx": "none",
            "highlight": "110,000",
            "text": "DuPont le envió 110,000 páginas buscando rendirlo pronto.",
        },
        # Block 3: Conflict & Cold Data Analogy (0:27 - 0:57, 1930s Rubber Hose)
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "lab_flask",
            "camera_move": "push_in",
            "sfx": "low_boom",
            "highlight": "C8",
            "text": "Allí halló un código secreto repetido siempre: C8.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "lab_flask",
            "camera_move": "pan_right",
            "sfx": "none",
            "highlight": "PFOA",
            "text": "Era PFOA, el químico esencial del famoso teflón.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "secret_dossier",
            "camera_move": "push_in",
            "sfx": "stamp_slam",
            "highlight": "1961",
            "text": "Desde 1961 sabían que dañaba el hígado animal.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "secret_dossier",
            "camera_move": "pull_out",
            "sfx": "none",
            "highlight": "1981",
            "text": "En 1981 hallaron malformaciones en bebés de obreras.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "factory_chimney",
            "camera_move": "pan_left",
            "sfx": "whoosh",
            "highlight": "SILENCIO",
            "text": "En vez de frenar, eligieron el silencio absoluto.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "toxic_river",
            "camera_move": "push_in",
            "sfx": "none",
            "highlight": "7,100",
            "text": "Vertieron 7,100 toneladas tóxicas al río Ohio.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "lab_flask",
            "camera_move": "push_in",
            "sfx": "projector_click",
            "highlight": "ETERNOS",
            "text": "Su enlace carbono-flúor casi nunca logra degradarse.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "toxic_river",
            "camera_move": "pan_right",
            "sfx": "none",
            "highlight": "OLÍMPICAS",
            "text": "Una gota contamina varias piscinas olímpicas enteras.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "courtroom_scale",
            "camera_move": "push_in",
            "sfx": "stamp_slam",
            "highlight": "70,000",
            "text": "Un estudio analizó a 70,000 vecinos contaminados.",
        },
        {
            "block": "conflict_data",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "courtroom_scale",
            "camera_move": "pull_out",
            "sfx": "none",
            "highlight": "CÁNCER",
            "text": "Confirmó seis enfermedades graves, incluido cáncer renal.",
        },
        # Block 4: Present / Global Connection (0:57 - 1:15, 1930s Rubber Hose)
        {
            "block": "present_connection",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "blood_globe",
            "camera_move": "push_in",
            "sfx": "low_boom",
            "highlight": "99%",
            "text": "Hoy el 99% de humanos tiene C8.",
        },
        {
            "block": "present_connection",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "blood_globe",
            "camera_move": "pan_left",
            "sfx": "none",
            "highlight": "ÁRTICO",
            "text": "Apareció en osos polares y lluvia ártica.",
        },
        {
            "block": "present_connection",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "courtroom_scale",
            "camera_move": "push_in",
            "sfx": "stamp_slam",
            "highlight": "MULTA",
            "text": "La multa fue mínima frente a sus ganancias.",
        },
        {
            "block": "present_connection",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "lab_flask",
            "camera_move": "pan_right",
            "sfx": "none",
            "highlight": "GENX",
            "text": "Tras prohibirlo, crearon sustitutos similares como GenX.",
        },
        {
            "block": "present_connection",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "pan_heat",
            "camera_move": "push_in",
            "sfx": "whoosh",
            "highlight": "PFAS",
            "text": "Hoy miles de PFAS viven en envases y agua.",
        },
        {
            "block": "present_connection",
            "speaker": "narrator",
            "style": "RubberHose1930s",
            "scene_key": "blood_globe",
            "camera_move": "pull_out",
            "sfx": "none",
            "highlight": "SIGLOS",
            "text": "Seguirán en el planeta durante varios siglos más.",
        },
        # Block 5: Closing & CTA (1:15 - 1:30, Modern 2D Cartoon)
        {
            "block": "closing_cta",
            "speaker": "naive",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "push_in",
            "sfx": "record_scratch",
            "highlight": "HIERRO",
            "text": "Mañana mismo compro una sartén de hierro fundido.",
        },
        {
            "block": "closing_cta",
            "speaker": "skeptic",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "pan_left",
            "sfx": "none",
            "highlight": "FACTURA",
            "text": "Lo cómodo siempre escondió una factura muy cara.",
        },
        {
            "block": "closing_cta",
            "speaker": "narrator",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "push_in",
            "sfx": "projector_click",
            "highlight": "ARCHIVO",
            "text": "Cada objeto diario guarda un archivo oscuro oculto.",
        },
        {
            "block": "closing_cta",
            "speaker": "skeptic",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "pull_out",
            "sfx": "none",
            "highlight": "COMENTARIOS",
            "text": "¿Qué invento investigamos luego? Déjalo en comentarios.",
        },
        {
            "block": "closing_cta",
            "speaker": "narrator",
            "style": "Modern2D",
            "scene_key": "kitchen_pan",
            "camera_move": "static_hold",
            "sfx": "low_boom",
            "highlight": "SÍGUENOS",
            "text": "Síguenos para más historias que prefirieron olvidar.",
        },
    ]

    shots: list[ShotSpec] = []
    cursor = 0.0
    shot_dur = 3.0
    for idx, item in enumerate(raw_shots, start=1):
        start = round(cursor, 3)
        end = round(cursor + shot_dur, 3)
        shots.append(
            ShotSpec(
                shot_id=idx,
                block=item["block"],
                start=start,
                end=end,
                speaker=item["speaker"],
                narration=item["text"],
                style=item["style"],
                scene_key=item["scene_key"],
                highlight_word=item["highlight"],
                sfx=item["sfx"],
                camera_move=item["camera_move"],
            )
        )
        cursor = end

    return StoryboardSpec(
        title_line1="EL VENENO EN TU SARTÉN",
        title_line2="(1998 — TEFLÓN / C8)",
        language="es",
        shots=shots,
    )


def build_all_subtitle_cues(storyboard: StoryboardSpec) -> list[SubtitleCue]:
    """Generate continuous, gap-free 3-5 word #FFD400 subtitle cues across all shots."""
    all_cues: list[SubtitleCue] = []
    for shot in storyboard.shots:
        seg = TranscriptSegment(text=shot.narration, start=shot.start, end=shot.end)
        words = align_segments_fallback([seg])
        cues = build_subtitle_cues(words, preferred_keyword=shot.highlight_word)
        if cues:
            # Ensure seamless coverage across the entire shot so active speech never drops subtitles
            cues[0].start = shot.start
            for k in range(len(cues) - 1):
                cues[k].end = cues[k + 1].start
            cues[-1].end = shot.end
            all_cues.extend(cues)
    return all_cues


def render_sample_video(
    output_mp4: str | Path,
    *,
    storyboard: StoryboardSpec | None = None,
    storyboard_path: str | Path | None = None,
    write_report: bool = True,
    export_shot_clips: bool = True,
) -> dict[str, Any]:
    """Render the full 90s 1080x1920@30fps H.264/MP4 sample short and verify with ffprobe."""
    if storyboard is not None:
        sb = storyboard
    elif storyboard_path is not None:
        sb = load_storyboard_from_json(storyboard_path)
    elif DEFAULT_STORYBOARD_PATH.is_file():
        sb = load_storyboard_from_json(DEFAULT_STORYBOARD_PATH)
    else:
        sb = build_teflon_c8_storyboard()

    out_path = Path(output_mp4)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    cues = build_all_subtitle_cues(sb)
    static_canvas = render_static_header_canvas(sb.title_line1, sb.title_line2)

    # Pre-render the overscanned shot illustrations once (fast & deterministic)
    shot_images = {s.shot_id: render_shot_base_image(s) for s in sb.shots}

    # Export per-shot 1080x608 PNG still frames for HyperFrames (`output/clips/shot_01.png`..`shot_30.png`)
    if export_shot_clips:
        clips_dir = out_path.parent / "clips"
        clips_dir.mkdir(parents=True, exist_ok=True)
        for shot in sb.shots:
            mid_rgb = extract_window_frame(shot_images[shot.shot_id], shot, progress=0.5, frame_index=shot.shot_id)
            Image.fromarray(mid_rgb, mode="RGB").save(
                clips_dir / f"shot_{shot.shot_id:02d}.png",
                format="PNG",
                optimize=True,
            )

    with tempfile.TemporaryDirectory() as tmpdir:
        master_wav = Path(tmpdir) / "master_audio.wav"
        render_master_audio(sb, master_wav)

        ffmpeg_cmd = [
            "ffmpeg",
            "-y",
            "-f",
            "rawvideo",
            "-vcodec",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            f"{CANVAS_WIDTH}x{CANVAS_HEIGHT}",
            "-r",
            str(FPS),
            "-i",
            "-",
            "-i",
            str(master_wav),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            VIDEO_CODEC,
            "-preset",
            "medium",
            "-crf",
            "24",
            "-maxrate",
            "3500k",
            "-bufsize",
            "7000k",
            "-pix_fmt",
            PIXEL_FORMAT,
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            "-shortest",
            str(out_path),
        ]

        proc = subprocess.Popen(
            ffmpeg_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        assert proc.stdin is not None

        total_frames = int(round(sb.total_duration * FPS))
        cue_idx = 0
        shot_idx = 0

        try:
            for frame_idx in range(total_frames):
                t = frame_idx / FPS
                while shot_idx + 1 < len(sb.shots) and t >= sb.shots[shot_idx].end:
                    shot_idx += 1
                shot = sb.shots[shot_idx]
                progress = (t - shot.start) / max(shot.duration, 0.01)

                while cue_idx + 1 < len(cues) and t >= cues[cue_idx].end:
                    cue_idx += 1
                active_cue = None
                if cue_idx < len(cues) and cues[cue_idx].start <= t <= cues[cue_idx].end:
                    active_cue = cues[cue_idx]

                win_rgb = extract_window_frame(shot_images[shot.shot_id], shot, progress, frame_idx)
                raw_bytes = compose_full_frame(static_canvas, win_rgb, active_cue, t)
                proc.stdin.write(raw_bytes)
        finally:
            proc.stdin.close()

        stderr_bytes = proc.stderr.read() if proc.stderr else b""
        returncode = proc.wait()
        if returncode != 0:
            raise RuntimeError(f"FFmpeg exited with {returncode}: {stderr_bytes.decode(errors='replace')}")

    verification = verify_short_spec(out_path)
    verification["storyboard_stats"] = {
        "title": f"{sb.title_line1} {sb.title_line2}",
        "shots": len(sb.shots),
        "total_words": sb.total_words,
        "subtitle_cues": len(cues),
    }

    if write_report:
        report_path = out_path.with_name(f"{out_path.stem}_verification.json")
        report_path.write_text(json.dumps(verification, indent=2, ensure_ascii=False), encoding="utf-8")

    return verification
