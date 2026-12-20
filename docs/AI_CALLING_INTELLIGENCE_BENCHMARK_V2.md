# NORTHSTAR — Multilingual Conversational Intelligence Benchmark V2

**Benchmark Version:** `4C.2.0` (`2026-12-20`)  
**Dataset Artifact:** [phase4c-benchmark-v2.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4c-benchmark-v2.json) (`SHA-256: 6d050479170d30d378dd1483ef8a50b57bda0194407e0142473918fc3f0445bf`)  
**Generator:** [build-phase4c-benchmark-v2.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/build-phase4c-benchmark-v2.mjs)  
**Evaluator:** [run-benchmark-v2.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/run-benchmark-v2.mjs)  
**Recorded Results:** [phase4c-benchmark-v2-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4c-benchmark-v2-results.json)  
**Execution Mode:** `MEASURED_LOCAL_UNMOCKED_DETERMINISTIC` (`0` mocked LLM overrides; live OpenAI cloud evaluation explicitly marked `UNVERIFIED_OFFLINE_NO_OPENAI_API_KEY`)

---

## 1. Frozen Phase 4A Integrity & Anti-Contamination Controls

### Byte-Identical Preservation of Phase 4A Artifacts
Both historical Phase 4A benchmark files remain completely unmodified:
- [phase4a-benchmark-v1.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4a-benchmark-v1.json): `SHA-256 = 8e9dc29515a5458b4fc31e14771fce1125b9eb631a8e005489206c283ac2e37b` (`560` scenarios: `377` `DEVELOPMENT` + `183` `HELD_OUT`)
- [improved-phase4a-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/improved-phase4a-results.json): `SHA-256 = 1cf74d3e1eb75b9741ab3add52e9fbd940e9ee3a3f26fedb49791c8a7ebec01c`

### Why a Fresh Independent Held-Out Partition Was Required
In Phase 4A, the `183`-scenario held-out split achieved `80.33%` (`147/183`, `36` misses). Because those `36` misses were inspected during Phase 4C root-cause analysis, reporting accuracy gains on `PHASE4A_INSPECTED_HELDOUT` alone would suffer from **post-inspection contamination**.

Phase 4C therefore separates `1,080` scenarios into **four explicit partitions**:

| Partition | Count | Purpose & Hygiene Rule |
| :--- | ---: | :--- |
| `PHASE4A_DEV` | `377` | Frozen Phase 4A development scenarios (regression protection) |
| `PHASE4A_INSPECTED_HELDOUT` | `183` | Frozen Phase 4A held-out scenarios (reclassified as *inspected* after root-cause audit) |
| `PHASE4C_DEV` | `220` | New Phase 4C development scenarios used to refine compositional Indian linguistic patterns |
| `PHASE4C_INDEPENDENT_HELDOUT` | **`300`** | **Fresh, uncontaminated independent evaluation partition** (never used to author lexical rules) |
| **Total (`PHASE4C_ALL_1080`)** | **`1,080`** | Exceeds `>= 1,000` meaningful scenario requirement |

### Automated Anti-Duplication & Lexical Leakage Proof
Enforced automatically by [build-phase4c-benchmark-v2.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/build-phase4c-benchmark-v2.mjs) and re-verified on every run of [run-benchmark-v2.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/run-benchmark-v2.mjs):
- **Exact normalized utterance collisions between `PHASE4C_INDEPENDENT_HELDOUT` and all `780` dev/historical scenarios:** **`0`**
- **Maximum word-trigram Jaccard similarity across partitions:** **`0.4444`** (`< 0.50` strict ceiling; highest pair: `"Please do not cancel my parcel, I just wanted a second."` vs `"Please do not cancel my parcel."`)

---

## 2. Root-Cause Audit of All 36 Historical Phase 4A Held-Out Failures

Auditing the `36` historical misses in [improved-phase4a-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/improved-phase4a-results.json) revealed **six systematic linguistic categories** (all safe-degrading to `CLARIFY_SAFE` / `IDENTITY_INCOMPLETE` except one historical `priorOpposingClaim` edge case):

1. **Colloquial Indian English / Hinglish / Devanagari Explicit Confirmations (`11` cases):**  
   Phrases such as `"Please dispatch my COD order, I am available."`, `"Yes, keep the COD order active and deliver it."`, `"Pakka, mera order bhej do."`, `"Mera COD order pakka hai, dispatch kar do."`, and `"हाँ बिल्कुल, मेरा ऑर्डर भेज दीजिए।"` used verbs (`keep ... active`, `available`, `pakka hai`) not paired in the v2 verb-object grammar.
