# ORDEXA — WhatsApp Screenshot Order Intake Pipeline

## 1. Design Goal

Enable WhatsApp/Instagram social-commerce sellers to upload multi-screenshot buyer chat threads, store them privately, extract structured fields through pluggable OCR/LLM interfaces, and review/edit an `OrderDraft` before promoting it to a canonical `Order`.

**Phase 2 Scope Note:** All non-AI infrastructure, storage security, conversation grouping, AI provider contracts, development stubs (`DEV_STUB_NON_AI`), and merchant draft review/approval workflows are complete. Live OCR and Gemini multimodal models plug into the 4 provider interfaces in Phase 3 without changing any database table, controller, or draft workflow.

---

## 2. Screenshot Validation & Private Storage

- **Allowed Formats:** `PNG`, `JPG`, `JPEG`, `WEBP` (verified via binary magic-byte inspection — `89 50 4E 47`, `FF D8 FF`, `RIFF....WEBP` — rejecting spoofed HTML/executable uploads).
- **Max File Size:** `ordexa.intake.max-screenshot-bytes` (default `8 MB` per screenshot, up to 15 screenshots per upload batch).
- **Duplicate Checksum Guard:** SHA-256 checksum (`uq_wa_screenshots_conv_sha`) skips duplicate images within the same conversation.
- **Zero Binary Data in PostgreSQL & Zero Public URLs:**
  - Files are written under `merchants/{merchantId}/whatsapp-screenshots/{conversationId}/...` via `IntakeObjectStorageService` (supports `PRIVATE_LOCAL` filesystem vault and private `SUPABASE` Storage bucket).
  - Screenshots are rendered in the Draft Review UI strictly through short-lived HMAC-SHA256 signed URLs (`GET /api/v1/intake/whatsapp/screenshots/{id}/signed-content?merchantId=...&expires=...&sig=...`, default 300s TTL, `Cache-Control: private, no-store`).

---

## 3. Processing & Draft Lifecycle State Machine

```text
UPLOADED ──► QUEUED ──► PROCESSING ──► EXTRACTION_PENDING ──► REVIEW_REQUIRED
                                                                   │
                                                  ┌────────────────┴────────────────┐
                                                  ▼                                 ▼
                                              APPROVED                          REJECTED
                                    (Promotes to Canonical Order,        (Closed without creating
                                     Customer Graph & RTO Engine)         any Canonical Order)
```

- **Strict Draft Rule:** Screenshot extraction **never** creates a confirmed `Order` directly and **never** runs `RtoRiskScoringService` on an unapproved draft.
- **Provenance Tracking:** Every field in `OrderDraft.fieldProvenance` records its origin (`DEV_STUB_PENDING_AI`, `UPLOAD_HINT`, `AI_EXTRACTED`, or `MERCHANT_CONFIRMED`), provider ID, confidence, and source screenshot UUID. When a merchant edits a field via `PATCH /api/v1/intake/whatsapp/drafts/{id}`, that field transitions to `MERCHANT_CONFIRMED` (`confidence: 1.0`).
