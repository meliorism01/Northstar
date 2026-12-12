import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI
from fastapi.responses import JSONResponse

from app.config import get_settings
from app.engine import PersistentQwenAiEngine
from app.schemas import (
    AiAnalyzeRequest,
    AiAnalyzeResponse,
    AiHealthResponse,
    ContradictionRecordDto,
    DetectedIntentDto,
    ExtractedAddressDto,
    ExtractedCustomerDto,
    ExtractedOrderPayloadDto,
)

settings = get_settings()

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("ordexa.ai")

engine: Optional[PersistentQwenAiEngine] = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global engine
    logger.info(
        "Initializing ORDEXA AI Intelligence engine (model=%s, quant=%s, device=%s)...",
        settings.model_id,
        settings.quantization_mode,
        settings.device_preference,
    )
    engine = PersistentQwenAiEngine(settings)
    engine.initialize()
    logger.info(
        "ORDEXA AI engine ready in %dms (device=%s, quant=%s, vram=%.1fMB)",
        engine.startup_duration_ms,
        engine.device_used,
        engine.quantization_used,
        engine.gpu_memory_allocated_mb(),
    )
    yield
    logger.info("Gracefully shutting down ORDEXA AI engine.")
    if engine is not None:
        engine.shutdown()


app = FastAPI(
    title="ORDEXA AI Conversation Intelligence Microservice",
    version=settings.service_version,
    lifespan=lifespan,
)


@app.get("/health", response_model=AiHealthResponse)
def health():
    ready = engine is not None and engine.is_ready
    return AiHealthResponse(
        status="UP" if ready else "INITIALIZING",
        service=settings.service_name,
        version=settings.service_version,
        modelReady=ready,
        modelId=settings.model_id,
        quantizationMode=engine.quantization_used if engine else settings.quantization_mode,
        deviceUsed=engine.device_used if engine else "unknown",
        startupDurationMs=engine.startup_duration_ms if engine else 0,
        gpuMemoryAllocatedMb=engine.gpu_memory_allocated_mb() if engine else 0.0,
    )


@app.get("/ready")
def ready():
    if engine is None or not engine.is_ready:
        return JSONResponse(status_code=503, content={"ready": False, "status": "INITIALIZING"})
    return {"ready": True, "status": "READY"}


@app.post("/analyze", response_model=AiAnalyzeResponse)
def analyze_conversation(req: AiAnalyzeRequest):
    now_iso = datetime.now(timezone.utc).isoformat()
    if engine is None or not engine.is_ready:
        return JSONResponse(
            status_code=503,
            content=AiAnalyzeResponse(
                conversationId=req.conversationId,
                processingStatus="FAILED",
                modelId=settings.model_id,
                quantizationMode=settings.quantization_mode,
                deviceUsed="unknown",
                errorCode="AI_ENGINE_NOT_READY",
                errorMessage="Qwen3-VL inference engine is still initializing.",
                analyzedAt=now_iso,
            ).model_dump(),
        )

    if not req.messages and not req.screenshotImagesBase64:
        return JSONResponse(
            status_code=400,
            content=AiAnalyzeResponse(
                conversationId=req.conversationId,
                processingStatus="FAILED",
                modelId=settings.model_id,
                quantizationMode=engine.quantization_used,
                deviceUsed=engine.device_used,
                errorCode="EMPTY_CONVERSATION",
                errorMessage="At least one reconstructed message or screenshot is required for AI analysis.",
                analyzedAt=now_iso,
            ).model_dump(),
        )

    try:
        parsed, latency_ms = engine.analyze(req)
        intents = [DetectedIntentDto(**it) for it in (parsed.get("detectedIntents") or [])]
        order_obj = ExtractedOrderPayloadDto(**(parsed.get("order") or {}))
        cust_obj = ExtractedCustomerDto(**(parsed.get("customer") or {}))
        addr_obj = ExtractedAddressDto(**(parsed.get("address") or {}))
        contradictions = [ContradictionRecordDto(**c) for c in (parsed.get("contradictions") or [])]

        overall_conf = (
            round(sum(i.confidence for i in intents) / len(intents), 4)
            if intents
            else round(cust_obj.confidence or 0.5, 4)
        )

        logger.info(
            "AI analysis completed conv=%s intents=%d contradictions=%d latencyMs=%d vramMb=%.1f",
            req.conversationId,
            len(intents),
            len(contradictions),
            latency_ms,
            engine.gpu_memory_allocated_mb(),
        )

        return AiAnalyzeResponse(
            conversationId=req.conversationId,
            processingStatus="COMPLETED",
            modelId=settings.model_id,
            quantizationMode=engine.quantization_used,
            deviceUsed=engine.device_used,
            detectedIntents=intents,
            order=order_obj,
            customer=cust_obj,
            address=addr_obj,
            fieldConfidence={
                str(k): float(v) for k, v in (parsed.get("fieldConfidence") or {}).items()
            },
            missingFields=[str(m) for m in (parsed.get("missingFields") or [])],
            ambiguities=[str(a) for a in (parsed.get("ambiguities") or [])],
            contradictions=contradictions,
            requiresMerchantReview=bool(parsed.get("requiresMerchantReview", True)),
            overallConfidence=overall_conf,
            latencyMs=latency_ms,
            gpuMemoryAllocatedMb=engine.gpu_memory_allocated_mb(),
            ramUsageMb=engine.ram_usage_mb(),
            analyzedAt=datetime.now(timezone.utc).isoformat(),
        )
    except TimeoutError as exc:
        logger.warning("AI inference queue timeout conv=%s", req.conversationId)
        return JSONResponse(
            status_code=504,
            content=AiAnalyzeResponse(
                conversationId=req.conversationId,
                processingStatus="FAILED",
                modelId=settings.model_id,
                quantizationMode=engine.quantization_used,
                deviceUsed=engine.device_used,
                errorCode="AI_WORKER_TIMEOUT",
                errorMessage=str(exc),
                analyzedAt=datetime.now(timezone.utc).isoformat(),
            ).model_dump(),
        )
    except ValueError as exc:
        logger.warning("AI output JSON validation error conv=%s err=%s", req.conversationId, exc)
        return JSONResponse(
            status_code=422,
            content=AiAnalyzeResponse(
                conversationId=req.conversationId,
                processingStatus="FAILED",
                modelId=settings.model_id,
                quantizationMode=engine.quantization_used,
                deviceUsed=engine.device_used,
                errorCode="AI_INVALID_JSON_OUTPUT",
                errorMessage=str(exc),
                analyzedAt=datetime.now(timezone.utc).isoformat(),
            ).model_dump(),
        )
    except Exception as exc:
        logger.error("AI inference failure conv=%s err=%s", req.conversationId, type(exc).__name__)
        return JSONResponse(
            status_code=500,
            content=AiAnalyzeResponse(
                conversationId=req.conversationId,
                processingStatus="FAILED",
                modelId=settings.model_id,
                quantizationMode=engine.quantization_used,
                deviceUsed=engine.device_used,
                errorCode="AI_INFERENCE_ERROR",
                errorMessage=f"Inference failed: {type(exc).__name__}",
                analyzedAt=datetime.now(timezone.utc).isoformat(),
            ).model_dump(),
        )
