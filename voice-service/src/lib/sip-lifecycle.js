/**
 * Transport-Aware Session Readiness (SIP/PSTN vs Browser WebRTC) and Complete
 * Telephone Call Lifecycle & Failure Classification Engine (Phase 4B.1 Sections 5 & 6).
 *
 * Critical guarantees:
 * 1. Browser Voice Lab (`voice-lab-*` + `labSession: true`) retains `CLIENT_AUDIO_READY`.
 * 2. SIP/PSTN participants (`ParticipantKind.SIP` / `sip.*` attributes / `transport: 'SIP_PSTN'`)
 *    NEVER wait for `CLIENT_AUDIO_READY`, NEVER speak during `dialing` or `ringing`, suppress
 *    early-media carrier ringback/caller-tunes before `sip.callStatus === 'active'`, verify
 *    inbound RTP track establishment (detecting one-way audio), and enforce a single-greeting latch.
 * 3. Handset call rejection (`USER_REJECTED` / SIP `486` / `603`), `NO_ANSWER`, network drops,
 *    and trunk failures map strictly to `TELEPHONY_RESULT` (`BUSY`, `NO_ANSWER`, `CALL_FAILED`,
 *    `INVALID_NUMBER`) or `UNCERTAIN` — NEVER to `CANCELLATION_REQUESTED` or `REJECTED` order mutations.
 */

export const TELEPHONY_OUTCOMES = Object.freeze(
  new Set(['NO_ANSWER', 'BUSY', 'CALL_FAILED', 'INVALID_NUMBER']),
);

export const SessionTransportKind = Object.freeze({
  OFFLINE_HARNESS: 'OFFLINE_HARNESS',
  BROWSER_VOICE_LAB: 'BROWSER_VOICE_LAB',
  DIRECT_WEBRTC: 'DIRECT_WEBRTC',
  SIP_PSTN: 'SIP_PSTN',
});

export const SipLifecycleStage = Object.freeze({
  DISPATCH_REQUESTED: 'DISPATCH_REQUESTED',
  SIP_PARTICIPANT_CREATED: 'SIP_PARTICIPANT_CREATED',
  RINGING: 'RINGING',
  EARLY_MEDIA_SUPPRESSED: 'EARLY_MEDIA_SUPPRESSED',
  ANSWERED: 'ANSWERED',
  MEDIA_ESTABLISHED: 'MEDIA_ESTABLISHED',
  CONVERSATION_STARTED: 'CONVERSATION_STARTED',
  RECIPIENT_VERIFIED: 'RECIPIENT_VERIFIED',
  CUSTOMER_DECISION_CAPTURED: 'CUSTOMER_DECISION_CAPTURED',
  BACKEND_ACKNOWLEDGED: 'BACKEND_ACKNOWLEDGED',
  GRACEFUL_CLOSING: 'GRACEFUL_CLOSING',
  HANGUP: 'HANGUP',
  CLEANED_UP: 'CLEANED_UP',
});

// Matches `@livekit/rtc-node` & `@livekit/protocol` DisconnectReason enum values
const DISCONNECT_REASON_BY_NUMBER = Object.freeze({
  0: 'UNKNOWN_REASON',
  1: 'CLIENT_INITIATED',
  2: 'DUPLICATE_IDENTITY',
  3: 'SERVER_SHUTDOWN',
  4: 'PARTICIPANT_REMOVED',
  5: 'ROOM_DELETED',
  6: 'STATE_MISMATCH',
  7: 'JOIN_FAILURE',
  8: 'MIGRATION',
  9: 'SIGNAL_CLOSE',
  10: 'ROOM_CLOSED',
  11: 'USER_UNAVAILABLE',
  12: 'USER_REJECTED',
  13: 'SIP_TRUNK_FAILURE',
  14: 'CONNECTION_TIMEOUT',
  15: 'MEDIA_FAILURE',
  16: 'AGENT_ERROR',
});

