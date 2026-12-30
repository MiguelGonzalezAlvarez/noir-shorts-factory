"""Background removal adapter for character cutouts over motion graphics.

Integrates official `danielgatis/rembg` (`rembg.remove`, `rembg.new_session`)
with a clean deterministic corner-color chroma-key fallback when ONNX model weights
cannot be downloaded offline.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import numpy as np
from PIL import Image

from noir_media.models import AdapterResult


def is_rembg_available() -> bool:
    """Return True if `rembg` is installed."""
    return importlib.util.find_spec("rembg") is not None


def _fallback_chroma_cutout(img: Image.Image, tolerance: int = 38) -> Image.Image:
    """Remove solid/near-solid background sampled from image corners into RGBA alpha."""
    rgba = img.convert("RGBA")
    arr = np.array(rgba, dtype=np.int16)
    h, w, _ = arr.shape
    corners = np.array(
        [
            arr[0, 0, :3],
            arr[0, w - 1, :3],
            arr[h - 1, 0, :3],
            arr[h - 1, w - 1, :3],
        ],
        dtype=np.float32,
    )
    bg_rgb = np.median(corners, axis=0)
    dist = np.linalg.norm(arr[:, :, :3].astype(np.float32) - bg_rgb, axis=2)
    alpha = np.clip((dist - tolerance) * 6.0, 0, 255).astype(np.uint8)
    out = arr.astype(np.uint8)
    out[:, :, 3] = np.minimum(out[:, :, 3], alpha)
    return Image.fromarray(out, mode="RGBA")


def remove_background(
    input_image: str | Path,
    output_image: str | Path,
    *,
    model_name: str = "u2net",
    use_rembg: bool = True,
    fallback_tolerance: int = 38,
) -> AdapterResult:
    """Remove background from a character image and save an RGBA PNG cutout."""
    src = Path(input_image)
    dst = Path(output_image)
    dst.parent.mkdir(parents=True, exist_ok=True)

    if not src.is_file():
        return AdapterResult(
            tool="rembg",
            backend="none",
            success=False,
            message=f"Input image not found: {src}",
        )

    img = Image.open(src).convert("RGBA")

    if use_rembg and is_rembg_available():
        try:
            from rembg import new_session, remove

            session = new_session(model_name)
            cutout = remove(img, session=session)
            cutout.save(dst, format="PNG")
            return AdapterResult(
                tool="rembg",
                backend=f"rembg:{model_name}",
                success=True,
                used_fallback=False,
                output_path=str(dst),
                metadata={"model": model_name, "size": list(cutout.size)},
                message=f"Removed background via rembg ({model_name}) -> {dst}",
            )
        except Exception:
            pass

    cutout = _fallback_chroma_cutout(img, tolerance=fallback_tolerance)
    cutout.save(dst, format="PNG")
    return AdapterResult(
        tool="rembg",
        backend="corner-chroma-fallback",
        success=True,
        used_fallback=True,
        output_path=str(dst),
        metadata={"tolerance": fallback_tolerance, "size": list(cutout.size)},
        message=f"Removed background via corner-chroma fallback -> {dst}",
    )
