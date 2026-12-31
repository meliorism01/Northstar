/**
 * Safe local `.env` loader, 4-profile environment isolator (`LOCAL_DEV`, `LOCAL_VOICE_LAB`,
 * `CLOUD_PREFLIGHT`, `AUTHORIZED_PSTN_PILOT`), and secret/PII redaction utilities for `voice-service`.
 *
 * Security invariants:
 * - Never overwrites variables already set in `process.env` unless explicitly listed in `overrideKeys`.
 * - Never loads `%LOCALAPPDATA%\Northstar\voice-pilot.env` into `LOCAL_DEV` or `LOCAL_VOICE_LAB`
 *   processes, ensuring cloud pilot credentials can never override the local browser laboratory.
 * - Never returns, logs, or serializes secret values, prefixes, hashes, or unmasked phone numbers —
 *   only variable names, boolean readiness flags, and masked E.164 identifiers (`+91******3210`).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(__dirname, '../../..');
export const DEFAULT_VOICE_ENV_PATH = resolve(__dirname, '../../.env');
export const DEFAULT_SERVER_ENV_PATH = resolve(__dirname, '../../../server/.env');
export const DEFAULT_VOICE_LAB_ENV_PATH = resolve(__dirname, '../../../server/target/phase0/voice-lab.env');

/**
 * Resolves the primary checkout root when running inside a linked Git worktree (read-only).
 * Returns `null` for standard checkouts or if `.git` does not point to `/.git/worktrees/<name>`.
 */
export function resolvePrimaryCheckoutRoot(repoRoot = DEFAULT_REPO_ROOT) {
  try {
    const dotGit = join(repoRoot, '.git');
    if (!existsSync(dotGit) || !statSync(dotGit).isFile()) return null;
    const raw = readFileSync(dotGit, 'utf8');
    const match = raw.match(/^gitdir:\s*(.+)$/im);
    if (!match) return null;
    const gitDir = resolve(repoRoot, match[1].trim()).replace(/\\/g, '/');
    const marker = gitDir.lastIndexOf('/.git/worktrees/');
    if (marker <= 0) return null;
    const primaryRoot = resolve(gitDir.slice(0, marker));
    return existsSync(join(primaryRoot, '.git')) ? primaryRoot : null;
  } catch {
    return null;
  }
}

function resolveSingleCredentialPath({
  explicitPath = null,
  localPath,
  relativePath,
  primaryRoot,
  allowPrimaryFallback,
  privateDefault = false,
}) {
  if (typeof explicitPath === 'string' && explicitPath.trim()) {
    const p = resolve(explicitPath.trim());
    return { path: p, exists: existsSync(p), source: existsSync(p) ? 'EXPLICIT_ENV' : 'EXPLICIT_ENV_MISSING' };
  }
  if (localPath && existsSync(localPath)) {
    return { path: localPath, exists: true, source: privateDefault ? 'LOCALAPPDATA_PRIVATE' : 'WORKTREE_LOCAL' };
  }
  if (allowPrimaryFallback && primaryRoot && relativePath) {
    const candidate = join(primaryRoot, relativePath);
    if (existsSync(candidate)) {
      return { path: candidate, exists: true, source: 'PRIMARY_CHECKOUT_REFERENCE' };
    }
  }
  return { path: localPath, exists: false, source: 'MISSING' };
}

/**
 * Resolves authorized credential file locations read-only without copying or exposing secrets.
 * Precedence: explicit env var -> worktree-local file -> linked-worktree primary checkout reference.
 */
