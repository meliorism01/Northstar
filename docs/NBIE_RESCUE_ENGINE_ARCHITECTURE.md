# ORDEXA — Phase 5 NBIE Intelligent RTO Rescue Engine Architecture

## 1. Core Design

NBIE separates **decisioning** from **risk scoring**:
- **RTO Engine** identifies, measures, and explains risk (`0–100`, `LOW`/`MEDIUM`/`HIGH`, reason codes).
- **NBIE** recommends proportionate uncertainty-resolving interventions (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `HUMAN_REVIEW`, `OPTIONAL_PARTIAL_ADVANCE`, `NO_INTERVENTION`) without ever approving/cancelling orders directly.

## 2. Rescue Workflows & Policy Boundaries

- **Existing NBIE Core (`com.ordexa.intervention.*`):** `InterventionInputAssembler`, `InterventionRuleEvaluator`, `InterventionFeasibilityService`, `InterventionRankingService`, `InterventionApprovalService`, `InterventionExecutionCoordinator`, `SandboxVoiceInterventionAdapter`, `InternalHumanReviewAdapter`.
- **Multi-Language WhatsApp Rescue (`WhatsAppRescueService`):** Supports `COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, and `PREPAID_CONVERSION` templates in English (`en`), Hindi (`hi`), and Hinglish (`hinglish`). Enforces `InterventionCustomerConsent` (`GRANTED` required), `CustomerCallingPreference` DND opt-outs, and idempotency keys in sandbox mode (`sandbox_mode = true`).
- **Closed-Loop Outcome Tracking (`RescueAnalyticsService`):** Links interventions to customer responses and final courier delivery outcomes (`CONFIRMED_INTERVENTION_ASSISTED_DELIVERY`, `INTERVENTION_ASSOCIATED_DELIVERY`, `RTO_OCCURRED`), explicitly disclaiming that causal ROI requires a holdout comparison group.

## 3. REST APIs (`/api/v1/nbie/**` & `/api/v1/interventions/**`)

- `POST /api/v1/nbie/orders/{orderId}/recommend`
- `GET /api/v1/nbie/orders/{orderId}/recommendations`
- `GET /api/v1/nbie/interventions`
- `POST /api/v1/nbie/interventions/{id}/approve|reject|execute|cancel`
- `POST /api/v1/nbie/whatsapp/send` & `POST /api/v1/nbie/whatsapp/{messageId}/respond`
- `POST /api/v1/nbie/outcomes/{orderId}`
- `GET /api/v1/nbie/analytics`
- `GET/PUT /api/v1/nbie/policies`
