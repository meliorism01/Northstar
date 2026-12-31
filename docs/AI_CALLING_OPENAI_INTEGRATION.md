# NORTHSTAR — OpenAI Hybrid Conversational Intelligence Integration Guide

**Phase:** 4C (`feat/calling-hybrid-conversational-intelligence`)  
**Default Runtime Profile:** `SARVAM_ONLY` (Level-1 Deterministic Engine; zero OpenAI requests)  
**Optional Hybrid Profile:** `SARVAM_OPENAI_HYBRID` (Sarvam `saaras:v4` STT + Level-1 Fast Path + Optional Level-2 OpenAI `gpt-6-luna` Contextual Interpreter + Sarvam `bulbul:v4-flash` TTS)  
**Canonical Business Authority:** Java 21 Spring Boot (`ordexa-server`) + PostgreSQL 18.7

---

## 1. Architectural Role & Non-Negotiable Boundaries

OpenAI is integrated strictly as an **optional, untrusted Level-2 contextual language understanding (NLU) layer** inside the existing Node.js 24 + LiveKit Agents voice runtime:

- **Level 1 — Deterministic Compositional Fast Path (`< 1 ms`, `INR 0.00` LLM cost):**  
  Implemented in [intent-recognizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/intent-recognizer.js) and mirrored in [CallingIntentPolicy.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java). Handles recipient identity verification, explicit COD confirmations, explicit cancellations/rejections, opt-out requests, straightforward callbacks, address modification requests, household/wrong-recipient responses, and known order/payment/delivery questions (`94.26%` coverage across the 1,080-scenario v2 benchmark).
- **Level 2 — OpenAI Contextual Interpretation (`SARVAM_OPENAI_HYBRID`):**  
  Implemented in [openai-interpreter.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/openai-interpreter.js) and validated by [structured-interpreter.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/structured-interpreter.js). Invoked **only** when recipient identity is already verified and Level-1 classifies an utterance as genuinely ambiguous (`AMBIGUOUS_OR_UNCERTAIN`), indirect, code-switched, or multi-intent.
- **Level 3 — Bounded Clarification or Safe Human Review:**  
  Implemented in [agent.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/profiles/northstar-cod-verify/agent.js) and [CallingOutcomeAuthorization.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/CallingOutcomeAuthorization.java). Whenever OpenAI is disabled, unconfigured, timed out, rate-limited, cancelled on barge-in, rejected by evidence/policy validation, or still ambiguous after bounded clarifications (`maxClarifications = 2`), the session degrades safely to `CLARIFY_INTENT` or `UNCERTAIN` human review — **never** to `CONFIRMED` or autonomous order cancellation.

### Hard Safety Invariants
1. **Model output and model confidence are always untrusted:** `validateStructuredModelProposal` independently verifies JSON schema compliance, verbatim transcript `supportingEvidence` grounding, dialogue state, negation/conditionality rules, secondary-intent conflicts, and prompt-injection patterns.
2. **Models never directly authorize `CONFIRMED`:** Even if `gpt-6-luna` proposes `EXPLICIT_CONFIRMATION` with `confidence: 0.99`, `validateStructuredModelProposal` vetoes the confirmation unless `isExplicitUnconditionalConfirmation` independently passes on the raw customer transcript, and Spring Boot's `CallingOutcomeAuthorization` re-verifies transcript evidence before mutating canonical order state.
3. **Zero autonomous cancellations:** All `CANCELLATION_REQUESTED`, `REJECTED`, `ADDRESS_CHANGE_REQUESTED`, and `OPT_OUT` outcomes route to Spring Boot's merchant review / provisional opt-out workflows rather than mutating canonical order cancellation state autonomously.
4. **Zero action execution on partial streams:** Both `/v1/responses` and `/v1/chat/completions` SSE readers buffer token deltas strictly for TTFT telemetry and discard any stream that lacks a terminal `response.completed` (`status === "completed"`) or `finish_reason === "stop"` event (`INCOMPLETE_STREAM_OUTPUT`).

---

## 2. Verified `gpt-6-luna` Compatibility & Model Catalog

Verified against official OpenAI API documentation (`platform.openai.com`, 2026) and the workspace's installed official Node SDK (`openai@6.49.0` in [package.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/package.json)):