export function resolveAuthorizedCredentialPaths({
  baseEnv = process.env,
  repoRoot = DEFAULT_REPO_ROOT,
} = {}) {
  const allowPrimaryFallback = baseEnv?.NORTHSTAR_DISABLE_WORKTREE_CREDENTIAL_FALLBACK !== 'true';
  const primaryRoot = allowPrimaryFallback ? resolvePrimaryCheckoutRoot(repoRoot) : null;
  const pilotResolved = resolveDefaultPilotEnvPath(baseEnv);
  const openAiResolved = resolveDefaultOpenAiHybridEnvPath(baseEnv);

  const voice = resolveSingleCredentialPath({
    explicitPath: baseEnv?.NORTHSTAR_VOICE_ENV_PATH || baseEnv?.VOICE_DOTENV_PATH || null,
    localPath: join(repoRoot, 'voice-service', '.env'),
    relativePath: join('voice-service', '.env'),
    primaryRoot,
    allowPrimaryFallback,
  });
  const server = resolveSingleCredentialPath({
    explicitPath: baseEnv?.NORTHSTAR_SERVER_ENV_PATH || null,
    localPath: join(repoRoot, 'server', '.env'),
    relativePath: join('server', '.env'),
    primaryRoot,
    allowPrimaryFallback,
  });
  const voiceLab = resolveSingleCredentialPath({
    explicitPath: baseEnv?.NORTHSTAR_VOICE_LAB_ENV_PATH || null,
    localPath: join(repoRoot, 'server', 'target', 'phase0', 'voice-lab.env'),
    relativePath: join('server', 'target', 'phase0', 'voice-lab.env'),
    primaryRoot,
    allowPrimaryFallback,
  });
  const pilot = resolveSingleCredentialPath({
    explicitPath: baseEnv?.NORTHSTAR_PILOT_ENV_PATH || null,
    localPath: pilotResolved,
    relativePath: null,
    primaryRoot: null,
    allowPrimaryFallback: false,
    privateDefault: true,
  });
  const openAi = resolveSingleCredentialPath({
    explicitPath: baseEnv?.NORTHSTAR_OPENAI_ENV_PATH || null,
    localPath: openAiResolved,
    relativePath: null,
    primaryRoot: null,
    allowPrimaryFallback: false,
    privateDefault: true,
  });

  return Object.freeze({
    primaryCheckoutReferenceUsed: Boolean(
      voice.source === 'PRIMARY_CHECKOUT_REFERENCE' ||
      server.source === 'PRIMARY_CHECKOUT_REFERENCE' ||
      voiceLab.source === 'PRIMARY_CHECKOUT_REFERENCE',
    ),
    voiceEnvPath: voice.path,
    voiceEnvExists: voice.exists,
    voiceEnvSource: voice.source,
    serverEnvPath: server.path,
    serverEnvExists: server.exists,
    serverEnvSource: server.source,
    voiceLabEnvPath: voiceLab.path,
    voiceLabEnvExists: voiceLab.exists,
    voiceLabEnvSource: voiceLab.source,
    pilotEnvPath: pilot.path,
    pilotEnvExists: pilot.exists,
    pilotEnvSource: pilot.source,
    openAiEnvPath: openAi.path,
    openAiEnvExists: openAi.exists,
    openAiEnvSource: openAi.source,
  });
}

export function resolveDefaultPilotEnvPath(env = process.env) {
  if (typeof env?.NORTHSTAR_PILOT_ENV_PATH === 'string' && env.NORTHSTAR_PILOT_ENV_PATH.trim()) {
    return resolve(env.NORTHSTAR_PILOT_ENV_PATH.trim());
  }
  const localAppData = env?.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(localAppData, 'Northstar', 'voice-pilot.env');
}

export function resolveDefaultOpenAiHybridEnvPath(env = process.env) {
  if (typeof env?.NORTHSTAR_OPENAI_ENV_PATH === 'string' && env.NORTHSTAR_OPENAI_ENV_PATH.trim()) {
    return resolve(env.NORTHSTAR_OPENAI_ENV_PATH.trim());
  }
  const localAppData = env?.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(localAppData, 'Northstar', 'openai-hybrid.env');
}

export const VoiceEnvironmentProfile = Object.freeze({
  LOCAL_DEV: 'LOCAL_DEV',
  LOCAL_VOICE_LAB: 'LOCAL_VOICE_LAB',
  CLOUD_PREFLIGHT: 'CLOUD_PREFLIGHT',
  AUTHORIZED_PSTN_PILOT: 'AUTHORIZED_PSTN_PILOT',
});

