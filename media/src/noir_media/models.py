"""Typed data models for the Noir Media Pipeline."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

VisualStyle = Literal["Modern2D", "RubberHose1930s"]
VoiceRole = Literal["naive", "skeptic", "narrator"]
NarrativeBlock = Literal[
    "dialogue_hook",
    "historical_anchor",
    "conflict_data",
    "present_connection",
    "closing_cta",
]
SfxType = Literal["none", "projector_click", "stamp_slam", "low_boom", "record_scratch", "whoosh"]


class WordTiming(BaseModel):
    """Word-level timestamp produced by Whisper/WhisperX alignment."""

    word: str
    start: float = Field(ge=0.0)
    end: float = Field(ge=0.0)
    score: float = Field(default=1.0, ge=0.0, le=1.0)


class TranscriptSegment(BaseModel):
    """A transcribed segment with optional word-level timings."""

    text: str
    start: float = Field(ge=0.0)
    end: float = Field(ge=0.0)
    words: list[WordTiming] = Field(default_factory=list)


class SubtitleCue(BaseModel):
    """A single on-screen subtitle chunk (3-5 words max) with #FFD400 keyword."""

    start: float = Field(ge=0.0)
    end: float = Field(ge=0.0)
    words: list[str]
    highlight_index: int = 0

    @property
    def text(self) -> str:
        return " ".join(self.words)


class ShotSpec(BaseModel):
    """Single shot specification in a Noir Shorts storyboard."""

    shot_id: int = Field(ge=1)
    block: NarrativeBlock
    start: float = Field(ge=0.0)
    end: float = Field(gt=0.0)
    speaker: VoiceRole
    narration: str
    style: VisualStyle
    scene_key: str
    highlight_word: str = ""
    sfx: SfxType = "none"
    camera_move: Literal["push_in", "pull_out", "pan_left", "pan_right", "static_hold"] = "push_in"
    image_prompt_en: str = ""
    motion_prompt_en: str = ""

    @property
    def duration(self) -> float:
        return round(self.end - self.start, 3)


class StoryboardSpec(BaseModel):
    """Full short-form video storyboard."""

    title_line1: str
    title_line2: str
    language: str = "es"
    shots: list[ShotSpec]

    @property
    def total_duration(self) -> float:
        if not self.shots:
            return 0.0
        return max(s.end for s in self.shots)

    @property
    def total_words(self) -> int:
        return sum(len(s.narration.split()) for s in self.shots)


class AdapterResult(BaseModel):
    """Standardized result returned by media pipeline adapters."""

    tool: str
    backend: str
    success: bool
    used_fallback: bool = False
    output_path: str | None = None
    metadata: dict[str, object] = Field(default_factory=dict)
    message: str = ""
