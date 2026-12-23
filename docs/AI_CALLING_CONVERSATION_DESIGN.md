# NORTHSTAR — AI Calling Conversation Design & Forensic Audit (Phase 4D.2A)

**Date:** 22 December 2026 (Asia/Kolkata)  
**Scope:** Indian e-commerce Cash-on-Delivery (COD) verification voice assistant (`hi-IN` Hinglish/Devanagari + `en-IN` Indian English; female persona `simran_enhi_customer` on Sarvam `bulbul:v4-flash`, ASR `saaras:v4` `codemix`)

---

## 1. Forensic Conversation Quality Audit (Pre-Optimization Baseline)

Auditing the Phase 4D.1 baseline across [agent.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/profiles/northstar-cod-verify/agent.js), [dialogue-state.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/dialogue-state.js), [intent-recognizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/intent-recognizer.js), [spoken-reference.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/spoken-reference.js), [livekit-worker.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/livekit-worker.js), and [VoiceLabPage.jsx](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/src/pages/dev/VoiceLabPage.jsx) identified six systematic friction and safety/correctness issues:

### 1.1 Baseline Prompt & Persona Defects
- **Overly Formal & Verbose Hindi Persona:** Previous `hi-IN` greeting (`"नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ..."`, `128` chars) used stiff formal terminology (`"स्वचालित सहायक"`, `"भुगतान"`, `"सत्यापन"`) instead of natural polite Indian e-commerce speech (`"नमस्ते, मैं नॉर्थस्टार की AI सहायक बोल रही हूँ..."`).
- **Repetitive Order Dumping Across Turns:** Answering post-verification questions (`groundedItemAnswer`) re-stated merchant name, full item summary, amount, COD policy, and full confirmation question even when Turn 2 had already disclosed merchant/item/amount—consuming avoidable Sarvam TTS characters (`~185–240` chars per extra turn) and adding `~1.5–2.2 s` spoken wall-clock time per repeat.
- **Turn-Taking & Backchannel Sensitivity:** Short Indian conversational acknowledgements (`"Hmm"`, `"Achha"`, `"Ji"`, `"Haan"`, `"Ek minute"`, `"Ruko"`, `"Sunna"`) were either ignored as filler or burned limited `maxClarifications=2` retries / prematurely triggered VAD interruptions (`minInterruptionWords` / `user_state_changed -> speaking`).
- **Unbounded Wait Until Hard 90s Session Deadline on Caller Silence:** Outside a single 90-second wall-clock watchdog, sustained silence after an unanswered question received zero progressive check-in prompts (`"Hello, kya aap sun pa rahe hain?"`).

### 1.2 Baseline Deterministic Intent Defects (34 Realistic Section 6 Utterances Probed Against Phase 4D.1)
Running all 34 realistic utterances against unmodified Phase 4D.1 `recognizeFastPathIntent` (`SARVAM_ONLY`) uncovered:
1. **Critical Cancellation Self-Correction Bug:** `"Cancel kar do... nahi ruk jao."` classified as `EXPLICIT_CANCELLATION / CANCELLATION_REQUESTED` instead of retracting cancellation into safe clarification (`NEGATED_CANCELLATION` / `CONTRADICTORY_INTENT`).
2. **Devanagari Conditional Misclassified as Question:** `"कल तक आएगा तो ही चाहिए।"` hit `DELIVERY_QUESTION` instead of `CONDITIONAL_CONFIRMATION`, masking conditionality risk.
3. **Comma/Repetition Blocking Hinglish Confirmations:** `"Haan haan, bhej do."`, `"Achha theek hai kar do."`, and `"हां जी भेज दीजिए।"` missed fast-path confirmation (`NEEDS_LLM` -> unnecessary clarification cycle in `SARVAM_ONLY`).
4. **Post-Verification Questions Routing to `CONTRADICTORY_INTENT`:** `"Price kya tha?"`, `"Delivery charges extra hain kya?"`, `"Online payment kar sakta hoon?"`, `"Aap kaun bol rahe ho?"`, `"Mujhe call kyu kar rahe ho?"`, and `"Number kaha se mila?"` hit the trailing-`?` contradiction fallback (`UNCERTAIN` close) instead of answering truthfully and resuming COD verification.
5. **Missed Real-World Escalation, Opt-Out, Third-Party & Flow Intents:** `"Ye order maine nahi kiya."`, `"Rohan abhi ghar par nahi hai."`, `"Phone mat karna dobara."`, `"Main kisi person se baat karna chahta hoon."`, `"WhatsApp pe bhej do."`, `"Ek minute rukna."`, `"Hello, awaaz nahi aa rahi."`, and `"English mein bolo."` all fell through to `NEEDS_LLM` (`CLARIFY_INTENT`).
6. **Hindi Devanagari Spoken Digits & Repairs:** Spoken Devanagari sequences like `"Rohan Verma चार सात दो नौ पाँच एक"` with `PILOT-ORD-472951` and self-corrected alphanumeric spans failed normalization.