export function normalizeDisconnectReason(rawReason) {
  if (typeof rawReason === 'number' && Object.hasOwn(DISCONNECT_REASON_BY_NUMBER, rawReason)) {
    return DISCONNECT_REASON_BY_NUMBER[rawReason];
  }
  if (typeof rawReason === 'string' && rawReason.trim()) {
    const trimmed = rawReason.trim().toUpperCase();
    if (/^\d+$/.test(trimmed) && Object.hasOwn(DISCONNECT_REASON_BY_NUMBER, Number(trimmed))) {
      return DISCONNECT_REASON_BY_NUMBER[Number(trimmed)];
    }
    return trimmed;
  }
  return 'UNKNOWN_REASON';
}

export function isSipParticipant(participant, ctx = null) {
  if (ctx?.transport === SessionTransportKind.SIP_PSTN) return true;
  if (!participant || typeof participant !== 'object') return false;
  if (participant.kind === 3 || participant.kind === 'SIP') return true;
  const attrs = participant.attributes;
  if (attrs && typeof attrs === 'object') {
    if (
      attrs['sip.callStatus'] !== undefined ||
      attrs['sip.callID'] !== undefined ||
      attrs['sip.trunkID'] !== undefined ||
      attrs['sip.phoneNumber'] !== undefined
    ) {
      return true;
    }
  }
  return false;
}

export function detectParticipantTransport(ctx, room, participant, { isHarness = false } = {}) {
  if (isHarness) return SessionTransportKind.OFFLINE_HARNESS;
  const roomName = String(room?.name || ctx?.roomName || '');
  if (ctx?.labSession === true && roomName.startsWith('voice-lab-')) {
    return SessionTransportKind.BROWSER_VOICE_LAB;
  }
  if (isSipParticipant(participant, ctx)) {
    return SessionTransportKind.SIP_PSTN;
  }
  return SessionTransportKind.DIRECT_WEBRTC;
}

export function readSipCallStatus(participant) {
  const raw = participant?.attributes?.['sip.callStatus'];
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isSipCallAnswered(participant) {
  return readSipCallStatus(participant) === 'active';
}

export function isSipRingingOrDialing(participant) {
  const st = readSipCallStatus(participant);
  return st === 'dialing' || st === 'ringing' || st === 'automation' || st === '';
}

export function hasSubscribedInboundAudio(participant) {
  if (!participant || typeof participant !== 'object') return false;
  const pubs = participant.trackPublications;
  if (!pubs) return false;
  const values = pubs instanceof Map
    ? Array.from(pubs.values())
    : Array.isArray(pubs)
      ? pubs
      : Object.values(pubs);
  for (const pub of values) {
    if (!pub) continue;
    const isAudio =
      pub.kind === 1 ||
      pub.kind === 'AUDIO' ||
      pub.kind === 'audio' ||
      pub.source === 2 ||
      pub.source === 'MICROPHONE';
    const hasTrackField = Object.prototype.hasOwnProperty.call(pub, 'track');
    const subscribed = hasTrackField
      ? (pub.subscribed !== false && pub.track !== null && pub.track !== undefined)
      : (pub.subscribed === true || pub.isSubscribed === true);
    if (isAudio && subscribed && !pub.muted) {
      return true;
    }
  }
  return false;
}

export function createSingleGreetingGate() {
  let claimed = false;
  return Object.freeze({
    claim() {
      if (claimed) return false;
      claimed = true;
      return true;
    },
    isClaimed() {
      return claimed;
    },
  });
}

function parseSipStatusCode(attributes = {}, errorText = '') {
  const candidates = [
    attributes?.['sip.hangupStatusCode'],
    attributes?.['sip.statusCode'],
    attributes?.['sip.h.status'],
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isInteger(n) && n >= 100 && n <= 699) return n;
  }
  const match = String(errorText || '').match(/\b([456]\d{2})\b/);
  return match ? Number(match[1]) : null;
}

/**
 * Maps SIP disconnect reasons, SIP status codes, timeouts, silent calls, and media failures
 * to authoritative NORTHSTAR `OutcomeProposal.Intent` values without ever treating a telephony
 * rejection or drop as an order cancellation.
 */
