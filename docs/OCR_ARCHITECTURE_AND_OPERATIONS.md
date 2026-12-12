# ORDEXA — OCR Text Extraction Layer Architecture & Operations

## 1. Architecture Overview

ORDEXA's OCR Text Extraction Layer runs as an independent Python FastAPI microservice (`ocr-service/`) communicating over HTTP `multipart/form-data` with the Spring Boot backend (`com.ordexa.ocr.*`). Python model inference never executes inside the JVM.

```text
React Frontend (OrderIntakePage.jsx -> ocrApi.js)
        │  JWT + Multipart Upload / Retry / Health
        ▼
Spring Boot Backend (OcrDocumentController)
        │  JWT & TenantContextHolder + File Validation + SHA-256 Dedup + Private Storage
        ▼
OcrProcessingService / OrdexaOcrProviderImpl (com.ordexa.ocr.*)
        │  HTTP multipart/form-data (HttpOcrClient, configurable timeouts & retries)
        ▼
Python OCR Microservice (ocr-service/app/main.py)
        ├── Non-Destructive Preprocessing (app/preprocessing.py)
        │     Magic-byte check, EXIF transpose, quality metrics, upscaling, bilateral denoise, CLAHE, sharpen
        └── Persistent OCR Engine (app/engine.py)
              Preloaded detection & recognition weights, bounded concurrency, reading-order sort
        ▼
Structured OCR Result (OcrResultDto -> ocr_documents JSONB -> WhatsApp Draft Review)
```

### Strict Separation of Responsibilities
- OCR extracts recognized text lines, bounding boxes, detection/recognition confidence scores, spatial alignment hints (`LEFT_ALIGNED_INCOMING`, `RIGHT_ALIGNED_OUTGOING`, `CENTER_SYSTEM`, `UNKNOWN`), visible clock hints, and image quality warnings.
- OCR **never** performs LLM intent classification (`ORDER_INTENT`, `CANCELLATION_INTENT`, etc.), **never** runs RTO scoring, and **never** automatically creates confirmed orders without merchant review and approval.

---

## 2. Model Selection & Measured Benchmarks

### Evaluated Architectures
1. **Selected Default (`mobile_v5`):** `PP-OCRv5_mobile_det` (`4.72 MB`) + `en_PP-OCRv5_mobile_rec` (`7.64 MB`, English/Hinglish) + `devanagari_PP-OCRv5_mobile_rec` (`7.71 MB`, Hindi Devanagari). Total footprint: **20.07 MB**.
2. **Evaluated Alternative (`server_v5`):** `PP-OCRv5_server_det` (`84.27 MB`). Measured **172,200 ms** on local CPU (`0.987` confidence) vs **6,767 ms** for `PP-OCRv5_mobile_det` (`0.9881` confidence) — **25.4x faster** with smaller memory footprint and equal/better accuracy on digital WhatsApp chat screenshots.
3. **Evaluated VLM Alternative (`vl_1_8`):** Full vision-language document parsers require multi-GB VRAM/weights and high per-image latency, and do not focus on lightweight per-bubble bounding boxes required for chat reconstruction.

### Measured Benchmark Results (Local CPU Execution, Windows x64)

| Benchmark Case | Resolution | Latency | Mean Confidence | Result |
|---|---|---|---|---|
| English WhatsApp Chat (`mobile_v5`, CPU) | `660x440` | `6,767 ms` | `0.9881` | PASS (all bubbles, PIN `411045`, mobile `9876543210`) |
| Hindi Devanagari Chat (`mobile_v5`, CPU) | `660x260` | `6,099 ms` | `0.9740` | PASS (Devanagari text + PIN `201301`) |
| Server Detector Comparison (`server_v5`, CPU) | `660x440` | `172,200 ms` | `0.9870` | PASS (too slow for synchronous CPU inference) |
| Full 8-Test Suite (`pytest`) | Mixed | `74.56 s` total | — | 8/8 PASSED (incl. 4-thread concurrency, low-res, blur) |

---

## 3. Python Microservice Setup & Dependencies

### Requirements (`ocr-service/requirements.txt`)
- Python `3.12+`
- `fastapi`, `uvicorn[standard]`, `python-multipart`, `pydantic`, `pydantic-settings`
- `pillow`, `opencv-python-headless`, `numpy`, `httpx`, `pytest`
- Core vision inference runtime (`paddlepaddle>=3.3.0`, `paddleocr>=3.8.0`)

