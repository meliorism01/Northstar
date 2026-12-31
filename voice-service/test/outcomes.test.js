import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { verifySignature } from '../src/lib/signature.js';
import {
  closing, createDialogue, dispatchMetadata, INSTRUCTIONS, interpret,
  postOutcomeWebhook, proposalStream, readDispatch, verificationAgent,
} from '../profiles/northstar-cod-verify/agent.js';

const ctx = {
  merchantId: randomUUID(), orderId: randomUUID(), callSessionId: randomUUID(),
  callAttemptId: randomUUID(), roomName: 'mock-room', providerCallId: 'voice-' + randomUUID(), lang: 'en-IN',
};
const credentials = { backendBaseUrl: 'http://127.0.0.1:1', webhookSecret: randomUUID(), evidenceSecret: randomUUID() };
const proposal = { eventId: randomUUID(), outcome: 'CONFIRMED', transcriptTurns: [{}, {}, {}, {}] };
const accepted = {
  eventId: proposal.eventId, decision: 'AUTHORIZED', reason: 'EXPLICIT_CONFIRMATION',
  applied: true, idempotentReplay: false, reviewRequired: false,
};
const response = data => ({ success: true, data: { ...accepted, ...data } });
const fakeTool = definition => definition;

test('gateway metadata omits PII and rejects a substituted room, identifier or key', () => {
  const raw = dispatchMetadata({ ...ctx, phone: 'PRIVATE', shipping_address: 'PRIVATE', payload: 'PRIVATE' },
    ctx.roomName, ctx.providerCallId, credentials.webhookSecret);
  assert.doesNotMatch(raw, /PRIVATE/);
  assert.deepEqual(readDispatch(raw, ctx.roomName, credentials.webhookSecret), ctx);
  assert.throws(() => readDispatch(raw, 'other', credentials.webhookSecret));
  assert.throws(() => readDispatch(raw, ctx.roomName, randomUUID()));
  assert.throws(() => readDispatch(raw.replace(ctx.orderId, randomUUID()), ctx.roomName, credentials.webhookSecret));
  assert.throws(() => readDispatch('{}', ctx.roomName, credentials.webhookSecret));
});

test('fixed dialogue signs final turns and binds one terminal proposal to the original attempt', async () => {
  const spoken = [];
  const results = [];
  let deliveries = 0;
  const send = async (url, { body, headers, redirect, signal }) => {
    deliveries++;
    assert.equal(url.pathname, '/api/v1/calling/webhooks/provider');
    assert.equal(redirect, 'error');
    assert.ok(signal instanceof AbortSignal);
    const ts = headers['X-Northstar-Timestamp'];
    assert.ok(verifySignature(credentials.webhookSecret, ts, headers['X-Northstar-Signature'], body));
    assert.ok(verifySignature(credentials.evidenceSecret, ts, headers['X-Northstar-Evidence-Signature'], body));
    const p = JSON.parse(body);
    assert.equal(p.schemaVersion, 2);
    assert.equal(p.executionMode, 'LIVE');
    assert.equal(p.callAttemptId, ctx.callAttemptId);
    assert.equal(p.outcome, 'CONFIRMED');
    assert.equal(p.transcriptTurns[1].text, 'Test Buyer REF-1001');
    assert.deepEqual(p.transcriptTurns.map(t => t.role), ['AGENT', 'CUSTOMER', 'AGENT', 'CUSTOMER']);
    assert.deepEqual(p.transcriptTurns.map(t => t.turnIndex), [0, 1, 2, 3]);
    return Response.json(response({ eventId: p.eventId }));
  };
  const dialogue = createDialogue(ctx, p => postOutcomeWebhook(p, { ...credentials, send }), r => results.push(r));
  await dialogue.ask(text => spoken.push(text));
  assert.equal(dialogue.receive('Test Buyer REF-1001'), 'ASK_INTENT');
  await dialogue.ask(text => spoken.push(text));
  assert.equal(dialogue.receive('Yes, confirm my order.'), 'CLASSIFY');
  const tools = dialogue.tools(fakeTool);
  const profile = JSON.parse(readFileSync(new URL('../profiles/northstar-cod-verify/profile.json', import.meta.url)));
  assert.deepEqual(Object.keys(tools).sort(), profile.terminalTools.sort());
  assert.deepEqual(await Promise.all([tools.confirm_order.execute({}), tools.request_cancellation.execute({})]),
    ['APPLIED', 'REJECTED']);
  assert.equal(deliveries, 1);
  assert.equal(dialogue.receive('again'), 'CLOSED');
  assert.deepEqual(results, ['APPLIED']);
  assert.match(spoken[0], /automated/);
  assert.doesNotMatch(spoken.join(' ') + INSTRUCTIONS, /Test Buyer|REF-1001/);
  assert.match(closing('APPLIED', 'en-IN'), /confirmed/);
});

