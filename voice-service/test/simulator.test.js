import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { signPayload } from '../src/lib/signature.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('gateway rejects simulator callbacks and preserves signed DRY_RUN dispatch', async () => {
  let forwarded = 0;
  const sink = createServer((req, res) => {
    forwarded++;
    req.resume();
    res.writeHead(200).end();
  });
  const sinkPort = await listen(sink);
  const reservation = createServer();
  const gatewayPort = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const secret = randomUUID();
  const gateway = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], {
    env: {
      ...process.env,
      CALLING_DISPATCH_MODE: 'DRY_RUN',
      CALLING_WEBHOOK_SECRET: secret,
      VOICE_LEDGER_PATH: join(tmpdir(), randomUUID() + '.sqlite'),
      NORTHSTAR_BACKEND_URL: 'http://127.0.0.1:' + sinkPort,
      VOICE_SERVICE_HOST: '127.0.0.1',
      VOICE_SERVICE_PORT: String(gatewayPort),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await Promise.race([
      once(gateway.stdout, 'data'),
      once(gateway, 'exit').then(() => { throw new Error('Gateway exited during startup'); }),
    ]);
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ outcome: 'CONFIRMED', callSessionId: randomUUID() });
    const response = await fetch('http://127.0.0.1:' + gatewayPort + '/v1/calls/simulate-callback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Northstar-Timestamp': String(timestamp),
        'X-Northstar-Signature': signPayload(secret, timestamp, body),
      },
      body,
    });
    assert.deepEqual({ status: response.status, forwarded }, { status: 404, forwarded: 0 });

    const health = await fetch('http://127.0.0.1:' + gatewayPort + '/health');
    assert.equal((await health.json()).liveCallsEnabled, false);
    const dispatchBody = JSON.stringify({
      phone: '+12025550109',
      idempotencyKey: randomUUID(),
      orderNumber: 'SYNTHETIC-PHASE-2A',
    });
    const dispatch = () => fetch('http://127.0.0.1:' + gatewayPort + '/v1/calls/dispatch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Northstar-Timestamp': String(timestamp),
        'X-Northstar-Signature': signPayload(secret, timestamp, dispatchBody),
      },
      body: dispatchBody,
    });
    const accepted = await dispatch();
    assert.equal(accepted.status, 202);
    const callId = (await accepted.json()).providerCallId;
    assert.match(callId, /^dryrun-/);
    const replay = await dispatch();
    assert.equal(replay.status, 200);
    const repeated = await replay.json();
    assert.equal(repeated.deduplicated, true);
    assert.equal(repeated.providerCallId, callId);
    assert.equal(forwarded, 0);
  } finally {
    if (gateway.exitCode === null && gateway.signalCode === null) {
      gateway.kill();
      await once(gateway, 'exit');
    }
    await new Promise(resolve => sink.close(resolve));
  }
});

test('gateway enforces CALLING_PROVIDER_ACCOUNT when configured', async () => {
  const reservation = createServer();
  const gatewayPort = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const secret = randomUUID();
  const gateway = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], {
    env: {
      ...process.env,
      CALLING_DISPATCH_MODE: 'DRY_RUN',
      CALLING_PROVIDER_ACCOUNT: 'vobiz-in',
      CALLING_WEBHOOK_SECRET: secret,
      VOICE_LEDGER_PATH: join(tmpdir(), randomUUID() + '.sqlite'),
      VOICE_SERVICE_HOST: '127.0.0.1',
      VOICE_SERVICE_PORT: String(gatewayPort),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await Promise.race([
      once(gateway.stdout, 'data'),
      once(gateway, 'exit').then(() => { throw new Error('Gateway exited during startup'); }),
    ]);
    const ts = Math.floor(Date.now() / 1000);
    const sendDispatch = payload => {
      const raw = JSON.stringify(payload);
      return fetch('http://127.0.0.1:' + gatewayPort + '/v1/calls/dispatch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Northstar-Timestamp': String(ts),
          'X-Northstar-Signature': signPayload(secret, ts, raw),
        },
        body: raw,
      });
    };
    const mismatch = await sendDispatch({ phone: '+919811001101', idempotencyKey: randomUUID(), providerAccount: 'other' });
    assert.equal(mismatch.status, 403);

    const matched = await sendDispatch({ phone: '+919811001101', idempotencyKey: randomUUID(), providerAccount: 'vobiz-in' });
    assert.equal(matched.status, 202);
    const json = await matched.json();
    assert.equal(json.providerAccount, 'vobiz-in');
  } finally {
    if (gateway.exitCode === null && gateway.signalCode === null) {
      gateway.kill();
      await once(gateway, 'exit');
    }
  }
});