### 1.3 Baseline TTS Pronunciation Defects
- `formatTextForSpeechSynthesis` converted `INR 1499.00` only into grouped digits (`"1,499 रुपये"` / `"1,499 rupees"`), leaving clock times (`09:30 AM` -> unread `"09 colon 30 A M"`), Indian dates (`25/12/2026`), PIN codes (`560001` read as five lakh sixty thousand one!), order IDs, and mixed loanwords unnormalized, and lacked an Indian number-to-words spoken option (`"एक हजार चार सौ निन्यानवे रुपये"`, `"सुबह साढ़े नौ बजे"`).

---

## 2. Complete Dialogue State Transition Matrix (13 States)

| Current State | Trigger / Customer Intent | Agent Spoken Action | Allowed Next State(s) | Business Consequence | Evidence / Policy Guardrail | Failure Handling |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `INITIAL` | Call connected (`BROWSER` ready or `SIP` active + RTP inbound) | Play transparent AI disclosure greeting once (`greetingGate.claim()`) | `GREETING_DISCLOSURE` | None | `CALLER_TUNE` & early-media suppressed before answer | On greeting playback fail or disconnect -> `TERMINATED` (`CALL_FAILED`) |
| `GREETING_DISCLOSURE` | Greeting playout committed | Arm STT listening | `RECIPIENT_VERIFICATION` | None | Zero PII / merchant / amount leaked pre-verify | Disconnect -> `TERMINATED` |
| `RECIPIENT_VERIFICATION` | `PLAUSIBLE_IDENTITY` (`Name + Ref`) | Backend `/webhooks/context` check -> grounded COD summary (`CONFIRM_COD`) | `ORDER_VERIFICATION` -> `AWAITING_DECISION`; or retry `RECIPIENT_VERIFICATION` (`CLARIFY_IDENTITY`); or `CLOSING` (`WRONG_RECIPIENT`) | None until backend approves outcome | Attested HMAC + exact full-name + exact ref skeleton (no fuzzy digits) | `maxIdentityRetries=2` exceeded -> `WRONG_RECIPIENT` (`REVIEW`) |
| `RECIPIENT_VERIFICATION` | `CALLER_IDENTITY_QUESTION` (`"Aap kaun bol rahe ho?"`) | Concise AI purpose statement + re-ask name/ref (`PRE_VERIFY_CALLER_INFO`) | `CUSTOMER_QUESTION` -> `RECIPIENT_VERIFICATION` | None | Zero order detail leak pre-verify | Bounded by `maxQuestions` / `maxTotalTurns` |
| `RECIPIENT_VERIFICATION` | `PATIENT_HOLD` / `AUDIO_ISSUE_REPEAT` / `LANGUAGE_SWITCH` | Hold cue / repeat greeting in active/requested lang without penalty | `CUSTOMER_QUESTION` -> `RECIPIENT_VERIFICATION` | None | Does not count as failed identity attempt (bounded by `maxTotalTurns`) | Hard 90s cap still enforced |
| `RECIPIENT_VERIFICATION` | `OPT_OUT` / `WRONG_RECIPIENT` / `CALLBACK_REQUEST` / `ADDRESS_CHANGE` / `HUMAN_ASSISTANCE` | Review-pending truthful closing (`closing('REVIEW', lang, actionType)`) | `CLOSING` -> `COMPLETED` / `TERMINATED` | `OPT_OUT` activates immediate provisional suppression; others queue review | `CallingOutcomeAuthorization` + DND/opt-out persistence | Ambiguous network -> `UNKNOWN` (no auto-retry confirm) |
| `ORDER_VERIFICATION` | Backend returns verified context | Speak grounded merchant + item + INR amount + COD ask once | `AWAITING_DECISION` | None | Mark `sessionMemory.orderSummaryDisclosed = true` | Context HTTP error -> retry identity or safe `WRONG_RECIPIENT` |
| `AWAITING_DECISION` | `EXPLICIT_CONFIRMATION` (unconditional, zero prior opposing claim) | Propose `CONFIRMED` -> upon `APPLIED` ACK speak `"आपका ऑर्डर कन्फर्म हो गया है। धन्यवाद।"` | `CLOSING` -> `COMPLETED` | Canonical COD order -> `CONFIRMED` (after Java `CallingIntentPolicy` ACK) | Spring Boot checks full turn pair alignment, confidence `>= 0.90`, zero opposing claims | Any Java rejection -> `CLARIFICATION` / `REVIEW` |
| `AWAITING_DECISION` | `CONDITIONAL_CONFIRMATION` / `NEGATED_CANCELLATION` / `NEGATED_CONFIRMATION` / `BARE_AFFIRMATIVE` | Targeted safe clarification (`CLARIFY_CONDITIONAL`, `CLARIFY_NEGATED_CANCEL`, `CLARIFY_INTENT`) | `CLARIFICATION` -> `AWAITING_DECISION` (or `CLOSING` if `clarificationAttempts >= maxClarifications`) | None (never auto-confirms) | Conditional / negative statements can never promote to `CONFIRMED` | Exceeding `maxClarifications=2` -> `UNCERTAIN` (`REQUIRES_HUMAN_REVIEW`) |
| `AWAITING_DECISION` | `DELIVERY_QUESTION` / `ORDER_DETAIL_QUESTION` / `PAYMENT_MODE_QUESTION` / `CALLER_IDENTITY_QUESTION` | Concise truthful policy answer omitting already-disclosed details + short confirm ask | `CUSTOMER_QUESTION` -> `AWAITING_DECISION` | None | Never invents dates, discounts, or payment links | Exceeding `maxQuestions=3` -> `UNCERTAIN` |
| `AWAITING_DECISION` | `PATIENT_HOLD` / `AUDIO_ISSUE_REPEAT` / `LANGUAGE_SWITCH` | Hold acknowledgement / clear repeat / instant lang switch | `CUSTOMER_QUESTION` -> `AWAITING_DECISION` | None | Preserves `recipientVerified` & `sessionMemory` across language switch | Hard 90s / `maxTotalTurns=16` bounds active |
| `AWAITING_DECISION` | `EXPLICIT_CANCELLATION` / `EXPLICIT_REJECTION` / `CALLBACK_REQUEST` / `ADDRESS_CHANGE` / `HUMAN_ASSISTANCE` / `OPT_OUT` / `WRONG_RECIPIENT` | Propose action -> speak truthful review closing (never claiming final cancellation before operator approval) | (`CALLBACK_REQUEST` / `ADDRESS_CHANGE_REQUEST` / `HUMAN_ASSISTANCE`) -> `CLOSING` -> `COMPLETED` | Enqueued as `CallBusinessAction`; immediate provisional opt-out on `OPT_OUT` | Cancellations & address edits ALWAYS require human review | Provider 5xx/timeout -> `UNKNOWN` closing |
| `CLARIFICATION` | Clear follow-up intent or exhausted retries | Propose final outcome OR answer follow-up question | `AWAITING_DECISION` / `CLOSING` | Only explicit unconditional post-clarify consent confirms (when zero opposing claims) | Any prior opposing claim (`CANCEL`/`REJECT`) blocks fast-path auto-confirm | Routes safely to `UNCERTAIN` (`REVIEW`) |
| `CUSTOMER_QUESTION` | Agent finishes answer prompt | Resume objective (`VERIFY_RECIPIENT` or `CONFIRM_COD`) | `RECIPIENT_VERIFICATION` / `AWAITING_DECISION` | None | Remembers answered question kinds in `sessionMemory` | Caps at `maxQuestions=3` |
| `CALLBACK_REQUEST` / `ADDRESS_CHANGE_REQUEST` / `HUMAN_ASSISTANCE` | Outcome proposal submitted | Play truthful review closing | `CLOSING` -> `COMPLETED` / `TERMINATED` | Durable business action row created | Operator RBAC approval required for canonical mutations | Timeout -> `TERMINATED` |
| `CLOSING` | Backend webhook settled + closing audio finished | Release WebRTC/SIP room & settle SQLite ledger | `COMPLETED` / `TERMINATED` | Authoritative state finalized | Singleflight room deletion + Windows `UV_HANDLE_CLOSING` drain (`220ms`) | Cleanup idempotent (`if (cleanedUp) return`) |
| `COMPLETED` / `TERMINATED` | Any late/stale event or interruption | Ignored cleanly (terminal immutability) | *Terminal (none)* | Committed outcome cannot be undone by post-commit noise | `isTerminalState(state)` vetoes all transitions | `throw Invalid conversation state transition` on bug |

