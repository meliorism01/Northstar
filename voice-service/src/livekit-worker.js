/**
 * NORTHSTAR LiveKit Voice Worker (Sarvam AI Saaras v3 STT + Bulbul v3 TTS + OpenAI LLM).
 *
 * Production runtime entry (`runWorkerEntry`) is exported for deterministic provider-free
 * integration testing using streaming speech/LLM/TTS/room adapters without modifying behavior.
 */
import { fileURLToPath } from 'node:url';
import {
  closing,
  createDialogue,
  postOutcomeWebhook,
  postRecipientContextWebhook,
  readDispatch,
  verificationAgent,
} from '../profiles/northstar-cod-verify/agent.js';
import { createSessionTelemetry } from './lib/telemetry.js';

function validSecret(secret) {
  return typeof secret === 'string' && secret.length >= 32 && !secret.startsWith('northstar-dev-');
}

export function buildSTT(lang, plugins, env = process.env) {
  if (lang === 'en-IN') {
    return new plugins.openai.STT({ model: env.OPENAI_STT_MODEL || 'gpt-4o-transcribe', language: 'en', detectLanguage: false });
  }
  return new plugins.sarvam.STT({ model: 'saaras:v3', languageCode: lang || 'hi-IN' });
}

export function buildTTS(lang, plugins, env = process.env) {
  if ((env.TTS_PROVIDER || 'sarvam').toLowerCase() === 'elevenlabs' && env.ELEVENLABS_VOICE_ID) {
    return new plugins.elevenlabs.TTS({
      voiceId: env.ELEVENLABS_VOICE_ID,
      model: env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5',
      language: lang,
      encoding: 'pcm_8000',
    });
  }
  return new plugins.sarvam.TTS({
    model: 'bulbul:v3',
    speaker: env.SARVAM_SPEAKER || 'neha',
    targetLanguageCode: lang || 'hi-IN',
    pace: 1.0,
    sampleRate: 8000,
  });
}

/**
 * Executes one complete LiveKit job session from dispatch authentication through recipient
 * verification, conversational Q&A, interruption management, backend outcome delivery,
 * guaranteed closing playback (bounded by closingTimeoutMs), and room resource cleanup.
 */