test('invalid tool arguments cannot supply evidence, opt-out flags, identifiers or invented outcomes', async () => {
  let count = 0;
  const d = createDialogue(ctx, async () => { count++; }, () => {});
  const tools = d.tools(fakeTool);
  for (const invalid of [undefined, null, [], 'yes', { customerOptOut: 'false' }, { transcriptTurns: [] },
    { verified: true }, { orderId: 'other' }, { callbackPreference: 'EVENING' }]) {
    assert.equal(await tools.confirm_order.execute(invalid), 'REJECTED');
  }
  assert.equal(await tools.request_callback.execute({ callbackPreference: 'ANY' }), 'REJECTED');
  assert.equal(await d.propose('ADMIN'), 'REJECTED');
  assert.equal(count, 0);
});

test('unverified, silent, overlapping and wrong-recipient turns cannot become two-stage evidence', async () => {
  for (const text of ['', 'Haan.', 'Main Rohan nahi hoon.', 'I refuse', 'हाँ', 'x'.repeat(501)]) {
    const d = createDialogue({ ...ctx, lang: 'hi-IN' }, async p => {
      assert.ok(p.transcriptTurns.length <= 2);
      return 'REVIEW';
    }, () => {});
    assert.equal(d.receive('yes'), 'UNCERTAIN');
    await d.ask(question => assert.match(question, /स्वचालित/));
    assert.notEqual(d.receive(text), 'ASK_INTENT');
    assert.equal(await d.propose('WRONG_RECIPIENT'), 'REVIEW');
  }
});

test('no generated words reach playback even alongside tool calls', async () => {
  const chunks = ['Confirmed', { delta: { content: 'cancelled' } },
    { id: 'id', delta: { content: 'Confirmed', toolCalls: [{ name: 'mark_uncertain' }] } }];
  const output = [];
  for await (const chunk of proposalStream(ReadableStream.from(chunks))) output.push(chunk);
  assert.deepEqual(output, [{ id: 'id', delta: { role: 'assistant', toolCalls: [{ name: 'mark_uncertain' }] } }]);
  assert.equal(proposalStream(null), null);
});

test('malformed, unrelated or contradictory ACK can never announce success', () => {
  for (const data of [null, {}, { success: false, data: accepted }, response({ eventId: 'wrong' }),
    response({ applied: false }), response({ reviewRequired: true }), response({ reason: 'OTHER' }),
    response({ applied: 'true' }), response({ decision: 'REJECTED' }), response({ idempotentReplay: true })]) {
    assert.equal(interpret(data, proposal), 'UNKNOWN');
  }
  assert.equal(interpret(response({}), { ...proposal, transcriptTurns: [] }), 'UNKNOWN');
  assert.equal(interpret(response({}), { ...proposal, outcome: 'CANCELLATION_REQUESTED' }), 'UNKNOWN');
});

