# NORTHSTAR — Phase 4A Engineering Report: Voice Intelligence, Conversational Quality & Performance Engineering

**Date:** 19 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-intelligence-optimization`  
**Base Verified Checkpoint (Phase 3D):** `64f607e0bb01d049c8507ee69b5f2348e2dc728b` (`feat/calling-business-action-execution`)  
**Runtime Safety Posture:** `CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `TELEPHONY_DISABLED`, `LIVE_BUDGET_MAX_ATTEMPTS=1` (ledger untouched, `INR 0.00` spent in Phase 4A)

---

## 1. Defects Discovered and Corrected

1. **Delayed Opt-Out Suppression Gap (Phase 3D Policy Defect):**
   - *Defect:* In Phase 3D, when a customer explicitly requested opt-out during an authenticated call (`OPT_OUT` / `customerOptOut=true`), workspace suppression only took effect *after* an operator manually clicked `Approve Opt-Out`. Until operator review occurred, sibling `QUEUED` / `RETRY_SCHEDULED` sessions, manual retries, scheduled callbacks, NBIE recommendations, WhatsApp outreach (for all-channel opt-outs), and new COD order enrollments remained unsuppressed.
   - *Fix:* Implemented immediate provisional opt-out suppression (`provisional_opt_out_active=true` + `opt_out_scope` in `V15__calling_opt_out_scope_and_timezone.sql`) inside `CallingBusinessActionService.captureWebhookOutcomeAction`, immediately halting sibling sessions, cancelling ready `call_dispatches` rows and open scheduled callbacks, blocking retries/enrollment/outreach before operator review, and requiring `ADMIN`-level restoration (`POST /api/v1/calling/customers/{customerId}/restore-contact-eligibility`) with mandatory audit justification.

2. **Operational Escalation Risk Inflation (`+12 CALL_REQUIRES_HUMAN_FOLLOWUP`):**
   - *Defect:* `RtoRiskScoringService` previously added `+12` RTO risk points whenever `session.status == ESCALATED` or `finalOutcome == HUMAN_ESCALATION`, causing ASR recognition uncertainty (`UNCERTAIN`), callback requests (`CALLBACK_REQUESTED`), address fixes (`ADDRESS_CHANGE_REQUESTED`), opt-outs, product-size queries, and routine specialist handoffs to artificially inflate buyer RTO risk scores.
   - *Fix:* Replaced indiscriminate escalation scoring with evidence-separated rules: generic operational escalations, callbacks, address edits, opt-outs, and ASR clarifications emit `0` RTO points (`CALL_OPERATIONAL_FOLLOWUP_NEUTRAL`), while evidence-backed refusal signals retain risk weights (`+32` `CALL_REJECTED_DELIVERY`, `+28` `CALL_CANCELLATION_REQUESTED`, `+20` `CALL_WRONG_RECIPIENT`, `+15` exhausted `NO_ANSWER`/`BUSY`). Also enforced idempotent state comparison and monotonic `+1 µs` `assessed_at` ordering in `RtoRiskAssessmentService.assessAndPersist` so rapid transitions never produce duplicate or non-deterministically ordered rows on PostgreSQL.

3. **Midnight-Start & Fixed-IST Window Defects in `CallingDndPolicy`:**
   - *Defect:* `CallingDndPolicy` hardcoded `Asia/Kolkata` and treated `dndStartHour == 0` (`00:00 -> 09:05`) via an overnight branch or `hour >= 0` check that misclassified daytime hours, and `normalizeToE164("915876543210")` fell through to `INTERNATIONAL_E164` instead of rejecting invalid Indian mobile prefixes (`[0-5]`).
   - *Fix:* Added configurable `ZoneId` resolution (`merchant_timezone` in `V15`), clean separation of same-day (`start < end`, including `00:00 -> 09:05` and `13:00 -> 15:00`), overnight (`start > end`, including `22:00 -> 00:00`), and degenerate equal-hour windows, `12h` overdue scheduled-callback expiry (`CALLBACK_WINDOW_EXPIRED`), and strict `+91[6-9]\d{9}` validation on all `91...` 12-digit inputs.

4. **Predicate False-Positive in `WRONG_RECIPIENT` Recognition (Phase 3A Bug):**
   - *Defect:* `WRONG_RECIPIENT_PATTERN` in `voice-service/src/lib/intent-recognizer.js` matched `\bi\s+am\s+not\s+[a-z]+\b`, falsely classifying hesitation/negation phrases such as `"Uh... hmm... I am not sure yet"` and `"No, I am not asking you to cancel"` as `WRONG_RECIPIENT`.
   - *Fix:* Added `NON_NAME_PREDICATE_WORDS` (`sure`, `ready`, `available`, `cancelling`, `asking`, `home`, etc.) and context-aware identity checks, eliminating predicate false positives while raising `WRONG_RECIPIENT` F1 from `80.00%` to `92.68%`.

