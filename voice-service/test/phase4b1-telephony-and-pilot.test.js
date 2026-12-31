import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { analyzeFrozenHeldOutErrors, HeldOutErrorClass } from '../benchmarks/analyze-phase4a-heldout-errors.mjs';
import { validateVobizTrunkProvisioningEnv } from '../scripts/vobiz-livekit-trunk-setup.mjs';
import { dispatchMetadata } from '../profiles/northstar-cod-verify/agent.js';
import { inspectCredentialReadiness } from '../src/lib/env-loader.js';
import { synthesizeSpeechEnvelopePcm } from '../src/lib/providers.js';
import { signPayload } from '../src/lib/signature.js';
import {
  awaitSipSessionReadiness,
  classifySipDisconnectOrFailure,
  classifySipOriginationError,
  createSingleGreetingGate,
  detectParticipantTransport,
  hasSubscribedInboundAudio,
  isSipCallAnswered,
  isSipParticipant,
  isSipRingingOrDialing,
  normalizeDisconnectReason,
  SessionTransportKind,
} from '../src/lib/sip-lifecycle.js';
import { hasPlausibleSpokenRecipientIdentity } from '../src/lib/spoken-reference.js';
import {
  downsample24kTo8kPcm16,
  encodeAlawSample,
  decodeAlawSample,
  encodeMulawSample,
  decodeMulawSample,
  resample8kTelephonyFrameForStt,
  simulatePstnAudioConditions,
} from '../src/lib/telephony-audio.js';
import {
  createTelephonyConcurrencyTracker,
  detectSipDeploymentTopology,
  inspectTelephonyReadiness,
  isValidTrunkId,
  normalizeCallerId,
  openPstnPilotGuard,
  parseProvisionedCallerIds,
  resolveOutboundTelephonyPlan,
  SipDeploymentTopology,
  TelephonyPolicyError,
  TelephonyProviderId,
} from '../src/lib/telephony-config.js';
import {
  computePilotTelephonyCostScenarios,
  computeTelephonyCallCostAccounting,
  createTelephonyRateCard,
} from '../src/lib/usage-cost.js';
import { runWorkerEntry } from '../src/livekit-worker.js';
import { createGateway, liveKitProvider } from '../src/server.js';

const SECRET = 'wh_phase4b1_telephony_test_secret_min_32_bytes_1';
const EV_SECRET = 'ev_phase4b1_telephony_test_secret_min_32_bytes_2';

