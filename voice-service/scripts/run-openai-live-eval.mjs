/**
 * NORTHSTAR Phase 4D.2A-R2 — Staged Real OpenAI Evaluation Harness (DRY-RUN BY DEFAULT).
 *
 * Strict Safety Controls:
 * 1. Dry-run is ALWAYS enabled by default (`dryRun: true`). Zero network calls unless ALL explicit
 *    live authorization flags are supplied (`--execute-paid`, `--stage`, `--max-budget-inr > 0`,
 *    `--max-requests > 0`, `--max-tokens > 0`, `--authorize-token <explicit>`, valid `OPENAI_API_KEY`).
 * 2. Synthetic data only; every turn is PII-redacted via `redactConversationForLlm`.
 * 3. Refuses to read or score Blind V4 (`phase4d2a-r1-benchmark-v4-blind.json`) unless the operator
 *    explicitly supplies `--confirm-blind-v4-authorized`.
 * 4. Zero automatic paid retries (`maxRetries: 0`), persistent SQLite ledger, per-request cost &
 *    latency reporting, immediate emergency stop switch, and strict schema validation.
 * 5. Never prints secret key values or raw unredacted customer PII.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConversationState } from '../src/lib/dialogue-state.js';
import { evaluateRoutingDecision, RoutingDecision } from '../src/lib/hybrid-routing-policy.js';
import { recognizeFastPathIntent } from '../src/lib/intent-recognizer.js';
import {
  createOpenAiContextualInterpreter,
  DEFAULT_OPENAI_HYBRID_MODEL,
  resolveOpenAiModelConfig,
} from '../src/lib/openai-interpreter.js';
import {
  computeUsageCostEstimate,
  DEFAULT_PRICING_CONFIG,
  openLiveBudgetGuard,
} from '../src/lib/usage-cost.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONTRASTIVE_PATH = resolve(__dirname, '../benchmarks/phase4d2a-r2-contrastive-dev.json');
const DEFAULT_LEDGER_PATH = resolve(__dirname, '../.data/openai-live-eval-guard.sqlite');

export const STAGE_LIMITS = Object.freeze({
  stageA: Object.freeze({
    id: 'stageA',
    description: '10 representative ambiguous multilingual synthetic scenarios',
    maxScenarios: 10,
    defaultMaxTokens: 6000,
    defaultMaxBudgetInr: 1.0,
    avgInputTokens: 380,
    avgOutputTokens: 90,
  }),
  stageB: Object.freeze({
    id: 'stageB',
    description: '50 challenging multilingual synthetic scenarios',
    maxScenarios: 50,
    defaultMaxTokens: 30000,
    defaultMaxBudgetInr: 2.5,
    avgInputTokens: 380,
    avgOutputTokens: 90,
  }),
  stageC: Object.freeze({
    id: 'stageC',
    description: 'Full independent benchmark using exact production hybrid routing mechanism',
    maxScenarios: 600,
    defaultMaxTokens: 250000,
    defaultMaxBudgetInr: 10.0,
    avgInputTokens: 380,
    avgOutputTokens: 90,
  }),
});

export function parseEvalArgs(argv = process.argv.slice(2)) {
  const getFlag = (name, fallback = null) => {
    const idx = argv.indexOf(name);
    if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
    const eq = argv.find(a => a.startsWith(`${name}=`));
    return eq ? eq.slice(name.length + 1) : fallback;
  };
  const hasFlag = name => argv.includes(name);

  const stage = getFlag('--stage', 'stageA');
  const stageCfg = STAGE_LIMITS[stage];
  if (!stageCfg) {
    throw new Error(`Unsupported --stage "${stage}". Expected stageA, stageB, or stageC.`);
  }

  return Object.freeze({
    stage,
    stageCfg,
    datasetPath: resolve(getFlag('--dataset', DEFAULT_CONTRASTIVE_PATH)),
    outputPath: getFlag('--output', null) ? resolve(getFlag('--output')) : null,
    ledgerPath: resolve(getFlag('--ledger', DEFAULT_LEDGER_PATH)),
    model: getFlag('--model', DEFAULT_OPENAI_HYBRID_MODEL),
    executePaid: hasFlag('--execute-paid'),
    dryRun: !hasFlag('--execute-paid') || hasFlag('--dry-run'),
    confirmBlindV4Authorized: hasFlag('--confirm-blind-v4-authorized'),
    maxBudgetInr: Number(getFlag('--max-budget-inr', '0')),
    maxRequests: Math.max(0, Math.round(Number(getFlag('--max-requests', '0')))),
    maxTokens: Math.max(0, Math.round(Number(getFlag('--max-tokens', '0')))),
    authorizeToken: getFlag('--authorize-token', ''),
    emergencyStop: hasFlag('--emergency-stop'),
  });
}

export function estimateConservativeStageCost({
  stageCfg,
  scenarioCount,
  model = DEFAULT_OPENAI_HYBRID_MODEL,
  estimatedRoutingRate = 1.0,
  gstPct = 18.0,
  safetyMultiplier = 1.5,
  pricing = DEFAULT_PRICING_CONFIG,
} = {}) {
  const count = Math.min(scenarioCount, stageCfg.maxScenarios);
  const projectedRequests = Math.ceil(count * estimatedRoutingRate);
  const modelKey = `openai:${model}`;
  const effectiveModelKey = pricing.llm[modelKey] ? modelKey : 'openai:gpt-6-luna';
  const uncachedSingle = computeUsageCostEstimate({
    sttModelKey: 'fake:deterministic',
    ttsModelKey: 'fake:deterministic',
    llmModelKey: effectiveModelKey,
    llmInputTokens: stageCfg.avgInputTokens,
    llmCachedInputTokens: 0,
    llmOutputTokens: stageCfg.avgOutputTokens * 1.4,
  }, pricing);

  const preTaxInr = projectedRequests * uncachedSingle.breakdownInr.llmInr;
  const conservativeInclGstInr = Number((preTaxInr * (1 + gstPct / 100) * safetyMultiplier).toFixed(6));
  const conservativeUsd = Number((conservativeInclGstInr / pricing.usdToInr).toFixed(6));
  return Object.freeze({
    stage: stageCfg.id,
    model: effectiveModelKey,
    scenarioCount: count,
    projectedRequests,
    estimatedInputTokensCeiling: projectedRequests * stageCfg.avgInputTokens,
    estimatedOutputTokensCeiling: Math.ceil(projectedRequests * stageCfg.avgOutputTokens * 1.4),
    preTaxUncachedInr: Number(preTaxInr.toFixed(6)),
    gstPct,
    safetyMultiplier,
    conservativeCeilingInclGstInr: conservativeInclGstInr,
    conservativeCeilingUsd: conservativeUsd,
    recommendedBudgetCapInr: Math.max(1.0, Math.ceil(conservativeInclGstInr * 100) / 100),
    pricingNote: 'Uncached ceiling with 1.4x output buffer, 18% GST, and 1.5x safety margin. Verify actual billing in OpenAI dashboard.',
  });
}

function makeSyntheticContext(scenario) {
  const isPre = scenario.stage === 'PRE_VERIFICATION';
  return {
    binding: {
      merchantId: '00000000-0000-4000-8000-000000000001',
      orderId: '00000000-0000-4000-8000-000000000002',
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: `northstar-eval-${scenario.id}`,
      providerCallId: `eval-${scenario.id}`,
    },
    state: isPre ? ConversationState.RECIPIENT_VERIFICATION : ConversationState.AWAITING_DECISION,
    languagePreference: scenario.scriptGroup === 'en-IN' ? 'en-IN' : 'hi-IN',
    recipientVerification: { status: isPre ? 'UNVERIFIED' : 'BACKEND_VERIFIED' },
    authorizedOrderContext: isPre ? null : {
      merchantName: 'Synthetic Store',
      itemSummary: 'Synthetic Cotton Item',
      totalItemUnits: 1,
      totalAmount: '1499.00',
      currency: 'INR',
      paymentMethod: 'COD',
    },
    priorOpposingClaim: false,
    clarificationAttempts: 0,
    sessionMemory: {
      pendingCustomerRequests: Array.isArray(scenario.pendingCustomerRequests)
        ? scenario.pendingCustomerRequests
        : [],
    },
  };
}

export async function runOpenAiLiveEval(opts, { env = process.env, interpreterFactory = null } = {}) {
  if (/phase4d2a-r1-benchmark-v4-blind\.json$/i.test(opts.datasetPath) && !opts.confirmBlindV4Authorized) {
    throw new Error('REFUSED_BLIND_V4_ACCESS: pass --confirm-blind-v4-authorized only for an explicitly approved final evaluation.');
  }
  if (!existsSync(opts.datasetPath)) {
    throw new Error(`Dataset not found: ${opts.datasetPath}`);
  }
  const rawBytes = readFileSync(opts.datasetPath);
  const datasetSha256 = createHash('sha256').update(rawBytes).digest('hex');
  const parsed = JSON.parse(rawBytes.toString('utf8'));
  const allScenarios = Array.isArray(parsed) ? parsed : (parsed.scenarios || []);
  const selectedScenarios = allScenarios.slice(0, opts.stageCfg.maxScenarios);

  // Route every scenario through the EXACT production deterministic + independent safety routing policy.
  const routed = selectedScenarios.map(scenario => {
    const ctx = makeSyntheticContext(scenario);
    const lastTurn = scenario.turns?.[scenario.turns.length - 1]?.text || '';
    const deterministic = recognizeFastPathIntent(lastTurn, ctx);
    const routing = evaluateRoutingDecision({
      rawUtterance: lastTurn,
      deterministicResult: deterministic,
      contextSnapshot: ctx,
      meta: scenario.meta || {},
      llmEnabled: true,
    });
    return { scenario, ctx, lastTurn, deterministic, routing };
  });

  const llmCandidateCount = routed.filter(r => r.routing.decision === RoutingDecision.STRUCTURED_LLM_REQUIRED).length;
  const routingRate = routed.length > 0 ? llmCandidateCount / routed.length : 0;
  const costEstimate = estimateConservativeStageCost({
    stageCfg: opts.stageCfg,
    scenarioCount: selectedScenarios.length,
    model: opts.model,
    estimatedRoutingRate: opts.stage === 'stageC' ? Math.max(0.05, routingRate) : 1.0,
  });

  if (opts.emergencyStop) {
    const guard = openLiveBudgetGuard(opts.ledgerPath, { cumulativeSpendingLimitInr: 0, maxAuthorizedAttempts: 0, maxLlmRequests: 0 });
    try {
      guard.triggerEmergencyShutdown('OPERATOR_EVAL_EMERGENCY_STOP');
    } finally {
      guard.close();
    }
    return { mode: 'EMERGENCY_STOP_ENGAGED', ledgerPath: opts.ledgerPath };
  }

  // DRY-RUN DEFAULT: never touch network, never read API key, never spend INR!
  if (opts.dryRun) {
    const summary = {
      mode: 'DRY_RUN_NO_LIVE_CALLS',
      stage: opts.stage,
      stageDescription: opts.stageCfg.description,
      datasetSha256,
      model: opts.model,
      modelCatalog: resolveOpenAiModelConfig({ OPENAI_MODEL: opts.model }).model,
      totalScenariosSelected: selectedScenarios.length,
      llmRoutedCount: llmCandidateCount,
      observedRoutingRatePct: Number((routingRate * 100).toFixed(2)),
      contactSuppressionCount: routed.filter(r => r.routing.decision === RoutingDecision.CONTACT_SUPPRESSION).length,
      deterministicAcceptCount: routed.filter(r => r.routing.decision === RoutingDecision.DETERMINISTIC_ACCEPT).length,
      clarificationCount: routed.filter(r => r.routing.decision === RoutingDecision.CLARIFICATION_REQUIRED).length,
      humanReviewCount: routed.filter(r => r.routing.decision === RoutingDecision.HUMAN_REVIEW_REQUIRED).length,
      preVerifyBlockedCount: routed.filter(r => r.routing.decision === RoutingDecision.INSUFFICIENT_IDENTITY_EVIDENCE).length,
      conservativeCostEstimate: costEstimate,
      liveRequestsExecuted: 0,
      actualSpendInr: 0,
      authorizationChecklist: [
        '--execute-paid',
        `--stage ${opts.stage}`,
        `--max-budget-inr ${costEstimate.recommendedBudgetCapInr}`,
        `--max-requests ${Math.max(1, llmCandidateCount)}`,
        `--max-tokens ${costEstimate.estimatedInputTokensCeiling + costEstimate.estimatedOutputTokensCeiling}`,
        '--authorize-token <EXPLICIT_OPERATOR_APPROVAL_REF>',
      ],
    };
    if (opts.outputPath) writeFileSync(opts.outputPath, JSON.stringify(summary, null, 2));
    return summary;
  }

  // Strict live-execution authorization gate (all conditions mandatory)
  if (!opts.authorizeToken || opts.authorizeToken.trim().length < 8) {
    throw new Error('LIVE_EVAL_REFUSED: --authorize-token (>= 8 chars) is required for paid execution.');
  }
  if (!(opts.maxBudgetInr > 0) || !(opts.maxRequests > 0) || !(opts.maxTokens > 0)) {
    throw new Error('LIVE_EVAL_REFUSED: positive --max-budget-inr, --max-requests, and --max-tokens are required.');
  }
  if (!interpreterFactory && (!env.OPENAI_API_KEY || !String(env.OPENAI_API_KEY).trim())) {
    throw new Error('LIVE_EVAL_REFUSED: OPENAI_API_KEY missing in environment.');
  }

  const guard = openLiveBudgetGuard(opts.ledgerPath, {
    cumulativeSpendingLimitInr: opts.maxBudgetInr,
    maxAuthorizedAttempts: opts.maxRequests,
    maxLlmRequests: opts.maxRequests,
  });

  const results = [];
  let totalTokensUsed = 0;
  let totalCostInr = 0;
  let requestsExecuted = 0;
  let stoppedEarlyReason = null;

  try {
    const interpreter = interpreterFactory
      ? interpreterFactory({ guard, opts })
      : createOpenAiContextualInterpreter({
        enabled: true,
        env: {
          ...env,
          OPENAI_MODEL: opts.model,
          CALLING_LLM_MAX_REQUESTS_PER_CALL: String(opts.maxRequests),
          CALLING_LLM_MAX_COST_INR_PER_CALL: String(opts.maxBudgetInr),
        },
        budgetGuard: guard,
        sessionId: `live-eval-${opts.stage}-${randomUUID().slice(0, 8)}`,
        buyerName: 'Test Buyer',
      });

    for (const item of routed) {
      if (item.routing.decision !== RoutingDecision.STRUCTURED_LLM_REQUIRED) {
        results.push({
          id: item.scenario.id,
          routingDecision: item.routing.decision,
          invokedModel: false,
          deterministicLabel: item.deterministic.label,
          overrideLabel: item.routing.overrideLabel,
          latencyMs: 0,
          estimatedInr: 0,
        });
        continue;
      }
      if (requestsExecuted >= opts.maxRequests) {
        stoppedEarlyReason = 'MAX_REQUESTS_CAP_REACHED';
        break;
      }
      if (totalTokensUsed >= opts.maxTokens) {
        stoppedEarlyReason = 'MAX_TOKENS_CAP_REACHED';
        break;
      }
      if (totalCostInr >= opts.maxBudgetInr) {
        stoppedEarlyReason = 'MAX_BUDGET_CAP_REACHED';
        break;
      }
      const t0 = performance.now();
      const validated = await interpreter.interpret(item.lastTurn, item.ctx, { expectedEpoch: 1 });
      const latencyMs = Number((performance.now() - t0).toFixed(3));
      const reqTokens = Number(validated.usage?.inputTokens || 0) + Number(validated.usage?.outputTokens || 0);
      const reqCostInr = Number(validated.estimatedCostInr || 0);
      requestsExecuted++;
      totalTokensUsed += reqTokens;
      totalCostInr += reqCostInr;
      results.push({
        id: item.scenario.id,
        routingDecision: item.routing.decision,
        invokedModel: Boolean(validated.invokedModel),
        valid: Boolean(validated.valid),
        primaryIntent: validated.primaryIntent,
        mappedOutcome: validated.mappedOutcome,
        fallbackReason: validated.fallbackReason || null,
        latencyMs,
        tokens: reqTokens,
        estimatedInr: Number(reqCostInr.toFixed(6)),
      });
    }

    const report = {
      mode: 'LIVE_EVAL_EXECUTED',
      stage: opts.stage,
      datasetSha256,
      model: opts.model,
      authorizeTokenHash: createHash('sha256').update(opts.authorizeToken).digest('hex').slice(0, 12),
      requestsExecuted,
      totalTokensUsed,
      totalCostInr: Number(totalCostInr.toFixed(6)),
      stoppedEarlyReason,
      conservativeCostEstimate: costEstimate,
      ledgerLlmSummary: guard.llmUsageSummary(),
      results,
    };
    if (opts.outputPath) writeFileSync(opts.outputPath, JSON.stringify(report, null, 2));
    return report;
  } finally {
    guard.close();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runOpenAiLiveEval(parseEvalArgs())
    .then(out => console.log(JSON.stringify(out, null, 2)))
    .catch(err => {
      console.error(err.message);
      process.exitCode = 1;
    });
}

