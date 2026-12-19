/**
 * Dry-run-first LiveKit Outbound SIP Trunk provisioning helper for Vobiz India (`destinationCountry: 'in'`).
 *
 * Usage:
 *   node voice-service/scripts/vobiz-livekit-trunk-setup.mjs            # Dry-run validation ONLY (zero network calls)
 *   node voice-service/scripts/vobiz-livekit-trunk-setup.mjs --apply    # Provisions outbound trunk on LiveKit (requires explicit auth)
 *
 * Security: Never prints credentials, secrets, or trunk passwords.
 */
import { fileURLToPath } from 'node:url';
import { SIPTransport } from '@livekit/protocol';
import { SipClient } from 'livekit-server-sdk';
import { classifySecretValue } from '../src/lib/env-loader.js';
import { normalizeCallerId } from '../src/lib/telephony-config.js';

export function validateVobizTrunkProvisioningEnv(env = process.env) {
  const lkUrl = String(env.LIVEKIT_URL || '').trim();
  const vobizAddress = String(env.VOBIZ_SIP_DOMAIN || '').trim();
  const callerId = normalizeCallerId(env.CALLING_SIP_CALLER_ID);
  const checks = {
    LIVEKIT_URL: classifySecretValue(lkUrl, { minLength: 10 }).valid,
    LIVEKIT_API_KEY: classifySecretValue(env.LIVEKIT_API_KEY, { minLength: 6 }).valid,
    LIVEKIT_API_SECRET: classifySecretValue(env.LIVEKIT_API_SECRET, { minLength: 24 }).valid,
    VOBIZ_SIP_DOMAIN: /^[a-z0-9.-]+\.vobiz\.ai(?::\d+)?$/i.test(vobizAddress),
    VOBIZ_SIP_USERNAME: classifySecretValue(env.VOBIZ_SIP_USERNAME, { minLength: 3 }).valid,
    VOBIZ_SIP_PASSWORD: classifySecretValue(env.VOBIZ_SIP_PASSWORD, { minLength: 8 }).valid,
    CALLING_SIP_CALLER_ID: Boolean(callerId),
  };
  const missing = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  return Object.freeze({
    ready: missing.length === 0,
    missingVariables: Object.freeze(missing),
    sanitizedTrunkSpec: Object.freeze({
      name: env.VOBIZ_TRUNK_NAME || 'NORTHSTAR Vobiz India Outbound',
      address: checks.VOBIZ_SIP_DOMAIN ? vobizAddress : '<missing>.sip.vobiz.ai',
      numbers: callerId ? [callerId] : [],
      destinationCountry: 'in',
      transport: 'SIP_TRANSPORT_AUTO',
    }),
  });
}

export async function runCli(argv = process.argv, env = process.env) {
  const apply = argv.includes('--apply');
  const check = validateVobizTrunkProvisioningEnv(env);
  if (!apply || !check.ready) {
    console.log(JSON.stringify({ mode: 'DRY_RUN', applyRequested: apply, ...check }, null, 2));
    return apply && !check.ready ? 1 : 0;
  }
  const httpUrl = env.LIVEKIT_URL.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
  const sipClient = new SipClient(httpUrl, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
  const created = await sipClient.createSipOutboundTrunk(
    check.sanitizedTrunkSpec.name,
    env.VOBIZ_SIP_DOMAIN.trim(),
    [normalizeCallerId(env.CALLING_SIP_CALLER_ID)],
    {
      transport: SIPTransport.SIP_TRANSPORT_AUTO,
      destinationCountry: 'in',
      authUsername: env.VOBIZ_SIP_USERNAME.trim(),
      authPassword: env.VOBIZ_SIP_PASSWORD.trim(),
    },
  );
  console.log(JSON.stringify({ mode: 'APPLIED', sipTrunkId: created.sipTrunkId }, null, 2));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = await runCli();
  process.exit(code);
}
