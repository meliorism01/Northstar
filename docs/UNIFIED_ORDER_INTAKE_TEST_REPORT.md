# ORDEXA — Unified Order Intake Test Report

## 1. Summary

All Unified Order Intake channels (Manual, CSV, Shopify/WooCommerce adapters, WhatsApp Screenshot OCR, Qwen3-VL AI Intelligence, and Phase 2 Canonical Data Validation) share the single canonical pipeline (`OrderNormalizationService` → `OrderValidationEngine` / `CanonicalValidationOrchestrator` → `CanonicalOrderIngestionService` → `CustomerIntelligenceService` → `RtoRiskScoringService`).

## 2. Verified Capabilities

- **Backend (`mvnw.cmd test -B`):** `86` tests run, `0` failures, `0` errors (`1` Testcontainers test skipped because Docker is unavailable on host).
- **Canonical Draft Validation & Provenance (`CanonicalValidationEngineIntegrationTest`):** `2 / 2` passed — validates customer, address, product, payment, duplicate warnings, field corrections, clarification requests, correction history, cross-merchant isolation, and canonical order promotion.
- **Frontend (`npm run build`):** `vite build` passed in `30.21 s`.

## 3. Environment Notes

- H2 PostgreSQL-compatibility mode is used in automated `test` profile runs; live Supabase PostgreSQL `V10__canonical_data_validation.sql` migration execution should be verified when the Spring Boot server connects to Supabase.
