# ORDEXA — NBIE Intervention Test Report

## 1. Scenarios Tested (`Phase4And5RtoNbieIntegrationTest`)

1. **High-Ticket COD + Short Address:** Assessed `HIGH` risk (`RTO_ENGINE_V2`), persisted assessment history, generated NBIE recommendation, approved action, sent Hinglish WhatsApp rescue (`sandboxMode=true`), recorded customer confirmation.
2. **Courier Webhook Normalization & Idempotency:** Verified `DELIVERED` normalization, `duplicate=false` on first ingestion, `duplicate=true` on replay, and PIN sample threshold (`INSUFFICIENT_DATA` below `minHistoricalSampleSize`).
3. **Closed-Loop Attribution:** Verified `POST /api/v1/nbie/outcomes/{orderId}` transitions attribution to `CONFIRMED_INTERVENTION_ASSISTED_DELIVERY` and updates `/api/v1/nbie/analytics`.
4. **Tenant Isolation:** Verified Merchant B receives `404` when querying Merchant A's order risk assessments.