const PLACEHOLDER_PATTERN = /^(?:your[_-]|changeme|replace[_-]?me|placeholder|todo|xxx+|sk-xxx+|northstar-dev-|insert[_-]|st_replace|\+91x+)/i;

export const OPENAI_HYBRID_CONFIG_KEYS = Object.freeze([
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'OPENAI_FALLBACK_MODEL',
  'OPENAI_API_ENDPOINT_MODE',
  'OPENAI_REASONING_EFFORT',
  'OPENAI_MAX_OUTPUT_TOKENS',
  'OPENAI_MAX_INPUT_TOKENS_PER_CALL',
  'OPENAI_TIMEOUT_MS',
  'OPENAI_CIRCUIT_FAILURE_THRESHOLD',
  'OPENAI_CIRCUIT_COOLDOWN_MS',
  'OPENAI_ALLOW_CUSTOM_MODEL',
  'OPENAI_BASE_URL',
  'CALLING_LLM_MAX_REQUESTS_PER_CALL',
  'CALLING_LLM_MAX_COST_INR_PER_CALL',
  'CALLING_LLM_EMERGENCY_DISABLED',
]);

export const VOICE_DOTENV_AUTHORITATIVE_KEYS = Object.freeze([
  'VOICE_PROVIDER_PROFILE',
  'SARVAM_API_KEY',
  'SARVAM_STT_MODEL',
  'SARVAM_STT_MODE',
  'SARVAM_TTS_MODEL',
  'SARVAM_SPEAKER',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'OPENAI_API_ENDPOINT_MODE',
  'OPENAI_REASONING_EFFORT',
  'OPENAI_MAX_OUTPUT_TOKENS',
  'OPENAI_TIMEOUT_MS',
  'CALLING_LLM_ENABLED',
  'CALLING_LLM_MAX_REQUESTS_PER_CALL',
  'CALLING_LLM_MAX_COST_INR_PER_CALL',
  'CALLING_LLM_EMERGENCY_DISABLED',
  'LIVE_BUDGET_LIMIT_INR',
  'LIVE_BUDGET_MAX_ATTEMPTS',
]);

export const CLOUD_TELEPHONY_ISOLATED_KEYS = Object.freeze([
  'LIVEKIT_SIP_TRUNK_ID_VOBIZ',
  'LIVEKIT_SIP_TRUNK_ID_TWILIO',
  'LIVEKIT_SIP_TRUNK_ID',
  'CALLING_SIP_CALLER_ID',
  'CALLING_PROVISIONED_CALLER_IDS',
  'CALLING_PILOT_ALLOWLIST_E164',
  'VOBIZ_SIP_DOMAIN',
  'VOBIZ_SIP_USERNAME',
  'VOBIZ_SIP_PASSWORD',
  'VOBIZ_KYC_STATUS',
  'VOBIZ_TRIAL_OUTBOUND_ELIGIBLE',
  'LIVEKIT_CLOUD_DATA_REGION',
]);

export const SENSITIVE_ENV_KEY_NAMES = Object.freeze([
  'LIVEKIT_API_KEY',
  'LIVEKIT_API_SECRET',
  'SARVAM_API_KEY',
  'OPENAI_API_KEY',
  'ELEVENLABS_API_KEY',
  'CALLING_WEBHOOK_SECRET',
  'CALLING_EVIDENCE_SECRET',
  'VOBIZ_SIP_PASSWORD',
  'VOBIZ_SIP_USERNAME',
  'JWT_SECRET',
  'DB_PASSWORD',
  'SPRING_DATASOURCE_PASSWORD',
  'SUPABASE_SERVICE_ROLE_KEY',
]);

/**
 * Validates that `rawUrl` is a well-formed `wss://<subdomain>.livekit.cloud` URL
 * (supporting regional subdomains such as `<proj>.india.rtc.livekit.cloud` while
 * rejecting suffix-spoofed domains like `foo.livekit.cloud.evil.com` or embedded credentials).
 */
