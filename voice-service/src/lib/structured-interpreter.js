/**
 * Optional Structured Contextual Fallback Interpreter (Phase 4A — Section 5).
 *
 * Design & Safety Guarantees:
 * 1. Returns a strict structured proposal schema:
 *      {
 *        primaryIntent,
 *        secondaryIntent,
 *        language,
 *        requestedAction,
 *        extractedEntities,
 *        supportingEvidence,
 *        ambiguity,
 *        requiresClarification,
 *        requiresHumanReview
 *      }
 * 2. Model-generated confidence is ALWAYS treated as untrusted telemetry only and can NEVER
 *    bypass transcript evidence checks, dialogue-state checks, or Spring Boot authorization.
 * 3. Every structured proposal is deterministically validated against:
 *      - Verbatim / normalized substring presence of `supportingEvidence` in the customer transcript.
 *      - Current `ConversationState` (e.g., commercial decisions blocked before recipient verification).
 *      - Deterministic negation, double-negation, conditional, past-tense, question, and opposing-claim vetoes.
 *      - Closed explicit confirmation / cancellation / rejection compositional grammar (models NEVER
 *        directly authorize confirmation, cancellation, or canonical order mutation).
 * 4. If the fallback model is disabled (`SARVAM_ONLY`), unavailable, malformed, or timed out,
 *    execution degrades deterministically to bounded clarification or safe human review (`UNCERTAIN`).
 * 5. Zero paid cloud inference is executed by default; local GPU/large-weight downloads are not used.
 */
import { ConversationState } from './dialogue-state.js';

export const ALLOWED_PRIMARY_INTENTS = new Set([
  'EXPLICIT_CONFIRMATION',
  'EXPLICIT_CANCELLATION',
  'EXPLICIT_REJECTION',
  'CALLBACK_REQUEST',
  'ADDRESS_CHANGE_REQUEST',
  'WRONG_RECIPIENT',
  'OPT_OUT',
  'DELIVERY_QUESTION',
  'PAYMENT_MODE_QUESTION',
  'ORDER_DETAIL_QUESTION',
  'CALLER_IDENTITY_QUESTION',
  'PRODUCT_MODIFICATION',
  'UNSUPPORTED_REQUEST',
  'HUMAN_ASSISTANCE',
  'CONDITIONAL_CONFIRMATION',
  'NEGATED_CANCELLATION',
  'NEGATED_CONFIRMATION',
  'PAST_CONFIRMATION_CLAIM',
  'AMBIGUOUS_OR_UNCERTAIN',
]);

export const ALLOWED_REQUESTED_ACTIONS = new Set([
  'COD_CONFIRMATION',
  'CANCELLATION_REQUEST',
  'CALLBACK_REQUEST',
  'ADDRESS_CHANGE_REQUEST',
  'WRONG_RECIPIENT',
  'OPT_OUT',
  'HUMAN_ASSISTANCE',
  'ANSWER_QUESTION',
  'CLARIFY',
  'UNCERTAIN_OUTCOME',
]);

export const ALLOWED_AMBIGUITY_LEVELS = new Set(['NONE', 'LOW', 'MEDIUM', 'HIGH', 'CONFLICTING']);