export function classifySipDisconnectOrFailure({
  disconnectReason = null,
  attributes = {},
  sipStatusCode = null,
  errorText = '',
  wasAnswered = false,
  hadCustomerSpeech = false,
} = {}) {
  const normReason = normalizeDisconnectReason(
    disconnectReason ?? attributes?.['sip.disconnectReason'],
  );
  const code = sipStatusCode ?? parseSipStatusCode(attributes, errorText);
  const lowerErr = String(errorText || attributes?.['sip.error'] || '').toLowerCase();

  // 1. Definitive invalid / unallocated telephone number (404 Not Found, 410 Gone, 484 Address Incomplete, 604 Does Not Exist)
  if (code === 404 || code === 410 || code === 484 || code === 604 || /unallocated|invalid\s+number|address\s+incomplete|number\s+changed/.test(lowerErr)) {
    return Object.freeze({
      outcome: 'INVALID_NUMBER',
      failureCode: 'SIP_INVALID_OR_UNALLOCATED_NUMBER',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }

  // 2. Provider authentication (401 Unauthorized, 403 Forbidden, 407 Proxy Auth Required) or insufficient balance
  if (code === 401 || code === 403 || code === 407 || /unauthorized|forbidden|proxy\s*auth|auth.*fail/.test(lowerErr)) {
    return Object.freeze({
      outcome: 'CALL_FAILED',
      failureCode: 'PROVIDER_AUTH_FAILURE',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }
  if (code === 402 || /insufficient.*(?:balance|funds|credit)|payment\s+required/.test(lowerErr)) {
    return Object.freeze({
      outcome: 'CALL_FAILED',
      failureCode: 'INSUFFICIENT_PROVIDER_BALANCE',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }

  // 3. Pre-answer handset rejection or busy line (486 Busy Here, 600 Busy Everywhere, 603 Decline, USER_REJECTED)
  // CRITICAL: Handset decline is a telephone call rejection (`BUSY`), NEVER an order cancellation!
  if (!wasAnswered && (normReason === 'USER_REJECTED' || code === 486 || code === 600 || code === 603 || /\bbusy\b|\bdecline/.test(lowerErr))) {
    return Object.freeze({
      outcome: 'BUSY',
      failureCode: code === 603 || normReason === 'USER_REJECTED' ? 'CALLEE_REJECTED_RINGING' : 'CALLEE_BUSY',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }

  // 4. Pre-answer no answer / ring timeout / temporarily unavailable
  if (
    !wasAnswered &&
    (normReason === 'USER_UNAVAILABLE' ||
      normReason === 'CONNECTION_TIMEOUT' ||
      code === 408 ||
      code === 480 ||
      /no\s*answer|temporarily\s+unavailable|ring.*timeout/.test(lowerErr))
  ) {
    return Object.freeze({
      outcome: 'NO_ANSWER',
      failureCode: 'CALLEE_NO_ANSWER',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }

  // 5. Trunk unavailable, media failure, network drop, or unreachable destination
  if (normReason === 'SIP_TRUNK_FAILURE' || code === 502 || code === 503 || code === 504 || /trunk.*unavailable|service\s+unavailable/.test(lowerErr)) {
    return Object.freeze({
      outcome: 'CALL_FAILED',
      failureCode: 'TRUNK_UNAVAILABLE',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }
  if (normReason === 'MEDIA_FAILURE' || /one[_\s-]*way\s+audio|media\s+failure|rtp\s+timeout/.test(lowerErr)) {
    return Object.freeze({
      outcome: 'CALL_FAILED',
      failureCode: 'ONE_WAY_AUDIO_OR_MEDIA_FAILURE',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }
  if (!wasAnswered && (normReason === 'JOIN_FAILURE' || code === 488 || code === 500 || /unreachable|no\s+route/.test(lowerErr))) {
    return Object.freeze({
      outcome: 'CALL_FAILED',
      failureCode: 'UNREACHABLE_DESTINATION',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }
  if (!wasAnswered && (normReason === 'SIGNAL_CLOSE' || normReason === 'SERVER_SHUTDOWN')) {
    return Object.freeze({
      outcome: 'CALL_FAILED',
      failureCode: 'NETWORK_INTERRUPTION',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }
  if (!wasAnswered) {
    return Object.freeze({
      outcome: 'NO_ANSWER',
      failureCode: 'DISCONNECTED_BEFORE_ANSWER',
      sipStatusCode: code,
      disconnectReason: normReason,
      isTelephonyResult: true,
    });
  }

  // 6. Post-answer disconnection or silent call -> safe `UNCERTAIN` review (preserves any partial turns)
  return Object.freeze({
    outcome: 'UNCERTAIN',
    failureCode: hadCustomerSpeech ? 'CALLER_DISCONNECTED_MID_CONVERSATION' : 'SILENT_OR_EARLY_HANGUP_AFTER_ANSWER',
    sipStatusCode: code,
    disconnectReason: normReason,
    isTelephonyResult: false,
  });
}

/**
 * Classifies an exception thrown during gateway `SipClient.createSipParticipant` origination:
 * - `DEFINITE_PRE_DIAL_REJECTION` ONLY when policy validation failed before any network call.
 * - `AMBIGUOUS_ORIGINATION` whenever a network/RPC request was attempted and may or may not have reached PSTN.
 */
export function classifySipOriginationError(err, { networkAttempted = true } = {}) {
  if (!networkAttempted && err?.name === 'TelephonyPolicyError') {
    return Object.freeze({
      category: 'DEFINITE_PRE_DIAL_REJECTION',
      code: err.code || 'TELEPHONY_POLICY_REJECTED',
      httpStatus: err.httpStatus || 422,
      retrySafe: false,
    });
  }
  if (err?.name === 'TelephonyPolicyError' && err.details?.preDialVerified === true) {
    return Object.freeze({
      category: 'DEFINITE_PRE_DIAL_REJECTION',
      code: err.code || 'PRE_DIAL_TRUNK_VERIFICATION_FAILED',
      httpStatus: err.httpStatus || 422,
      retrySafe: false,
    });
  }
  const twirpCode = String(err?.code || '').toLowerCase();
  if (!networkAttempted && (twirpCode === 'unauthenticated' || twirpCode === 'permission_denied')) {
    return Object.freeze({
      category: 'DEFINITE_PRE_DIAL_REJECTION',
      code: 'LIVEKIT_PROVIDER_AUTH_FAILED',
      httpStatus: 403,
      retrySafe: false,
    });
  }
  const code = parseSipStatusCode({}, err?.message || '');
  return Object.freeze({
    category: 'AMBIGUOUS_ORIGINATION',
    code: code ? `SIP_ORIGINATION_HTTP_${code}` : 'SIP_ORIGINATION_UNCERTAIN',
    httpStatus: 503,
    retrySafe: false,
  });
}

/**
 * Waits for a SIP/PSTN participant to transition from `dialing`/`ringing` to `sip.callStatus === 'active'`
 * AND establish inbound audio media before allowing the agent to speak its greeting.
 *
 * Guarantees:
 * - Never waits for `CLIENT_AUDIO_READY`.
 * - Never speaks during `dialing`, `ringing`, or carrier early media.
 * - Verifies exact `participant.identity === ctx.providerCallId` and optional `expectedTrunkId`.
 * - Enforces bounded `ringingTimeoutMs` and `mediaReadyTimeoutMs` (detecting one-way audio).
 */
export async function awaitSipSessionReadiness({
  room,
  ctx,
  participant: initialParticipant = null,
  expectedTrunkId = null,
  ringingTimeoutMs = 28_000,
  mediaReadyTimeoutMs = 2_500,
  postAnswerSettleMs = 80,
  requireInboundAudioTrack = true,
  nowMs = () => performance.now(),
} = {}) {
  const startedAtMs = nowMs();
  const stages = [SipLifecycleStage.SIP_PARTICIPANT_CREATED];

  const resolveParticipant = () => {
    if (room?.remoteParticipants instanceof Map) {
      return room.remoteParticipants.get(ctx?.providerCallId) || initialParticipant;
    }
    return initialParticipant;
  };

  let participant = resolveParticipant();
  if (!participant || participant.identity !== ctx?.providerCallId) {
    return Object.freeze({
      ready: false,
      answered: false,
      mediaEstablished: false,
      earlyMediaSuppressed: false,
      ringingDurationMs: 0,
      stages: Object.freeze(stages),
      ...classifySipDisconnectOrFailure({
        errorText: 'SIP participant identity mismatch',
        wasAnswered: false,
      }),
      failureCode: 'SIP_PARTICIPANT_IDENTITY_MISMATCH',
      outcome: 'CALL_FAILED',
    });
  }

  const actualTrunkId = participant.attributes?.['sip.trunkID'];
  if (expectedTrunkId && actualTrunkId && actualTrunkId !== expectedTrunkId) {
    return Object.freeze({
      ready: false,
      answered: false,
      mediaEstablished: false,
      earlyMediaSuppressed: false,
      ringingDurationMs: 0,
      stages: Object.freeze(stages),
      outcome: 'CALL_FAILED',
      failureCode: 'SIP_TRUNK_BINDING_MISMATCH',
      isTelephonyResult: true,
    });
  }

  let earlyMediaSuppressed = false;
  let answeredAtMs = null;

  if (!isSipCallAnswered(participant)) {
    stages.push(SipLifecycleStage.RINGING);
    if (hasSubscribedInboundAudio(participant)) {
      earlyMediaSuppressed = true;
      stages.push(SipLifecycleStage.EARLY_MEDIA_SUPPRESSED);
    }

    const answerOutcome = await new Promise(resolve => {
      let settled = false;
      const finish = val => {
        if (settled) return;
        settled = true;
        clearTimeout(ringTimer);
        cleanupListeners();
        resolve(val);
      };

      const onAttrsChanged = (_changed, p) => {
        if (p && p.identity !== ctx.providerCallId) return;
        participant = p || resolveParticipant() || participant;
        const status = readSipCallStatus(participant);
        if (status === 'active') {
          finish({ ok: true });
        } else if (status === 'hangup') {
          finish({
            ok: false,
            ...classifySipDisconnectOrFailure({
              disconnectReason: participant.disconnectReason,
              attributes: participant.attributes,
              wasAnswered: false,
            }),
          });
        }
      };

      const onEarlyTrack = (_track, _pub, p) => {
        const owner = p || _pub;
        if (owner?.identity && owner.identity !== ctx.providerCallId) return;
        if (!isSipCallAnswered(participant) && !earlyMediaSuppressed) {
          earlyMediaSuppressed = true;
          stages.push(SipLifecycleStage.EARLY_MEDIA_SUPPRESSED);
        }
      };

      const onDisconnected = p => {
        if (p && p.identity !== ctx.providerCallId) return;
        participant = p || participant;
        finish({
          ok: false,
          ...classifySipDisconnectOrFailure({
            disconnectReason: participant?.disconnectReason,
            attributes: participant?.attributes,
            wasAnswered: false,
          }),
        });
      };

      const cleanupListeners = () => {
        if (typeof room?.off === 'function') {
          room.off('participantAttributesChanged', onAttrsChanged);
          room.off('trackSubscribed', onEarlyTrack);
          room.off('trackPublished', onEarlyTrack);
          room.off('participantDisconnected', onDisconnected);
        }
      };

      if (typeof room?.on === 'function') {
        room.on('participantAttributesChanged', onAttrsChanged);
        room.on('trackSubscribed', onEarlyTrack);
        room.on('trackPublished', onEarlyTrack);
        room.on('participantDisconnected', onDisconnected);
      }

      const ringTimer = setTimeout(() => {
        finish({
          ok: false,
          ...classifySipDisconnectOrFailure({
            disconnectReason: 'CONNECTION_TIMEOUT',
            attributes: participant?.attributes,
            errorText: 'ring timeout',
            wasAnswered: false,
          }),
        });
      }, Math.max(50, ringingTimeoutMs));

      // Re-check immediately in case status flipped synchronously
      if (isSipCallAnswered(resolveParticipant())) {
        finish({ ok: true });
      }
    });

    if (!answerOutcome.ok) {
      return Object.freeze({
        ready: false,
        answered: false,
        mediaEstablished: false,
        earlyMediaSuppressed,
        ringingDurationMs: Math.max(0, Math.round(nowMs() - startedAtMs)),
        stages: Object.freeze(stages),
        outcome: answerOutcome.outcome,
        failureCode: answerOutcome.failureCode,
        sipStatusCode: answerOutcome.sipStatusCode ?? null,
        disconnectReason: answerOutcome.disconnectReason,
        isTelephonyResult: true,
      });
    }
  }

  answeredAtMs = nowMs();
  const ringingDurationMs = Math.max(0, Math.round(answeredAtMs - startedAtMs));
  stages.push(SipLifecycleStage.ANSWERED);

  // Confirm inbound RTP audio track readiness after answer (detects one-way audio)
  participant = resolveParticipant();
  let mediaEstablished = !requireInboundAudioTrack || hasSubscribedInboundAudio(participant);

  if (!mediaEstablished) {
    const mediaResult = await new Promise(resolve => {
      let settled = false;
      const finish = val => {
        if (settled) return;
        settled = true;
        clearTimeout(mediaTimer);
        if (typeof room?.off === 'function') {
          room.off('trackSubscribed', onTrackSub);
          room.off('participantDisconnected', onDisc);
        }
        resolve(val);
      };

      const onTrackSub = (track, _pub, p) => {
        if (p && p.identity !== ctx.providerCallId) return;
        const isAudio = !track?.kind || track.kind === 1 || track.kind === 'AUDIO' || track.kind === 'audio';
        if (isAudio) finish({ ok: true });
      };

      const onDisc = p => {
        if (p && p.identity !== ctx.providerCallId) return;
        finish({ ok: false, disconnected: true, participant: p || participant });
      };

      if (typeof room?.on === 'function') {
        room.on('trackSubscribed', onTrackSub);
        room.on('participantDisconnected', onDisc);
      }

      const mediaTimer = setTimeout(() => finish({ ok: false, timeout: true }), Math.max(30, mediaReadyTimeoutMs));

      if (hasSubscribedInboundAudio(resolveParticipant())) {
        finish({ ok: true });
      }
    });

    if (!mediaResult.ok) {
      if (mediaResult.disconnected) {
        return Object.freeze({
          ready: false,
          answered: true,
          mediaEstablished: false,
          earlyMediaSuppressed,
          ringingDurationMs,
          stages: Object.freeze(stages),
          ...classifySipDisconnectOrFailure({
            disconnectReason: mediaResult.participant?.disconnectReason,
            attributes: mediaResult.participant?.attributes,
            wasAnswered: true,
            hadCustomerSpeech: false,
          }),
        });
      }
      return Object.freeze({
        ready: false,
        answered: true,
        mediaEstablished: false,
        earlyMediaSuppressed,
        ringingDurationMs,
        stages: Object.freeze(stages),
        outcome: 'CALL_FAILED',
        failureCode: 'ONE_WAY_AUDIO_NO_INBOUND_TRACK',
        sipStatusCode: null,
        disconnectReason: 'MEDIA_FAILURE',
        isTelephonyResult: true,
      });
    }
    mediaEstablished = true;
  }

  stages.push(SipLifecycleStage.MEDIA_ESTABLISHED);

  if (postAnswerSettleMs > 0) {
    await new Promise(r => setTimeout(r, postAnswerSettleMs));
  }

  participant = resolveParticipant();
  if (readSipCallStatus(participant) === 'hangup') {
    return Object.freeze({
      ready: false,
      answered: true,
      mediaEstablished,
      earlyMediaSuppressed,
      ringingDurationMs,
      stages: Object.freeze(stages),
      ...classifySipDisconnectOrFailure({
        disconnectReason: participant?.disconnectReason,
        attributes: participant?.attributes,
        wasAnswered: true,
        hadCustomerSpeech: false,
      }),
    });
  }

  stages.push(SipLifecycleStage.CONVERSATION_STARTED);
  return Object.freeze({
    ready: true,
    answered: true,
    mediaEstablished: true,
    earlyMediaSuppressed,
    ringingDurationMs,
    stages: Object.freeze(stages),
    outcome: null,
    failureCode: null,
  });
}