for (const [decision, result] of [
  ['REJECTED', 'REJECTED'], ['DUPLICATE', 'DUPLICATE'], ['STALE_OR_CONFLICTING', 'REJECTED'],
  ['REQUIRES_HUMAN_REVIEW', 'REVIEW'], ['REQUIRES_CLARIFICATION', 'CLARIFICATION'], ['AUTHORIZED', 'RECEIVED'],
]) {
  test('backend semantics ' + decision, async () => {
    const data = { decision, reason: decision === 'AUTHORIZED' ? 'TELEPHONY_RESULT' : 'REASON',
      reviewRequired: decision.startsWith('REQUIRES'), applied: false, idempotentReplay: decision === 'DUPLICATE' };
    const send = async () => Response.json(response(data));
    const actual = await postOutcomeWebhook(proposal, { ...credentials, send });
    assert.equal(actual, result);
    assert.doesNotMatch(closing(actual, 'en-IN'), /confirmed|cancelled/);
    assert.doesNotMatch(closing(actual, 'hi-IN'), /कन्फर्म|कैंसिल/);
  });
}

test('no success on HTTP rejection, timeout, dropped response or malformed JSON', async () => {
  for (const [send, expected] of [
    [async () => new Response('', { status: 403 }), 'REJECTED'],
    [async () => new Response('', { status: 500 }), 'UNKNOWN'],
    [async () => new Response('oops'), 'UNKNOWN'],
    [async () => Response.json(response({}), { status: 202 }), 'UNKNOWN'],
    [async () => { throw new DOMException('timeout', 'TimeoutError'); }, 'UNKNOWN'],
    [async () => { throw new TypeError('network'); }, 'UNKNOWN'],
  ]) {
    assert.equal(await postOutcomeWebhook(proposal, { ...credentials, send }), expected);
  }
});

const fakeVoice = {
  StopResponse: class extends Error {},
  Agent: class {
    constructor({ tools }) { this.tools = tools; }
    async llmNode() { return ReadableStream.from(['Your order is cancelled.']); }
  },
};

test('worker hook separates recipient information, blocks generated speech and respects backend rejection', async () => {
  const spoken = [];
  const events = [];
  const speak = async text => spoken.push(text);
  const dialogue = createDialogue(ctx, async p => {
    events.push(p);
    return 'REJECTED';
  }, result => spoken.push(closing(result, ctx.lang)));
  const agent = verificationAgent(fakeVoice, fakeTool, dialogue, speak);
  await dialogue.ask(speak);
  await assert.rejects(agent.onUserTurnCompleted({}, { textContent: 'Test Buyer REF-1001' }), fakeVoice.StopResponse);
  assert.equal(spoken.length, 2);
  assert.equal(events.length, 0);
  await agent.onUserTurnCompleted({}, { textContent: 'Yes, confirm my order.' });
  assert.equal((await (await agent.llmNode()).getReader().read()).done, true);
  assert.equal(await agent.tools.confirm_order.execute({}), 'REJECTED');
  assert.equal(events.length, 1);
  assert.doesNotMatch(spoken.join(' '), /confirmed|cancelled|REF-1001|Test Buyer/);
  await assert.rejects(agent.onUserTurnCompleted({}, { textContent: 'again' }), fakeVoice.StopResponse);
  assert.equal(events.length, 1);
});

test('worker hook handles voicemail and empty turns without model authorization', async () => {
  for (const [textContent, expected] of [['Please leave a message', 'NO_ANSWER'], ['', 'UNCERTAIN']]) {
    const sent = [];
    const d = createDialogue(ctx, async p => sent.push(p.outcome), () => {});
    const agent = verificationAgent(fakeVoice, fakeTool, d, async () => {});
    await d.ask(async () => {});
    await assert.rejects(agent.onUserTurnCompleted({}, { textContent }), fakeVoice.StopResponse);
    assert.deepEqual(sent, [expected]);
  }
});

test('callback preference remains a request with no scheduled outbound operation', async () => {
  const sent = [];
  const d = createDialogue(ctx, async p => { sent.push(p); return 'REVIEW'; }, () => {});
  const result = await d.tools(fakeTool).request_callback.execute({ callbackPreference: 'EVENING' });
  assert.equal(result, 'REVIEW');
  assert.equal(sent[0].outcome, 'CALLBACK_REQUESTED');
  assert.equal(sent[0].callbackPreference, 'EVENING');
});