test('Vobiz trunk selection, Indian E.164 validation, caller-ID anti-spoofing, concurrency caps, and provisioning helper', () => {
  assert.equal(normalizeCallerId('+91 80-4567-8900'), '+918045678900');
  assert.equal(normalizeCallerId('919876543210'), '+919876543210');
  assert.equal(normalizeCallerId(''), null);
  assert.equal(normalizeCallerId('invalid-caller'), null);
  assert.equal(isValidTrunkId('ST_vobizIndiaProd01'), true);
  assert.equal(isValidTrunkId('ST_xxxx_placeholder'), false);
  assert.equal(isValidTrunkId(''), false);

  assert.equal(detectSipDeploymentTopology({ LIVEKIT_URL: 'ws://127.0.0.1:7880' }), SipDeploymentTopology.LOCAL_LOOPBACK_NO_SIP_DAEMON);
  assert.equal(detectSipDeploymentTopology({ LIVEKIT_URL: 'wss://northstar.india.rtc.livekit.cloud' }), SipDeploymentTopology.LIVEKIT_CLOUD_INDIA_SIP);
  assert.equal(detectSipDeploymentTopology({ LIVEKIT_URL: 'ws://10.0.0.5:7880', LIVEKIT_SIP_REDIS_URL: 'redis://127.0.0.1:6379' }), SipDeploymentTopology.SELF_HOSTED_LIVEKIT_SIP_REDIS);

  const validEnv = {
    CALLING_TELEPHONY_ENABLED: 'true',
    CALLING_EMERGENCY_SHUTDOWN: 'false',
    CALLING_PROVIDER_ACCOUNT: 'default',
    CALLING_TELEPHONY_PROVIDER: 'VOBIZ',
    LIVEKIT_URL: 'wss://northstar.india.rtc.livekit.cloud',
    LIVEKIT_SIP_TRUNK_ID_VOBIZ: 'ST_vobizIndia01',
    LIVEKIT_SIP_TRUNK_ID_TWILIO: 'ST_twilioIntl02',
    CALLING_SIP_CALLER_ID: '+918045678900',
    CALLING_PROVISIONED_CALLER_IDS: '+918045678900,+918045678901',
    CALLING_SIP_RINGING_TIMEOUT_SEC: '22',
    CALLING_SIP_MAX_DURATION_SEC: '90',
    CALLING_SIP_KRISP_ENABLED: 'true',
  };

  assert.deepEqual(parseProvisionedCallerIds(validEnv), ['+918045678900', '+918045678901']);
  const readiness = inspectTelephonyReadiness(validEnv);
  assert.equal(readiness.readyForAuthorizedOutboundCall, true);
  assert.equal(readiness.preferredProvider, TelephonyProviderId.VOBIZ);
  assert.equal(readiness.missingPrerequisites.length, 0);

  const plan = resolveOutboundTelephonyPlan(
    { providerAccount: 'default', phone: '9876543210' },
    validEnv,
  );
  assert.equal(plan.providerId, TelephonyProviderId.VOBIZ);
  assert.equal(plan.sipTrunkId, 'ST_vobizIndia01');
  assert.equal(plan.fromNumber, '+918045678900');
  assert.equal(plan.destinationPhone, '+919876543210');
  assert.equal(plan.destinationCountry, 'in');
  assert.equal(plan.playDialtone, false);
  assert.equal(plan.krispEnabled, true);
  assert.equal(plan.ringingTimeoutSeconds, 22);
  assert.equal(plan.maxCallDurationSeconds, 90);

  // Explicit Twilio preference or international routing when enabled
  const twilioPlan = resolveOutboundTelephonyPlan(
    { providerAccount: 'default', phone: '+14155552671', callerId: '+918045678901' },
    { ...validEnv, CALLING_ALLOW_INTERNATIONAL_SIP: 'true' },
  );
  assert.equal(twilioPlan.providerId, TelephonyProviderId.TWILIO);
  assert.equal(twilioPlan.sipTrunkId, 'ST_twilioIntl02');
  assert.equal(twilioPlan.fromNumber, '+918045678901');

  // Caller-ID spoofing MUST be rejected
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+919876543210', callerId: '+919999999999' }, validEnv),
    err => err instanceof TelephonyPolicyError && err.code === 'UNAUTHORIZED_CALLER_ID',
  );
  // International destination rejected by default
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+14155552671' }, validEnv),
    err => err instanceof TelephonyPolicyError && err.code === 'DISALLOWED_DESTINATION_COUNTRY',
  );
  // Invalid Indian landline/prefix rejected
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+915123456789' }, validEnv),
    err => err instanceof TelephonyPolicyError && err.code === 'INVALID_DESTINATION_NUMBER',
  );
  // Emergency shutdown halts dialing immediately
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+919876543210' }, { ...validEnv, CALLING_EMERGENCY_SHUTDOWN: 'true' }),
    err => err instanceof TelephonyPolicyError && err.code === 'TELEPHONY_EMERGENCY_SHUTDOWN' && err.httpStatus === 423,
  );
  // Telephony disabled by default
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+919876543210' }, { ...validEnv, CALLING_TELEPHONY_ENABLED: 'false' }),
    err => err instanceof TelephonyPolicyError && err.code === 'TELEPHONY_DISABLED',
  );
  // Missing trunk rejected
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+919876543210' }, { ...validEnv, LIVEKIT_SIP_TRUNK_ID_VOBIZ: '' }),
    err => err instanceof TelephonyPolicyError && err.code === 'MISSING_SIP_TRUNK',
  );

  // Concurrency tracker enforces global and per-merchant caps idempotently
  const tracker = createTelephonyConcurrencyTracker({ maxConcurrentCalls: 2, maxConcurrentPerMerchant: 1 });
  assert.equal(tracker.acquire('att-1', 'merch-A').acquired, true);
  assert.equal(tracker.acquire('att-1', 'merch-A').idempotent, true);
  assert.throws(
    () => tracker.acquire('att-2', 'merch-A'),
    err => err.code === 'MERCHANT_CONCURRENCY_LIMIT_REACHED' && err.httpStatus === 429,
  );
  assert.equal(tracker.acquire('att-3', 'merch-B').acquired, true);
  assert.throws(
    () => tracker.acquire('att-4', 'merch-C'),
    err => err.code === 'MAX_CONCURRENT_CALLS_REACHED' && err.httpStatus === 429,
  );
  tracker.release('att-1');
  assert.equal(tracker.snapshot().activeGlobal, 1);

  // Dry-run trunk provisioning helper & secret-free credential readiness
  const trunkEnvCheck = validateVobizTrunkProvisioningEnv({
    LIVEKIT_URL: 'wss://northstar.india.rtc.livekit.cloud',
    LIVEKIT_API_KEY: 'APInorthstar',
    LIVEKIT_API_SECRET: 'secret_min_32_characters_for_livekit_prod',
    VOBIZ_SIP_DOMAIN: 'northstar.sip.vobiz.ai',
    VOBIZ_SIP_USERNAME: 'ns_sip_user',
    VOBIZ_SIP_PASSWORD: 'super_secret_vobiz_password',
    CALLING_SIP_CALLER_ID: '+918045678900',
  });
  assert.equal(trunkEnvCheck.ready, true);
  assert.equal(JSON.stringify(trunkEnvCheck).includes('super_secret_vobiz_password'), false);

  const credCheck = inspectCredentialReadiness({
    ...validEnv,
    LIVEKIT_API_KEY: 'APInorthstar',
    LIVEKIT_API_SECRET: 'secret_min_32_characters_for_livekit_prod',
    SARVAM_API_KEY: 'svk_real_looking_test_token',
    CALLING_WEBHOOK_SECRET: SECRET,
    CALLING_EVIDENCE_SECRET: EV_SECRET,
  });
  assert.equal(JSON.stringify(credCheck).includes('svk_real_looking_test_token'), false);
  assert.ok(credCheck.variables.some(v => v.name === 'CALLING_SIP_CALLER_ID' && v.valid));
});