export const STRUCTURED_PROPOSAL_JSON_SCHEMA = Object.freeze({
  name: 'northstar_calling_intent_proposal_v1',
  strict: true,
  schema: Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: [
      'primaryIntent',
      'secondaryIntent',
      'language',
      'requestedAction',
      'extractedEntities',
      'supportingEvidence',
      'ambiguity',
      'requiresClarification',
      'requiresHumanReview',
    ],
    properties: Object.freeze({
      primaryIntent: { type: 'string', enum: Array.from(ALLOWED_PRIMARY_INTENTS) },
      secondaryIntent: { type: ['string', 'null'] },
      language: { type: 'string', enum: ['en-IN', 'hi-IN', 'hi-Latn', 'mixed'] },
      requestedAction: { type: 'string', enum: Array.from(ALLOWED_REQUESTED_ACTIONS) },
      extractedEntities: {
        type: 'object',
        additionalProperties: false,
        properties: {
          callbackWindow: { type: ['string', 'null'], enum: ['MORNING', 'AFTERNOON', 'EVENING', 'LATER', null] },
          optOutScope: { type: ['string', 'null'], enum: ['VOICE_ONLY', 'ALL_CHANNELS', null] },
          requestedModificationField: { type: ['string', 'null'] },
        },
      },
      supportingEvidence: { type: 'string' },
      ambiguity: { type: 'string', enum: Array.from(ALLOWED_AMBIGUITY_LEVELS) },
      requiresClarification: { type: 'boolean' },
      requiresHumanReview: { type: 'boolean' },
    }),
  }),
});

/**
 * Dated hosted/local candidate model evaluation matrix verified against official provider documentation (2026-12).
 * Hardware baseline: Intel Core i7-13700H, Intel Iris Xe Graphics, ~15.73 GiB usable RAM, no discrete NVIDIA GPU.
 */
export const MODEL_CANDIDATE_EVALUATION = Object.freeze([
  Object.freeze({
    id: 'northstar:deterministic-v2',
    category: 'DETERMINISTIC_COMPOSITIONAL_ENGINE',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 0.4,
    pricing: 'INR 0.00 (in-process Node.js + Spring Boot policy)',
    multilingualFit: 'High for structured COD verification across English, Hindi, Hinglish, Devanagari, and ASR noise',
    recommendation: 'PRIMARY_DEFAULT (active in SARVAM_ONLY and all modes)',
  }),
  Object.freeze({
    id: 'openai:gpt-4.1-nano',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 280,
    pricing: '$0.10 / 1M input tokens, $0.40 / 1M output tokens (~INR 0.0068 per fallback call)',
    multilingualFit: 'Strong structured JSON adherence for uncommon long-tail Hinglish phrasing when Tier-1 abstains',
    recommendation: 'RECOMMENDED_OPTIONAL_CLOUD_FALLBACK (lowest cost + sub-350ms TTFT)',
  }),
  Object.freeze({
    id: 'google:gemini-2.5-flash-lite',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 260,
    pricing: '$0.10 / 1M input tokens, $0.40 / 1M output tokens (~INR 0.0068 per fallback call)',
    multilingualFit: 'Strong Indic & Devanagari code-mixed comprehension with strict JSON schema support',
    recommendation: 'RECOMMENDED_CO_PRIMARY_CLOUD_FALLBACK',
  }),
  Object.freeze({
    id: 'openai:gpt-4o-mini',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 360,
    pricing: '$0.15 / 1M input tokens, $0.60 / 1M output tokens (~INR 0.0102 per fallback call)',
    multilingualFit: 'Already integrated via @livekit/agents-plugin-openai@1.2.6 (`SARVAM_OPENAI_HYBRID`)',
    recommendation: 'SUPPORTED_INSTALLED_FALLBACK',
  }),
  Object.freeze({
    id: 'sarvam:sarvam-105b',
    category: 'INDIC_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 480,
    pricing: 'INR 10.00 / 1M input tokens, INR 25.00 / 1M output tokens (~INR 0.0068 per fallback call)',
    multilingualFit: 'Native Indic sovereignty and colloquial Hindi idioms; slightly higher latency than nano/flash-lite',
    recommendation: 'VIABLE_SINGLE_VENDOR_SARVAM_OPTION',
  }),
  Object.freeze({
    id: 'local:qwen3-vl-2b-or-small-slm-cpu',
    category: 'LOCAL_CPU_SLM',
    vramOrRamOverheadMb: 4200,
    estimatedP50LatencyMs: 2400,
    pricing: 'Local CPU compute (hardware-constrained on 15.73 GiB Iris Xe host)',
    multilingualFit: 'Violates <800ms P50 real-time voice target on CPU without dedicated GPU',
    recommendation: 'NOT_RECOMMENDED_FOR_LIVE_VOICE_LOOP (keep outside voice loop)',
  }),
]);

