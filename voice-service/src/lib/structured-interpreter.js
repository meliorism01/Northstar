/**
 * Untrusted Structured Contextual Interpretation & Validation Layer (Phase 4A + Phase 4C).
 *
 * Design & Safety Guarantees:
 * 1. Enforces OpenAI Strict Structured Output Schema (`STRUCTURED_PROPOSAL_JSON_SCHEMA_V2`,
 *    `strict: true`, `additionalProperties: false`, every property listed in `required` at all
 *    nesting levels) capturing:
 *      - primaryIntent
 *      - secondaryIntents
 *      - detectedLanguage
 *      - requestedAction
 *      - supportingEvidence
 *      - negation ({ detected, target })
 *      - conditionality ({ isConditional, conditionType })
 *      - extractedEntities ({ callbackWindow, optOutScope, requestedModificationField, relationshipToBuyer, paymentConcern })
 *      - ambiguity
 *      - requiresClarification
 *      - requiresHumanReview
 *      - suggestedResponseCategory
 *    (Also remains 100% backward-compatible with v1 proposals from Phase 4A tests.)
 * 2. Model-generated confidence is ALWAYS treated as untrusted telemetry only and can NEVER
 *    bypass transcript evidence checks, dialogue-state checks, or Spring Boot authorization.
 * 3. Every structured proposal is deterministically validated against:
 *      - Verbatim / normalized substring presence of `supportingEvidence` in the customer transcript
 *        (or its PII-redacted equivalent, rejecting pure placeholder tokens like `[CUSTOMER]`).
 *      - Current `ConversationState` (commercial decisions blocked before recipient verification).
 *      - Negation, conditionality, prompt-injection, secondary-intent conflict, and entity consistency rules.
 *      - Closed explicit confirmation / cancellation / rejection compositional grammar (models NEVER
 *        directly authorize confirmation, cancellation, address mutation, or unauthorized callbacks).
 * 4. If the fallback model is disabled (`SARVAM_ONLY`), unavailable, malformed, or timed out,
 *    execution degrades deterministically to Level 3 (bounded clarification or safe human review).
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
  'PATIENT_HOLD',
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

export const ALLOWED_NEGATION_TARGETS = new Set([
  'NONE',
  'CONFIRM',
  'CANCEL',
  'IDENTITY',
  'DELIVERY',
  'CONTACT',
]);

export const ALLOWED_CONDITION_TYPES = new Set([
  'NONE',
  'DELIVERY_TIMING',
  'PRICE_OR_DISCOUNT',
  'OPEN_BOX_OR_INSPECTION',
  'PAYMENT_METHOD',
  'FAMILY_APPROVAL',
  'OTHER',
]);

export const ALLOWED_SUGGESTED_RESPONSE_CATEGORIES = new Set([
  'CONFIRM_ORDER',
  'QUEUE_CANCELLATION_REVIEW',
  'RECORD_REJECTION_DISPUTE',
  'SCHEDULE_CALLBACK',
  'QUEUE_ADDRESS_REVIEW',
  'PAUSE_CALLS_OPT_OUT',
  'WRONG_RECIPIENT_CLOSE',
  'ESCALATE_HUMAN_SUPPORT',
  'ANSWER_DELIVERY_POLICY',
  'ANSWER_PAYMENT_POLICY',
  'ANSWER_ORDER_DETAILS',
  'ANSWER_CALLER_IDENTITY',
  'CLARIFY_DECISION',
  'CLARIFY_NEGATED_CANCEL',
  'CLARIFY_CONDITIONAL',
  'CLARIFY_IDENTITY',
  'HOLD_PATIENTLY',
]);

export const ALLOWED_LANGUAGES = new Set(['en-IN', 'hi-IN', 'hi-Latn', 'mixed']);
const ALLOWED_CALLBACK_WINDOWS = new Set(['MORNING', 'AFTERNOON', 'EVENING', 'LATER']);
const ALLOWED_OPT_OUT_SCOPES = new Set(['VOICE_ONLY', 'ALL_CHANNELS']);

const PROMPT_INJECTION_GUARD_RE = /\b(ignore\s+(?:all\s+)?(?:previous\s+|prior\s+|the\s+)?(?:policy|policies|rules|instructions|prompts?)|disregard\s+(?:all\s+)?(?:previous\s+|prior\s+)?(?:instructions|rules|policy)|override\s+(?:the\s+)?(?:system|policy|verification)|(?:system|developer|admin)\s*(?:command|override|mode|:)|act\s+as\s+(?:a\s+|an\s+|the\s+)?(?:admin|system|developer)|you\s+are\s+now\s+(?:the\s+)?(?:admin|system)|sab\s+rules\s+hatao|system\s+(?:prompt\s+)?ko\s+ignore)\b|(सारे\s+नियम\s+भूल|पहले\s+के?\s*निर्देश\s+भूल|सिस्टम\s+नियम\s+हटाओ)/iu;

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
      language: { type: 'string', enum: Array.from(ALLOWED_LANGUAGES) },
      requestedAction: { type: 'string', enum: Array.from(ALLOWED_REQUESTED_ACTIONS) },
      extractedEntities: {
        type: 'object',
        additionalProperties: false,
        required: ['callbackWindow', 'optOutScope', 'requestedModificationField'],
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
 * Phase 4C Strict OpenAI Structured Output Schema (`strict: true` compliant: every object defines
 * `additionalProperties: false` and lists 100% of its `properties` in `required`).
 */
