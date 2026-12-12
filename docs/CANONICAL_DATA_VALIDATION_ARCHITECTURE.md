# ORDEXA — Phase 2 Canonical Data Validation Architecture

## 1. Purpose & Design Principles

The **Canonical Data Validation Engine** transforms heterogeneous order intake payloads (WhatsApp Screenshot OCR + Qwen3-VL extraction, Manual Entry, CSV Imports, Shopify, WooCommerce, and future marketplaces) into consistent, auditable canonical customer and order records.

### Non-Negotiable Safety Boundaries
1. **Independent of Qwen:** Deterministic validation never trusts raw AI output to create or mutate canonical `Customer` or `Order` records.
2. **Separated Statuses:** Syntactic validity (`DETERMINISTICALLY_VALIDATED`), external verification (`EXTERNALLY_VERIFIED`), and human confirmation (`MERCHANT_APPROVED`) remain strictly distinct.
3. **No Silent Coercion:** Unknown payment modes stay `UNKNOWN`; missing fields remain `MISSING`/`NEEDS_REVIEW`; negative/zero prices are never silently altered.
4. **RTO & NBIE Protection:** Only merchant-approved canonical orders enter Customer Intelligence and the Four-Pillar RTO Risk Engine.

---

## 2. Backend Validation Modules (`com.ordexa.intake.validation.*`)

| Component | Responsibility |
|---|---|
| `CanonicalValidationOrchestrator` | Coordinates all 7 domain validators, computes `completenessScore` (0–100), classifies `VALID` / `INVALID` / `NEEDS_REVIEW` / `INCOMPLETE`, and persists `CanonicalValidationRecord` |
| `CustomerValidationService` | Validates merchant ownership, customer name, Indian 10-digit / E.164 phone syntax, email format, and existing merchant customer matches |
| `AddressValidationService` | Validates line 1, city, state, landmark, and 6-digit Indian PIN code (`^[1-9][0-9]{5}$`); delegates external deliverability checks to `PincodeLookupProvider` (`NoOpPincodeLookupProvider` by default) |
| `ProductValidationService` | Validates line items, quantities (`> 0`), non-negative unit prices, and supports free-text social-commerce products without requiring a formal SKU |
| `OrderValidationService` | Validates source metadata, ISO currency, non-negative shipping/discount/total amounts |
| `PaymentValidationService` | Strictly separates `paymentMode`, `paymentPreference`, `paymentStatus`, and settlement confirmation; flags `COD` + `PAID` conflicts |
| `DuplicateDetectionService` | Strong deterministic deduplication via `OrderDeduplicationService`; weak similarity warnings (`RECENT_SIMILAR_ORDER`: same phone + total within 24h) without auto-merging |
| `CrossFieldConsistencyService` | Verifies `items + shipping + tax - discount` vs `totalAmount`, and PIN-to-state consistency when an external `PincodeLookupProvider` is configured |
| `DraftCanonicalValidationService` | Bridges `OrderDraft` lifecycle (`validateDraft`, `getLatestValidation`, `correctFields`, `requestClarification`, `approveDraftWithHistory`, `rejectDraftWithHistory`, `getHistory`) |

---

## 3. Database Schema (`V10__canonical_data_validation.sql`)

- **`canonical_validation_records`**: `id`, `merchant_id`, `entity_type`, `entity_id`, `source_type`, `overall_status` (`VALID`, `INVALID`, `NEEDS_REVIEW`, `INCOMPLETE`), `completeness_score`, `requires_merchant_review`, `errors_json`, `warnings_json`, `field_results_json`, `duplicate_warnings_json`, `validated_at`, `created_at`.
- **`draft_field_correction_history`**: `id`, `merchant_id`, `draft_id`, `field_path`, `previous_value`, `new_value`, `action_type` (`CORRECTION`, `APPROVAL`, `REJECTION`, `CLARIFICATION_REQUEST`, `VALIDATION`), `actor_user_id`, `reason`, `created_at`.

---

## 4. REST API Endpoints (`OrderIntakeController`)

- `POST /api/v1/intake/drafts/{draftId}/validate` (`OPERATOR`)
- `GET /api/v1/intake/drafts/{draftId}/validation` (`VIEWER`)
- `PATCH /api/v1/intake/drafts/{draftId}/fields` (`OPERATOR`)
- `POST /api/v1/intake/drafts/{draftId}/approve` (`OPERATOR`)
- `POST /api/v1/intake/drafts/{draftId}/reject` (`OPERATOR`)
- `POST /api/v1/intake/drafts/{draftId}/clarification` (`OPERATOR`)
- `GET /api/v1/intake/drafts/{draftId}/history` (`VIEWER`)

---

## 5. Frontend Integration (`OrderIntakePage.jsx` + `intakeApi.js`)

Displays overall validation status badge and completeness %, duplicate warnings, per-field provenance cards (`value`, `normalizedValue`, `source`, `confidence`, `verificationState`, `note`), `Validate Draft` trigger, `Request Clarification` action, `Save & Validate Edits` with audit history, and `Approve & Create Order`.
