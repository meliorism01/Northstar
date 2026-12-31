/**
 * Phase 4D.3 — Complete Offline Supervised Developer Mobile Call Rehearsal Suite
 *
 * Exercises the REAL production execution path (`createGateway` + `liveKitProvider` +
 * `runWorkerEntry` + `createDialogue` + `awaitSipSessionReadiness` + `classifySipDisconnectOrFailure` +
 * `openPstnPilotGuard` + `resolveAuthorizedCredentialPaths`) using isolated fake SIP/LiveKit/backend
 * doubles and temporary SQLite ledgers.
 *
 * Safety:
 * - Zero real PSTN calls.
 * - Zero paid Sarvam or OpenAI inference.
 * - Zero canonical DB writes or historical ledger touches.
 */
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { closing, dispatchMetadata, interpret } from '../profiles/northstar-cod-verify/agent.js';
import {
  buildIsolatedProfileEnv,
  resolveAuthorizedCredentialPaths,
  resolvePrimaryCheckoutRoot,
  VoiceEnvironmentProfile,
} from '../src/lib/env-loader.js';
import { ActionType } from '../src/lib/intent-recognizer.js';
import { signPayload } from '../src/lib/signature.js';
import { SessionTransportKind } from '../src/lib/sip-lifecycle.js';
import { openPstnPilotGuard } from '../src/lib/telephony-config.js';
import { runWorkerEntry } from '../src/livekit-worker.js';
import { createGateway, liveKitProvider } from '../src/server.js';

const WH_SECRET = 'wh_phase4d3_rehearsal_secret_min_32_bytes_ok_001';
const EV_SECRET = 'ev_phase4d3_rehearsal_secret_min_32_bytes_ok_002';
const DEV_PHONE = '+919876541199';
const OTHER_PHONE = '+919876549999';
const CALLER_ID = '+918045674631';
const TRUNK_ID = 'ST_vobizPilotRehearsal01';
const SYNTH_REF = 'PILOT-ORD-472951';
const SYNTH_ORDER_ID = '4f6537b0-61b5-4a47-9348-34890d562d50';
const MERCHANT_ID = '11111111-1111-4111-8111-111111111111';

function createPilotEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
    VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
    CALLING_PROVIDER: 'LIVE',
    CALLING_DISPATCH_MODE: 'LIVE',
    CALLING_TELEPHONY_ENABLED: 'true',
    CALLING_PSTN_PILOT_MODE: 'true',
    CALLING_EMERGENCY_SHUTDOWN: 'false',
    CALLING_PROVIDER_ACCOUNT: 'default',
    CALLING_TELEPHONY_PROVIDER: 'VOBIZ',
    CALLING_SIP_DESTINATION_COUNTRY: 'in',
    CALLING_SIP_REGION_PIN: 'india',
    CALLING_SIP_RINGING_TIMEOUT_SEC: '15',
    CALLING_SIP_MAX_DURATION_SEC: '90',
    CALLING_PILOT_ALLOWLIST_E164: DEV_PHONE,
    CALLING_SIP_CALLER_ID: CALLER_ID,
    CALLING_PROVISIONED_CALLER_IDS: CALLER_ID,
    CALLING_PILOT_MAX_ATTEMPTS: '1',
    CALLING_PILOT_BUDGET_LIMIT_INR: '8.00',
    CALLING_PILOT_RESERVATION_INR: '8.00',
    LIVEKIT_URL: 'wss://northstar-test.livekit.cloud',
    LIVEKIT_API_KEY: 'APIsynthkey4d3',
    LIVEKIT_API_SECRET: 'lk_synth_secret_min_32_characters_for_phase4d3',
    LIVEKIT_SIP_TRUNK_ID_VOBIZ: TRUNK_ID,
    VOBIZ_SIP_DOMAIN: '16066629.sip.vobiz.ai',
    CALLING_WEBHOOK_SECRET: WH_SECRET,
    CALLING_EVIDENCE_SECRET: EV_SECRET,
    ...overrides,
  };
}

function signedHeaders(method, path, rawBody) {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = signPayload(WH_SECRET, ts, `${method}:${path}:${rawBody}`);
  return {
    'Content-Type': 'application/json',
    'X-Northstar-Timestamp': ts,
    'X-Northstar-Signature': sig,
  };
}

function createFakeSipRoom(roomName, providerCallId, initialAttrs = {}, initialTracks = new Map()) {
  const room = new EventEmitter();
  room.name = roomName;
  room.remoteParticipants = new Map();
  const participant = {
    identity: providerCallId,
    kind: 3, // SIP
    attributes: {
      'sip.callID': `call_${providerCallId.slice(-8)}`,
      'sip.trunkID': TRUNK_ID,
      'sip.callStatus': 'dialing',
      ...initialAttrs,
    },
    disconnectReason: 0,
    trackPublications: initialTracks,
  };
  room.remoteParticipants.set(providerCallId, participant);
  return { room, participant };
}

