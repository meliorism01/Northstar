import crypto from 'node:crypto';

const MAX_SKEW_SECONDS = 300;

export function signPayload(secret, timestampEpochSec, rawBody) {
  const payload = `${timestampEpochSec}.${rawBody ?? ''}`;
  const hex = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  return `sha256=${hex}`;
}

export function verifySignature(secret, timestampHeader, signatureHeader, rawBody) {
  if (!secret || timestampHeader === undefined || timestampHeader === null || !signatureHeader) return false;
  const rawTs = String(timestampHeader).trim();
  if (!/^\d+$/.test(rawTs)) return false;
  const ts = Number(rawTs);
  if (!Number.isSafeInteger(ts)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > MAX_SKEW_SECONDS) return false;

  const expected = signPayload(secret, ts, rawBody);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signatureHeader).trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
