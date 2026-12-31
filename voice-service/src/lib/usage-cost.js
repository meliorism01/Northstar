/**
 * Provider-neutral voice usage accounting, verified dated pricing estimation,
 * and persistent SQLite-backed live-test budget reservation & emergency shutdown controls.
 *
 * IMPORTANT:
 * - Official Sarvam Pay-As-You-Go rates verified against https://www.sarvam.ai/api-pricing (2026-12-19):
 *   - Streaming STT (`saaras:v4`, `saaras:v3`): INR 0.49 / minute (billed per second = INR 0.00816667 / sec)
 *   - Bulbul v4 Flash (`bulbul:v4-flash`): INR 2.00 / 1,000 characters (= INR 0.0020 / char)
 *   - Bulbul v3 (`bulbul:v3` compatibility): INR 3.00 / 1,000 characters (= INR 0.0030 / char)
 * - Application-level reservations and estimates (`ESTIMATED_UNRECONCILED`) are distinct from actual
 *   provider invoice billing (`RECONCILED_AT_PROVIDER_DASHBOARD`) and cannot guarantee an absolute
 *   server-side provider billing cap if a network stream remains open mid-utterance.
 * - Default live cumulative spending limit is strictly 0.00 INR (`LIVE_SPEND_NOT_AUTHORIZED`).
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const PRICING_SNAPSHOT_DATE = '2026-12-20';

export const DEFAULT_PRICING_CONFIG = Object.freeze({
  snapshotDate: PRICING_SNAPSHOT_DATE,
  usdToInr: 85.5,
  routineVerificationSuccessRate: 0.72,
  stt: Object.freeze({
    'fake:deterministic': { unit: 'per_second_inr', rateInr: 0, source: 'Local deterministic fake STT' },
    // Official Sarvam Pay-As-You-Go Streaming STT: INR 0.49 / minute (billed per second)
    'sarvam:saaras:v4': {
      unit: 'per_second_inr',
      rateInr: 0.49 / 60,
      ratePerMinuteInr: 0.49,
      source: 'Sarvam AI Saaras v4 Streaming STT Pay-as-you-go (INR 0.49/min)',
    },
    'sarvam:saaras:v3': {
      unit: 'per_second_inr',
      rateInr: 0.49 / 60,
      ratePerMinuteInr: 0.49,
      source: 'Sarvam AI Saaras v3 Streaming STT Pay-as-you-go (INR 0.49/min)',
    },
    // OpenAI gpt-4o-mini-transcribe: $0.003 / min; gpt-4o-transcribe: $0.006 / min
    'openai:gpt-4o-mini-transcribe': { unit: 'per_second_usd', rateUsd: 0.003 / 60, source: 'OpenAI gpt-4o-mini-transcribe ($0.003/min)' },
    'openai:gpt-4o-transcribe': { unit: 'per_second_usd', rateUsd: 0.006 / 60, source: 'OpenAI gpt-4o-transcribe ($0.006/min)' },
  }),
  llm: Object.freeze({
    'fake:deterministic': { inputPer1MUsd: 0, cachedInputPer1MUsd: 0, outputPer1MUsd: 0, source: 'Local deterministic fake LLM' },
    'none:disabled': { inputPer1MUsd: 0, cachedInputPer1MUsd: 0, outputPer1MUsd: 0, source: 'Contextual LLM explicitly disabled (Sarvam-only profile)' },
    // Official OpenAI pricing verified against platform.openai.com (2026-12-20):
    // gpt-6-luna (<272K context): $0.10 / 1M input, $0.01 / 1M cached input, $0.125 / 1M cache write, $0.50 / 1M output
    'openai:gpt-6-luna': {
      inputPer1MUsd: 0.10,
      cachedInputPer1MUsd: 0.01,
      cacheWritePer1MUsd: 0.125,
      outputPer1MUsd: 0.50,
      source: 'OpenAI gpt-6-luna official pricing ($0.10/1M in, $0.01/1M cached in, $0.50/1M out)',
    },
    'openai:gpt-5-nano': {
      inputPer1MUsd: 0.05,
      cachedInputPer1MUsd: 0.005,
      outputPer1MUsd: 0.40,
      source: 'OpenAI gpt-5-nano official pricing ($0.05/1M in, $0.005/1M cached in, $0.40/1M out)',
    },
    'openai:gpt-4.1-nano': {
      inputPer1MUsd: 0.10,
      cachedInputPer1MUsd: 0.025,
      outputPer1MUsd: 0.40,
      source: 'OpenAI gpt-4.1-nano ($0.10/$0.025 cached/$0.40 per 1M tokens)',
    },
    'openai:gpt-4.1-mini': {
      inputPer1MUsd: 0.40,
      cachedInputPer1MUsd: 0.10,
      outputPer1MUsd: 1.60,
      source: 'OpenAI gpt-4.1-mini ($0.40/$0.10 cached/$1.60 per 1M tokens)',
    },
    'openai:gpt-5-mini': {
      inputPer1MUsd: 0.25,
      cachedInputPer1MUsd: 0.025,
      outputPer1MUsd: 2.00,
      source: 'OpenAI gpt-5-mini ($0.25/$0.025 cached/$2.00 per 1M tokens)',
    },
    'openai:gpt-4o-mini': {
      inputPer1MUsd: 0.15,
      cachedInputPer1MUsd: 0.075,
      outputPer1MUsd: 0.60,
      source: 'OpenAI gpt-4o-mini ($0.15/$0.075 cached/$0.60 per 1M tokens)',
    },
    // Official Google Gemini pricing (2026-12): gemini-2.5-flash-lite ($0.10/$0.40 per 1M)
    'google:gemini-2.5-flash-lite': { inputPer1MUsd: 0.10, cachedInputPer1MUsd: 0.025, outputPer1MUsd: 0.40, source: 'Google Gemini 2.5 Flash-Lite ($0.10/$0.40 per 1M tokens)' },
    // Official Sarvam LLM pricing (2026-12): sarvam-105b (INR 10 / INR 25 per 1M tokens)
    'sarvam:sarvam-105b': { unit: 'per_1m_inr', inputPer1MInr: 10.0, outputPer1MInr: 25.0, source: 'Sarvam AI sarvam-105b (INR 10/INR 25 per 1M tokens)' },
  }),
  tts: Object.freeze({
    'fake:deterministic': { unit: 'per_char_inr', rateInr: 0, source: 'Local deterministic fake TTS' },
    // Official Sarvam Pay-As-You-Go TTS: Bulbul v4 Flash = INR 2.00 / 1,000 chars; Bulbul v3 = INR 3.00 / 1,000 chars
    'sarvam:bulbul:v4-flash': {
      unit: 'per_char_inr',
      rateInr: 2.0 / 1000,
      ratePer1kCharsInr: 2.0,
      source: 'Sarvam AI Bulbul v4 Flash Pay-as-you-go (INR 2.00/1k chars)',
    },
    'sarvam:bulbul:v3': {
      unit: 'per_char_inr',
      rateInr: 3.0 / 1000,
      ratePer1kCharsInr: 3.0,
      source: 'Sarvam AI Bulbul v3 Pay-as-you-go (INR 3.00/1k chars)',
    },
    // ElevenLabs Flash/Turbo v2.5 (~$0.05–$0.10 / 1,000 chars depending on tier; modeled at $0.08 / 1k chars)
    'elevenlabs:eleven_turbo_v2_5': { unit: 'per_char_usd', rateUsd: 0.08 / 1000, source: 'ElevenLabs Turbo/Flash v2.5 ($0.08/1k chars)' },
  }),
  transport: Object.freeze({
    'local:livekit-sfu': { perMinuteUsd: 0, source: 'Self-hosted loopback LiveKit SFU' },
    'cloud:livekit-webrtc': { perMinuteUsd: 0.004, source: 'LiveKit Cloud agent/WebRTC participant (~$0.004/min)' },
    'pstn:india-sip': { perMinuteInr: 0.65, source: 'Indian SIP trunk outbound PSTN estimate (INR 0.65/min)' },
  }),
});

/**
 * Controlled initial human microphone test configuration (Phase 3C.1):
 * 1 concurrent session, 1 authorized attempt, max 90s duration, 0 automatic inference retries,
 * 0 LLM requests (LLM disabled), 75s STT audio cap, 1,200 billable TTS character cap,
 * local LiveKit, telephony disabled, and LIVE_BUDGET_LIMIT_INR = 0 until explicitly authorized.
 */
export const INITIAL_CONTROLLED_TEST_LIMITS = Object.freeze({
  maxConcurrentSessions: 1,
  maxAuthorizedAttempts: 1,
  maxSessionDurationSeconds: 90,
  maxProviderRetries: 0,
  maxLlmRequests: 0,
  maxAudioSeconds: 75,
  maxTtsCharacters: 1200,
  defaultSessionReservationInr: 3.25,
  proposedPlanningAllowanceInr: 5.0,
  cumulativeSpendingLimitInr: 0,
});

function round6(val) {
  return Number(Math.max(0, Number(val || 0)).toFixed(6));
}