test('unsealed proposals and weak secrets never receive evidence signatures, and natural 6-turn clarification works', async () => {
  let headersSeen;
  await postOutcomeWebhook(proposal, {
    ...credentials,
    send: async (_url, { headers }) => {
      headersSeen = headers;
      return Response.json(response({ applied: false, decision: 'REJECTED', reason: 'UNTRUSTED_CAPTURE' }));
    },
  });
  assert.equal(headersSeen['X-Northstar-Evidence-Signature'], undefined);

  assert.throws(() => readDispatch('{}', ctx.roomName, 'northstar-dev-calling-webhook-signing-secret-min-32b'));
  assert.equal(verifySignature(credentials.webhookSecret, '1700000000.5', 'sha256=deadbeef', '{}'), false);

  // Provider account binding in dispatch metadata
  const acctCtx = { ...ctx, providerAccount: 'vobiz-in' };
  const acctMeta = dispatchMetadata(acctCtx, ctx.roomName, ctx.providerCallId, credentials.webhookSecret);
  assert.deepEqual(readDispatch(acctMeta, ctx.roomName, credentials.webhookSecret, 'vobiz-in'), acctCtx);
  assert.throws(() => readDispatch(acctMeta, ctx.roomName, credentials.webhookSecret, 'twilio-us'));

  // Natural recipient verification + 6-turn bounded clarification + STT confidence propagation
  const spoken = [];
  let delivered;
  const d = createDialogue(acctCtx, async p => {
    delivered = p;
    return interpret(response({ eventId: p.eventId }), p);
  }, () => {});
  await d.ask(t => spoken.push(t));
  assert.equal(d.receive('My name is Test Buyer, order reference REF-1001.', 0.96), 'ASK_INTENT');
  await d.ask(t => spoken.push(t));
  assert.equal(d.receive('Yes.', 0.95), 'CLARIFY_INTENT');
  await d.ask(t => spoken.push(t));
  assert.equal(d.receive('Yes, confirm my order.', 0.98), 'CLASSIFY');
  assert.equal(await d.tools(fakeTool).confirm_order.execute({}), 'APPLIED');
  assert.equal(delivered.transcriptTurns.length, 6);
  assert.equal(delivered.providerAccount, 'vobiz-in');
  assert.equal(delivered.transcriptTurns[5].confidence, 0.98);
  assert.throws(() => { delivered.transcriptTurns.push({}); }, TypeError);
  assert.throws(() => { delivered.transcriptTurns[0].text = 'tampered'; }, TypeError);
  let clonedHeaders;
  await postOutcomeWebhook({ ...delivered }, {
    ...credentials,
    send: async (_url, { headers }) => {
      clonedHeaders = headers;
      return Response.json(response({ applied: false, decision: 'REJECTED', reason: 'UNTRUSTED_CAPTURE' }));
    },
  });
  assert.equal(clonedHeaders['X-Northstar-Evidence-Signature'], undefined);
  assert.equal(closing('DUPLICATE', 'en-IN'), '');
  assert.equal(closing('RECEIVED', 'en-IN'), '');
  assert.notEqual(closing('CLARIFICATION', 'en-IN'), closing('REVIEW', 'en-IN'));
  assert.equal(interpret(response({ decision: 'AUTHORIZED', reviewRequired: true, applied: false }), proposal), 'UNKNOWN');

  // Post-turn classification watchdog prevents dead air when LLM produces zero tool calls
  const timedOut = [];
  let armedTimer;
  const wd = createDialogue(ctx, async p => { timedOut.push(p.outcome); return 'CLARIFICATION'; }, () => {}, { llmEnabled: true });
  const wAgent = verificationAgent(fakeVoice, fakeTool, wd, async () => {}, {
    classifyTimeoutMs: 15,
    onClassifyArm: t => { armedTimer = t; },
  });
  await wd.ask(async () => {});
  await assert.rejects(wAgent.onUserTurnCompleted({}, { textContent: 'Test Buyer REF-1001' }), fakeVoice.StopResponse);
  await wAgent.onUserTurnCompleted({}, { textContent: 'Wait let me think about this order' });
  assert.ok(armedTimer);
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(timedOut, ['UNCERTAIN']);
});