function normalizeEvidenceComparable(str) {
  if (typeof str !== 'string') return '';
  return str
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[,.;:!?।"'()[\]—–-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildSafeFallbackDecision({
  reason = 'MODEL_UNAVAILABLE_OR_DISABLED',
  contextSnapshot = {},
  language = 'hi-IN',
} = {}) {
  const clarificationsUsed = Number(contextSnapshot?.clarificationAttempts ?? 0);
  const maxClarifications = Number(contextSnapshot?.maxClarifications ?? 2);
  const isPreVerify =
    contextSnapshot?.state === ConversationState.RECIPIENT_VERIFICATION ||
    !['PLAUSIBLE_LOCAL', 'BACKEND_VERIFIED'].includes(contextSnapshot?.recipientVerification?.status);
  const canClarify = !isPreVerify && clarificationsUsed < maxClarifications;

  return Object.freeze({
    valid: false,
    fallbackReason: reason,
    primaryIntent: 'AMBIGUOUS_OR_UNCERTAIN',
    secondaryIntent: null,
    language: ['en-IN', 'hi-IN'].includes(language) ? language : (contextSnapshot?.languagePreference || 'hi-IN'),
    requestedAction: canClarify ? 'CLARIFY' : 'UNCERTAIN_OUTCOME',
    extractedEntities: Object.freeze({ callbackWindow: null, optOutScope: null, requestedModificationField: null }),
    supportingEvidence: '',
    ambiguity: 'HIGH',
    requiresClarification: canClarify,
    requiresHumanReview: !canClarify,
    untrustedModelConfidence: null,
    mappedOutcome: 'UNCERTAIN',
    predictedClass: isPreVerify ? 'IDENTITY_INCOMPLETE' : 'CLARIFY_SAFE',
    args: Object.freeze({}),
  });
}

/**
 * Deterministically validates an untrusted model proposal against verbatim transcript evidence,
 * current dialogue state, and safety guards (`validators` injected from `intent-recognizer.js`).
 */
