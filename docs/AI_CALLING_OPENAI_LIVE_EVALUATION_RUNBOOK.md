# NORTHSTAR — OpenAI Live Evaluation Runbook (`gpt-6-luna`)

**Phase:** 4D.2A-R2  
**Date:** 26 December 2026 (Asia/Kolkata)  
**Harness Script:** [run-openai-live-eval.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/scripts/run-openai-live-eval.mjs)  
**Current Billing Status:** `INACTIVE` — **zero live requests authorized or executed in Phase 4D.2A-R2**.

> [!CAUTION]
> **Strict Authorization Rule:** Every paid stage (`Stage A`, `Stage B`, `Stage C`) requires **separate, explicit human authorization** after OpenAI billing is activated and `OPENAI_API_KEY` is placed only inside the ACL-restricted non-OneDrive file `%LOCALAPPDATA%\Northstar\openai-hybrid.env`. Never commit keys, pass keys on CLI logs, or run Blind V4 (`phase4d2a-r1-benchmark-v4-blind.json`) without explicit approval.

---

## 1. Built-In Safety Controls

- **Dry-run by default:** Omitting `--execute-paid` (or adding `--dry-run`) performs zero network calls, never reads `OPENAI_API_KEY`, writes zero ledger spend, and outputs conservative USD/INR cost estimates plus the exact checklist flags.
- **Blind V4 access guard:** Passing `phase4d2a-r1-benchmark-v4-blind.json` exits with `REFUSED_BLIND_V4_ACCESS` unless `--confirm-blind-v4-authorized` is explicitly passed.
- **Synthetic data + PII redaction:** Every turn passes through `redactConversationForLlm()` inside `openai-interpreter.js` using synthetic order context (`Synthetic Store`, `INR 1499.00`).
- **Pre-verification hard block:** Both `evaluateRoutingDecision()` and `openai-interpreter.js` block LLM invocation before recipient verification (`PRE_VERIFY_LLM_FORBIDDEN`).
- **Hard caps & zero retries:** `maxRetries: 0`, mandatory positive `--max-budget-inr`, `--max-requests`, `--max-tokens`, and `--authorize-token` (`>= 8` chars), enforced against an isolated SQLite ledger (`voice-service/.data/openai-live-eval-guard.sqlite`, separate from historical `live-budget-guard.sqlite`).
- **Emergency stop:** `--emergency-stop` immediately trips `emergency_shutdown = 1` in the evaluation SQLite ledger.

---

## 2. Dry-Run Verification & Conservative Cost Estimates (Measured Offline)

Pricing baseline: `openai:gpt-6-luna` (`$0.10/1M` input, `$0.50/1M` output, `2026-12-20`, USD/INR `85.5`), **uncached ceiling** with **`1.4×` output buffer**, **`18%` GST**, and **`1.5×` safety margin**:

| Stage | Description | Dataset Used (Dry-Run) | Scenarios Selected | Routed to LLM | Conservative Ceiling (USD) | Conservative Ceiling (INR incl. GST) | Recommended Cap (INR) |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **Stage A** | 10 representative ambiguous scenarios | `phase4d2a-r2-contrastive-dev.json` | `10` | `1` *(100% bound modeled)* | `$0.001788` | **`INR 0.152857`** | `INR 1.00` |
| **Stage B** | 50 challenging multilingual scenarios | `phase4d2a-r2-contrastive-dev.json` | `50` | `16` *(100% bound modeled)* | `$0.008939` | **`INR 0.764286`** | `INR 1.00` |
| **Stage C** | Full production-routing benchmark | `phase4d2a-benchmark-v3-fresh-heldout.json` *(inspected)* | `560` | `111` (`19.82%`) | `$0.019845` | **`INR 1.696715`** | `INR 1.70` |

*Note:* For Stage A and Stage B, the harness conservatively prices `100%` of selected scenarios (`10` and `50` requests respectively) even when fewer route to the LLM. Actual spend on `gpt-6-luna` with prompt caching is typically far lower; verify real invoices directly in the OpenAI dashboard.

---

## 3. Step-by-Step Authorized Execution Procedure

### Step 0 — Dry-Run Preview (Always Free)

```powershell
Set-Location C:\Users\kanav\OneDrive\Desktop\Northstar-v2\voice-service
node scripts\run-openai-live-eval.mjs --stage stageA --dataset benchmarks\phase4d2a-r2-contrastive-dev.json
node scripts\run-openai-live-eval.mjs --stage stageB --dataset benchmarks\phase4d2a-r2-contrastive-dev.json
node scripts\run-openai-live-eval.mjs --stage stageC --dataset benchmarks\phase4d2a-benchmark-v3-fresh-heldout.json
```