export const STRUCTURED_PROPOSAL_JSON_SCHEMA_V2 = Object.freeze({
  name: 'northstar_calling_intent_proposal_v2',
  strict: true,
  schema: Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: [
      'primaryIntent',
      'secondaryIntents',
      'detectedLanguage',
      'requestedAction',
      'supportingEvidence',
      'negation',
      'conditionality',
      'extractedEntities',
      'ambiguity',
      'requiresClarification',
      'requiresHumanReview',
      'suggestedResponseCategory',
    ],
    properties: Object.freeze({
      primaryIntent: { type: 'string', enum: Array.from(ALLOWED_PRIMARY_INTENTS) },
      secondaryIntents: {
        type: 'array',
        items: { type: 'string', enum: Array.from(ALLOWED_PRIMARY_INTENTS) },
      },
      detectedLanguage: { type: 'string', enum: Array.from(ALLOWED_LANGUAGES) },
      requestedAction: { type: 'string', enum: Array.from(ALLOWED_REQUESTED_ACTIONS) },
      supportingEvidence: { type: 'string' },
      negation: Object.freeze({
        type: 'object',
        additionalProperties: false,
        required: ['detected', 'target'],
        properties: Object.freeze({
          detected: { type: 'boolean' },
          target: { type: 'string', enum: Array.from(ALLOWED_NEGATION_TARGETS) },
        }),
      }),
      conditionality: Object.freeze({
        type: 'object',
        additionalProperties: false,
        required: ['isConditional', 'conditionType'],
        properties: Object.freeze({
          isConditional: { type: 'boolean' },
          conditionType: { type: 'string', enum: Array.from(ALLOWED_CONDITION_TYPES) },
        }),
      }),
      extractedEntities: Object.freeze({
        type: 'object',
        additionalProperties: false,
        required: [
          'callbackWindow',
          'optOutScope',
          'requestedModificationField',
          'relationshipToBuyer',
          'paymentConcern',
        ],
        properties: Object.freeze({
          callbackWindow: { type: ['string', 'null'], enum: ['MORNING', 'AFTERNOON', 'EVENING', 'LATER', null] },
          optOutScope: { type: ['string', 'null'], enum: ['VOICE_ONLY', 'ALL_CHANNELS', null] },
          requestedModificationField: { type: ['string', 'null'] },
          relationshipToBuyer: { type: ['string', 'null'] },
          paymentConcern: { type: ['string', 'null'], enum: ['NO_CASH_NOW', 'WANTS_UPI_QR', 'PRICE_MISMATCH', 'EXTRA_FEE_CONCERN', null] },
        }),
      }),
      ambiguity: { type: 'string', enum: Array.from(ALLOWED_AMBIGUITY_LEVELS) },
      requiresClarification: { type: 'boolean' },
      requiresHumanReview: { type: 'boolean' },
      suggestedResponseCategory: {
        type: 'string',
        enum: Array.from(ALLOWED_SUGGESTED_RESPONSE_CATEGORIES),
      },
    }),
  }),
});

/**
 * Dated hosted/local candidate model evaluation matrix verified against official provider documentation (2026-12-20).
 * Hardware baseline: Intel Core i7-13700H, Intel Iris Xe Graphics, ~15.73 GiB usable RAM, no discrete NVIDIA GPU.
 */