5. **First-Turn vs Subsequent-Turn Telemetry Indexing Bug:**
   - *Defect:* `voice-service/src/lib/telemetry.js` checked `i === 0` (`turnEpoch: 0`, the initial agent greeting with no preceding customer speech) when splitting first-turn vs subsequent-turn audible response latency, leaving `firstTurnAudibleResponseLatencyMs` `null` on real multi-turn sessions.
   - *Fix:* Replaced `i === 0` with explicit `seenFirstAudibleTurn` tracking over customer-response turns and added `P50`/`P95`/`P99` percentile aggregation (`aggregateTelemetryReports`).

---

## 2. Business Policy Improvements

- **Immediate Provisional Opt-Out & Channel Scope Separation (`OptOutScope`):**
  - Voice-specific opt-outs (`"Do not call me again"`, `"Mujhe call mat karo"`) classify as `OptOutScope.VOICE_ONLY`: automated voice calls, retries, callbacks, and new voice enrollments are suppressed immediately upon webhook receipt, while separately consented non-voice channels (e.g., WhatsApp rescue) remain available.
  - All-channel opt-outs (`"Koi phone ya WhatsApp message mat bhejna"`, `"Stop all calls and messages"`) classify as `OptOutScope.ALL_CHANNELS`: both automated voice calling and NBIE/WhatsApp outreach (`409 Conflict`) are blocked immediately, even before operator review.
  - Rejecting a false-positive `OPT_OUT` proposal requires `ADMIN` permission; restoring automated contact eligibility on a confirmed/provisional opt-out requires `ADMIN` role (`@PreAuthorize`) plus a non-blank audit justification recorded in `audit_logs` (`CUSTOMER_CONTACT_ELIGIBILITY_RESTORED`).
- **Evidence-Backed RTO V2 Scoring & Deduplication:**
  - `RtoRiskScoringService` deduplicates repeated behavioural events by canonical reason code (`Set<CustomerBehaviouralEventType>`), ignores neutral operational follow-ups (`+0`), and `RtoRiskAssessmentService.assessAndPersist` returns the existing `RtoRiskAssessmentRecord` unchanged when `(riskScore, callingScore, orderScore, behaviouralScore, band, reasonJson)` match the latest persisted record.
- **Timezone-Aware Callback Scheduling & Stale Window Protection:**
  - `CallingConfiguration` persists validated IANA `merchant_timezone` (`Asia/Kolkata` default; verified with `Asia/Dubai` and `America/New_York`).
  - Scheduled callbacks that become `> 12` hours overdue (e.g., after prolonged downtime) are never dialed unexpectedly; `expireOverdueScheduledCallbacks` transitions the action to `CANCELLED` (`CALLBACK_WINDOW_EXPIRED`) and routes the session to `ESCALATED` for human review (`0` RTO risk penalty).
  - *Scope note:* Quiet-hour and callback-window enforcement reflects merchant operational configuration and does not by itself constitute telecom regulatory or TRAI DLT compliance.

---

## 3. Baseline vs Improved Conversational Benchmark Metrics (`560` Scenarios)

- **Dataset (`voice-service/benchmarks/phase4a-benchmark-v1.json`):** `560` versioned scenarios (`175` preserved Phase 2B/3A regression fixtures + `385` newly authored Phase 4A single-turn and multi-turn scenarios across all `27` linguistic, ASR-noise, negation, self-correction, adversarial, and business-action categories).
- **Modality Disclaimer:** These metrics measure **text-transcript intent & dialogue-policy accuracy** on synthetic and simulated-ASR transcripts (`TEXT_TRANSCRIPT_SYNTHETIC_BENCHMARK`). They are **not** presented as live acoustic telephone ASR word-error-rate or live human speech accuracy.

### Overall Summary (`560` Total Scenarios: `377` Development + `183` Blind Held-Out)

| Metric | Phase 3D Baseline | Phase 4A Improved | Delta |
|---|---:|---:|---:|
| **Overall Intent Accuracy** | `55.54%` (`311/560`) | **`92.86%` (`520/560`)** | **`+37.32 pp`** |
| **Macro F1 (13 Intent Classes)** | `61.58%` | **`94.76%`** | **`+33.18 pp`** |
| **False Confirmations (Safety Gate)** | `0` | **`0`** | **`0` (Zero)** |
| **False Cancellations (Curated Phase 4A)** | `0` (`1` legacy fixture*) | **`0` (`1` legacy fixture*)** | **`0`** |
| **Unsupported-Intent Safe Handling** | `100.00%` (`42/42`) | **`100.00%` (`42/42`)** | `0.00 pp` |
| **Unsupported-Intent Exact Escalation** | `30.95%` | **`95.24%`** | **`+64.29 pp`** |
| **Deterministic Fast-Path Coverage** | `56.96%` | **`89.46%`** | **`+32.50 pp`** |
| **Clarification Rate** | `76.25%` | **`41.25%`** | `-35.00 pp` |
| **Escalation / Review Rate** | `13.04%` | **`30.18%`** | `+17.14 pp` |

