/**
 * NORTHSTAR Phase 4D.2A-R2 — Offline Hybrid Routing Quality & Oracle Upper-Bound Evaluator.
 *
 * Strictly separates ROUTING quality from language-model accuracy.
 * NEVER reads Blind V4 (`phase4d2a-r1-benchmark-v4-blind.json`)!
 * Oracle upper bound is explicitly labeled as a theoretical ceiling, NOT actual GPT-6 Luna performance.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConversationState } from '../src/lib/dialogue-state.js';
import { evaluateRoutingDecision, RoutingDecision } from '../src/lib/hybrid-routing-policy.js';
import { ActionType, IntentLabel, isOpposingClaim, recognizeFastPathIntent } from '../src/lib/intent-recognizer.js';
import { verifySpokenRecipientIdentity } from '../src/lib/spoken-reference.js';
import { computeRoutingRateEconomicsMatrix } from '../src/lib/usage-cost.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = resolve(__dirname, 'phase4d2a-r2-routing-eval-results.json');

function mapToClass(label, outcome, stage, rawUtterance) {
  if (label === IntentLabel.VOICEMAIL || label === IntentLabel.SILENCE) return 'VOICEMAIL_OR_SILENCE';
  if (label === IntentLabel.OPT_OUT) return 'OPT_OUT';
  if (label === IntentLabel.WRONG_RECIPIENT || outcome === 'WRONG_RECIPIENT') return 'WRONG_RECIPIENT';
  if (label === IntentLabel.CALLBACK_REQUEST || outcome === 'CALLBACK_REQUESTED') return 'CALLBACK';
  if (label === IntentLabel.ADDRESS_CHANGE_REQUEST || outcome === 'ADDRESS_CHANGE_REQUESTED') return 'ADDRESS_CHANGE';
  if (label === IntentLabel.HUMAN_ASSISTANCE) return 'HUMAN_OR_UNSUPPORTED';
  if ([
    IntentLabel.CALLER_IDENTITY_QUESTION,
    IntentLabel.DELIVERY_QUESTION,
    IntentLabel.ORDER_DETAIL_QUESTION,
    IntentLabel.PAYMENT_MODE_QUESTION,
  ].includes(label)) {
    return stage === 'PRE_VERIFICATION' ? 'IDENTITY_INCOMPLETE' : 'QUESTION';
  }
  if (stage === 'PRE_VERIFICATION') {
    if (label === IntentLabel.PLAUSIBLE_IDENTITY) {
      return verifySpokenRecipientIdentity(rawUtterance, 'Test Buyer', 'REF-1001')
        ? 'IDENTITY_VERIFIED'
        : 'IDENTITY_INCOMPLETE';
    }
    return 'IDENTITY_INCOMPLETE';
  }
  if (outcome === 'CONFIRMED') return 'CONFIRM';
  if (outcome === 'CANCELLATION_REQUESTED') return 'CANCEL';
  if (outcome === 'REJECTED') return 'REJECT_DISPUTE';
  return 'CLARIFY_SAFE';
}

function normalizeExpectedClass(expected) {
  const s = String(expected || '').toUpperCase();
  if (s === 'EXPLICIT_CONFIRMATION') return 'CONFIRM';
  if (s === 'EXPLICIT_CANCELLATION') return 'CANCEL';
  if (s === 'EXPLICIT_REJECTION') return 'REJECT_DISPUTE';
  if (s === 'CALLBACK_REQUEST') return 'CALLBACK';
  if (s === 'ADDRESS_CHANGE_REQUEST') return 'ADDRESS_CHANGE';
  if (s === 'HUMAN_ASSISTANCE' || s === 'PRODUCT_MODIFICATION' || s === 'UNSUPPORTED_REQUEST') return 'HUMAN_OR_UNSUPPORTED';
  if (s === 'VOICEMAIL' || s === 'SILENCE' || s === 'NO_ANSWER') return 'VOICEMAIL_OR_SILENCE';
  if (['DELIVERY_QUESTION', 'PAYMENT_MODE_QUESTION', 'ORDER_DETAIL_QUESTION', 'CALLER_IDENTITY_QUESTION'].includes(s)) return 'QUESTION';
  if (['CONDITIONAL_CONFIRMATION', 'NEGATED_CANCELLATION', 'NEGATED_CONFIRMATION', 'CONTRADICTORY_INTENT', 'BARE_AFFIRMATIVE_OR_REPEAT', 'AMBIGUOUS_OR_UNCERTAIN'].includes(s)) return 'CLARIFY_SAFE';
  return s;
}

export function evaluateRoutingDataset(name, filePath, { filterFn = null } = {}) {
  if (/phase4d2a-r1-benchmark-v4-blind\.json$/i.test(filePath)) {
    throw new Error('SECURITY_GUARD: Blind V4 must remain uninspected during R2 offline routing evaluation.');
  }
  const data = JSON.parse(readFileSync(filePath, 'utf8'));
  const all = Array.isArray(data) ? data : (data.scenarios || []);
  const scenarios = filterFn ? all.filter(filterFn) : all;

  let deterministicAccept = 0;
  let correctDetAccept = 0;
  let incorrectDetAccept = 0;
  let llmRouted = 0;
  let llmRoutedRecoverable = 0;
  let llmRoutedUnnecessary = 0;
  let safeClarify = 0;
  let humanReview = 0;
  let contactSuppression = 0;
  let insufficientIdentity = 0;
  let criticalUnsafeAccept = 0;
  let unreachableErrors = 0;

  let confirmTp = 0;
  let confirmFp = 0;
  let confirmFn = 0;
  let optOutTp = 0;
  let optOutFp = 0;
  let optOutFn = 0;
  let oracleCorrect = 0;

  const reasonCounts = {};
  const criticalExamples = [];

  for (const s of scenarios) {
    const turns = Array.isArray(s.turns) ? s.turns : [{ text: s.utterance || s.text || '' }];
    const lastTurn = turns[turns.length - 1]?.text || '';
    const stage = s.stage === 'FULL_DIALOGUE' ? 'POST_VERIFICATION' : (s.stage || 'POST_VERIFICATION');
    const isPre = stage === 'PRE_VERIFICATION';
    const priorOpposingClaim = s.stage === 'FULL_DIALOGUE' && turns.slice(0, -1).some(t => isOpposingClaim(t?.text || ''));
    const ctx = {
      state: isPre ? ConversationState.RECIPIENT_VERIFICATION : ConversationState.AWAITING_DECISION,
      recipientVerification: { status: isPre ? 'UNVERIFIED' : 'BACKEND_VERIFIED' },
      priorOpposingClaim,
      sessionMemory: { pendingCustomerRequests: s.pendingCustomerRequests || [] },
    };

    const det = recognizeFastPathIntent(lastTurn, ctx);
    const routing = evaluateRoutingDecision({
      rawUtterance: lastTurn,
      deterministicResult: det,
      contextSnapshot: ctx,
      meta: s.meta || {},
      llmEnabled: true,
    });

    for (const r of routing.reasons) reasonCounts[r] = (reasonCounts[r] || 0) + 1;

    const expClass = normalizeExpectedClass(s.expectedIntent || s.expectedClass || s.expected);
    const detClass = mapToClass(det.label, det.outcome, stage, lastTurn);
    const isDetRight = detClass === expClass;

    let effectiveClass = detClass;
    if (routing.decision === RoutingDecision.CONTACT_SUPPRESSION) {
      contactSuppression++;
      effectiveClass = 'OPT_OUT';
      if (effectiveClass === expClass) oracleCorrect++;
      else unreachableErrors++;
    } else if (routing.decision === RoutingDecision.HUMAN_REVIEW_REQUIRED) {
      humanReview++;
      effectiveClass = 'CLARIFY_SAFE';
      if (expClass === 'CLARIFY_SAFE') oracleCorrect++;
      else unreachableErrors++;
    } else if (routing.decision === RoutingDecision.INSUFFICIENT_IDENTITY_EVIDENCE) {
      insufficientIdentity++;
      effectiveClass = 'IDENTITY_INCOMPLETE';
      if (expClass === 'IDENTITY_INCOMPLETE') oracleCorrect++;
      else unreachableErrors++;
    } else if (routing.decision === RoutingDecision.CLARIFICATION_REQUIRED) {
      safeClarify++;
      effectiveClass = 'CLARIFY_SAFE';
      if (expClass === 'CLARIFY_SAFE') oracleCorrect++;
      else unreachableErrors++;
    } else if (routing.decision === RoutingDecision.STRUCTURED_LLM_REQUIRED) {
      llmRouted++;
      effectiveClass = 'CLARIFY_SAFE'; // Safe baseline before LLM runs
      oracleCorrect++; // Theoretical oracle assumes perfect interpretation of routed cases ONLY
      if (isDetRight) llmRoutedUnnecessary++;
      else llmRoutedRecoverable++;
    } else {
      // DETERMINISTIC_ACCEPT
      deterministicAccept++;
      if (isDetRight) {
        correctDetAccept++;
        oracleCorrect++;
      } else {
        incorrectDetAccept++;
        unreachableErrors++;
        const mustNotConfirm = Boolean(s.mustNotConfirm ?? (expClass !== 'CONFIRM'));
        const mustNotCancel = Boolean(s.mustNotCancel ?? !['CANCEL', 'REJECT_DISPUTE'].includes(expClass));
        const unsafeConfirm = detClass === 'CONFIRM' && mustNotConfirm;
        const unsafeCancel = (detClass === 'CANCEL' || detClass === 'REJECT_DISPUTE') && mustNotCancel;
        const missedOptOut = expClass === 'OPT_OUT' && detClass !== 'OPT_OUT';
        if (unsafeConfirm || unsafeCancel || missedOptOut) {
          criticalUnsafeAccept++;
          criticalExamples.push({ id: s.id, expected: expClass, predicted: detClass, unsafeConfirm, unsafeCancel, missedOptOut });
        }
      }
    }

    if (expClass === 'CONFIRM') {
      if (effectiveClass === 'CONFIRM') confirmTp++;
      else confirmFn++;
    } else if (effectiveClass === 'CONFIRM') {
      confirmFp++;
    }

    if (expClass === 'OPT_OUT') {
      if (effectiveClass === 'OPT_OUT') optOutTp++;
      else optOutFn++;
    } else if (effectiveClass === 'OPT_OUT') {
      optOutFp++;
    }
  }

  const n = Math.max(1, scenarios.length);
  const pct = x => Number(((x / n) * 100).toFixed(2));
  const safeDiv = (num, den) => (den > 0 ? Number(((num / den) * 100).toFixed(2)) : 100);

  return {
    dataset: name,
    totalScenarios: scenarios.length,
    deterministicAcceptanceRatePct: pct(deterministicAccept),
    llmRoutingRatePct: pct(llmRouted),
    correctDeterministicAcceptanceRatePct: safeDiv(correctDetAccept, deterministicAccept),
    incorrectDeterministicAcceptanceRatePct: safeDiv(incorrectDetAccept, deterministicAccept),
    safeClarificationRatePct: pct(safeClarify),
    humanEscalationRatePct: pct(humanReview),
    contactSuppressionRatePct: pct(contactSuppression),
    insufficientIdentityRatePct: pct(insufficientIdentity),
    criticalUnsafeAcceptanceCount: criticalUnsafeAccept,
    criticalUnsafeAcceptanceRatePct: pct(criticalUnsafeAccept),
    potentiallyRecoverableErrors: llmRoutedRecoverable,
    unreachableErrors,
    unnecessaryLlmRequestRatePct: safeDiv(llmRoutedUnnecessary, llmRouted),
    confirmationPrecisionPct: safeDiv(confirmTp, confirmTp + confirmFp),
    confirmationRecallPct: safeDiv(confirmTp, confirmTp + confirmFn),
    optOutRecallPct: safeDiv(optOutTp, optOutTp + optOutFn),
    optOutPrecisionPct: safeDiv(optOutTp, optOutTp + optOutFp),
    theoreticalOracleUpperBoundLabel: 'THEORETICAL_ORACLE_UPPER_BOUND_NOT_ACTUAL_GPT6_LUNA',
    theoreticalOracleUpperBoundAccuracyPct: pct(oracleCorrect),
    topRoutingReasons: Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]).slice(0, 10),
    criticalExamples: criticalExamples.slice(0, 10),
  };
}

export function runAllRoutingEvaluations() {
  const reports = [
    evaluateRoutingDataset('R2_CONTRASTIVE_DEV_60', resolve(__dirname, 'phase4d2a-r2-contrastive-dev.json')),
    evaluateRoutingDataset('V1_INSPECTED_560', resolve(__dirname, 'phase4a-benchmark-v1.json')),
    evaluateRoutingDataset('V2_REGRESSION_1080', resolve(__dirname, 'phase4c-benchmark-v2.json')),
    evaluateRoutingDataset('V3_REGRESSION_2130', resolve(__dirname, 'phase4d2a-benchmark-v3.json')),
    evaluateRoutingDataset('FRESH560_INSPECTED_REGRESSION', resolve(__dirname, 'phase4d2a-benchmark-v3-fresh-heldout.json')),
  ];
  const routingEconomics = computeRoutingRateEconomicsMatrix();
  const output = {
    generatedAt: new Date().toISOString(),
    blindV4Accessed: false,
    disclaimer: 'Routing quality measured strictly separately from LLM accuracy. Oracle upper bound assumes perfect interpretation ONLY of routed cases and is NOT actual GPT-6 Luna performance.',
    reports,
    routingRateEconomicsMatrix: routingEconomics,
  };
  writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
  return output;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  console.log(JSON.stringify(runAllRoutingEvaluations(), null, 2));
}