export function computeUsageCostEstimate(usage = {}, pricing = DEFAULT_PRICING_CONFIG) {
  const usdToInr = pricing.usdToInr || 85.5;
  const sttSpec = pricing.stt[usage.sttModelKey] || pricing.stt['sarvam:saaras:v4'];
  const llmSpec = pricing.llm[usage.llmModelKey] || pricing.llm['none:disabled'];
  const ttsSpec = pricing.tts[usage.ttsModelKey] || pricing.tts['sarvam:bulbul:v4-flash'];
  const lkSpec = pricing.transport[usage.livekitTransportKey] || pricing.transport['local:livekit-sfu'];
  const telSpec = pricing.transport[usage.telephonyTransportKey];

  const sttInr = sttSpec.unit === 'per_second_inr'
    ? (usage.sttAudioSeconds || 0) * sttSpec.rateInr
    : (usage.sttAudioSeconds || 0) * (sttSpec.rateUsd || 0) * usdToInr;

  const totalInTokens = Math.max(0, Number(usage.llmInputTokens || 0));
  const cachedInTokens = Math.min(totalInTokens, Math.max(0, Number(usage.llmCachedInputTokens || 0)));
  const uncachedInTokens = Math.max(0, totalInTokens - cachedInTokens);
  const outTokens = Math.max(0, Number(usage.llmOutputTokens || 0));

  const llmInr = llmSpec.unit === 'per_1m_inr'
    ? (((totalInTokens * (llmSpec.inputPer1MInr || 0)) +
      (outTokens * (llmSpec.outputPer1MInr || 0))) / 1_000_000)
    : ((((uncachedInTokens * (llmSpec.inputPer1MUsd || 0)) +
      (cachedInTokens * (llmSpec.cachedInputPer1MUsd ?? llmSpec.inputPer1MUsd ?? 0)) +
      (outTokens * (llmSpec.outputPer1MUsd || 0))) / 1_000_000) * usdToInr);

  const ttsInr = ttsSpec.unit === 'per_char_inr'
    ? (usage.ttsBillableCharacters || 0) * ttsSpec.rateInr
    : (usage.ttsBillableCharacters || 0) * (ttsSpec.rateUsd || 0) * usdToInr;

  const lkMinutes = (usage.livekitParticipantSeconds || 0) / 60;
  const lkInr = lkMinutes * ((lkSpec.perMinuteInr ?? ((lkSpec.perMinuteUsd || 0) * usdToInr)));

  const telMinutes = (usage.telephonySeconds || 0) / 60;
  const telInr = telSpec
    ? telMinutes * (telSpec.perMinuteInr ?? ((telSpec.perMinuteUsd || 0) * usdToInr))
    : 0;

  const totalAttemptInr = sttInr + llmInr + ttsInr + lkInr + telInr;
  const totalAttemptUsd = totalAttemptInr / usdToInr;
  const successRate = Math.min(1, Math.max(0.05, Number(pricing.routineVerificationSuccessRate || 0.72)));
  const costPerVerifiedOrderInr = totalAttemptInr / successRate;

  return Object.freeze({
    billingStatus: 'ESTIMATED_UNRECONCILED',
    billingCapDisclaimer: 'Application-level estimate only; does not enforce an absolute provider-side invoice cap.',
    pricingSnapshotDate: pricing.snapshotDate || PRICING_SNAPSHOT_DATE,
    usdToInr,
    assumedVerificationRate: successRate,
    breakdownInr: Object.freeze({
      sttInr: round6(sttInr),
      llmInr: round6(llmInr),
      ttsInr: round6(ttsInr),
      livekitInr: round6(lkInr),
      telephonyInr: round6(telInr),
    }),
    totalEstimatedAttemptInr: round6(totalAttemptInr),
    totalEstimatedAttemptUsd: round6(totalAttemptUsd),
    estimatedCostPerVerifiedOrderInr: round6(costPerVerifiedOrderInr),
  });
}

/**
 * Computes conservative worst-case single-attempt exposure using the configured duration/STT/TTS bounds.
 */
export function computeConservativeMaxExposure(
  limits = INITIAL_CONTROLLED_TEST_LIMITS,
  {
    sttModelKey = 'sarvam:saaras:v4',
    llmModelKey = 'none:disabled',
    ttsModelKey = 'sarvam:bulbul:v4-flash',
    livekitTransportKey = 'local:livekit-sfu',
  } = {},
  pricing = DEFAULT_PRICING_CONFIG,
) {
  // Conservatively bound STT exposure by full maxSessionDurationSeconds (e.g. 90s continuous stream)
  const worstCaseSttSec = Math.max(limits.maxAudioSeconds || 75, limits.maxSessionDurationSeconds || 90);
  const worstCaseTtsChars = limits.maxTtsCharacters || 1200;
  const maxLlmReq = limits.maxLlmRequests || 0;
  const worstCaseCost = computeUsageCostEstimate({
    sttModelKey,
    llmModelKey,
    ttsModelKey,
    livekitTransportKey,
    telephonyTransportKey: null,
    sttAudioSeconds: worstCaseSttSec,
    llmInputTokens: maxLlmReq * 450,
    llmOutputTokens: maxLlmReq * 90,
    ttsBillableCharacters: worstCaseTtsChars,
    livekitParticipantSeconds: limits.maxSessionDurationSeconds || 90,
    telephonySeconds: 0,
  }, pricing);

  const bufferedReservationInr = round6(Math.ceil(worstCaseCost.totalEstimatedAttemptInr * 1.05 * 20) / 20);
  return Object.freeze({
    sttModelKey,
    llmModelKey,
    ttsModelKey,
    worstCaseSttSeconds: worstCaseSttSec,
    worstCaseTtsCharacters: worstCaseTtsChars,
    worstCaseBreakdownInr: worstCaseCost.breakdownInr,
    conservativeMaxAttemptExposureInr: worstCaseCost.totalEstimatedAttemptInr,
    recommendedReservationInr: bufferedReservationInr,
    proposedInitialPlanningAllowanceInr: INITIAL_CONTROLLED_TEST_LIMITS.proposedPlanningAllowanceInr,
    withinFiveInrTarget: worstCaseCost.totalEstimatedAttemptInr <= 5.0,
    billingCapDisclaimer: worstCaseCost.billingCapDisclaimer,
  });
}

/**
 * Computes reproducible Phase 4A unit-economics projections across 20s, 30s, 45s, 60s, and 90s
 * conversations, explicitly accounting for:
 *   - Sarvam Saaras v4 STT (per-second billing, INR 0.49/min)
 *   - Sarvam Bulbul v4 Flash TTS (INR 2.00/1k chars) with vs without static phrase caching & concise prompts
 *   - Optional contextual LLM fallback (`none:disabled` vs `openai:gpt-4.1-nano` on ~10.9% abstention turns)
 *   - Telephony assumptions (per-second SIP INR 0.65/min vs 60-second pulse SIP vs WebRTC-only)
 *   - Self-hosted worker + LiveKit SFU compute/bandwidth allocation (INR 0.08/min)
 *   - Unanswered / failed attempts (22% no-answer/busy overhead) + retry attempts (mean 1.32 attempts/order)
 *   - Verification completion rate (72% connected-call verification yield)
 *
 * Reports cost per connected completed call, cost per dialed attempt, and cost per verified COD order separately.
 */