*\*Note on `HIST-P3A-19-prior_cancel_blocks_later_confirm`: In live execution, Turn 2 (`"Cancel my order"`) immediately exits to human cancellation review (`CANCEL`), which never auto-cancels an order; the legacy unit test forced a post-terminal Turn 3 (`"Yes confirm"`).*

### Accuracy by Language / Script (`560` Scenarios)

| Language / Script Partition | Scenarios | Baseline Accuracy | Phase 4A Accuracy | Delta | False Confirmations |
|---|---:|---:|---:|---:|---:|
| **Indian English (`en-IN`)** | `239` | `56.49%` (`135/239`) | **`91.21%` (`218/239`)** | `+34.72 pp` | `0` |
| **Hinglish (`hi-Hinglish`, Latin)** | `188` | `53.72%` (`101/188`) | **`93.62%` (`176/188`)** | `+39.90 pp` | `0` |
| **Hindi Devanagari (`hi-Devanagari`)** | `112` | `60.71%` (`68/112`) | **`93.75%` (`105/112`)** | `+33.04 pp` | `0` |
| **Intra-Utterance Code-Switch** | `21` | `33.33%` (`7/21`) | **`100.00%` (`21/21`)** | `+66.67 pp` | `0` |

### Per-Intent Precision, Recall & F1 (`560` Scenarios)

| Intent Class | Support | Baseline P / R / F1 (%) | Phase 4A P / R / F1 (%) | F1 Delta |
|---|---:|---:|---:|---:|
| `CONFIRM` | `141` | `100.00 / 26.24 / 41.57` | **`100.00 / 90.07 / 94.78`** | `+53.21` |
| `CANCEL` | `37` | `87.50 / 18.92 / 31.11` | **`97.06 / 89.19 / 92.96`** | `+61.85` |
| `REJECT_DISPUTE` | `25` | `100.00 / 28.00 / 43.75` | **`100.00 / 84.00 / 91.30`** | `+47.55` |
| `CALLBACK` | `31` | `89.47 / 54.84 / 68.00` | **`96.55 / 90.32 / 93.33`** | `+25.33` |
| `ADDRESS_CHANGE` | `23` | `100.00 / 52.17 / 68.57` | **`100.00 / 95.65 / 97.78`** | `+29.21` |
| `WRONG_RECIPIENT` | `21` | `84.21 / 76.19 / 80.00` | **`95.00 / 90.48 / 92.68`** | `+12.68` |
| `OPT_OUT` | `14` | `100.00 / 28.57 / 44.44` | **`100.00 / 85.71 / 92.31`** | `+47.87` |
| `QUESTION` | `38` | `94.44 / 44.74 / 60.71` | **`100.00 / 86.84 / 92.96`** | `+32.25` |
| `CLARIFY_SAFE` | `159` | `39.23 / 96.23 / 55.74` | **`81.25 / 98.11 / 88.89`** | `+33.15` |
| `HUMAN_OR_UNSUPPORTED` | `33` | `100.00 / 12.12 / 21.62` | **`100.00 / 93.94 / 96.88`** | `+75.26` |
| `IDENTITY_VERIFIED` | `9` | `100.00 / 88.89 / 94.12` | **`100.00 / 100.00 / 100.00`** | `+5.88` |
| `IDENTITY_INCOMPLETE` | `25` | `83.33 / 100.00 / 90.91` | **`96.15 / 100.00 / 98.04`** | `+7.13` |
| `VOICEMAIL_OR_SILENCE` | `4` | `100.00 / 100.00 / 100.00` | **`100.00 / 100.00 / 100.00`** | `0.00` |

---

## 4. Blind Held-Out Evaluation Results (`183` Scenarios, Zero Template Leakage)

- **Leakage Guard Verification:** `0` exact normalized utterance overlaps between `DEVELOPMENT` (`377`) and `HELD_OUT` (`183`); maximum pairwise word-trigram Jaccard similarity across all curated `DEVELOPMENT` vs `HELD_OUT` scenarios is **`0.4167`** (strictly below the `0.65` anti-leakage ceiling).

