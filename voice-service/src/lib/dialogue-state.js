/**
 * Explicit, deterministic conversation state machine and isolated session-scoped context
 * for NORTHSTAR COD verification calls. Zero shared mutable state across sessions or tenants.
 */

export const ConversationState = Object.freeze({
  INITIAL: 'INITIAL',
  GREETING_DISCLOSURE: 'GREETING_DISCLOSURE',
  RECIPIENT_VERIFICATION: 'RECIPIENT_VERIFICATION',
  ORDER_VERIFICATION: 'ORDER_VERIFICATION',
  AWAITING_DECISION: 'AWAITING_DECISION',
  CLARIFICATION: 'CLARIFICATION',
  CUSTOMER_QUESTION: 'CUSTOMER_QUESTION',
  CALLBACK_REQUEST: 'CALLBACK_REQUEST',
  ADDRESS_CHANGE_REQUEST: 'ADDRESS_CHANGE_REQUEST',
  HUMAN_ASSISTANCE: 'HUMAN_ASSISTANCE',
  CLOSING: 'CLOSING',
  COMPLETED: 'COMPLETED',
  TERMINATED: 'TERMINATED',
});

export const DialogueObjective = Object.freeze({
  VERIFY_RECIPIENT: 'VERIFY_RECIPIENT',
  CONFIRM_COD_ORDER: 'CONFIRM_COD_ORDER',
  RESOLVE_CLARIFICATION: 'RESOLVE_CLARIFICATION',
  COMPLETE_CLOSING: 'COMPLETE_CLOSING',
  NONE: 'NONE',
});

export const TERMINAL_STATES = Object.freeze(new Set([
  ConversationState.COMPLETED,
  ConversationState.TERMINATED,
]));

