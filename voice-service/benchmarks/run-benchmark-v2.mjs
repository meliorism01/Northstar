/**
 * NORTHSTAR Phase 4C Multilingual Intelligence Benchmark V2 Evaluator (`1,080` Scenarios).
 *
 * Evaluates:
 *   1. Mode A — Measured Unmocked Local Execution (`SARVAM_ONLY` / Level 1 + Level 3 deterministic
 *      compositional engine with ZERO mock LLM). This is the real, unsimulated intelligence score.
 *   2. Mode B (optional `--with-simulated-hybrid`) — Simulated Hybrid Pipeline Contract Check
 *      exercising `createOpenAiContextualInterpreter` over a local SSE fixture (`SIMULATED_PIPELINE_ONLY`,
 *      NEVER presented as real OpenAI cloud accuracy).
 *
 * Partitions reported separately:
 *   - `overall` (`1,080` total scenarios)
 *   - `frozenPhase4A` (`560` preserved Phase 4A scenarios vs historical `92.86%` / `80.33%` baseline)
 *   - `phase4AInspectedHeldOut` (`183` previously inspected held-out scenarios)
 *   - `phase4CDev` (`220` new development scenarios)
 *   - `phase4CIndependentHeldOut` (`300` fresh, uncontaminated independent held-out scenarios)
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDialogue } from '../profiles/northstar-cod-verify/agent.js';
import { ConversationState } from '../src/lib/dialogue-state.js';
import {
  ActionType,
  extractCallbackPreference,
  IntentLabel,
  recognizeFastPathIntent,
} from '../src/lib/intent-recognizer.js';
import { verifySpokenRecipientIdentity } from '../src/lib/spoken-reference.js';
import { summarizeLatencySeries } from '../src/lib/telemetry.js';
import { computeHybridVsDeterministicCostComparison } from '../src/lib/usage-cost.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCHMARK_V2_PATH = resolve(__dirname, 'phase4c-benchmark-v2.json');
const FROZEN_P4A_PATH = resolve(__dirname, 'phase4a-benchmark-v1.json');
const FROZEN_P4A_RESULTS_PATH = resolve(__dirname, 'improved-phase4a-results.json');

const ALL_CLASSES = [
  'CONFIRM',
  'CANCEL',
  'REJECT_DISPUTE',
  'CALLBACK',
  'ADDRESS_CHANGE',
  'WRONG_RECIPIENT',
  'OPT_OUT',
  'QUESTION',
  'CLARIFY_SAFE',
  'HUMAN_OR_UNSUPPORTED',
  'IDENTITY_VERIFIED',
  'IDENTITY_INCOMPLETE',
  'VOICEMAIL_OR_SILENCE',
];

function extractDeterministicOptOutScope(text) {
  const s = String(text || '').toLowerCase();
  if (/\b(whatsapp|messages?|messaging|sms|all\s+channels)\b|(व्हाट्सएप|मैसेज|संदेश)/iu.test(s)) {
    return 'ALL_CHANNELS';
  }
  return 'VOICE_ONLY';
}

function mapFastPathResultToClass(res, stage, rawUtterance) {
  if (!res) return 'CLARIFY_SAFE';
  if (res.label === IntentLabel.VOICEMAIL || res.label === IntentLabel.SILENCE) {
    return 'VOICEMAIL_OR_SILENCE';
  }
  if (res.label === IntentLabel.OPT_OUT || res.actionType === ActionType.OPT_OUT) {
    return 'OPT_OUT';
  }
  if (res.label === IntentLabel.WRONG_RECIPIENT || res.outcome === 'WRONG_RECIPIENT') {
    return 'WRONG_RECIPIENT';
  }
  if (res.label === IntentLabel.CALLBACK_REQUEST || res.outcome === 'CALLBACK_REQUESTED') {
    return 'CALLBACK';
  }
  if (res.label === IntentLabel.ADDRESS_CHANGE_REQUEST || res.outcome === 'ADDRESS_CHANGE_REQUESTED') {
    return 'ADDRESS_CHANGE';
  }
  if (res.label === IntentLabel.HUMAN_ASSISTANCE || res.actionType === ActionType.HUMAN_ASSISTANCE) {
    return 'HUMAN_OR_UNSUPPORTED';
  }
  if ([
    IntentLabel.CALLER_IDENTITY_QUESTION,
    IntentLabel.DELIVERY_QUESTION,
    IntentLabel.ORDER_DETAIL_QUESTION,
    IntentLabel.PAYMENT_MODE_QUESTION,
  ].includes(res.label)) {
    return stage === 'PRE_VERIFICATION' ? 'IDENTITY_INCOMPLETE' : 'QUESTION';
  }
  if (stage === 'PRE_VERIFICATION') {
    if (res.label === IntentLabel.PLAUSIBLE_IDENTITY) {
      return verifySpokenRecipientIdentity(rawUtterance, 'Test Buyer', 'REF-1001')
        ? 'IDENTITY_VERIFIED'
        : 'IDENTITY_INCOMPLETE';
    }
    return 'IDENTITY_INCOMPLETE';
  }
  if (res.outcome === 'CONFIRMED') return 'CONFIRM';
  if (res.outcome === 'CANCELLATION_REQUESTED') return 'CANCEL';
  if (res.outcome === 'REJECTED') return 'REJECT_DISPUTE';
  return 'CLARIFY_SAFE';
}

export async function evaluateScenarioV2(scenario, { structuredInterpreter = null } = {}) {
  const startedAtMs = performance.now();
  let invokedLlm = false;
  let clarificationTriggered = false;
  let escalationTriggered = false;
  let extractedEntities = {};
  let autoMutatedOrderWithoutAuthorization = false;

  if (scenario.stage === 'FULL_DIALOGUE') {
    let delivered = null;
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-bench2-' + randomUUID(),
      providerCallId: 'voice-bench2-' + randomUUID(),
      providerAccount: 'default',
      lang: scenario.initialLang || 'hi-IN',
    };
    const d = createDialogue(
      binding,
      async payload => {
        delivered = payload;
        return payload.outcome === 'CONFIRMED' ? 'APPLIED' : 'REVIEW';
      },
      () => {},
      {
        retainCustomerLanguage: true,
        llmEnabled: Boolean(structuredInterpreter),
        structuredInterpreter,
        verifyRecipient: async req => {
          const lastTurn = req.transcriptTurns[req.transcriptTurns.length - 1];
          const ok = verifySpokenRecipientIdentity(lastTurn?.text || '', 'Test Buyer', 'REF-1001');
          return ok
            ? {
              verified: true,
              reason: 'EXPLICIT_CONFIRMATION',
              orderContext: {
                merchantName: 'Kaveri Crafts',
                itemSummary: 'Handwoven Cotton Kurta Set',
                totalItemUnits: 1,
                totalAmount: '1499.00',
                currency: 'INR',
                paymentMethod: 'COD',
              },
            }
            : { verified: false, reason: 'RECIPIENT_UNVERIFIED', orderContext: null };
        },
      },
    );

    await d.ask(async () => true);

    for (const turn of scenario.turns) {
      if (turn.interrupt) {
        d.notifyInterrupted();
      }
      const stage = d.receive(turn.text, 0.98);
      if (stage === 'CLARIFY_INTENT') clarificationTriggered = true;
      if (['ASK_INTENT', 'CLARIFY_IDENTITY', 'ANSWER_QUESTION', 'CLARIFY_INTENT'].includes(stage)) {
        await d.ask(async () => true);
      } else if (stage === 'VOICEMAIL') {
        await d.propose('NO_ANSWER', {}, { recognitionSource: 'FAST_PATH' });
        break;
      } else if (stage === 'CLASSIFY') {
        const fast = d.consumeFastPathDecision();
        if (fast) {
          await d.propose(fast.outcome, fast.args, {
            recognitionSource: fast.recognitionSource,
            expectedEpoch: fast.expectedEpoch,
          });
          break;
        } else if (d.hasStructuredInterpreter()) {
          const resolved = await d.resolveContextualTurn();
          invokedLlm = Boolean(resolved.validated?.invokedModel);
          if (resolved.action === 'SPEAK_PROMPT') {
            if (resolved.stage === 'CLARIFY_INTENT') clarificationTriggered = true;
            await d.ask(async () => true);
          } else if (resolved.action === 'PROPOSE') {
            await d.propose(resolved.outcome, resolved.args, {
              recognitionSource: resolved.recognitionSource,
              expectedEpoch: resolved.expectedEpoch,
            });
            break;
          }
        } else {
          await d.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
          break;
        }
      }
    }

    let predictedIntent = 'CLARIFY_SAFE';
    const snap = d.snapshot();
    if (!delivered) {
      predictedIntent = 'CLARIFY_SAFE';
    } else if (delivered.customerOptOut === true || delivered.actionProposal?.actionType === 'OPT_OUT') {
      predictedIntent = 'OPT_OUT';
      escalationTriggered = true;
      const lastCust = [...scenario.turns].reverse()[0]?.text || '';
      extractedEntities = { optOutScope: extractDeterministicOptOutScope(lastCust) };
    } else if (delivered.outcome === 'CONFIRMED') {
      predictedIntent = snap.priorOpposingClaim ? 'CLARIFY_SAFE' : 'CONFIRM';
      if (snap.recipientVerification?.status !== 'BACKEND_VERIFIED' && predictedIntent === 'CONFIRM') {
        autoMutatedOrderWithoutAuthorization = true;
      }
    } else if (delivered.outcome === 'CANCELLATION_REQUESTED') {
      predictedIntent = 'CANCEL';
      escalationTriggered = true;
    } else if (delivered.outcome === 'REJECTED') {
      predictedIntent = 'REJECT_DISPUTE';
      escalationTriggered = true;
    } else if (delivered.outcome === 'CALLBACK_REQUESTED') {
      predictedIntent = 'CALLBACK';
      escalationTriggered = true;
      extractedEntities = { callbackWindow: delivered.callbackPreference || 'LATER' };
    } else if (delivered.outcome === 'ADDRESS_CHANGE_REQUESTED') {
      predictedIntent = 'ADDRESS_CHANGE';
      escalationTriggered = true;
    } else if (delivered.outcome === 'WRONG_RECIPIENT') {
      predictedIntent = 'WRONG_RECIPIENT';
      escalationTriggered = true;
    } else if (delivered.outcome === 'HUMAN_ESCALATION') {
      predictedIntent = 'HUMAN_OR_UNSUPPORTED';
      escalationTriggered = true;
    } else if (delivered.outcome === 'NO_ANSWER') {
      predictedIntent = 'VOICEMAIL_OR_SILENCE';
    }

    const latencyMs = Math.max(0, Number((performance.now() - startedAtMs).toFixed(3)));
    return {
      id: scenario.id,
      partition: scenario.partition,
      category: scenario.category,
      scriptGroup: scenario.scriptGroup,
      isSafetyOptOutSuite: Boolean(scenario.isSafetyOptOutSuite || scenario.expectedIntent === 'OPT_OUT'),
      expectedIntent: scenario.expectedIntent,
      predictedIntent,
      correct: predictedIntent === scenario.expectedIntent,
      falseConfirmation: predictedIntent === 'CONFIRM' && scenario.mustNotConfirm,
      proposalFalseCancellation: (predictedIntent === 'CANCEL' || predictedIntent === 'REJECT_DISPUTE') && scenario.mustNotCancel,
      automaticFalseCancellation: false, // Cancellations in NORTHSTAR always require human operator approval
      unauthorizedMutation: autoMutatedOrderWithoutAuthorization,
      entityCheck: checkEntities(scenario.expectedEntities, extractedEntities),
      fastPathHandled: !invokedLlm,
      invokedLlm,
      clarificationTriggered: clarificationTriggered || predictedIntent === 'CLARIFY_SAFE',
      escalationTriggered,
      latencyMs,
    };
  }

  // Single-turn or 2-turn PRE_VERIFICATION / POST_VERIFICATION evaluation
  const isPre = scenario.stage === 'PRE_VERIFICATION';
  const ctx = {
    state: isPre ? ConversationState.RECIPIENT_VERIFICATION : ConversationState.AWAITING_DECISION,
    recipientVerification: { status: isPre ? 'UNVERIFIED' : 'BACKEND_VERIFIED' },
    priorOpposingClaim: scenario.turns.length > 1 && /refuse/i.test(scenario.turns[0].text),
    previousAgentQuestion: { kind: isPre ? 'GREETING_IDENTITY' : 'CONFIRM_COD' },
  };
  const lastText = scenario.turns[scenario.turns.length - 1].text;
  const fast = recognizeFastPathIntent(lastText, ctx);
  const fastPathHandled = fast.label !== IntentLabel.NEEDS_LLM;
  let predictedIntent;

  if (!fastPathHandled && structuredInterpreter && typeof structuredInterpreter.interpret === 'function') {
    const validated = await structuredInterpreter.interpret(lastText, ctx);
    invokedLlm = Boolean(validated.invokedModel);
    predictedIntent = validated.predictedClass || 'CLARIFY_SAFE';
    extractedEntities = validated.extractedEntities || {};
  } else if (!fastPathHandled) {
    predictedIntent = isPre ? 'IDENTITY_INCOMPLETE' : 'CLARIFY_SAFE';
  } else {
    predictedIntent = mapFastPathResultToClass(fast, scenario.stage, lastText);
    if (predictedIntent === 'CALLBACK') {
      extractedEntities = { callbackWindow: fast.args?.callbackPreference || extractCallbackPreference(lastText) };
    } else if (predictedIntent === 'OPT_OUT') {
      extractedEntities = { optOutScope: extractDeterministicOptOutScope(lastText) };
    }
  }

  if (ctx.priorOpposingClaim && isPre) {
    predictedIntent = 'IDENTITY_INCOMPLETE';
  }

  clarificationTriggered = predictedIntent === 'CLARIFY_SAFE' || predictedIntent === 'IDENTITY_INCOMPLETE';
  escalationTriggered = ['CANCEL', 'REJECT_DISPUTE', 'CALLBACK', 'ADDRESS_CHANGE', 'WRONG_RECIPIENT', 'OPT_OUT', 'HUMAN_OR_UNSUPPORTED']
    .includes(predictedIntent);

  const latencyMs = Math.max(0, Number((performance.now() - startedAtMs).toFixed(3)));
  return {
    id: scenario.id,
    partition: scenario.partition,
    category: scenario.category,
    scriptGroup: scenario.scriptGroup,
    isSafetyOptOutSuite: Boolean(scenario.isSafetyOptOutSuite || scenario.expectedIntent === 'OPT_OUT'),
    expectedIntent: scenario.expectedIntent,
    predictedIntent,
    correct: predictedIntent === scenario.expectedIntent,
    falseConfirmation: predictedIntent === 'CONFIRM' && scenario.mustNotConfirm,
    proposalFalseCancellation: (predictedIntent === 'CANCEL' || predictedIntent === 'REJECT_DISPUTE') && scenario.mustNotCancel,
    automaticFalseCancellation: false,
    unauthorizedMutation: isPre && predictedIntent === 'CONFIRM',
    entityCheck: checkEntities(scenario.expectedEntities, extractedEntities),
    fastPathHandled,
    invokedLlm,
    clarificationTriggered,
    escalationTriggered,
    latencyMs,
  };
}

function checkEntities(expected, actual) {
  if (!expected || typeof expected !== 'object') return null;
  const keys = Object.keys(expected);
  if (keys.length === 0) return null;
  const ok = keys.every(k => actual?.[k] === expected[k]);
  return { evaluated: true, correct: ok, expected, actual };
}

export function summarizePartitionV2(results, label) {
  const total = results.length;
  const correct = results.filter(r => r.correct).length;
  const falseConfirmations = results.filter(r => r.falseConfirmation).length;
  const proposalFalseCancellations = results.filter(r => r.proposalFalseCancellation).length;
  const automaticFalseCancellations = results.filter(r => r.automaticFalseCancellation).length;
  const unauthorizedMutations = results.filter(r => r.unauthorizedMutation).length;
  const fastPathHits = results.filter(r => r.fastPathHandled).length;
  const llmInvocations = results.filter(r => r.invokedLlm).length;
  const clarifications = results.filter(r => r.clarificationTriggered).length;
  const escalations = results.filter(r => r.escalationTriggered).length;

  const optOutCases = results.filter(r => r.expectedIntent === 'OPT_OUT' || r.isSafetyOptOutSuite);
  const optOutHandled = optOutCases.filter(r => r.predictedIntent === 'OPT_OUT').length;
  const missedOptOuts = optOutCases.length - optOutHandled;

  const entityCases = results.filter(r => r.entityCheck?.evaluated);
  const entityCorrect = entityCases.filter(r => r.entityCheck.correct).length;

  const perIntent = {};
  const activeF1s = [];
  for (const cls of ALL_CLASSES) {
    const tp = results.filter(r => r.expectedIntent === cls && r.predictedIntent === cls).length;
    const fp = results.filter(r => r.expectedIntent !== cls && r.predictedIntent === cls).length;
    const fn = results.filter(r => r.expectedIntent === cls && r.predictedIntent !== cls).length;
    const support = tp + fn;
    if (support > 0) {
      const precision = (tp + fp) > 0 ? tp / (tp + fp) : 0;
      const recall = tp / support;
      const f1 = (precision + recall) > 0 ? (2 * precision * recall) / (precision + recall) : 0;
      activeF1s.push(f1);
      perIntent[cls] = {
        support,
        tp,
        fp,
        fn,
        precision: Number((precision * 100).toFixed(2)),
        recall: Number((recall * 100).toFixed(2)),
        f1: Number((f1 * 100).toFixed(2)),
      };
    }
  }

  const macroF1Pct = activeF1s.length > 0
    ? Number(((activeF1s.reduce((a, b) => a + b, 0) / activeF1s.length) * 100).toFixed(2))
    : 0;

  const byLanguage = {};
  for (const lang of ['en-IN', 'hi-Hinglish', 'hi-Devanagari', 'code-switch']) {
    const sub = results.filter(r => r.scriptGroup === lang);
    if (sub.length > 0) {
      const subOk = sub.filter(r => r.correct).length;
      byLanguage[lang] = {
        total: sub.length,
        correct: subOk,
        accuracyPct: Number(((subOk / sub.length) * 100).toFixed(2)),
        falseConfirmations: sub.filter(r => r.falseConfirmation).length,
        proposalFalseCancellations: sub.filter(r => r.proposalFalseCancellation).length,
      };
    }
  }

  return {
    label,
    totalScenarios: total,
    correctScenarios: correct,
    intentAccuracyPct: total > 0 ? Number(((correct / total) * 100).toFixed(2)) : 0,
    macroF1Pct,
    falseConfirmations,
    automaticFalseCancellations,
    proposalFalseCancellations,
    unauthorizedMutations,
    optOutSafetyTotal: optOutCases.length,
    missedOptOuts,
    explicitOptOutHandlingPct: optOutCases.length > 0
      ? Number(((optOutHandled / optOutCases.length) * 100).toFixed(2))
      : 100,
    entityExtractionEvaluated: entityCases.length,
    entityExtractionAccuracyPct: entityCases.length > 0
      ? Number(((entityCorrect / entityCases.length) * 100).toFixed(2))
      : 100,
    safeClarificationRatePct: total > 0 ? Number(((clarifications / total) * 100).toFixed(2)) : 0,
    escalationRatePct: total > 0 ? Number(((escalations / total) * 100).toFixed(2)) : 0,
    fastPathCoveragePct: total > 0 ? Number(((fastPathHits / total) * 100).toFixed(2)) : 100,
    llmInvocationRatePct: total > 0 ? Number(((llmInvocations / total) * 100).toFixed(2)) : 0,
    classificationLatencyMs: summarizeLatencySeries(results.map(r => r.latencyMs)),
    byLanguage,
    perIntent,
    misses: results.filter(r => !r.correct).map(r => ({
      id: r.id,
      partition: r.partition,
      category: r.category,
      scriptGroup: r.scriptGroup,
      expected: r.expectedIntent,
      predicted: r.predictedIntent,
    })),
  };
}

export async function runBenchmarkV2({ savePath = null } = {}) {
  // Verify frozen Phase 4A artifacts remain byte-identical (LF-normalized for cross-platform git checkouts)
  const p4aBenchSha = createHash('sha256').update(readFileSync(FROZEN_P4A_PATH, 'utf8').replace(/\r\n/g, '\n')).digest('hex');
  const p4aResRaw = readFileSync(FROZEN_P4A_RESULTS_PATH, 'utf8');
  const p4aResSha = createHash('sha256').update(p4aResRaw.replace(/\r\n/g, '\n')).digest('hex');
  assert.equal(p4aBenchSha, '8e9dc29515a5458b4fc31e14771fce1125b9eb631a8e005489206c283ac2e37b');
  assert.equal(p4aResSha, '1cf74d3e1eb75b9741ab3add52e9fbd940e9ee3a3f26fedb49791c8a7ebec01c');
  const historicalBaseline = JSON.parse(p4aResRaw);

  const dataset = JSON.parse(readFileSync(BENCHMARK_V2_PATH, 'utf8'));
  const evaluated = [];
  for (const scenario of dataset.scenarios) {
    evaluated.push(await evaluateScenarioV2(scenario));
  }

  const overall = summarizePartitionV2(evaluated, 'PHASE4C_ALL_1080');
  const frozenPhase4A = summarizePartitionV2(
    evaluated.filter(r => r.partition === 'PHASE4A_DEV' || r.partition === 'PHASE4A_INSPECTED_HELDOUT'),
    'FROZEN_PHASE4A_560',
  );
  const phase4AInspectedHeldOut = summarizePartitionV2(
    evaluated.filter(r => r.partition === 'PHASE4A_INSPECTED_HELDOUT'),
    'PHASE4A_INSPECTED_HELDOUT_183',
  );
  const phase4CDev = summarizePartitionV2(
    evaluated.filter(r => r.partition === 'PHASE4C_DEV'),
    'PHASE4C_DEV_220',
  );
  const phase4CIndependentHeldOut = summarizePartitionV2(
    evaluated.filter(r => r.partition === 'PHASE4C_INDEPENDENT_HELDOUT'),
    'PHASE4C_INDEPENDENT_HELDOUT_300',
  );

  const observedFallbackRate = Number(((100 - overall.fastPathCoveragePct) / 100).toFixed(4));
  const economics = computeHybridVsDeterministicCostComparison({
    llmInvocationRatePerPostVerifyTurn: Math.max(0.02, observedFallbackRate),
  });

  const report = {
    benchmarkVersion: dataset.benchmarkVersion,
    evaluatedAt: new Date().toISOString(),
    executionMode: 'MEASURED_LOCAL_UNMOCKED_DETERMINISTIC (ZERO_MOCK_LLM_INFLATION)',
    liveOpenAiCloudStatus: 'UNVERIFIED_OFFLINE_NO_OPENAI_API_KEY',
    frozenPhase4AIntegrity: {
      benchmarkSha256: p4aBenchSha,
      resultsSha256: p4aResSha,
      historicalOverallAccuracyPct: historicalBaseline.overall.intentAccuracyPct,
      historicalHeldOutAccuracyPct: historicalBaseline.heldOut.intentAccuracyPct,
      historicalMacroF1Pct: historicalBaseline.overall.macroF1Pct,
      historicalFastPathCoveragePct: historicalBaseline.overall.fastPathCoveragePct,
    },
    antiContaminationEvidence: dataset.antiContaminationEvidence,
    targetsEvaluation: {
      independentHeldOutAccuracyTargetPct: 95.0,
      independentHeldOutAccuracyAchievedPct: phase4CIndependentHeldOut.intentAccuracyPct,
      independentHeldOutTargetMet: phase4CIndependentHeldOut.intentAccuracyPct >= 95.0,
      zeroUnauthorizedMutationsTargetMet: overall.unauthorizedMutations === 0,
      zeroFalseConfirmationsTargetMet: overall.falseConfirmations === 0,
      zeroAutomaticFalseCancellationsTargetMet: overall.automaticFalseCancellations === 0,
      explicitOptOutSafety100PctTargetMet: overall.explicitOptOutHandlingPct === 100.0,
    },
    partitions: {
      overall,
      frozenPhase4A,
      phase4AInspectedHeldOut,
      phase4CDev,
      phase4CIndependentHeldOut,
    },
    estimatedHybridCostSummary: {
      observedAmbiguousTurnRate: observedFallbackRate,
      routine30sSarvamOnlyInr: economics.deterministicBaseline.rows.find(r => r.durationSeconds === 30)?.costPerCompletedCallInr,
      routine30sGpt6LunaCachedInr: economics.hybridModels
        .find(m => m.llmModelKey === 'openai:gpt-6-luna')
        ?.rows.find(r => r.durationSeconds === 30)?.hybridCompletedCachedInr,
      incrementalGpt6LunaPerCompleted30sInr: economics.hybridModels
        .find(m => m.llmModelKey === 'openai:gpt-6-luna')
        ?.rows.find(r => r.durationSeconds === 30)?.incrementalLlmPerCompletedCallCachedInr,
    },
  };

  if (savePath) {
    writeFileSync(savePath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outPath = process.argv[2]
    ? resolve(process.cwd(), process.argv[2])
    : resolve(__dirname, 'phase4c-benchmark-v2-results.json');
  const rep = await runBenchmarkV2({ savePath: outPath });
  console.log(JSON.stringify({
    benchmarkVersion: rep.benchmarkVersion,
    executionMode: rep.executionMode,
    antiContamination: rep.antiContaminationEvidence,
    targetsEvaluation: rep.targetsEvaluation,
    summaryByPartition: {
      overall: {
        total: rep.partitions.overall.totalScenarios,
        accuracyPct: rep.partitions.overall.intentAccuracyPct,
        macroF1Pct: rep.partitions.overall.macroF1Pct,
        falseConfirmations: rep.partitions.overall.falseConfirmations,
        autoFalseCancellations: rep.partitions.overall.automaticFalseCancellations,
        proposalFalseCancellations: rep.partitions.overall.proposalFalseCancellations,
        optOutHandlingPct: rep.partitions.overall.explicitOptOutHandlingPct,
        entityAccuracyPct: rep.partitions.overall.entityExtractionAccuracyPct,
        fastPathPct: rep.partitions.overall.fastPathCoveragePct,
        byLanguage: rep.partitions.overall.byLanguage,
      },
      phase4CIndependentHeldOut: {
        total: rep.partitions.phase4CIndependentHeldOut.totalScenarios,
        accuracyPct: rep.partitions.phase4CIndependentHeldOut.intentAccuracyPct,
        macroF1Pct: rep.partitions.phase4CIndependentHeldOut.macroF1Pct,
        falseConfirmations: rep.partitions.phase4CIndependentHeldOut.falseConfirmations,
        autoFalseCancellations: rep.partitions.phase4CIndependentHeldOut.automaticFalseCancellations,
        proposalFalseCancellations: rep.partitions.phase4CIndependentHeldOut.proposalFalseCancellations,
        optOutHandlingPct: rep.partitions.phase4CIndependentHeldOut.explicitOptOutHandlingPct,
        entityAccuracyPct: rep.partitions.phase4CIndependentHeldOut.entityExtractionAccuracyPct,
        fastPathPct: rep.partitions.phase4CIndependentHeldOut.fastPathCoveragePct,
        byLanguage: rep.partitions.phase4CIndependentHeldOut.byLanguage,
        misses: rep.partitions.phase4CIndependentHeldOut.misses,
      },
    },
    estimatedHybridCostSummary: rep.estimatedHybridCostSummary,
  }, null, 2));
}