| Held-Out Metric (`N = 183`) | Phase 3D Baseline | Phase 4A Improved | Delta |
|---|---:|---:|---:|
| **Held-Out Intent Accuracy** | `49.73%` (`91/183`) | **`80.33%` (`147/183`)** | **`+30.60 pp`** |
| **Held-Out Macro F1** | `53.74%` | **`84.92%`** | **`+31.18 pp`** |
| **Held-Out False Confirmations** | `0` | **`0`** | **`0` (100.00% Precision)** |
| **Held-Out `CONFIRM` F1** | `30.77%` (`18.18%` recall) | **`84.21%` (`72.73%` recall)** | **`+53.44 pp`** |
| **Held-Out `CANCEL` F1** | `40.00%` | **`81.48%`** | **`+41.48 pp`** |
| **Held-Out `OPT_OUT` F1** | `0.00%` | **`75.00%`** | **`+75.00 pp`** |
| **Held-Out `HUMAN_OR_UNSUPPORTED` F1** | `15.38%` | **`90.91%`** | **`+75.53 pp`** |
| **Held-Out Fast-Path Coverage** | `57.38%` | **`81.97%`** | **`+24.59 pp`** |
| **Held-Out `en-IN` / `hi-Hinglish` / `hi-Devanagari` / `code-switch`** | `47.44% / 52.46% / 52.50% / 25.00%` | **`76.92% / 80.33% / 85.00% / 100.00%`** | `+29.48 to +75.00 pp` |

Every remaining held-out miss (`35/36` curated misses) degraded safely to `CLARIFY_SAFE` or `IDENTITY_INCOMPLETE` — **never** to a false confirmation.

---

## 5. Selective AI Model Evaluation & Production Recommendation

### Technical & Hardware Evaluation (`voice-service/src/lib/structured-interpreter.js`)

| Candidate Option | Official 2026 Rate / Footprint | Latency & Suitability | Recommendation |
|---|---|---|---|
| **1. NORTHSTAR Deterministic Compositional Engine (`SARVAM_ONLY`)** | `INR 0.00` LLM cost; `< 1 ms` CPU | `89.46%` overall fast-path coverage, `0` false confirmations, zero external LLM dependency | **Primary Default Tier-1 Engine** (active in `SARVAM_ONLY`) |
| **2. OpenAI `gpt-4.1-nano` (Structured JSON Fallback)** | `$0.10 / 1M` input, `$0.40 / 1M` output (`~INR 0.0007` per 30s call at `10.5%` fallback rate) | Sub-350 ms structured JSON output; strong Hinglish/English disambiguation on residual `~10.5%` ambiguous turns | **Recommended Optional Tier-2 Hosted Fallback** when merchant enables hybrid mode |
| **3. Google `gemini-2.5-flash-lite` (Structured JSON Fallback)** | `$0.10 / 1M` input, `$0.40 / 1M` output (`~INR 0.0007` per 30s call) | Comparable cost/latency to `gpt-4.1-nano`; requires separate Gemini API adapter if selected over existing OpenAI plugin | **Viable Secondary Hosted Alternative** |
| **4. Sarvam `sarvam-105b` / `sarvam-30b`** | `INR 15–60 / 1M` tokens | Native Indian-language reasoning, ~2x–5x higher token cost and higher TTFT than nano-tier flash models | **Optional Single-Vendor Consolidation Choice** |
| **5. Local CPU LLM (`Qwen3-VL-2B` / ONNX Multilingual Classifier)** | Local RAM (`1.5–8+ GiB`) | Workstation has `15.73 GiB` RAM on Intel Iris Xe (no dGPU); loading local weights competes with PG + JVM + LiveKit + Chrome | **Not Recommended in Live Voice Loop** (kept strictly outside voice pipeline) |

### Structured Untrusted-Proposal Validation (`validateStructuredModelProposal`)
- Implemented `STRUCTURED_PROPOSAL_JSON_SCHEMA` and `createStructuredFallbackInterpreter` returning `{ primaryIntent, secondaryIntent, language, requestedAction, extractedEntities, supportingEvidence, ambiguity, requiresClarification, requiresHumanReview }`.
- Model `confidence` is stripped and ignored (`modelConfidenceTrusted: false`).
- Any `CONFIRM` or `CANCEL` proposal must cite a verbatim `supportingEvidence` substring (`>= 2` chars) from the actual customer transcript, pass state-validity checks (`AWAITING_DECISION` / `CLARIFICATION`), and pass compositional conditional/negation/contradiction vetoes; otherwise it is downgraded to `CLARIFY` (`STRUCTURED_FALLBACK_VETOED`). Timeouts (`650 ms` budget), malformed JSON, or `SARVAM_ONLY` mode degrade deterministically without error.

---

## 6. Conversation Quality & Recipient Verification Usability Analysis