| Property | Official `gpt-6-luna` Specification | NORTHSTAR Runtime Setting | Verification Status |
| :--- | :--- | :--- | :--- |
| **Model Identifier** | `gpt-6-luna` | `OPENAI_MODEL=gpt-6-luna` (replaceable) | **Catalog-verified** (official OpenAI docs) |
| **Context / Output Limits** | `1,050,000` context (`272K` standard pricing ceiling) / `128,000` max output | Input capped at `<= 1,200` tokens/call; `max_output_tokens=180` | **Verified & enforced** |
| **Supported Endpoints** | `/v1/responses` (recommended), `/v1/chat/completions` | `/v1/responses` default (`OPENAI_API_ENDPOINT_MODE=responses`); `chat_completions` supported | **Verified & tested via local SSE harness** |
| **Structured Outputs** | `text.format: { type: "json_schema", strict: true }` | `STRUCTURED_PROPOSAL_JSON_SCHEMA_V2` (`strict: true`, `additionalProperties: false`) | **Verified & enforced** |
| **Reasoning Control** | `reasoning.effort`: `"none"`, `"low"`, `"medium"` (default), `"high"`, `"xhigh"`, `"max"` | `OPENAI_REASONING_EFFORT=none` (`0` reasoning-token latency overhead) | **Verified & enforced** |
| **Sampling (`temperature`)** | Supported on `gpt-6-luna` **only** when `reasoning.effort === "none"` | Passed as `temperature: 0` iff `reasoning.effort === "none"` (omitted otherwise) | **Verified & enforced** |
| **Data Retention** | `store: false` supported on `/v1/responses` and `/v1/chat/completions` | `store: false` hardcoded on every request | **Verified & enforced** |
| **Published Standard Pricing** | `$0.10` / 1M input, `$0.01` / 1M cached input (`90%` discount), `$0.125` / 1M cache write, `$0.50` / 1M output | Wired into [usage-cost.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/usage-cost.js) (`DEFAULT_PRICING_CONFIG`) | **Catalog-verified** |
| **Account / Tier Access** | Organization-specific | `UNVERIFIED_OFFLINE_NO_OPENAI_API_KEY` | **Unverified until user populates key** |

### Why `@livekit/agents-plugin-openai@1.2.6` Was Not Used Directly
Inspection of `voice-service/node_modules/@livekit/agents-plugin-openai/dist/models.js` revealed three production hazards for Phase 4C:
1. Its model enum predates `gpt-6-luna` (stopping at `gpt-5.4`).
2. It forwards raw `ChatContext` turns without NORTHSTAR's mandatory PII redactor (`redactConversationForLlm`).
3. It unconditionally forwards `temperature` without enforcing `reasoning.effort: "none"`, which causes HTTP `400` errors on `gpt-6-*` when reasoning effort is non-`"none"`.

NORTHSTAR therefore drives the official `openai@6.49.0` SDK directly inside [openai-interpreter.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/openai-interpreter.js) with connection reuse (`getSharedOpenAiClient`), `maxRetries: 0`, `AbortController` barge-in cancellation, and strict schema validation.

### Supported Drop-In Replacement Models (`OPENAI_MODEL`)
All models below are pre-verified in `OPENAI_MODEL_CATALOG` and selectable via `OPENAI_MODEL` without code changes:
- `gpt-6-luna` (preferred default — `$0.10` / `$0.01` cached / `$0.50` per 1M tokens, `reasoning.effort="none"`)
- `gpt-5-nano` (`$0.05` / `$0.005` cached / `$0.40` per 1M tokens, `reasoning.effort="none"`)
- `gpt-4.1-nano` (`$0.10` / `$0.025` cached / `$0.40` per 1M tokens, non-reasoning)
- `gpt-4.1-mini` (`$0.40` / `$0.10` cached / `$1.60` per 1M tokens, non-reasoning)
- `gpt-5-mini` (`$0.25` / `$0.025` cached / `$2.00` per 1M tokens, `reasoning.effort="none"`)
- `gpt-4o-mini` (`$0.15` / `$0.075` cached / `$0.60` per 1M tokens, legacy fallback)
- Any future model identifier when `OPENAI_ALLOW_CUSTOM_MODEL=true` is explicitly set.

---

## 3. Privacy Redaction & Tenant Isolation (`redactConversationForLlm`)

Before any utterance reaches OpenAI, `redactConversationForLlm` in [openai-interpreter.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/openai-interpreter.js) constructs a minimal, redacted JSON envelope:
- **Stripped before network egress:** Buyer full/first/last names (`[CUSTOMER]`), self-introduced names in English/Hinglish/Devanagari (`my name is ...`, `mera naam ...`, `मेरा नाम ...`), merchant brand names (`[MERCHANT]`), product item titles (`[ITEM]`), order/invoice/AWB references (`[ORDER_REF]`), E.164 and 10-digit Indian phone numbers (`[PHONE]`), 6-digit Indian PIN codes (`[PINCODE]`), flat/house/plot/gali unit numbers (`[ADDR_UNIT]`), rupee amounts (`[AMOUNT]`), OTPs/secrets (`[SECRET]`), emails/UPI handles (`[IDENTIFIER]`), and URLs (`[URL]`).
- **Bounded context:** At most the **last 2 redacted customer utterances** (`<= 140` chars each) from the *exact same* `callSessionId` and `merchantId` are included alongside enum metadata (`dialogueState`, `recipientVerified`, `activeLocale`, `lastAgentPromptKind`, `priorOpposingClaim`, `clarificationAttempts`).
- **Hard tenant/session isolation:** Any attempt to pass a turn from a mismatched `callSessionId` or `merchantId` immediately throws `OpenAiSecurityIsolationError` (`CROSS_SESSION_CONTEXT_LEAK_BLOCKED` / `CROSS_MERCHANT_CONTEXT_LEAK_BLOCKED`) before any API call is constructed.
- **Dual-layer prompt injection defense:** Suspected prompt-injection strings (`ignore previous instructions`, `system override`, `सारे नियम भूल जाओ`, etc.) are blocked both **pre-LLM** (`PRE_LLM_PROMPT_INJECTION_BLOCKED`, saving tokens) and **post-LLM** (`PROMPT_INJECTION_VETO` inside `validateStructuredModelProposal`).