test('transport-aware session readiness separates Browser CLIENT_AUDIO_READY from SIP answer + media readiness and suppresses early media', async () => {
  const gate = createSingleGreetingGate();
  assert.equal(gate.claim(), true);
  assert.equal(gate.claim(), false);
  assert.equal(gate.isClaimed(), true);

  const labCtx = { roomName: 'voice-lab-12345678', providerCallId: 'lab-caller-1', labSession: true };
  const sipParticipant = {
    identity: 'voice-default-111',
    kind: 3,
    attributes: { 'sip.callStatus': 'dialing', 'sip.trunkID': 'ST_vobizIndia01' },
    trackPublications: new Map(),
  };
  assert.equal(isSipParticipant(sipParticipant), true);
  assert.equal(isSipRingingOrDialing(sipParticipant), true);
  assert.equal(isSipCallAnswered(sipParticipant), false);
  assert.equal(detectParticipantTransport(labCtx, { name: 'voice-lab-12345678' }, {}), SessionTransportKind.BROWSER_VOICE_LAB);
  assert.equal(detectParticipantTransport({ roomName: 'northstar-cod-1', providerCallId: 'voice-default-111' }, { name: 'northstar-cod-1' }, sipParticipant), SessionTransportKind.SIP_PSTN);
  assert.equal(detectParticipantTransport({ roomName: 'webrtc-room' }, { name: 'webrtc-room' }, { kind: 0 }), SessionTransportKind.DIRECT_WEBRTC);
  assert.equal(detectParticipantTransport({}, {}, {}, { isHarness: true }), SessionTransportKind.OFFLINE_HARNESS);

  // Full SIP worker lifecycle: dialing -> early media caller-tune (suppressed!) -> active + audio track -> greeting -> verified -> confirmed -> closing -> cleanup
  const room = new EventEmitter();
  room.name = 'northstar-cod-default-sip1';
  room.remoteParticipants = new Map([['voice-default-sip1', sipParticipant]]);

  const ctx = {
    merchantId: randomUUID(),
    orderId: randomUUID(),
    callSessionId: randomUUID(),
    callAttemptId: randomUUID(),
    lang: 'en-IN',
    providerAccount: 'default',
    transport: 'SIP_PSTN',
    sipTrunkId: 'ST_vobizIndia01',
  };

  const spoken = [];
  const deliveredProposals = [];
  let sessionStarted = false;
  let roomDeleted = false;

  const voice = {
    StopResponse: class StopResponse extends Error {},
    Agent: class {
      constructor({ tools }) { this.tools = tools; }
      async llmNode() { return ReadableStream.from([]); }
    },
  };
  const fakeSession = Object.assign(new EventEmitter(), {
    async start({ agent }) { this.agent = agent; sessionStarted = true; },
    say(text, opts = {}) {
      opts.onFirstAudioFrame?.();
      spoken.push(text);
      return { interrupted: false, waitForPlayout: async () => {} };
    },
    async close() {},
  });

  sipParticipant.identity = 'voice-default-sip1';
  const jobCtx = {
    room,
    proc: { userData: { vad: {} } },
    job: { metadata: dispatchMetadata(ctx, room.name, 'voice-default-sip1', SECRET) },
    connect: async () => {},
    waitForParticipant: async () => sipParticipant,
  };

  const workerPromise = runWorkerEntry(jobCtx, {
    env: {
      CALLING_WEBHOOK_SECRET: SECRET,
      CALLING_EVIDENCE_SECRET: EV_SECRET,
      CALLING_PROVIDER_ACCOUNT: 'default',
      VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
      CALLING_FAST_PATH_ENABLED: 'true',
      CALLING_LLM_ENABLED: 'false',
    },
    voice,
    tool: def => def,
    sipRingingTimeoutMs: 2000,
    sipMediaReadyTimeoutMs: 1000,
    sipPostAnswerSettleMs: 15,
    sessionDeadlineMs: 1500,
    deleteRoom: async () => { roomDeleted = true; },
    // Exercise REAL `session` hook WITHOUT `deps.createSession` shortcut so `SIP_PSTN` transport runs!
    plugins: {},
    readiness: {
      mode: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
      providerProfile: 'SARVAM_ONLY',
      simulatedProviders: true,
      liveBillable: false,
      llmEnabled: false,
      sttModelKey: 'fake:deterministic',
      llmModelKey: 'none:disabled',
      ttsModelKey: 'fake:deterministic',
      selectedModels: {},
    },
    send: async (url, { body }) => {
      const parsed = JSON.parse(body);
      if (String(url).endsWith('/webhooks/context')) {
        return Response.json({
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
        });
      }
      deliveredProposals.push(parsed);
      return Response.json({
        success: true,
        data: {
          eventId: parsed.eventId,
          decision: 'AUTHORIZED',
          reason: parsed.outcome === 'CONFIRMED' ? 'EXPLICIT_CONFIRMATION' : 'TELEPHONY_RESULT',
          applied: parsed.outcome === 'CONFIRMED',
          reviewRequired: false,
          idempotentReplay: false,
        },
      });
    },
    // Inject lightweight AgentSession constructor via voiceMod
    ...{
      voice: {
        ...voice,
        AgentSession: class {
          constructor() { return fakeSession; }
        },
      },
    },
  });

  // Wait briefly while still `dialing`: agent MUST NOT have spoken a single word, and early media must be suppressed!
  await new Promise(r => setTimeout(r, 40));
  assert.equal(sessionStarted, true);
  assert.equal(spoken.length, 0, 'Agent must NEVER speak while SIP callStatus is dialing/ringing');

  // Emit carrier early media while still ringing -> must NOT trigger greeting or STT turn
  room.emit('trackPublished', { kind: 1 }, { kind: 1 }, sipParticipant);
  await fakeSession.agent?.onUserTurnCompleted({}, { textContent: 'The subscriber you have dialed is speaking to someone else' });
  assert.equal(spoken.length, 0, 'Carrier early media caller-tune must be suppressed before answer');

  // Now simulate callee answering + RTP audio track subscribed!
  sipParticipant.attributes['sip.callStatus'] = 'active';
  sipParticipant.trackPublications.set('audio-1', { kind: 1, subscribed: true, muted: false, track: {} });
  assert.equal(hasSubscribedInboundAudio(sipParticipant), true);
  room.emit('participantAttributesChanged', { 'sip.callStatus': 'active' }, sipParticipant);
  room.emit('trackSubscribed', { kind: 1 }, sipParticipant.trackPublications.get('audio-1'), sipParticipant);
  // Duplicate attribute event must NOT cause duplicate greeting
  room.emit('participantAttributesChanged', { 'sip.callStatus': 'active' }, sipParticipant);

  const started = await workerPromise;
  assert.equal(started.transportKind, SessionTransportKind.SIP_PSTN);
  assert.equal(started.sipReadiness.ready, true);
  assert.equal(started.sipReadiness.earlyMediaSuppressed, true);
  assert.equal(spoken.length, 1, 'Exactly one greeting must play after SIP answer + media readiness');

  // Complete full COD verification conversation over the answered SIP session
  async function sendTurn(text) {
    try {
      await started.agent.onUserTurnCompleted({}, { textContent: text });
    } catch (err) {
      if (!(err instanceof voice.StopResponse)) throw err;
    }
  }
  await sendTurn('My name is Rohan Verma and order number ORD-472951');
  await sendTurn('Yes please confirm my order.');
  const done = await started.completion;
  assert.equal(done.result, 'APPLIED');
  assert.equal(done.outcome, 'CONFIRMED');
  assert.equal(deliveredProposals.length, 1);
  assert.equal(roomDeleted, true);
  assert.ok(done.usage.telephonySeconds > 0, `expected telephonySeconds > 0, got ${done.usage.telephonySeconds}`);
  assert.ok(done.usage.cost.breakdownInr.telephonyInr > 0, `expected telephonyInr > 0, got ${done.usage.cost.breakdownInr.telephonyInr}`);
});

