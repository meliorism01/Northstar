/**
 * Phase 4E — Voice Gateway Production Hardening, Security Headers, Rate Limiting,
 * Readiness, Bounded-Cardinality Metrics, Multi-Replica Safety, and Error Codes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { signPayload } from '../src/lib/signature.js';
import { createGateway } from '../src/server.js';

const STRONG_SECRET = 'wh_phase4e_gateway_hardening_secret_0123456789';

test('Phase 4E: gateway fails closed in production, rejects multi-replica SQLite, and blocks dev flags', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4e-gw-fail-'));
  try {
    const ledger = join(tmp, 'ledger.sqlite');
    assert.throws(
      () => createGateway({
        mode: 'DRY_RUN',
        secret: 'northstar-dev-calling-webhook-signing-secret-min-32b',
        account: 'default',
        ledgerPath: ledger,
        env: { NODE_ENV: 'production' },
      }),
      /Invalid gateway configuration/,
    );
    assert.throws(
      () => createGateway({
        mode: 'DRY_RUN',
        secret: STRONG_SECRET,
        account: 'default',
        ledgerPath: ledger,
        env: { NODE_ENV: 'production', VOICE_LAB_ENABLED: 'true' },
      }),
      /prohibited when NODE_ENV=production/,
    );
    assert.throws(
      () => createGateway({
        mode: 'DRY_RUN',
        secret: STRONG_SECRET,
        account: 'default',
        ledgerPath: ledger,
        env: { NODE_ENV: 'production', CALLING_PSTN_PILOT_MODE: 'true' },
      }),
      /prohibited when NODE_ENV=production/,
    );
    assert.throws(
      () => createGateway({
        mode: 'DRY_RUN',
        secret: STRONG_SECRET,
        account: 'default',
        ledgerPath: ledger,
        env: { VOICE_SERVICE_REPLICAS: '2' },
      }),
      /single-host only/,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4E: gateway serves /ready, sanitized /metrics, security headers, 400 malformed JSON, 413 oversized payload, and 429 rate limits', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4e-gw-http-'));
  const gw = createGateway({
    mode: 'DRY_RUN',
    secret: STRONG_SECRET,
    account: 'default',
    ledgerPath: join(tmp, 'ledger.sqlite'),
    env: { VOICE_RATE_LIMIT_PER_MIN: '12', CALLING_EMERGENCY_SHUTDOWN: 'false' },
  });
  await new Promise(r => gw.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${gw.address().port}`;
  try {
    // 1. Readiness & security headers
    const rdy = await fetch(`${base}/ready`);
    assert.equal(rdy.status, 200);
    assert.equal(rdy.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(rdy.headers.get('cache-control'), 'no-store');
    const rdyBody = await rdy.json();
    assert.equal(rdyBody.status, 'READY');
    assert.equal(rdyBody.singleHostOnly, true);

    // 2. Malformed JSON returns 400 (not 500)
    const ts = String(Math.floor(Date.now() / 1000));
    const badRaw = '{not-valid-json';
    const badRes = await fetch(`${base}/v1/calls/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Northstar-Timestamp': ts,
        'X-Northstar-Signature': signPayload(STRONG_SECRET, ts, badRaw),
      },
      body: badRaw,
    });
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).error, 'MALFORMED_JSON');

    // 3. Oversized payload (>1MB) returns 413 (not 500)
    const bigBody = 'a'.repeat(1_100_000);
    const bigRes = await fetch(`${base}/v1/calls/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bigBody,
    });
    assert.equal(bigRes.status, 413);

    // 4. Bounded-cardinality /metrics contains counters & zero secrets
    const metRes = await fetch(`${base}/metrics`);
    assert.equal(metRes.status, 200);
    const metText = await metRes.text();
    assert.ok(metText.includes('northstar_voice_gateway_requests_total'));
    assert.ok(metText.includes('northstar_voice_gateway_bad_requests_total'));
    assert.ok(!metText.includes(STRONG_SECRET));

    // 5. Rate limiter returns 429 after VOICE_RATE_LIMIT_PER_MIN=12 hits on same route
    let saw429 = false;
    for (let i = 0; i < 15; i++) {
      const r = await fetch(`${base}/v1/profiles`);
      if (r.status === 429) { saw429 = true; break; }
    }
    assert.equal(saw429, true, 'Expected 429 RATE_LIMIT_EXCEEDED');
  } finally {
    await new Promise(r => gw.close(r));
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4E: /ready fails closed with 503 when CALLING_EMERGENCY_SHUTDOWN=true', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4e-gw-estop-'));
  const gw = createGateway({
    mode: 'DRY_RUN',
    secret: STRONG_SECRET,
    account: 'default',
    ledgerPath: join(tmp, 'ledger.sqlite'),
    env: { CALLING_EMERGENCY_SHUTDOWN: 'true' },
  });
  await new Promise(r => gw.listen(0, '127.0.0.1', r));
  try {
    const rdy = await fetch(`http://127.0.0.1:${gw.address().port}/ready`);
    assert.equal(rdy.status, 503);
    assert.equal((await rdy.json()).emergencyShutdown, true);
  } finally {
    await new Promise(r => gw.close(r));
    rmSync(tmp, { recursive: true, force: true });
  }
});
