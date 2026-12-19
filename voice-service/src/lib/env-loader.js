/**
 * Safe local `.env` loader and secret-free credential readiness inspector for `voice-service`.
 *
 * Security invariants:
 * - Never overwrites variables already set in `process.env`.
 * - Never returns, logs, or serializes secret values, prefixes, or hashes — only variable names
 *   and boolean readiness flags (`present`, `placeholderDetected`, `valid`, `requirement`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_VOICE_ENV_PATH = resolve(__dirname, '../../.env');

const PLACEHOLDER_PATTERN = /^(?:your[_-]|changeme|replace[_-]?me|placeholder|todo|xxx+|sk-xxx+|northstar-dev-|insert[_-])/i;

export const VOICE_DOTENV_AUTHORITATIVE_KEYS = Object.freeze([
  'VOICE_PROVIDER_PROFILE',
  'SARVAM_API_KEY',
  'SARVAM_STT_MODEL',
  'SARVAM_STT_MODE',
  'SARVAM_TTS_MODEL',
  'SARVAM_SPEAKER',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'CALLING_LLM_ENABLED',
  'LIVE_BUDGET_LIMIT_INR',
]);

export function parseEnvFileKeysOnly(filePath) {
  const map = new Map();
  if (typeof filePath !== 'string' || !filePath || !existsSync(filePath)) return map;
  // Strip UTF-8 BOM (\uFEFF) if written by Windows editors/PowerShell
  const content = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let val = match[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map.set(key, val);
  }
  return map;
}

/**
 * Loads `voice-service/.env` (if present) into `targetEnv` without overriding already-set variables
 * unless a key is listed in `overrideKeys` (used for live `.env` hot-reload of `SARVAM_API_KEY` / `LIVE_BUDGET_LIMIT_INR`).
 */
export function loadVoiceServiceEnvFile(
  envFilePath = undefined,
  targetEnv = process.env,
  { overrideKeys = null } = {},
) {
  const effectivePath = envFilePath || targetEnv?.VOICE_DOTENV_PATH || DEFAULT_VOICE_ENV_PATH;
  const entries = parseEnvFileKeysOnly(effectivePath);
  const overrideSet = overrideKeys ? new Set(overrideKeys) : null;
  const loadedKeys = [];
  for (const [key, value] of entries.entries()) {
    if (targetEnv[key] === undefined || targetEnv[key] === '' || (overrideSet && overrideSet.has(key) && value !== '')) {
      targetEnv[key] = value;
      loadedKeys.push(key);
    }
  }
  return Object.freeze({
    envFilePath: effectivePath,
    fileExists: typeof effectivePath === 'string' && existsSync(effectivePath),
    loadedKeyNames: Object.freeze(loadedKeys),
  });
}

export function classifySecretValue(rawVal, { minLength = 8 } = {}) {
  const str = typeof rawVal === 'string' ? rawVal.trim() : '';
  if (!str) {
    return { present: false, placeholderDetected: false, valid: false };
  }
  const placeholderDetected = PLACEHOLDER_PATTERN.test(str);
  const valid = !placeholderDetected && str.length >= minLength;
  return { present: true, placeholderDetected, valid };
}

/**
 * Audits credential readiness across all five operational categories, returning ONLY variable names
 * and boolean validity flags (zero secret values).
 */
