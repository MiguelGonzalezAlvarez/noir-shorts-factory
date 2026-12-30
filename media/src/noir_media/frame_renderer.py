"""Stylized 1080x1920 Noir Shorts frame renderer.

Renders:
- Pure black #000000 1080x1920 canvas
- Fixed top header band (uppercase bold condensed white line 1 + muted-gold parenthesized line 2)
- Central 16:9 1080x608 vertically centered video window:
  - Style 1 (`Modern2D`): bold-outlined 2D cartoon intro/outro dialogue (Naive & Skeptic)
  - Style 2 (`RubberHose1930s`): 1930s Fleischer sepia/monochrome ink illustrations with
    pie-cut eyes, rubber-hose silhouettes, crosshatching, and scene-specific props
  - Smooth Ken Burns push-in/pull-out/pan camera motion
  - 10% 16mm film grain overlay + subtle film scratches + soft edge vignette
- Dynamic bottom subtitles: 3-5 words max, bold sans-serif with black outline & drop shadow,
  white text with `#FFD400` highlighted keyword and pop-in onset animation
"""

from __future__ import annotations

import math
from functools import lru_cache

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from noir_media.config import (
    BG_COLOR_RGB,
    CANDIDATE_BOLD_CONDENSED_FONTS,
    CANDIDATE_BOLD_SANS_FONTS,
    CANVAS_HEIGHT,
    CANVAS_WIDTH,
    FILM_GRAIN_SIGMA,
    HEADER_LINE1_RGB,
    HEADER_LINE2_RGB,
    SUBTITLE_HIGHLIGHT_RGB,
    SUBTITLE_OUTLINE_RGB,
    SUBTITLE_TEXT_RGB,
    VIGNETTE_STRENGTH,
    WINDOW_HEIGHT,
    WINDOW_WIDTH,
    WINDOW_Y,
    find_font,
)
from noir_media.models import ShotSpec, SubtitleCue

# Overscan dimensions for smooth Ken Burns camera moves
OVERSCAN_W = int(WINDOW_WIDTH * 1.14)  # 1231
OVERSCAN_H = int(WINDOW_HEIGHT * 1.14)  # 693