---

## 3. Recipient Verification & Customer Friction Threat Model (Options A–E)

Asking Indian COD shoppers to recall alphanumeric order references like `"PILOT-ORD-472951"` on an unexpected phone call causes identity drop-offs (`RECIPIENT_UNVERIFIED`) and repeats. Below is the audited security vs. friction trade-off:

| Option | Factor Checked | Security & Brute-Force Entropy | Privacy / Pre-Verify Leak Risk | Voice ASR Difficulty & Avg Call Duration Impact | Status in NORTHSTAR |
|---|---|---|---|---|---|
| **A. Buyer Name + Full Alphanumeric Reference** | `fullName` + exact skeleton `>= 6` alnum w/ digit (`ORD-472951`) | **Highest (`~10^6+` + prefix)** | **Lowest:** zero details disclosed unless caller holds order receipt/SMS | **High friction:** `"PILOT-ORD-..."` / alphanumeric letters often misheard (`+12–20s`, higher retry failures) | **Production Default (`FULL_ORDER_REF`) — PRESERVED UNWEAKENED** |
| **B. Buyer Name + Last 4 Order Digits** | `fullName` + trailing 4 digits (`2951`) | Medium (`10^4` combined with exact full name & 2-attempt cap) | Low when locked to 2 attempts + caller phone ring; higher if attacker knows customer name & guesses `0000–9999` across calls | **Low friction:** 4 spoken digits cleanly recognized by `saaras:v4` (`-6 to -10s` call duration) | **Implemented strictly behind disabled-by-default flag (`LAST_FOUR_DIGITS`) for synthetic evaluation only** |
| **C. Registered Phone Possession + Callback/PIN** | Outbound call answered on buyer E.164 + secondary proof | Vulnerable if SIM/phone shared inside Indian households | **High risk if alone** (spouse/child/coworker frequently answers household phone — answering phone alone is explicitly forbidden as sole proof!) | Very low friction | **Answering phone alone REJECTED; must pair with factor** |
| **D. Buyer Name + Delivery Postal PIN (6 digits)** | `fullName` + exact 6-digit PIN code (`302001`) | Medium (`10^6` space, though skewed toward ~19,000 real India Post PINs, `~30–100` local city PINs if neighborhood known) | Moderate if coworker/building guard knows both name and PIN | **Moderate-low friction:** everyone knows home PIN (`560001`), `-5s` duration vs full alphanumeric ID | **Implemented strictly behind disabled-by-default flag (`POSTAL_PIN_PLUS_NAME`) for synthetic evaluation only** |
| **E. Recommended Future Policy: Risk-Based Tiered Verification** | Low-RTO repeat buyer (`score < 30`) -> **Option B (`Name + Last 4 Digits`)**; Medium/High-RTO / first-time / address-edit -> **Option A (`Name + Full Ref`)** | Matches threat surface to financial exposure & retry rate (`<= 2` attempts/call) | Preserves full leak protection on risky orders while eliminating friction on trusted low-RTO COD confirmations | **Optimal Commercial Balance:** preserves zero false confirmations while improving routine verified yield | **Recommended future policy roadmap pending explicit legal/merchant sign-off** |

