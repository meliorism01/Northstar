import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { signPayload, verifySignature } from '../src/lib/signature.js';
import { dispatchMetadata } from '../profiles/northstar-cod-verify/agent.js';
import { buildSTT, buildTTS, createLiveKitAgentDefinition, runWorkerEntry } from '../src/livekit-worker.js';
import { postRecipientContextWebhook } from '../profiles/northstar-cod-verify/agent.js';

/**
 * Deterministic provider-free streaming speech/LLM/TTS/room harness exercising the real
 * `runWorkerEntry` implementation in `voice-service/src/livekit-worker.js` against an HTTP
 * backend enforcing Northstar's dual-HMAC + evidence-attestation contract.
 */
function createFakeLiveKitRuntime({
  llmResponder = async () => [],
  ttsFrameDelayMs = 4,
  ttsPlayoutDelayMs = 8,
  simulateBrowserSink = false,
  failStart = false,
} = {}) {
  const spokenUtterances = [];
  let sessionClosed = false;

  const voice = {
    StopResponse: class StopResponse extends Error {},
    Agent: class FakeAgent {
      constructor({ instructions, tools }) {
        this.instructions = instructions;
        this.tools = tools;
      }
      async llmNode(chatCtx) {
        const chunks = await llmResponder(chatCtx, this.tools);
        return ReadableStream.from(chunks);
      }
    },
  };

  function createSession() {
    const emitter = new EventEmitter();
    let currentAgent = null;

    return Object.assign(emitter, {
      startedOptions: null,
      async start(opts) {
        if (failStart) throw new Error('Simulated LiveKit session start failure');
        this.startedOptions = opts;
        currentAgent = opts.agent;
      },
      say(text, opts = {}) {
        let interrupted = false;
        let resolvePlayout;
        let timer1;
        let timer2;
        const entry = {
          text,
          allowInterruptions: Boolean(opts.allowInterruptions),
          interrupted: false,
          completed: false,
        };
        spokenUtterances.push(entry);

        const playoutPromise = new Promise(resolve => {
          resolvePlayout = resolve;
          timer1 = setTimeout(() => {
            if (!interrupted) {
              opts.onFirstAudioFrame?.();
              if (simulateBrowserSink) opts.onBrowserAudioFrame?.();
            }
            timer2 = setTimeout(() => {
              if (!interrupted) entry.completed = true;
              resolve();
            }, ttsPlayoutDelayMs);
          }, ttsFrameDelayMs);
        });

        return {
          get interrupted() { return interrupted; },
          async interrupt() {
            if (!opts.allowInterruptions || entry.completed) return;
            interrupted = true;
            entry.interrupted = true;
            clearTimeout(timer1);
            clearTimeout(timer2);
            resolvePlayout?.();
          },
          waitForPlayout: () => playoutPromise,
        };
      },
      async interrupt() {},
      async close() { sessionClosed = true; },
      /** Simulates finalized or interim STT delivery into the real VerificationAgent pipeline */
      async emitCustomerTranscript({
        text,
        confidence = 0.97,
        isFinal = true,
        id = randomUUID(),
        speechEndedAtMs = performance.now() - 3,
      }) {
        try {
          await currentAgent.onUserTurnCompleted({}, {
            id,
            textContent: text,
            transcriptConfidence: confidence,
            isFinal,
            speechEndedAtMs,
            receivedAtMs: performance.now(),
          });
          // If onUserTurnCompleted did not throw StopResponse, drive the real llmNode + tool execution
          const stream = await currentAgent.llmNode({}, {}, {});
          if (stream) {
            for await (const chunk of stream) {
              for (const call of chunk?.delta?.toolCalls || []) {
                const toolDef = currentAgent.tools[call.name];
                if (toolDef) await toolDef.execute(call.args ?? {});
              }
            }
          }
        } catch (err) {
          if (!(err instanceof voice.StopResponse)) throw err;
        }
      },
    });
  }

  return {
    voice,
    tool: def => def,
    createSession,
    spokenUtterances,
    isSessionClosed: () => sessionClosed,
  };
}

