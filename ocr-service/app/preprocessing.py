import io
from dataclasses import dataclass
from typing import List, Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import OcrServiceSettings
from app.schemas import ImageQualityReport

ALLOWED_FORMATS = {"PNG", "JPEG", "WEBP"}


class ImageValidationError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


@dataclass
class PreprocessedImageResult:
    image_bgr: np.ndarray
    original_width: int
    original_height: int
    processed_width: int
    processed_height: int
    scale_x: float
    scale_y: float
    preprocessing_applied: bool
    quality_report: ImageQualityReport


def _detect_magic_format(raw_bytes: bytes) -> str | None:
    if len(raw_bytes) < 12:
        return None
    if raw_bytes[:4] == b"\x89PNG":
        return "PNG"
    if raw_bytes[:3] == b"\xff\xd8\xff":
        return "JPEG"
    if raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "WEBP"
    return None


def validate_and_preprocess_image(
    raw_bytes: bytes,
    settings: OcrServiceSettings,
    override_preprocessing: bool | None = None,
) -> PreprocessedImageResult:
    if not raw_bytes:
        raise ImageValidationError("EMPTY_IMAGE", "Uploaded image payload is empty.", 400)

    if len(raw_bytes) > settings.max_file_bytes:
        raise ImageValidationError(
            "FILE_TOO_LARGE",
            f"Image exceeds maximum allowed size of {settings.max_file_bytes} bytes.",
            413,
        )

    magic_fmt = _detect_magic_format(raw_bytes)
    if magic_fmt not in ALLOWED_FORMATS:
        raise ImageValidationError(
            "UNSUPPORTED_FORMAT",
            "Unsupported file format. Only PNG, JPG, JPEG, and WEBP images are accepted.",
            400,
        )

    try:
        with Image.open(io.BytesIO(raw_bytes)) as pil_img:
            pil_img.verify()
        with Image.open(io.BytesIO(raw_bytes)) as pil_img:
            pil_img = ImageOps.exif_transpose(pil_img)
            if pil_img.mode not in ("RGB", "L"):
                pil_img = pil_img.convert("RGB")
            elif pil_img.mode == "L":
                pil_img = pil_img.convert("RGB")
            rgb_array = np.array(pil_img)
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise ImageValidationError(
            "CORRUPTED_IMAGE",
            f"Image could not be decoded safely: {type(exc).__name__}",
            400,
        ) from exc

    orig_h, orig_w = rgb_array.shape[:2]
    if orig_w < settings.min_width or orig_h < settings.min_height:
        raise ImageValidationError(
            "IMAGE_TOO_SMALL",
            f"Image dimensions ({orig_w}x{orig_h}) are below minimum readable threshold ({settings.min_width}x{settings.min_height}).",
            422,
        )

    bgr = cv2.cvtColor(rgb_array, cv2.COLOR_RGB2BGR)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

    blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    contrast_score = float(gray.std())
    mean_brightness = float(gray.mean())

    warnings: List[str] = []
    is_blank = contrast_score < 2.5
    is_blurry = blur_score < settings.blur_laplacian_threshold
    is_low_res = min(orig_w, orig_h) < 480

    if is_blank:
        raise ImageValidationError(
            "BLANK_IMAGE",
            "Image appears blank or uniform with no readable text contrast.",
            422,
        )
    if is_blurry:
        warnings.append(f"Low sharpness detected (blurScore={blur_score:.1f}); text confidence may be reduced.")
    if is_low_res:
        warnings.append(f"Low-resolution screenshot ({orig_w}x{orig_h}); non-destructive upscaling applied.")

    apply_preproc = settings.preprocessing_enabled if override_preprocessing is None else override_preprocessing
    working = bgr.copy()

    # Resize non-destructively while keeping scale mapping back to original coordinates
    min_side = min(orig_w, orig_h)
    max_side = max(orig_w, orig_h)
    scale = 1.0

    if apply_preproc and min_side < settings.upscale_min_side:
        scale = min(2.0, settings.upscale_min_side / float(min_side))
    elif max_side > settings.max_dimension:
        scale = settings.max_dimension / float(max_side)

    if abs(scale - 1.0) > 1e-3:
        new_w = max(1, int(round(orig_w * scale)))
        new_h = max(1, int(round(orig_h * scale)))
        interp = cv2.INTER_CUBIC if scale > 1.0 else cv2.INTER_AREA
        working = cv2.resize(working, (new_w, new_h), interpolation=interp)

    if apply_preproc:
        if settings.denoise_enabled:
            # Mild bilateral filter preserves crisp small chat fonts & punctuation
            working = cv2.bilateralFilter(working, d=5, sigmaColor=25, sigmaSpace=25)

        if settings.clahe_enabled:
            lab = cv2.cvtColor(working, cv2.COLOR_BGR2LAB)
            l_chan, a_chan, b_chan = cv2.split(lab)
            clahe = cv2.createCLAHE(clipLimit=1.8, tileGridSize=(8, 8))
            l_chan = clahe.apply(l_chan)
            working = cv2.cvtColor(cv2.merge((l_chan, a_chan, b_chan)), cv2.COLOR_LAB2BGR)

        if settings.sharpen_enabled:
            blurred = cv2.GaussianBlur(working, (0, 0), sigmaX=1.0)
            working = cv2.addWeighted(working, 1.18, blurred, -0.18, 0)

        if settings.grayscale_enabled:
            g = cv2.cvtColor(working, cv2.COLOR_BGR2GRAY)
            working = cv2.cvtColor(g, cv2.COLOR_GRAY2BGR)

    proc_h, proc_w = working.shape[:2]
    scale_x = orig_w / float(proc_w)
    scale_y = orig_h / float(proc_h)

    quality = ImageQualityReport(
        width=orig_w,
        height=orig_h,
        blurScore=round(blur_score, 2),
        contrastScore=round(contrast_score, 2),
        meanBrightness=round(mean_brightness, 2),
        isBlank=is_blank,
        isBlurry=is_blurry,
        isLowResolution=is_low_res,
        warnings=warnings,
    )

    return PreprocessedImageResult(
        image_bgr=working,
        original_width=orig_w,
        original_height=orig_h,
        processed_width=proc_w,
        processed_height=proc_h,
        scale_x=scale_x,
        scale_y=scale_y,
        preprocessing_applied=apply_preproc,
        quality_report=quality,
    )