export const ALLOWED_TRANSITIONS = Object.freeze({
  [ConversationState.INITIAL]: Object.freeze(new Set([
    ConversationState.GREETING_DISCLOSURE,
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.GREETING_DISCLOSURE]: Object.freeze(new Set([
    ConversationState.RECIPIENT_VERIFICATION,
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.RECIPIENT_VERIFICATION]: Object.freeze(new Set([
    ConversationState.RECIPIENT_VERIFICATION,
    ConversationState.CUSTOMER_QUESTION,
    ConversationState.ORDER_VERIFICATION,
    ConversationState.CALLBACK_REQUEST,
    ConversationState.ADDRESS_CHANGE_REQUEST,
    ConversationState.HUMAN_ASSISTANCE,
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.ORDER_VERIFICATION]: Object.freeze(new Set([
    ConversationState.AWAITING_DECISION,
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.AWAITING_DECISION]: Object.freeze(new Set([
    ConversationState.CUSTOMER_QUESTION,
    ConversationState.CLARIFICATION,
    ConversationState.CALLBACK_REQUEST,
    ConversationState.ADDRESS_CHANGE_REQUEST,
    ConversationState.HUMAN_ASSISTANCE,
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.CUSTOMER_QUESTION]: Object.freeze(new Set([
    ConversationState.RECIPIENT_VERIFICATION,
    ConversationState.AWAITING_DECISION,
    ConversationState.CLARIFICATION,
    ConversationState.CALLBACK_REQUEST,
    ConversationState.ADDRESS_CHANGE_REQUEST,
    ConversationState.HUMAN_ASSISTANCE,
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.CLARIFICATION]: Object.freeze(new Set([
    ConversationState.CLARIFICATION,
    ConversationState.CUSTOMER_QUESTION,
    ConversationState.AWAITING_DECISION,
    ConversationState.CALLBACK_REQUEST,
    ConversationState.ADDRESS_CHANGE_REQUEST,
    ConversationState.HUMAN_ASSISTANCE,
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.CALLBACK_REQUEST]: Object.freeze(new Set([
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.ADDRESS_CHANGE_REQUEST]: Object.freeze(new Set([
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.HUMAN_ASSISTANCE]: Object.freeze(new Set([
    ConversationState.CLOSING,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.CLOSING]: Object.freeze(new Set([
    ConversationState.COMPLETED,
    ConversationState.TERMINATED,
  ])),
  [ConversationState.COMPLETED]: Object.freeze(new Set()),
  [ConversationState.TERMINATED]: Object.freeze(new Set()),
});

export function isTerminalState(state) {
  return TERMINAL_STATES.has(state);
}

export function canTransition(fromState, toState) {
  const allowed = ALLOWED_TRANSITIONS[fromState];
  return Boolean(allowed && allowed.has(toState));
}

export function createConversationContext(ctx, nowMs = () => performance.now()) {
  if (!ctx || !ctx.merchantId || !ctx.orderId || !ctx.callSessionId || !ctx.callAttemptId || !ctx.providerCallId || !ctx.roomName) {
    throw new Error('Conversation context requires complete tenant, order, session, attempt, room, and participant bindings');
  }
  const initialLang = ctx.lang === 'en-IN' ? 'en-IN' : 'hi-IN';
  return {
    binding: Object.freeze({
      merchantId: ctx.merchantId,
      orderId: ctx.orderId,
      callSessionId: ctx.callSessionId,
      callAttemptId: ctx.callAttemptId,
      providerCallId: ctx.providerCallId,
      roomName: ctx.roomName,
      ...(ctx.providerAccount ? { providerAccount: ctx.providerAccount } : {}),
    }),
    state: ConversationState.INITIAL,
    stateHistory: [{ from: null, to: ConversationState.INITIAL, reason: 'SESSION_CREATED', atMs: nowMs() }],
    languagePreference: initialLang,
    initialLanguage: initialLang,
    currentObjective: DialogueObjective.VERIFY_RECIPIENT,
    recipientVerification: {
      status: 'UNVERIFIED',
      attempts: 0,
      verifiedTurnIndex: null,
    },
    authorizedOrderContext: null,
    previousAgentQuestion: null,
    latestCustomerIntent: null,
    priorOpposingClaim: false,
    clarificationAttempts: 0,
    identityRetries: 0,
    questionsAnswered: 0,
    sessionMemory: {
      disclosedFacts: {
        aiIdentityDisclosed: false,
        orderSummaryDisclosed: false,
        deliveryPolicyDisclosed: false,
        paymentPolicyDisclosed: false,
        itemAmountDisclosed: false,
      },
      answeredQuestionKinds: [],
      rejectedProposals: [],
      pendingCustomerRequests: [],
      interruptedSpeech: null,
      silenceChecksIssued: 0,
      holdCount: 0,
      repeatRequests: 0,
    },
    interruptionState: {
      agentSpeaking: false,
      interrupted: false,
      activeSpeechId: 0,
      interruptionCount: 0,
      lastInterruptedAtMs: null,
      lastStopLatencyMs: null,
    },
    turnDedup: {
      lastEventId: null,
      lastNormalizedText: null,
      lastAcceptedAtMs: -Infinity,
    },
    counters: {
      rawSttEvents: 0,
      interimSttEvents: 0,
      duplicateOrFragmentIgnored: 0,
      finalizedCustomerTurns: 0,
      fastPathDecisions: 0,
      llmInvocations: 0,
      unnecessaryLlmInvocations: 0,
    },
    pendingAction: null,
    finalAuthorizedOutcome: null,
  };
}

export function transitionState(sessionCtx, toState, reason, nowMs = () => performance.now()) {
  const fromState = sessionCtx.state;
  if (!canTransition(fromState, toState)) {
    throw new Error(`Invalid conversation state transition ${fromState} -> ${toState} (${reason || 'unspecified'})`);
  }
  sessionCtx.state = toState;
  sessionCtx.stateHistory.push(Object.freeze({
    from: fromState,
    to: toState,
    reason: reason || 'TRANSITION',
    atMs: nowMs(),
  }));
  return toState;
}

export function snapshotContext(sessionCtx) {
  return Object.freeze({
    binding: sessionCtx.binding,
    state: sessionCtx.state,
    stateHistory: Object.freeze(sessionCtx.stateHistory.slice()),
    languagePreference: sessionCtx.languagePreference,
    initialLanguage: sessionCtx.initialLanguage,
    currentObjective: sessionCtx.currentObjective,
    recipientVerification: Object.freeze({ ...sessionCtx.recipientVerification }),
    authorizedOrderContext: sessionCtx.authorizedOrderContext
      ? Object.freeze({ ...sessionCtx.authorizedOrderContext })
      : null,
    previousAgentQuestion: sessionCtx.previousAgentQuestion
      ? Object.freeze({ ...sessionCtx.previousAgentQuestion })
      : null,
    latestCustomerIntent: sessionCtx.latestCustomerIntent
      ? Object.freeze({ ...sessionCtx.latestCustomerIntent })
      : null,
    priorOpposingClaim: sessionCtx.priorOpposingClaim,
    clarificationAttempts: sessionCtx.clarificationAttempts,
    identityRetries: sessionCtx.identityRetries,
    questionsAnswered: sessionCtx.questionsAnswered,
    sessionMemory: Object.freeze({
      disclosedFacts: Object.freeze({ ...(sessionCtx.sessionMemory?.disclosedFacts || {}) }),
      answeredQuestionKinds: Object.freeze([...(sessionCtx.sessionMemory?.answeredQuestionKinds || [])]),
      rejectedProposals: Object.freeze([...(sessionCtx.sessionMemory?.rejectedProposals || [])]),
      pendingCustomerRequests: Object.freeze([...(sessionCtx.sessionMemory?.pendingCustomerRequests || [])]),
      interruptedSpeech: sessionCtx.sessionMemory?.interruptedSpeech
        ? Object.freeze({ ...sessionCtx.sessionMemory.interruptedSpeech })
        : null,
      silenceChecksIssued: sessionCtx.sessionMemory?.silenceChecksIssued || 0,
      holdCount: sessionCtx.sessionMemory?.holdCount || 0,
      repeatRequests: sessionCtx.sessionMemory?.repeatRequests || 0,
    }),
    interruptionState: Object.freeze({ ...sessionCtx.interruptionState }),
    counters: Object.freeze({ ...sessionCtx.counters }),
    pendingAction: sessionCtx.pendingAction ? Object.freeze({ ...sessionCtx.pendingAction }) : null,
    finalAuthorizedOutcome: sessionCtx.finalAuthorizedOutcome
      ? Object.freeze({ ...sessionCtx.finalAuthorizedOutcome })
      : null,
  });
}