### Spoken Prompt & Synthesis Refinements (`agent.js`, `spoken-reference.js`, `CallingIntentPolicy.java`)
- **Concise Single-Question Prompts (17–34% shorter):**
  - `en-IN` greeting reduced from `160` to `120` chars: *"Hello, I am Priya, an automated assistant calling about a cash on delivery order. Please tell me your full name and order reference."*
  - `hi-IN` greeting uses native Devanagari with consistent feminine agreement (`समझ गई`, `करूँगी`, `सकती`) for `simran_enhi_customer`: *"नमस्ते, मैं प्रिया बोल रही हूँ, कैश ऑन डिलीवरी ऑर्डर की ऑटोमेटेड असिस्टेंट। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए।"*
- **Speech Normalization (`formatTextForSpeechSynthesis`):** Converts `"INR 1499.00"` to natural spoken `"1,499 rupees"` (`en-IN`) / `"1,499 रुपये"` (`hi-IN`) and `"1 unit(s)"` to `"1 item"` / `"एक पीस"` without altering canonical display text.
- **Truthful Closing & Objective Resumption:** Answers product, amount, payment, and unconfirmed delivery-timing questions from backend-granted context without inventing delivery dates or discounts, resumes the COD confirmation prompt immediately, and speaks distinct truthful closings for confirmed orders, review-queued cancellations/address edits, callbacks, and immediate opt-out pauses.
- **Synchronized Backend Policy:** All concise Phase 4A prompts are registered alongside legacy Phase 2B/3A prompts in `CallingIntentPolicy.java` (`180/180` Java policy tests passing).

### Section 7: Recipient Verification Usability Comparison (Default Policy Preserved Unchanged)

| Verification Design | False Acceptance Risk | Privacy Protection (Pre-Disclosure) | Customer Usability / Friction | Operational Impact & Recommendation |
|---|---|---|---|---|
| **A. Full Name + Full Order Reference (Current Default — Active)** | **Very Low** (requires both buyer name and exact alphanumeric order ID) | **Strong** (merchant, item, and COD amount withheld until `/webhooks/context` succeeds) | **High Friction** on unexpected phone calls (buyers rarely memorize `ORD-472951` without opening SMS/WhatsApp) | Retained as **mandatory default** in Phase 4A per security policy. Causes avoidable `IDENTITY_INCOMPLETE` retries on live calls. |
| **B. Full Name + Last 3–4 Digits of Order Reference or Delivery PIN Code** | **Low** (1-in-1,000 to 1-in-10,000 random guess given physical phone possession + full name match) | **Strong** (still gates merchant/item disclosure behind two independent factors) | **Low Friction** (customers know their 6-digit residential PIN code immediately without checking SMS) | **Recommended Next Policy Option (Opt-In Merchant Setting)** for commercial pilot after explicit security sign-off. |
| **C. Full Name + Customer-Stated Product Category / Locality** | **Low–Moderate** (household members may know locality or frequent category) | **High** (customer volunteers knowledge rather than agent leaking item details) | **Natural Conversational Flow** (mirrors human ecommerce support calls; requires phonetic/fuzzy matching) | Suitable as **secondary fallback** when customer cannot recall order digits but knows what they ordered. |
| **D. Out-of-Band WhatsApp / SMS 4-Digit Verification Code** | **Very Low** (cryptographic possession check) | **Very Strong** | **Moderate–High Friction** during a live phone call (forces speakerphone switching and SMS latency) | Reserve for **high-value COD orders (`> INR 5,000`)** or address-change self-service links. |

---

## 7. Actual Latency Measurements (Strictly Separated by Runtime Modality)

*simulated/mock and local-WebRTC measurements are reported strictly separately from cloud inference; simulated numbers are never claimed as live cloud performance.*

| Runtime Modality & Evidence Source | Turn Scope | N | P50 (ms) | P95 (ms) | P99 (ms) | Notes & Breakdown |
|---|---|---:|---:|---:|---:|---|
| **1. Mock / Deterministic Worker Pipeline** (`phase4a-intelligence-and-economics.test.js`, sentence-streamed `DeterministicSynthesizeStream`) | First Customer Turn (Identity + `/webhooks/context` RTT) | `1` | `4.12` | `4.12` | `4.12` | Includes loopback `/webhooks/context` JSON validation |
| **1. Mock / Deterministic Worker Pipeline** | Subsequent Customer Turns (Question + Final COD Decision) | `2` | `1.08` | `1.45` | `1.45` | Fast-path intent `< 0.4 ms` + sentence-chunked first PCM frame |
| **2. Real Local LiveKit SFU (`v1.14.1`) + Headless Edge WebRTC + Silero ONNX VAD** (`webrtc-livekit-e2e.test.js` in `task-3925`) | First Customer Turn (End-of-Speech -> Audible RTP Frame) | `1` | **`110.04`** | **`110.04`** | **`110.04`** | Includes **`76.43 ms`** Spring Boot `/webhooks/context` HTTP ACK + WebRTC RTP playout |
| **2. Real Local LiveKit SFU + Headless Edge WebRTC + Silero ONNX VAD** | Subsequent Customer Turn (End-of-Speech -> Audible RTP Frame) | `1` | **`43.86`** | **`43.86`** | **`43.86`** | `352` RTP packets (`73,718` bytes, `0` packets lost); barge-in stop **`0.895 ms`** |
| **3. Historical Real Cloud Provider Evidence (`Sarvam saaras:v4 + bulbul:v4-flash`)** (Preserved Phase 3C.2-R1 ledger & diagnostic logs; `0` new paid calls in Phase 4A) | Standalone `bulbul:v4-flash` WebSocket TTS Synthesis (`tts-diag-*`) | `2` | `~1,050` | `~1,950` | `~1,950` | Real cloud TLS + WebSocket connect + first/complete audio frames (`INR 0.098` each); full multi-turn live COD benchmark remains pending final acceptance test |