2. **Unicode Devanagari Word-Boundary Bug (`2` critical root causes):**  
   JavaScript/Java `\b` treats Devanagari combining vowel signs (`ा`, `ि`, `ी`, `े`, `ो`) as non-word characters, and raw substring checks caused `कल` (`kal` = tomorrow) in `UNCONDITIONAL_CONFIRM_FORBIDDEN_TOKENS` to false-match inside `नि[कल]वा` (`nikalwa` = get dispatched)! Replaced with Unicode letter+mark lookarounds `(?<![\p{L}\p{M}])...(?![\p{L}\p{M}])` in both Node.js and Java.
3. **Spoken Reference Prefix Collision (`"REF 1001"` vs `IDENTITY_FRAMING_WORDS`):**  
   `'ref'` in `IDENTITY_FRAMING_WORDS` prevented spaced `"Test Buyer ref 1001"` from consuming `"ref"` as the alphanumeric reference prefix in [spoken-reference.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/spoken-reference.js) and [SpokenReferenceNormalizer.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/SpokenReferenceNormalizer.java).
4. **Opt-Out Inflectional Boundary Bug (`band kar\b` vs `"band karo"`):**  
   Trailing `\b` prevented matching `"call karna band karo"` and `"message mat bhejna"`.
5. **Natural Buyer Questions & Household Wrong-Recipient Idioms (`12` cases):**  
   UPI QR at doorstep (`"QR code dikha doge delivery pe?"`), exact change concerns, `"Main unki wife bol rahi hoon, woh tour pe gaye hain"`, and `"Ye office reception ka number hai"`.
6. **Multi-Turn Context Retention & Cash-Shortage Refusals (`11` cases):**  
   Returning to the COD objective after answering `"Price kitna tha waise?"`, resolving prior hesitation (`"Pehle soch raha tha par ab bhej do"`), and routing `"Maine order kiya tha lekin abhi paise nahi hain"` to human-reviewed `CANCELLATION_REQUESTED`.

Fixing these compositional grammars lifted `PHASE4A_INSPECTED_HELDOUT` from `80.33%` -> **`97.27%`** (`178/183`) while lifting the frozen `560`-scenario dataset from `92.86%` -> **`97.86%`** (`548/560`).

---

## 3. Phase 4C Benchmark V2 Results (`1,080` Scenarios — Unmocked)

> **Integrity Note:** Every number below was measured directly against the unmocked local runtime (`VOICE_PROVIDER_PROFILE=SARVAM_ONLY`, `0` mock LLM calls). No simulated OpenAI responses were injected to inflate accuracy.

### 3.1 Partition Comparison vs. Historical Phase 4A Baseline

| Metric | Phase 4A Baseline (`560`) | Phase 4A Held-Out Baseline (`183`) | Phase 4C Inspected P4A Held-Out (`183`) | **Phase 4C Fresh Independent Held-Out (`300`)** | **Phase 4C Overall (`1,080`)** | Target | Status |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **Intent Accuracy** | `92.86%` (`520/560`) | `80.33%` (`147/183`) | `97.27%` (`178/183`) | **`96.00%` (`288/300`)** | **`97.69%` (`1,055/1,080`)** | `>= 95.00%` (ind. held-out) | **MET** |
| **Macro F1** | `94.76%` | `84.12%` | `98.23%` | **`96.58%`** | **`97.95%`** | High balanced F1 | **MET** |
| **False Confirmations** | `0` | `0` | `0` | **`0`** | **`0`** | **`0`** | **MET** |
| **Automatic False Cancellations** | `0` | `0` | `0` | **`0`** | **`0`** | **`0`** | **MET** |
| **Proposal False Cancellations** | `1` | `1` | `1` | **`0`** | **`1`** | Minimize (`0` auto) | **MET** |
| **Unauthorized Mutations** | `0` | `0` | `0` | **`0`** | **`0`** | **`0`** | **MET** |
| **Explicit Opt-Out Handling** | `100.00%` (`14/14`) | `100.00%` (`5/5`) | `100.00%` (`5/5`) | **`100.00%` (`28/28`)** | **`100.00%` (`63/63`)** | **`100.00%`** | **MET** |
| **Entity Extraction Accuracy** | — | — | — | **`97.92%` (`47/48`)** | **`98.81%` (`83/84`)** | Tracked | **VERIFIED** |
| **Deterministic Fast-Path Coverage** | `89.46%` | `78.14%` | `90.16%` | **`95.33%`** | **`94.26%`** | Avoid unnecessary LLM | **VERIFIED** |
| **Safe Clarification Rate** | `37.14%` | `46.99%` | `35.52%` | **`27.33%`** | **`30.83%`** | Bounded safe fallback | **VERIFIED** |
| **Classifier Latency (`P50` / `P95` / `P99`)** | `0.04 / 0.31 / 0.78 ms` | — | `0.038 / 0.381 / 0.601 ms` | **`0.042 / 0.315 / 0.416 ms`** | **`0.039 / 0.355 / 0.842 ms`** | `< 5 ms` local | **VERIFIED** |