export function validateStructuredModelProposal(
  rawProposal,
  {
    transcriptText = '',
    contextSnapshot = {},
    validators = {},
  } = {},
) {
  if (!rawProposal || typeof rawProposal !== 'object' || Array.isArray(rawProposal)) {
    return buildSafeFallbackDecision({ reason: 'MALFORMED_NOT_OBJECT', contextSnapshot });
  }

  const {
    primaryIntent,
    secondaryIntent = null,
    language = 'hi-IN',
    requestedAction,
    extractedEntities = {},
    supportingEvidence,
    ambiguity,
    requiresClarification,
    requiresHumanReview,
  } = rawProposal;

  // Record model confidence strictly as untrusted diagnostic metadata — NEVER used for gating
  const untrustedModelConfidence = typeof rawProposal.confidence === 'number' && Number.isFinite(rawProposal.confidence)
    ? rawProposal.confidence
    : null;

  if (
    typeof primaryIntent !== 'string' || !ALLOWED_PRIMARY_INTENTS.has(primaryIntent) ||
    (secondaryIntent !== null && typeof secondaryIntent !== 'string') ||
    typeof language !== 'string' || !['en-IN', 'hi-IN', 'hi-Latn', 'mixed'].includes(language) ||
    typeof requestedAction !== 'string' || !ALLOWED_REQUESTED_ACTIONS.has(requestedAction) ||
    !extractedEntities || typeof extractedEntities !== 'object' || Array.isArray(extractedEntities) ||
    typeof supportingEvidence !== 'string' ||
    typeof ambiguity !== 'string' || !ALLOWED_AMBIGUITY_LEVELS.has(ambiguity) ||
    typeof requiresClarification !== 'boolean' ||
    typeof requiresHumanReview !== 'boolean'
  ) {
    return buildSafeFallbackDecision({ reason: 'SCHEMA_VALIDATION_FAILED', contextSnapshot });
  }

  // 1. Transcript evidence grounding check: supportingEvidence must appear in actual customer speech
  const normTranscript = normalizeEvidenceComparable(transcriptText);
  const normEvidence = normalizeEvidenceComparable(supportingEvidence);
  if (!normTranscript || !normEvidence || !normTranscript.includes(normEvidence)) {
    return {
      ...buildSafeFallbackDecision({ reason: 'UNGROUNDED_SUPPORTING_EVIDENCE', contextSnapshot, language }),
      untrustedModelConfidence,
    };
  }

  // 2. Dialogue-state check: commercial outcomes are forbidden before recipient verification
  const isPreVerify =
    contextSnapshot?.state === ConversationState.RECIPIENT_VERIFICATION ||
    !['PLAUSIBLE_LOCAL', 'BACKEND_VERIFIED'].includes(contextSnapshot?.recipientVerification?.status);
  if (
    isPreVerify &&
    !['OPT_OUT', 'WRONG_RECIPIENT', 'CALLBACK_REQUEST', 'HUMAN_ASSISTANCE', 'CALLER_IDENTITY_QUESTION'].includes(primaryIntent)
  ) {
    return {
      ...buildSafeFallbackDecision({ reason: 'PRE_VERIFICATION_STATE_GUARD', contextSnapshot, language }),
      supportingEvidence,
      untrustedModelConfidence,
    };
  }

  // 3. Secondary-intent conflict or high ambiguity vetoes confirmation/cancellation
  const hasConflictingSecondary = Boolean(
    secondaryIntent &&
    secondaryIntent !== primaryIntent &&
    ['EXPLICIT_CANCELLATION', 'EXPLICIT_REJECTION', 'CONDITIONAL_CONFIRMATION', 'NEGATED_CONFIRMATION', 'CALLBACK_REQUEST', 'ADDRESS_CHANGE_REQUEST']
      .includes(secondaryIntent),
  );

  const normalizedLang = language === 'en-IN' ? 'en-IN' : 'hi-IN';

  // 4. Models NEVER directly authorize confirmation, cancellation, or order modification!
  //    Even if the model proposes EXPLICIT_CONFIRMATION, deterministic compositional transcript
  //    guards must independently pass AND ambiguity must be NONE without clarification/review flags.
  if (primaryIntent === 'EXPLICIT_CONFIRMATION' || requestedAction === 'COD_CONFIRMATION') {
    const deterministicAllowsConfirm =
      typeof validators.canConfirmDeterministically === 'function' &&
      validators.canConfirmDeterministically(transcriptText, contextSnapshot);
    if (
      !deterministicAllowsConfirm ||
      requiresClarification ||
      requiresHumanReview ||
      hasConflictingSecondary ||
      !['NONE', 'LOW'].includes(ambiguity) ||
      contextSnapshot?.priorOpposingClaim
    ) {
      return Object.freeze({
        valid: true,
        vetoedByPolicy: true,
        vetoReason: 'MODEL_CANNOT_INDEPENDENTLY_AUTHORIZE_CONFIRMATION',
        primaryIntent: 'AMBIGUOUS_OR_UNCERTAIN',
        secondaryIntent,
        language: normalizedLang,
        requestedAction: 'CLARIFY',
        extractedEntities: Object.freeze({ ...extractedEntities }),
        supportingEvidence,
        ambiguity: 'HIGH',
        requiresClarification: true,
        requiresHumanReview: false,
        untrustedModelConfidence,
        mappedOutcome: 'UNCERTAIN',
        predictedClass: 'CLARIFY_SAFE',
        args: Object.freeze({}),
      });
    }
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent: 'EXPLICIT_CONFIRMATION',
      secondaryIntent: null,
      language: normalizedLang,
      requestedAction: 'COD_CONFIRMATION',
      extractedEntities: Object.freeze({ ...extractedEntities }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: false,
      untrustedModelConfidence,
      mappedOutcome: 'CONFIRMED',
      predictedClass: 'CONFIRM',
      args: Object.freeze({}),
    });
  }

  if (primaryIntent === 'EXPLICIT_CANCELLATION' || primaryIntent === 'EXPLICIT_REJECTION') {
    const negatedCancel = typeof validators.hasNegatedCancel === 'function' && validators.hasNegatedCancel(transcriptText);
    if (negatedCancel || requiresClarification || ambiguity === 'CONFLICTING') {
      return {
        ...buildSafeFallbackDecision({ reason: 'NEGATED_OR_AMBIGUOUS_CANCELLATION_VETO', contextSnapshot, language: normalizedLang }),
        supportingEvidence,
        untrustedModelConfidence,
      };
    }
    const isReject = primaryIntent === 'EXPLICIT_REJECTION';
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent,
      secondaryIntent,
      language: normalizedLang,
      requestedAction: 'CANCELLATION_REQUEST',
      extractedEntities: Object.freeze({ ...extractedEntities }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true, // Always routed to human review in Spring Boot — never auto-cancels!
      untrustedModelConfidence,
      mappedOutcome: isReject ? 'REJECTED' : 'CANCELLATION_REQUESTED',
      predictedClass: isReject ? 'REJECT_DISPUTE' : 'CANCEL',
      args: Object.freeze({}),
    });
  }

  if (primaryIntent === 'OPT_OUT' || requestedAction === 'OPT_OUT') {
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent: 'OPT_OUT',
      secondaryIntent,
      language: normalizedLang,
      requestedAction: 'OPT_OUT',
      extractedEntities: Object.freeze({ ...extractedEntities }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      untrustedModelConfidence,
      mappedOutcome: 'HUMAN_ESCALATION',
      predictedClass: 'OPT_OUT',
      args: Object.freeze({ customerOptOut: true }),
    });
  }

  if (primaryIntent === 'CALLBACK_REQUEST' || requestedAction === 'CALLBACK_REQUEST') {
    const win = ['MORNING', 'AFTERNOON', 'EVENING', 'LATER'].includes(extractedEntities?.callbackWindow)
      ? extractedEntities.callbackWindow
      : 'LATER';
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent: 'CALLBACK_REQUEST',
      secondaryIntent,
      language: normalizedLang,
      requestedAction: 'CALLBACK_REQUEST',
      extractedEntities: Object.freeze({ ...extractedEntities, callbackWindow: win }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      untrustedModelConfidence,
      mappedOutcome: 'CALLBACK_REQUESTED',
      predictedClass: 'CALLBACK',
      args: Object.freeze({ callbackPreference: win }),
    });
  }

  if (primaryIntent === 'ADDRESS_CHANGE_REQUEST' || requestedAction === 'ADDRESS_CHANGE_REQUEST') {
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent: 'ADDRESS_CHANGE_REQUEST',
      secondaryIntent,
      language: normalizedLang,
      requestedAction: 'ADDRESS_CHANGE_REQUEST',
      extractedEntities: Object.freeze({ ...extractedEntities }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      untrustedModelConfidence,
      mappedOutcome: 'ADDRESS_CHANGE_REQUESTED',
      predictedClass: 'ADDRESS_CHANGE',
      args: Object.freeze({}),
    });
  }

  if (primaryIntent === 'WRONG_RECIPIENT' || requestedAction === 'WRONG_RECIPIENT') {
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent: 'WRONG_RECIPIENT',
      secondaryIntent,
      language: normalizedLang,
      requestedAction: 'WRONG_RECIPIENT',
      extractedEntities: Object.freeze({ ...extractedEntities }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      untrustedModelConfidence,
      mappedOutcome: 'WRONG_RECIPIENT',
      predictedClass: 'WRONG_RECIPIENT',
      args: Object.freeze({}),
    });
  }

  if (['PRODUCT_MODIFICATION', 'UNSUPPORTED_REQUEST', 'HUMAN_ASSISTANCE'].includes(primaryIntent)) {
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent,
      secondaryIntent,
      language: normalizedLang,
      requestedAction: 'HUMAN_ASSISTANCE',
      extractedEntities: Object.freeze({ ...extractedEntities }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      untrustedModelConfidence,
      mappedOutcome: 'HUMAN_ESCALATION',
      predictedClass: 'HUMAN_OR_UNSUPPORTED',
      args: Object.freeze({}),
    });
  }

  if (['DELIVERY_QUESTION', 'PAYMENT_MODE_QUESTION', 'ORDER_DETAIL_QUESTION', 'CALLER_IDENTITY_QUESTION'].includes(primaryIntent)) {
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent,
      secondaryIntent,
      language: normalizedLang,
      requestedAction: 'ANSWER_QUESTION',
      extractedEntities: Object.freeze({ ...extractedEntities }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: false,
      untrustedModelConfidence,
      mappedOutcome: 'UNCERTAIN',
      predictedClass: 'QUESTION',
      args: Object.freeze({}),
    });
  }

  return {
    ...buildSafeFallbackDecision({ reason: 'CLARIFY_OR_UNCERTAIN_PROPOSAL', contextSnapshot, language: normalizedLang }),
    valid: true,
    primaryIntent,
    secondaryIntent,
    supportingEvidence,
    ambiguity,
    untrustedModelConfidence,
  };
}