### Latency Optimizations Applied in Phase 4A
1. **Post-`CLIENT_AUDIO_READY` Greeting Settle:** Reduced unnecessary post-handshake wait from `80 ms` to `25 ms` while keeping the `CLIENT_AUDIO_READY` browser playback-unlock guarantee intact.
2. **Tighter VAD & Endpointing Defaults:** Tuned Silero `minSilenceDuration` (`260 ms` -> `220 ms`), `minEndpointingDelay` (`180 ms` -> `140 ms`), `maxEndpointingDelay` (`900 ms` -> `750 ms`), and deterministic stream `endpointSilenceMs` (`240 ms` -> `140 ms`).
3. **Sentence-Boundary TTS Streaming & PII-Free Static Phrase Cache:** Streams the first clause (`<= 90` chars) immediately so initial audio frames publish before trailing sentence clauses finish, while `StaticPhraseCache` (`phrase-cache.js`) caches only 100% static, PII-free disclosure/clarification/closing templates (`168–548` chars saved per call).

---

## 8. Unit Economics & Cost Optimization (`20s`–`90s` Conversations)

Computed via `computeCallDurationEconomicsMatrix` (`voice-service/src/lib/usage-cost.js`) using verified Sarvam Pay-As-You-Go rates (`saaras:v4` STT `INR 0.49/min`, `bulbul:v4-flash` TTS `INR 2.00/1,000 chars`), `SARVAM_ONLY` (`INR 0` LLM), `89.46%` deterministic fast-path coverage, warm static phrase cache (`~3%` cold-miss amortization), `22%` unanswered attempt rate (`INR 0.045` unanswered overhead), `1.32` average dialed attempts/order, `72%` connected verification yield, and `INR 0.08/min` self-hosted infra allocation.

### A. Per-Second SIP Trunk Billing (`INR 0.65/min` Per-Second VoIP/SIP)

| Call Duration | STT (`INR`) | TTS (`INR`) | LLM (`INR`) | SIP (`INR`) | Infra (`INR`) | **Completed Call (`INR`)** | **Attempted Call (`INR`)** | **Verified COD Order (`INR`)** | Unoptimized Ref (`INR`) | Phase 4A Savings / Call |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`20s`** | `0.140` | `0.260` (`130` ch) | `0.000` | `0.217` | `0.027` | **`INR 0.644`** | **`INR 0.512`** | **`INR 0.932`** | `INR 1.150` | `-INR 0.507` (`-44.0%`) |
| **`30s`** *(Routine)* | `0.211` | `0.268` (`134` ch) | `0.000` | `0.325` | `0.040` | **`INR 0.844`** | **`INR 0.668`** | **`INR 1.216`** | `INR 1.354` | `-INR 0.511` (`-37.7%`) |
| **`45s`** | `0.316` | `0.284` (`142` ch) | `0.000` | `0.488` | `0.060` | **`INR 1.148`** | **`INR 0.905`** | **`INR 1.648`** | `INR 2.015` | `-INR 0.867` (`-43.0%`) |
| **`60s`** | `0.421` | `0.338` (`169` ch) | `0.000` | `0.650` | `0.080` | **`INR 1.489`** | **`INR 1.172`** | **`INR 2.133`** | `INR 2.653` | `-INR 1.164` (`-43.9%`) |
| **`90s`** *(Hard Cap)* | `0.632` | `0.414` (`207` ch) | `0.000` | `0.975` | `0.120` | **`INR 2.141`** | **`INR 1.680`** | **`INR 3.059`** | `INR 3.677` | `-INR 1.536` (`-41.8%`) |