export function isValidLiveKitCloudUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'wss:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.livekit.cloud') || host === 'livekit.cloud') return false;
    const prefix = host.slice(0, -'.livekit.cloud'.length);
    if (!prefix) return false;
    return prefix
      .split('.')
      .every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  } catch {
    return false;
  }
}

/**
 * Validates that `rawUrl` is a local loopback WebSocket URL (`ws://127.0.0.1[:port]` or `ws://localhost[:port]`).
 */
export function isValidLocalLiveKitUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'ws:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

/**
 * Normalizes `ws://` / `wss://` (case-insensitive) to `http://` / `https://` for LiveKit Twirp HTTP RPC clients.
 */
export function normalizeLiveKitHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://');
}

/**
 * Masks an E.164 or local phone number so full private numbers never appear in logs, UI, or reports.
 */
export function maskPhoneForDisplay(rawPhone) {
  if (typeof rawPhone !== 'string' || !rawPhone.trim()) return null;
  const cleaned = rawPhone.trim().replace(/[\s\-().]/g, '');
  if (cleaned.length < 7) return '[REDACTED_PHONE]';
  const prefix = cleaned.startsWith('+91') ? '+91' : cleaned.slice(0, Math.min(3, cleaned.length - 4));
  const last4 = cleaned.slice(-4);
  const maskedLen = Math.max(4, cleaned.length - prefix.length - 4);
  return `${prefix}${'*'.repeat(maskedLen)}${last4}`;
}

/**
 * Redacts secret values, LiveKit API keys, Bearer tokens, and full phone numbers from error/log strings.
 */
export function redactSensitiveText(rawText, env = {}) {
  let msg = String(rawText ?? '');
  if (!msg) return '';
  for (const keyName of SENSITIVE_ENV_KEY_NAMES) {
    const val = env?.[keyName];
    if (typeof val === 'string' && val.trim().length >= 5) {
      msg = msg.split(val.trim()).join('[REDACTED]');
    }
  }
  for (const phoneKey of ['CALLING_PILOT_ALLOWLIST_E164', 'CALLING_SIP_CALLER_ID', 'CALLING_PROVISIONED_CALLER_IDS']) {
    const rawList = String(env?.[phoneKey] || '')
      .split(',')
      .map(s => s.trim())
      .filter(s => s.length >= 7);
    for (const item of rawList) {
      msg = msg.split(item).join(maskPhoneForDisplay(item) || '[REDACTED_PHONE]');
      const bare = item.replace(/^\+/, '');
      if (bare.length >= 10) {
        msg = msg.split(bare).join(maskPhoneForDisplay(item) || '[REDACTED_PHONE]');
      }
    }
  }
  msg = msg.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  msg = msg.replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED]');
  msg = msg.replace(/\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{10,}\b/g, 'sk-[REDACTED]');
  msg = msg.replace(/\bAPI[A-Za-z0-9]{8,}\b/g, 'API[REDACTED]');
  msg = msg.replace(/\+\d{10,15}\b/g, match => maskPhoneForDisplay(match) || '[REDACTED_PHONE]');
  return msg;
}

