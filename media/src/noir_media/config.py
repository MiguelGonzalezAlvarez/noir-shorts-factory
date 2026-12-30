"""Shared template specifications and constants for Noir Shorts Factory."""

from __future__ import annotations

from pathlib import Path

# Video & Canvas Spec (9:16 Vertical Short)
CANVAS_WIDTH = 1080
CANVAS_HEIGHT = 1920
FPS = 30
VIDEO_CODEC = "libx264"
PIXEL_FORMAT = "yuv420p"

# Central 16:9 Window inside 1080x1920 canvas
WINDOW_WIDTH = 1080
WINDOW_HEIGHT = 608
WINDOW_Y = (CANVAS_HEIGHT - WINDOW_HEIGHT) // 2  # 656 px

# Color Palette
BG_COLOR_HEX = "#000000"
BG_COLOR_RGB = (0, 0, 0)
HEADER_LINE1_HEX = "#FFFFFF"
HEADER_LINE1_RGB = (255, 255, 255)
HEADER_LINE2_HEX = "#D4C46A"  # Muted yellow/gold
HEADER_LINE2_RGB = (212, 196, 106)
SUBTITLE_TEXT_HEX = "#FFFFFF"
SUBTITLE_TEXT_RGB = (255, 255, 255)
SUBTITLE_HIGHLIGHT_HEX = "#FFD400"
SUBTITLE_HIGHLIGHT_RGB = (255, 212, 0)
SUBTITLE_OUTLINE_RGB = (0, 0, 0)

# Visual Effects
FILM_GRAIN_INTENSITY = 0.10  # 10% subtle 16mm grain (spec: 8-12%)
FILM_GRAIN_SIGMA = 7.0  # Luma-only subtle grain sigma (prevents salt-and-pepper bloat)
VIGNETTE_STRENGTH = 0.62  # Visible soft radial edge vignette around 1080x608 window
MAX_OUTPUT_SIZE_MB = 50.0  # Max reasonable size for a 90s 1080x1920 H.264 short

# Narrative & Pacing Spec
MIN_DURATION_SEC = 75.0
MAX_DURATION_SEC = 105.0
MIN_WORDS = 220
MAX_WORDS = 280
MIN_SHOT_SEC = 2.5
MAX_SHOT_SEC = 4.0
MIN_SUBTITLE_WORDS = 3
MAX_SUBTITLE_WORDS = 5

# Audio Mastering Spec
SAMPLE_RATE = 48000
NARRATOR_HPF_HZ = 125.0  # >120Hz high-pass filter
TARGET_LUFS = -14.0
BGM_RELATIVE_DB = -24.0  # -22 to -26 dB relative to voice
MAX_SILENCE_GAP_SEC = 0.14  # <0.15s
CUT_AUDIO_FADE_MS = 30.0  # 30ms fade at cut boundaries

# Font Discovery
CANDIDATE_BOLD_CONDENSED_FONTS = [
    "/usr/share/fonts/TTF/IBMPlexSansCondensed-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSansCondensed-Bold.ttf",
    "/usr/share/fonts/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]

CANDIDATE_BOLD_SANS_FONTS = [
    "/usr/share/fonts/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/TTF/IBMPlexSansCondensed-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]


def find_font(candidates: list[str] | None = None) -> str | None:
    """Return the first existing font path from candidates."""
    for path in candidates or CANDIDATE_BOLD_CONDENSED_FONTS:
        if Path(path).is_file():
            return path
    return None