test('all 16 SIP failure & disconnect scenarios classify safely without ever cancelling canonical orders', async () => {
  assert.equal(normalizeDisconnectReason(12), 'USER_REJECTED');
  assert.equal(normalizeDisconnectReason('11'), 'USER_UNAVAILABLE');

  const matrix = [
    // [input, expectedOutcome, expectedFailureCode]
    [{ disconnectReason: 12, wasAnswered: false }, 'BUSY', 'CALLEE_REJECTED_RINGING'],
    [{ sipStatusCode: 486, wasAnswered: false }, 'BUSY', 'CALLEE_BUSY'],
    [{ sipStatusCode: 603, wasAnswered: false }, 'BUSY', 'CALLEE_REJECTED_RINGING'],
    [{ disconnectReason: 11, wasAnswered: false }, 'NO_ANSWER', 'CALLEE_NO_ANSWER'],
    [{ disconnectReason: 14, wasAnswered: false }, 'NO_ANSWER', 'CALLEE_NO_ANSWER'],
    [{ sipStatusCode: 480, wasAnswered: false }, 'NO_ANSWER', 'CALLEE_NO_ANSWER'],
    [{ sipStatusCode: 404, wasAnswered: false }, 'INVALID_NUMBER', 'SIP_INVALID_OR_UNALLOCATED_NUMBER'],
    [{ sipStatusCode: 484, wasAnswered: false }, 'INVALID_NUMBER', 'SIP_INVALID_OR_UNALLOCATED_NUMBER'],
    [{ sipStatusCode: 401, wasAnswered: false }, 'CALL_FAILED', 'PROVIDER_AUTH_FAILURE'],
    [{ sipStatusCode: 402, wasAnswered: false }, 'CALL_FAILED', 'INSUFFICIENT_PROVIDER_BALANCE'],
    [{ disconnectReason: 13, wasAnswered: false }, 'CALL_FAILED', 'TRUNK_UNAVAILABLE'],
    [{ sipStatusCode: 503, wasAnswered: false }, 'CALL_FAILED', 'TRUNK_UNAVAILABLE'],
    [{ disconnectReason: 7, wasAnswered: false }, 'CALL_FAILED', 'UNREACHABLE_DESTINATION'],
    [{ disconnectReason: 9, wasAnswered: false }, 'CALL_FAILED', 'NETWORK_INTERRUPTION'],
    [{ disconnectReason: 15, wasAnswered: true }, 'CALL_FAILED', 'ONE_WAY_AUDIO_OR_MEDIA_FAILURE'],
    [{ disconnectReason: 1, wasAnswered: true, hadCustomerSpeech: false }, 'UNCERTAIN', 'SILENT_OR_EARLY_HANGUP_AFTER_ANSWER'],
    [{ disconnectReason: 1, wasAnswered: true, hadCustomerSpeech: true }, 'UNCERTAIN', 'CALLER_DISCONNECTED_MID_CONVERSATION'],
  ];

  for (const [input, expectedOutcome, expectedCode] of matrix) {
    const classified = classifySipDisconnectOrFailure(input);
    assert.equal(classified.outcome, expectedOutcome, `Mismatch for ${JSON.stringify(input)}`);
    assert.equal(classified.failureCode, expectedCode);
    assert.notEqual(classified.outcome, 'CANCELLATION_REQUESTED');
    assert.notEqual(classified.outcome, 'REJECTED');
  }

  // Origination error classification: policy error pre-network vs network timeout ambiguous
  const preDial = classifySipOriginationError(
    new TelephonyPolicyError('MISSING_SIP_TRUNK', 'missing', 422),
    { networkAttempted: false },
  );
  assert.equal(preDial.category, 'DEFINITE_PRE_DIAL_REJECTION');
  const ambig = classifySipOriginationError(new Error('504 Gateway Timeout'), { networkAttempted: true });
  assert.equal(ambig.category, 'AMBIGUOUS_ORIGINATION');
  assert.equal(ambig.httpStatus, 503);

  // One-way audio detection (answered SIP call with zero inbound audio track within mediaReadyTimeoutMs)
  const oneWayRoom = new EventEmitter();
  const oneWayParticipant = {
    identity: 'voice-default-oneway',
    kind: 3,
    attributes: { 'sip.callStatus': 'active' },
    trackPublications: new Map(),
  };
  oneWayRoom.remoteParticipants = new Map([['voice-default-oneway', oneWayParticipant]]);
  const oneWayRes = await awaitSipSessionReadiness({
    room: oneWayRoom,
    ctx: { providerCallId: 'voice-default-oneway' },
    participant: oneWayParticipant,
    mediaReadyTimeoutMs: 45,
    postAnswerSettleMs: 0,
  });
  assert.equal(oneWayRes.ready, false);
  assert.equal(oneWayRes.outcome, 'CALL_FAILED');
  assert.equal(oneWayRes.failureCode, 'ONE_WAY_AUDIO_NO_INBOUND_TRACK');

  // Ringing timeout -> NO_ANSWER without ever speaking
  const ringRoom = new EventEmitter();
  const ringingP = {
    identity: 'voice-default-ringtimeout',
    kind: 3,
    attributes: { 'sip.callStatus': 'dialing' },
    trackPublications: new Map(),
  };
  ringRoom.remoteParticipants = new Map([['voice-default-ringtimeout', ringingP]]);
  const ringRes = await awaitSipSessionReadiness({
    room: ringRoom,
    ctx: { providerCallId: 'voice-default-ringtimeout' },
    participant: ringingP,
    ringingTimeoutMs: 55,
  });
  assert.equal(ringRes.ready, false);
  assert.equal(ringRes.outcome, 'NO_ANSWER');
});

