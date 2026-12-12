import logging
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, File, Form, UploadFile
from fastapi.responses import JSONResponse

from app.config import OcrServiceSettings, get_settings
from app.engine import PersistentVisionOcrEngine
from app.preprocessing import ImageValidationError, validate_and_preprocess_image
from app.schemas import HealthResponse, OcrExtractionResponse

settings = get_settings()

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("ordexa.ocr")

engine: Optional[PersistentVisionOcrEngine] = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global engine
    logger.info("Initializing ORDEXA OCR inference engine (profile=%s, device=%s)...",
                settings.model_profile, settings.device_preference)
    engine = PersistentVisionOcrEngine(settings)
    engine.initialize()
    logger.info("ORDEXA OCR engine ready in %dms (version=%s, device=%s)",
                engine.startup_duration_ms, engine.model_version, engine.device_used)
    yield
    logger.info("Shutting down ORDEXA OCR engine.")


app = FastAPI(
    title="ORDEXA Vision OCR Microservice",
    version=settings.service_version,
    lifespan=lifespan,
)


@app.get("/health", response_model=HealthResponse)
def health():
    ready = engine is not None and engine.is_ready
    return HealthResponse(
        status="UP" if ready else "INITIALIZING",
        service=settings.service_name,
        version=settings.service_version,
        modelReady=ready,
        modelVersion=engine.model_version if engine else settings.model_profile,
        deviceUsed=engine.device_used if engine else "unknown",
        preprocessingEnabled=settings.preprocessing_enabled,
        activeConcurrencyLimit=settings.max_concurrency,
        startupDurationMs=engine.startup_duration_ms if engine else 0,
    )


@app.get("/ready")
def ready():
    if engine is None or not engine.is_ready:
        return JSONResponse(status_code=503, content={"ready": False, "status": "INITIALIZING"})
    return {"ready": True, "status": "READY"}


@app.post("/extract", response_model=OcrExtractionResponse)
async def extract_text(
    file: UploadFile = File(...),
    documentId: Optional[str] = Form(default=None),
    sourceType: str = Form(default="WHATSAPP_SCREENSHOT"),
    language: Optional[str] = Form(default=None),
    preprocessingEnabled: Optional[bool] = Form(default=None),
):
    doc_id = documentId or str(uuid.uuid4())
    t0 = time.perf_counter()
    now_iso = datetime.now(timezone.utc).isoformat()

    if engine is None or not engine.is_ready:
        return JSONResponse(
            status_code=503,
            content=OcrExtractionResponse(
                documentId=doc_id,
                sourceType=sourceType,
                processingStatus="FAILED",
                language=language or settings.default_language,
                modelVersion=settings.model_profile,
                deviceUsed="unknown",
                imageWidth=0,
                imageHeight=0,
                requiresReview=True,
                errorCode="OCR_ENGINE_NOT_READY",
                errorMessage="OCR inference engine is still initializing.",
                extractedAt=now_iso,
            ).model_dump(),
        )

    raw_bytes = await file.read()
    try:
        prep = validate_and_preprocess_image(raw_bytes, settings, override_preprocessing=preprocessingEnabled)
    except ImageValidationError as exc:
        logger.warning("OCR validation rejected document=%s code=%s", doc_id, exc.code)
        return JSONResponse(
            status_code=exc.status_code,
            content=OcrExtractionResponse(
                documentId=doc_id,
                sourceType=sourceType,
                processingStatus="FAILED",
                language=language or settings.default_language,
                modelVersion=engine.model_version,
                deviceUsed=engine.device_used,
                imageWidth=0,
                imageHeight=0,
                requiresReview=True,
                errorCode=exc.code,
                errorMessage=exc.message,
                extractedAt=now_iso,
            ).model_dump(),
        )

    try:
        regions, overall_conf, used_lang, used_version = engine.extract_regions(prep, language=language)
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        full_text = "\n".join(r.text for r in regions)
        requires_review = (
            len(regions) == 0
            or overall_conf < settings.low_confidence_threshold
            or any(r.uncertain for r in regions)
            or prep.quality_report.isBlurry
        )

        logger.info(
            "OCR completed document=%s regions=%d confidence=%.4f latencyMs=%d lang=%s",
            doc_id,
            len(regions),
            overall_conf,
            elapsed_ms,
            used_lang,
        )

        return OcrExtractionResponse(
            documentId=doc_id,
            sourceType=sourceType,
            processingStatus="COMPLETED",
            language=used_lang,
            modelVersion=used_version,
            deviceUsed=engine.device_used,
            imageWidth=prep.original_width,
            imageHeight=prep.original_height,
            extractedText=regions,
            fullText=full_text,
            overallConfidence=overall_conf,
            requiresReview=requires_review,
            processingTimeMs=elapsed_ms,
            preprocessingApplied=prep.preprocessing_applied,
            qualityReport=prep.quality_report,
            extractedAt=datetime.now(timezone.utc).isoformat(),
        )
    except TimeoutError as exc:
        logger.warning("OCR concurrency timeout document=%s", doc_id)
        return JSONResponse(
            status_code=504,
            content=OcrExtractionResponse(
                documentId=doc_id,
                sourceType=sourceType,
                processingStatus="FAILED",
                language=language or settings.default_language,
                modelVersion=engine.model_version,
                deviceUsed=engine.device_used,
                imageWidth=prep.original_width,
                imageHeight=prep.original_height,
                requiresReview=True,
                errorCode="OCR_WORKER_TIMEOUT",
                errorMessage=str(exc),
                extractedAt=datetime.now(timezone.utc).isoformat(),
            ).model_dump(),
        )
    except Exception as exc:
        logger.error("OCR inference error document=%s err=%s", doc_id, type(exc).__name__)
        return JSONResponse(
            status_code=500,
            content=OcrExtractionResponse(
                documentId=doc_id,
                sourceType=sourceType,
                processingStatus="FAILED",
                language=language or settings.default_language,
                modelVersion=engine.model_version,
                deviceUsed=engine.device_used,
                imageWidth=prep.original_width,
                imageHeight=prep.original_height,
                requiresReview=True,
                errorCode="OCR_INFERENCE_ERROR",
                errorMessage="OCR inference failed unexpectedly.",
                extractedAt=datetime.now(timezone.utc).isoformat(),
            ).model_dump(),
        )