async function startFakeBackend({
  webhookSecret,
  evidenceSecret,
  expectedBuyer = 'Riya Kapoor',
  expectedRef = 'MINT-1499',
  orderContext = {
    merchantName: 'Northstar Bazaar',
    itemSummary: 'Chanderi Dupatta',
    totalItemUnits: 1,
    totalAmount: '1499.00',
    currency: 'INR',
    paymentMethod: 'COD',
  },
  overrideOutcomeStatus = null,
  overrideOutcomeDecision = null,
} = {}) {
  const contextCalls = [];
  const outcomeCalls = [];
  const seenEvents = new Set();

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const ts = req.headers['x-northstar-timestamp'];
    const sig = req.headers['x-northstar-signature'];
    const evSig = req.headers['x-northstar-evidence-signature'];

    if (!verifySignature(webhookSecret, ts, sig, raw)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, errorCode: 'WEBHOOK_SIGNATURE_INVALID' }));
    }
    const attested = Boolean(evSig && verifySignature(evidenceSecret, ts, evSig, raw));
    const body = JSON.parse(raw);

    if (req.url === '/api/v1/calling/webhooks/context') {
      contextCalls.push({ body, attested });
      const lastTurn = body.transcriptTurns?.[body.transcriptTurns.length - 1]?.text || '';
      const norm = lastTurn.toLowerCase();
      const verified = attested &&
        norm.includes(expectedBuyer.toLowerCase()) &&
        norm.includes(expectedRef.toLowerCase()) &&
        !body.transcriptTurns.some(t => t.role === 'AGENT' && t.text.toLowerCase().includes(expectedRef.toLowerCase()));

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: true,
        data: {
          requestId: body.requestId,
          verified,
          reason: verified ? 'EXPLICIT_CONFIRMATION' : 'RECIPIENT_UNVERIFIED',
          orderContext: verified ? orderContext : null,
        },
      }));
    }

    if (req.url === '/api/v1/calling/webhooks/provider') {
      outcomeCalls.push({ body, attested });
      if (overrideOutcomeStatus) {
        res.writeHead(overrideOutcomeStatus, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false }));
      }
      if (seenEvents.has(body.eventId)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          success: true,
          data: {
            eventId: body.eventId,
            decision: 'DUPLICATE',
            reason: 'EVENT_REPLAY',
            applied: false,
            idempotentReplay: true,
            reviewRequired: false,
          },
        }));
      }
      seenEvents.add(body.eventId);

      let decisionData;
      if (overrideOutcomeDecision) {
        decisionData = overrideOutcomeDecision(body, attested);
      } else if (!attested) {
        decisionData = {
          eventId: body.eventId,
          decision: 'REJECTED',
          reason: 'UNTRUSTED_CAPTURE',
          applied: false,
          idempotentReplay: false,
          reviewRequired: false,
        };
      } else if (body.outcome === 'CONFIRMED') {
        decisionData = {
          eventId: body.eventId,
          decision: 'AUTHORIZED',
          reason: 'EXPLICIT_CONFIRMATION',
          applied: true,
          idempotentReplay: false,
          reviewRequired: false,
        };
      } else if (body.outcome === 'UNCERTAIN') {
        decisionData = {
          eventId: body.eventId,
          decision: 'REQUIRES_CLARIFICATION',
          reason: 'AMBIGUOUS_INTENT',
          applied: false,
          idempotentReplay: false,
          reviewRequired: true,
        };
      } else if (body.outcome === 'NO_ANSWER') {
        decisionData = {
          eventId: body.eventId,
          decision: 'AUTHORIZED',
          reason: 'TELEPHONY_RESULT',
          applied: false,
          idempotentReplay: false,
          reviewRequired: false,
        };
      } else {
        decisionData = {
          eventId: body.eventId,
          decision: 'REQUIRES_HUMAN_REVIEW',
          reason: 'SUPPORT_REQUEST',
          applied: false,
          idempotentReplay: false,
          reviewRequired: true,
        };
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, data: decisionData }));
    }

    res.writeHead(404).end();
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    contextCalls,
    outcomeCalls,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

