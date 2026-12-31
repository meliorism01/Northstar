import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signPayload } from '../src/lib/signature.js';

test('same gateway identity survives a full process restart and rejects changed payload', async () => {
  const secret = randomUUID();
  const db = join(tmpdir(), randomUUID() + '.sqlite');
  const key = randomUUID();
  async function submit(phone) {
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const free = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], {
      env: { ...process.env, CALLING_WEBHOOK_SECRET: secret, CALLING_DISPATCH_MODE: 'DRY_RUN',
        VOICE_LEDGER_PATH: db, VOICE_SERVICE_HOST: '127.0.0.1', VOICE_SERVICE_PORT: String(free) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      const [line] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => {
        throw new Error('startup failed');
      })]);
      const port = line.toString().match(/127\.0\.0\.1:(\d+)/)[1];
      const body = JSON.stringify({ idempotencyKey: key, phone });
      const ts = Math.floor(Date.now() / 1000);
      const result = await fetch('http://127.0.0.1:' + port + '/v1/calls/dispatch', { method: 'POST',
        headers: { 'X-Northstar-Timestamp': String(ts), 'X-Northstar-Signature': signPayload(secret, ts, body) }, body });
      return { status: result.status, ...await result.json() };
    } finally {
      if (child.exitCode === null) {
        child.kill();
        await once(child, 'exit');
      }
    }
  }
  const first = await submit('+12025550109');
  const replay = await submit('+12025550109');
  const changed = await submit('+12025550108');
  assert.deepEqual([replay.providerCallId, changed.status], [first.providerCallId, 409]);
});