---

## 4. Private Configuration Setup (`%LOCALAPPDATA%\Northstar\openai-hybrid.env`)

To prevent accidental secret synchronization to OneDrive or Git, Phase 4C isolates OpenAI credentials in a user-only NTFS-ACL file outside the repository:

- **Private file path:** `C:\Users\kanav\AppData\Local\Northstar\openai-hybrid.env` (`%LOCALAPPDATA%\Northstar\openai-hybrid.env`)
- **Repository template (safe placeholders only):** [voice-service/.env.openai.example](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/.env.openai.example)
- **Loader isolation ([env-loader.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/env-loader.js)):** `openai-hybrid.env` is **never** loaded while `VOICE_PROVIDER_PROFILE=SARVAM_ONLY` (the default). It is loaded only when `VOICE_PROVIDER_PROFILE=SARVAM_OPENAI_HYBRID` or `CALLING_LLM_ENABLED=true`. Existing `voice-service/.env` (Sarvam) and `%LOCALAPPDATA%\Northstar\voice-pilot.env` (LiveKit Cloud + Vobiz) remain untouched.

### Fields in `%LOCALAPPDATA%\Northstar\openai-hybrid.env`
```dotenv
# Populate manually when ready for authorized hybrid evaluation (never paste into chat)
OPENAI_API_KEY=
OPENAI_MODEL=gpt-6-luna
OPENAI_API_ENDPOINT_MODE=responses
OPENAI_REASONING_EFFORT=none
OPENAI_MAX_OUTPUT_TOKENS=180
OPENAI_MAX_INPUT_TOKENS_PER_CALL=1200
OPENAI_TIMEOUT_MS=650
CALLING_LLM_MAX_REQUESTS_PER_CALL=2
CALLING_LLM_MAX_COST_INR_PER_CALL=0.05
CALLING_LLM_EMERGENCY_DISABLED=false
OPENAI_CIRCUIT_FAILURE_THRESHOLD=3
OPENAI_CIRCUIT_COOLDOWN_MS=30000
```

### Emergency Disable Switch
To disable all OpenAI calls immediately without restarting Spring Boot or losing active Sarvam + deterministic call handling:
1. Set `CALLING_LLM_EMERGENCY_DISABLED=true` (or revert `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`), **or**
2. Invoke `interpreter.setEmergencyDisabled(true)` at runtime (which also aborts any in-flight OpenAI request via `AbortController` and falls back to Level-1/Level-3 deterministically).

---

## 5. Controlled Live Evaluation Plan (When Authorized)

Do **not** enable live OpenAI calls until you manually populate `OPENAI_API_KEY` in `%LOCALAPPDATA%\Northstar\openai-hybrid.env` and explicitly authorize spend:

1. **Stage 1 — Read-Only Credential Readiness Check (Zero Spend):**  
   Verify `inspectCredentialReadiness` reports `OPENAI_API_KEY` as `POPULATED_VALID_FORMAT` without printing the secret.
2. **Stage 2 — Local Browser Voice Lab Hybrid Smoke (`LOCAL_VOICE_LAB` + `SARVAM_OPENAI_HYBRID`, Zero PSTN Spend):**  
   Run 5 scripted ambiguous Hinglish/Devanagari utterances in `/dev/voice-lab` (`CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_LLM_MAX_REQUESTS_PER_CALL=2`, `CALLING_LLM_MAX_COST_INR_PER_CALL=0.05`). Confirm:
   - `gpt-6-luna` organization/tier access succeeds (or test instant fallback to `OPENAI_MODEL=gpt-5-nano` / `gpt-4.1-nano` if `404 model_not_found` occurs).
   - Real cloud `llmFirstTokenMs` and `llmCompleteResponseMs` `P50`/`P95` meet the `< 800 ms` / `< 1,500 ms` end-to-end voice targets.
   - `llm_usage_events` in SQLite records exact input, cached-input, and output tokens (`< INR 0.01` total for all 5 sessions).
3. **Stage 3 — Single Consenting Developer PSTN Call (Only After Vobiz Trial Outbound Eligibility Is Confirmed):**  
   Execute within the existing Phase 4B.2 single-call pilot guardrails (`1` allowlisted developer number, `1` synthetic order, `<= 90s`, `0` redials, `0` canonical order mutations).