export function computeCallDurationEconomicsMatrix({
  durationsSec = [20, 30, 45, 60, 90],
  sttModelKey = 'sarvam:saaras:v4',
  ttsModelKey = 'sarvam:bulbul:v4-flash',
  llmModelKey = 'none:disabled',
  fastPathHitRate = 0.8911,
  staticPhraseCacheEnabled = true,
  concisePromptsEnabled = true,
  sipBillingMode = 'PER_SECOND_SIP', // 'PER_SECOND_SIP' | 'PULSE_60S_SIP' | 'WEBRTC_NO_PSTN'
  sipRatePerMinuteInr = 0.65,
  infraAllocationPerMinuteInr = 0.08,
  unansweredAttemptRate = 0.22,
  unansweredAttemptCostInr = 0.045,
  averageDialedAttemptsPerOrder = 1.32,
  connectedVerificationYield = 0.72,
  pricing = DEFAULT_PRICING_CONFIG,
} = {}) {
  // Character profile by call duration (greeting + grounded COD + optional Q&A/clarify + closing)
  const charProfiles = {
    20: { staticChars: concisePromptsEnabled ? 174 : 210, dynamicChars: concisePromptsEnabled ? 124 : 168, turns: 2 },
    30: { staticChars: concisePromptsEnabled ? 174 : 210, dynamicChars: concisePromptsEnabled ? 128 : 172, turns: 2 },
    45: { staticChars: concisePromptsEnabled ? 314 : 420, dynamicChars: concisePromptsEnabled ? 132 : 178, turns: 3 },
    60: { staticChars: concisePromptsEnabled ? 425 : 565, dynamicChars: concisePromptsEnabled ? 156 : 210, turns: 4 },
    90: { staticChars: concisePromptsEnabled ? 565 : 755, dynamicChars: concisePromptsEnabled ? 190 : 255, turns: 5 },
  };

  const rows = durationsSec.map(durationSec => {
    const profile = charProfiles[durationSec] || {
      staticChars: Math.round(durationSec * 6.5),
      dynamicChars: 140,
      turns: Math.max(2, Math.round(durationSec / 18)),
    };
    // Active STT stream is ~86% of total connected call wall-clock duration
    const sttAudioSeconds = Number((durationSec * 0.86).toFixed(2));
    // Warm static phrase cache amortizes static template TTS to ~3% cold-miss rate across merchant sessions
    const billableStaticChars = staticPhraseCacheEnabled
      ? Math.ceil(profile.staticChars * 0.03)
      : profile.staticChars;
    const ttsBillableCharacters = billableStaticChars + profile.dynamicChars;
    const uncachedTotalCharacters = profile.staticChars + profile.dynamicChars;

    const expectedLlmInvocations = llmModelKey === 'none:disabled'
      ? 0
      : Math.max(0, (profile.turns - 1) * (1 - fastPathHitRate));
    const llmInputTokens = Math.round(expectedLlmInvocations * 420);
    const llmOutputTokens = Math.round(expectedLlmInvocations * 85);

    const baseEstimate = computeUsageCostEstimate({
      sttModelKey,
      llmModelKey,
      ttsModelKey,
      livekitTransportKey: 'local:livekit-sfu',
      telephonyTransportKey: null,
      sttAudioSeconds,
      llmInputTokens,
      llmOutputTokens,
      ttsBillableCharacters,
      livekitParticipantSeconds: durationSec,
      telephonySeconds: 0,
    }, pricing);

    let telephonyInr = 0;
    if (sipBillingMode === 'PER_SECOND_SIP') {
      telephonyInr = (durationSec / 60) * sipRatePerMinuteInr;
    } else if (sipBillingMode === 'PULSE_60S_SIP') {
      telephonyInr = Math.ceil(durationSec / 60) * sipRatePerMinuteInr;
    }

    const infraInr = (durationSec / 60) * infraAllocationPerMinuteInr;
    const completedCallInr =
      baseEstimate.breakdownInr.sttInr +
      baseEstimate.breakdownInr.llmInr +
      baseEstimate.breakdownInr.ttsInr +
      telephonyInr +
      infraInr;

    // Blended cost per dialed attempt = (1 - unansweredRate) * completedCall + unansweredRate * unansweredOverhead
    const costPerAttemptedCallInr =
      ((1 - unansweredAttemptRate) * completedCallInr) +
      (unansweredAttemptRate * unansweredAttemptCostInr);

    // Effective cost per successfully verified COD order across retries & completion rate
    const connectedProbability = Math.max(0.1, 1 - unansweredAttemptRate);
    const effectiveSuccessPerAttempt = connectedProbability * connectedVerificationYield;
    const expectedRetryOverheadFactor = Math.max(1, averageDialedAttemptsPerOrder / (connectedProbability * averageDialedAttemptsPerOrder));
    const costPerVerifiedOrderInr =
      (costPerAttemptedCallInr / Math.max(0.05, effectiveSuccessPerAttempt)) *
      (1 + ((expectedRetryOverheadFactor - 1) * 0.08));

    // Unoptimized reference (no static cache, verbose prompts, 43% LLM fallback on gpt-4o-mini) for savings calculation
    const unoptimizedTtsChars = Math.round(uncachedTotalCharacters * (concisePromptsEnabled ? 1.28 : 1.0));
    const unoptimizedEst = computeUsageCostEstimate({
      sttModelKey,
      llmModelKey: 'openai:gpt-4o-mini',
      ttsModelKey,
      sttAudioSeconds,
      llmInputTokens: Math.round((profile.turns - 1) * 0.43 * 450),
      llmOutputTokens: Math.round((profile.turns - 1) * 0.43 * 95),
      ttsBillableCharacters: unoptimizedTtsChars,
      livekitParticipantSeconds: durationSec,
    }, pricing);
    const unoptimizedCompletedCallInr =
      unoptimizedEst.totalEstimatedAttemptInr + telephonyInr + infraInr;

    return Object.freeze({
      durationSeconds: durationSec,
      sttAudioSeconds,
      ttsBillableCharacters,
      ttsCachedCharactersSaved: uncachedTotalCharacters - ttsBillableCharacters,
      breakdownInr: Object.freeze({
        sttInr: baseEstimate.breakdownInr.sttInr,
        ttsInr: baseEstimate.breakdownInr.ttsInr,
        llmInr: baseEstimate.breakdownInr.llmInr,
        telephonyInr: round6(telephonyInr),
        infraInr: round6(infraInr),
      }),
      costPerCompletedCallInr: round6(completedCallInr),
      costPerAttemptedCallInr: round6(costPerAttemptedCallInr),
      costPerVerifiedOrderInr: round6(costPerVerifiedOrderInr),
      unoptimizedCompletedCallInr: round6(unoptimizedCompletedCallInr),
      savingsPerCompletedCallInr: round6(Math.max(0, unoptimizedCompletedCallInr - completedCallInr)),
      meetsRoutineOneInrCompletedTarget: completedCallInr <= 1.05,
    });
  });

  return Object.freeze({
    pricingSnapshotDate: pricing.snapshotDate || PRICING_SNAPSHOT_DATE,
    sipBillingMode,
    assumptions: Object.freeze({
      sttModelKey,
      ttsModelKey,
      llmModelKey,
      fastPathHitRate,
      staticPhraseCacheEnabled,
      concisePromptsEnabled,
      sipRatePerMinuteInr,
      infraAllocationPerMinuteInr,
      unansweredAttemptRate,
      averageDialedAttemptsPerOrder,
      connectedVerificationYield,
    }),
    rows: Object.freeze(rows),
  });
}

export function createSessionUsageTracker({
  sttModelKey = 'fake:deterministic',
  llmModelKey = 'fake:deterministic',
  ttsModelKey = 'fake:deterministic',
  livekitTransportKey = 'local:livekit-sfu',
  telephonyTransportKey = null,
  pricing = DEFAULT_PRICING_CONFIG,
  nowMs = () => performance.now(),
} = {}) {
  const startedAtMs = nowMs();
  let sttAudioSeconds = 0;
  let llmInputTokens = 0;
  let llmCachedInputTokens = 0;
  let llmOutputTokens = 0;
  let llmReasoningTokens = 0;
  let llmRequests = 0;
  const llmFailures = {
    timeout: 0,
    rateLimit: 0,
    authOrAccess: 0,
    schemaOrMalformed: 0,
    cancelled: 0,
    circuitOpen: 0,
    capExceeded: 0,
    other: 0,
  };
  let ttsGeneratedCharacters = 0;
  let ttsCachedCharacters = 0;
  let ttsAudioSeconds = 0;
  let telephonySeconds = 0;
  let explicitParticipantSeconds = null;
  const retries = { stt: 0, llm: 0, tts: 0, webhook: 0 };

  return {
    addSttAudioSeconds(sec) {
      if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) sttAudioSeconds += sec;
    },
    addLlmUsage({ inputTokens = 0, cachedInputTokens = 0, outputTokens = 0, reasoningTokens = 0 } = {}) {
      llmRequests++;
      if (inputTokens > 0) llmInputTokens += inputTokens;
      if (cachedInputTokens > 0) llmCachedInputTokens += Math.min(inputTokens || cachedInputTokens, cachedInputTokens);
      if (outputTokens > 0) llmOutputTokens += outputTokens;
      if (reasoningTokens > 0) llmReasoningTokens += reasoningTokens;
    },
    recordLlmFailure(reason = 'other') {
      if (Object.hasOwn(llmFailures, reason)) llmFailures[reason]++;
      else llmFailures.other++;
    },
    addTtsUsage({ characters = 0, audioSeconds = 0, cached = false } = {}) {
      if (characters > 0) {
        if (cached) ttsCachedCharacters += characters;
        else ttsGeneratedCharacters += characters;
      }
      if (audioSeconds > 0) ttsAudioSeconds += audioSeconds;
    },
    setLiveKitParticipantSeconds(sec) {
      if (typeof sec === 'number' && Number.isFinite(sec) && sec >= 0) {
        explicitParticipantSeconds = sec;
      }
    },
    addTelephonySeconds(sec) {
      if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) telephonySeconds += sec;
    },
    recordRetry(category = 'webhook') {
      if (Object.hasOwn(retries, category)) retries[category]++;
    },
    snapshot() {
      const elapsedSec = Math.max(0, (nowMs() - startedAtMs) / 1000);
      const livekitParticipantSeconds = explicitParticipantSeconds !== null ? explicitParticipantSeconds : elapsedSec;
      const totalRetries = retries.stt + retries.llm + retries.tts + retries.webhook;
      const metrics = {
        sttModelKey,
        llmModelKey,
        ttsModelKey,
        livekitTransportKey,
        telephonyTransportKey,
        sttAudioSeconds: round6(sttAudioSeconds),
        llmRequests,
        llmInputTokens,
        llmCachedInputTokens,
        llmOutputTokens,
        llmReasoningTokens,
        llmFailures: Object.freeze({
          ...llmFailures,
          total: Object.values(llmFailures).reduce((a, b) => a + b, 0),
        }),
        ttsBillableCharacters: ttsGeneratedCharacters,
        ttsCachedCharacters,
        ttsTotalCharacters: ttsGeneratedCharacters + ttsCachedCharacters,
        ttsAudioSeconds: round6(ttsAudioSeconds),
        livekitParticipantSeconds: round6(livekitParticipantSeconds),
        telephonySeconds: round6(telephonySeconds),
        providerRetries: Object.freeze({ ...retries, total: totalRetries }),
      };
      const cost = computeUsageCostEstimate(metrics, pricing);
      return Object.freeze({
        ...metrics,
        cost,
      });
    },
  };
}

export const DEFAULT_GST_RATE_PCT = 18.0;

export function computeCampaignExposureWithGst(limits = {}, {
  sttModelKey = 'sarvam:saaras:v4',
  ttsModelKey = 'sarvam:bulbul:v4-flash',
  gstRatePct = DEFAULT_GST_RATE_PCT,
  pricing = DEFAULT_PRICING_CONFIG,
} = {}) {
  const worstCaseSttSec = Math.max(limits.maxAudioSeconds || 75, limits.maxSessionDurationSeconds || 90);
  const worstCaseTtsChars = limits.maxTtsCharacters || 1200;
  const est = computeUsageCostEstimate({
    sttModelKey,
    llmModelKey: 'none:disabled',
    ttsModelKey,
    livekitTransportKey: 'local:livekit-sfu',
    telephonyTransportKey: null,
    sttAudioSeconds: worstCaseSttSec,
    ttsBillableCharacters: worstCaseTtsChars,
    livekitParticipantSeconds: limits.maxSessionDurationSeconds || 90,
    telephonySeconds: 0,
  }, pricing);
  const multiplier = 1 + Math.max(0, Number(gstRatePct || 0)) / 100;
  const preGstInr = est.totalEstimatedAttemptInr;
  const gstInclusiveInr = round6(preGstInr * multiplier);
  const roundedReserveInr = round6(Math.ceil(gstInclusiveInr * 20) / 20);
  return Object.freeze({
    sttModelKey,
    ttsModelKey,
    gstRatePct: Number(gstRatePct || 0),
    worstCaseSttSeconds: worstCaseSttSec,
    worstCaseTtsCharacters: worstCaseTtsChars,
    preGstInr,
    gstInr: round6(gstInclusiveInr - preGstInr),
    gstInclusiveInr,
    roundedReserveInr,
    breakdownPreGstInr: est.breakdownInr,
  });
}

/**
 * Persistent bounded live-test reservation ledger & emergency kill-switch.
 * By default `cumulativeSpendingLimitInr` is 0.00 INR (no live spend authorized).
 * Supports isolated campaign ledgers via `campaignId` (refuses to reuse historical ledgers).
 */