export function parseEnvFileKeysOnly(filePath) {
  const map = new Map();
  if (typeof filePath !== 'string' || !filePath || !existsSync(filePath)) return map;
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
 * unless a key is listed in `overrideKeys`.
 *
 * Isolation rule: When `targetEnv.VOICE_ENV_PROFILE` is `LOCAL_DEV` or `LOCAL_VOICE_LAB` (default),
 * cloud SIP/pilot keys in `.env` are ignored if local loopback LiveKit (`ws://127.0.0.1:*`) is active.
 */
export function loadVoiceServiceEnvFile(
  envFilePath = undefined,
  targetEnv = process.env,
  { overrideKeys = null } = {},
) {
  const effectivePath = envFilePath || targetEnv?.VOICE_DOTENV_PATH || DEFAULT_VOICE_ENV_PATH;
  const entries = parseEnvFileKeysOnly(effectivePath);
  const overrideSet = overrideKeys ? new Set(overrideKeys) : null;
  const profile = String(targetEnv?.VOICE_ENV_PROFILE || VoiceEnvironmentProfile.LOCAL_DEV).trim().toUpperCase();
  const protectLocalLab =
    profile === VoiceEnvironmentProfile.LOCAL_VOICE_LAB ||
    (targetEnv?.VOICE_LAB_ENABLED === 'true' && isValidLocalLiveKitUrl(targetEnv?.LIVEKIT_URL));
  const blockedInLab = new Set([
    'LIVEKIT_URL',
    'LIVEKIT_API_KEY',
    'LIVEKIT_API_SECRET',
    'CALLING_TELEPHONY_ENABLED',
    'CALLING_PSTN_PILOT_MODE',
    'CALLING_DISPATCH_MODE',
    ...CLOUD_TELEPHONY_ISOLATED_KEYS,
  ]);

  const campaignLocked = targetEnv?.VOICE_CAMPAIGN_LOCK_LIMITS === 'true';
  const lockedCampaignKeys = new Set([
    'VOICE_PROVIDER_PROFILE',
    'CALLING_LLM_ENABLED',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'LIVE_BUDGET_LIMIT_INR',
    'LIVE_BUDGET_MAX_ATTEMPTS',
    'LIVE_BUDGET_MAX_CONCURRENT',
    'LIVE_BUDGET_MAX_DURATION_SEC',
    'LIVE_BUDGET_MAX_AUDIO_SEC',
    'LIVE_BUDGET_MAX_TTS_CHARS',
    'LIVE_BUDGET_MAX_RETRIES',
    'LIVE_BUDGET_MAX_LLM_REQUESTS',
    'LIVE_BUDGET_SESSION_RESERVATION_INR',
    'LIVE_BUDGET_GST_RATE_PCT',
    'VOICE_CAMPAIGN_ID',
    'VOICE_CAMPAIGN_BLOCK_DIAGNOSTICS',
    'VOICE_BUDGET_LEDGER_PATH',
  ]);
  const loadedKeys = [];
  for (const [key, value] of entries.entries()) {
    if (protectLocalLab && blockedInLab.has(key)) continue;
    if (campaignLocked && lockedCampaignKeys.has(key)) continue;
    if (targetEnv[key] === undefined || targetEnv[key] === '' || (overrideSet && overrideSet.has(key) && value !== '')) {
      targetEnv[key] = value;
      loadedKeys.push(key);
    }
  }

  const wantsOpenAiHybrid =
    String(targetEnv?.VOICE_PROVIDER_PROFILE || '').trim().toUpperCase() === 'SARVAM_OPENAI_HYBRID' ||
    targetEnv?.CALLING_LLM_ENABLED === 'true' ||
    targetEnv?.NORTHSTAR_LOAD_OPENAI_HYBRID_ENV === 'true';
  const openAiEnvPath = resolveDefaultOpenAiHybridEnvPath(targetEnv);
  if (wantsOpenAiHybrid && existsSync(openAiEnvPath)) {
    const openAiEntries = parseEnvFileKeysOnly(openAiEnvPath);
    const allowedOpenAiSet = new Set(OPENAI_HYBRID_CONFIG_KEYS);
    for (const [key, value] of openAiEntries.entries()) {
      if (!allowedOpenAiSet.has(key)) continue;
      if ((targetEnv[key] === undefined || targetEnv[key] === '') && value !== '') {
        targetEnv[key] = value;
        loadedKeys.push(key);
      }
    }
  }
  return Object.freeze({
    envFilePath: effectivePath,
    fileExists: typeof effectivePath === 'string' && existsSync(effectivePath),
    openAiEnvPath,
    openAiEnvExists: existsSync(openAiEnvPath),
    loadedKeyNames: Object.freeze(loadedKeys),
  });
}

/**
 * Builds an isolated environment snapshot for one of the four runtime profiles WITHOUT mutating `process.env`.
 *
 * Precedence & Isolation Rules:
 * - `LOCAL_DEV` / `LOCAL_VOICE_LAB`: Reuses `server/.env` + `voice-lab.env` + `voice-service/.env` (`SARVAM_*` only),
 *   NEVER reads `voice-pilot.env`, and forces `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`,
 *   `CALLING_DISPATCH_MODE=DRY_RUN`.
 * - `CLOUD_PREFLIGHT`: Reuses `SARVAM_*` from `voice-service/.env` and internal HMAC secrets from `server/.env` /
 *   `voice-lab.env` (excluding local `ws://127.0.0.1` `LIVEKIT_*`), overlays `voice-pilot.env`, and hard-locks
 *   `CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`.
 * - `AUTHORIZED_PSTN_PILOT`: Same credential sources as `CLOUD_PREFLIGHT`, preserving pilot flags from `voice-pilot.env`
 *   only when explicit operator authorization (`authorizeLivePilot === true`) is supplied.
 */
export function buildIsolatedProfileEnv({
  profile = VoiceEnvironmentProfile.LOCAL_DEV,
  baseEnv = {},
  voiceEnvPath = undefined,
  serverEnvPath = undefined,
  voiceLabEnvPath = undefined,
  pilotEnvPath = undefined,
  openAiEnvPath = undefined,
  authorizeLivePilot = false,
} = {}) {
  const normalizedProfile = Object.values(VoiceEnvironmentProfile).includes(profile)
    ? profile
    : VoiceEnvironmentProfile.LOCAL_DEV;
  const resolvedPaths = resolveAuthorizedCredentialPaths({ baseEnv });
  const effectiveVoiceEnvPath = voiceEnvPath !== undefined ? voiceEnvPath : resolvedPaths.voiceEnvPath;
  const effectiveServerEnvPath = serverEnvPath !== undefined ? serverEnvPath : resolvedPaths.serverEnvPath;
  const effectiveVoiceLabEnvPath = voiceLabEnvPath !== undefined ? voiceLabEnvPath : resolvedPaths.voiceLabEnvPath;
  const resolvedPilotPath = pilotEnvPath || resolveDefaultPilotEnvPath(baseEnv);
  const resolvedOpenAiPath = openAiEnvPath || resolveDefaultOpenAiHybridEnvPath(baseEnv);

  const serverMap = parseEnvFileKeysOnly(effectiveServerEnvPath);
  const labMap = parseEnvFileKeysOnly(effectiveVoiceLabEnvPath);
  const voiceMap = parseEnvFileKeysOnly(effectiveVoiceEnvPath);
  const pilotMap = (normalizedProfile === VoiceEnvironmentProfile.CLOUD_PREFLIGHT ||
    normalizedProfile === VoiceEnvironmentProfile.AUTHORIZED_PSTN_PILOT)
    ? parseEnvFileKeysOnly(resolvedPilotPath)
    : new Map();

  const out = {};
  const reusedFromLocal = [];
  const loadedFromPilot = [];

  // 1. Internal HMAC secrets (reused without duplication across all profiles)
  for (const internalKey of ['CALLING_WEBHOOK_SECRET', 'CALLING_EVIDENCE_SECRET', 'NORTHSTAR_BACKEND_URL']) {
    const val = baseEnv[internalKey] || serverMap.get(internalKey) || labMap.get(internalKey) || '';
    if (val) {
      out[internalKey] = val;
      reusedFromLocal.push(internalKey);
    }
  }

  // 2. Sarvam & model profile settings from `voice-service/.env` (reused without duplication)
  for (const sarvamKey of VOICE_DOTENV_AUTHORITATIVE_KEYS) {
    const val = baseEnv[sarvamKey] ?? voiceMap.get(sarvamKey) ?? '';
    if (val !== '') {
      out[sarvamKey] = String(val);
      reusedFromLocal.push(sarvamKey);
    }
  }

  // 2b. Optional isolated private OpenAI hybrid config (loaded only when hybrid profile is requested)
  const hybridRequested =
    String(out.VOICE_PROVIDER_PROFILE || baseEnv.VOICE_PROVIDER_PROFILE || '').trim().toUpperCase() === 'SARVAM_OPENAI_HYBRID' ||
    out.CALLING_LLM_ENABLED === 'true' ||
    baseEnv.NORTHSTAR_LOAD_OPENAI_HYBRID_ENV === 'true';
  if (hybridRequested && existsSync(resolvedOpenAiPath)) {
    const openAiMap = parseEnvFileKeysOnly(resolvedOpenAiPath);
    for (const oaiKey of OPENAI_HYBRID_CONFIG_KEYS) {
      const candidate = baseEnv[oaiKey] ?? out[oaiKey] ?? openAiMap.get(oaiKey) ?? '';
      if (candidate !== '' && !out[oaiKey]) {
        out[oaiKey] = String(candidate);
      }
    }
  }

  if (normalizedProfile === VoiceEnvironmentProfile.LOCAL_DEV ||
      normalizedProfile === VoiceEnvironmentProfile.LOCAL_VOICE_LAB) {
    for (const lkLocalKey of ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) {
      const candidate = baseEnv[lkLocalKey] || labMap.get(lkLocalKey) || '';
      if (candidate) out[lkLocalKey] = candidate;
    }
    if (!isValidLocalLiveKitUrl(out.LIVEKIT_URL)) {
      out.LIVEKIT_URL = 'ws://127.0.0.1:7880';
    }
    out.VOICE_ENV_PROFILE = normalizedProfile;
    out.CALLING_PROVIDER = 'SANDBOX';
    out.CALLING_DISPATCH_MODE = 'DRY_RUN';
    out.CALLING_TELEPHONY_ENABLED = 'false';
    out.CALLING_PSTN_PILOT_MODE = 'false';
    out.VOICE_LAB_ENABLED = normalizedProfile === VoiceEnvironmentProfile.LOCAL_VOICE_LAB ? 'true' : 'false';
  } else {
    // Cloud Preflight or Authorized PSTN Pilot: NEVER inherit local loopback `ws://127.0.0.1:7880` LiveKit keys!
    for (const [k, v] of pilotMap.entries()) {
      if (v !== '') {
        out[k] = v;
        loadedFromPilot.push(k);
      } else if (!(k in out)) {
        out[k] = '';
      }
    }
    // Allow explicit `baseEnv` overrides in unit tests / controlled CLI invocations
    for (const [k, v] of Object.entries(baseEnv)) {
      if (v !== undefined && v !== null && !['VOICE_LAB_ENABLED'].includes(k)) {
        out[k] = String(v);
      }
    }
    out.VOICE_ENV_PROFILE = normalizedProfile;
    out.VOICE_LAB_ENABLED = 'false';

    if (normalizedProfile === VoiceEnvironmentProfile.CLOUD_PREFLIGHT || !authorizeLivePilot) {
      // Read-only preflight hard-locks all dialing & live spend flags OFF
      out.CALLING_PROVIDER = 'SANDBOX';
      out.CALLING_DISPATCH_MODE = 'DRY_RUN';
      out.CALLING_TELEPHONY_ENABLED = 'false';
      out.CALLING_PSTN_PILOT_MODE = 'false';
    }
  }

  return Object.freeze({
    profile: normalizedProfile,
    pilotEnvPath: resolvedPilotPath,
    pilotEnvExists: existsSync(resolvedPilotPath),
    openAiEnvPath: resolvedOpenAiPath,
    openAiEnvExists: existsSync(resolvedOpenAiPath),
    voiceEnvPath: effectiveVoiceEnvPath,
    voiceEnvExists: existsSync(effectiveVoiceEnvPath),
    credentialSources: Object.freeze({
      voiceEnv: voiceEnvPath !== undefined ? (existsSync(effectiveVoiceEnvPath) ? 'EXPLICIT_OVERRIDE' : 'MISSING') : resolvedPaths.voiceEnvSource,
      serverEnv: serverEnvPath !== undefined ? (existsSync(effectiveServerEnvPath) ? 'EXPLICIT_OVERRIDE' : 'MISSING') : resolvedPaths.serverEnvSource,
      voiceLabEnv: voiceLabEnvPath !== undefined ? (existsSync(effectiveVoiceLabEnvPath) ? 'EXPLICIT_OVERRIDE' : 'MISSING') : resolvedPaths.voiceLabEnvSource,
      pilotEnv: resolvedPaths.pilotEnvSource,
      openAiEnv: resolvedPaths.openAiEnvSource,
      primaryCheckoutReferenceUsed: (
        (voiceEnvPath === undefined && resolvedPaths.voiceEnvSource === 'PRIMARY_CHECKOUT_REFERENCE') ||
        (serverEnvPath === undefined && resolvedPaths.serverEnvSource === 'PRIMARY_CHECKOUT_REFERENCE') ||
        (voiceLabEnvPath === undefined && resolvedPaths.voiceLabEnvSource === 'PRIMARY_CHECKOUT_REFERENCE')
      ),
    }),
    reusedLocalKeyNames: Object.freeze([...new Set(reusedFromLocal)]),
    loadedPilotKeyNames: Object.freeze([...new Set(loadedFromPilot)]),
    env: Object.freeze(out),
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
 * Audits credential readiness across all operational categories, returning ONLY variable names
 * and boolean validity flags (zero secret values).
 */
export function inspectCredentialReadiness(
  env = process.env,
  { voiceEnvPath = DEFAULT_VOICE_ENV_PATH, openAiEnvPath = undefined } = {},
) {
  const providerProfile = (env.VOICE_PROVIDER_PROFILE || 'SARVAM_ONLY').trim().toUpperCase();
  const llmExplicitlyEnabled = providerProfile === 'SARVAM_OPENAI_HYBRID' ||
    env.CALLING_LLM_ENABLED === 'true' ||
    (env.LLM_PROVIDER && env.LLM_PROVIDER.toLowerCase() === 'openai');
  const resolvedOpenAiPath = openAiEnvPath || resolveDefaultOpenAiHybridEnvPath(env);
  const openAiFileMap = existsSync(resolvedOpenAiPath) ? parseEnvFileKeysOnly(resolvedOpenAiPath) : new Map();

  const wsUrl = (env.LIVEKIT_URL || '').trim();
  const isLiveKitCloudUrl = isValidLiveKitCloudUrl(wsUrl);
  const isLocalLoopbackUrl = isValidLocalLiveKitUrl(wsUrl);

  const lkUrlCheck = classifySecretValue(wsUrl, { minLength: 10 });
  const lkKeyCheck = classifySecretValue(env.LIVEKIT_API_KEY, { minLength: 6 });
  const lkSecretCheck = classifySecretValue(env.LIVEKIT_API_SECRET, { minLength: 24 });
  const sarvamCheck = classifySecretValue(env.SARVAM_API_KEY, { minLength: 8 });
  const openaiRawKey = env.OPENAI_API_KEY || openAiFileMap.get('OPENAI_API_KEY') || '';
  const openaiCheck = classifySecretValue(openaiRawKey, { minLength: 12 });
  const configuredOpenAiModel = (env.OPENAI_MODEL || openAiFileMap.get('OPENAI_MODEL') || 'gpt-6-luna').trim();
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
  const cloudLiveKitReady = isLiveKitCloudUrl && lkKeyCheck.valid && lkSecretCheck.valid;
  const sarvamOnlyLiveReady = (localLiveKitReady || cloudLiveKitReady) && sarvamCheck.valid && whCheck.valid && evDistinct;

  return Object.freeze({
    providerProfile,
    llmEnabled: llmExplicitlyEnabled,
    configuredOpenAiModel,
    openAiHybridEnvPath: resolvedOpenAiPath,
    openAiHybridEnvPresent: existsSync(resolvedOpenAiPath),
    openAiCredentialsReady: openaiCheck.valid,
    voiceEnvFilePath: voiceEnvPath,
    voiceEnvFilePresent: existsSync(voiceEnvPath),
    localLiveKitWithoutCloudOrSipReady: localLiveKitReady,
    cloudLiveKitCredentialsValid: cloudLiveKitReady,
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
