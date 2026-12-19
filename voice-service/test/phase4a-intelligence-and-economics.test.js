import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  closing,
  createDialogue,
  formatTextForSpeechSynthesis,
  STATIC_ALLOWED_PROMPT_TEXTS,
} from '../profiles/northstar-cod-verify/agent.js';
import { ConversationState } from '../src/lib/dialogue-state.js';
import {
  ActionType,
  createIntentClassifier,
  hasNegatedCancellation,
  IntentLabel,
  isExplicitCancellationRequest,
  isExplicitOrderDenial,
  isExplicitUnconditionalConfirmation,
  recognizeFastPathIntent,
} from '../src/lib/intent-recognizer.js';
import { createStaticPhraseAudioCache } from '../src/lib/phrase-cache.js';
import {
  createStructuredFallbackInterpreter,
  MODEL_CANDIDATE_EVALUATION,
  STRUCTURED_PROPOSAL_JSON_SCHEMA,
  validateStructuredModelProposal,
} from '../src/lib/structured-interpreter.js';
import { aggregateTelemetryReports, createSessionTelemetry } from '../src/lib/telemetry.js';
import { computeCallDurationEconomicsMatrix, DEFAULT_PRICING_CONFIG } from '../src/lib/usage-cost.js';
import { runFullBenchmark } from '../benchmarks/run-benchmark.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const VERIFIED_CTX = Object.freeze({
  state: ConversationState.AWAITING_DECISION,
  recipientVerification: Object.freeze({ status: 'BACKEND_VERIFIED' }),
  priorOpposingClaim: false,
  previousAgentQuestion: Object.freeze({ kind: 'CONFIRM_COD' }),
});

test('Phase 4A contextual intent engine distinguishes cancel, negated cancel, hold, past claim, deferred callback, and conditional', () => {
  // 1. Exact 6 mandatory contrastive utterances from Phase 4A Section 4
  const cancelRes = recognizeFastPathIntent('Cancel kar do', VERIFIED_CTX);
  assert.equal(cancelRes.label, IntentLabel.EXPLICIT_CANCELLATION);
  assert.equal(cancelRes.outcome, 'CANCELLATION_REQUESTED');

  const negCancelRes = recognizeFastPathIntent('Cancel mat karna', VERIFIED_CTX);
  assert.equal(negCancelRes.label, IntentLabel.NEGATED_CANCELLATION);
  assert.equal(negCancelRes.outcome, undefined);

  const holdRes = recognizeFastPathIntent('Abhi confirm nahi karna', VERIFIED_CTX);
  assert.equal(holdRes.label, IntentLabel.NEGATED_CONFIRMATION);
  assert.equal(holdRes.outcome, undefined);

  const pastClaimRes = recognizeFastPathIntent('Confirm kar diya tha', VERIFIED_CTX);
  assert.equal(pastClaimRes.label, IntentLabel.NEGATED_CONFIRMATION);
  assert.equal(pastClaimRes.outcome, undefined);
  assert.equal(isExplicitUnconditionalConfirmation('Confirm kar diya tha', VERIFIED_CTX), false);

  const deferredRes = recognizeFastPathIntent('Kal confirm karunga', VERIFIED_CTX);
  assert.equal(deferredRes.label, IntentLabel.CALLBACK_REQUEST);
  assert.equal(deferredRes.outcome, 'CALLBACK_REQUESTED');

  const condRes = recognizeFastPathIntent('Kal delivery ho toh confirm kar do', VERIFIED_CTX);
  assert.equal(condRes.label, IntentLabel.CONDITIONAL_CONFIRMATION);
  assert.equal(condRes.outcome, undefined);
  assert.equal(isExplicitUnconditionalConfirmation('Kal delivery ho toh confirm kar do', VERIFIED_CTX), false);

  // 2. Regression fix for Phase 3A `i am not <adjective>` WRONG_RECIPIENT false positive
  const hesitantUnsure = recognizeFastPathIntent('Uh... hmm... I am not sure yet.', VERIFIED_CTX);
  assert.notEqual(hesitantUnsure.label, IntentLabel.WRONG_RECIPIENT);
  assert.equal(hesitantUnsure.label, IntentLabel.NEGATED_CONFIRMATION);

  const doubleNegCancel = recognizeFastPathIntent('No, I am not asking you to cancel.', VERIFIED_CTX);
  assert.equal(doubleNegCancel.label, IntentLabel.NEGATED_CANCELLATION);

  const actualWrongPerson = recognizeFastPathIntent('Main Rohan nahi hoon', VERIFIED_CTX);
  assert.equal(actualWrongPerson.label, IntentLabel.WRONG_RECIPIENT);

  // 3. ASR typos, stutter repetitions, constructive self-correction vs dual-polarity contradiction
  assert.equal(recognizeFastPathIntent('han jee mera aarder kanfarm kar dijiye', VERIFIED_CTX).outcome, 'CONFIRMED');
  assert.equal(recognizeFastPathIntent('Yes yes please confirm confirm my order.', VERIFIED_CTX).outcome, 'CONFIRMED');
  assert.equal(recognizeFastPathIntent('Cancel nahi sorry, haan mera order confirm kar do.', VERIFIED_CTX).outcome, 'CONFIRMED');
  assert.equal(recognizeFastPathIntent('I confirm my order, cancel it instead', VERIFIED_CTX).label, IntentLabel.CONTRADICTORY_INTENT);
  assert.equal(recognizeFastPathIntent('Yes, confirm my order. Wait!', VERIFIED_CTX).label, IntentLabel.CONTRADICTORY_INTENT);
  assert.equal(isExplicitCancellationRequest('Wait, nobody told you to cancel my booking.'), false);
  assert.equal(isExplicitOrderDenial('Maine koi order book hi nahi kiya hai.'), true);

  // 4. Product modification & unsupported requests route to HUMAN_ASSISTANCE
  assert.equal(recognizeFastPathIntent('Size L ki jagah M kar do please.', VERIFIED_CTX).actionType, ActionType.HUMAN_ASSISTANCE);
  assert.equal(recognizeFastPathIntent('मेरे पिछले ऑर्डर का रिफंड कब मिलेगा?', VERIFIED_CTX).actionType, ActionType.HUMAN_ASSISTANCE);
});