### Local Installation
```powershell
cd ocr-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

### Pretrained Model Weight Download
Model weights are **never committed to Git** (ignored via `.gitignore`). Pre-download weights into `ORDEXA_OCR_MODEL_DIR` (`./models`):
```powershell
.\.venv\Scripts\python.exe scripts\download_models.py --langs en,hi
```

---

## 4. Environment Variables

### Python Microservice (`ORDEXA_OCR_*`)
| Variable | Default | Description |
|---|---|---|
| `ORDEXA_OCR_HOST` | `127.0.0.1` | Bind host (`0.0.0.0` in Docker) |
| `ORDEXA_OCR_PORT` | `8091` | HTTP port |
| `ORDEXA_OCR_MODEL_DIR` | `./models` | Directory where pretrained weights are cached |
| `ORDEXA_OCR_MODEL_PROFILE` | `mobile_v5` | `mobile_v5` (recommended CPU/GPU) or `server_v5` |
| `ORDEXA_OCR_DEFAULT_LANGUAGE` | `en` | `en` (English/Hinglish) or `hi` (Hindi Devanagari) |
| `ORDEXA_OCR_DEVICE_PREFERENCE` | `auto` | `auto`, `gpu`, or `cpu` |
| `ORDEXA_OCR_PREPROCESSING_ENABLED` | `true` | Enable non-destructive image quality & contrast pipeline |
| `ORDEXA_OCR_MAX_CONCURRENCY` | `2` | Bounded inference worker semaphore |
| `ORDEXA_OCR_MAX_FILE_BYTES` | `8388608` | Max upload size (8 MB) |
| `ORDEXA_OCR_REQUEST_TIMEOUT_SECONDS` | `30` | Inference concurrency wait timeout |

### Spring Boot Backend (`server/src/main/resources/application.yml`)
| Variable | Default | Description |
|---|---|---|
| `ORDEXA_OCR_ENABLED` | `true` | Enable OCR microservice integration |
| `ORDEXA_OCR_BASE_URL` | `http://127.0.0.1:8091` | Python OCR microservice base URL |
| `ORDEXA_OCR_CONNECT_TIMEOUT_SECONDS` | `5` | HTTP connect timeout |
| `ORDEXA_OCR_REQUEST_TIMEOUT_SECONDS` | `35` | HTTP read timeout per inference attempt |
| `ORDEXA_OCR_MAX_FILE_BYTES` | `8388608` | Max image upload size (8 MB) |
| `ORDEXA_OCR_ASYNC_THRESHOLD_BYTES` | `1572864` | Images `>= 1.5 MB` default to async processing |
| `ORDEXA_OCR_MAX_RETRIES` | `2` | Retries on transient `OCR_SERVICE_UNAVAILABLE` / `OCR_TIMEOUT` |
| `ORDEXA_OCR_FALLBACK_ON_UNAVAILABLE` | `true` | Graceful fallback marker on WhatsApp upload when OCR service is offline |

---

## 5. Local CPU / GPU Execution & Deployment

### Local CPU Execution (Default)
```powershell
cd ocr-service
$env:ORDEXA_OCR_DEVICE_PREFERENCE = "cpu"
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8091
```
*(Note: On Windows CPU runtime `3.3.1`, `enable_mkldnn=False` and `FLAGS_use_mkldnn=0` are automatically configured in `app/engine.py` to avoid PIR oneDNN attribute conversion errors.)*

### GPU Acceleration Setup
1. Install the CUDA-enabled wheel matching your host CUDA driver in `ocr-service/.venv` instead of the CPU-only wheel.
2. Set `ORDEXA_OCR_DEVICE_PREFERENCE=gpu` (or `auto`). `PersistentVisionOcrEngine` checks `is_compiled_with_cuda()` at startup and falls back cleanly to `cpu` if CUDA runtime support is absent.

### Docker Deployment
```bash
docker build -t ordexa-ocr-service ./ocr-service
docker run -d -p 8091:8091 -v ordexa_ocr_models:/app/models --name ordexa-ocr ordexa-ocr-service
```

---

## 6. Spring Boot Integration, Database & API Endpoints

### Database Migration (`V8__ocr_text_extraction_layer.sql`)
- Creates `ocr_documents` with merchant isolation (`merchant_id FK -> merchants`), optional `screenshot_id` & `conversation_id` links, SHA-256 deduplication (`uq_ocr_docs_merchant_sha`), private storage bucket/key references (no binary blobs in DB), `processing_status`, `model_version`, `detected_language`, `image_width`, `image_height`, `overall_confidence`, `requires_review`, `block_count`, `attempt_count`, `error_code`, `error_message`, and `ocr_result` / `extraction_metadata` JSONB columns.

### REST API Endpoints (`/api/v1/ocr`)
- `POST /api/v1/ocr/documents` (`OPERATOR`) — Upload PNG/JPG/JPEG/WEBP (`multipart/form-data`), validate magic bytes, deduplicate by `(merchant_id, sha256_checksum)`, store privately, and extract text (sync or `async=true`).
- `GET /api/v1/ocr/documents` (`VIEWER`) — Paginated list of merchant OCR documents.
- `GET /api/v1/ocr/documents/{documentId}` (`VIEWER`) — Document metadata, status, signed image URL, and result.
- `GET /api/v1/ocr/documents/{documentId}/result` (`VIEWER`) — Structured OCR output regions & bounding boxes.
- `POST /api/v1/ocr/documents/{documentId}/retry` (`OPERATOR`) — Retry extraction from private object storage.
- `GET /api/v1/ocr/documents/{documentId}/signed-content` (Expiring HMAC `sig`) — Private image byte stream (`Cache-Control: private, no-store`).
- `GET /api/v1/ocr/health` (`VIEWER`) — Live OCR microservice health & readiness probe.

---

## 7. Testing Instructions

```powershell
# 1. Python OCR Microservice tests (8 tests)
cd ocr-service
.\.venv\Scripts\python.exe -m pytest -v -s tests/test_ocr_service.py

# 2. Spring Boot backend tests (auth, intake, NBIE, OCR, customer intelligence)
cd ..\server
.\mvnw.cmd test -B

# 3. Frontend production build
cd ..
npm run build
```

---

## 8. Troubleshooting & Known Limitations
- **CPU Inference Latency (~6s/image):** CPU inference with `PP-OCRv5_mobile_det` takes ~6s per image on a laptop CPU; use CUDA GPU builds or `async=true` for large images (`>= 1.5 MB`) in production.
- **Mixed Devanagari + Latin in One Image:** Running with `language=hi` uses `devanagari_PP-OCRv5_mobile_rec` (supports Devanagari + digits/Latin punctuation); pure Hinglish (Romanized Hindi) achieves highest accuracy with `language=en`.
- **Legal Notices:** All third-party open-source license attributions are maintained in `ocr-service/THIRD_PARTY_LICENSES.md`.
