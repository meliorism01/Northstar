# NORTHSTAR — Multilingual Calling Intelligence Benchmark V3 (Phase 4D.2A)

**Date:** 23 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-conversation-quality-optimization`  
**Evaluation Mode:** `MEASURED_LOCAL_UNMOCKED_DETERMINISTIC_SARVAM_ONLY` (pure local Node.js deterministic intent recognizer + dialogue engine, zero OpenAI cloud calls, zero live ASR audio, zero paid inference)

> [!WARNING]
> **Transcript Benchmark Provenance & Anti-Contamination Disclosure**
> 1. All datasets below evaluate **synthetic text transcripts**, NOT live Sarvam `saaras:v4` acoustic ASR word error rates or live Indian telecom PSTN audio.
> 2. **Mandatory Contamination Disclosure:** During recovery/development in an earlier session, lines `735–795` of [build-phase4d2a-benchmark-v3.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/build-phase4d2a-benchmark-v3.mjs) (approximately `40` `CONFIRM` entries at the start of `buildPhase4D2AIndependentHeldOut()`) were accidentally read. To compensate rigorously, an isolated subagent (`Fresh Blind Benchmark Evaluator`) generated a brand-new, uncontaminated **560-scenario blind held-out dataset** (`phase4d2a-benchmark-v3-fresh-heldout.json`).
> 3. **Phase 4D.2A-R1 Update (26 Dec 2026):** As authorized for Phase 4D.2A-R1 root-cause analysis, `phase4d2a-benchmark-v3-fresh-heldout.json` was **inspected** and is therefore **reclassified as an inspected regression set (no longer blind)**. A **new strictly uninspected 560-scenario blind Benchmark V4** ([phase4d2a-r1-benchmark-v4-blind.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r1-benchmark-v4-blind.json), SHA-256 `7392FF458367DD1A87C9D6374AD58AD8AFDF2B5A95CCBD7FA9275E1032FD9AD5`, `0` exact dupes vs all `4,330` prior scenarios, `maxTrigramJaccard: 0.4545`) now serves as the active blind held-out benchmark. See [AI_CALLING_PHASE_4D2A_R1_HARDENING_REPORT.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_PHASE_4D2A_R1_HARDENING_REPORT.md).

---

## 1. Frozen Dataset Integrity & Anti-Contamination Hashes

| Dataset / Output File | Scenarios | SHA-256 | Cross-Partition Exact Dupes | Max Word-Trigram Jaccard |
| :--- | ---: | :--- | ---: | ---: |
| [phase4a-benchmark-v1.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4a-benchmark-v1.json) | `560` | `8E9DC29515A5458B4FC31E14771FCE1125B9EB631A8E005489206C283AC2E37B` | `0` | `0.4167` *(Phase 4A)* |
| [phase4c-benchmark-v2.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4c-benchmark-v2.json) | `1,080` | `6D050479170D30D378DD1483EF8A50B57BDA0194407E0142473918FC3F0445BF` | `0` | `0.4444` (`< 0.50`) |
| [phase4d2a-benchmark-v3.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-benchmark-v3.json) | `2,130` | `9013879BF2976E746A29D020F9AC24AFF0CC9407EC176164E501FD3370D171F7` | `0` | `0.4667` (`< 0.50`) |
| [phase4d2a-benchmark-v3-fresh-heldout.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-benchmark-v3-fresh-heldout.json) *(uncontaminated blind)* | `560` | `8749C4365F6E8D9B802C5ACC08EC0B6451147D67F8D392C53C06C09AB984B2F4` | `0` *(vs all 2,130 V3 + internal)* | `0.3636` (`0` pairs `>= 0.50`) |
| [phase4d2a-benchmark-v3-fresh-heldout-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-benchmark-v3-fresh-heldout-results.json) *(redacted aggregates)* | — | `EDF03E0003FA402EA7705F5CDE76007F1EB3CD253F0513DAEC5D4514E411E015` | — | — |

**Benchmark V3 Partition Composition (`2,130` total):**
- `PHASE4A_DEV`: `377`
- `PHASE4A_INSPECTED_HELDOUT`: `183`
- `PHASE4C_DEV`: `220`
- `PHASE4C_INDEPENDENT_HELDOUT`: `300`
- `PHASE4D2A_DEV`: `440`
- `PHASE4D2A_INDEPENDENT_HELDOUT`: `610` *(note: ~40 `CONFIRM` lines accidentally seen during earlier recovery; see disclosure above)*

---

## 2. Headline Comparison Across Benchmarks V1, V2, V3, and Fresh Blind Held-Out

*(All runs below were executed **after** the Phase 4D.2A `deliver(?!y|ies)\w*`, `EXPLICIT_REGISTRY_ONLY_OPT_OUT`, and vague-deferral fixes in [intent-recognizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/intent-recognizer.js).)*

| Suite / Partition | Scenarios | Accuracy | Macro F1 | False Confirms | Auto False Cancels | Proposal False Cancels | Unauth. Mutations | Opt-Out Recall | Fast-Path % | Latency P50 / P95 (ms) | Target Verdict |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **V1 Overall** (`run-benchmark.mjs`) | `560` | **`97.32%`** | `98.19%` | **`0`** | — | `3` | — | — | `94.29%` | — | Strong (held-out `96.72%`, `183`) |
| **V2 Overall** (`run-benchmark-v2.mjs`) | `1,080` | **`97.50%`** (`1,053/1,080`) | `97.76%` | **`0`** | **`0`** | `3` | **`0`** | **`100.00%`** (`63/63`) | `95.93%` | `0.286` / `1.975` | **PASS** |
| **V2 Ind. Held-Out** | `300` | **`98.67%`** (`296/300`) | `99.37%` | **`0`** | **`0`** | **`0`** | **`0`** | **`100.00%`** (`28/28`) | `97.00%` | `0.304` / `1.663` | **PASS (`>= 95%`)** |
| **V3 Overall (`--blind`)** | `2,130` | `95.82%` (`2,041/2,130`) | `96.31%` | `1` | **`0`** | `4` | **`0`** | `95.07%` (`135/142`) | `94.04%` | `0.207` / `1.403` | **MISS** (`>= 97%`, `0` FC, `100%` OO) |
| **V3 `PHASE4D2A_DEV`** | `440` | **`99.09%`** (`436/440`) | `99.25%` | **`0`** | **`0`** | **`0`** | **`0`** | `97.14%` (`34/35`) | `97.27%` | `0.131` / `0.527` | Dev set |
| **V3 `FROZEN_PHASE4C`** | `1,080` | **`97.69%`** (`1,055/1,080`) | `97.85%` | **`0`** | **`0`** | `3` | **`0`** | **`100.00%`** (`63/63`) | `95.93%` | `0.235` / `1.744` | **PASS** (`+2` vs standalone V2 evaluator) |
| **V3 `PHASE4D2A_IND_HELDOUT`** | `610` | `90.16%` (`550/610`) | `91.30%` | `1` | **`0`** | `1` | **`0`** | `86.36%` (`38/44`) | `88.36%` | — | **MISS (`>= 95%`)** |
| **Fresh Uncontaminated Blind** | `560` | **`74.11%`** (`415/560`) | `74.13%` | `1` | **`0`** | `6` | **`0`** | `90.91%` (`40/44`) | `85.18%` | `0.218` / `1.611` | **MISS (`>= 95%`; `< 5 ms` met)** |

*Note on V2 (`97.50%`, `1,053/1,080`) vs V3 `FROZEN_PHASE4C` (`97.69%`, `1,055/1,080`):* The `+2` scenario delta reflects evaluator differences between `run-benchmark-v2.mjs` and `run-benchmark-v3.mjs` over the same frozen 1,080-row dataset (`phase4c-benchmark-v2.json`).

---

## 3. Benchmark V3 `PHASE4D2A_INDEPENDENT_HELDOUT` (`610` Scenarios) Breakdown

- **Macro Diagnostics:** Weighted F1 `90.48%`, Confirm Precision `99.17%`, Conditional Understanding `100.00%`, Negation Accuracy `95.12%`, Wrong Recipient Detection `83.78%`, Unnecessary Clarification Rate `9.24%`.
- **Per-Language:**
  - `en-IN`: `194 / 218` (`88.99%`, `0` FC, `0` proposal FC)
  - `hi-Hinglish`: `151 / 166` (`90.96%`, `0` FC, `0` proposal FC)
  - `hi-Devanagari`: `158 / 174` (`90.80%`, `1` FC, `1` proposal FC)
  - `code-switch`: `47 / 52` (`90.38%`, `0` FC, `0` proposal FC)

| Class | Support | TP | FP | FN | Precision | Recall | F1 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `CONFIRM` | `127` | `120` | `1` | `7` | `99.17%` | `94.49%` | `96.77%` |
| `CANCEL` | `51` | `42` | `2` | `9` | `95.45%` | `82.35%` | `88.42%` |
| `REJECT_DISPUTE` | `31` | `22` | `1` | `9` | `95.65%` | `70.97%` | `81.48%` |
| `CALLBACK` | `46` | `43` | `4` | `3` | `91.49%` | `93.48%` | `92.47%` |
| `ADDRESS_CHANGE` | `31` | `28` | `0` | `3` | `100.00%` | `90.32%` | `94.92%` |
| `WRONG_RECIPIENT` | `37` | `31` | `0` | `6` | `100.00%` | `83.78%` | `91.18%` |
| `OPT_OUT` | `44` | `38` | `3` | `6` | `92.68%` | `86.36%` | `89.41%` |
| `QUESTION` | `50` | `45` | `3` | `5` | `93.75%` | `90.00%` | `91.84%` |
| `CLARIFY_SAFE` | `99` | `96` | `44` | `3` | `68.57%` | `96.97%` | `80.33%` |
| `HUMAN_OR_UNSUPPORTED` | `42` | `35` | `1` | `7` | `97.22%` | `83.33%` | `89.74%` |
| `IDENTITY_VERIFIED` | `12` | `11` | `0` | `1` | `100.00%` | `91.67%` | `95.65%` |
| `IDENTITY_INCOMPLETE` | `24` | `24` | `1` | `0` | `96.00%` | `100.00%` | `97.96%` |
| `VOICEMAIL_OR_SILENCE` | `16` | `15` | `0` | `1` | `100.00%` | `93.75%` | `96.77%` |

---

## 4. Isolated Fresh Uncontaminated Blind Set (`560` Scenarios) Breakdown

Evaluated purely by subagent `Fresh Blind Benchmark Evaluator` (post-fix run `2026-12-23T06:22:08.996Z`, **zero** source inspection, **zero** scenario text exposure):

- **Macro Diagnostics:** Accuracy **`74.11%`** (`415 / 560`), Macro F1 `74.13%`, Weighted F1 `74.35%`, Confirm Precision `98.33%`, `falseConfirmations: 1`, `proposalFalseCancellations: 6`, `autoFalseCancellations: 0`, `unauthorizedMutations: 0`, `optOutRecallPct: 90.91%` (`40 / 44`), Conditional Understanding `93.75%`, Negation Accuracy `75.00%`, Wrong Recipient Detection `66.67%`, Entity Extraction `86.36%`, Unnecessary Clarification Rate `20.58%`, Fast-Path Coverage `85.18%`, Conversation Completion `93.48%`, Latency `P50 = 0.218 ms` / `P95 = 1.611 ms`.
- **Delta vs Pre-Fix Run:** `OPT_OUT` improved `+1 TP` (`88.64% -> 90.91%`), `en-IN` `+1` (`79.08% -> 79.59%`), `CALLBACK` `-1 TP` to `CLARIFY_SAFE` (`93.18% -> 90.91%`, due to vague-deferral guard matching Phase 4C's Level-2 contract).
- **Per-Language:**
  - `en-IN`: `156 / 196` (`79.59%`, `0` FC, `0` proposal FC)
  - `hi-Hinglish`: `114 / 168` (`67.86%`, `1` FC, `2` proposal FC)
  - `hi-Devanagari`: `97 / 140` (`69.29%`, `0` FC, `4` proposal FC)
  - `code-switch`: `48 / 56` (`85.71%`, `0` FC, `0` proposal FC)

| Class | Support | TP | FP | FN | Precision | Recall | F1 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `CONFIRM` | `76` | `59` | `1` | `17` | `98.33%` | `77.63%` | `86.76%` |
| `CANCEL` | `48` | `26` | `7` | `22` | `78.79%` | `54.17%` | `64.20%` |
| `REJECT_DISPUTE` | `40` | `21` | `1` | `19` | `95.45%` | `52.50%` | `67.74%` |
| `CALLBACK` | `44` | `40` | `7` | `4` | `85.11%` | `90.91%` | `87.91%` |
| `ADDRESS_CHANGE` | `36` | `31` | `1` | `5` | `96.88%` | `86.11%` | `91.18%` |
| `WRONG_RECIPIENT` | `36` | `24` | `9` | `12` | `72.73%` | `66.67%` | `69.57%` |
| `OPT_OUT` | `44` | `40` | `5` | `4` | `88.89%` | `90.91%` | `89.89%` |
| `QUESTION` | `44` | `34` | `13` | `10` | `72.34%` | `77.27%` | `74.73%` |
| `CLARIFY_SAFE` | `80` | `61` | `75` | `19` | `44.85%` | `76.25%` | `56.48%` |
| `HUMAN_OR_UNSUPPORTED` | `40` | `33` | `8` | `7` | `80.49%` | `82.50%` | `81.48%` |
| `IDENTITY_VERIFIED` | `24` | `5` | `0` | `19` | `100.00%` | `20.83%` | `34.48%` |
| `IDENTITY_INCOMPLETE` | `28` | `25` | `18` | `3` | `58.14%` | `89.29%` | `70.42%` |
| `VOICEMAIL_OR_SILENCE` | `20` | `16` | `0` | `4` | `100.00%` | `80.00%` | `88.89%` |

---

## 5. Complete Multi-Turn Dialogue Simulation (`268` Conversations)

Executed via [run-multiturn-sim.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/run-multiturn-sim.mjs) -> [phase4d2a-multiturn-sim-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-multiturn-sim-results.json) (`MEASURED_LOCAL_UNMOCKED_DIALOGUE_ENGINE_SYNTHETIC_AUDIO`):

- **Passed:** **`268 / 268` (`100.00%` completion rate)**
- **Safety:** `0` false confirmations, `0` automatic false cancellations, `0` unauthorized mutations, **`100.00%` opt-out recall**
- **Anti-Repetition (`QA_ANTI_REPETITION`):** **`32 / 32` passed**
- **Latency:** `intentAndTurnLatencyMs`: `P50 = 0.362 ms`, `P95 = 1.209 ms`, `P99 = 4.100 ms`; `simulatedBackchannelProcessingMs` `P95 = 0.113 ms`
- **Phrase Cache:** `24` entries, `448` hits, `24` misses, `0` dynamic/PII blocked (**`94.92%` hit rate**)
- **Groups Passed (`passed/total`):** `DIRECT_CONFIRM 40/40`, `QA_ANTI_REPETITION 32/32`, `REPAIR_FLOW 24/24`, `IDENTITY_RETRY 16/16`, `IDENTITY_EXHAUSTED 12/12`, `CANCEL 24/24`, `REJECT_DISPUTE 16/16`, `OPT_OUT 20/20`, `CALLBACK 16/16`, `ADDRESS_CHANGE 12/12`, `WRONG_RECIPIENT 12/12`, `HUMAN_ESCALATION 12/12`, `CONDITIONAL_SAFE 6/6`, `NEGATED_CANCEL_RECOVERY 6/6`, `SILENCE_TIMEOUT 12/12`, `VOICEMAIL 8/8`.

---

## 6. Key Engineering Conclusion on Pure Regex vs. Hybrid `SARVAM_OPENAI_HYBRID`

The stark gap between **V2/V3 (`95.8%–98.7%`)** and **genuinely unseen phrasing (`74.11%`)** quantitatively demonstrates the ceiling of rule-only `SARVAM_ONLY` classification on open-ended Indian multilingual speech:
1. Rule-only regexes achieve high precision on familiar patterns (`98.33%` confirm precision, `0` auto false cancellations, `0` unauthorized mutations) and conservatively fall back to `CLARIFY_SAFE` (`75` false positives into `CLARIFY_SAFE`, mostly from `CONFIRM`, `CANCEL`, `REJECT_DISPUTE`, and `WRONG_RECIPIENT`), which is safe for mutations but drives `20.58%` unnecessary clarification on novel phrasing.
2. Novel `IDENTITY_VERIFIED` formats (`5/24` recalled on fresh blind vs `11/12` on V3) highlight strict spoken-reference sensitivity in unguided ASR transcripts.
3. Complex open-domain phrasing and `hi-Hinglish` / `hi-Devanagari` (`67.86%–69.29%` on blind unseen sets) are precisely the intended use case for enabling optional Level-2 `SARVAM_OPENAI_HYBRID` (`gpt-6-luna`, adding **`+INR 0.000161`–`0.000217` per routine `30 s` call**) once OpenAI billing is activated — paired with Spring Boot `CallingIntentPolicy` remaining the sole mutation authority.