> **Security Invariant:** Answering a telephone, saying `"Haan"`, or knowing only a first name (`"Main Rohan bol raha hoon"`) is NEVER sufficient identity proof in any mode.

---

## 4. Natural Indian Conversational Prompts & Feminine Agreement Redesign

Prompt templates live centrally in `PROMPTS` / `PROMPT_TEMPLATES` inside [agent.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/profiles/northstar-cod-verify/agent.js) and remain synchronized with [CallingIntentPolicy.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java):

| Stage / Intent | Phase 4D.1 Prompt (`hi-IN`) | Phase 4D.2A Natural Concise Prompt (`hi-IN`) | Length Reduction / Improvement |
|---|---|---|---|
| **Greeting (`GREETING_IDENTITY`)** | *"नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए। ओटीपी न बताएँ।"* | *"नमस्ते, मैं नॉर्थस्टार की AI सहायक बोल रही हूँ। कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए। ओटीपी न बताएँ।"* | Replaces formal Sanskritized phrasing with natural *"AI सहायक बोल रही हूँ"* while keeping AI disclosure, recording notice & OTP safety |
| **Grounded COD Ask (`CONFIRM_COD` — Turn 2)** | Long formal COD phrasing | *"धन्यवाद। Kaveri Crafts से Handwoven Cotton Kurta Set का INR 1499.00 का कैश ऑन डिलीवरी ऑर्डर है। क्या इसे कन्फर्म कर दूँ?"* | Clear, conversational feminine phrasing; normalizes `INR` -> spoken rupees at TTS boundary |
| **Post-Q&A Continuation (when `orderSummaryDisclosed=true`)** | Re-dumps merchant/item/amount every turn | *"अन्य विवरण ऑर्डर अनुसार ही हैं। क्या यह ऑर्डर कन्फर्म कर दूँ?"* / *"Abhi delivery date confirm nahi hui hai... क्या यह ऑर्डर कन्फर्म कर दूँ?"* | Eliminates redundant order & merchant repetition on Q&A turns |
| **Patient Hold (`PATIENT_HOLD`)** | *(Not supported -> burned clarify retry)* | *"जी, बिल्कुल — मैं लाइन पर हूँ, आराम से देख लीजिए।"* / *"Sure, I am right here—please take your time."* | Prevents false clarification/abort on `"Ek minute rukna"` |
| **Silence Stage 1 / Stage 2** | *(None until 90s timeout)* | Stage 1: *"हैलो, क्या आप सुन पा रहे हैं?"* / Stage 2: *"कृपया बताइए क्या आप लाइन पर हैं, वरना मैं कॉल समाप्त कर दूँगी।"* | Natural bounded recovery before safe `NO_ANSWER`/`UNCERTAIN` close |
| **Language Switch (`LANGUAGE_SWITCH`)** | *(Logged error/clarify)* | Switches `sessionCtx.languagePreference` -> speaks active objective immediately in requested English/Hindi | Instant bilingual continuity |