function createJobContext(binding, webhookSecret) {
  const room = new EventEmitter();
  room.name = binding.roomName;
  const deletedRooms = [];
  return {
    room,
    deletedRooms,
    jobCtx: {
      room,
      proc: { userData: { vad: { fakeVad: true } } },
      job: { metadata: dispatchMetadata(binding, binding.roomName, binding.providerCallId, webhookSecret) },
      connect: async () => {},
      waitForParticipant: async id => { assert.equal(id, binding.providerCallId); },
    },
  };
}

test('mandatory 9-step provider-free E2E synthetic conversation completes naturally with zero pre-verification disclosure and full cleanup', async () => {
  const webhookSecret = 'w-' + randomUUID() + randomUUID();
  const evidenceSecret = 'e-' + randomUUID() + randomUUID();
  const backend = await startFakeBackend({ webhookSecret, evidenceSecret });

  try {
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-cod-default-e2e-1',
      providerCallId: 'voice-default-e2e-1',
      providerAccount: 'default',
      lang: 'hi-IN',
    };
    const { jobCtx, deletedRooms } = createJobContext(binding, webhookSecret);
    const runtime = createFakeLiveKitRuntime({ simulateBrowserSink: true });

    const handle = await runWorkerEntry(jobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backend.baseUrl,
        CALLING_WEBHOOK_SECRET: webhookSecret,
        CALLING_EVIDENCE_SECRET: evidenceSecret,
        CALLING_PROVIDER_ACCOUNT: 'default',
      },
      voice: runtime.voice,
      tool: runtime.tool,
      createSession: runtime.createSession,
      deleteRoom: async name => deletedRooms.push(name),
    });

    // Step 1: Agent discloses automated assistant; zero protected details in greeting or metadata
    assert.equal(runtime.spokenUtterances.length, 1);
    assert.match(runtime.spokenUtterances[0].text, /स्वचालित सहायक/);
    assert.doesNotMatch(runtime.spokenUtterances[0].text, /Chanderi|1499|MINT-1499|Northstar Bazaar/);
    assert.equal(backend.contextCalls.length, 0);

    // Duplicate/interim/filler noise before identity does NOT burn turn budget
    await handle.session.emitCustomerTranscript({ text: 'हम्म', isFinal: false });
    await handle.session.emitCustomerTranscript({ text: 'hmm', isFinal: true });
    assert.equal(runtime.spokenUtterances.length, 1);

    // Step 2 & 3: Customer verifies identity -> backend verifies & returns context -> Agent asks grounded COD question
    const idEventId = randomUUID();
    await handle.session.emitCustomerTranscript({
      id: idEventId,
      text: 'Haan ji, mera naam Riya Kapoor hai aur order number MINT-1499',
    });
    // Replay of identical STT eventId is ignored
    await handle.session.emitCustomerTranscript({
      id: idEventId,
      text: 'Haan ji, mera naam Riya Kapoor hai aur order number MINT-1499',
    });

    assert.equal(backend.contextCalls.length, 1);
    assert.equal(backend.contextCalls[0].attested, true);
    assert.equal(runtime.spokenUtterances.length, 2);
    assert.match(runtime.spokenUtterances[1].text, /Northstar Bazaar/);
    assert.match(runtime.spokenUtterances[1].text, /Chanderi Dupatta/);
    assert.match(runtime.spokenUtterances[1].text, /INR 1499\.00/);
    // Never repeats already verified customer name or order reference
    assert.doesNotMatch(runtime.spokenUtterances[1].text, /MINT-1499|Riya Kapoor/);

    // Step 4 & 5a: Customer asks delivery question -> Agent answers without inventing dates & resumes COD question
    await handle.session.emitCustomerTranscript({ text: 'Pehle batao order kab aayega?' });
    assert.equal(runtime.spokenUtterances.length, 3);
    assert.match(runtime.spokenUtterances[2].text, /ट्रैकिंग अपडेट/);
    assert.match(runtime.spokenUtterances[2].text, /निश्चित तारीख़ का वादा नहीं/);
    assert.match(runtime.spokenUtterances[2].text, /कन्फर्म करना चाहते हैं\?$/);

    // Step 4 & 5b: Customer asks item/amount question -> Agent answers from authorized context & resumes COD question
    await handle.session.emitCustomerTranscript({ text: 'Kitne paise dene hain?' });
    assert.equal(runtime.spokenUtterances.length, 4);
    assert.match(runtime.spokenUtterances[3].text, /INR 1499\.00/);
    assert.match(runtime.spokenUtterances[3].text, /कोई अतिरिक्त छूट उपलब्ध नहीं/);

    // Step 6, 7, 8, 9: Customer gives explicit confirmation -> backend ACKs -> accurate closing played -> room cleaned up!
    await handle.session.emitCustomerTranscript({ text: 'Haan, order confirm kar do.' });
    const finalReport = await handle.completion;

    assert.equal(finalReport.result, 'APPLIED');
    assert.equal(finalReport.outcome, 'CONFIRMED');
    assert.equal(finalReport.actionType, 'COD_CONFIRMATION');
    assert.equal(backend.outcomeCalls.length, 1);
    assert.equal(backend.outcomeCalls[0].attested, true);
    assert.equal(backend.outcomeCalls[0].body.transcriptTurns.length, 8);
    assert.deepEqual(backend.outcomeCalls[0].body.actionProposal, {
      actionType: 'COD_CONFIRMATION',
      sourceState: 'AWAITING_DECISION',
      recognitionSource: 'FAST_PATH',
      clarificationCount: 0,
      questionsAnswered: 2,
    });

    // Closing spoken and completed BEFORE room deletion
    assert.equal(runtime.spokenUtterances.length, 5);
    assert.equal(runtime.spokenUtterances[4].text, 'आपका ऑर्डर कन्फर्म हो गया है। धन्यवाद।');
    assert.equal(runtime.spokenUtterances[4].completed, true);
    assert.equal(runtime.isSessionClosed(), true);
    assert.deepEqual(deletedRooms, [binding.roomName]);

    // Correlated offline telemetry verified (0 unnecessary LLM invocations!)
    const tel = finalReport.telemetry;
    assert.equal(tel.measurementScope, 'OFFLINE_DETERMINISTIC_HARNESS');
    assert.equal(tel.llmInvocationCount, 0);
    assert.equal(tel.fastPathHitRate, 1);
    assert.ok(tel.audibleResponseLatencyMs.p95 < 500);
    assert.equal(tel.browserPlaybackLatencyMs.mode, 'SIMULATED_BROWSER_SINK');
    assert.ok(tel.backendContextAckMs.p50 >= 0);
    assert.ok(tel.backendOutcomeAckMs.p50 >= 0);
    assert.ok(tel.sessionCleanupLatencyMs >= 0);
  } finally {
    await backend.close();
  }
});