test('Controlled PSTN Pilot gateway blocks general dispatch, enforces 1-destination allowlist, 1 attempt, 0 redials, and emergency stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ns-phase4b1-pilot-'));
  let sipDialCount = 0;
  let capturedSipOpts = null;

  const fakeSdk = async () => ({
    AgentDispatchClient: class {
      async createDispatch() { return { id: 'disp-pilot-1' }; }
    },
    SipClient: class {
      async createSipParticipant(trunkId, phone, roomName, opts) {
        sipDialCount++;
        capturedSipOpts = { trunkId, phone, roomName, opts };
        return { sipParticipantId: 'sp-1' };
      }
    },
    RoomServiceClient: class {
      async deleteRoom() {}
      async getParticipant(room, id) { return { identity: id, attributes: { 'sip.callID': 'sc-1' } }; }
    },
  });

  const pilotEnv = {
    NODE_ENV: 'development',
    CALLING_TELEPHONY_ENABLED: 'true',
    CALLING_PSTN_PILOT_MODE: 'true',
    CALLING_PROVIDER_ACCOUNT: 'default',
    CALLING_TELEPHONY_PROVIDER: 'VOBIZ',
    LIVEKIT_URL: 'wss://northstar.india.rtc.livekit.cloud',
    LIVEKIT_API_KEY: 'APInorthstar',
    LIVEKIT_API_SECRET: 'secret_min_32_characters_for_livekit_prod',
    LIVEKIT_SIP_TRUNK_ID_VOBIZ: 'ST_vobizPilot01',
    CALLING_SIP_CALLER_ID: '+918045678900',
    CALLING_PROVISIONED_CALLER_IDS: '+918045678900',
    CALLING_PILOT_ALLOWLIST_E164: '+919876500001',
    CALLING_PILOT_BUDGET_LIMIT_INR: '5.00',
    CALLING_PILOT_RESERVATION_INR: '3.50',
  };

  const gw = createGateway({
    mode: 'LIVE',
    secret: SECRET,
    account: 'default',
    ledgerPath: join(dir, 'dispatch.sqlite'),
    pilotLedgerPath: join(dir, 'pilot.sqlite'),
    env: pilotEnv,
    provider: liveKitProvider(SECRET, pilotEnv, fakeSdk, { strictTelephonyPolicy: true }),
    strictTelephonyPolicy: true,
  }).listen(0, '127.0.0.1');
  await once(gw, 'listening');
  const baseUrl = `http://127.0.0.1:${gw.address().port}`;

  async function signedPilot(method, pathname, bodyObj = null) {
    const raw = bodyObj ? JSON.stringify(bodyObj) : '';
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signPayload(SECRET, ts, `${method}:${pathname}:${raw}`);
    const res = await fetch(baseUrl + pathname, {
      method,
      ...(raw ? { body: raw } : {}),
      headers: {
        'Content-Type': 'application/json',
        'X-Northstar-Timestamp': ts,
        'X-Northstar-Signature': sig,
      },
    });
    return { status: res.status, body: await res.json() };
  }

  try {
    // 1. General merchant `/v1/calls/dispatch` MUST be blocked while pilot mode is active!
    const attemptId = randomUUID();
    const generalRaw = JSON.stringify({
      operation: 'DISPATCH',
      providerAccount: 'default',
      dispatchMode: 'LIVE',
      attemptNumber: 1,
      merchantId: randomUUID(),
      callSessionId: randomUUID(),
      orderId: randomUUID(),
      callAttemptId: attemptId,
      idempotencyKey: `dispatch:${attemptId}`,
      phone: '+919876500001',
      lang: 'hi-IN',
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const genRes = await fetch(`${baseUrl}/v1/calls/dispatch`, {
      method: 'POST',
      body: generalRaw,
      headers: {
        'Content-Type': 'application/json',
        'X-Northstar-Timestamp': ts,
        'X-Northstar-Signature': signPayload(SECRET, ts, generalRaw),
      },
    });
    assert.equal(genRes.status, 403);
    assert.equal((await genRes.json()).error, 'PILOT_MODE_BLOCKS_GENERAL_DISPATCH');
    assert.equal(sipDialCount, 0);

    // 2. Non-allowlisted phone rejected
    const badPhone = await signedPilot('POST', '/v1/dev/pstn-pilot/originate', {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      syntheticOrderRef: 'PILOT-ORD-472951',
      phone: '+919876599999',
      lang: 'hi-IN',
    });
    assert.equal(badPhone.status, 403);
    assert.equal(badPhone.body.error, 'PILOT_DESTINATION_NOT_ALLOWLISTED');
    assert.equal(sipDialCount, 0);

    // 3. Single allowlisted consenting phone succeeds ONCE with verified Vobiz trunk & caller ID
    const okPilot = await signedPilot('POST', '/v1/dev/pstn-pilot/originate', {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      syntheticOrderRef: 'PILOT-ORD-472951',
      phone: '+919876500001',
      lang: 'hi-IN',
    });
    assert.equal(okPilot.status, 202);
    assert.equal(sipDialCount, 1);
    assert.equal(capturedSipOpts.trunkId, 'ST_vobizPilot01');
    assert.equal(capturedSipOpts.opts.fromNumber, '+918045678900');
    assert.equal(capturedSipOpts.opts.playDialtone, false);
    assert.equal(capturedSipOpts.opts.maxCallDuration, 90);

    // 4. Second pilot call attempt is strictly blocked (1 attempt max, 0 automatic redials)
    const secondTry = await signedPilot('POST', '/v1/dev/pstn-pilot/originate', {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      syntheticOrderRef: 'PILOT-ORD-472951',
      phone: '+919876500001',
      lang: 'hi-IN',
    });
    assert.equal(secondTry.status, 403);
    assert.equal(sipDialCount, 1);

    // 5. Emergency stop halts immediately
    const stopRes = await signedPilot('POST', '/v1/dev/pstn-pilot/emergency-stop', { reason: 'Test halt' });
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.body.pilotBudgetStatus.emergencyShutdown, true);
  } finally {
    await new Promise(r => gw.close(r));
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows SQLite WAL handle */ }
  }
});

