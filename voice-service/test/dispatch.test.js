import { test } from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createGateway, liveKitProvider } from '../src/server.js';
import { signPayload, verifySignature } from '../src/lib/signature.js';
import { postOutcomeWebhook, readDispatch } from '../profiles/northstar-cod-verify/agent.js';

const secret = randomUUID();
const attempt = randomUUID();
const payload = {
  operation: 'DISPATCH', providerAccount: 'alpha', dispatchMode: 'LIVE', attemptNumber: 1,
  merchantId: randomUUID(), callSessionId: randomUUID(), orderId: randomUUID(), callAttemptId: attempt,
  idempotencyKey: 'dispatch:' + attempt, phone: '+12025550109', lang: 'en-IN',
};
const config = () => ({ account: 'alpha', mode: 'LIVE', secret, ledgerPath: join(tmpdir(), randomUUID() + '.sqlite') });

async function open(options) {
  const server = createGateway(options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    close: () => new Promise(resolve => server.close(resolve)),
    async post(changes = {}, path = 'dispatch', key = secret, extra = {}) {
      const body = JSON.stringify({ ...payload, ...changes });
      const ts = Math.floor(Date.now() / 1000);
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/v1/calls/' + path, {
        method: 'POST', body, headers: { 'X-Northstar-Timestamp': String(ts),
          'X-Northstar-Signature': signPayload(key, ts, body), ...extra },
      });
      return { status: res.status, ...await res.json() };
    },
  };
}

test('competing connections serialize SIP creation, pin payload and reject substitution', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  const options = { ...config(), provider: { async originate() { calls++; entered.resolve(); await release.promise; } } };
  const a = await open(options);
  const b = await open(options);
  try {
    assert.equal((await a.post({}, 'dispatch', randomUUID())).status, 401);
    assert.equal((await a.post({ operation: 'STATUS' }, 'status')).status, 404);
    assert.equal((await a.post({}, 'status')).status, 403);
    assert.equal((await a.post({}, 'dispatch', secret, { 'X-Idempotency-Key': 'substituted' })).status, 400);
    assert.equal((await a.post({ phone: 'invalid' })).status, 422);
    for (const bad of [{ providerAccount: 'beta' }, { dispatchMode: 'DRY_RUN' }, { lang: 'xx' },
      { callSessionId: 'forged' }, { callAttemptId: randomUUID() }, { operation: 'STATUS' }]) {
      assert.equal((await a.post(bad)).status, 403);
    }
    const first = a.post();
    await entered.promise;
    const duplicates = await Promise.all(Array.from({ length: 10 }, () => b.post()));
    assert.ok(duplicates.every(r => r.status === 503));
    release.resolve();
    assert.equal((await first).status, 202);
    assert.equal((await b.post()).deduplicated, true);
    assert.equal((await a.post({ merchantId: randomUUID() })).status, 409);
    assert.equal((await b.post({ orderId: randomUUID() })).status, 409);
    assert.equal((await b.post({ phone: '+12025550108' })).status, 409);
    assert.equal(calls, 1);
  } finally {
    release.resolve();
    await Promise.all([a.close(), b.close()]);
  }
  const bytes = readFileSync(options.ledgerPath);
  for (const sensitive of [secret, payload.phone]) assert.equal(bytes.includes(sensitive), false);
});

test('fake LiveKit accepts SIP then throws, restart does not redial and only positive evidence recovers', async () => {
  let calls = 0;
  let identity;
  let active = false;
  let metadata;
  const sdk = {
    AgentDispatchClient: class {
      async createDispatch(room, name, options) { metadata = readDispatch(options.metadata, room, secret); }
    },
    SipClient: class {
      async createSipParticipant(trunk, phone, room, options) {
        calls++;
        assert.equal(trunk, 'synthetic-trunk');
        assert.equal(phone, payload.phone);
        assert.equal(room, metadata.roomName);
        identity = options.participantIdentity;
        throw new Error('lost response');
      }
    },
    RoomServiceClient: class {
      async getParticipant() { return { identity, attributes: active ? { 'sip.callID': 'synthetic' } : {} }; }
    },
  };
  const options = { ...config(), provider: liveKitProvider(secret, { LIVEKIT_URL: 'unused',
    LIVEKIT_API_KEY: randomUUID(), LIVEKIT_API_SECRET: randomUUID(), LIVEKIT_SIP_TRUNK_ID_TWILIO: 'synthetic-trunk',
  }, async () => sdk) };
  const a = await open(options);
  try { assert.equal((await a.post()).status, 503); } finally { await a.close(); }
  const b = await open(options);
  try {
    assert.equal((await b.post()).status, 503);
    assert.equal((await b.post({ operation: 'STATUS' }, 'status')).status, 503);
    active = true;
    const result = await b.post({ operation: 'STATUS' }, 'status');
    assert.equal(result.status, 200);
    assert.equal(result.providerCallId, metadata.providerCallId);
    assert.equal(result.providerCallId, identity);
    assert.equal((await b.post()).deduplicated, true);
    assert.equal(calls, 1);
  } finally { await b.close(); }
});

test('live configuration fails closed without durable path or strong signing key', async () => {
  for (const invalid of [{ ledgerPath: '' }, { ledgerPath: ':memory:' }, { mode: 'unknown' },
    { secret: 'short' }, { account: 'bad!' }]) {
    assert.throws(() => createGateway({ ...config(), ...invalid }));
  }
  await assert.rejects(liveKitProvider(secret, {}, () => ({})).originate(payload));
});

