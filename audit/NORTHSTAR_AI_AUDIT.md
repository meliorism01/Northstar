# NORTHSTAR — AI & OCR Infrastructure Audit

---

## 1. AI & OCR Services Inventory

| Service | Runtime & Port | Model / Engine | Hardware / Quantization | Status |
|---|---|---|---|---|
| **OCR Microservice (`ocr-service/`)** | Python FastAPI (`:8091`) | `PP-OCRv5_mobile_det` + `en_PP-OCRv5_mobile_rec` (local `ocr-service/models/`, git-ignored) | CPU (`deviceUsed: cpu`) | `COMPLETE` (`8/8` pytest passed; live-verified) |
| **Qwen AI Service (`ai-service/`)** | Python FastAPI (`:8092`) | `Qwen/Qwen3-VL-2B-Instruct` (local `ai-service/models/`, git-ignored) | `cuda:0` (RTX 4050 6GB), `nf4_4bit` (`~1.5 GB VRAM`) | `COMPLETE` (`5/5` pytest passed; live-verified) |
| **Voice Service (`voice-service/`)** | Node.js HTTP + LiveKit Worker (`:3104`) | Sarvam `saaras:v3` STT, `bulbul:v3` TTS, OpenAI `gpt-4o-mini`, Silero VAD | `DRY_RUN` / `SANDBOX` default | `BLOCKED` (`node_modules` not installed; no SIP/API keys) |

---

## 2. Actual AI Functionality vs. Deterministic / Mocked Boundaries

- **OCR (`ocr-service`):** Real neural OCR inference on uploaded images with preprocessing (`validate_and_preprocess_image`), bounding boxes, reading order, confidence scores, and quality/blur/resolution warnings.
- **Qwen3-VL (`ai-service`):** Real local GPU inference (`~42s` per conversation on RTX 4050). `AiProcessingOrchestrator` reconstructs OCR bubbles (`ConversationReconstructionService`), attaches business context (`ConversationContextBuilder`), and invokes Qwen3-VL via `HttpQwenAiClient` (`HTTP/1.1`).
  - **Important Distinction:** `includeScreenshotImages` defaults to `false`, meaning Qwen3-VL currently receives reconstructed OCR text + business context rather than raw screenshot pixels during automatic upload (faster and avoids 6GB VRAM spikes, though multimodal visual cues like bubble color/tail alignment are deferred to OCR `probableRole`).
  - **Hybrid Reconciliation (`OcrStructuredFieldExtractor`):** Deterministic Java regex + arithmetic cross-checks (`quantity × unitPrice == total`, `₹` misread as `7`/`F`, transcript landmark evidence guard) reconcile Qwen output without inventing values.
- **RTO Risk Classification (`RTO_ENGINE_V2`):** **100% deterministic Java rules**, NOT LLM-predicted. Qwen provides extracted intents (`AI_EXTRACTED`) and contextual signals; `RtoRiskAssessmentService` computes the `0–100` score and `HIGH`/`MEDIUM`/`LOW` band.
- **NBIE (`NBIE_RULESET_V1`):** **100% deterministic rule evaluation** + feasibility/consent/DND gates, enriched with Qwen intents and courier telemetry.

---

## 3. Timeouts, Error Handling & Resilience

- **HTTP Protocol Compatibility:** Both `HttpOcrClient` and `HttpQwenAiClient` explicitly enforce `HttpClient.Version.HTTP_1_1` to prevent Java `HttpClient` `h2c` upgrade rejections on Uvicorn.
- **Timeouts:**
  - Frontend upload (`intakeApi.js`): `300,000ms`; Vite proxy (`vite.config.js`): `300,000ms`.
  - Spring Boot AI client (`AiProperties.java`): `150s` default (`180s` runtime override).
  - `ai-service` (`config.py`): `request_timeout_seconds = 180`, `max_new_tokens = 640`, `max_concurrency = 1` (semaphore-guarded).
- **JSON Output Resilience (`prompt_builder.py`):** Compact single-line JSON prompt, trailing-comma cleanup, missing-comma repair, `List[str]` coercion for `modifications`/`cancellationRequests`/`customerIdentifiers`, and truncated-JSON bracket balancing.
- **DB Column Guards (`AiInferenceService.java`):** `modelId` (`128`), `quantizationMode` (`32`), and `deviceUsed` (`32`) truncated safely to match `V9__ai_intelligence_layer.sql`.