test('8 kHz narrowband G.711 PCMU/PCMA codecs, 24kHz<->8kHz<->16kHz resampling, and PSTN channel impairments', () => {
  // Codec sample round-trip accuracy
  for (const sample of [-28000, -4200, -120, 0, 120, 4200, 28000]) {
    const ulaw = decodeMulawSample(encodeMulawSample(sample));
    const alaw = decodeAlawSample(encodeAlawSample(sample));
    assert.ok(Math.abs(ulaw - sample) <= Math.max(32, Math.abs(sample) * 0.05));
    assert.ok(Math.abs(alaw - sample) <= Math.max(32, Math.abs(sample) * 0.05));
  }

  // Synthesize 24 kHz Bulbul v4 TTS envelope -> downsample to 8 kHz PSTN -> PCMU & PCMA -> upsample 16 kHz Sarvam STT
  const tts24k = synthesizeSpeechEnvelopePcm('Namaste Rohan Verma ORD-472951', 24000, 600);
  const pstn8k = downsample24kTo8kPcm16(tts24k);
  assert.equal(pstn8k.length, Math.floor(tts24k.length / 3));

  const pcmuClean = simulatePstnAudioConditions(pstn8k, { codec: 'PCMU', applyBandpass: false });
  const pcmaClean = simulatePstnAudioConditions(pstn8k, { codec: 'PCMA', applyBandpass: false });
  assert.equal(pcmuClean.simulationModality, 'LOCAL_SYNTHETIC_8KHZ_PSTN_SIMULATION');
  assert.ok(pcmuClean.metrics.codecSnrDb > 32, `Expected PCMU SNR > 32 dB, got ${pcmuClean.metrics.codecSnrDb}`);
  assert.ok(pcmaClean.metrics.codecSnrDb > 32, `Expected PCMA SNR > 32 dB, got ${pcmaClean.metrics.codecSnrDb}`);

  // Low-volume speech (-18 dB, gain=0.12) MUST remain above Sarvam 0.0005 RMS dead-air floor!
  const quietSpeech = simulatePstnAudioConditions(pstn8k, { codec: 'PCMA', gain: 0.12, leadingSilenceMs: 250 });
  assert.equal(quietSpeech.metrics.aboveSarvamDeadAirFloor, true);
  assert.equal(quietSpeech.metrics.leadingSilenceSamples, 2000);

  // Clipping (both positive >32767 and negative <-32768), traffic noise, hybrid echo, 10% packet loss + 40 ms jitter, plus LINEAR16 path
  const impaired = simulatePstnAudioConditions(pstn8k, {
    codec: 'PCMU',
    gain: 8.5,
    trafficNoiseRms: 0.015,
    echoSourcePcm8k: pstn8k,
    echoGain: 0.1,
    packetLossRate: 0.1,
    maxJitterMs: 40,
  });
  const linearClean = simulatePstnAudioConditions(pstn8k, { codec: 'LINEAR16', applyBandpass: false });
  assert.equal(linearClean.metrics.codecSnrDb, 99);
  assert.ok(impaired.metrics.clippedSamples > 0);
  assert.ok(impaired.metrics.droppedRtpPackets > 0);
  assert.ok(impaired.metrics.maxObservedJitterMs > 0);

  // Resample impaired 8 kHz PSTN audio to 16 kHz mono for SarvamStreamingSTT
  const sttFrame16k = resample8kTelephonyFrameForStt(impaired.pcm8k, 16000);
  assert.equal(sttFrame16k.sampleRate, 16000);
  assert.equal(sttFrame16k.channels, 1);
  assert.equal(sttFrame16k.samplesPerChannel, impaired.pcm8k.length * 2);

  // Hinglish / Hindi spoken order reference verification over telephone transcripts
  assert.equal(
    hasPlausibleSpokenRecipientIdentity('Mera naam Rohan Verma hai aur order number o r d char saat do nau paanch ek hai'),
    true,
  );
});

test('configurable telephony rate cards, GST & pulse cost accounting, and frozen Phase 4A 36-case held-out audit', () => {
  const scenarios = computePilotTelephonyCostScenarios();
  assert.equal(scenarios.unansweredOrBusy20sRing.answered, false);
  assert.equal(scenarios.unansweredOrBusy20sRing.breakdownExclTaxInr.sipTalkInr, 0);
  assert.equal(scenarios.routine35sPilotVobizSelfHosted1sPulse.provenance.stt, 'VERIFIED_SARVAM_PAYG_PUBLISHED');
  assert.equal(scenarios.routine35sPilotVobizSelfHosted1sPulse.provenance.sipRate, 'ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONSOLE');
  assert.ok(
    scenarios.routine35sPilotVobizSelfHosted60sPulse.subtotalExclTaxInr >
    scenarios.routine35sPilotVobizSelfHosted1sPulse.subtotalExclTaxInr,
  );
  assert.ok(scenarios.worstCase90sPilotCapLiveKitCloudVobiz.subtotalExclTaxInr < 5.0);
  assert.ok(scenarios.worstCase90sPilotCapLiveKitCloudVobiz.totalInclTaxInr < 5.5);

  const customCard = createTelephonyRateCard({
    providerId: 'CUSTOM_SIP',
    callSetupFeeInr: 0.10,
    sipRatePerMinuteInr: 0.50,
    billingPulseSeconds: 15,
    taxRatePct: 18,
  });
  const acc = computeTelephonyCallCostAccounting({ ringingSeconds: 8, connectedSeconds: 20 }, customCard);
  assert.equal(acc.durations.billedConnectedSeconds, 30);
  assert.equal(acc.provenance.sipRate, 'CONFIGURED_CONTRACT_RATE');
  assert.ok(acc.costPerSuccessfulVerificationInr.inclTaxInr > acc.totalInclTaxInr);

  // Verify frozen Phase 4A held-out benchmark integrity & 36-miss taxonomy
  const audit = analyzeFrozenHeldOutErrors();
  assert.equal(audit.frozenArtifacts.totalHeldOutScenarios, 183);
  assert.equal(audit.totalMisses, 36);
  assert.equal(audit.falseConfirmations.length, 0);
  assert.equal(audit.falseCancellations.length, 1);
  assert.equal(audit.missedOptOuts.length, 2);
  assert.equal(audit.safeDegradationCount, 35);
  assert.ok(audit.errorClassCounts[HeldOutErrorClass.SAFE_CLARIFICATION] >= 25);
  assert.equal(audit.contextualModelJustification.requiredForInitialControlledPilot, false);
});