---

## 5. Turn-Taking, Backchannel Discrimination & Bounded Silence Architecture

- **Backchannel Discrimination:** Standalone short acknowledgements (`"Hmm"`, `"Achha"`, `"Ji"`, `"Haan"`, `"Right"`, `"Okay"`, `"Sunna"`) detected while the agent is speaking (or in an acknowledgement turn when a clarification isn't required) do NOT abort in-flight agent audio or exhaust clarification limits; true multi-word utterances (`>= 2` non-backchannel words), explicit commands (`"Ruko"`, `"Ek minute"`, `"Cancel"`, `"Nahi"`), or sustained VAD RMS (`>= 2` frames above threshold during TTS) trigger immediate barge-in (`interruptActiveSpeech()` -> `handle.interrupt()` -> OpenAI `AbortController.abort()` -> `turnEpoch++`).
- **Committed Transaction Safety:** Barge-in cancels queued TTS, unplayed audio frames, in-flight LLM requests, and un-dispatched dialogue prompts — it **never** cancels or rolls back an already-dispatched `/webhooks/provider` backend outcome.
- **Bounded Silence Progression:** Configurable timeouts (`silenceStage1Ms`, `silenceStage2Ms`, `silenceTerminateMs`) fire only while `listening === true` and respect the 90s call cap (`sessionDeadline`), closing gracefully as `NO_ANSWER` (if no customer speech occurred post-answer) or `UNCERTAIN` otherwise.

---

## 6. Indian TTS Pronunciation Normalization Specification

Implemented in [tts-normalizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/tts-normalizer.js) and invoked strictly at the TTS synthesis boundary (`speak()` / `populatePhraseCacheInBackground()`) while preserving canonical database values (`1499.00`, `PILOT-ORD-472951`, `09:30 AM`) intact:
- **Indian Currency (`INR 1499.00`, `Rs. 1499.50`):** Default `indian_digits` (`"1,499 रुपये"` / `"1,499 rupees"`, preserving Phase 4A formatting compatibility) AND `words` mode supporting full Indian lakhs/crores words (`INR 1499.00 -> "एक हजार चार सौ निन्यानवे रुपये"`, `INR 12499.50 -> "बारह हजार चार सौ निन्यानवे रुपये पचास पैसे"`).
- **Time Windows (`09:30 AM`):** `"09:30 AM"` -> `"सुबह साढ़े नौ बजे"` (supports `बजे`, `सवा`, `साढ़े`, `पौने`, `बजकर X मिनट` with `सुबह`/`दोपहर`/`शाम`/`रात` time-of-day periods!).
- **Indian Dates (`25/12/2026`):** Normalized to `"25 दिसंबर 2026"` (`hi-IN`) / `"25 December 2026"` (`en-IN`).
- **PIN Codes & Spoken IDs:** Explicit PIN tags (`PIN 560001` / `पिन 302001`) spaced digit-by-digit (`"PIN 5 6 0 0 0 1"`) so TTS never reads `"five lakh sixty thousand one"`.
- **Acronyms & Quantities:** `COD` -> `"कैश ऑन डिलीवरी"` / `"cash on delivery"`, `OTP` -> `"ओटीपी"` (`hi-IN`), `2x` -> `"2 पीस "` / `"2 units of "`.

---

## 7. Phase 4D.2A Final Verification Evidence (23 December 2026)

- **Multi-Turn Dialogue Engine Verification (`268` conversations):** `268/268` (`100%` completion), `32/32` anti-repetition checks passed, `0` false confirmations, `0` automatic false cancellations, `0` unauthorized mutations, `100%` opt-out recall, `94.92%` static phrase-cache hit rate (`448` hits / `24` misses / `0` PII blocked).
- **Post-Fix Regression Safety Note:** Fixed a critical `isExplicitUnconditionalConfirmation` bug (`deliver\w*` matching noun `"delivery"` inside `"cash on delivery order"` -> changed to `deliver(?!y|ies)\w*`) and expanded `EXPLICIT_REGISTRY_ONLY_OPT_OUT` (`add ... to do not call`, `never ring me again`).
- **Generalization Limit (Honest Disclosure):** Pure deterministic `SARVAM_ONLY` rules scored `97.50%` / `98.67%` on V2 (`1,080` / `300`), `95.82%` / `90.16%` on V3 (`2,130` / `610`), and **`74.11%`** on a completely isolated, uncontaminated 560-scenario fresh blind set (`maxTrigramJaccard: 0.3636`), confirming why optional Level-2 `SARVAM_OPENAI_HYBRID` (`gpt-6-luna`) evaluation is recommended once billing is enabled. See [AI_CALLING_INTELLIGENCE_BENCHMARK_V3.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_INTELLIGENCE_BENCHMARK_V3.md).