### Step 1 — Pre-Flight Approval Checklist (Before Any Paid Call)

1. Confirm OpenAI billing is active and set a hard monthly spend limit in the OpenAI dashboard.
2. Verify `OPENAI_API_KEY` is populated only in `%LOCALAPPDATA%\Northstar\openai-hybrid.env` (never in repo `.env` files).
3. Record explicit operator authorization reference (e.g. `APPR-LLM-STAGEA-2026-XX`).
4. Confirm `voice-service/.data/live-budget-guard.sqlite` (`INR 0.877787` historical Voice Lab spend) is **not** passed as `--ledger`.

### Step 2 — Stage A (10 Scenarios, Cap `INR 1.00`)

```powershell
# Load OPENAI_API_KEY into the current shell ONLY from %LOCALAPPDATA%\Northstar\openai-hybrid.env
node scripts\run-openai-live-eval.mjs `
  --execute-paid `
  --stage stageA `
  --dataset benchmarks\phase4d2a-r2-contrastive-dev.json `
  --max-budget-inr 1.00 `
  --max-requests 10 `
  --max-tokens 5060 `
  --authorize-token <EXPLICIT_STAGEA_APPROVAL_REF> `
  --output benchmarks\live-eval-stageA-results.json
```

**Review Gate A -> B:** Confirm `0` schema validation errors, acceptable `gpt-6-luna` TTFT/total latency, `0` leaked PII tokens in output, and ledger spend matching OpenAI dashboard.

### Step 3 — Stage B (50 Scenarios, Cap `INR 1.00` — Separate Authorization)

```powershell
node scripts\run-openai-live-eval.mjs `
  --execute-paid `
  --stage stageB `
  --dataset benchmarks\phase4d2a-r2-contrastive-dev.json `
  --max-budget-inr 1.00 `
  --max-requests 20 `
  --max-tokens 25300 `
  --authorize-token <EXPLICIT_STAGEB_APPROVAL_REF> `
  --output benchmarks\live-eval-stageB-results.json
```

**Review Gate B -> C:** Inspect accuracy on `hi-Hinglish`, `ADDRESS_WITH_CONFIRM`, `CONDITIONAL_CONFIRM`, `OPT_OUT_AMBIGUOUS`, and `PAYMENT_QUESTION_WITH_CONFIRM`. Confirm `0` false confirmations and `0` unauthorized mutations after independent gate validation.

### Step 4 — Stage C (Full Benchmark with Production Routing — Separate Authorization)

Run first on inspected `fresh-560` (`INR 1.70` cap, `111` routed requests):

```powershell
node scripts\run-openai-live-eval.mjs `
  --execute-paid `
  --stage stageC `
  --dataset benchmarks\phase4d2a-benchmark-v3-fresh-heldout.json `
  --max-budget-inr 1.70 `
  --max-requests 111 `
  --max-tokens 56166 `
  --authorize-token <EXPLICIT_STAGEC_FRESH560_REF> `
  --output benchmarks\live-eval-stageC-fresh560-results.json
```

**Blind Benchmark V4 Unsealing Rule:** Execute Stage C on `benchmarks\phase4d2a-r1-benchmark-v4-blind.json` **only once** as the final independent evaluation with `--confirm-blind-v4-authorized` and explicit operator approval. After Blind V4 errors are inspected for engineering fixes, V4 must be reclassified as a regression set and replaced with a newly authored blind V5 suite.

---

## 4. Emergency Stop & Post-Run Audit

Engage immediate shutdown at any time:

```powershell
node scripts\run-openai-live-eval.mjs --stage stageA --emergency-stop
```

Inspect the isolated SQLite evaluation ledger read-only after every run:

```powershell
node -e "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync('.data/openai-live-eval-guard.sqlite', { readOnly: true }); console.log('control=', db.prepare('SELECT * FROM budget_control').all()); console.log('llmEvents=', db.prepare('SELECT count(*) as c, coalesce(sum(estimated_inr),0) as s FROM llm_usage_events').all()); db.close();"
```

Always clear `OPENAI_API_KEY` from the PowerShell session (`Remove-Item Env:OPENAI_API_KEY`) immediately after finishing evaluation.
