# ORDEXA — AI Intelligence Layer Architecture (`Qwen3-VL-2B-Instruct`)

## 1. Overview & Architectural Boundary

The **ORDEXA AI Intelligence Layer** sits directly downstream of the **OCR Text Extraction Layer** (`ocr-service/` + `com.ordexa.ocr.*`) and upstream of the **Deterministic Validation Engine**, **Customer Intelligence Graph**, **Four-Pillar RTO Risk Engine**, and **NBIE Intervention Engine**.

```text
WhatsApp Screenshots / Text Exports
        │
        ▼
OCR Extraction Layer (ocr-service -> com.ordexa.ocr)
        │  Extracted text regions, bounding boxes, confidence, sequence
        ▼
ConversationReconstructionService (Spring Boot)
        │  Chronological messages, probable speaker roles (UNKNOWN if ambiguous)
        ▼
ConversationContextBuilder (Spring Boot, strictly tenant-scoped)
        │  Matched customer (merchant-only), verified addresses, active orders, policies
        ▼
QwenAiClient -> Python AI Microservice (ai-service, port 8092)
        │  Qwen/Qwen3-VL-2B-Instruct (persistent, quantized, schema-constrained JSON)
        ▼
AiOutputValidationService + IntentLifecycleService (Spring Boot)
        │  Deterministic phone/PIN/enum validation, hallucination guards
        ▼
Merchant Review UI (OrderIntakePage.jsx)
        │  Approve & Sync to OrderDraft / Correct / Mark Follow-up / Reject
        ▼
Canonical Order -> Customer Intelligence -> RTO Risk Engine -> NBIE
```

### Critical Authority Boundaries
The AI model (`Qwen/Qwen3-VL-2B-Instruct`) **MUST NEVER**:
- Calculate RTO risk scores or assign `LOW` / `MEDIUM` / `HIGH` risk bands.
- Invent authoritative RTO reason codes.
- Directly execute order cancellations, confirmations, or refunds.
- Automatically overwrite verified customer addresses or create confirmed orders without merchant review.
- Trigger outbound calls, SMS, or WhatsApp interventions.
- Bypass tenant isolation or receive cross-merchant data.

---

## 2. Model Selection, Weights & Licensing

| Property | Value |
|---|---|
| **Model ID** | `Qwen/Qwen3-VL-2B-Instruct` |
| **Upstream Repository** | `https://github.com/QwenLM/Qwen3-VL` |
| **Weights Source** | `https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct` |
| **License** | Apache-2.0 (`ai-service/THIRD_PARTY_LICENSES.md`) |
| **Local Weights Directory** | `ai-service/models/` (git-ignored; never committed to Git) |
| **Schema Version** | `AI_ANALYSIS_V1` |

> **Commercial Deployment Note:** Verify the Apache-2.0 license terms and model card notices in `ai-service/THIRD_PARTY_LICENSES.md` prior to commercial production rollout.

---

## 3. Python Microservice (`ai-service/`)

### 3.1 Installation & Setup
```powershell
cd ai-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```
For NVIDIA CUDA GPU acceleration (recommended on RTX 4050 6GB VRAM):
```powershell
.\.venv\Scripts\python.exe -m pip install --force-reinstall --no-deps torch torchvision --index-url https://download.pytorch.org/whl/cu126
```

### 3.2 Downloading Model Weights
```powershell
cd ai-service
$env:HF_HUB_DISABLE_XET = "1"   # Optional: standard HTTP transfer if Xet stalls
.\.venv\Scripts\python.exe scripts\download_model.py
```
Weights are cached under `ai-service/models/` (`ORDEXA_AI_MODEL_DIR`). Never commit `ai-service/models/` or `ai-service/.venv/`.

### 3.3 Quantization, GPU & CPU Configuration
Configured via `ORDEXA_AI_*` environment variables (`ai-service/app/config.py`):