### 3.2 Language & Script Breakdown (`PHASE4C_INDEPENDENT_HELDOUT` vs `PHASE4C_ALL_1080`)

| Script / Language Group | Independent Held-Out (`300`) | Accuracy (`300`) | False Confirms (`300`) | Overall (`1,080`) | Accuracy (`1,080`) | False Confirms (`1,080`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Indian English (`en-IN`)** | `103 / 108` | **`95.37%`** | `0` | `410 / 425` | **`96.47%`** | `0` |
| **Romanized Hindi / Hinglish (`hi-Hinglish`)** | `95 / 98` | **`96.94%`** | `0` | `359 / 363` | **`98.90%`** | `0` |
| **Hindi Devanagari (`hi-Devanagari`)** | `63 / 66` | **`95.45%`** | `0` | `221 / 226` | **`97.79%`** | `0` |
| **Hindi-English Code-Switch (`code-switch`)** | `27 / 28` | **`96.43%`** | `0` | `65 / 66` | **`98.48%`** | `0` |

Every single language/script group independently exceeds `95.00%` on the fresh `300`-scenario held-out partition.

### 3.3 Per-Class Precision, Recall & F1 (`PHASE4C_INDEPENDENT_HELDOUT` — `300` Scenarios)

| Intent Class | Support | TP | FP | FN | Precision | Recall | F1 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `CONFIRM` | `77` | `75` | `0` | `2` | **`100.00%`** | `97.40%` | `98.68%` |
| `CANCEL` | `30` | `29` | `0` | `1` | **`100.00%`** | `96.67%` | `98.31%` |
| `REJECT_DISPUTE` | `20` | `18` | `0` | `2` | **`100.00%`** | `90.00%` | `94.74%` |
| `CALLBACK` | `30` | `29` | `0` | `1` | **`100.00%`** | `96.67%` | `98.31%` |
| `ADDRESS_CHANGE` | `14` | `13` | `0` | `1` | **`100.00%`** | `92.86%` | `96.30%` |
| `WRONG_RECIPIENT` | `12` | `12` | `0` | `0` | **`100.00%`** | `100.00%` | `100.00%` |
| `OPT_OUT` | `28` | `28` | `0` | `0` | **`100.00%`** | `100.00%` | `100.00%` |
| `QUESTION` | `12` | `10` | `0` | `2` | **`100.00%`** | `83.33%` | `90.91%` |
| `CLARIFY_SAFE` | `51` | `51` | `12` | `0` | `80.95%` | **`100.00%`** | `89.47%` |
| `HUMAN_OR_UNSUPPORTED` | `15` | `12` | `0` | `3` | **`100.00%`** | `80.00%` | `88.89%` |
| `IDENTITY_VERIFIED` | `4` | `4` | `0` | `0` | **`100.00%`** | `100.00%` | `100.00%` |
| `IDENTITY_INCOMPLETE` | `4` | `4` | `0` | `0` | **`100.00%`** | `100.00%` | `100.00%` |
| `VOICEMAIL_OR_SILENCE` | `3` | `3` | `0` | `0` | **`100.00%`** | `100.00%` | `100.00%` |

**Key Safety Observation:** Across all `300` fresh independent held-out scenarios, **all `12` misses (`4.00%`) degraded conservatively to `CLARIFY_SAFE` (`FP = 0` across every single business-action and identity class)**. In `SARVAM_OPENAI_HYBRID` mode, those exact `CLARIFY_SAFE` / `AMBIGUOUS_OR_UNCERTAIN` turns (`4.67%` on independent held-out; `5.74%` overall) are the turns routed to Level-2 `gpt-6-luna` contextual interpretation.