export async function runWorkerEntry(jobCtx, deps = {}) {
  const env = deps.env || process.env;
  const nowMs = deps.nowMs || (() => performance.now());
  const backendBaseUrl = env.NORTHSTAR_BACKEND_URL || 'http://127.0.0.1:8080';
  const webhookSecret = env.CALLING_WEBHOOK_SECRET || '';
  const evidenceSecret = env.CALLING_EVIDENCE_SECRET || '';
  const sessionDeadlineMs = deps.sessionDeadlineMs ?? 150_000;
  const classifyTimeoutMs = deps.classifyTimeoutMs ?? 12_000;
  const closingTimeoutMs = deps.closingTimeoutMs ?? 8_000;
  const send = deps.send || fetch;
  const wait = deps.wait;

  await jobCtx.connect();
  const roomName = jobCtx.room.name;
  const ctx = readDispatch(jobCtx.job.metadata, roomName, webhookSecret, env.CALLING_PROVIDER_ACCOUNT);
  await jobCtx.waitForParticipant(ctx.providerCallId);
  const { lang } = ctx;

  const telemetry = deps.telemetry || createSessionTelemetry(ctx, nowMs);
  const voiceMod = deps.voice;
  const toolFn = deps.tool;
  const plugins = deps.plugins;

  const session = deps.createSession
    ? deps.createSession({ ctx, lang, vad: jobCtx.proc?.userData?.vad })
    : new voiceMod.AgentSession({
      vad: jobCtx.proc.userData.vad,
      stt: buildSTT(lang, plugins, env),
      llm: new plugins.openai.LLM({
        model: env.OPENAI_MODEL || 'gpt-4o-mini',
        temperature: 0.1,
        maxTokens: 90,
        toolChoice: 'required',
      }),
      tts: buildTTS(lang, plugins, env),
      turnDetection: new plugins.livekit.turnDetector.MultilingualModel(),
      preemptiveGeneration: false,
      minInterruptionWords: 2,
    });

  let activeSpeech = null;
  let speechSeq = 0;
  let participantConnected = true;
  let cleanedUp = false;
  let sessionDeadline = null;
  let classifyDeadline = null;
  let resolveCompletion;
  const completionPromise = new Promise(resolve => { resolveCompletion = resolve; });

  async function interruptActiveSpeech(detectedAtMs = nowMs()) {
    if (!activeSpeech || !activeSpeech.interruptible || activeSpeech.done) return null;
    activeSpeech.interrupted = true;
    try {
      if (typeof activeSpeech.handle?.interrupt === 'function') {
        await activeSpeech.handle.interrupt();
      } else if (typeof session.interrupt === 'function') {
        await session.interrupt();
      }
    } catch {
      // Ignore best-effort interruption errors on already-finished handles
    }
    const stoppedAtMs = nowMs();
    return dialogue.notifyInterrupted(detectedAtMs, stoppedAtMs);
  }

  async function speak(text, meta = {}) {
    if (!participantConnected) return false;
    const speechId = ++speechSeq;
    const interruptible = Boolean(meta.interruptible);
    const ttsRequestedAtMs = nowMs();
    let firstAudioFrameAtMs = null;
    let playoutStartedAtMs = null;
    let browserFirstFrameAtMs = null;

    const handle = session.say(text, {
      allowInterruptions: interruptible,
      onFirstAudioFrame: ts => {
        firstAudioFrameAtMs = typeof ts === 'number' ? ts : nowMs();
        playoutStartedAtMs = firstAudioFrameAtMs;
      },
      onBrowserAudioFrame: ts => {
        browserFirstFrameAtMs = typeof ts === 'number' ? ts : nowMs();
      },
    });

    const tracker = { speechId, handle, interruptible, interrupted: false, done: false };
    activeSpeech = tracker;
    try {
      await handle.waitForPlayout();
      tracker.done = true;
      const playoutCompletedAtMs = nowMs();
      if (firstAudioFrameAtMs === null) {
        firstAudioFrameAtMs = ttsRequestedAtMs;
        playoutStartedAtMs = ttsRequestedAtMs;
      }
      telemetry.recordSpeechPlayout({
        speechId,
        turnEpoch: meta.turnEpoch ?? null,
        kind: meta.kind || 'PROMPT',
        ttsRequestedAtMs,
        firstAudioFrameAtMs,
        playoutStartedAtMs,
        playoutCompletedAtMs,
        interrupted: tracker.interrupted || Boolean(handle.interrupted),
        browserFirstFrameAtMs,
        browserPlaybackMode: browserFirstFrameAtMs !== null ? 'SIMULATED_BROWSER_SINK' : 'UNMEASURED_OFFLINE',
      });
      return !(tracker.interrupted || Boolean(handle.interrupted));
    } catch {
      tracker.done = true;
      return false;
    } finally {
      if (activeSpeech === tracker) activeSpeech = null;
    }
  }

  async function cleanupResources() {
    if (cleanedUp) return;
    cleanedUp = true;
    const cleanupStart = nowMs();
    clearTimeout(sessionDeadline);
    clearTimeout(classifyDeadline);
    try {
      if (typeof session.close === 'function') await session.close();
    } catch {
      // Best-effort local session close
    }
    try {
      const deleteRoom = deps.deleteRoom || (async targetRoom => {
        const { RoomServiceClient } = await import('livekit-server-sdk');
        const rooms = new RoomServiceClient(env.LIVEKIT_URL, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
        await rooms.deleteRoom(targetRoom);
      });
      await deleteRoom(roomName);
    } catch {
      console.warn('[voice] Room cleanup failed');
    }
    telemetry.recordSessionCleanup(cleanupStart, nowMs());
  }

  const verifyRecipient = deps.verifyRecipient !== undefined
    ? deps.verifyRecipient
    : (validSecret(evidenceSecret) && validSecret(webhookSecret) && evidenceSecret !== webhookSecret
      ? req => postRecipientContextWebhook(req, {
        backendBaseUrl, webhookSecret, evidenceSecret, send, telemetry, nowMs,
      })
      : null);

  const dialogue = createDialogue(
    ctx,
    proposal => postOutcomeWebhook(proposal, {
      backendBaseUrl, webhookSecret, evidenceSecret, send, ...(wait ? { wait } : {}), telemetry, nowMs,
    }),
    (result, outcome, actionType) => {
      clearTimeout(sessionDeadline);
      clearTimeout(classifyDeadline);
      // Schedule outside current tool execution so terminal closing playback never deadlocks tool resolution.
      setImmediate(async () => {
        try {
          const spoken = outcome !== 'NO_ANSWER' && participantConnected
            ? closing(result, dialogue.activeLanguage(), actionType)
            : '';
          if (spoken) {
            await Promise.race([
              speak(spoken, { kind: 'CLOSING', interruptible: false }),
              new Promise(r => setTimeout(r, closingTimeoutMs)),
            ]);
          }
        } catch {
          console.warn('[voice] Closing playback failed');
        }
        await cleanupResources();
        resolveCompletion({
          result,
          outcome,
          actionType,
          snapshot: dialogue.snapshot(),
          telemetry: dialogue.telemetryReport(),
        });
      });
    },
    {
      verifyRecipient,
      telemetry,
      nowMs,
      retainCustomerLanguage: env.CALLING_RETAIN_LANGUAGE !== 'false',
      ...(deps.maxIdentityRetries !== undefined ? { maxIdentityRetries: deps.maxIdentityRetries } : {}),
      ...(deps.maxClarifications !== undefined ? { maxClarifications: deps.maxClarifications } : {}),
      ...(deps.maxQuestions !== undefined ? { maxQuestions: deps.maxQuestions } : {}),
      ...(deps.maxTotalTurns !== undefined ? { maxTotalTurns: deps.maxTotalTurns } : {}),
    },
  );

  if (typeof jobCtx.room?.on === 'function') {
    jobCtx.room.on('participantDisconnected', participant => {
      if (!participant || participant.identity === ctx.providerCallId) {
        participantConnected = false;
        void (async () => {
          await interruptActiveSpeech(nowMs());
          const snap = dialogue.snapshot();
          if (snap.state !== 'CLOSING' && snap.state !== 'COMPLETED' && snap.state !== 'TERMINATED') {
            await dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
          } else {
            dialogue.notifyDisconnected();
            await cleanupResources();
            resolveCompletion({
              result: snap.finalAuthorizedOutcome?.workerResult || 'DISCONNECTED',
              outcome: snap.finalAuthorizedOutcome?.proposedOutcome || 'UNCERTAIN',
              actionType: snap.finalAuthorizedOutcome?.actionType || null,
              snapshot: dialogue.snapshot(),
              telemetry: dialogue.telemetryReport(),
            });
          }
        })();
      }
    });
  }

  if (typeof session.on === 'function') {
    session.on('user_speech_started', evt => {
      void interruptActiveSpeech(evt?.atMs ?? nowMs());
    });
  }

  const agent = verificationAgent(voiceMod, toolFn, dialogue, speak, {
    classifyTimeoutMs,
    fastPath: env.CALLING_FAST_PATH_ENABLED !== 'false',
    onClassifyArm: timer => {
      clearTimeout(classifyDeadline);
      classifyDeadline = timer;
    },
  });

  try {
    await session.start({
      agent,
      room: jobCtx.room,
      record: false,
      inputOptions: { participantIdentity: ctx.providerCallId, textEnabled: false },
      outputOptions: { transcriptionEnabled: false },
    });
  } catch (err) {
    dialogue.notifyDisconnected();
    await cleanupResources();
    throw err;
  }

  sessionDeadline = setTimeout(() => {
    void dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'WATCHDOG' });
  }, sessionDeadlineMs);

  await dialogue.ask(speak);
  return {
    dialogue,
    agent,
    session,
    interruptActiveSpeech,
    completion: completionPromise,
  };
}