| Variable | Default | Description |
|---|---|---|
| `ORDEXA_AI_HOST` | `127.0.0.1` | Bind host |
| `ORDEXA_AI_PORT` | `8092` | HTTP port |
| `ORDEXA_AI_MODEL_ID` | `Qwen/Qwen3-VL-2B-Instruct` | Hugging Face model ID |
| `ORDEXA_AI_MODEL_DIR` | `./models` | Local weights cache directory |
| `ORDEXA_AI_QUANTIZATION_MODE` | `auto` | `auto`, `nf4_4bit`, `fp16`, `bf16`, `cpu_fp32` |
| `ORDEXA_AI_DEVICE_PREFERENCE` | `auto` | `auto`, `cuda`, `cpu` |
| `ORDEXA_AI_LOCAL_FILES_ONLY` | `false` | Set `true` in air-gapped environments |
| `ORDEXA_AI_MAX_CONCURRENCY` | `1` | Bounded inference semaphore |
| `ORDEXA_AI_MAX_NEW_TOKENS` | `1024` | Max generated JSON tokens |
| `ORDEXA_AI_TEMPERATURE` | `0.05` | Near-deterministic decoding |
| `ORDEXA_AI_MAX_CONTEXT_MESSAGES` | `28` | Summarization/window threshold preserving early + latest turns |
| `ORDEXA_AI_MIN_IMAGE_PIXELS` | `200704` | `256 * 28 * 28` |
| `ORDEXA_AI_MAX_IMAGE_PIXELS` | `602112` | `768 * 28 * 28` |

When `ORDEXA_AI_QUANTIZATION_MODE=auto` and CUDA is available, `PersistentQwenAiEngine` loads `Qwen/Qwen3-VL-2B-Instruct` in **4-bit NF4 (`bitsandbytes` double-quant, float16 compute)** to fit comfortably inside 6GB VRAM alongside the OCR service. If `bitsandbytes` or CUDA is unavailable, it falls back cleanly to `fp16` (CUDA) or `cpu_fp32` (CPU).

### 3.4 Running Locally
```powershell
cd ai-service
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8092
```

### 3.5 Microservice Endpoints
- `GET /health` — Model readiness, `modelId`, `quantizationMode`, `deviceUsed`, `startupDurationMs`, `gpuMemoryAllocatedMb`
- `GET /ready` — Kubernetes/load-balancer readiness (`200` when initialized, `503` while loading)
- `POST /analyze` — Accepts `AiAnalyzeRequest` (reconstructed messages, tenant-scoped business context, optional base64 images) and returns `AiAnalyzeResponse`

---

## 4. Spring Boot Integration (`com.ordexa.ai.*`)

### 4.1 Configuration (`server/src/main/resources/application.yml`)
```yaml
ordexa:
  ai:
    enabled: ${ORDEXA_AI_ENABLED:true}
    base-url: ${ORDEXA_AI_BASE_URL:http://127.0.0.1:8092}
    connect-timeout-ms: ${ORDEXA_AI_CONNECT_TIMEOUT_MS:5000}
    read-timeout-ms: ${ORDEXA_AI_READ_TIMEOUT_MS:120000}
    model-id: ${ORDEXA_AI_MODEL_ID:Qwen/Qwen3-VL-2B-Instruct}
    max-retries: ${ORDEXA_AI_MAX_RETRIES:1}
    max-context-messages: ${ORDEXA_AI_MAX_CONTEXT_MESSAGES:28}
    low-confidence-threshold: ${ORDEXA_AI_LOW_CONFIDENCE_THRESHOLD:0.65}
```