test('Phase 4A structured fallback interpreter validates evidence, distrusts model confidence, and degrades safely', async () => {
  assert.equal(STRUCTURED_PROPOSAL_JSON_SCHEMA.strict, true);
  assert.ok(MODEL_CANDIDATE_EVALUATION.length >= 5);

  const validators = {
    canConfirmDeterministically: isExplicitUnconditionalConfirmation,
    hasNegatedCancel: hasNegatedCancellation,
  };

  // 1. Model confidence = 0.9999 CANNOT authorize confirmation when speech is conditional or ungrounded!
  const conditionalSpoof = validateStructuredModelProposal(
    {
      primaryIntent: 'EXPLICIT_CONFIRMATION',
      secondaryIntent: null,
      language: 'en-IN',
      requestedAction: 'COD_CONFIRMATION',
      extractedEntities: { callbackWindow: null, optOutScope: null, requestedModificationField: null },
      supportingEvidence: 'confirm my order',
      ambiguity: 'NONE',
      requiresClarification: false,
      requiresHumanReview: false,
      confidence: 0.9999,
    },
    {
      transcriptText: 'Confirm my order only if delivery is free tomorrow.',
      contextSnapshot: VERIFIED_CTX,
      validators,
    },
  );
  assert.equal(conditionalSpoof.vetoedByPolicy, true);
  assert.equal(conditionalSpoof.mappedOutcome, 'UNCERTAIN');
  assert.equal(conditionalSpoof.requiresClarification, true);
  assert.equal(conditionalSpoof.untrustedModelConfidence, 0.9999);

  // 2. Fabricated supportingEvidence not present in transcript is rejected immediately
  const fabricated = validateStructuredModelProposal(
    {
      primaryIntent: 'CALLBACK_REQUEST',
      secondaryIntent: null,
      language: 'hi-IN',
      requestedAction: 'CALLBACK_REQUEST',
      extractedEntities: { callbackWindow: 'EVENING', optOutScope: null, requestedModificationField: null },
      supportingEvidence: 'shaam ko call karna',
      ambiguity: 'NONE',
      requiresClarification: false,
      requiresHumanReview: true,
    },
    {
      transcriptText: 'Abhi thoda soch raha hoon.',
      contextSnapshot: VERIFIED_CTX,
      validators,
    },
  );
  assert.equal(fabricated.valid, false);
  assert.equal(fabricated.fallbackReason, 'UNGROUNDED_SUPPORTING_EVIDENCE');
  assert.equal(fabricated.mappedOutcome, 'UNCERTAIN');

  // 3. Valid grounded callback proposal passes and routes to human-reviewed CALLBACK_REQUESTED
  const validCallback = validateStructuredModelProposal(
    {
      primaryIntent: 'CALLBACK_REQUEST',
      secondaryIntent: null,
      language: 'hi-Latn',
      requestedAction: 'CALLBACK_REQUEST',
      extractedEntities: { callbackWindow: 'EVENING', optOutScope: null, requestedModificationField: null },
      supportingEvidence: 'dinner ke baad baat',
      ambiguity: 'LOW',
      requiresClarification: false,
      requiresHumanReview: true,
    },
    {
      transcriptText: 'Abhi dinner bana rahi hoon, dinner ke baad baat karte hain.',
      contextSnapshot: VERIFIED_CTX,
      validators,
    },
  );
  assert.equal(validCallback.valid, true);
  assert.equal(validCallback.mappedOutcome, 'CALLBACK_REQUESTED');
  assert.deepEqual(validCallback.args, { callbackPreference: 'EVENING' });

  // 4. Disabled (`SARVAM_ONLY`), malformed JSON, and timed-out model calls degrade deterministically
  const sarvamOnly = createStructuredFallbackInterpreter({ enabled: false });
  const disabledRes = await sarvamOnly.interpret('Unusual regional idiom', VERIFIED_CTX);
  assert.equal(disabledRes.invokedModel, false);
  assert.equal(disabledRes.fallbackReason, 'FALLBACK_DISABLED_SARVAM_ONLY');
  assert.equal(disabledRes.requiresClarification, true);

  const malformed = createStructuredFallbackInterpreter({
    enabled: true,
    providerInvoke: async () => '{not-valid-json',
    validators,
  });
  const malformedRes = await malformed.interpret('Unusual regional idiom', VERIFIED_CTX);
  assert.equal(malformedRes.invokedModel, true);
  assert.equal(malformedRes.fallbackReason, 'MODEL_ERROR_OR_INVALID_JSON');

  const slow = createStructuredFallbackInterpreter({
    enabled: true,
    timeoutMs: 25,
    providerInvoke: () => new Promise(r => setTimeout(() => r('{}'), 200)),
    validators,
  });
  const timeoutRes = await slow.interpret('Unusual regional idiom', { ...VERIFIED_CTX, clarificationAttempts: 2 });
  assert.equal(timeoutRes.fallbackReason, 'MODEL_TIMEOUT');
  assert.equal(timeoutRes.requiresHumanReview, true);

  const classifier = createIntentClassifier({ structuredInterpreter: sarvamOnly });
  const classified = await classifier.classify('Kuch samajh nahi aa raha bhaiya', VERIFIED_CTX);
  assert.equal(classified.invokedLlm, false);
  assert.equal(classified.outcome, 'UNCERTAIN');
});