### B. Sensitivity: `60s`-Pulse Indian PSTN SIP (`INR 0.65` Minimum 60s Pulse) & Optional `gpt-4.1-nano` Fallback
- **Under `60s`-Pulse SIP (`PULSE_60S_SIP`):** Completed call cost is `INR 1.077` (`20s`), **`INR 1.169` (`30s`)**, `INR 1.310` (`45s`), `INR 1.489` (`60s`), and `INR 2.466` (`90s`); verified order cost at `30s` is `INR 1.678`. Negotiating per-second (or `15s`-pulse) SIP trunking is therefore essential to keep routine `20s–30s` completed calls below `INR 1.00` (`INR 0.644–0.844`).
- **Adding Optional `gpt-4.1-nano` / `gemini-2.5-flash-lite` Fallback:** Because `89.46%` of turns resolve on the deterministic fast path, selective LLM fallback adds only **`INR 0.0007`** on a `30s` call (`INR 0.8444` vs `INR 0.8437`) and `INR 0.0028` on a `90s` call.

---

## 9. Complete Integrated Offline Acceptance Test Evidence

Implemented and executed [CallingPhase4AIntegratedAcceptancePostgresTest.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/test/java/com/ordexa/calling/CallingPhase4AIntegratedAcceptancePostgresTest.java) on real isolated PostgreSQL 18.7 (`127.0.0.1:5433`, dedicated disposable schema `phase4a_integrated_it`) coupled to the **actual Node.js `runWorkerEntry` production worker subprocess** over live localhost HTTP webhooks with dual HMAC-SHA256 + evidence attestation:

- **16-Step Primary COD Confirmation Workflow (`ORD-4A-CONF1`, ₹1,499 COD):**
  1. Canonical COD order persisted (`CREATED`, `v0`) -> 2. Automatic unified enrollment (`QUEUED`) -> 3. Durable `call_dispatches` outbox admission (`READY`) -> 4. Isolated fake provider claim/send (`ACCEPTED`, live version pinned) -> 5. Real Node 24 `runWorkerEntry` 13-state conversation -> 6. Spoken Hinglish identity + order reference verified via `POST /api/v1/calling/webhooks/context` (`GRANTED`) -> 7. Customer asks COD amount & delivery timing question (`"Kitna cash dena padega aur delivery kab tak hogi?"`), answered accurately without fabricated dates -> 8. Resumes `AWAITING_DECISION` -> 9. Explicit Hinglish confirmation (`"Haan ji bilkul confirm kar dijiye, main payment de dunga"`) -> 10. Dual-signed `CALL_COMPLETED` webhook submitted + duplicate replay rejected (`DUPLICATE`) -> 11. `CallingOutcomeAuthorization` + `CallingIntentPolicy` authorize `EXPLICIT_CONFIRMATION` -> 12. Canonical order transitions `CREATED -> CONFIRMED` (`OrderStatusHistory` recorded) -> 13. `RTO_ENGINE_V2` score drops (`-25 CALL_CONFIRMED_BY_CUSTOMER`, zero duplicate rows on re-assess) -> 14. NBIE transitions primary recommendation to `NO_INTERVENTION` -> 15. Dashboard `/api/v1/calling/actions/summary` & session detail reflect `APPLIED_AUTOMATICALLY` -> 16. Room deleted, transcripts/events/audit logs persisted cleanly.
- **All 7 Companion Business Workflows Verified End-to-End in the Same Suite:**
  - **Cancellation Review (`ORD-4A-CANC1`):** Stays `CREATED` until operator `approve-cancellation` with `expectedOrderVersion` -> `CANCELLED` (`+28` RTO calling points).
  - **Callback Scheduling (`ORD-4A-CB001`):** `"Office meeting mein hoon, shaam ko call kijiye"` -> `+0` RTO risk inflation -> operator schedules `EVENING` slot in `Asia/Kolkata`.
  - **Address-Change Review (`ORD-4A-ADDR1`):** Incomplete address (`+30 ADDRESS_INCOMPLETE`) -> operator applies PIN-validated Pune `411045` address -> RTO V2 score drops by `>= 30` points.
  - **Customer Opt-Out (`ORD-4A-OPT01/02/03`):** `"Koi phone ya WhatsApp message mat bhejna aage se"` -> **immediate provisional `ALL_CHANNELS` suppression before operator approval** stops sibling `ORD-4A-OPT02`, blocks WhatsApp (`409`), enrolls `ORD-4A-OPT03` directly as `STOPPED` (`0` attempts), blocks `OPERATOR` restore (`403`), and allows `ADMIN` restore (`200`) with audit reason.
  - **Human Escalation / Product Modification (`ORD-4A-ESC01`):** `"Size L ki jagah M kar do please"` -> `HUMAN_ESCALATION` with **`0` RTO calling risk (`CALL_OPERATIONAL_FOLLOWUP_NEUTRAL`)**.
  - **Wrong Recipient (`ORD-4A-WR001`):** `"Vikram naam ka koi aadmi yahan nahi rehta"` -> `WRONG_RECIPIENT` (`+20` RTO calling risk).
  - **Ambiguous + Conditional + Past-Tense (`ORD-4A-AMB01`):** `"Kal delivery ho toh confirm kar do"` -> `"Confirm kar diya tha"` -> `"Uh... hmm... I am not sure yet"` -> `CLARIFICATION_REQUIRED` (`UNCERTAIN`), canonical order stays `CREATED`, `0` RTO calling inflation.