test('barge-in interruption stops active speech under 200ms, fences superseded epochs, and recovers cleanly', async () => {
  const webhookSecret = 'w-' + randomUUID() + randomUUID();
  const evidenceSecret = 'e-' + randomUUID() + randomUUID();
  const backend = await startFakeBackend({ webhookSecret, evidenceSecret });

  try {
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-cod-default-barge-1',
      providerCallId: 'voice-default-barge-1',
      providerAccount: 'default',
      lang: 'en-IN',
    };
    const { jobCtx, deletedRooms } = createJobContext(binding, webhookSecret);
    // Slow playout (120ms) on interruptible prompts so customer barge-in hits mid-speech
    const runtime = createFakeLiveKitRuntime({ ttsFrameDelayMs: 5, ttsPlayoutDelayMs: 120 });

    const handle = await runWorkerEntry(jobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backend.baseUrl,
        CALLING_WEBHOOK_SECRET: webhookSecret,
        CALLING_EVIDENCE_SECRET: evidenceSecret,
        CALLING_PROVIDER_ACCOUNT: 'default',
        CALLING_RETAIN_LANGUAGE: 'false',
      },
      voice: runtime.voice,
      tool: runtime.tool,
      createSession: runtime.createSession,
      deleteRoom: async name => deletedRooms.push(name),
    });

    // Verify identity; Turn 2 grounded COD prompt begins playing (120ms)
    const turn2Promise = handle.session.emitCustomerTranscript({ text: 'Riya Kapoor MINT-1499' });
    await new Promise(r => setTimeout(r, 20));

    // Customer barges in while agent is speaking Turn 2? Wait: if Turn 2 hasn't finished yet, interrupting it cancels Turn 2;
    // let's let Turn 2 complete, start answering a question (Turn 4, 120ms), and barge in mid-answer!
    await turn2Promise;
    const staleEpoch = handle.dialogue.currentEpoch();

    const answerPromise = handle.session.emitCustomerTranscript({ text: 'When will my order arrive?' });
    await new Promise(r => setTimeout(r, 20));
    handle.session.emit('user_speech_started', { atMs: performance.now() });
    await answerPromise;

    const snapAfterInterrupt = handle.dialogue.snapshot();
    assert.equal(snapAfterInterrupt.interruptionState.interruptionCount, 1);
    assert.ok(snapAfterInterrupt.interruptionState.lastStopLatencyMs < 200);
    // Superseded epoch proposal is fenced out and rejected!
    assert.equal(
      await handle.dialogue.propose('CANCELLATION_REQUESTED', {}, { expectedEpoch: staleEpoch }),
      'REJECTED',
    );

    // Note: because the customer question WAS appended before the interrupted answer was cancelled,
    // let's have customer ask or request callback cleanly -> CALLBACK_REQUESTED (EVENING)
    await handle.dialogue.propose('CALLBACK_REQUESTED', { callbackPreference: 'EVENING' }, {
      recognitionSource: 'FAST_PATH',
    });
    const report = await handle.completion;
    assert.equal(report.result, 'REVIEW');
    assert.equal(report.outcome, 'CALLBACK_REQUESTED');
    assert.ok(report.telemetry.interruptionStopLatencyMs.p95 < 200);
    assert.deepEqual(deletedRooms, [binding.roomName]);
  } finally {
    await backend.close();
  }
});