export function openLiveBudgetGuard(ledgerPath, rawLimits = {}) {
  if (typeof ledgerPath !== 'string' || !ledgerPath || ledgerPath === ':memory:') {
    throw new Error('Live budget guard requires a persistent file path');
  }
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const db = new DatabaseSync(ledgerPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS budget_control (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      emergency_shutdown INTEGER NOT NULL DEFAULT 0,
      shutdown_reason TEXT,
      campaign_id TEXT,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO budget_control (id, emergency_shutdown, shutdown_reason, updated_at)
    VALUES (1, 0, NULL, unixepoch())
    ON CONFLICT(id) DO NOTHING;

    CREATE TABLE IF NOT EXISTS budget_reservations (
      session_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      reserved_inr REAL NOT NULL,
      actual_inr REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      session_kind TEXT NOT NULL DEFAULT 'CONVERSATION',
      lifecycle_stage TEXT NOT NULL DEFAULT 'RESERVED',
      provider_request_initiated INTEGER NOT NULL DEFAULT 0,
      potentially_billable INTEGER NOT NULL DEFAULT 0,
      audio_generated INTEGER NOT NULL DEFAULT 0,
      conversation_established INTEGER NOT NULL DEFAULT 0,
      failure_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS llm_usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      model_key TEXT NOT NULL,
      status TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_inr REAL NOT NULL DEFAULT 0,
      latency_ms REAL NOT NULL DEFAULT 0,
      failure_code TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  const ctrlCols = new Set(db.prepare('PRAGMA table_info(budget_control)').all().map(c => c.name));
  if (!ctrlCols.has('campaign_id')) {
    db.exec('ALTER TABLE budget_control ADD COLUMN campaign_id TEXT');
  }

  const existingCols = new Set(
    db.prepare('PRAGMA table_info(budget_reservations)').all().map(c => c.name),
  );
  const additiveColumns = [
    ["session_kind", "TEXT NOT NULL DEFAULT 'CONVERSATION'"],
    ["lifecycle_stage", "TEXT NOT NULL DEFAULT 'RESERVED'"],
    ["provider_request_initiated", "INTEGER NOT NULL DEFAULT 0"],
    ["potentially_billable", "INTEGER NOT NULL DEFAULT 0"],
    ["audio_generated", "INTEGER NOT NULL DEFAULT 0"],
    ["conversation_established", "INTEGER NOT NULL DEFAULT 0"],
    ["failure_reason", "TEXT"],
    ["estimated_gst_inclusive_inr", "REAL NOT NULL DEFAULT 0"],
  ];
  for (const [colName, colDef] of additiveColumns) {
    if (!existingCols.has(colName)) {
      db.exec(`ALTER TABLE budget_reservations ADD COLUMN ${colName} ${colDef}`);
    }
  }

  const requestedCampaignId = typeof rawLimits.campaignId === 'string' && rawLimits.campaignId.trim()
    ? rawLimits.campaignId.trim().slice(0, 80)
    : null;
  if (requestedCampaignId) {
    const ctrlRow = db.prepare('SELECT campaign_id FROM budget_control WHERE id = 1').get();
    const existingResCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM budget_reservations').get()?.cnt || 0);
    if (ctrlRow?.campaign_id && ctrlRow.campaign_id !== requestedCampaignId) {
      db.close();
      throw new Error(`Budget ledger campaign mismatch: ledger belongs to "${ctrlRow.campaign_id}", refusing "${requestedCampaignId}"`);
    }
    if (!ctrlRow?.campaign_id && existingResCount > 0) {
      db.close();
      throw new Error(`Refusing to repurpose historical ledger with ${existingResCount} existing row(s) for campaign "${requestedCampaignId}"`);
    }
    if (!ctrlRow?.campaign_id) {
      db.prepare('UPDATE budget_control SET campaign_id = ?, updated_at = ? WHERE id = 1')
        .run(requestedCampaignId, Math.floor(Date.now() / 1000));
    }
  }

  let currentSpendingLimitInr = Math.max(0, Number(rawLimits.cumulativeSpendingLimitInr ?? 0));
  const gstRatePct = Math.max(0, Math.min(50, Number(rawLimits.gstRatePct ?? 0)));
  const blockDiagnostics = Boolean(rawLimits.blockDiagnostics ?? false);
  const lockLimits = Boolean(rawLimits.lockLimits ?? false);
  const limits = Object.freeze({
    campaignId: requestedCampaignId,
    lockLimits,
    blockDiagnostics,
    gstRatePct,
    maxConcurrentSessions: Math.max(1, Number(rawLimits.maxConcurrentSessions ?? 1)),
    maxAuthorizedAttempts: Math.max(0, Number(rawLimits.maxAuthorizedAttempts ?? 0)),
    maxSessionDurationSeconds: Math.max(15, Number(rawLimits.maxSessionDurationSeconds ?? 90)),
    maxProviderRetries: Math.max(0, Number(rawLimits.maxProviderRetries ?? 0)),
    maxLlmRequests: Math.max(0, Number(rawLimits.maxLlmRequests ?? 0)),
    maxAudioSeconds: Math.max(5, Number(rawLimits.maxAudioSeconds ?? 75)),
    maxTtsCharacters: Math.max(50, Number(rawLimits.maxTtsCharacters ?? 1200)),
    // Strictly 0.00 INR unless explicitly configured by an authorized operator
    get cumulativeSpendingLimitInr() { return currentSpendingLimitInr; },
    defaultSessionReservationInr: Math.max(0.25, Number(rawLimits.defaultSessionReservationInr ?? 3.25)),
  });

  function expireStaleReservations(nowSec = Math.floor(Date.now() / 1000)) {
    db.prepare(`
      UPDATE budget_reservations
         SET status = 'EXPIRED_SETTLED',
             lifecycle_stage = CASE
               WHEN lifecycle_stage = 'RESERVED' THEN 'EXPIRED_UNCONFIRMED'
               ELSE lifecycle_stage
             END,
             potentially_billable = 1,
             actual_inr = CASE WHEN actual_inr > 0 THEN actual_inr ELSE reserved_inr END,
             updated_at = ?
       WHERE status = 'ACTIVE' AND expires_at <= ?
    `).run(nowSec, nowSec);
  }

  function totals(nowSec = Math.floor(Date.now() / 1000)) {
    expireStaleReservations(nowSec);
    const ctl = db.prepare('SELECT emergency_shutdown, shutdown_reason FROM budget_control WHERE id = 1').get();
    const activeRow = db.prepare(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(reserved_inr), 0) AS reserved FROM budget_reservations WHERE status = 'ACTIVE'"
    ).get();
    const activeConvRow = db.prepare(
      "SELECT COUNT(*) AS cnt FROM budget_reservations WHERE status = 'ACTIVE' AND session_kind = 'CONVERSATION'"
    ).get();
    const settledConvRow = db.prepare(
      "SELECT COUNT(*) AS settled_cnt FROM budget_reservations WHERE status IN ('COMMITTED', 'EXPIRED_SETTLED', 'ABORTED') AND session_kind = 'CONVERSATION'"
    ).get();
    const spentRow = db.prepare(
      "SELECT COUNT(*) AS settled_cnt, COALESCE(SUM(actual_inr), 0) AS spent, COALESCE(SUM(estimated_gst_inclusive_inr), 0) AS spent_gst FROM budget_reservations WHERE status IN ('COMMITTED', 'EXPIRED_SETTLED', 'ABORTED')"
    ).get();
    const releasedRow = db.prepare(
      "SELECT COUNT(*) AS released_cnt FROM budget_reservations WHERE status = 'RELEASED_UNUSED'"
    ).get();
    const diagRow = db.prepare(
      "SELECT COUNT(*) AS diag_cnt FROM budget_reservations WHERE session_kind = 'TTS_DIAGNOSTIC' AND status IN ('ACTIVE', 'COMMITTED', 'EXPIRED_SETTLED', 'ABORTED')"
    ).get();
    const totalAttempts = Number(activeConvRow?.cnt || 0) + Number(settledConvRow?.settled_cnt || 0);
    const reservedInr = round6(activeRow?.reserved || 0);
    const committedInr = round6(spentRow?.spent || 0);
    const gstCommittedInr = round6(spentRow?.spent_gst || 0);
    const exposureInr = round6(Number(activeRow?.reserved || 0) + Number(spentRow?.spent || 0));
    const remainingAttempts = limits.maxAuthorizedAttempts > 0
      ? Math.max(0, limits.maxAuthorizedAttempts - totalAttempts)
      : 0;
    const remainingBudgetInr = round6(Math.max(0, limits.cumulativeSpendingLimitInr - exposureInr));
    const exposureCheck = gstRatePct > 0
      ? computeCampaignExposureWithGst(limits, { gstRatePct })
      : null;
    return {
      campaignId: requestedCampaignId,
      diagnosticsBlockedForCampaign: blockDiagnostics,
      gstRatePct,
      emergencyShutdown: Boolean(ctl?.emergency_shutdown),
      shutdownReason: ctl?.shutdown_reason || null,
      activeSessions: Number(activeRow?.cnt || 0),
      totalAttemptsUsed: totalAttempts,
      remainingAttempts,
      releasedUnusedAttempts: Number(releasedRow?.released_cnt || 0),
      diagnosticAttemptsUsed: Number(diagRow?.diag_cnt || 0),
      reservedAllowanceInr: reservedInr,
      reservedInr,
      estimatedConsumedInr: committedInr,
      committedSpendInr: committedInr,
      estimatedGstInclusiveSpendInr: gstCommittedInr > 0 ? gstCommittedInr : committedInr,
      cumulativeExposureInr: exposureInr,
      remainingBudgetInr,
      campaignMaxExposureCheck: exposureCheck,
      actualProviderBillingStatus: 'UNRECONCILED_CHECK_PROVIDER_CONSOLE',
      billingCapDisclaimer: 'Application-level accounting tracks reserved and estimated usage only; it does not enforce an absolute provider-side invoice cap.',
      limits,
    };
  }

  return {
    limits,
    status: totals,
    updateSpendingLimit(nextLimitInr) {
      if (lockLimits) return currentSpendingLimitInr;
      currentSpendingLimitInr = Math.max(0, Number(nextLimitInr ?? 0));
      return currentSpendingLimitInr;
    },

    hasActiveReservation(sessionId, nowSec = Math.floor(Date.now() / 1000)) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
      expireStaleReservations(nowSec);
      const row = db.prepare(
        "SELECT 1 AS ok FROM budget_reservations WHERE session_id = ? AND status = 'ACTIVE'"
      ).get(sessionId);
      return Boolean(row?.ok);
    },

    reserveSession(sessionId, requestedReservationInr = limits.defaultSessionReservationInr, nowSec = Math.floor(Date.now() / 1000), options = {}) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { allowed: false, code: 'INVALID_SESSION_ID' };
      }
      const sessionKind = options?.sessionKind === 'TTS_DIAGNOSTIC' ? 'TTS_DIAGNOSTIC' : 'CONVERSATION';
      if (sessionKind === 'TTS_DIAGNOSTIC' && blockDiagnostics) {
        return { allowed: false, code: 'DIAGNOSTICS_BLOCKED_IN_CAMPAIGN', status: totals(nowSec) };
      }
      if (sessionKind === 'CONVERSATION' && gstRatePct > 0) {
        const expCheck = computeCampaignExposureWithGst(limits, { gstRatePct });
        if (expCheck.gstInclusiveInr > limits.defaultSessionReservationInr + 1e-9) {
          return {
            allowed: false,
            code: 'EXPOSURE_EXCEEDS_RESERVATION_CAP',
            status: totals(nowSec),
            exposureCheck: expCheck,
          };
        }
      }
      if ((lockLimits || Boolean(requestedCampaignId)) && requestedReservationInr > limits.defaultSessionReservationInr + 1e-9) {
        return { allowed: false, code: 'RESERVATION_CAP_EXCEEDED', status: totals(nowSec) };
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const snap = totals(nowSec);
        if (snap.emergencyShutdown) {
          db.exec('COMMIT');
          return { allowed: false, code: 'EMERGENCY_SHUTDOWN_ACTIVE', reason: snap.shutdownReason };
        }
        if (limits.cumulativeSpendingLimitInr <= 0) {
          db.exec('COMMIT');
          return { allowed: false, code: 'LIVE_SPEND_NOT_AUTHORIZED', status: snap };
        }
        const existing = db.prepare('SELECT status, reserved_inr FROM budget_reservations WHERE session_id = ?').get(sessionId);
        if (existing) {
          db.exec('COMMIT');
          return existing.status === 'ACTIVE'
            ? { allowed: true, idempotent: true, reservedInr: existing.reserved_inr }
            : { allowed: false, code: 'SESSION_ALREADY_CLOSED' };
        }
        if (sessionKind === 'CONVERSATION' &&
            limits.maxAuthorizedAttempts > 0 &&
            snap.totalAttemptsUsed >= limits.maxAuthorizedAttempts) {
          db.exec('COMMIT');
          return { allowed: false, code: 'MAX_AUTHORIZED_ATTEMPTS_REACHED', status: snap };
        }
        if (snap.activeSessions >= limits.maxConcurrentSessions) {
          db.exec('COMMIT');
          return { allowed: false, code: 'CONCURRENT_SESSION_LIMIT', status: snap };
        }
        const reserveAmt = Math.max(0.01, Number(requestedReservationInr));
        if (snap.cumulativeExposureInr + reserveAmt > limits.cumulativeSpendingLimitInr + 1e-9) {
          db.exec('COMMIT');
          return { allowed: false, code: 'CUMULATIVE_BUDGET_EXCEEDED', status: snap };
        }
        db.prepare(`
          INSERT INTO budget_reservations (
            session_id, status, reserved_inr, actual_inr, created_at, expires_at, updated_at,
            session_kind, lifecycle_stage, provider_request_initiated, potentially_billable,
            audio_generated, conversation_established, failure_reason
          )
          VALUES (?, 'ACTIVE', ?, 0, ?, ?, ?, ?, 'RESERVED', 0, 0, 0, 0, NULL)
        `).run(sessionId, reserveAmt, nowSec, nowSec + limits.maxSessionDurationSeconds + 15, nowSec, sessionKind);
        db.exec('COMMIT');
        return { allowed: true, reservedInr: reserveAmt, sessionKind, limits };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },

    recordLifecycleStage(sessionId, stage, meta = {}, nowSec = Math.floor(Date.now() / 1000)) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
      const validStages = new Set([
        'RESERVED',
        'WORKER_STARTUP_FAILED',
        'PROVIDER_REQUEST_INITIATED',
        'POTENTIALLY_BILLABLE',
        'AUDIO_GENERATED',
        'CONVERSATION_ESTABLISHED',
        'COMPLETED',
      ]);
      const nextStage = validStages.has(stage) ? stage : 'RESERVED';
      const provInit = (nextStage === 'PROVIDER_REQUEST_INITIATED' ||
        nextStage === 'POTENTIALLY_BILLABLE' ||
        nextStage === 'AUDIO_GENERATED' ||
        nextStage === 'CONVERSATION_ESTABLISHED' ||
        meta?.providerRequestInitiated === true) ? 1 : 0;
      const billable = (provInit === 1 || meta?.potentiallyBillable === true) ? 1 : 0;
      const audioGen = (nextStage === 'AUDIO_GENERATED' || nextStage === 'CONVERSATION_ESTABLISHED' || meta?.audioGenerated === true) ? 1 : 0;
      const convEst = (nextStage === 'CONVERSATION_ESTABLISHED' || nextStage === 'COMPLETED' || meta?.conversationEstablished === true) ? 1 : 0;
      const failureReason = typeof meta?.failureReason === 'string' ? meta.failureReason.slice(0, 240) : null;

      db.prepare(`
        UPDATE budget_reservations
           SET lifecycle_stage = ?,
               provider_request_initiated = CASE WHEN provider_request_initiated = 1 THEN 1 ELSE ? END,
               potentially_billable = CASE WHEN potentially_billable = 1 THEN 1 ELSE ? END,
               audio_generated = CASE WHEN audio_generated = 1 THEN 1 ELSE ? END,
               conversation_established = CASE WHEN conversation_established = 1 THEN 1 ELSE ? END,
               failure_reason = COALESCE(?, failure_reason),
               updated_at = ?
         WHERE session_id = ?
      `).run(nextStage, provInit, billable, audioGen, convEst, failureReason, nowSec, sessionId);
      return db.prepare('SELECT * FROM budget_reservations WHERE session_id = ?').get(sessionId) || null;
    },

    /**
     * Releases an ACTIVE reservation ONLY when SQLite evidence proves zero provider requests
     * and zero potentially billable activity occurred. Preserves the historical row in
     * `budget_reservations` (`status = 'RELEASED_UNUSED'`).
     */
    releaseUnusedReservation(sessionId, failureReason = 'WORKER_STARTUP_FAILED', stage = 'WORKER_STARTUP_FAILED', nowSec = Math.floor(Date.now() / 1000)) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { released: false, reason: 'INVALID_SESSION_ID', status: totals(nowSec) };
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.prepare('SELECT * FROM budget_reservations WHERE session_id = ?').get(sessionId);
        if (!row) {
          db.exec('COMMIT');
          return { released: false, reason: 'NOT_FOUND', status: totals(nowSec) };
        }
        if (row.status === 'RELEASED_UNUSED') {
          db.exec('COMMIT');
          return { released: true, idempotent: true, status: totals(nowSec) };
        }
        if (row.provider_request_initiated === 1 || row.potentially_billable === 1 || Number(row.actual_inr || 0) > 0) {
          // Evidence shows a provider request may have been sent — NEVER release as unused!
          if (row.status === 'ACTIVE') {
            db.prepare(`
              UPDATE budget_reservations
                 SET status = 'ABORTED',
                     actual_inr = CASE WHEN actual_inr > 0 THEN actual_inr ELSE reserved_inr END,
                     failure_reason = COALESCE(?, failure_reason),
                     updated_at = ?
               WHERE session_id = ?
            `).run(String(failureReason || 'ABORTED_AFTER_PROVIDER_REQUEST').slice(0, 240), nowSec, sessionId);
          }
          db.exec('COMMIT');
          return { released: false, reason: 'POTENTIALLY_BILLABLE_CANNOT_RELEASE', status: totals(nowSec) };
        }
        if (row.status !== 'ACTIVE') {
          db.exec('COMMIT');
          return { released: false, reason: 'ALREADY_SETTLED', status: totals(nowSec) };
        }
        db.prepare(`
          UPDATE budget_reservations
             SET status = 'RELEASED_UNUSED',
                 lifecycle_stage = ?,
                 actual_inr = 0,
                 failure_reason = ?,
                 updated_at = ?
           WHERE session_id = ?
        `).run(
          String(stage || 'WORKER_STARTUP_FAILED').slice(0, 64),
          String(failureReason || 'WORKER_STARTUP_FAILED').slice(0, 240),
          nowSec,
          sessionId,
        );
        db.exec('COMMIT');
        return { released: true, status: totals(nowSec) };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },

    getReservation(sessionId) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
      return db.prepare('SELECT * FROM budget_reservations WHERE session_id = ?').get(sessionId) || null;
    },

    listHistory(limit = 20) {
      const bounded = Math.max(1, Math.min(100, Number(limit || 20)));
      return db.prepare('SELECT * FROM budget_reservations ORDER BY created_at DESC, rowid DESC LIMIT ?').all(bounded);
    },

    recordLlmEvent({
      sessionId,
      modelKey = 'openai:gpt-6-luna',
      status = 'COMPLETED',
      inputTokens = 0,
      cachedInputTokens = 0,
      outputTokens = 0,
      estimatedInr = 0,
      latencyMs = 0,
      failureCode = null,
      nowSec = Math.floor(Date.now() / 1000),
    } = {}) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
      db.prepare(`
        INSERT INTO llm_usage_events (
          session_id, model_key, status, input_tokens, cached_input_tokens,
          output_tokens, estimated_inr, latency_ms, failure_code, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sessionId.trim().slice(0, 128),
        String(modelKey || 'openai:gpt-6-luna').slice(0, 64),
        String(status || 'COMPLETED').slice(0, 48),
        Math.max(0, Math.round(Number(inputTokens || 0))),
        Math.max(0, Math.round(Number(cachedInputTokens || 0))),
        Math.max(0, Math.round(Number(outputTokens || 0))),
        round6(estimatedInr),
        round6(latencyMs),
        failureCode ? String(failureCode).slice(0, 80) : null,
        nowSec,
      );
      return this.llmUsageSummary();
    },

    llmUsageSummary() {
      const row = db.prepare(`
        SELECT COUNT(*) AS total_events,
               SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_events,
               SUM(CASE WHEN status = 'TIMEOUT' THEN 1 ELSE 0 END) AS timeout_events,
               SUM(CASE WHEN status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END) AS failed_events,
               SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled_events,
               COALESCE(SUM(input_tokens), 0) AS input_tokens,
               COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
               COALESCE(SUM(output_tokens), 0) AS output_tokens,
               COALESCE(SUM(estimated_inr), 0) AS estimated_inr
          FROM llm_usage_events
      `).get();
      return Object.freeze({
        totalEvents: Number(row?.total_events || 0),
        completedEvents: Number(row?.completed_events || 0),
        timeoutEvents: Number(row?.timeout_events || 0),
        failedEvents: Number(row?.failed_events || 0),
        cancelledEvents: Number(row?.cancelled_events || 0),
        inputTokens: Number(row?.input_tokens || 0),
        cachedInputTokens: Number(row?.cached_input_tokens || 0),
        outputTokens: Number(row?.output_tokens || 0),
        estimatedInr: round6(row?.estimated_inr || 0),
      });
    },

    checkMidSessionBounds(usageSnapshot) {
      if (!usageSnapshot) return { ok: true };
      if ((usageSnapshot.llmRequests || 0) > limits.maxLlmRequests) {
        return { ok: false, code: 'MAX_LLM_REQUESTS_EXCEEDED' };
      }
      if ((usageSnapshot.sttAudioSeconds || 0) > limits.maxAudioSeconds) {
        return { ok: false, code: 'MAX_AUDIO_USAGE_EXCEEDED' };
      }
      if ((usageSnapshot.ttsBillableCharacters || 0) > limits.maxTtsCharacters) {
        return { ok: false, code: 'MAX_TTS_CHARACTERS_EXCEEDED' };
      }
      if ((usageSnapshot.providerRetries?.total || 0) > limits.maxProviderRetries) {
        return { ok: false, code: 'MAX_PROVIDER_RETRIES_EXCEEDED' };
      }
      if ((usageSnapshot.livekitParticipantSeconds || 0) > limits.maxSessionDurationSeconds) {
        return { ok: false, code: 'MAX_SESSION_DURATION_EXCEEDED' };
      }
      return { ok: true };
    },

    settleSession(sessionId, actualInr = 0, terminalStatus = 'COMMITTED', nowSec = Math.floor(Date.now() / 1000), options = {}) {
      const finalStatus = ['COMMITTED', 'ABORTED'].includes(terminalStatus) ? terminalStatus : 'COMMITTED';
      const settledPreGst = Math.max(0, Number(actualInr || 0));
      const explicitGst = options?.gstInclusiveInr !== undefined ? Number(options.gstInclusiveInr) : null;
      const settledGstInclusive = explicitGst !== null && Number.isFinite(explicitGst)
        ? Math.max(settledPreGst, explicitGst)
        : (gstRatePct > 0 ? round6(settledPreGst * (1 + gstRatePct / 100)) : settledPreGst);
      const ledgerCharge = gstRatePct > 0 ? settledGstInclusive : settledPreGst;
      db.prepare(`
        UPDATE budget_reservations
           SET status = ?,
               lifecycle_stage = CASE
                 WHEN ? = 'COMMITTED' THEN 'COMPLETED'
                 ELSE lifecycle_stage
               END,
               potentially_billable = CASE
                 WHEN ? = 'COMMITTED' OR ? > 0 THEN 1
                 ELSE potentially_billable
               END,
               actual_inr = CASE
                 WHEN ? > actual_inr THEN ?
                 ELSE actual_inr
               END,
               estimated_gst_inclusive_inr = CASE
                 WHEN ? > estimated_gst_inclusive_inr THEN ?
                 ELSE estimated_gst_inclusive_inr
               END,
               updated_at = ?
         WHERE session_id = ?
           AND status != 'RELEASED_UNUSED'
      `).run(
        finalStatus,
        finalStatus,
        finalStatus,
        ledgerCharge,
        ledgerCharge,
        ledgerCharge,
        settledGstInclusive,
        settledGstInclusive,
        nowSec,
        sessionId,
      );
      return totals(nowSec);
    },

    triggerEmergencyShutdown(reason = 'OPERATOR_EMERGENCY_STOP', nowSec = Math.floor(Date.now() / 1000)) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE budget_control SET emergency_shutdown = 1, shutdown_reason = ?, updated_at = ? WHERE id = 1')
          .run(String(reason).slice(0, 160), nowSec);
        db.prepare(`
          UPDATE budget_reservations
             SET status = 'ABORTED',
                 actual_inr = CASE WHEN actual_inr > 0 THEN actual_inr ELSE reserved_inr END,
                 updated_at = ?
           WHERE status = 'ACTIVE'
        `).run(nowSec);
        db.exec('COMMIT');
        return totals(nowSec);
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },

    close() {
      db.close();
    },
  };
}

/**
 * Configurable Telephony Provider Rate Card (Phase 4B.1 Section 9).
 *
 * Honesty & provenance rules:
 * - Sarvam `saaras:v4` (INR 0.49/min) and `bulbul:v4-flash` (INR 2.00/1k chars) are VERIFIED_PUBLISHED.
 * - Vobiz, Twilio, monthly DID rental, LiveKit SIP, infrastructure, and tax rates are configurable and
 *   explicitly tagged (`ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONTRACT` unless overridden via verified contract).
 */
export function createTelephonyRateCard(overrides = {}) {
  const providerId = String(overrides.providerId || 'VOBIZ_INDIA').toUpperCase();
  const sipRateExplicit = overrides.sipRatePerMinuteInr !== undefined;
  const didExplicit = overrides.monthlyDidRentalInr !== undefined;
  const pulseExplicit = overrides.billingPulseSeconds !== undefined;

  return Object.freeze({
    providerId,
    currency: 'INR',
    callSetupFeeInr: Math.max(0, Number(overrides.callSetupFeeInr ?? 0.0)),
    // Vobiz public AI voice reference ~INR 0.42/min; conservative Indian SIP carrier estimate INR 0.65/min
    sipRatePerMinuteInr: Math.max(0, Number(overrides.sipRatePerMinuteInr ?? (providerId === 'VOBIZ_INDIA' ? 0.42 : 0.65))),
    sipRateProvenance: overrides.sipRateProvenance || (
      sipRateExplicit ? 'CONFIGURED_CONTRACT_RATE' : 'ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONSOLE'
    ),
    billingPulseSeconds: Math.max(1, Math.round(Number(overrides.billingPulseSeconds ?? 1))),
    billingPulseProvenance: pulseExplicit ? 'CONFIGURED_CONTRACT_PULSE' : 'ASSUMED_PER_SECOND_OR_VERIFY_PULSE',
    ringingBillableOnPstn: Boolean(overrides.ringingBillableOnPstn ?? false),
    monthlyDidRentalInr: Math.max(0, Number(overrides.monthlyDidRentalInr ?? 250.0)),
    didRentalProvenance: didExplicit ? 'CONFIGURED_DID_RENTAL' : 'ASSUMED_INDIAN_DID_ESTIMATE',
    expectedMonthlyCallsPerDid: Math.max(1, Math.round(Number(overrides.expectedMonthlyCallsPerDid ?? 3000))),
    livekitSipPerMinuteInr: Math.max(0, Number(overrides.livekitSipPerMinuteInr ?? 0.0)), // 0.0 self-hosted; >0 LiveKit Cloud SIP
    livekitProvenance: overrides.livekitSipPerMinuteInr > 0 ? 'ASSUMED_LIVEKIT_CLOUD_SIP_ESTIMATE' : 'SELF_HOSTED_INFRA_INCLUDED',
    sttRatePerMinuteInr: Math.max(0, Number(overrides.sttRatePerMinuteInr ?? 0.49)),
    sttProvenance: 'VERIFIED_SARVAM_PAYG_PUBLISHED',
    ttsRatePer1kCharsInr: Math.max(0, Number(overrides.ttsRatePer1kCharsInr ?? 2.0)),
    ttsProvenance: 'VERIFIED_SARVAM_BULBUL_V4_FLASH_PUBLISHED',
    infraAllocationPerMinuteInr: Math.max(0, Number(overrides.infraAllocationPerMinuteInr ?? 0.08)),
    taxRatePct: Math.max(0, Math.min(50, Number(overrides.taxRatePct ?? 18.0))), // Standard 18% Indian GST
    unansweredAttemptRate: Math.max(0, Math.min(0.95, Number(overrides.unansweredAttemptRate ?? 0.22))),
    connectedVerificationYield: Math.max(0.05, Math.min(1, Number(overrides.connectedVerificationYield ?? 0.72))),
  });
}

/**
 * Computes itemized telephony call accounting across setup, ringing, pulse-quantized connected duration,
 * DID amortization, LiveKit SIP, Sarvam STT/TTS, infra, GST, failed-call overhead, and verified-order yield.
 */
export function computeTelephonyCallCostAccounting(callMetrics = {}, rateCardInput = {}) {
  const card = rateCardInput?.sipRateProvenance ? rateCardInput : createTelephonyRateCard(rateCardInput);
  const ringingSeconds = Math.max(0, Number(callMetrics.ringingSeconds ?? 12));
  const connectedSeconds = Math.max(0, Number(callMetrics.connectedSeconds ?? 0));
  const answered = connectedSeconds > 0 && callMetrics.answered !== false;
  const sttAudioSeconds = Math.max(0, Number(callMetrics.sttAudioSeconds ?? (answered ? connectedSeconds * 0.86 : 0)));
  const ttsBillableCharacters = Math.max(0, Math.round(Number(callMetrics.ttsBillableCharacters ?? (answered ? 134 : 0))));

  const billedConnectedSeconds = answered
    ? Math.ceil(connectedSeconds / card.billingPulseSeconds) * card.billingPulseSeconds
    : 0;
  const billedRingingSeconds = card.ringingBillableOnPstn ? ringingSeconds : 0;
  const totalHoldMinutes = (ringingSeconds + connectedSeconds) / 60;

  const setupInr = answered || callMetrics.chargeSetupOnUnanswered === true ? card.callSetupFeeInr : 0;
  const sipTalkInr = ((billedConnectedSeconds + billedRingingSeconds) / 60) * card.sipRatePerMinuteInr;
  const didAllocationInr = card.monthlyDidRentalInr / card.expectedMonthlyCallsPerDid;
  const livekitInr = answered ? (connectedSeconds / 60) * card.livekitSipPerMinuteInr : 0;
  const sttInr = (sttAudioSeconds / 60) * card.sttRatePerMinuteInr;
  const ttsInr = (ttsBillableCharacters / 1000) * card.ttsRatePer1kCharsInr;
  const infraInr = totalHoldMinutes * card.infraAllocationPerMinuteInr;

  const subtotalExclTaxInr = setupInr + sipTalkInr + didAllocationInr + livekitInr + sttInr + ttsInr + infraInr;
  const taxInr = subtotalExclTaxInr * (card.taxRatePct / 100);
  const totalInclTaxInr = subtotalExclTaxInr + taxInr;

  // Unanswered/failed attempt cost (0 connected seconds, ~18s ringing hold + DID share)
  const failedHoldInfraInr = (18 / 60) * card.infraAllocationPerMinuteInr;
  const failedAttemptExclTaxInr = didAllocationInr + failedHoldInfraInr;
  const failedAttemptInclTaxInr = failedAttemptExclTaxInr * (1 + card.taxRatePct / 100);

  const connectedSuccessProb = (1 - card.unansweredAttemptRate) * card.connectedVerificationYield;
  const blendedAttemptExclTaxInr = answered
    ? ((1 - card.unansweredAttemptRate) * subtotalExclTaxInr) + (card.unansweredAttemptRate * failedAttemptExclTaxInr)
    : failedAttemptExclTaxInr;
  const costPerSuccessfulVerificationExclTaxInr = answered
    ? blendedAttemptExclTaxInr / Math.max(0.05, connectedSuccessProb)
    : null;
  const costPerSuccessfulVerificationInclTaxInr = costPerSuccessfulVerificationExclTaxInr !== null
    ? costPerSuccessfulVerificationExclTaxInr * (1 + card.taxRatePct / 100)
    : null;

  const round6 = n => Number(n.toFixed(6));

  return Object.freeze({
    providerId: card.providerId,
    answered,
    durations: Object.freeze({
      ringingSeconds,
      connectedSeconds,
      billedConnectedSeconds,
      billingPulseSeconds: card.billingPulseSeconds,
      sttAudioSeconds: round6(sttAudioSeconds),
      ttsBillableCharacters,
    }),
    provenance: Object.freeze({
      sipRate: card.sipRateProvenance,
      billingPulse: card.billingPulseProvenance,
      didRental: card.didRentalProvenance,
      livekit: card.livekitProvenance,
      stt: card.sttProvenance,
      tts: card.ttsProvenance,
    }),
    breakdownExclTaxInr: Object.freeze({
      setupInr: round6(setupInr),
      sipTalkInr: round6(sipTalkInr),
      didAllocationInr: round6(didAllocationInr),
      livekitInr: round6(livekitInr),
      sttInr: round6(sttInr),
      ttsInr: round6(ttsInr),
      infraInr: round6(infraInr),
    }),
    subtotalExclTaxInr: round6(subtotalExclTaxInr),
    taxRatePct: card.taxRatePct,
    taxInr: round6(taxInr),
    totalInclTaxInr: round6(totalInclTaxInr),
    failedCallEstimate: Object.freeze({
      exclTaxInr: round6(failedAttemptExclTaxInr),
      inclTaxInr: round6(failedAttemptInclTaxInr),
    }),
    costPerSuccessfulVerificationInr: costPerSuccessfulVerificationExclTaxInr !== null
      ? Object.freeze({
        exclTaxInr: round6(costPerSuccessfulVerificationExclTaxInr),
        inclTaxInr: round6(costPerSuccessfulVerificationInclTaxInr),
      })
      : null,
  });
}

/**
 * Generates expected cost scenarios for a single Controlled Developer PSTN Pilot Call
 * (comparing Vobiz 1s-pulse vs Vobiz 60s-pulse vs LiveKit Cloud India + Vobiz, plus unanswered/90s ceiling).
 */
export function computePilotTelephonyCostScenarios() {
  const vobizPerSec = createTelephonyRateCard({
    providerId: 'VOBIZ_INDIA',
    sipRatePerMinuteInr: 0.42,
    sipRateProvenance: 'ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONSOLE',
    billingPulseSeconds: 1,
    monthlyDidRentalInr: 250,
    expectedMonthlyCallsPerDid: 3000,
    livekitSipPerMinuteInr: 0.0,
  });
  const vobizPulse60 = createTelephonyRateCard({
    providerId: 'VOBIZ_INDIA',
    sipRatePerMinuteInr: 0.42,
    sipRateProvenance: 'ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONSOLE',
    billingPulseSeconds: 60,
    monthlyDidRentalInr: 250,
    expectedMonthlyCallsPerDid: 3000,
    livekitSipPerMinuteInr: 0.0,
  });
  const lkCloudIndiaPlusVobiz = createTelephonyRateCard({
    providerId: 'VOBIZ_INDIA_WITH_LIVEKIT_CLOUD_SIP',
    sipRatePerMinuteInr: 0.42,
    sipRateProvenance: 'ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONSOLE',
    billingPulseSeconds: 1,
    monthlyDidRentalInr: 250,
    expectedMonthlyCallsPerDid: 3000,
    // Assumed LiveKit Cloud SIP + WebRTC participant metered estimate (~$0.01/min = ~INR 0.87/min)
    livekitSipPerMinuteInr: 0.87,
    infraAllocationPerMinuteInr: 0.02,
  });

  return Object.freeze({
    unansweredOrBusy20sRing: computeTelephonyCallCostAccounting(
      { ringingSeconds: 20, connectedSeconds: 0, answered: false },
      vobizPerSec,
    ),
    routine35sPilotVobizSelfHosted1sPulse: computeTelephonyCallCostAccounting(
      { ringingSeconds: 10, connectedSeconds: 35, ttsBillableCharacters: 260 },
      vobizPerSec,
    ),
    routine35sPilotVobizSelfHosted60sPulse: computeTelephonyCallCostAccounting(
      { ringingSeconds: 10, connectedSeconds: 35, ttsBillableCharacters: 260 },
      vobizPulse60,
    ),
    routine35sPilotLiveKitCloudIndiaVobiz: computeTelephonyCallCostAccounting(
      { ringingSeconds: 10, connectedSeconds: 35, ttsBillableCharacters: 260 },
      lkCloudIndiaPlusVobiz,
    ),
    worstCase90sPilotCapLiveKitCloudVobiz: computeTelephonyCallCostAccounting(
      { ringingSeconds: 20, connectedSeconds: 90, sttAudioSeconds: 75, ttsBillableCharacters: 900 },
      lkCloudIndiaPlusVobiz,
    ),
  });
}

/**
 * Compares deterministic-only (`SARVAM_ONLY`) against hybrid contextual operation
 * (`SARVAM_OPENAI_HYBRID` with `gpt-6-luna`, `gpt-5-nano`, `gpt-4.1-nano`, `gpt-4.1-mini`, `gpt-4o-mini`)
 * across 20s–90s call durations, computing exact incremental LLM cost per attempted call,
 * per completed call, and per verified COD order.
 */
export function computeHybridVsDeterministicCostComparison({
  durationsSec = [20, 30, 45, 60, 90],
  llmInvocationRatePerPostVerifyTurn = 0.055,
  avgPromptTokensPerLlmCall = 260,
  avgCachedPromptTokensPerLlmCall = 175,
  avgOutputTokensPerLlmCall = 72,
  sipBillingMode = 'PER_SECOND_SIP',
  sipRatePerMinuteInr = 0.65,
  unansweredAttemptRate = 0.22,
  connectedVerificationYield = 0.72,
  pricing = DEFAULT_PRICING_CONFIG,
} = {}) {
  const baselineMatrix = computeCallDurationEconomicsMatrix({
    durationsSec,
    llmModelKey: 'none:disabled',
    fastPathHitRate: 1,
    sipBillingMode,
    sipRatePerMinuteInr,
    unansweredAttemptRate,
    connectedVerificationYield,
    pricing,
  });

  const candidateModels = [
    'openai:gpt-6-luna',
    'openai:gpt-5-nano',
    'openai:gpt-4.1-nano',
    'openai:gpt-4.1-mini',
    'openai:gpt-4o-mini',
  ];

  const comparisons = candidateModels.map(modelKey => {
    const modelRows = baselineMatrix.rows.map(baseRow => {
      const postVerifyTurns = baseRow.durationSeconds <= 30 ? 1 : (baseRow.durationSeconds <= 45 ? 2 : (baseRow.durationSeconds <= 60 ? 3 : 4));
      const expectedLlmCalls = postVerifyTurns * llmInvocationRatePerPostVerifyTurn;
      const uncachedEst = computeUsageCostEstimate({
        sttModelKey: 'fake:deterministic',
        ttsModelKey: 'fake:deterministic',
        llmModelKey: modelKey,
        llmInputTokens: expectedLlmCalls * avgPromptTokensPerLlmCall,
        llmCachedInputTokens: 0,
        llmOutputTokens: expectedLlmCalls * avgOutputTokensPerLlmCall,
      }, pricing);
      const cachedEst = computeUsageCostEstimate({
        sttModelKey: 'fake:deterministic',
        ttsModelKey: 'fake:deterministic',
        llmModelKey: modelKey,
        llmInputTokens: expectedLlmCalls * avgPromptTokensPerLlmCall,
        llmCachedInputTokens: expectedLlmCalls * avgCachedPromptTokensPerLlmCall,
        llmOutputTokens: expectedLlmCalls * avgOutputTokensPerLlmCall,
      }, pricing);

      const incCompletedUncachedInr = uncachedEst.breakdownInr.llmInr;
      const incCompletedCachedInr = cachedEst.breakdownInr.llmInr;
      const incAttemptedCachedInr = (1 - unansweredAttemptRate) * incCompletedCachedInr;
      const connectedSuccessProb = Math.max(0.05, (1 - unansweredAttemptRate) * connectedVerificationYield);
      const incVerifiedOrderCachedInr = incAttemptedCachedInr / connectedSuccessProb;

      const hybridCompletedCachedInr = round6(baseRow.costPerCompletedCallInr + incCompletedCachedInr);
      const hybridAttemptedCachedInr = round6(baseRow.costPerAttemptedCallInr + incAttemptedCachedInr);
      const hybridVerifiedCachedInr = round6(baseRow.costPerVerifiedOrderInr + incVerifiedOrderCachedInr);

      return Object.freeze({
        durationSeconds: baseRow.durationSeconds,
        expectedLlmCallsPerConnectedSession: round6(expectedLlmCalls),
        deterministicCompletedInr: baseRow.costPerCompletedCallInr,
        hybridCompletedCachedInr,
        hybridCompletedUncachedInr: round6(baseRow.costPerCompletedCallInr + incCompletedUncachedInr),
        incrementalLlmPerCompletedCallCachedInr: round6(incCompletedCachedInr),
        incrementalLlmPerCompletedCallUncachedInr: round6(incCompletedUncachedInr),
        incrementalLlmPerAttemptedCallCachedInr: round6(incAttemptedCachedInr),
        incrementalLlmPerVerifiedOrderCachedInr: round6(incVerifiedOrderCachedInr),
        hybridAttemptedCachedInr,
        hybridVerifiedOrderCachedInr: hybridVerifiedCachedInr,
        meetsOneInrRoutineTarget: hybridCompletedCachedInr <= 1.0,
      });
    });

    return Object.freeze({
      llmModelKey: modelKey,
      pricingSource: pricing.llm[modelKey]?.source || 'Configured LLM rate',
      rows: Object.freeze(modelRows),
    });
  });

  return Object.freeze({
    pricingSnapshotDate: pricing.snapshotDate || PRICING_SNAPSHOT_DATE,
    usdToInr: pricing.usdToInr,
    assumptions: Object.freeze({
      llmInvocationRatePerPostVerifyTurn,
      avgPromptTokensPerLlmCall,
      avgCachedPromptTokensPerLlmCall,
      avgOutputTokensPerLlmCall,
      sipBillingMode,
      sipRatePerMinuteInr,
      unansweredAttemptRate,
      connectedVerificationYield,
      exclusions: 'Excludes 18% GST, monthly DID fixed rental (~INR 250/mo), and optional LiveKit Cloud SIP media surcharge (~USD 0.01/min when not self-hosted).',
    }),
    deterministicBaseline: baselineMatrix,
    hybridModels: Object.freeze(comparisons),
  });
}

/**
 * Phase 4D.2A-R2 routing-rate unit economics matrix across 0%, 5%, 10%, 20%, 30%, 50%, and 100%
 * LLM routing rates, separating speech, LLM, LiveKit, SIP, infra, and GST tax.
 * NOTE: Vobiz outbound SIP tariff and pulse remain ASSUMED_ESTIMATE until confirmed in contract.
 */
export function computeRoutingRateEconomicsMatrix({
  routingRates = [0, 0.05, 0.10, 0.20, 0.30, 0.50, 1.0],
  durationSeconds = 30,
  postVerifyTurnsPerCall = 1.5,
  avgPromptTokensPerLlmCall = 360,
  avgCachedPromptTokensPerLlmCall = 220,
  avgOutputTokensPerLlmCall = 85,
  ttsBillableCharacters = 134,
  sttAudioRatio = 0.86,
  llmModelKey = 'openai:gpt-6-luna',
  rateCardInput = {},
  pricing = DEFAULT_PRICING_CONFIG,
} = {}) {
  const card = rateCardInput?.sipRateProvenance ? rateCardInput : createTelephonyRateCard(rateCardInput);
  const sttAudioSeconds = durationSeconds * sttAudioRatio;
  const billedSeconds = Math.ceil(durationSeconds / card.billingPulseSeconds) * card.billingPulseSeconds;

  const sttInr = round6((sttAudioSeconds / 60) * card.sttRatePerMinuteInr);
  const ttsInr = round6((ttsBillableCharacters / 1000) * card.ttsRatePer1kCharsInr);
  const sipInr = round6((billedSeconds / 60) * card.sipRatePerMinuteInr);
  const livekitInr = round6((durationSeconds / 60) * card.livekitSipPerMinuteInr);
  const infraInr = round6((durationSeconds / 60) * card.infraAllocationPerMinuteInr);
  const didAmortizedInr = round6(card.monthlyDidRentalInr / card.expectedMonthlyCallsPerDid);
  const speechAndTelephonyPreTaxInr = round6(sttInr + ttsInr + sipInr + livekitInr + infraInr + didAmortizedInr);

  const singleLlmCached = computeUsageCostEstimate({
    sttModelKey: 'fake:deterministic',
    ttsModelKey: 'fake:deterministic',
    llmModelKey,
    llmInputTokens: avgPromptTokensPerLlmCall,
    llmCachedInputTokens: avgCachedPromptTokensPerLlmCall,
    llmOutputTokens: avgOutputTokensPerLlmCall,
  }, pricing).breakdownInr.llmInr;

  const singleLlmUncached = computeUsageCostEstimate({
    sttModelKey: 'fake:deterministic',
    ttsModelKey: 'fake:deterministic',
    llmModelKey,
    llmInputTokens: avgPromptTokensPerLlmCall,
    llmCachedInputTokens: 0,
    llmOutputTokens: avgOutputTokensPerLlmCall,
  }, pricing).breakdownInr.llmInr;

  const rows = routingRates.map(rate => {
    const r = Math.max(0, Math.min(1, Number(rate)));
    const expectedLlmCalls = round6(r * postVerifyTurnsPerCall);
    const llmCachedInr = round6(expectedLlmCalls * singleLlmCached);
    const llmUncachedInr = round6(expectedLlmCalls * singleLlmUncached);
    const preTaxCachedInr = round6(speechAndTelephonyPreTaxInr + llmCachedInr);
    const gstCachedInr = round6(preTaxCachedInr * (card.taxRatePct / 100));
    const totalCachedInclGstInr = round6(preTaxCachedInr + gstCachedInr);
    const preTaxUncachedInr = round6(speechAndTelephonyPreTaxInr + llmUncachedInr);
    const gstUncachedInr = round6(preTaxUncachedInr * (card.taxRatePct / 100));
    const totalUncachedInclGstInr = round6(preTaxUncachedInr + gstUncachedInr);
    const profileLabel = r === 0 ? 'SARVAM_ONLY' : (r === 1 ? 'HYPOTHETICAL_ALL_TURN_LLM' : 'SARVAM_OPENAI_HYBRID');
    return Object.freeze({
      routingRatePct: Math.round(r * 100),
      profileLabel,
      expectedLlmCallsPerCall: expectedLlmCalls,
      sttInr,
      ttsInr,
      llmCachedInr,
      llmUncachedInr,
      livekitInr,
      sipEstimatedInr: sipInr,
      infraInr,
      didAmortizedInr,
      preTaxCachedInr,
      gstCachedInr,
      totalCachedInclGstInr,
      preTaxUncachedInr,
      gstUncachedInr,
      totalUncachedInclGstInr,
      deltaVsSarvamOnlyCachedInr: round6(totalCachedInclGstInr - round6(speechAndTelephonyPreTaxInr * (1 + card.taxRatePct / 100))),
      meetsOneInrPreTaxTarget: preTaxCachedInr <= 1.0,
    });
  });

  return Object.freeze({
    pricingSnapshotDate: pricing.snapshotDate || PRICING_SNAPSHOT_DATE,
    usdToInr: pricing.usdToInr,
    llmModelKey,
    singleLlmCallCachedInr: round6(singleLlmCached),
    singleLlmCallUncachedInr: round6(singleLlmUncached),
    tariffProvenance: Object.freeze({
      stt: card.sttProvenance,
      tts: card.ttsProvenance,
      sip: card.sipRateProvenance,
      billingPulse: card.billingPulseProvenance,
      livekit: card.livekitProvenance,
      didRental: card.didRentalProvenance,
    }),
    assumptions: Object.freeze({
      durationSeconds,
      postVerifyTurnsPerCall,
      avgPromptTokensPerLlmCall,
      avgCachedPromptTokensPerLlmCall,
      avgOutputTokensPerLlmCall,
      ttsBillableCharacters,
      sipRatePerMinuteInr: card.sipRatePerMinuteInr,
      billingPulseSeconds: card.billingPulseSeconds,
      taxRatePct: card.taxRatePct,
      note: 'Vobiz outbound SIP transport compatibility and billing increment remain pending contract confirmation.',
    }),
    rows: Object.freeze(rows),
  });
}
