import importlib
import os
import re
import threading
import time
from typing import Dict, List, Optional, Tuple

from app.config import OcrServiceSettings
from app.preprocessing import PreprocessedImageResult
from app.schemas import BoundingBox, ExtractedTextRegion

TIME_HINT_RE = re.compile(r"\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[AaPp][Mm])?\b")
PHONE_HINT_RE = re.compile(r"(?:\+91[\s\-]?)?[6-9]\d{9}\b")
PIN_HINT_RE = re.compile(r"\b[1-9]\d{5}\b")


class PersistentVisionOcrEngine:
    """
    Persistent, concurrency-bounded OCR inference engine.
    Loads pretrained detection and recognition models once at service startup
    and reuses them across requests with automatic CPU fallback when GPU runtime
    is unavailable.
    """

    def __init__(self, settings: OcrServiceSettings):
        self.settings = settings
        self._lock = threading.Lock()
        self._semaphore = threading.Semaphore(max(1, settings.max_concurrency))
        self._instances: Dict[str, object] = {}
        self._ready = False
        self._device_used = "cpu"
        self._model_version = f"{settings.model_profile.upper()}"
        self._startup_ms = 0

    @property
    def is_ready(self) -> bool:
        return self._ready

    @property
    def device_used(self) -> str:
        return self._device_used

    @property
    def model_version(self) -> str:
        return self._model_version

    @property
    def startup_duration_ms(self) -> int:
        return self._startup_ms

    def initialize(self) -> None:
        t0 = time.perf_counter()
        model_root = os.path.abspath(self.settings.model_dir)
        os.makedirs(model_root, exist_ok=True)
        os.environ["PADDLE_PDX_CACHE_HOME"] = model_root
        os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
        os.environ["FLAGS_use_mkldnn"] = "0"

        runtime_mod = importlib.import_module("paddle")
        ocr_pkg = importlib.import_module("paddleocr")
        self._ocr_cls = getattr(ocr_pkg, "PaddleOCR")

        cuda_compiled = bool(runtime_mod.device.is_compiled_with_cuda())
        if self.settings.device_preference == "gpu" and cuda_compiled:
            self._device_used = "gpu"
        elif self.settings.device_preference == "auto" and cuda_compiled:
            self._device_used = "gpu"
        else:
            self._device_used = "cpu"

        default_lang = self._normalize_lang(self.settings.default_language)
        self._get_or_load_instance(default_lang)
        self._ready = True
        self._startup_ms = int((time.perf_counter() - t0) * 1000)

    def _normalize_lang(self, lang: Optional[str]) -> str:
        raw = (lang or self.settings.default_language or "en").strip().lower()
        if raw in ("hi", "hindi", "devanagari"):
            return "hi"
        return "en"

    def _resolve_ocr_version(self) -> str:
        profile = (self.settings.model_profile or "mobile_v5").strip().lower()
        if "v4" in profile:
            return "PP-OCRv4"
        return "PP-OCRv5"

    def _get_or_load_instance(self, lang_code: str):
        if lang_code in self._instances:
            return self._instances[lang_code]
        with self._lock:
            if lang_code in self._instances:
                return self._instances[lang_code]
            ocr_ver = self._resolve_ocr_version()
            profile = (self.settings.model_profile or "mobile_v5").strip().lower()
            det_model_name = "PP-OCRv5_server_det" if "server" in profile else "PP-OCRv5_mobile_det"
            rec_model_name = (
                "devanagari_PP-OCRv5_mobile_rec"
                if lang_code == "hi"
                else "en_PP-OCRv5_mobile_rec"
            )
            kwargs = {
                "ocr_version": ocr_ver,
                "lang": lang_code,
                "text_detection_model_name": det_model_name,
                "text_recognition_model_name": rec_model_name,
                "enable_mkldnn": False,
                "use_doc_orientation_classify": self.settings.enable_doc_orientation,
                "use_doc_unwarping": False,
                "use_textline_orientation": self.settings.enable_textline_orientation,
                "text_det_limit_side_len": self.settings.det_limit_side_len,
                "text_det_thresh": self.settings.det_thresh,
                "text_det_box_thresh": self.settings.det_box_thresh,
                "text_recognition_batch_size": self.settings.rec_batch_num,
            }
            instance = self._ocr_cls(**kwargs)
            self._instances[lang_code] = instance
            self._model_version = f"{det_model_name}+{rec_model_name}"
            return instance

    def extract_regions(
        self,
        prep: PreprocessedImageResult,
        language: Optional[str] = None,
    ) -> Tuple[List[ExtractedTextRegion], float, str, str]:
        if not self._ready:
            raise RuntimeError("OCR engine is not initialized")

        lang_code = self._normalize_lang(language)
        instance = self._get_or_load_instance(lang_code)

        acquired = self._semaphore.acquire(timeout=float(self.settings.request_timeout_seconds))
        if not acquired:
            raise TimeoutError("OCR inference worker pool busy")

        try:
            raw_results = list(instance.predict(prep.image_bgr))
        finally:
            self._semaphore.release()

        regions: List[ExtractedTextRegion] = []
        if raw_results:
            res_obj = raw_results[0]
            texts = res_obj.get("rec_texts") or []
            scores = res_obj.get("rec_scores") or []
            boxes = res_obj.get("rec_boxes")
            polys = res_obj.get("dt_polys")

            for idx, txt in enumerate(texts):
                clean_text = str(txt).strip()
                if not clean_text:
                    continue
                conf = float(scores[idx]) if idx < len(scores) else 0.0
                conf = max(0.0, min(1.0, round(conf, 4)))

                bbox = self._to_original_bbox(
                    boxes[idx] if boxes is not None and idx < len(boxes) else None,
                    polys[idx] if polys is not None and idx < len(polys) else None,
                    prep,
                )
                probable_role = self._infer_spatial_role(bbox, prep.original_width)
                ts_match = TIME_HINT_RE.search(clean_text)
                ts_hint = ts_match.group(0) if ts_match else None
                region_type = self._classify_region_type(clean_text, ts_hint)

                regions.append(
                    ExtractedTextRegion(
                        text=clean_text,
                        confidence=conf,
                        detectionConfidence=None,
                        recognitionConfidence=conf,
                        boundingBox=bbox,
                        sequence=0,  # Assigned after reading-order sort
                        regionType=region_type,
                        probableRole=probable_role,
                        timestampHint=ts_hint,
                        uncertain=conf < self.settings.low_confidence_threshold,
                    )
                )

        # Sort in natural chat reading order: top-to-bottom (row bucket ~14px), left-to-right
        regions.sort(key=lambda r: (r.boundingBox.y // 14, r.boundingBox.x))
        for seq_idx, reg in enumerate(regions, start=1):
            reg.sequence = seq_idx

        overall_conf = (
            round(sum(r.confidence for r in regions) / len(regions), 4)
            if regions
            else 0.0
        )
        used_version = f"{self._resolve_ocr_version()}-{lang_code}"
        return regions, overall_conf, lang_code, used_version

    def _to_original_bbox(
        self,
        rec_box,
        dt_poly,
        prep: PreprocessedImageResult,
    ) -> BoundingBox:
        if rec_box is not None and len(rec_box) >= 4:
            x1, y1, x2, y2 = [float(v) for v in rec_box[:4]]
        elif dt_poly is not None and len(dt_poly) > 0:
            xs = [float(p[0]) for p in dt_poly]
            ys = [float(p[1]) for p in dt_poly]
            x1, y1, x2, y2 = min(xs), min(ys), max(xs), max(ys)
        else:
            return BoundingBox(x=0, y=0, width=0, height=0)

        ox1 = max(0, int(round(x1 * prep.scale_x)))
        oy1 = max(0, int(round(y1 * prep.scale_y)))
        ox2 = min(prep.original_width, int(round(x2 * prep.scale_x)))
        oy2 = min(prep.original_height, int(round(y2 * prep.scale_y)))
        return BoundingBox(
            x=ox1,
            y=oy1,
            width=max(1, ox2 - ox1),
            height=max(1, oy2 - oy1),
        )

    def _infer_spatial_role(self, bbox: BoundingBox, image_width: int) -> str:
        if image_width <= 0 or bbox.width <= 0:
            return "UNKNOWN"
        left_ratio = bbox.x / float(image_width)
        right_ratio = (bbox.x + bbox.width) / float(image_width)
        center_ratio = (bbox.x + bbox.width / 2.0) / float(image_width)

        if 0.35 <= center_ratio <= 0.65 and bbox.width < image_width * 0.42:
            return "CENTER_SYSTEM"
        if left_ratio >= 0.32 and right_ratio >= 0.72:
            return "RIGHT_ALIGNED_OUTGOING"
        if left_ratio <= 0.22 and right_ratio <= 0.78:
            return "LEFT_ALIGNED_INCOMING"
        return "UNKNOWN"

    def _classify_region_type(self, text: str, ts_hint: Optional[str]) -> str:
        if ts_hint and len(text) <= 12:
            return "TIMESTAMP"
        if PHONE_HINT_RE.search(text):
            return "PHONE_CANDIDATE"
        if PIN_HINT_RE.search(text):
            return "ADDRESS_OR_PIN_CANDIDATE"
        return "TEXT_LINE"