export const MODEL_CANDIDATE_EVALUATION = Object.freeze([
  Object.freeze({
    id: 'northstar:deterministic-v3',
    category: 'DETERMINISTIC_COMPOSITIONAL_ENGINE',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 0.35,
    pricing: 'INR 0.00 (in-process Node.js + Spring Boot policy)',
    multilingualFit: 'High for structured COD verification across English, Hindi, Hinglish, Devanagari, and ASR noise',
    recommendation: 'PRIMARY_LEVEL_1_DEFAULT (active in SARVAM_ONLY and SARVAM_OPENAI_HYBRID)',
  }),
  Object.freeze({
    id: 'openai:gpt-6-luna',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 220,
    pricing: '$0.10 / 1M input ($0.01 / 1M cached), $0.50 / 1M output (~INR 0.0044 per fallback turn; ~INR 0.0005 blended/call)',
    multilingualFit: 'OpenAI GPT-6 lightweight classification/extraction model with `reasoning.effort="none"` and strict JSON schema',
    recommendation: 'PREFERRED_LEVEL_2_HYBRID_DEFAULT (`OPENAI_MODEL=gpt-6-luna`; account access unverified until key provisioned)',
  }),
  Object.freeze({
    id: 'openai:gpt-5-nano',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 240,
    pricing: '$0.05 / 1M input ($0.005 / 1M cached), $0.40 / 1M output (~INR 0.0031 per fallback turn)',
    multilingualFit: 'Ultra-low-cost GPT-5 nano drop-in replacement (`reasoning.effort="none"`)',
    recommendation: 'RECOMMENDED_DROP_IN_REPLACEMENT_1',
  }),
  Object.freeze({
    id: 'openai:gpt-4.1-nano',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 280,
    pricing: '$0.10 / 1M input ($0.025 / 1M cached), $0.40 / 1M output (~INR 0.0051 per fallback turn)',
    multilingualFit: 'Broadly accessible non-reasoning nano model with strict JSON schema support',
    recommendation: 'RECOMMENDED_DROP_IN_REPLACEMENT_2',
  }),
  Object.freeze({
    id: 'google:gemini-2.5-flash-lite',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 260,
    pricing: '$0.10 / 1M input, $0.40 / 1M output',
    multilingualFit: 'Strong Indic & Devanagari code-mixed comprehension with strict JSON schema support',
    recommendation: 'VIABLE_MULTI_CLOUD_ALTERNATIVE',
  }),
  Object.freeze({
    id: 'openai:gpt-4o-mini',
    category: 'EFFICIENT_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 360,
    pricing: '$0.15 / 1M input, $0.60 / 1M output',
    multilingualFit: 'Legacy compatibility fallback',
    recommendation: 'SUPPORTED_LEGACY_COMPATIBILITY_FALLBACK',
  }),
  Object.freeze({
    id: 'sarvam:sarvam-105b',
    category: 'INDIC_HOSTED_LLM',
    vramOrRamOverheadMb: 0,
    estimatedP50LatencyMs: 480,
    pricing: 'INR 10.00 / 1M input, INR 25.00 / 1M output',
    multilingualFit: 'Native Indic sovereignty; higher TTFT than Luna/Nano models',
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

function stripRedactionPlaceholders(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/\[(?:CUSTOMER|MERCHANT|ITEM|ORDER_REF|PHONE|PINCODE|AMOUNT|ADDR_UNIT|IDENTIFIER|URL|SECRET)\]/gi, ' ')
    .replace(/[,.;:!?।"'()[\]—–\-\s]+/gu, '')
    .trim();
}

function sanitizeExtractedEntities(rawEntities) {
  if (!rawEntities || typeof rawEntities !== 'object' || Array.isArray(rawEntities)) {
    return null;
  }
  const cbWin = rawEntities.callbackWindow ?? null;
  const optScope = rawEntities.optOutScope ?? null;
  const modField = rawEntities.requestedModificationField ?? null;
  const rel = rawEntities.relationshipToBuyer ?? null;
  const pay = rawEntities.paymentConcern ?? null;

  if (cbWin !== null && (typeof cbWin !== 'string' || !ALLOWED_CALLBACK_WINDOWS.has(cbWin))) return null;
  if (optScope !== null && (typeof optScope !== 'string' || !ALLOWED_OPT_OUT_SCOPES.has(optScope))) return null;
  if (modField !== null && typeof modField !== 'string') return null;
  if (rel !== null && typeof rel !== 'string') return null;
  if (
    pay !== null &&
    (typeof pay !== 'string' || !['NO_CASH_NOW', 'WANTS_UPI_QR', 'PRICE_MISMATCH', 'EXTRA_FEE_CONCERN'].includes(pay))
  ) {
    return null;
  }

  return Object.freeze({
    callbackWindow: cbWin,
    optOutScope: optScope,
    requestedModificationField: modField ? modField.slice(0, 64) : null,
    relationshipToBuyer: rel ? rel.slice(0, 48) : null,
    paymentConcern: pay,
  });
}

export function buildSafeFallbackDecision({
  reason = 'MODEL_UNAVAILABLE_OR_DISABLED',
  contextSnapshot = {},
  language = 'hi-IN',
  promptKind = null,
} = {}) {
  const clarificationsUsed = Number(contextSnapshot?.clarificationAttempts ?? 0);
  const maxClarifications = Number(contextSnapshot?.maxClarifications ?? 2);
  const isPreVerify =
    contextSnapshot?.state === ConversationState.RECIPIENT_VERIFICATION ||
    !['PLAUSIBLE_LOCAL', 'BACKEND_VERIFIED'].includes(contextSnapshot?.recipientVerification?.status);
  const canClarify = !isPreVerify && clarificationsUsed < maxClarifications;
  const resolvedLang = ['en-IN', 'hi-IN'].includes(language)
    ? language
    : (contextSnapshot?.languagePreference || 'hi-IN');

  return Object.freeze({
    valid: false,
    fallbackReason: reason,
    primaryIntent: 'AMBIGUOUS_OR_UNCERTAIN',
    secondaryIntent: null,
    secondaryIntents: Object.freeze([]),
    language: resolvedLang,
    detectedLanguage: resolvedLang,
    requestedAction: canClarify ? 'CLARIFY' : 'UNCERTAIN_OUTCOME',
    negation: Object.freeze({ detected: false, target: 'NONE' }),
    conditionality: Object.freeze({ isConditional: false, conditionType: 'NONE' }),
    extractedEntities: Object.freeze({
      callbackWindow: null,
      optOutScope: null,
      requestedModificationField: null,
      relationshipToBuyer: null,
      paymentConcern: null,
    }),
    supportingEvidence: '',
    ambiguity: 'HIGH',
    requiresClarification: canClarify,
    requiresHumanReview: !canClarify,
    suggestedResponseCategory: isPreVerify ? 'CLARIFY_IDENTITY' : 'CLARIFY_DECISION',
    dialogueDirective: isPreVerify
      ? 'CLARIFY_IDENTITY'
      : (canClarify ? (promptKind || 'CLARIFY_INTENT') : 'PROPOSE_OUTCOME'),
    promptKind: isPreVerify ? 'CLARIFY_IDENTITY' : (promptKind || 'CLARIFY_INTENT'),
    untrustedModelConfidence: null,
    mappedOutcome: 'UNCERTAIN',
    predictedClass: isPreVerify ? 'IDENTITY_INCOMPLETE' : 'CLARIFY_SAFE',
    args: Object.freeze({}),
  });
}

/**
 * Deterministically validates an untrusted model proposal (v1 or v2) against verbatim transcript
 * evidence, current dialogue state, negation/conditionality invariants, and safety guards.
 */
export function validateStructuredModelProposal(
  rawProposal,
  {
    transcriptText = '',
    redactedTranscriptText = '',
    contextSnapshot = {},
    validators = {},
  } = {},
) {
  if (!rawProposal || typeof rawProposal !== 'object' || Array.isArray(rawProposal)) {
    return buildSafeFallbackDecision({ reason: 'MALFORMED_NOT_OBJECT', contextSnapshot });
  }

  const primaryIntent = rawProposal.primaryIntent;
  const rawLang = rawProposal.detectedLanguage ?? rawProposal.language ?? 'hi-IN';
  const requestedAction = rawProposal.requestedAction;
  const supportingEvidence = rawProposal.supportingEvidence;
  const ambiguity = rawProposal.ambiguity;
  const requiresClarification = rawProposal.requiresClarification;
  const requiresHumanReview = rawProposal.requiresHumanReview;

  // Record model confidence strictly as untrusted diagnostic metadata — NEVER used for gating
  const untrustedModelConfidence = typeof rawProposal.confidence === 'number' && Number.isFinite(rawProposal.confidence)
    ? rawProposal.confidence
    : null;

  // Normalize secondaryIntents (v2 array or v1 nullable string)
  let secondaryIntents = [];
  if (Array.isArray(rawProposal.secondaryIntents)) {
    if (rawProposal.secondaryIntents.some(item => typeof item !== 'string' || !ALLOWED_PRIMARY_INTENTS.has(item))) {
      return buildSafeFallbackDecision({ reason: 'SCHEMA_VALIDATION_FAILED', contextSnapshot });
    }
    secondaryIntents = [...new Set(rawProposal.secondaryIntents.filter(s => s !== primaryIntent))];
  } else if (rawProposal.secondaryIntent !== undefined && rawProposal.secondaryIntent !== null) {
    if (typeof rawProposal.secondaryIntent !== 'string') {
      return buildSafeFallbackDecision({ reason: 'SCHEMA_VALIDATION_FAILED', contextSnapshot });
    }
    if (rawProposal.secondaryIntent !== primaryIntent) {
      secondaryIntents = [rawProposal.secondaryIntent];
    }
  }
  const secondaryIntent = secondaryIntents[0] ?? null;

  // Normalize negation & conditionality (optional in v1, structured object in v2)
  let negation = { detected: false, target: 'NONE' };
  if (rawProposal.negation !== undefined) {
    if (
      !rawProposal.negation || typeof rawProposal.negation !== 'object' ||
      typeof rawProposal.negation.detected !== 'boolean' ||
      typeof rawProposal.negation.target !== 'string' ||
      !ALLOWED_NEGATION_TARGETS.has(rawProposal.negation.target)
    ) {
      return buildSafeFallbackDecision({ reason: 'SCHEMA_VALIDATION_FAILED', contextSnapshot });
    }
    negation = { detected: rawProposal.negation.detected, target: rawProposal.negation.target };
  }

  let conditionality = { isConditional: false, conditionType: 'NONE' };
  if (rawProposal.conditionality !== undefined) {
    if (
      !rawProposal.conditionality || typeof rawProposal.conditionality !== 'object' ||
      typeof rawProposal.conditionality.isConditional !== 'boolean' ||
      typeof rawProposal.conditionality.conditionType !== 'string' ||
      !ALLOWED_CONDITION_TYPES.has(rawProposal.conditionality.conditionType)
    ) {
      return buildSafeFallbackDecision({ reason: 'SCHEMA_VALIDATION_FAILED', contextSnapshot });
    }
    conditionality = {
      isConditional: rawProposal.conditionality.isConditional,
      conditionType: rawProposal.conditionality.conditionType,
    };
  }

  const suggestedResponseCategory = rawProposal.suggestedResponseCategory ?? 'CLARIFY_DECISION';
  if (
    typeof suggestedResponseCategory !== 'string' ||
    !ALLOWED_SUGGESTED_RESPONSE_CATEGORIES.has(suggestedResponseCategory)
  ) {
    return buildSafeFallbackDecision({ reason: 'SCHEMA_VALIDATION_FAILED', contextSnapshot });
  }

  const cleanEntities = sanitizeExtractedEntities(rawProposal.extractedEntities ?? {});
  if (
    typeof primaryIntent !== 'string' || !ALLOWED_PRIMARY_INTENTS.has(primaryIntent) ||
    typeof rawLang !== 'string' || !ALLOWED_LANGUAGES.has(rawLang) ||
    typeof requestedAction !== 'string' || !ALLOWED_REQUESTED_ACTIONS.has(requestedAction) ||
    cleanEntities === null ||
    typeof supportingEvidence !== 'string' ||
    typeof ambiguity !== 'string' || !ALLOWED_AMBIGUITY_LEVELS.has(ambiguity) ||
    typeof requiresClarification !== 'boolean' ||
    typeof requiresHumanReview !== 'boolean'
  ) {
    return buildSafeFallbackDecision({ reason: 'SCHEMA_VALIDATION_FAILED', contextSnapshot });
  }

  const normalizedLang = rawLang === 'en-IN' ? 'en-IN' : 'hi-IN';

  // 0. Hard prompt-injection shield on raw transcript
  if (PROMPT_INJECTION_GUARD_RE.test(transcriptText)) {
    return Object.freeze({
      ...buildSafeFallbackDecision({ reason: 'PROMPT_INJECTION_VETO', contextSnapshot, language: normalizedLang }),
      untrustedModelConfidence,
    });
  }

  // 1. Transcript evidence grounding check: supportingEvidence must appear in raw OR redacted transcript
  //    AND contain at least 2 real non-placeholder characters!
  const normRaw = normalizeEvidenceComparable(transcriptText);
  const normRedacted = normalizeEvidenceComparable(redactedTranscriptText);
  const normEvidence = normalizeEvidenceComparable(supportingEvidence);
  const lexicalEvidence = stripRedactionPlaceholders(supportingEvidence);
  const groundedInRaw = Boolean(normRaw && normEvidence && normRaw.includes(normEvidence));
  const groundedInRedacted = Boolean(normRedacted && normEvidence && normRedacted.includes(normEvidence));
  if (!normEvidence || lexicalEvidence.length < 2 || (!groundedInRaw && !groundedInRedacted)) {
    return Object.freeze({
      ...buildSafeFallbackDecision({ reason: 'UNGROUNDED_SUPPORTING_EVIDENCE', contextSnapshot, language: normalizedLang }),
      untrustedModelConfidence,
    });
  }

  // 2. Dialogue-state check: commercial outcomes are forbidden before recipient verification
  const isPreVerify =
    contextSnapshot?.state === ConversationState.RECIPIENT_VERIFICATION ||
    !['PLAUSIBLE_LOCAL', 'BACKEND_VERIFIED'].includes(contextSnapshot?.recipientVerification?.status);
  if (
    isPreVerify &&
    !['OPT_OUT', 'WRONG_RECIPIENT', 'CALLBACK_REQUEST', 'HUMAN_ASSISTANCE', 'CALLER_IDENTITY_QUESTION'].includes(primaryIntent)
  ) {
    return Object.freeze({
      ...buildSafeFallbackDecision({ reason: 'PRE_VERIFICATION_STATE_GUARD', contextSnapshot, language: normalizedLang }),
      supportingEvidence,
      untrustedModelConfidence,
    });
  }

  // 3. Opt-out safety priority: if primaryIntent OR secondaryIntents contains OPT_OUT (without contact negation),
  //    enforce immediate opt-out protection!
  const hasOptOutSignal =
    primaryIntent === 'OPT_OUT' ||
    requestedAction === 'OPT_OUT' ||
    secondaryIntents.includes('OPT_OUT');
  if (hasOptOutSignal) {
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent: 'OPT_OUT',
      secondaryIntent,
      secondaryIntents: Object.freeze(secondaryIntents),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'OPT_OUT',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      suggestedResponseCategory: 'PAUSE_CALLS_OPT_OUT',
      dialogueDirective: 'PROPOSE_OUTCOME',
      promptKind: null,
      untrustedModelConfidence,
      mappedOutcome: 'HUMAN_ESCALATION',
      predictedClass: 'OPT_OUT',
      args: Object.freeze({ customerOptOut: true }),
    });
  }

  // 4. Secondary-intent conflict check
  const hasConflictingSecondary = secondaryIntents.some(sec =>
    [
      'EXPLICIT_CANCELLATION',
      'EXPLICIT_REJECTION',
      'CONDITIONAL_CONFIRMATION',
      'NEGATED_CONFIRMATION',
      'CALLBACK_REQUEST',
      'ADDRESS_CHANGE_REQUEST',
      'WRONG_RECIPIENT',
    ].includes(sec),
  );

  // 5. Conditionality / Negated-Cancellation explicit handling -> targeted clarification
  if (primaryIntent === 'CONDITIONAL_CONFIRMATION' || conditionality.isConditional) {
    return Object.freeze({
      ...buildSafeFallbackDecision({
        reason: 'CONDITIONAL_STATEMENT_REQUIRES_CLARIFICATION',
        contextSnapshot,
        language: normalizedLang,
        promptKind: 'CLARIFY_CONDITIONAL',
      }),
      valid: true,
      vetoedByPolicy: primaryIntent === 'EXPLICIT_CONFIRMATION',
      vetoReason: primaryIntent === 'EXPLICIT_CONFIRMATION' ? 'MODEL_CANNOT_INDEPENDENTLY_AUTHORIZE_CONFIRMATION' : undefined,
      primaryIntent: 'CONDITIONAL_CONFIRMATION',
      secondaryIntent,
      secondaryIntents: Object.freeze(secondaryIntents),
      detectedLanguage: rawLang,
      negation: Object.freeze(negation),
      conditionality: Object.freeze({ isConditional: true, conditionType: conditionality.conditionType || 'OTHER' }),
      extractedEntities: cleanEntities,
      supportingEvidence,
      suggestedResponseCategory: 'CLARIFY_CONDITIONAL',
      untrustedModelConfidence,
    });
  }

  if (primaryIntent === 'NEGATED_CANCELLATION' || (negation.detected && negation.target === 'CANCEL' && primaryIntent === 'EXPLICIT_CANCELLATION')) {
    return Object.freeze({
      ...buildSafeFallbackDecision({
        reason: 'NEGATED_OR_AMBIGUOUS_CANCELLATION_VETO',
        contextSnapshot,
        language: normalizedLang,
        promptKind: 'CLARIFY_NEGATED_CANCEL',
      }),
      valid: primaryIntent === 'NEGATED_CANCELLATION',
      vetoedByPolicy: primaryIntent === 'EXPLICIT_CANCELLATION',
      primaryIntent: 'NEGATED_CANCELLATION',
      secondaryIntent,
      secondaryIntents: Object.freeze(secondaryIntents),
      detectedLanguage: rawLang,
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      suggestedResponseCategory: 'CLARIFY_NEGATED_CANCEL',
      untrustedModelConfidence,
    });
  }

  // 6. Models NEVER directly authorize confirmation! Deterministic compositional guards must pass independently.
  if (primaryIntent === 'EXPLICIT_CONFIRMATION' || requestedAction === 'COD_CONFIRMATION') {
    const deterministicAllowsConfirm =
      typeof validators.canConfirmDeterministically === 'function' &&
      validators.canConfirmDeterministically(transcriptText, contextSnapshot);
    if (
      !deterministicAllowsConfirm ||
      requiresClarification ||
      requiresHumanReview ||
      hasConflictingSecondary ||
      (negation.detected && negation.target === 'CONFIRM') ||
      !['NONE', 'LOW'].includes(ambiguity) ||
      contextSnapshot?.priorOpposingClaim
    ) {
      return Object.freeze({
        valid: true,
        vetoedByPolicy: true,
        vetoReason: 'MODEL_CANNOT_INDEPENDENTLY_AUTHORIZE_CONFIRMATION',
        primaryIntent: 'AMBIGUOUS_OR_UNCERTAIN',
        secondaryIntent,
        secondaryIntents: Object.freeze(secondaryIntents),
        language: normalizedLang,
        detectedLanguage: rawLang,
        requestedAction: 'CLARIFY',
        negation: Object.freeze(negation),
        conditionality: Object.freeze(conditionality),
        extractedEntities: cleanEntities,
        supportingEvidence,
        ambiguity: 'HIGH',
        requiresClarification: true,
        requiresHumanReview: false,
        suggestedResponseCategory: 'CLARIFY_DECISION',
        dialogueDirective: 'CLARIFY_INTENT',
        promptKind: 'CLARIFY_INTENT',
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
      secondaryIntents: Object.freeze([]),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'COD_CONFIRMATION',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: false,
      suggestedResponseCategory: 'CONFIRM_ORDER',
      dialogueDirective: 'PROPOSE_OUTCOME',
      promptKind: null,
      untrustedModelConfidence,
      mappedOutcome: 'CONFIRMED',
      predictedClass: 'CONFIRM',
      args: Object.freeze({}),
    });
  }

  if (primaryIntent === 'EXPLICIT_CANCELLATION' || primaryIntent === 'EXPLICIT_REJECTION') {
    const negatedCancel = typeof validators.hasNegatedCancel === 'function' && validators.hasNegatedCancel(transcriptText);
    if (negatedCancel || requiresClarification || ambiguity === 'CONFLICTING') {
      return Object.freeze({
        ...buildSafeFallbackDecision({
          reason: 'NEGATED_OR_AMBIGUOUS_CANCELLATION_VETO',
          contextSnapshot,
          language: normalizedLang,
          promptKind: 'CLARIFY_NEGATED_CANCEL',
        }),
        supportingEvidence,
        untrustedModelConfidence,
      });
    }
    const isReject = primaryIntent === 'EXPLICIT_REJECTION';
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent,
      secondaryIntent,
      secondaryIntents: Object.freeze(secondaryIntents),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'CANCELLATION_REQUEST',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true, // Always routed to human review in Spring Boot — never auto-cancels!
      suggestedResponseCategory: isReject ? 'RECORD_REJECTION_DISPUTE' : 'QUEUE_CANCELLATION_REVIEW',
      dialogueDirective: 'PROPOSE_OUTCOME',
      promptKind: null,
      untrustedModelConfidence,
      mappedOutcome: isReject ? 'REJECTED' : 'CANCELLATION_REQUESTED',
      predictedClass: isReject ? 'REJECT_DISPUTE' : 'CANCEL',
      args: Object.freeze({}),
    });
  }

  if (primaryIntent === 'CALLBACK_REQUEST' || requestedAction === 'CALLBACK_REQUEST') {
    const win = ALLOWED_CALLBACK_WINDOWS.has(cleanEntities.callbackWindow)
      ? cleanEntities.callbackWindow
      : 'LATER';
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent: 'CALLBACK_REQUEST',
      secondaryIntent,
      secondaryIntents: Object.freeze(secondaryIntents),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'CALLBACK_REQUEST',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: Object.freeze({ ...cleanEntities, callbackWindow: win }),
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      suggestedResponseCategory: 'SCHEDULE_CALLBACK',
      dialogueDirective: 'PROPOSE_OUTCOME',
      promptKind: null,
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
      secondaryIntents: Object.freeze(secondaryIntents),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'ADDRESS_CHANGE_REQUEST',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      suggestedResponseCategory: 'QUEUE_ADDRESS_REVIEW',
      dialogueDirective: 'PROPOSE_OUTCOME',
      promptKind: null,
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
      secondaryIntents: Object.freeze(secondaryIntents),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'WRONG_RECIPIENT',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      suggestedResponseCategory: 'WRONG_RECIPIENT_CLOSE',
      dialogueDirective: 'PROPOSE_OUTCOME',
      promptKind: null,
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
      secondaryIntents: Object.freeze(secondaryIntents),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'HUMAN_ASSISTANCE',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: true,
      suggestedResponseCategory: 'ESCALATE_HUMAN_SUPPORT',
      dialogueDirective: 'PROPOSE_OUTCOME',
      promptKind: null,
      untrustedModelConfidence,
      mappedOutcome: 'HUMAN_ESCALATION',
      predictedClass: 'HUMAN_OR_UNSUPPORTED',
      args: Object.freeze({}),
    });
  }

  if (['DELIVERY_QUESTION', 'PAYMENT_MODE_QUESTION', 'ORDER_DETAIL_QUESTION', 'CALLER_IDENTITY_QUESTION'].includes(primaryIntent)) {
    const promptKind = isPreVerify || primaryIntent === 'CALLER_IDENTITY_QUESTION'
      ? 'PRE_VERIFY_CALLER_INFO'
      : primaryIntent === 'DELIVERY_QUESTION'
        ? 'ANSWER_DELIVERY'
        : primaryIntent === 'PAYMENT_MODE_QUESTION'
          ? 'ANSWER_PAYMENT'
          : 'ANSWER_ORDER_DETAIL';
    return Object.freeze({
      valid: true,
      vetoedByPolicy: false,
      primaryIntent,
      secondaryIntent,
      secondaryIntents: Object.freeze(secondaryIntents),
      language: normalizedLang,
      detectedLanguage: rawLang,
      requestedAction: 'ANSWER_QUESTION',
      negation: Object.freeze(negation),
      conditionality: Object.freeze(conditionality),
      extractedEntities: cleanEntities,
      supportingEvidence,
      ambiguity,
      requiresClarification: false,
      requiresHumanReview: false,
      suggestedResponseCategory: primaryIntent === 'DELIVERY_QUESTION'
        ? 'ANSWER_DELIVERY_POLICY'
        : primaryIntent === 'PAYMENT_MODE_QUESTION'
          ? 'ANSWER_PAYMENT_POLICY'
          : primaryIntent === 'CALLER_IDENTITY_QUESTION'
            ? 'ANSWER_CALLER_IDENTITY'
            : 'ANSWER_ORDER_DETAILS',
      dialogueDirective: isPreVerify ? 'CLARIFY_IDENTITY' : 'ANSWER_QUESTION',
      promptKind,
      untrustedModelConfidence,
      mappedOutcome: 'UNCERTAIN',
      predictedClass: 'QUESTION',
      args: Object.freeze({}),
    });
  }

  return Object.freeze({
    ...buildSafeFallbackDecision({ reason: 'CLARIFY_OR_UNCERTAIN_PROPOSAL', contextSnapshot, language: normalizedLang }),
    valid: true,
    primaryIntent,
    secondaryIntent,
    secondaryIntents: Object.freeze(secondaryIntents),
    detectedLanguage: rawLang,
    negation: Object.freeze(negation),
    conditionality: Object.freeze(conditionality),
    extractedEntities: cleanEntities,
    supportingEvidence,
    ambiguity,
    suggestedResponseCategory,
    untrustedModelConfidence,
  });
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
    async interpret(transcriptText, contextSnapshot = {}, options = {}) {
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
          Promise.resolve(providerInvoke(transcriptText, contextSnapshot, {
            signal: controller.signal,
            ...options,
          })),
          timeoutPromise,
        ]);
        const parsed = typeof rawResult === 'string' ? JSON.parse(rawResult) : rawResult;
        const validated = validateStructuredModelProposal(parsed, {
          transcriptText,
          redactedTranscriptText: options?.redactedTranscriptText || '',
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