function createFakeAgentSession(spokenOut, userEvents = new EventEmitter()) {
  let sayCount = 0;
  let closed = false;
  let lastHandle = null;
  return {
    get closed() { return closed; },
    get sayCount() { return sayCount; },
    on: (evt, fn) => userEvents.on(evt, fn),
    emit: (evt, payload) => userEvents.emit(evt, payload),
    async start() {},
    async close() { closed = true; },
    say(text, opts = {}) {
      sayCount++;
      const handle = {
        interrupted: false,
        async interrupt() { handle.interrupted = true; },
        async waitForPlayout() {
          opts.onFirstAudioFrame?.();
          spokenOut.push({ text, interruptible: Boolean(opts.allowInterruptions), interrupted: handle.interrupted });
        },
      };
      lastHandle = handle;
      return handle;
    },
    get lastHandle() { return lastHandle; },
  };
}

async function closeGateway(gw) {
  gw.closeAllConnections?.();
  await new Promise(resolve => gw.close(resolve));
}

function createFakeVoiceDeps({ spokenOut, userEvents = new EventEmitter() }) {
  const session = createFakeAgentSession(spokenOut, userEvents);
  return {
    session,
    userEvents,
    voice: {
      AgentSession: class MockAgentSession {
        constructor() { return session; }
      },
      Agent: class MockAgent {
        constructor(cfg) { Object.assign(this, cfg); }
      },
      StopResponse: class StopResponse extends Error {},
    },
    tool: def => def,
  };
}

