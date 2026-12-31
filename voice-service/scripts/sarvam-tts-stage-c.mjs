#!/usr/bin/env node
/**
 * Stage C — Standalone Minimal Sarvam TTS Diagnostic (Zero LiveKit / Zero Mic / Zero STT / Zero LLM).
 *
 * Synthesizes one bounded diagnostic sentence:
 *   "Namaste, main Kaveri Crafts ki AI assistant hoon."
 * (49 characters -> INR 0.098 on Bulbul v4 Flash at INR 2.00 / 1,000 chars)
 * and writes a validated playable 16-bit PCM RIFF `.wav` file.
 *
 * Safety invariant:
 * - Refuses to execute cloud billable inference unless `--authorize-live-spend` is explicitly passed.
 * - Supports `--mode ws` (streaming adapter), `--mode rest` (official REST API), or `--mode compare` (both).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVoiceServiceEnvFile, VOICE_DOTENV_AUTHORITATIVE_KEYS } from '../src/lib/env-loader.js';
import {
  DEFAULT_BULBUL_V4_SPEAKER,
  DEFAULT_SARVAM_TTS_MODEL,
  runSarvamStageCDiagnostic,
  STAGE_C_DIAGNOSTIC_SENTENCE,
} from '../src/lib/sarvam-adapters.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
loadVoiceServiceEnvFile(resolve(__dirname, '../.env'), process.env, {
  overrideKeys: VOICE_DOTENV_AUTHORITATIVE_KEYS,
});

function parseArgs(argv) {
  const opts = {
    mode: 'ws',
    authorizeLiveSpend: false,
    outPath: resolve(__dirname, '../.data/diagnostics/sarvam-stage-c.wav'),
    baseHttpUrl: process.env.SARVAM_BASE_HTTP_URL || 'https://api.sarvam.ai',
    baseWsUrl: process.env.SARVAM_BASE_WS_URL || 'wss://api.sarvam.ai',
    text: STAGE_C_DIAGNOSTIC_SENTENCE,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--authorize-live-spend') opts.authorizeLiveSpend = true;
    else if (arg === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outPath = resolve(argv[++i]);
    else if (arg === '--base-http-url' && argv[i + 1]) opts.baseHttpUrl = argv[++i];
    else if (arg === '--base-ws-url' && argv[i + 1]) opts.baseWsUrl = argv[++i];
    else if (arg === '--text' && argv[i + 1]) opts.text = argv[++i];
  }
  return opts;
}

const cliOpts = parseArgs(process.argv.slice(2));
const model = process.env.SARVAM_TTS_MODEL || DEFAULT_SARVAM_TTS_MODEL;
const speaker = process.env.SARVAM_SPEAKER || DEFAULT_BULBUL_V4_SPEAKER;

try {
  const diag = await runSarvamStageCDiagnostic({
    apiKey: process.env.SARVAM_API_KEY || '',
    text: cliOpts.text,
    mode: cliOpts.mode,
    model,
    speaker,
    targetLanguageCode: 'hi-IN',
    sampleRate: 24000,
    baseHttpUrl: cliOpts.baseHttpUrl,
    baseWsUrl: cliOpts.baseWsUrl,
    authorizeLiveSpend: cliOpts.authorizeLiveSpend,
  });

  mkdirSync(dirname(cliOpts.outPath), { recursive: true });
  writeFileSync(cliOpts.outPath, diag.wavBuffer);

  const { wavBuffer: _omitted, ...summary } = diag;
  console.log(JSON.stringify({ ...summary, savedWavPath: cliOpts.outPath }, null, 2));
} catch (err) {
  console.error(JSON.stringify({
    ok: false,
    code: err?.code || 'STAGE_C_FAILED',
    message: err?.message || String(err),
    details: err?.details || null,
  }, null, 2));
  process.exit(1);
}