export function inspectCredentialReadiness(env = process.env, { voiceEnvPath = DEFAULT_VOICE_ENV_PATH } = {}) {
  const providerProfile = (env.VOICE_PROVIDER_PROFILE || 'SARVAM_ONLY').trim().toUpperCase();
  const llmExplicitlyEnabled = providerProfile === 'SARVAM_OPENAI_HYBRID' ||
    env.CALLING_LLM_ENABLED === 'true' ||
    (env.LLM_PROVIDER && env.LLM_PROVIDER.toLowerCase() === 'openai');

  const wsUrl = (env.LIVEKIT_URL || '').trim();
  const isLiveKitCloudUrl = /^wss:\/\/[a-z0-9-]+\.livekit\.cloud\b/i.test(wsUrl);
  const isLocalLoopbackUrl = /^ws:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\b/i.test(wsUrl);

  const lkUrlCheck = classifySecretValue(wsUrl, { minLength: 10 });
  const lkKeyCheck = classifySecretValue(env.LIVEKIT_API_KEY, { minLength: 6 });
  const lkSecretCheck = classifySecretValue(env.LIVEKIT_API_SECRET, { minLength: 24 });
  const sarvamCheck = classifySecretValue(env.SARVAM_API_KEY, { minLength: 8 });
  const openaiCheck = classifySecretValue(env.OPENAI_API_KEY, { minLength: 8 });
  const elevenCheck = classifySecretValue(env.ELEVENLABS_API_KEY, { minLength: 8 });
  const whCheck = classifySecretValue(env.CALLING_WEBHOOK_SECRET, { minLength: 32 });
  const evCheck = classifySecretValue(env.CALLING_EVIDENCE_SECRET, { minLength: 32 });
  const evDistinct = evCheck.valid && env.CALLING_EVIDENCE_SECRET !== env.CALLING_WEBHOOK_SECRET;
  const vobizCheck = classifySecretValue(env.LIVEKIT_SIP_TRUNK_ID_VOBIZ, { minLength: 4 });
  const twilioCheck = classifySecretValue(env.LIVEKIT_SIP_TRUNK_ID_TWILIO, { minLength: 4 });
  const callerIdCheck = classifySecretValue(env.CALLING_SIP_CALLER_ID, { minLength: 10 });
  const provisionedCallerIdsCheck = classifySecretValue(env.CALLING_PROVISIONED_CALLER_IDS, { minLength: 10 });
  const pilotAllowlistCheck = classifySecretValue(env.CALLING_PILOT_ALLOWLIST_E164, { minLength: 10 });
  const telephonyEnabled = env.CALLING_TELEPHONY_ENABLED === 'true';
  const pilotMode = env.CALLING_PSTN_PILOT_MODE === 'true';

  const variables = [
    {
      name: 'LIVEKIT_URL',
      category: isLiveKitCloudUrl ? 'LIVEKIT_CLOUD' : 'LOCAL_LIVEKIT_DEV',
      ...lkUrlCheck,
      valid: lkUrlCheck.valid && (isLocalLoopbackUrl || isLiveKitCloudUrl),
      requirement: 'REQUIRED_FOR_WEBRTC',
    },
    {
      name: 'LIVEKIT_API_KEY',
      category: isLiveKitCloudUrl ? 'LIVEKIT_CLOUD' : 'LOCAL_LIVEKIT_DEV',
      ...lkKeyCheck,
      requirement: 'REQUIRED_FOR_WEBRTC',
    },
    {
      name: 'LIVEKIT_API_SECRET',
      category: isLiveKitCloudUrl ? 'LIVEKIT_CLOUD' : 'LOCAL_LIVEKIT_DEV',
      ...lkSecretCheck,
      requirement: 'REQUIRED_FOR_WEBRTC',
    },
    {
      name: 'SARVAM_API_KEY',
      category: 'SARVAM_INFERENCE',
      ...sarvamCheck,
      requirement: 'REQUIRED_FOR_LIVE_HUMAN_TEST',
    },
    {
      name: 'OPENAI_API_KEY',
      category: 'OPTIONAL_OPENAI_LLM',
      ...openaiCheck,
      requirement: llmExplicitlyEnabled ? 'REQUIRED_IN_HYBRID_PROFILE' : 'OPTIONAL_NOT_REQUIRED_IN_SARVAM_ONLY',
    },
    {
      name: 'ELEVENLABS_API_KEY',
      category: 'OPTIONAL_ALT_TTS',
      ...elevenCheck,
      requirement: 'OPTIONAL',
    },
    {
      name: 'CALLING_WEBHOOK_SECRET',
      category: 'INTERNAL_AUTH',
      ...whCheck,
      requirement: 'REQUIRED',
    },
    {
      name: 'CALLING_EVIDENCE_SECRET',
      category: 'INTERNAL_AUTH',
      present: evCheck.present,
      placeholderDetected: evCheck.placeholderDetected,
      valid: evDistinct,
      requirement: 'REQUIRED_DISTINCT_FROM_WEBHOOK_SECRET',
    },
    {
      name: 'LIVEKIT_SIP_TRUNK_ID_VOBIZ',
      category: 'TELEPHONY_CREDENTIALS',
      ...vobizCheck,
      requirement: telephonyEnabled ? 'REQUIRED_FOR_INDIA_PSTN' : 'DISABLED_NOT_REQUIRED',
    },
    {
      name: 'LIVEKIT_SIP_TRUNK_ID_TWILIO',
      category: 'TELEPHONY_CREDENTIALS',
      ...twilioCheck,
      requirement: 'OPTIONAL_INTERNATIONAL_SIP',
    },
    {
      name: 'CALLING_SIP_CALLER_ID',
      category: 'TELEPHONY_CREDENTIALS',
      ...callerIdCheck,
      requirement: telephonyEnabled ? 'REQUIRED_FOR_PSTN_CALLER_ID' : 'DISABLED_NOT_REQUIRED',
    },
    {
      name: 'CALLING_PROVISIONED_CALLER_IDS',
      category: 'TELEPHONY_CREDENTIALS',
      ...provisionedCallerIdsCheck,
      requirement: telephonyEnabled ? 'REQUIRED_ANTI_SPOOF_ALLOWLIST' : 'DISABLED_NOT_REQUIRED',
    },
    {
      name: 'CALLING_PILOT_ALLOWLIST_E164',
      category: 'TELEPHONY_CREDENTIALS',
      ...pilotAllowlistCheck,
      requirement: pilotMode ? 'REQUIRED_SINGLE_DEVELOPER_E164' : 'PILOT_DISABLED_NOT_REQUIRED',
    },
  ].map(v => Object.freeze(v));

  const localLiveKitReady = isLocalLoopbackUrl && lkKeyCheck.valid && lkSecretCheck.valid;
  const sarvamOnlyLiveReady = localLiveKitReady && sarvamCheck.valid && whCheck.valid && evDistinct;

  return Object.freeze({
    providerProfile,
    llmEnabled: llmExplicitlyEnabled,
    voiceEnvFilePath: voiceEnvPath,
    voiceEnvFilePresent: existsSync(voiceEnvPath),
    localLiveKitWithoutCloudOrSipReady: localLiveKitReady,
    sarvamCredentialsReady: sarvamCheck.valid,
    sarvamOnlyMicrophoneTestReadyExceptBudget: sarvamOnlyLiveReady,
    missingRequiredForLiveSarvamTest: Object.freeze(
      variables
        .filter(v =>
          ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'SARVAM_API_KEY', 'CALLING_WEBHOOK_SECRET', 'CALLING_EVIDENCE_SECRET']
            .includes(v.name) && !v.valid
        )
        .map(v => v.name)
    ),
    variables: Object.freeze(variables),
  });
}