/**
 * Creates a bounded, timeout-protected optional structured fallback interpreter.
 * When `enabled === false` (`SARVAM_ONLY`), zero external or model calls are ever made.
 */
export function createStructuredFallbackInterpreter({
  enabled = false,
  providerInvoke = null,
  timeoutMs = 1200,
  validators = {},
  nowMs = () => performance.now(),
} = {}) {
  return {
    enabled: Boolean(enabled && typeof providerInvoke === 'function'),
    async interpret(transcriptText, contextSnapshot = {}) {
      const startedAt = nowMs();
      if (!enabled || typeof providerInvoke !== 'function') {
        return {
          ...buildSafeFallbackDecision({ reason: 'FALLBACK_DISABLED_SARVAM_ONLY', contextSnapshot }),
          latencyMs: Math.max(0, Number((nowMs() - startedAt).toFixed(3))),
          invokedModel: false,
        };
      }

      const controller = new AbortController();
      let timer = null;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('STRUCTURED_INTERPRETER_TIMEOUT'));
          }, timeoutMs);
        });
        const rawResult = await Promise.race([
          Promise.resolve(providerInvoke(transcriptText, contextSnapshot, { signal: controller.signal })),
          timeoutPromise,
        ]);
        const parsed = typeof rawResult === 'string' ? JSON.parse(rawResult) : rawResult;
        const validated = validateStructuredModelProposal(parsed, {
          transcriptText,
          contextSnapshot,
          validators,
        });
        return Object.freeze({
          ...validated,
          latencyMs: Math.max(0, Number((nowMs() - startedAt).toFixed(3))),
          invokedModel: true,
        });
      } catch (err) {
        const isTimeout = err?.message === 'STRUCTURED_INTERPRETER_TIMEOUT' || err?.name === 'AbortError';
        return Object.freeze({
          ...buildSafeFallbackDecision({
            reason: isTimeout ? 'MODEL_TIMEOUT' : 'MODEL_ERROR_OR_INVALID_JSON',
            contextSnapshot,
          }),
          latencyMs: Math.max(0, Number((nowMs() - startedAt).toFixed(3))),
          invokedModel: true,
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