@lru_cache(maxsize=16)
def _load_font(size: int, condensed: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = CANDIDATE_BOLD_CONDENSED_FONTS if condensed else CANDIDATE_BOLD_SANS_FONTS
    font_path = find_font(candidates)
    if font_path:
        return ImageFont.truetype(font_path, size=size)
    return ImageFont.load_default()


@lru_cache(maxsize=1)
def _build_vignette_mask() -> np.ndarray:
    """Precompute clearly visible soft radial vignette multiplier (WINDOW_HEIGHT, WINDOW_WIDTH, 1)."""
    y = np.linspace(-1.0, 1.0, WINDOW_HEIGHT, dtype=np.float32)[:, None]
    x = np.linspace(-1.0, 1.0, WINDOW_WIDTH, dtype=np.float32)[None, :]
    r2 = x * x * 0.88 + y * y * 1.08
    vignette = 1.0 - VIGNETTE_STRENGTH * np.clip((r2 - 0.22) / 1.05, 0.0, 1.0)
    return vignette[:, :, None]


@lru_cache(maxsize=1)
def _build_grain_bank(num_frames: int = 12) -> list[np.ndarray]:
    """Precompute 12 frames of subtle luma-only 16mm film grain (~10% organic texture)."""
    rng = np.random.default_rng(1998)
    bank: list[np.ndarray] = []
    for _ in range(num_frames):
        # Subtle luma-only 2x2 16mm film grain (low sigma prevents salt-and-pepper bloat)
        small = rng.normal(0.0, FILM_GRAIN_SIGMA, (WINDOW_HEIGHT // 2, WINDOW_WIDTH // 2)).astype(np.float32)
        small = np.clip(small, -16.0, 16.0)
        grain = np.repeat(np.repeat(small, 2, axis=0), 2, axis=1)
        bank.append(grain[:, :, None])
    return bank


def render_static_header_canvas(title_line1: str, title_line2: str) -> Image.Image:
    """Render the pure black 1080x1920 background with the fixed top header band."""
    canvas = Image.new("RGB", (CANVAS_WIDTH, CANVAS_HEIGHT), BG_COLOR_RGB)
    draw = ImageDraw.Draw(canvas)

    f1 = _load_font(66, condensed=True)
    f2 = _load_font(48, condensed=True)

    line1 = title_line1.upper().strip()
    line2 = title_line2.upper().strip()

    bbox1 = draw.textbbox((0, 0), line1, font=f1)
    w1 = bbox1[2] - bbox1[0]
    x1 = (CANVAS_WIDTH - w1) // 2
    y1 = 235
    draw.text((x1, y1), line1, font=f1, fill=HEADER_LINE1_RGB)

    bbox2 = draw.textbbox((0, 0), line2, font=f2)
    w2 = bbox2[2] - bbox2[0]
    x2 = (CANVAS_WIDTH - w2) // 2
    y2 = y1 + 88
    draw.text((x2, y2), line2, font=f2, fill=HEADER_LINE2_RGB)

    # Subtle cinematic hairline framing the header
    draw.line([(290, y2 + 78), (CANVAS_WIDTH - 290, y2 + 78)], fill=(65, 60, 45), width=2)
    return canvas


def _draw_pie_cut_eye(draw: ImageDraw.ImageDraw, cx: int, cy: int, rx: int, ry: int, ink: tuple[int, int, int]) -> None:
    """Draw a classic 1930s Fleischer pie-cut cartoon eye."""
    draw.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=(242, 232, 206), outline=ink, width=4)
    prx, pry = int(rx * 0.55), int(ry * 0.62)
    draw.ellipse([cx - prx, cy - pry, cx + prx, cy + pry], fill=ink)
    # Pie-cut wedge highlight
    draw.polygon([(cx, cy), (cx + prx + 2, cy - pry), (cx + prx + 2, cy - 2)], fill=(242, 232, 206))


def _draw_modern_2d_scene(shot: ShotSpec) -> Image.Image:
    """Render Style 1 (Modern 2D Cartoon) for intro/outro Naive vs Skeptic dialogue."""
    img = Image.new("RGB", (OVERSCAN_W, OVERSCAN_H), (22, 34, 46))
    draw = ImageDraw.Draw(img)

    # Warm modern kitchen/studio backdrop with subtle wall gradient bands
    for y in range(0, OVERSCAN_H, 8):
        ratio = y / OVERSCAN_H
        r = int(24 + 22 * ratio)
        g = int(38 + 26 * ratio)
        b = int(52 + 24 * ratio)
        draw.rectangle([0, y, OVERSCAN_W, y + 8], fill=(r, g, b))

    # Kitchen counter & tiled backsplash
    draw.rectangle([0, 490, OVERSCAN_W, OVERSCAN_H], fill=(56, 48, 42))
    draw.line([(0, 490), (OVERSCAN_W, 490)], fill=(18, 18, 20), width=6)
    for gx in range(0, OVERSCAN_W, 90):
        draw.line([(gx, 140), (gx, 490)], fill=(36, 54, 68), width=2)
    for gy in range(140, 490, 70):
        draw.line([(0, gy), (OVERSCAN_W, gy)], fill=(36, 54, 68), width=2)

    ink = (16, 16, 20)
    is_naive_speaking = shot.speaker == "naive"
    is_skeptic_speaking = shot.speaker == "skeptic"

    # Left Character: NAIVE (warm yellow hoodie, curious wide eyes, holding non-stick pan)
    nx, ny = 330, 320
    # Hoodie torso
    draw.rounded_rectangle([nx - 115, ny + 70, nx + 115, 560], radius=45, fill=(235, 182, 46), outline=ink, width=7)
    # Head
    draw.ellipse([nx - 85, ny - 95, nx + 85, ny + 85], fill=(246, 206, 174), outline=ink, width=7)
    # Hair tuft
    draw.arc([nx - 85, ny - 112, nx + 85, ny - 15], 190, 355, fill=(58, 38, 24), width=22)
    # Eyes
    draw.ellipse([nx - 42, ny - 26, nx - 10, ny + 12], fill=(255, 255, 255), outline=ink, width=5)
    draw.ellipse([nx + 12, ny - 26, nx + 44, ny + 12], fill=(255, 255, 255), outline=ink, width=5)
    draw.ellipse([nx - 26, ny - 12, nx - 14, ny + 2], fill=ink)
    draw.ellipse([nx + 28, ny - 12, nx + 40, ny + 2], fill=ink)
    # Mouth (open when speaking)
    if is_naive_speaking:
        draw.ellipse([nx - 22, ny + 28, nx + 24, ny + 56], fill=(170, 48, 52), outline=ink, width=5)
    else:
        draw.arc([nx - 24, ny + 26, nx + 24, ny + 50], 10, 170, fill=ink, width=5)

    # Non-stick frying pan on counter in center
    draw.ellipse([515, 455, 715, 525], fill=(42, 46, 52), outline=ink, width=7)
    draw.ellipse([535, 468, 695, 512], fill=(72, 78, 86), outline=(120, 128, 138), width=3)
    draw.line([(705, 490), (805, 472)], fill=(30, 30, 34), width=16)
    # Rising subtle heat/vapor wisps if outro or warning
    if shot.block == "closing_cta" or shot.shot_id >= 2:
        for wx in (570, 615, 660):
            draw.arc([wx - 15, 360, wx + 15, 445], 240, 120, fill=(212, 232, 160), width=4)

    # Right Character: SKEPTIC (noir trenchcoat, sharp glasses, holding classified folder)
    sx, sy = 900, 315
    # Trenchcoat torso
    draw.rounded_rectangle([sx - 120, sy + 72, sx + 120, 565], radius=40, fill=(68, 76, 86), outline=ink, width=7)
    # Collar
    draw.polygon([(sx - 55, sy + 72), (sx, sy + 135), (sx + 55, sy + 72)], fill=(198, 186, 158), outline=ink)
    # Head
    draw.ellipse([sx - 82, sy - 92, sx + 82, sy + 82], fill=(238, 198, 168), outline=ink, width=7)
    # Sleek hair
    draw.pieslice([sx - 84, sy - 102, sx + 84, sy - 8], 185, 355, fill=(32, 32, 38), outline=ink, width=5)
    # Rectangular glasses + raised eyebrow
    draw.rectangle([sx - 56, sy - 24, sx - 8, sy + 10], fill=(235, 244, 250), outline=ink, width=5)
    draw.rectangle([sx + 8, sy - 24, sx + 56, sy + 10], fill=(235, 244, 250), outline=ink, width=5)
    draw.line([(sx - 8, sy - 8), (sx + 8, sy - 8)], fill=ink, width=5)
    draw.ellipse([sx - 40, sy - 12, sx - 28, sy + 1], fill=ink)
    draw.ellipse([sx + 22, sy - 12, sx + 34, sy + 1], fill=ink)
    draw.line([(sx - 54, sy - 36), (sx - 12, sy - 30)], fill=ink, width=6)
    draw.line([(sx + 10, sy - 42), (sx + 54, sy - 30)], fill=ink, width=6)
    if is_skeptic_speaking:
        draw.rounded_rectangle([sx - 24, sy + 30, sx + 22, sy + 52], radius=8, fill=(150, 42, 46), outline=ink, width=5)
    else:
        draw.line([(sx - 22, sy + 40), (sx + 22, sy + 36)], fill=ink, width=6)

    # Classified dossier folder in Skeptic's hand
    draw.rectangle([sx - 165, 425, sx - 45, 525], fill=(208, 178, 118), outline=ink, width=6)
    f_stamp = _load_font(22, condensed=True)
    draw.text((sx - 150, 462), "C8 / 1998", font=f_stamp, fill=(168, 28, 28))

    # Active speaker rim glow indicator
    if is_naive_speaking:
        draw.arc([nx - 102, ny - 110, nx + 102, ny + 102], 140, 40, fill=(255, 212, 0), width=5)
    elif is_skeptic_speaking:
        draw.arc([sx - 102, sy - 110, sx + 102, sy + 102], 140, 40, fill=(255, 212, 0), width=5)

    return img


def _draw_rubber_hose_scene(shot: ShotSpec) -> Image.Image:
    """Render Style 2 (1930s Fleischer Rubber Hose sepia/monochrome ink illustration)."""
    paper = (214, 198, 166)
    paper_dark = (174, 156, 126)
    ink = (26, 22, 18)
    mid_ink = (76, 66, 52)
    cream = (238, 228, 202)
    crimson_sepia = (128, 42, 32)

    img = Image.new("RGB", (OVERSCAN_W, OVERSCAN_H), paper)
    draw = ImageDraw.Draw(img)

    # Vintage radial-ish parchment bands + halftone/crosshatch sky lines
    for y in range(0, 380, 14):
        draw.line([(0, y), (OVERSCAN_W, y)], fill=(198, 182, 150), width=2)
    # Dramatic spotlight oval in background
    draw.ellipse([210, 40, OVERSCAN_W - 210, OVERSCAN_H - 40], fill=(228, 214, 184), outline=paper_dark, width=4)

    key = shot.scene_key
    f_big = _load_font(54, condensed=True)
    f_med = _load_font(34, condensed=True)

    if key in ("parkersburg_1998", "factory_chimney"):
        # 1930s industrial silhouettes & billowing rubber-hose smokestacks (kept below top banner)
        draw.rectangle([0, 495, OVERSCAN_W, OVERSCAN_H], fill=ink)
        for sx, sh in [(190, 265), (330, 230), (470, 255), (890, 240)]:
            draw.rectangle([sx, sh, sx + 54, 500], fill=ink)
            # Billowing cartoon smoke clouds drifting right, cleanly below y=135
            for c_i in range(4):
                cx = sx + 28 + c_i * 42
                cy = max(160, sh - 18 - c_i * 18)
                r = 24 + c_i * 6
                draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=mid_ink, outline=ink, width=4)
        # Factory building with glowing vintage windows
        draw.rectangle([140, 385, 610, 500], fill=ink)
        for wx in range(175, 570, 62):
            draw.rectangle([wx, 415, wx + 32, 460], fill=cream, outline=ink, width=3)
        # Rubber-hose silhouetted witness on right with pie-cut eyes
        draw.ellipse([765, 310, 885, 430], fill=ink)
        _draw_pie_cut_eye(draw, 804, 360, 15, 22, ink)
        _draw_pie_cut_eye(draw, 844, 360, 15, 22, ink)
        draw.rectangle([742, 292, 908, 312], fill=ink)
        draw.rectangle([776, 250, 874, 296], fill=ink)
        # Clean unobstructed top title banner
        banner_txt = "PARKERSBURG · 1998" if shot.block == "historical_anchor" else "PLANTA QUÍMICA · DUPONT"
        bt_box = draw.textbbox((0, 0), banner_txt, font=f_big)
        bt_w = bt_box[2] - bt_box[0]
        bx = (OVERSCAN_W - bt_w) // 2
        draw.rectangle([bx - 28, 42, bx + bt_w + 28, 118], fill=cream, outline=ink, width=5)
        draw.text((bx, 50), banner_txt, font=f_big, fill=ink)

    elif key == "cattle_field":
        # Dedicated Block 2 Historical Anchor scene: West Virginia pasture, fence & foamy creek
        draw.ellipse([-120, 360, 740, 720], fill=paper_dark, outline=ink, width=6)
        draw.ellipse([520, 380, 1340, 740], fill=paper_dark, outline=ink, width=6)
        # Wooden pasture fence
        for fx in range(110, 1130, 150):
            draw.rectangle([fx, 365, fx + 18, 495], fill=ink)
        draw.rectangle([90, 395, 1140, 410], fill=ink)
        draw.rectangle([90, 445, 1140, 460], fill=ink)
        # Silhouetted 1930s rubber-hose cow on left
        draw.rounded_rectangle([240, 385, 440, 495], radius=32, fill=ink)
        draw.ellipse([415, 360, 505, 445], fill=ink)
        _draw_pie_cut_eye(draw, 456, 392, 11, 16, ink)
        # Foamy creek band in foreground
        draw.rectangle([0, 515, OVERSCAN_W, OVERSCAN_H], fill=ink)
        for fx in range(120, 1120, 88):
            draw.ellipse([fx - 34, 500, fx + 34, 542], fill=cream, outline=ink, width=4)
        banner_txt = "GRANJA TENNANT · 1998"
        bt_box = draw.textbbox((0, 0), banner_txt, font=f_big)
        bt_w = bt_box[2] - bt_box[0]
        bx = (OVERSCAN_W - bt_w) // 2
        draw.rectangle([bx - 28, 48, bx + bt_w + 28, 122], fill=cream, outline=ink, width=5)
        draw.text((bx, 56), banner_txt, font=f_big, fill=ink)

    elif key in ("secret_dossier", "courtroom_scale"):
        # Huge vintage classified dossier & rubber-hose gloved hand slamming stamp
        draw.rectangle([250, 115, 980, 585], fill=cream, outline=ink, width=8)
        draw.rectangle([280, 145, 950, 555], outline=mid_ink, width=3)
        for ly in range(205, 495, 36):
            draw.line([(320, ly), (900, ly)], fill=mid_ink, width=5)
        # Redacted black bars
        draw.rectangle([320, 268, 660, 298], fill=ink)
        draw.rectangle([560, 446, 890, 476], fill=ink)
        # Wide centered stamp box so text NEVER clips or overflows
        stamp_txt = "CONFIDENCIAL · C8"
        st_box = draw.textbbox((0, 0), stamp_txt, font=f_big)
        st_w = st_box[2] - st_box[0]
        st_h = st_box[3] - st_box[1]
        box_x0 = (OVERSCAN_W - st_w) // 2 - 44
        box_x1 = (OVERSCAN_W + st_w) // 2 + 44
        draw.rectangle([box_x0, 295, box_x1, 415], fill=cream, outline=crimson_sepia, width=8)
        draw.text(((OVERSCAN_W - st_w) // 2, 355 - st_h // 2 - 6), stamp_txt, font=f_big, fill=crimson_sepia)
        # Rubber-hose white cartoon glove at top right
        draw.ellipse([860, 75, 995, 185], fill=cream, outline=ink, width=7)
        for gx in (898, 926, 954):
            draw.line([(gx, 108), (gx, 148)], fill=ink, width=5)

    elif key == "toxic_river":
        # Rolling 1930s hills + industrial pipe pouring bubbling chemical into Ohio River
        draw.ellipse([-120, 370, 680, 740], fill=paper_dark, outline=ink, width=6)
        draw.ellipse([540, 390, 1340, 760], fill=paper_dark, outline=ink, width=6)
        # Dark river band
        draw.rectangle([0, 470, OVERSCAN_W, OVERSCAN_H], fill=ink)
        # Giant iron pipe on left
        draw.rectangle([0, 290, 340, 370], fill=mid_ink, outline=ink, width=7)
        draw.rectangle([320, 276, 358, 384], fill=ink)
        # Flowing liquid stream + cartoon skull bubbles
        draw.polygon([(355, 315), (470, 470), (385, 470), (355, 355)], fill=cream, outline=ink)
        for bx, by, br in [(460, 445, 34), (565, 410, 42), (695, 452, 30), (830, 425, 38)]:
            draw.ellipse([bx - br, by - br, bx + br, by + br], fill=cream, outline=ink, width=6)
            _draw_pie_cut_eye(draw, bx - br // 3, by - 4, 7, 10, ink)
            _draw_pie_cut_eye(draw, bx + br // 3, by - 4, 7, 10, ink)
        banner_txt = "RÍO OHIO · RESIDUOS C8"
        bt_box = draw.textbbox((0, 0), banner_txt, font=f_big)
        bt_w = bt_box[2] - bt_box[0]
        bx = (OVERSCAN_W - bt_w) // 2
        draw.rectangle([bx - 28, 48, bx + bt_w + 28, 122], fill=cream, outline=ink, width=5)
        draw.text((bx, 56), banner_txt, font=f_big, fill=ink)

    elif key in ("lab_flask", "pan_heat"):
        # Vintage chemistry lab beaker & bubbling PFOA chain
        draw.rectangle([0, 520, OVERSCAN_W, OVERSCAN_H], fill=ink)
        # Erlenmeyer flask
        draw.polygon(
            [(560, 150), (670, 150), (670, 260), (820, 520), (410, 520), (560, 260)],
            fill=cream,
            outline=ink,
        )
        draw.line([(560, 150), (560, 260), (410, 520), (820, 520), (670, 260), (670, 150)], fill=ink, width=8)
        draw.polygon([(465, 420), (765, 420), (808, 512), (422, 512)], fill=mid_ink, outline=ink)
        # Cartoon flask face with pie-cut eyes
        _draw_pie_cut_eye(draw, 575, 365, 18, 28, ink)
        _draw_pie_cut_eye(draw, 650, 365, 18, 28, ink)
        draw.arc([575, 415, 655, 465], 15, 165, fill=ink, width=6)
        # Rising fluorine-carbon molecular bubbles
        for i, (mx, my, label) in enumerate([(440, 190, "C"), (520, 110, "F"), (720, 120, "F"), (810, 200, "C8")]):
            r = 38 if i == 3 else 30
            draw.ellipse([mx - r, my - r, mx + r, my + r], fill=cream, outline=ink, width=6)
            draw.text((mx - 14, my - 20), label, font=f_med, fill=ink)

    else:  # blood_globe / global present connection
        # Vintage globe with rubber-hose rings and "99%" bold callout
        gx, gy, gr = 615, 345, 205
        draw.ellipse([gx - gr, gy - gr, gx + gr, gy + gr], fill=cream, outline=ink, width=9)
        for deg in (-60, -25, 25, 60):
            draw.arc([gx - gr, gy + deg - 55, gx + gr, gy + deg + 55], 0, 180, fill=mid_ink, width=4)
        for rx in (55, 125):
            draw.ellipse([gx - rx, gy - gr, gx + rx, gy + gr], outline=mid_ink, width=4)
        # Bold vintage badge
        draw.ellipse([gx - 105, gy - 82, gx + 105, gy + 82], fill=ink, outline=cream, width=6)
        draw.text((gx - 58, gy - 44), "99%", font=_load_font(78, condensed=True), fill=cream)
        draw.text((370, 585), "EN LA SANGRE HUMANA", font=f_med, fill=ink)

    # Subtle 1930s inner film frame border
    draw.rectangle([18, 18, OVERSCAN_W - 18, OVERSCAN_H - 18], outline=ink, width=6)
    return img


def render_shot_base_image(shot: ShotSpec) -> Image.Image:
    """Render the overscanned base illustration for a shot."""
    if shot.style == "Modern2D":
        return _draw_modern_2d_scene(shot)
    return _draw_rubber_hose_scene(shot)


def extract_window_frame(
    base_img: Image.Image,
    shot: ShotSpec,
    progress: float,
    frame_index: int,
) -> np.ndarray:
    """Apply Ken Burns motion, 10% 16mm film grain, and vignette to produce a 1080x608 RGB array."""
    p = max(0.0, min(1.0, progress))
    # Smooth ease-in-out curve
    eased = 0.5 - 0.5 * math.cos(math.pi * p)

    if shot.camera_move == "push_in":
        zoom = 1.0 + 0.10 * eased
        cx, cy = 0.5, 0.5
    elif shot.camera_move == "pull_out":
        zoom = 1.10 - 0.10 * eased
        cx, cy = 0.5, 0.5
    elif shot.camera_move == "pan_left":
        zoom = 1.08
        cx, cy = 0.54 - 0.08 * eased, 0.5
    elif shot.camera_move == "pan_right":
        zoom = 1.08
        cx, cy = 0.46 + 0.08 * eased, 0.5
    else:
        zoom = 1.03
        cx, cy = 0.5, 0.5

    crop_w = OVERSCAN_W / zoom
    crop_h = OVERSCAN_H / zoom
    x0 = max(0.0, min(OVERSCAN_W - crop_w, cx * OVERSCAN_W - crop_w / 2.0))
    y0 = max(0.0, min(OVERSCAN_H - crop_h, cy * OVERSCAN_H - crop_h / 2.0))

    cropped = base_img.crop((x0, y0, x0 + crop_w, y0 + crop_h)).resize(
        (WINDOW_WIDTH, WINDOW_HEIGHT),
        Image.Resampling.BILINEAR,
    )
    arr = np.asarray(cropped, dtype=np.float32)

    # Apply 10% 16mm film grain + soft vignette
    grain = _build_grain_bank()[frame_index % 12]
    vignette = _build_vignette_mask()
    arr = (arr + grain) * vignette

    # Occasional subtle 16mm vertical scratch on 1930s Rubber Hose frames
    if shot.style == "RubberHose1930s" and frame_index % 17 == 0:
        sx = (frame_index * 73) % (WINDOW_WIDTH - 4) + 2
        arr[:, sx : sx + 1, :] = np.clip(arr[:, sx : sx + 1, :] + 36.0, 0, 255)

    return np.clip(arr, 0, 255).astype(np.uint8)


def draw_subtitle_cue(
    canvas: Image.Image,
    cue: SubtitleCue,
    time_in_cue: float,
) -> None:
    """Draw a 3-5 word dynamic subtitle with thick black outline and #FFD400 highlighted word."""
    draw = ImageDraw.Draw(canvas)
    # Subtle pop-in scale during the first 80ms of a cue
    pop = 1.0 + 0.06 * max(0.0, 1.0 - time_in_cue / 0.08)
    font = _load_font(int(64 * pop), condensed=False)

    words_upper = [w.upper() for w in cue.words]
    space_w = int(draw.textlength(" ", font=font))
    word_widths = [int(draw.textlength(w, font=font)) for w in words_upper]
    total_w = sum(word_widths) + space_w * max(0, len(words_upper) - 1)

    # Wrap cleanly onto 2 lines if wider than 940px
    lines: list[list[tuple[int, str, int]]] = []
    if total_w <= 940 or len(words_upper) <= 2:
        lines.append([(i, w, ww) for i, (w, ww) in enumerate(zip(words_upper, word_widths, strict=True))])
    else:
        mid = (len(words_upper) + 1) // 2
        lines.append([(i, words_upper[i], word_widths[i]) for i in range(mid)])
        lines.append([(i, words_upper[i], word_widths[i]) for i in range(mid, len(words_upper))])

    base_y = 1445 if len(lines) == 1 else 1405
    line_step = 82

    for line_idx, items in enumerate(lines):
        lw = sum(ww for _, _, ww in items) + space_w * max(0, len(items) - 1)
        cursor_x = (CANVAS_WIDTH - lw) // 2
        y = base_y + line_idx * line_step

        for orig_idx, word_str, ww in items:
            fill = SUBTITLE_HIGHLIGHT_RGB if orig_idx == cue.highlight_index else SUBTITLE_TEXT_RGB
            # Hard drop shadow
            draw.text((cursor_x + 4, y + 6), word_str, font=font, fill=(0, 0, 0))
            # Thick black outline + crisp fill
            draw.text(
                (cursor_x, y),
                word_str,
                font=font,
                fill=fill,
                stroke_width=5,
                stroke_fill=SUBTITLE_OUTLINE_RGB,
            )
            cursor_x += ww + space_w


def compose_full_frame(
    static_canvas: Image.Image,
    window_rgb: np.ndarray,
    active_cue: SubtitleCue | None,
    current_time: float,
) -> bytes:
    """Compose a complete 1080x1920 RGB24 frame byte buffer."""
    frame = static_canvas.copy()
    win_img = Image.fromarray(window_rgb, mode="RGB")
    frame.paste(win_img, (0, WINDOW_Y))

    if active_cue is not None:
        draw_subtitle_cue(frame, active_cue, max(0.0, current_time - active_cue.start))

    return frame.tobytes()