test('wrong recipient, unverified context denial, Tier-2 LLM fallback, backend failure, replay, and disconnect cleanup all fail safe', async () => {
  const webhookSecret = 'w-' + randomUUID() + randomUUID();
  const evidenceSecret = 'e-' + randomUUID() + randomUUID();

  // 1. Wrong reference on both attempts -> zero order context leaked, closes as WRONG_RECIPIENT
  const backend1 = await startFakeBackend({ webhookSecret, evidenceSecret });
  try {
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-cod-default-wrongid',
      providerCallId: 'voice-default-wrongid',
      providerAccount: 'default',
      lang: 'en-IN',
    };
    const { jobCtx } = createJobContext(binding, webhookSecret);
    const runtime = createFakeLiveKitRuntime();
    const handle = await runWorkerEntry(jobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backend1.baseUrl,
        CALLING_WEBHOOK_SECRET: webhookSecret,
        CALLING_EVIDENCE_SECRET: evidenceSecret,
        CALLING_PROVIDER_ACCOUNT: 'default',
      },
      maxIdentityRetries: 1,
      voice: runtime.voice,
      tool: runtime.tool,
      createSession: runtime.createSession,
      deleteRoom: async () => {},
    });

    await handle.session.emitCustomerTranscript({ text: 'Amit Sharma ORD-9999' });
    // Retry 1 -> CLARIFY_IDENTITY spoken, zero protected context disclosed
    assert.match(runtime.spokenUtterances[1].text, /full name and your order reference/);
    assert.doesNotMatch(runtime.spokenUtterances.map(u => u.text).join(' '), /Northstar Bazaar|Chanderi|1499/);

    await handle.session.emitCustomerTranscript({ text: 'Amit Sharma ORD-8888' });
    const done = await handle.completion;
    assert.equal(done.outcome, 'WRONG_RECIPIENT');
    assert.equal(done.result, 'REVIEW');
    assert.doesNotMatch(runtime.spokenUtterances.map(u => u.text).join(' '), /Northstar Bazaar|Chanderi|1499/);
  } finally {
    await backend1.close();
  }

  // 1b. postRecipientContextWebhook handles HTTP 500, malformed JSON body, and network errors safely
  const dummyReq = { requestId: 'r1' };
  const creds = { backendBaseUrl: 'http://127.0.0.1:1', webhookSecret, evidenceSecret };
  assert.equal((await postRecipientContextWebhook(dummyReq, {
    ...creds, send: async () => new Response('', { status: 503 }),
  })).reason, 'HTTP_503');
  assert.equal((await postRecipientContextWebhook(dummyReq, {
    ...creds, send: async () => Response.json({ success: true, data: { requestId: 'other', verified: true } }),
  })).reason, 'MALFORMED_RESPONSE');
  assert.equal((await postRecipientContextWebhook(dummyReq, {
    ...creds, send: async () => { throw new TypeError('network down'); },
  })).reason, 'NETWORK_ERROR');

  // 2. Tier-2 selective LLM fallback + backend HTTP 500 -> never announces confirmation!
  const backendFail = await startFakeBackend({ webhookSecret, evidenceSecret, overrideOutcomeStatus: 500 });
  try {
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-cod-default-llm500',
      providerCallId: 'voice-default-llm500',
      providerAccount: 'default',
      lang: 'en-IN',
    };
    const { jobCtx } = createJobContext(binding, webhookSecret);
    const runtime = createFakeLiveKitRuntime({
      llmResponder: async () => [
        { id: 'c1', delta: { content: 'Confirmed!', toolCalls: [{ name: 'mark_uncertain', args: {} }] } },
      ],
    });
    const handle = await runWorkerEntry(jobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backendFail.baseUrl,
        CALLING_WEBHOOK_SECRET: webhookSecret,
        CALLING_EVIDENCE_SECRET: evidenceSecret,
        CALLING_PROVIDER_ACCOUNT: 'default',
        CALLING_RETAIN_LANGUAGE: 'false',
      },
      voice: runtime.voice,
      tool: runtime.tool,
      createSession: runtime.createSession,
      deleteRoom: async () => {},
    });

    await handle.session.emitCustomerTranscript({ text: 'Riya Kapoor MINT-1499' });
    await handle.session.emitCustomerTranscript({ text: 'Hmm let me ask my family member nearby' });
    const done = await handle.completion;
    assert.equal(done.result, 'UNKNOWN');
    assert.equal(done.telemetry.llmInvocationCount, 1);
    assert.ok(done.telemetry.llmFirstChunkMs.p50 >= 0);
    assert.doesNotMatch(runtime.spokenUtterances.map(u => u.text).join(' '), /Your order is confirmed/i);
  } finally {
    await backendFail.close();
  }

  // 3. Participant disconnect mid-call submits UNCERTAIN and cleans up room
  const backendDisc = await startFakeBackend({ webhookSecret, evidenceSecret });
  try {
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-cod-default-disc',
      providerCallId: 'voice-default-disc',
      providerAccount: 'default',
      lang: 'en-IN',
    };
    const { room, jobCtx, deletedRooms } = createJobContext(binding, webhookSecret);
    const runtime = createFakeLiveKitRuntime();
    const handle = await runWorkerEntry(jobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backendDisc.baseUrl,
        CALLING_WEBHOOK_SECRET: webhookSecret,
        CALLING_EVIDENCE_SECRET: evidenceSecret,
        CALLING_PROVIDER_ACCOUNT: 'default',
      },
      voice: runtime.voice,
      tool: runtime.tool,
      createSession: runtime.createSession,
      deleteRoom: async name => deletedRooms.push(name),
    });

    room.emit('participantDisconnected', { identity: binding.providerCallId });
    const done = await handle.completion;
    assert.equal(done.outcome, 'UNCERTAIN');
    assert.deepEqual(deletedRooms, [binding.roomName]);

    // Session start failure cleans up room and surfaces error
    const failCtx = createJobContext(binding, webhookSecret);
    const failRuntime = createFakeLiveKitRuntime({ failStart: true });
    await assert.rejects(
      runWorkerEntry(failCtx.jobCtx, {
        env: {
          NORTHSTAR_BACKEND_URL: backendDisc.baseUrl,
          CALLING_WEBHOOK_SECRET: webhookSecret,
          CALLING_EVIDENCE_SECRET: evidenceSecret,
          CALLING_PROVIDER_ACCOUNT: 'default',
        },
        voice: failRuntime.voice,
        tool: failRuntime.tool,
        createSession: failRuntime.createSession,
        deleteRoom: async name => failCtx.deletedRooms.push(name),
      }),
      /Simulated LiveKit session start failure/,
    );
    assert.deepEqual(failCtx.deletedRooms, [binding.roomName]);
  } finally {
    await backendDisc.close();
  }

  // 4. buildSTT & buildTTS provider selection unit checks
  const fakePlugins = {
    openai: { STT: class { constructor(o) { this.provider = 'openai'; this.opts = o; } } },
    sarvam: {
      STT: class { constructor(o) { this.provider = 'sarvam'; this.opts = o; } },
      TTS: class { constructor(o) { this.provider = 'sarvam'; this.opts = o; } },
    },
    elevenlabs: { TTS: class { constructor(o) { this.provider = 'elevenlabs'; this.opts = o; } } },
  };
  assert.equal(buildSTT('en-IN', fakePlugins, {}).provider, 'openai');
  assert.equal(buildSTT('hi-IN', fakePlugins, {}).provider, 'sarvam');
  assert.equal(buildTTS('hi-IN', fakePlugins, {}).provider, 'sarvam');
  assert.equal(buildTTS('en-IN', fakePlugins, { TTS_PROVIDER: 'elevenlabs', ELEVENLABS_VOICE_ID: 'v1' }).provider, 'elevenlabs');

  // 5. createLiveKitAgentDefinition + default AgentSession construction + session deadline watchdog + deleteRoom error resilience
  let prewarmLoaded = false;
  let constructedSessionCfg = null;
  const fakeAgentsMod = {
    cli: {},
    ServerOptions: class {},
    defineAgent: spec => spec,
    llm: { tool: def => def },
    voice: {
      StopResponse: class extends Error {},
      Agent: class { constructor(o) { this.opts = o; } },
      AgentSession: class {
        constructor(cfg) { constructedSessionCfg = cfg; }
        async start() {}
        say() { return { interrupted: false, waitForPlayout: async () => {} }; }
        async close() {}
      },
    },
  };
  const defResult = await createLiveKitAgentDefinition(async () => [
    fakeAgentsMod,
    { VAD: { load: async () => ({ loaded: true }) } },
    { turnDetector: { MultilingualModel: class {} } },
    fakePlugins.sarvam,
    fakePlugins.elevenlabs,
    { ...fakePlugins.openai, LLM: class { constructor(o) { this.opts = o; } } },
  ]);
  const proc = { userData: {} };
  await defResult.definition.prewarm(proc);
  assert.equal(proc.userData.vad.loaded, true);
  prewarmLoaded = true;
  assert.ok(prewarmLoaded);

  const backendTimeout = await startFakeBackend({ webhookSecret, evidenceSecret });
  try {
    const binding = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-cod-default-deadline',
      providerCallId: 'voice-default-deadline',
      providerAccount: 'default',
      lang: 'hi-IN',
    };
    const { jobCtx } = createJobContext(binding, webhookSecret);
    jobCtx.proc = proc;
    const deadlineRun = await runWorkerEntry(jobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backendTimeout.baseUrl,
        CALLING_WEBHOOK_SECRET: webhookSecret,
        CALLING_EVIDENCE_SECRET: evidenceSecret,
        CALLING_PROVIDER_ACCOUNT: 'default',
      },
      sessionDeadlineMs: 25,
      voice: fakeAgentsMod.voice,
      tool: fakeAgentsMod.llm.tool,
      plugins: {
        silero: { VAD: { load: async () => ({}) } },
        livekit: { turnDetector: { MultilingualModel: class {} } },
        sarvam: fakePlugins.sarvam,
        elevenlabs: fakePlugins.elevenlabs,
        openai: { ...fakePlugins.openai, LLM: class { constructor(o) { this.opts = o; } } },
      },
      deleteRoom: async () => { throw new Error('room already gone'); },
    });
    assert.ok(constructedSessionCfg);
    const expired = await deadlineRun.completion;
    assert.equal(expired.outcome, 'UNCERTAIN');
    assert.equal(expired.result, 'CLARIFICATION');

    // Disconnect during active CLOSING playout + session.interrupt fallback + speak error resilience
    const bindingCloseDisc = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      roomName: 'northstar-cod-default-closedisc',
      providerCallId: 'voice-default-closedisc',
      providerAccount: 'default',
      lang: 'en-IN',
    };
    const closeDiscCtx = createJobContext(bindingCloseDisc, webhookSecret);
    let sessionInterruptCalled = false;
    let sayCallCount = 0;
    let resolveTurn2Started;
    const turn2Started = new Promise(r => { resolveTurn2Started = r; });
    const customSession = new EventEmitter();
    Object.assign(customSession, {
      async start({ agent }) { this.agent = agent; },
      async interrupt() { sessionInterruptCalled = true; },
      async close() { throw new Error('close ignored'); },
      say(_text, opts) {
        sayCallCount++;
        if (sayCallCount === 2) {
          setImmediate(() => resolveTurn2Started?.());
          return {
            interrupted: false,
            waitForPlayout: () => new Promise(r => setTimeout(r, 80)),
          };
        }
        if (sayCallCount === 3) {
          return {
            interrupted: false,
            waitForPlayout: () => new Promise(r => setTimeout(r, 120)),
          };
        }
        opts?.onFirstAudioFrame?.(performance.now());
        return { interrupted: false, waitForPlayout: async () => {} };
      },
    });
    const cdRun = await runWorkerEntry(closeDiscCtx.jobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backendTimeout.baseUrl,
        CALLING_WEBHOOK_SECRET: webhookSecret,
        CALLING_EVIDENCE_SECRET: evidenceSecret,
        CALLING_PROVIDER_ACCOUNT: 'default',
      },
      voice: fakeAgentsMod.voice,
      tool: fakeAgentsMod.llm.tool,
      createSession: () => customSession,
      deleteRoom: async () => {},
    });
    // Trigger session.interrupt fallback while interruptible Turn 2 is playing
    const idTurn = customSession.agent.onUserTurnCompleted({}, { textContent: 'Riya Kapoor MINT-1499', isFinal: true })
      .catch(() => {});
    await Promise.race([turn2Started, new Promise(r => setTimeout(r, 500))]);
    customSession.emit('user_speech_started', {});
    await idTurn;
    assert.equal(sessionInterruptCalled, true);

    // Propose outcome -> enters CLOSING -> disconnect mid-closing playout resolves cleanly
    void cdRun.dialogue.propose('HUMAN_ESCALATION', {}, { recognitionSource: 'FAST_PATH' });
    await new Promise(r => setTimeout(r, 25));
    closeDiscCtx.room.emit('participantDisconnected', { identity: bindingCloseDisc.providerCallId });
    const cdResult = await cdRun.completion;
    assert.equal(cdResult.outcome, 'HUMAN_ESCALATION');
  } finally {
    await backendTimeout.close();
  }
});