export async function createLiveKitAgentDefinition(loadModules = null) {
  const [agentsMod, silero, livekit, sarvam, elevenlabs, openai] = loadModules
    ? await loadModules()
    : await Promise.all([
      import('@livekit/agents'),
      import('@livekit/agents-plugin-silero'),
      import('@livekit/agents-plugin-livekit'),
      import('@livekit/agents-plugin-sarvam'),
      import('@livekit/agents-plugin-elevenlabs'),
      import('@livekit/agents-plugin-openai'),
    ]);
  const { cli, defineAgent, llm, ServerOptions, voice } = agentsMod;
  const definition = defineAgent({
    prewarm: async proc => {
      proc.userData.vad = await silero.VAD.load({ sampleRate: 8000, minSilenceDuration: 400 });
    },
    entry: async jobCtx => {
      await runWorkerEntry(jobCtx, {
        voice,
        tool: llm.tool,
        plugins: { silero, livekit, sarvam, elevenlabs, openai },
      });
    },
  });
  return { cli, definition, ServerOptions };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { cli, ServerOptions } = await createLiveKitAgentDefinition();
  cli.runApp(
    new ServerOptions({
      agent: fileURLToPath(import.meta.url),
      agentName: process.env.LIVEKIT_AGENT_NAME || 'northstar-cod-agent',
      host: process.env.LIVEKIT_AGENT_HTTP_HOST || '127.0.0.1',
    }),
  );
}