test('only correlated pending receipt retries the same bytes, never announces confirmation on 202', async () => {
  const proposal = { eventId: randomUUID(), outcome: 'CONFIRMED', transcriptTurns: [1, 2, 3, 4] };
  const pending = { eventId: proposal.eventId, decision: 'PENDING_DISPATCH', applied: false };
  for (const variant of ['good', 'pending', 'mismatch', 'applied']) {
    let calls = 0;
    const result = await postOutcomeWebhook(proposal, { backendBaseUrl: 'http://127.0.0.1:1',
      webhookSecret: secret, evidenceSecret: randomUUID(), wait: async () => {},
      send: async (_, { body }) => {
        calls++;
        assert.equal(body, JSON.stringify(proposal));
        if (variant === 'good' && calls > 1) return { status: 200, json: async () => ({ success: true, data: {
          ...pending, decision: 'AUTHORIZED', reason: 'EXPLICIT_CONFIRMATION', applied: true,
          idempotentReplay: false, reviewRequired: false,
        } }) };
        return { status: 202, json: async () => ({ success: true, data: { ...pending,
          eventId: variant === 'mismatch' ? randomUUID() : proposal.eventId, applied: variant === 'applied' } }) };
      } });
    assert.equal(calls, { good: 2, pending: 6, mismatch: 1, applied: 1 }[variant]);
    assert.equal(result, variant === 'good' ? 'APPLIED' : 'UNKNOWN');
  }
});

test('preview and malformed HTTP never call provider, status is read-only on a missing identity', async () => {
  let count = 0;
  const opts = { ...config(), mode: 'DRY_RUN', provider: { async originate() { count++; } } };
  const gateway = createGateway(opts).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const host = 'http://127.0.0.1:' + gateway.address().port;
  try {
    for (const path of ['/health', '/v1/profiles', '/forbidden']) {
      assert.equal((await fetch(host + path)).status, path === '/forbidden' ? 404 : 200);
    }
    async function send(body) {
      const ts = Math.floor(Date.now() / 1000);
      return fetch(host + '/v1/calls/dispatch', { method: 'POST', body,
        headers: { 'X-Northstar-Timestamp': String(ts), 'X-Northstar-Signature': signPayload(secret, ts, body) } });
    }
    const malformedRes = await send('{');
    assert.equal(malformedRes.status, 400);
    assert.equal((await malformedRes.json()).error, 'MALFORMED_JSON');
    for (const values of [{}, { idempotencyKey: '' }, { idempotencyKey: 'x'.repeat(129) },
      { idempotencyKey: randomUUID(), injected: {} }]) {
      assert.equal((await send(JSON.stringify(values))).status, 400);
    }
    const legacy = JSON.stringify({ phone: payload.phone, idempotencyKey: randomUUID() });
    assert.equal((await send(legacy)).status, 202);
    assert.equal((await send(legacy)).status, 200);
    const preview = JSON.stringify({ ...payload, dispatchMode: 'DRY_RUN' });
    assert.equal((await send(preview)).status, 202);
    assert.equal((await send(JSON.stringify(payload))).status, 403);
    assert.equal(count, 0);
  } finally { await new Promise(resolve => gateway.close(resolve)); }
});

test('signed DRY_RUN lookup cannot upgrade an existing live reservation', async () => {
  const opts = { ...config(), provider: { async originate() {} } };
  const live = await open(opts);
  try { assert.equal((await live.post()).status, 202); } finally { await live.close(); }
  const preview = await open({ ...opts, mode: 'DRY_RUN' });
  try {
    assert.equal((await preview.post({ operation: 'STATUS', dispatchMode: 'DRY_RUN' }, 'status')).status, 409);
  } finally { await preview.close(); }
});

test('expired request and slow agent setup both prevent SIP creation and clean up pre-SIP room', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let sip = 0;
  const cleaned = [];
  const sdk = {
    AgentDispatchClient: class {
      async createDispatch() { now += 100; return { id: 'disp-1' }; }
      async deleteDispatch(id, room) { cleaned.push(`dispatch:${id}:${room}`); }
    },
    RoomServiceClient: class {
      async deleteRoom(room) { cleaned.push(`room:${room}`); }
    },
    SipClient: class { async createSipParticipant() { sip++; } },
  };
  const provider = liveKitProvider(secret, { LIVEKIT_URL: 'unused', LIVEKIT_API_KEY: randomUUID(),
    LIVEKIT_API_SECRET: randomUUID(), LIVEKIT_SIP_TRUNK_ID_VOBIZ: 'synthetic' }, async () => sdk);
  const body = { ...payload, phone: '+919811001101' };
  await assert.rejects(provider.originate(body, 'room', 'id', 0), /Stale dispatch/);
  await assert.rejects(provider.originate(body, 'room-expired', 'id', Date.now() + 50), /Agent setup expired/);
  assert.equal(sip, 0);
  assert.deepEqual(cleaned, ['dispatch:disp-1:room-expired', 'room:room-expired']);
  assert.equal(await provider.terminate('room-terminate'), true);
  assert.throws(() => createGateway({ ...config(), account: 'a' }));
});

test('malformed, missing and expired signatures never authenticate dispatch', () => {
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify(payload);
  for (const ts of [now - 301, now + 301, 'NaN', '', undefined]) {
    assert.equal(verifySignature(secret, ts, signPayload(secret, ts, body), body), false);
  }
  assert.equal(verifySignature(secret, now, '', body), false);
  assert.equal(verifySignature('', now, signPayload(secret, now, body), body), false);
  assert.equal(verifySignature(secret, now, signPayload(secret, now, null), body), false);
});