test('all edge branches across telephony-config, pstn-pilot-guard, and sip-lifecycle readiness transitions behave deterministically', async () => {
  // 1. telephony-config edge branches
  assert.throws(() => resolveOutboundTelephonyPlan(null, {}), err => err.code === 'INVALID_TELEPHONY_REQUEST');
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'wrong', phone: '+919876543210' }, {
      CALLING_TELEPHONY_ENABLED: 'true',
      CALLING_PROVIDER_ACCOUNT: 'default',
    }),
    err => err.code === 'PROVIDER_ACCOUNT_MISMATCH',
  );
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', pilotSession: true, phone: '+919876543210' }, {
      CALLING_TELEPHONY_ENABLED: 'true',
      CALLING_PROVIDER_ACCOUNT: 'default',
      CALLING_PSTN_PILOT_MODE: 'false',
    }),
    err => err.code === 'PILOT_MODE_DISABLED',
  );
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+919876543210' }, {
      CALLING_TELEPHONY_ENABLED: 'true',
      CALLING_PROVIDER_ACCOUNT: 'default',
      CALLING_PSTN_PILOT_MODE: 'true',
    }),
    err => err.code === 'PILOT_MODE_BLOCKS_GENERAL_DISPATCH',
  );
  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', pilotSession: true, phone: '+919876543210' }, {
      CALLING_TELEPHONY_ENABLED: 'true',
      CALLING_PROVIDER_ACCOUNT: 'default',
      CALLING_PSTN_PILOT_MODE: 'true',
      CALLING_PILOT_ALLOWLIST_E164: '+919876543210,+919876543211',
    }),
    err => err.code === 'PILOT_ALLOWLIST_INVALID',
  );
  assert.throws(
    () => resolveOutboundTelephonyPlan({
      providerAccount: 'default',
      pilotSession: true,
      phone: '+919876543210',
      syntheticOrderRef: 'ORD-REAL-123',
    }, {
      CALLING_TELEPHONY_ENABLED: 'true',
      CALLING_PROVIDER_ACCOUNT: 'default',
      CALLING_PSTN_PILOT_MODE: 'true',
      CALLING_PILOT_ALLOWLIST_E164: '+919876543210',
    }),
    err => err.code === 'PILOT_REQUIRES_SYNTHETIC_ORDER',
  );

  // Generic SIP trunk & Twilio Indian trunk preference & missing international trunk
  const genPlan = resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+919876543210' }, {
    CALLING_TELEPHONY_ENABLED: 'true',
    CALLING_PROVIDER_ACCOUNT: 'default',
    LIVEKIT_SIP_TRUNK_ID: 'trunk_generic01',
    CALLING_SIP_CALLER_ID: '+918045678900',
  });
  assert.equal(genPlan.providerId, TelephonyProviderId.GENERIC_SIP);

  const twIndPlan = resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+919876543210' }, {
    CALLING_TELEPHONY_ENABLED: 'true',
    CALLING_PROVIDER_ACCOUNT: 'default',
    CALLING_TELEPHONY_PROVIDER: 'TWILIO',
    LIVEKIT_SIP_TRUNK_ID_TWILIO: 'ST_twilioIn01',
    CALLING_SIP_CALLER_ID: '+918045678900',
  });
  assert.equal(twIndPlan.providerId, TelephonyProviderId.TWILIO);

  assert.throws(
    () => resolveOutboundTelephonyPlan({ providerAccount: 'default', phone: '+14155552671' }, {
      CALLING_TELEPHONY_ENABLED: 'true',
      CALLING_PROVIDER_ACCOUNT: 'default',
      CALLING_ALLOW_INTERNATIONAL_SIP: 'true',
      CALLING_SIP_CALLER_ID: '+918045678900',
    }),
    err => err.code === 'MISSING_SIP_TRUNK',
  );

  const rMissing = inspectTelephonyReadiness({
    CALLING_PSTN_PILOT_MODE: 'true',
    CALLING_TELEPHONY_PROVIDER: 'UNKNOWN_PROV',
  });
  assert.equal(rMissing.readyForAuthorizedOutboundCall, false);
  assert.ok(rMissing.missingPrerequisites.length >= 3);

  const ct = createTelephonyConcurrencyTracker();
  assert.throws(() => ct.acquire(''), err => err.code === 'INVALID_ATTEMPT_ID');

  // 2. openPstnPilotGuard full lifecycle
  const pDir = mkdtempSync(join(tmpdir(), 'ns-pguard-'));
  let pg = null;
  try {
    pg = openPstnPilotGuard(join(pDir, 'pg.sqlite'), {
      maxAuthorizedAttempts: 2,
      maxConcurrentCalls: 1,
      spendingLimitInr: 6.0,
      defaultReservationInr: 4.0,
    });
    const r1 = pg.reservePilotCall({ sessionId: 's1', destinationE164: '+919876543210', syntheticOrderRef: 'PILOT-ORD-1' });
    assert.equal(r1.allowed, true);
    assert.equal(pg.reservePilotCall({ sessionId: 's1', destinationE164: '+919876543210', syntheticOrderRef: 'PILOT-ORD-1' }).code, 'DUPLICATE_PILOT_SESSION_NO_REDIAL');
    assert.equal(pg.reservePilotCall({ sessionId: 's2', destinationE164: '+919876543210', syntheticOrderRef: 'PILOT-ORD-1' }).code, 'PILOT_BUDGET_LIMIT_EXCEEDED');
    assert.equal(pg.releaseIfPreDial('s1', 'DRY_RUN'), true);
    assert.equal(pg.releaseIfPreDial('missing'), false);

    const r2 = pg.reservePilotCall({ sessionId: 's2', destinationE164: '+919876543210', syntheticOrderRef: 'PILOT-ORD-1', reservationInr: 2.0 });
    assert.equal(r2.allowed, true);
    assert.equal(pg.reservePilotCall({ sessionId: 's3', destinationE164: '+919876543210', syntheticOrderRef: 'PILOT-ORD-1', reservationInr: 1.0 }).code, 'PILOT_CONCURRENT_CALL_ACTIVE');
    pg.markDialInitiated('s2');
    assert.equal(pg.releaseIfPreDial('s2'), false);
    pg.settlePilotCall('s2', 1.25, null);
    assert.equal(pg.listAttempts().length, 2);
    pg.triggerEmergencyShutdown('stop');
    assert.equal(pg.reservePilotCall({ sessionId: 's4', destinationE164: '+919876543210', syntheticOrderRef: 'PILOT-ORD-1', reservationInr: 1.0 }).code, 'PILOT_EMERGENCY_SHUTDOWN');
  } finally {
    try { pg?.close(); } catch { /* ignore */ }
    try { rmSync(pDir, { recursive: true, force: true }); } catch { /* Windows SQLite WAL handle */ }
  }

  // 3. sip-lifecycle edge branches
  assert.equal(normalizeDisconnectReason('CUSTOM_REASON'), 'CUSTOM_REASON');
  assert.equal(normalizeDisconnectReason(null), 'UNKNOWN_REASON');
  assert.equal(isSipParticipant({ attributes: { 'sip.callID': 'cid-1' } }), true);
  assert.equal(isSipParticipant({ attributes: { 'sip.trunkID': 'ST_1' } }), true);
  assert.equal(isSipParticipant({ attributes: { 'sip.phoneNumber': '+919876543210' } }), true);
  assert.equal(isSipParticipant({ attributes: { unrelated: 'x' } }), false);
  assert.equal(isSipParticipant(null), false);
  assert.equal(classifySipOriginationError(new Error('network drop'), { networkAttempted: true }).code, 'SIP_ORIGINATION_UNCERTAIN');

  // Pre-existing early media at join + unrelated participant events ignored + delayed audio trackSubscribed after answer
  const delayedMediaRoom = new EventEmitter();
  const delayedMediaP = {
    identity: 'p-delayed',
    kind: 3,
    attributes: { 'sip.callStatus': 'ringing' },
    trackPublications: [{ kind: 1, subscribed: true, muted: false, track: {} }],
  };
  delayedMediaRoom.remoteParticipants = new Map([['p-delayed', delayedMediaP]]);
  setImmediate(() => {
    delayedMediaRoom.emit('participantAttributesChanged', {}, { identity: 'other-p', attributes: { 'sip.callStatus': 'hangup' } });
    delayedMediaRoom.emit('trackSubscribed', { kind: 1 }, {}, { identity: 'other-p' });
    delayedMediaRoom.emit('participantDisconnected', { identity: 'other-p' });
    delayedMediaP.trackPublications = []; // clear early-media track before answer to exercise post-answer trackSubscribed wait
    delayedMediaP.attributes['sip.callStatus'] = 'active';
    delayedMediaRoom.emit('participantAttributesChanged', { 'sip.callStatus': 'active' }, delayedMediaP);
    setTimeout(() => {
      delayedMediaRoom.emit('trackSubscribed', { kind: 2 }, {}, delayedMediaP); // video track ignored
      delayedMediaRoom.emit('trackSubscribed', { kind: 'audio' }, {}, { identity: 'other-p' }); // other participant ignored
      delayedMediaRoom.emit('participantDisconnected', { identity: 'other-p' }); // other participant ignored
      delayedMediaP.trackPublications = [{ kind: 'audio', subscribed: true, muted: false, track: {} }];
      delayedMediaRoom.emit('trackSubscribed', { kind: 'audio' }, {}, delayedMediaP);
    }, 10);
  });
  const delayedRes = await awaitSipSessionReadiness({
    room: delayedMediaRoom,
    ctx: { providerCallId: 'p-delayed' },
    participant: delayedMediaP,
    postAnswerSettleMs: 0,
  });
  assert.equal(delayedRes.ready, true);
  assert.equal(delayedRes.earlyMediaSuppressed, true);
  assert.equal(delayedRes.mediaEstablished, true);
  assert.equal(hasSubscribedInboundAudio(null), false);
  assert.equal(hasSubscribedInboundAudio({ trackPublications: [{ kind: 'audio', subscribed: true, muted: false, track: {} }] }), true);
  assert.equal(hasSubscribedInboundAudio({ trackPublications: { a: { source: 'MICROPHONE', subscribed: true, muted: false, track: {} } } }), true);
  assert.equal(classifySipDisconnectOrFailure({ disconnectReason: 0, wasAnswered: false }).outcome, 'NO_ANSWER');

  // Identity mismatch & trunk binding mismatch
  const badIdRes = await awaitSipSessionReadiness({
    room: new EventEmitter(),
    ctx: { providerCallId: 'expected-id' },
    participant: { identity: 'wrong-id', kind: 3, attributes: {} },
  });
  assert.equal(badIdRes.failureCode, 'SIP_PARTICIPANT_IDENTITY_MISMATCH');

  const badTrunkRes = await awaitSipSessionReadiness({
    room: new EventEmitter(),
    ctx: { providerCallId: 'p1' },
    participant: { identity: 'p1', kind: 3, attributes: { 'sip.trunkID': 'ST_other' } },
    expectedTrunkId: 'ST_expected',
  });
  assert.equal(badTrunkRes.failureCode, 'SIP_TRUNK_BINDING_MISMATCH');

  // Pre-answer participantDisconnected (USER_REJECTED -> BUSY)
  const discRoom = new EventEmitter();
  const discP = { identity: 'p-disc', kind: 3, disconnectReason: 12, attributes: { 'sip.callStatus': 'dialing' } };
  setImmediate(() => discRoom.emit('participantDisconnected', discP));
  const preDiscRes = await awaitSipSessionReadiness({ room: discRoom, ctx: { providerCallId: 'p-disc' }, participant: discP });
  assert.equal(preDiscRes.outcome, 'BUSY');

  // Pre-answer attribute change to `hangup` with SIP 486
  const hangRoom = new EventEmitter();
  const hangP = { identity: 'p-hang', kind: 3, attributes: { 'sip.callStatus': 'dialing', 'sip.hangupStatusCode': '486' } };
  setImmediate(() => {
    hangP.attributes['sip.callStatus'] = 'hangup';
    hangRoom.emit('participantAttributesChanged', { 'sip.callStatus': 'hangup' }, hangP);
  });
  const preHangRes = await awaitSipSessionReadiness({ room: hangRoom, ctx: { providerCallId: 'p-hang' }, participant: hangP });
  assert.equal(preHangRes.outcome, 'BUSY');

  // Post-answer disconnect while awaiting media track -> UNCERTAIN
  const postDiscRoom = new EventEmitter();
  const postDiscP = { identity: 'p-post', kind: 3, disconnectReason: 1, attributes: { 'sip.callStatus': 'active' }, trackPublications: [] };
  setImmediate(() => postDiscRoom.emit('participantDisconnected', postDiscP));
  const postDiscRes = await awaitSipSessionReadiness({ room: postDiscRoom, ctx: { providerCallId: 'p-post' }, participant: postDiscP });
  assert.equal(postDiscRes.outcome, 'UNCERTAIN');

  // Post-answer hangup during postAnswerSettleMs -> UNCERTAIN
  const settleHangRoom = new EventEmitter();
  const settleHangP = {
    identity: 'p-settle',
    kind: 3,
    attributes: { 'sip.callStatus': 'active' },
    trackPublications: [{ kind: 1, subscribed: true, muted: false, track: {} }],
  };
  setTimeout(() => { settleHangP.attributes['sip.callStatus'] = 'hangup'; }, 10);
  const settleHangRes = await awaitSipSessionReadiness({
    room: settleHangRoom,
    ctx: { providerCallId: 'p-settle' },
    participant: settleHangP,
    postAnswerSettleMs: 35,
  });
  assert.equal(settleHangRes.outcome, 'UNCERTAIN');
});