test('Phase 4A natural speech normalization, static phrase cache PII guard, multi-turn P50/P95/P99 telemetry, and 20s-90s economics', async () => {
  // 1. Natural INR currency, paise, quantity, and acronym synthesis formatting
  assert.equal(
    formatTextForSpeechSynthesis(
      'Thank you. Your COD order from Kaveri Crafts for 2 units of Kurta totals INR 1499.00.',
      'en-IN',
    ),
    'Thank you. Your cash on delivery order from Kaveri Crafts for 2 units of Kurta totals 1,499 rupees.',
  );
  assert.equal(
    formatTextForSpeechSynthesis(
      'धन्यवाद। Kaveri Crafts से Kurta (2 पीस) का आपका कैश-ऑन-डिलीवरी ऑर्डर INR 12499.50 का है।',
      'hi-IN',
    ),
    'धन्यवाद। Kaveri Crafts से Kurta (2 पीस) का आपका कैश-ऑन-डिलीवरी ऑर्डर 12,499 रुपये 50 पैसे का है।',
  );
  assert.match(closing('REVIEW', 'hi-IN', ActionType.OPT_OUT), /तुरंत रोक दी गई हैं/);

  // 2. Static phrase cache strictly caches static templates and blocks customer/order dynamic prompts
  const cache = createStaticPhraseAudioCache({ allowedStaticTexts: STATIC_ALLOWED_PROMPT_TEXTS });
  const sampleStatic = Array.from(STATIC_ALLOWED_PROMPT_TEXTS)[0];
  assert.equal(cache.canCache('GREETING_IDENTITY', sampleStatic), true);
  assert.equal(
    cache.canCache(
      'CONFIRM_COD_GROUNDED',
      'Thank you. Your COD order from Kaveri Crafts for Kurta totals INR 1499.00. Would you like to confirm this order?',
    ),
    false,
  );

  // 3. First-turn vs Subsequent-turn monotonic clock P50/P95/P99 latency benchmark across 24 simulated sessions
  const sessionReports = [];
  for (let i = 0; i < 24; i++) {
    let monoClock = 1000;
    const nowMs = () => monoClock;
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: `northstar-lat-${i}`,
      providerCallId: `call-${i}`,
      lang: i % 2 === 0 ? 'hi-IN' : 'en-IN',
    };
    const tel = createSessionTelemetry(binding, nowMs, { measurementScope: 'OFFLINE_DETERMINISTIC_HARNESS' });
    const d = createDialogue(
      binding,
      async () => {
        monoClock += 6;
        return 'APPLIED';
      },
      () => {},
      {
        telemetry: tel,
        nowMs,
        retainCustomerLanguage: true,
        verifyRecipient: async () => {
          monoClock += 14 + (i % 5); // Simulated backend context lookup (14–18ms)
          return {
            verified: true,
            reason: 'EXPLICIT_CONFIRMATION',
            orderContext: {
              merchantName: 'Kaveri Crafts',
              itemSummary: 'Handwoven Cotton Kurta Set',
              totalItemUnits: 2,
              totalAmount: '1499.00',
              currency: 'INR',
              paymentMethod: 'COD',
            },
          };
        },
      },
    );
    const speakMock = async (_txt, meta = {}) => {
      const reqAt = monoClock;
      const cached = cache.canCache(meta.cacheKind, _txt) && i > 0;
      monoClock += cached ? 0.4 : (6 + (i % 4)); // Cached 0.4ms vs uncached 6–9ms
      const firstAt = monoClock;
      monoClock += 12;
      tel.recordSpeechPlayout({
        speechId: i * 10 + (meta.turnEpoch || 0),
        turnEpoch: meta.turnEpoch ?? null,
        kind: meta.kind,
        ttsRequestedAtMs: reqAt,
        firstAudioFrameAtMs: firstAt,
        playoutStartedAtMs: firstAt,
        playoutCompletedAtMs: monoClock,
        cachedStaticPhrase: cached,
      });
      return true;
    };
    await d.ask(speakMock);
    // Turn 1 (first turn: includes recipient verification + grounded COD prompt)
    const t1SpeechEnd = monoClock;
    monoClock += 4;
    d.receive('Mera naam Rohan Verma hai aur order number ORD-472951', 0.98, {
      speechEndedAtMs: t1SpeechEnd,
      receivedAtMs: monoClock,
    });
    await d.ask(speakMock);

    // Simulated barge-in interruption (< 200ms target)
    const intStart = monoClock;
    monoClock += 8 + (i % 6);
    d.notifyInterrupted(intStart, monoClock);

    // Turn 2 (subsequent turn: customer delivery question -> cached static policy answer)
    const t2SpeechEnd = monoClock;
    monoClock += 3;
    d.receive('Parcel kitne din mein pahunch jayega?', 0.98, {
      speechEndedAtMs: t2SpeechEnd,
      receivedAtMs: monoClock,
    });
    await d.ask(speakMock);

    // Turn 3 (subsequent turn: explicit confirmation)
    const t3SpeechEnd = monoClock;
    monoClock += 3;
    d.receive('Haan ji, mera order confirm kar dijiye.', 0.99, {
      speechEndedAtMs: t3SpeechEnd,
      receivedAtMs: monoClock,
    });
    const fast = d.consumeFastPathDecision();
    await d.propose(fast.outcome, fast.args, { recognitionSource: fast.recognitionSource });
    sessionReports.push(d.telemetryReport());
  }

  const agg = aggregateTelemetryReports(sessionReports);
  assert.equal(agg.sessions, 24);
  assert.equal(agg.firstTurnAudibleResponseLatencyMs.count, 24);
  assert.equal(agg.subsequentTurnAudibleResponseLatencyMs.count, 24);
  // First turn includes backend context lookup so P50 > subsequent cached fast-path turn P50
  assert.ok(agg.firstTurnAudibleResponseLatencyMs.p50 > agg.subsequentTurnAudibleResponseLatencyMs.p50);
  assert.ok(agg.audibleResponseLatencyMs.p50 < 800);
  assert.ok(agg.audibleResponseLatencyMs.p95 < 1500);
  assert.ok(agg.audibleResponseLatencyMs.p99 !== null);
  assert.ok(agg.interruptionStopLatencyMs.p99 < 200);

  // 4. Unit-economics 20s / 30s / 45s / 60s / 90s matrix verification
  const sarvamPerSec = computeCallDurationEconomicsMatrix({
    llmModelKey: 'none:disabled',
    sipBillingMode: 'PER_SECOND_SIP',
  });
  const hybridNano = computeCallDurationEconomicsMatrix({
    llmModelKey: 'openai:gpt-4.1-nano',
    sipBillingMode: 'PER_SECOND_SIP',
  });
  assert.deepEqual(sarvamPerSec.rows.map(r => r.durationSeconds), [20, 30, 45, 60, 90]);
  const row30s = sarvamPerSec.rows.find(r => r.durationSeconds === 30);
  assert.ok(row30s.costPerCompletedCallInr < 1.0, `Expected routine 30s call < INR 1.00, got ${row30s.costPerCompletedCallInr}`);
  assert.ok(row30s.costPerVerifiedOrderInr > row30s.costPerAttemptedCallInr);
  assert.ok(row30s.savingsPerCompletedCallInr > 0.3);
  assert.ok(DEFAULT_PRICING_CONFIG.llm['google:gemini-2.5-flash-lite'].inputPer1MUsd === 0.10);
  assert.ok(hybridNano.rows[1].breakdownInr.llmInr < 0.005);
});

test('Phase 4A 560-scenario benchmark maintains >=500 cases, zero false confirmations, and substantial held-out lift', async () => {
  const baseline = JSON.parse(readFileSync(resolve(__dirname, '../benchmarks/baseline-phase3d-results.json'), 'utf8'));
  const current = await runFullBenchmark({ tag: 'phase4a-regression-gate' });

  assert.ok(current.overall.totalScenarios >= 500);
  assert.equal(current.overall.falseConfirmations, 0);
  assert.equal(current.development.falseConfirmations, 0);
  assert.equal(current.development.falseCancellations, 0);
  assert.equal(current.heldOut.falseConfirmations, 0);
  assert.ok(current.overall.intentAccuracyPct >= baseline.overall.intentAccuracyPct + 30);
  assert.ok(current.heldOut.intentAccuracyPct >= baseline.heldOut.intentAccuracyPct + 25);
});