function createSupervisedSpringMock(state) {
  return async (url, init) => {
    const u = new URL(String(url));
    const parsed = JSON.parse(init.body);
    state.webhookCalls.push({ path: u.pathname, body: parsed });

    if (u.pathname === '/api/v1/calling/webhooks/context') {
      const custText = (parsed.transcriptTurns || []).filter(t => t.role === 'CUSTOMER').map(t => t.text).join(' ');
      const verified = /rohan\s+verma/i.test(custText) && /472951/.test(custText.replace(/[^0-9]/g, ''));
      state.contextChecks.push({ verified, custText });
      if (!verified) {
        return new Response(JSON.stringify({
          success: true,
          data: { requestId: parsed.requestId, verified: false, reason: 'RECIPIENT_UNVERIFIED', orderContext: null },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          requestId: parsed.requestId,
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
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (u.pathname === '/api/v1/calling/webhooks/provider') {
      state.outcomeProposals.push(parsed);
      const isTelephony = ['NO_ANSWER', 'BUSY', 'CALL_FAILED', 'INVALID_NUMBER'].includes(parsed.outcome);
      const data = isTelephony
        ? {
          eventId: parsed.eventId,
          decision: 'AUTHORIZED',
          reason: 'TELEPHONY_RESULT',
          applied: false,
          idempotentReplay: false,
          reviewRequired: false,
        }
        : parsed.customerOptOut
          ? {
            eventId: parsed.eventId,
            decision: 'REQUIRES_HUMAN_REVIEW',
            reason: 'OPT_OUT_REVIEW',
            applied: false,
            idempotentReplay: false,
            reviewRequired: true,
          }
          : {
            eventId: parsed.eventId,
            decision: 'REQUIRES_HUMAN_REVIEW',
            reason: 'SUPERVISED_PILOT_REVIEW_ONLY',
            applied: false,
            idempotentReplay: false,
            reviewRequired: true,
          };
      // Zero canonical DB mutations ever happen during supervised pilot rehearsal
      assert.equal(state.canonicalOrderStatus, 'CREATED');
      return new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };
}

test('Phase 4D.3: complete 17-stage offline supervised mobile call rehearsal with zero canonical mutations', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d3-happy-'));
  const ledgerPath = join(tmp, 'dispatch.sqlite');
  const pilotLedgerPath = join(tmp, 'pilot-guard.sqlite');
  const deletedRooms = [];
  const dispatchedCalls = [];
  const sipCreateCalls = [];
  const timeline = [];

  const mockSdk = async () => ({
    RoomServiceClient: class {
      async deleteRoom(roomName) {
        deletedRooms.push(roomName);
        timeline.push('ROOM_DELETED');
      }
    },
    AgentDispatchClient: class {
      async createDispatch(roomName, agentName, opts) {
        dispatchedCalls.push({ roomName, agentName, metadata: opts.metadata });
        timeline.push('AGENT_DISPATCHED');
        return { id: 'disp_4d3_1' };
      }
    },
    SipClient: class {
      async listSipOutboundTrunk() {
        return [{
          sipTrunkId: TRUNK_ID,
          address: '16066629.sip.vobiz.ai',
          numbers: [CALLER_ID],
          destinationCountry: 'in',
        }];
      }
      async createSipParticipant(trunkId, phone, roomName, opts) {
        sipCreateCalls.push({ trunkId, phone, roomName, opts });
        timeline.push('SIP_DIALING');
        return { sipParticipantId: 'sp_4d3_1' };
      }
    },
  });

  const env = createPilotEnv();
  const provider = liveKitProvider(WH_SECRET, env, mockSdk, { strictTelephonyPolicy: true });
  const gw = createGateway({
    mode: 'LIVE',
    secret: WH_SECRET,
    account: 'default',
    ledgerPath,
    pilotLedgerPath,
    provider,
    env,
    strictTelephonyPolicy: true,
  });

  try {
    await once(gw.listen(0, '127.0.0.1'), 'listening');
    const base = `http://127.0.0.1:${gw.address().port}`;

    // 1. Check gateway readiness indicators
    const readyRes = await fetch(`${base}/v1/dev/pstn-pilot/readiness`, {
      headers: signedHeaders('GET', '/v1/dev/pstn-pilot/readiness', ''),
    });
    assert.equal(readyRes.status, 200);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.supervisedReviewOnly, true);
    assert.equal(readyJson.automaticOrderMutationsPrevented, true);
    assert.equal(readyJson.readinessIndicators.remainingAuthorizedAttempts, 1);

    // 2. Reject non-allowlisted second destination & non-synthetic order pre-dial
    const badDestBody = JSON.stringify({
      merchantId: MERCHANT_ID,
      orderId: SYNTH_ORDER_ID,
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      syntheticOrderRef: SYNTH_REF,
      phone: OTHER_PHONE,
      lang: 'en-IN',
    });
    const badDestRes = await fetch(`${base}/v1/dev/pstn-pilot/originate`, {
      method: 'POST',
      headers: signedHeaders('POST', '/v1/dev/pstn-pilot/originate', badDestBody),
      body: badDestBody,
    });
    assert.equal(badDestRes.status, 403);
    assert.equal((await badDestRes.json()).error, 'PILOT_DESTINATION_NOT_ALLOWLISTED');

    // 3. Admit one authorized supervised pilot call
    const sessionId = randomUUID();
    const attemptId = randomUUID();
    const origBody = JSON.stringify({
      merchantId: MERCHANT_ID,
      orderId: SYNTH_ORDER_ID,
      callSessionId: sessionId,
      callAttemptId: attemptId,
      syntheticOrderRef: SYNTH_REF,
      phone: DEV_PHONE,
      lang: 'en-IN',
    });
    const origRes = await fetch(`${base}/v1/dev/pstn-pilot/originate`, {
      method: 'POST',
      headers: signedHeaders('POST', '/v1/dev/pstn-pilot/originate', origBody),
      body: origBody,
    });
    assert.equal(origRes.status, 202);
    const origJson = await origRes.json();
    assert.equal(dispatchedCalls.length, 1);
    assert.equal(sipCreateCalls.length, 1);
    assert.equal(sipCreateCalls[0].opts.fromNumber, CALLER_ID);
    assert.equal(sipCreateCalls[0].opts.maxCallDuration, 90);
    assert.equal(sipCreateCalls[0].opts.playDialtone, false);
    assert.equal(sipCreateCalls[0].opts.waitUntilAnswered, false);

    // 4. Concurrent / second attempt blocked (single active call, zero redials)
    const dupBody = JSON.stringify({
      merchantId: MERCHANT_ID,
      orderId: SYNTH_ORDER_ID,
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      syntheticOrderRef: SYNTH_REF,
      phone: DEV_PHONE,
      lang: 'en-IN',
    });
    const dupRes = await fetch(`${base}/v1/dev/pstn-pilot/originate`, {
      method: 'POST',
      headers: signedHeaders('POST', '/v1/dev/pstn-pilot/originate', dupBody),
      body: dupBody,
    });
    assert.equal(dupRes.status, 403);

    // 5. Worker receives dispatched metadata and runs full SIP lifecycle -> Q&A -> Supervised REVIEW closing
    const { room, participant } = createFakeSipRoom(origJson.roomName, origJson.providerCallId);
    const spokenOut = [];
    const userEvents = new EventEmitter();
    const voiceDeps = createFakeVoiceDeps({ spokenOut, userEvents });
    const springState = {
      canonicalOrderStatus: 'CREATED',
      webhookCalls: [],
      contextChecks: [],
      outcomeProposals: [],
    };
    const send = createSupervisedSpringMock(springState);

    const jobCtx = {
      room,
      job: { metadata: dispatchedCalls[0].metadata },
      async connect() { timeline.push('WORKER_CONNECTED'); },
      async waitForParticipant() { return participant; },
      shutdown() { timeline.push('WORKER_SHUTDOWN'); },
    };

    const entryPromise = runWorkerEntry(jobCtx, {
      ...voiceDeps,
      env: {
        ...env,
        VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
        STT_PROVIDER: 'fake',
        TTS_PROVIDER: 'fake',
        LLM_PROVIDER: 'disabled',
        CALLING_PILOT_LEDGER_PATH: pilotLedgerPath,
      },
      send,
      sipRingingTimeoutMs: 2000,
      sipMediaReadyTimeoutMs: 1000,
      sipPostAnswerSettleMs: 10,
      deleteRoom: async rm => { deletedRooms.push(rm); },
    });

    // Ringing with early media MUST NOT emit any AI greeting
    await new Promise(r => setTimeout(r, 40));
    room.emit('trackPublished', { kind: 'AUDIO' }, {}, participant);
    assert.equal(spokenOut.length, 0, 'Agent must stay silent during ringing/early media');

    // Customer answers -> inbound audio subscribed -> single greeting plays
    participant.attributes['sip.callStatus'] = 'active';
    room.emit('participantAttributesChanged', { 'sip.callStatus': 'active' }, participant);
    await new Promise(r => setTimeout(r, 25));
    participant.trackPublications = new Map([
      ['pub-1', { kind: 'AUDIO', source: 'MICROPHONE', subscribed: true, muted: false, track: {} }],
    ]);
    room.emit('trackSubscribed', { kind: 'AUDIO' }, {}, participant);

    const started = await entryPromise;
    assert.equal(started.transportKind, SessionTransportKind.SIP_PSTN);
    assert.equal(started.sipReadiness.earlyMediaSuppressed, true);
    assert.equal(started.sipReadiness.ready, true);
    assert.equal(spokenOut.length, 1, 'Exactly one greeting should play after answer + media');

    // Check spoken order ref / details — Wait: catch StopResponse thrown by onUserTurnCompleted
    const runTurn = async text => {
      try {
        await started.agent.onUserTurnCompleted({}, { textContent: text });
      } catch (err) {
        if (err?.constructor?.name !== 'StopResponse') throw err;
      }
    };
    await runTurn('My name is Rohan Verma, order reference PILOT-ORD-472951.');
    assert.equal(springState.contextChecks[0].verified, true);
    assert.match(spokenOut.at(-1).text, /Kaveri Crafts.*1,499 rupees/);

    await runTurn('When will it be delivered?');
    assert.match(spokenOut.at(-1).text, /tracking link/i);

    await runTurn('Yes, confirm my order.');

    const completed = await started.completion;
    assert.equal(completed.result, 'REVIEW', 'Supervised pilot must downgrade confirmation to REVIEW');
    assert.equal(springState.canonicalOrderStatus, 'CREATED', 'Zero canonical DB mutations');
    assert.doesNotMatch(spokenOut.at(-1).text, /your order is confirmed/i, 'Never claim unverified confirmation completed');
    assert.match(spokenOut.at(-1).text, /human review.*no automatic order change/i);
    assert.ok(deletedRooms.includes(origJson.roomName));
    assert.equal(voiceDeps.session.closed, true);
    assert.equal(timeline.includes('WORKER_SHUTDOWN'), true);

    // Truthful closing helper checks (EN + HI)
    assert.match(closing('REVIEW', 'en-IN', ActionType.COD_CONFIRMATION), /no automatic order change/i);
    assert.match(closing('REVIEW', 'hi-IN', ActionType.COD_CONFIRMATION), /कोई स्वचालित ऑर्डर बदलाव नहीं/);
    assert.equal(interpret({
      success: true,
      data: {
        eventId: 'e1',
        decision: 'REQUIRES_HUMAN_REVIEW',
        reason: 'SUPERVISED_PILOT_REVIEW_ONLY',
        applied: false,
        idempotentReplay: false,
        reviewRequired: true,
      },
    }, { eventId: 'e1', outcome: 'CONFIRMED', transcriptTurns: [1, 2, 3, 4] }), 'REVIEW');

    // Settle pilot budget in temp guard and verify isolated ledger records 1/1 used
    const g = openPstnPilotGuard(pilotLedgerPath, { spendingLimitInr: 8.0, defaultReservationInr: 8.0 });
    try {
      const settled = g.settlePilotCall(sessionId, 1.45, 'SUPERVISED_REVIEW_COMPLETE');
      assert.equal(settled.consumedAttempts, 1);
      assert.equal(settled.committedInr, 1.45);
      assert.equal(settled.activeCalls, 0);
    } finally {
      g.close();
    }
  } finally {
    await closeGateway(gw);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4D.3: SIP failure matrix (no answer, busy, rejected, auth fail, TLS/SRTP 488, one-way audio)', async () => {
  const cases = [
    {
      name: 'NO_ANSWER (480 / USER_UNAVAILABLE)',
      trigger: (room, p) => {
        p.disconnectReason = 11;
        p.attributes['sip.hangupStatusCode'] = '480';
        room.emit('participantDisconnected', p);
      },
      expectedOutcome: 'NO_ANSWER',
      expectedFailure: 'CALLEE_NO_ANSWER',
    },
    {
      name: 'BUSY (486)',
      trigger: (room, p) => {
        p.attributes['sip.hangupStatusCode'] = '486';
        p.attributes['sip.callStatus'] = 'hangup';
        room.emit('participantAttributesChanged', { 'sip.callStatus': 'hangup' }, p);
      },
      expectedOutcome: 'BUSY',
      expectedFailure: 'CALLEE_BUSY',
    },
    {
      name: 'REJECTED (603 / USER_REJECTED) — never order cancellation',
      trigger: (room, p) => {
        p.disconnectReason = 12;
        p.attributes['sip.hangupStatusCode'] = '603';
        room.emit('participantDisconnected', p);
      },
      expectedOutcome: 'BUSY',
      expectedFailure: 'CALLEE_REJECTED_RINGING',
    },
    {
      name: 'SIP auth failure (401)',
      trigger: (room, p) => {
        p.attributes['sip.hangupStatusCode'] = '401';
        p.attributes['sip.callStatus'] = 'hangup';
        room.emit('participantAttributesChanged', { 'sip.callStatus': 'hangup' }, p);
      },
      expectedOutcome: 'CALL_FAILED',
      expectedFailure: 'PROVIDER_AUTH_FAILURE',
    },
    {
      name: 'TLS/SRTP negotiation failure (488)',
      trigger: (room, p) => {
        p.attributes['sip.hangupStatusCode'] = '488';
        p.attributes['sip.callStatus'] = 'hangup';
        room.emit('participantAttributesChanged', { 'sip.callStatus': 'hangup' }, p);
      },
      expectedOutcome: 'CALL_FAILED',
      expectedFailure: 'UNREACHABLE_DESTINATION',
    },
    {
      name: 'One-way audio (answered, no inbound RTP track)',
      trigger: (room, p) => {
        p.attributes['sip.callStatus'] = 'active';
        room.emit('participantAttributesChanged', { 'sip.callStatus': 'active' }, p);
      },
      expectedOutcome: 'CALL_FAILED',
      expectedFailure: 'ONE_WAY_AUDIO_NO_INBOUND_TRACK',
    },
  ];

  for (const tc of cases) {
    const attemptId = randomUUID();
    const roomName = `northstar-pilot-default-${attemptId}`;
    const providerCallId = `voice-default-${attemptId}`;
    const metadata = dispatchMetadata({
      merchantId: MERCHANT_ID,
      orderId: SYNTH_ORDER_ID,
      callSessionId: randomUUID(),
      callAttemptId: attemptId,
      lang: 'hi-IN',
      providerAccount: 'default',
      pilotSession: true,
      transport: 'SIP_PSTN',
      sipTrunkId: TRUNK_ID,
    }, roomName, providerCallId, WH_SECRET);

    const { room, participant } = createFakeSipRoom(roomName, providerCallId);
    const spokenOut = [];
    const voiceDeps = createFakeVoiceDeps({ spokenOut });
    const springState = { canonicalOrderStatus: 'CREATED', webhookCalls: [], contextChecks: [], outcomeProposals: [] };

    const entryPromise = runWorkerEntry({
      room,
      job: { metadata },
      async connect() {},
      async waitForParticipant() { return participant; },
      shutdown() {},
    }, {
      ...voiceDeps,
      env: createPilotEnv(),
      send: createSupervisedSpringMock(springState),
      sipRingingTimeoutMs: 500,
      sipMediaReadyTimeoutMs: 120,
      sipPostAnswerSettleMs: 10,
      deleteRoom: async () => {},
    });

    await new Promise(r => setTimeout(r, 25));
    tc.trigger(room, participant);
    const started = await entryPromise;
    const done = await started.completion;
    assert.equal(spokenOut.length, 0, `${tc.name}: AI must never greet when readiness fails`);
    assert.equal(done.outcome, tc.expectedOutcome, tc.name);
    assert.equal(started.sipReadiness.failureCode, tc.expectedFailure, tc.name);
    assert.notEqual(done.outcome, 'CANCELLATION_REQUESTED', `${tc.name}: must never cancel order`);
  }
});

test('Phase 4D.3: conversation safety edge cases (interruption, wrong ref, address change, conditional, opt-out)', async () => {
  async function startAnsweredPilot(lang = 'hi-IN') {
    const attemptId = randomUUID();
    const roomName = `northstar-pilot-default-${attemptId}`;
    const providerCallId = `voice-default-${attemptId}`;
    const metadata = dispatchMetadata({
      merchantId: MERCHANT_ID,
      orderId: SYNTH_ORDER_ID,
      callSessionId: randomUUID(),
      callAttemptId: attemptId,
      lang,
      providerAccount: 'default',
      pilotSession: true,
      transport: 'SIP_PSTN',
      sipTrunkId: TRUNK_ID,
    }, roomName, providerCallId, WH_SECRET);
    const tracks = new Map([['pub-1', { kind: 'AUDIO', source: 'MICROPHONE', subscribed: true, muted: false, track: {} }]]);
    const { room, participant } = createFakeSipRoom(roomName, providerCallId, { 'sip.callStatus': 'active' }, tracks);
    const spokenOut = [];
    const voiceDeps = createFakeVoiceDeps({ spokenOut });
    const springState = { canonicalOrderStatus: 'CREATED', webhookCalls: [], contextChecks: [], outcomeProposals: [] };
    const started = await runWorkerEntry({
      room,
      job: { metadata },
      async connect() {},
      async waitForParticipant() { return participant; },
      shutdown() {},
    }, {
      ...voiceDeps,
      env: createPilotEnv(),
      send: createSupervisedSpringMock(springState),
      sipPostAnswerSettleMs: 5,
      deleteRoom: async () => {},
    });
    const runTurn = async text => {
      try {
        await started.agent.onUserTurnCompleted({}, { textContent: text });
      } catch (err) {
        if (err?.constructor?.name !== 'StopResponse') throw err;
      }
    };
    return { started, runTurn, spokenOut, springState, voiceDeps };
  }

  // 1. Wrong order reference -> pre-verification context denied, zero order details leaked
  {
    const { started, runTurn, spokenOut, springState } = await startAnsweredPilot('en-IN');
    await runTurn('My name is Rohan Verma, order reference ORD-999999.');
    assert.equal(springState.contextChecks[0].verified, false);
    assert.doesNotMatch(spokenOut.at(-1).text, /1,?499|Kaveri Crafts|Kurta/i);
    await runTurn('Still wrong ref ORD-888888.');
    await runTurn('Wrong ref again ORD-777777.');
    const done = await started.completion;
    assert.notEqual(done.outcome, 'CONFIRMED');
  }

  // 2. Customer interruption during agent speech stops active playback cleanly + Opt-out
  {
    const { started, runTurn } = await startAnsweredPilot('en-IN');
    await runTurn('Rohan Verma PILOT-ORD-472951');
    const stopMs = await started.interruptActiveSpeech();
    assert.equal(stopMs === null || stopMs >= 0, true);
    await runTurn('Phone mat karna mujhe dobara.');
    const done = await started.completion;
    assert.equal(done.outcome, 'HUMAN_ESCALATION');
    assert.equal(done.result, 'REVIEW');
  }

  // 3. Address change combined with agreement -> NEVER CONFIRMED (may clarify or escalate to review)
  {
    const { started, runTurn, springState } = await startAnsweredPilot('hi-IN');
    await runTurn('Rohan Verma PILOT-ORD-472951');
    await runTurn('Haan bhej do lekin address badalna hai.');
    if (!['CLOSING', 'COMPLETED', 'TERMINATED'].includes(started.dialogue.snapshot().state)) {
      await started.dialogue.propose('ADDRESS_CHANGE_REQUESTED', {}, { recognitionSource: 'SYSTEM' });
    }
    const done = await started.completion;
    assert.notEqual(done.outcome, 'CONFIRMED');
    assert.equal(done.result, 'REVIEW');
    assert.equal(springState.canonicalOrderStatus, 'CREATED');
  }

  // 4. Conditional acceptance -> NEVER auto-confirmed
  {
    const { started, runTurn, springState } = await startAnsweredPilot('hi-IN');
    await runTurn('Rohan Verma PILOT-ORD-472951');
    await runTurn('Kal deliver karoge toh bhej dena.');
    if (!['CLOSING', 'COMPLETED', 'TERMINATED'].includes(started.dialogue.snapshot().state)) {
      assert.equal(started.dialogue.snapshot().finalAuthorizedOutcome, null);
      await started.dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
    }
    const done = await started.completion;
    assert.notEqual(done.outcome, 'CONFIRMED');
    assert.equal(springState.canonicalOrderStatus, 'CREATED');
  }
});

test('Phase 4D.3: worker crash / 503 ambiguous dial, gateway timeout, manual terminate, and emergency shutdown', async () => {
  // A. Ambiguous 503 after network dial start locks attempt 1/1 (zero automatic redials)
  for (const mode of ['CRASH_503', 'TIMEOUT']) {
    const tmp = mkdtempSync(join(tmpdir(), `ns-4d3-${mode}-`));
    const deletedRooms = [];
    const env = createPilotEnv();
    const gw = createGateway({
      mode: 'LIVE',
      secret: WH_SECRET,
      account: 'default',
      ledgerPath: join(tmp, 'd.sqlite'),
      pilotLedgerPath: join(tmp, 'p.sqlite'),
      env,
      strictTelephonyPolicy: true,
      provider: {
        async originate(_b, _r, _p, _d, hooks) {
          hooks?.onBeforeNetworkDial?.();
          if (mode === 'CRASH_503') throw new Error('Worker process crashed mid-dial');
          throw new Error('Gateway RPC timeout after 8000ms');
        },
        async present() { return false; },
        async terminate(rm) { deletedRooms.push(rm); return true; },
      },
    });
    try {
      await once(gw.listen(0, '127.0.0.1'), 'listening');
      const base = `http://127.0.0.1:${gw.address().port}`;
      const body1 = JSON.stringify({
        merchantId: MERCHANT_ID,
        orderId: SYNTH_ORDER_ID,
        callSessionId: randomUUID(),
        callAttemptId: randomUUID(),
        syntheticOrderRef: SYNTH_REF,
        phone: DEV_PHONE,
        lang: 'hi-IN',
      });
      const r1 = await fetch(`${base}/v1/dev/pstn-pilot/originate`, {
        method: 'POST',
        headers: signedHeaders('POST', '/v1/dev/pstn-pilot/originate', body1),
        body: body1,
      });
      assert.equal(r1.status, 503);
      const j1 = await r1.json();
      assert.equal(j1.error, 'AMBIGUOUS_PILOT_ORIGINATION');

      // Second attempt MUST be rejected (no automatic redial)
      const body2 = JSON.stringify({
        merchantId: MERCHANT_ID,
        orderId: SYNTH_ORDER_ID,
        callSessionId: randomUUID(),
        callAttemptId: randomUUID(),
        syntheticOrderRef: SYNTH_REF,
        phone: DEV_PHONE,
        lang: 'hi-IN',
      });
      const r2 = await fetch(`${base}/v1/dev/pstn-pilot/originate`, {
        method: 'POST',
        headers: signedHeaders('POST', '/v1/dev/pstn-pilot/originate', body2),
        body: body2,
      });
      assert.equal(r2.status, 403);
      assert.equal((await r2.json()).error, 'PILOT_MAX_ATTEMPTS_REACHED');

      // Manual terminate closes the room without tripping global emergency shutdown
      const termBody = JSON.stringify({
        sessionId: JSON.parse(body1).callSessionId,
        roomName: j1.roomName,
        reason: 'Operator ended ambiguous pilot call',
      });
      const termRes = await fetch(`${base}/v1/dev/pstn-pilot/terminate`, {
        method: 'POST',
        headers: signedHeaders('POST', '/v1/dev/pstn-pilot/terminate', termBody),
        body: termBody,
      });
      assert.equal(termRes.status, 200);
      const termJson = await termRes.json();
      assert.deepEqual(termJson.terminatedRooms, [j1.roomName]);
      assert.equal(termJson.pilotBudgetStatus.emergencyShutdown, false);
      assert.equal(termJson.redialsAllowed, 0);
      assert.deepEqual(deletedRooms, [j1.roomName]);
    } finally {
      await closeGateway(gw);
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  // B. Emergency shutdown kills active pilot room and locks pilot ledger permanently
  const tmp2 = mkdtempSync(join(tmpdir(), 'ns-4d3-estop-'));
  const killed = [];
  const gw2 = createGateway({
    mode: 'LIVE',
    secret: WH_SECRET,
    account: 'default',
    ledgerPath: join(tmp2, 'd.sqlite'),
    pilotLedgerPath: join(tmp2, 'p.sqlite'),
    env: createPilotEnv(),
    strictTelephonyPolicy: true,
    provider: {
      async originate(_b, _r, _p, _d, hooks) { hooks?.onBeforeNetworkDial?.(); },
      async present() { return true; },
      async terminate(rm) { killed.push(rm); return true; },
    },
  });
  try {
    await once(gw2.listen(0, '127.0.0.1'), 'listening');
    const base = `http://127.0.0.1:${gw2.address().port}`;
    const origBody = JSON.stringify({
      merchantId: MERCHANT_ID,
      orderId: SYNTH_ORDER_ID,
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      syntheticOrderRef: SYNTH_REF,
      phone: DEV_PHONE,
      lang: 'hi-IN',
    });
    const origRes = await fetch(`${base}/v1/dev/pstn-pilot/originate`, {
      method: 'POST',
      headers: signedHeaders('POST', '/v1/dev/pstn-pilot/originate', origBody),
      body: origBody,
    });
    assert.equal(origRes.status, 202);
    const { roomName } = await origRes.json();

    const stopBody = JSON.stringify({ reason: 'Supervised drill emergency stop' });
    const stopRes = await fetch(`${base}/v1/dev/pstn-pilot/emergency-stop`, {
      method: 'POST',
      headers: signedHeaders('POST', '/v1/dev/pstn-pilot/emergency-stop', stopBody),
      body: stopBody,
    });
    assert.equal(stopRes.status, 200);
    const stopJson = await stopRes.json();
    assert.equal(stopJson.pilotBudgetStatus.emergencyShutdown, true);
    assert.deepEqual(killed, [roomName]);
  } finally {
    await closeGateway(gw2);
    rmSync(tmp2, { recursive: true, force: true });
  }
});

test('Phase 4D.3: secure linked-worktree credential reference resolution preserves profile isolation', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d3-wt-'));
  try {
    const primary = join(tmp, 'primary-repo');
    const worktree = join(tmp, 'linked-wt');
    mkdirSync(join(primary, '.git', 'worktrees', 'linked-wt'), { recursive: true });
    mkdirSync(join(primary, 'voice-service'), { recursive: true });
    mkdirSync(join(primary, 'server', 'target', 'phase0'), { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(primary, '.git', 'worktrees', 'linked-wt')}\n`, 'utf8');
    writeFileSync(join(primary, 'voice-service', '.env'), 'SARVAM_API_KEY=synth_primary_sarvam_key_1234\n', 'utf8');
    writeFileSync(join(primary, 'server', '.env'), 'CALLING_WEBHOOK_SECRET=wh_primary_secret_min_32_bytes_length_01\n', 'utf8');
    writeFileSync(join(primary, 'server', 'target', 'phase0', 'voice-lab.env'), 'CALLING_EVIDENCE_SECRET=ev_primary_secret_min_32_bytes_length_02\n', 'utf8');

    const detected = resolvePrimaryCheckoutRoot(worktree);
    assert.equal(detected, primary);

    const resolved = resolveAuthorizedCredentialPaths({ baseEnv: {}, repoRoot: worktree });
    assert.equal(resolved.primaryCheckoutReferenceUsed, true);
    assert.equal(resolved.voiceEnvSource, 'PRIMARY_CHECKOUT_REFERENCE');
    assert.equal(resolved.serverEnvSource, 'PRIMARY_CHECKOUT_REFERENCE');
    assert.equal(resolved.voiceLabEnvSource, 'PRIMARY_CHECKOUT_REFERENCE');
    assert.equal(JSON.stringify(resolved).includes('synth_primary_sarvam_key_1234'), false);

    // Explicit opt-out disables primary checkout fallback
    const disabled = resolveAuthorizedCredentialPaths({
      baseEnv: { NORTHSTAR_DISABLE_WORKTREE_CREDENTIAL_FALLBACK: 'true' },
      repoRoot: worktree,
    });
    assert.equal(disabled.primaryCheckoutReferenceUsed, false);
    assert.equal(disabled.voiceEnvSource, 'MISSING');

    // Explicit env var wins over primary checkout reference
    const explicitFile = join(tmp, 'explicit.env');
    writeFileSync(explicitFile, 'SARVAM_API_KEY=synth_explicit_key_9999\n', 'utf8');
    const explicitRes = resolveAuthorizedCredentialPaths({
      baseEnv: { NORTHSTAR_VOICE_ENV_PATH: explicitFile },
      repoRoot: worktree,
    });
    assert.equal(explicitRes.voiceEnvSource, 'EXPLICIT_ENV');

    // Non-worktree checkout returns null safely
    assert.equal(resolvePrimaryCheckoutRoot(primary), null);

    // LOCAL_DEV profile remains locked to SANDBOX / DRY_RUN / TELEPHONY disabled
    const localSnap = buildIsolatedProfileEnv({
      profile: VoiceEnvironmentProfile.LOCAL_DEV,
      baseEnv: { NORTHSTAR_DISABLE_WORKTREE_CREDENTIAL_FALLBACK: 'true' },
      pilotEnvPath: join(tmp, 'nonexistent-pilot.env'),
    });
    assert.equal(localSnap.env.CALLING_PROVIDER, 'SANDBOX');
    assert.equal(localSnap.env.CALLING_DISPATCH_MODE, 'DRY_RUN');
    assert.equal(localSnap.env.CALLING_TELEPHONY_ENABLED, 'false');
    assert.equal(localSnap.env.CALLING_PSTN_PILOT_MODE, 'false');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