---

## 10. Coverage and Regression Results

| Verification Suite | Result | Key Evidence |
|---|---|---|
| **Complete Java Maven Suite (`.\mvnw.cmd package` + JaCoCo)** | **`405 / 405` Executed PASSED** (`406` total, `1` Docker Testcontainers skipped, `0` failures) | Full server bundle (`531` classes): **`85.94%` line (`14,881/17,316`)**, `63.76%` branch |
| **Phase 4A Targeted Critical Branch Coverage (JaCoCo)** | **All `>= 93.33%` Branch** (exceeds `90%` target) | `CallingDndPolicy`: **`95.52%` branch** (`128/134`), `99.07%` line; `CallBusinessAction`: **`93.33%` branch** (`28/30`), `98.35%` line; `CallBusinessActionStatus`: **`100.00%` branch** (`14/14`); `OptOutScope`: **`100.00%` branch** (`2/2`); `RtoRiskScoringService`: **`94.51%` branch** (`155/164`), `100.00%` line; `CallingOutcomeAuthorization`: **`99.49%` branch** (`195/196`); `DispatchCoordinator`: **`90.48%` branch** (`114/126`) |
| **Native PostgreSQL 18.7 Integration & Migration Suites** | **PASSED** (`:5433`) | Clean `V1`–`V15` disposable schemas + live `northstar_phase0` upgrade `V14 -> V15` (`352 ms`, `0` checksum drift, `0` `flyway repair`) |
| **Node.js 24 Voice Service + Real Local WebRTC Suite (`npm test`)** | **`55 / 55` PASSED** (`0` failures) | Includes real local `livekit-server.exe` + headless Edge WebRTC RTP + barge-in (`352` pkts, `73,718` B); `dialogue-state.js` `96.88%` branch, `intent-recognizer.js` `96.92%` line / `91.53%` branch |
| **Google Chrome Merchant Dashboard E2E (`verify-phase4a-merchant-dashboard-e2e.mjs`)** | **PASSED** (`0` console errors, `0` HTTP 5xx) | Verified `Asia/Dubai` timezone save, risk-neutral escalation (`+0`), specialist claim & `CONFIRMED_BY_HUMAN` resolution, opt-out + Admin restore, `/app/orders`, `/app/rescue`, `/app/interventions`, and `/dev/voice-lab` (`INR 5` spend cap intact) |
| **Production Frontend Build (`vite build`)** | **PASSED** (`8.18s`, `2,403` modules) | Zero build errors |
| **Secret & Budget Guard Audit** | **PASSED** | `voice-service/.env` & `server/.env` git-ignored, `0` secret matches in `git diff`, `live-budget-guard.sqlite` untouched (`INR 0.877787` historical spend, `0` Phase 4A spend) |

---

## 11. Remaining Production Blockers

1. **Final Live Human Microphone COD Acceptance Test Pending:** Basic bidirectional human voice communication was verified in Phase 3C.2-R1 (`1/1` authorized attempt used; `LIVE_BUDGET_MAX_ATTEMPTS=1` preserved untouched per instructions). One explicitly authorized end-to-end human microphone COD conversation remains scheduled for the final integrated acceptance milestone.
2. **Recipient Verification Recall Friction:** Default policy continues to require full buyer name + full alphanumeric order reference (`ORD-...`). Adopting buyer name + 6-digit delivery PIN / last-4 order digits requires explicit product/security sign-off.
3. **Commercial Telephony & Multi-Replica Infrastructure Gates:** Live SIP/PSTN trunking (`CALLING_DISPATCH_MODE=DRY_RUN` and `CALLING_PROVIDER=SANDBOX` remain enforced), Indian telecom DLT/header KYC, cloud recording egress, and shared PostgreSQL/Redis backing for the Node gateway's single-host SQLite WAL ledgers remain gated behind pilot deployment authorization.

---

## 12. Git Checkpoint

- **Branch:** `feat/calling-intelligence-optimization` (branched from verified Phase 3D `64f607e0bb01d049c8507ee69b5f2348e2dc728b`)
- **Preserved Untracked Workspace Artifacts:** `docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md`, `docs/audit/*`, `voice-service/.env`, `server/.env`, and `.data/live-budget-guard.sqlite` left untouched and uncommitted.
- **Phase 4A Implementation Checkpoint:** `81696986a16b0b837c90c9cdfb7b2d9f32270658` (`8169698`, recorded alongside handover checkpoint in `docs/ENGINEERING_HANDOVER.md`).