### 4.2 Backend Components
- `AiProperties` — Typed `@ConfigurationProperties(prefix = "ordexa.ai")`.
- `QwenAiClient` / `HttpQwenAiClient` — Timeout-guarded HTTP client with retry and structured error handling.
- `ConversationReconstructionService` — Converts persisted OCR documents/regions (or raw WhatsApp text exports) into chronological `ReconstructedMessage` items, preserving screenshot & OCR sequence provenance, bounding-box speaker hints (marking uncertain speakers as `UNKNOWN`), and low-confidence/unreadable flags.
- `ConversationContextBuilder` — Strictly merchant-scoped context assembler querying `CustomerRepository`, `OrderRepository`, `OrderAddressRepository`, and `InterventionPolicyRepository` for only relevant customer/order records (never exposing full database or other merchants' data).
- `AiInferenceService` — Invokes `QwenAiClient` using reconstructed messages and business context.
- `AiOutputValidationService` — Deterministic post-inference validator checking phone format (`OrderNormalizationService.normalizePhoneNonThrowing`), 6-digit Indian PIN code (`^[1-9][0-9]{5}$`), non-zero quantities, missing fields, and low-confidence OCR/AI flags.
- `IntentLifecycleService` — Persists and manages per-intent lifecycle transitions (`VERIFIED`, `REJECTED`, `SUPERSEDED`, etc.).
- `AiProcessingOrchestrator` — Idempotent analysis orchestration (`idempotency_key`), persistence in `ai_conversation_analyses` & `ai_detected_intents`, merchant review workflow, and controlled sync to `OrderDraft` (preserving merchant approval boundaries).
- `AiIntelligenceController` — Tenant-isolated REST API under `/api/v1/ai/**`.

### 4.3 REST API Endpoints (`/api/v1/ai/**`)
| Method | Path | Min Role | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/ai/conversations/{conversationId}/analyze` | `OPERATOR` | Reconstruct conversation & run Qwen3-VL analysis (idempotent by `forceReanalyze` + message hash) |
| `GET` | `/api/v1/ai/conversations/{conversationId}/analysis` | `VIEWER` | Fetch latest analysis, reconstructed messages, intents, and validation report |
| `GET` | `/api/v1/ai/conversations/{conversationId}/intents` | `VIEWER` | List detected intents & lifecycle states |
| `PATCH` | `/api/v1/ai/intents/{intentId}` | `OPERATOR` | Update intent lifecycle (`VERIFIED`, `REJECTED`, `SUPERSEDED`, etc.) |
| `POST` | `/api/v1/ai/analyses/{analysisId}/review` | `OPERATOR` | Approve (`APPROVED`), correct (`PARTIALLY_CORRECTED`), mark follow-up (`FOLLOW_UP_MARKED`), or reject (`REJECTED`); optionally sync approved fields to `OrderDraft` |
| `GET` | `/api/v1/ai/health` | `VIEWER` | Check downstream `ai-service` health & model readiness |

---

## 5. Intent Taxonomy & Lifecycle

### 5.1 Supported Intent Categories (23)
- **Order-related:** `ORDER_INTENT`, `PRODUCT_SELECTION`, `QUANTITY_UPDATE`, `VARIANT_UPDATE`, `PRICE_ENQUIRY`, `AVAILABILITY_ENQUIRY`
- **Customer information:** `ADDRESS_UPDATE`, `PHONE_NUMBER_UPDATE`, `LANDMARK_CLARIFICATION`, `CUSTOMER_DETAILS_UPDATE`
- **Payment:** `PAYMENT_PREFERENCE`, `COD_ENQUIRY`, `PAYMENT_CONFIRMATION`, `PAYMENT_ISSUE`
- **Order lifecycle:** `ORDER_CONFIRMATION`, `CANCELLATION_INTENT`, `ORDER_STATUS_QUERY`, `DELIVERY_ENQUIRY`, `RETURN_REQUEST`
- **Other:** `GREETING`, `GENERAL_ENQUIRY`, `COMPLAINT`, `OTHER`

### 5.2 Intent Lifecycle States (8)
`DETECTED` → `IN_PROGRESS` → `AWAITING_INFORMATION` → `CUSTOMER_CONFIRMED` → `MERCHANT_REVIEW_REQUIRED` → `VERIFIED` | `REJECTED` | `SUPERSEDED`

---

## 6. Database Migration (`V9__ai_intelligence_layer.sql`)

Additive Flyway migration compatible with `spring.jpa.hibernate.ddl-auto=validate`:
- `ai_conversation_analyses`: stores `merchant_id`, `conversation_id`, `source_type`, unique `idempotency_key`, `processing_status`, `model_id`, `quantization_mode`, `device_used`, `reconstructed_messages` (JSONB), `context_summary` (JSONB), `structured_extraction` (JSONB), `validation_result` (JSONB), `overall_confidence`, `requires_merchant_review`, `review_status`, `reviewed_by_user_id`, `latency_ms`, and timestamps.
- `ai_detected_intents`: stores per-intent `intent_type`, `lifecycle_status`, `confidence`, `requires_verification`, `evidence` (JSONB), `message_references` (JSONB), `supersedes_intent_id`, and `resolution_note`.

---

## 7. Testing & Evaluation

### 7.1 Spring Boot Backend Tests
```powershell
cd server
.\mvnw.cmd test -B
```
- `AiIntelligenceIntegrationAndSecurityTest` verifies analysis creation, idempotency, intent lifecycle updates, merchant review/draft sync, and cross-merchant tenant isolation (`403`/`404`).

### 7.2 Python Microservice Tests & Benchmark
```powershell
cd ai-service
.\.venv\Scripts\python.exe -m pytest tests/test_ai_service.py -v
.\.venv\Scripts\python.exe scripts\benchmark_qwen.py nf4_4bit
```

### 7.3 Frontend Build
```powershell
npm run build
```

---

## 8. Measured Performance Benchmarks

Measured on development hardware (`NVIDIA GeForce RTX 4050 Laptop GPU`, `6141 MiB` VRAM, `15.65 GB` host RAM) running `Qwen/Qwen3-VL-2B-Instruct` (`3.97 GB` local weights on disk) via `ai-service/scripts/benchmark_qwen.py nf4_4bit` across 6 representative multi-turn English, Hindi, Hinglish, cancellation, contradiction, and low-confidence OCR cases:

| Metric | Measured Value (`nf4_4bit` on RTX 4050) |
|---|---|
| **Device Used** | `cuda:0 (NVIDIA GeForce RTX 4050 Laptop GPU)` |
| **Startup Load Time** | `8,534 ms` (`8.53 s`) |
| **VRAM After Model Load** | `1,505.5 MB` |
| **Peak VRAM During Inference** | `1,732.2 MB` |
| **Host Process RAM (Before -> After Load -> After Inference)** | `638.1 MB -> 973.7 MB -> 1,472.3 MB` |
| **Average Inference Latency** | `49,996.3 ms` (`~50.0 s` per multi-turn case, `max_new_tokens=1024`) |
| **JSON Validity Rate** | `6/6` (`100%`) |
| **Multi-Intent Recall Rate** | `5/14` (`35.7%` — 2B quantized model tends to emit 1 primary intent rather than all sub-intents) |
| **Quantity Extraction Accuracy** | `4/5` (`80.0%` — missed late-turn modification `2 -> 3` in `EN-01`) |
| **Indian PIN Code Extraction Accuracy** | `3/3` (`100.0%` across English, Hindi, Hinglish) |

> **FP16 / CPU Note:** `nf4_4bit` (`1.73 GB` peak VRAM) leaves `>4 GB` VRAM headroom for the co-located OCR microservice on a `6 GB` GPU. `fp16` and `cpu_fp32` modes are implemented and configurable via `ORDEXA_AI_QUANTIZATION_MODE` / `ORDEXA_AI_DEVICE_PREFERENCE`, though `fp16` and `cpu_fp32` end-to-end benchmarks were not run separately in this session.

---

## 9. Known Limitations & Deployment Notes

1. **Multi-order ambiguity:** When a customer has multiple active orders and sends an unqualified modification (e.g., `"Change my address to Sector 62"`), the AI flags `ambiguities` and sets `requiresMerchantReview = true`; an operator must select the target order.
2. **CPU vs CUDA execution:** PyPI's default Windows `torch` wheel is CPU-only; install the CUDA wheel (`cu126`) for 4-bit GPU acceleration.
3. **Never auto-confirm:** Unverified AI extractions remain in `PENDING_REVIEW` / `OrderDraft` until explicitly reviewed and approved by a merchant `OPERATOR` or `ADMIN`.
