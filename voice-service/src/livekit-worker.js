/**
 * NORTHSTAR LiveKit Voice Worker (Sarvam AI Saaras v3 STT + Bulbul v3 TTS + OpenAI LLM).
 * Adapted from ai-voice-agent (MIT License) and wired to NORTHSTAR's signed
 * Spring Boot webhook contract (zero local Prisma database state).
 */
import { fileURLToPath } from 'node:url';
import { cli, defineAgent, llm, ServerOptions, voice } from '@livekit/agents';
import * as silero from '@livekit/agents-plugin-silero';
import * as livekit from '@livekit/agents-plugin-livekit';
import * as sarvam from '@livekit/agents-plugin-sarvam';
import * as elevenlabs from '@livekit/agents-plugin-elevenlabs';
import * as openai from '@livekit/agents-plugin-openai';
import { RoomServiceClient } from 'livekit-server-sdk';
import {
  closing, createDialogue, postOutcomeWebhook, readDispatch, verificationAgent,
} from '../profiles/northstar-cod-verify/agent.js';

const BACKEND_BASE_URL = process.env.NORTHSTAR_BACKEND_URL || 'http://127.0.0.1:8080';
const WEBHOOK_SECRET = process.env.CALLING_WEBHOOK_SECRET || '';

function buildSTT(lang) {
  if (lang === 'en-IN') {
    return new openai.STT({ model: 'gpt-4o-transcribe', language: 'en', detectLanguage: false });
  }
  return new sarvam.STT({ model: 'saaras:v3', languageCode: lang || 'hi-IN' });
}

function buildTTS(lang) {
  if ((process.env.TTS_PROVIDER || 'sarvam').toLowerCase() === 'elevenlabs' && process.env.ELEVENLABS_VOICE_ID) {
    return new elevenlabs.TTS({
      voiceId: process.env.ELEVENLABS_VOICE_ID,
      model: process.env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5',
      language: lang,
      encoding: 'pcm_8000',
    });
  }
  return new sarvam.TTS({
    model: 'bulbul:v3',
    speaker: process.env.SARVAM_SPEAKER || 'neha',
    targetLanguageCode: lang || 'hi-IN',
    pace: 1.0,
    sampleRate: 8000,
  });
}

export default defineAgent({
  prewarm: async (proc) => {
    proc.userData.vad = await silero.VAD.load({ sampleRate: 8000, minSilenceDuration: 400 });
  },
  entry: async (jobCtx) => {
    await jobCtx.connect();
    const roomName = jobCtx.room.name;
    const ctx = readDispatch(jobCtx.job.metadata, roomName, WEBHOOK_SECRET);
    await jobCtx.waitForParticipant(ctx.providerCallId);
    const { lang } = ctx;

    const session = new voice.AgentSession({
      vad: jobCtx.proc.userData.vad,
      stt: buildSTT(lang),
      llm: new openai.LLM({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        temperature: 0.1,
        maxTokens: 90,
        toolChoice: 'required',
      }),
      tts: buildTTS(lang),
      turnDetection: new livekit.turnDetector.MultilingualModel(),
      preemptiveGeneration: false,
      minInterruptionWords: 2,
    });

    const speak = text => session.say(text, { allowInterruptions: false }).waitForPlayout();
    let deadline;
    let classifyDeadline;
    const dialogue = createDialogue(ctx,
      proposal => postOutcomeWebhook(proposal, {
        backendBaseUrl: BACKEND_BASE_URL, webhookSecret: WEBHOOK_SECRET,
        evidenceSecret: process.env.CALLING_EVIDENCE_SECRET,
      }),
      (result, outcome) => {
        clearTimeout(deadline);
        clearTimeout(classifyDeadline);
        console.info('[voice] outcome delivery', result);
        // Schedule outside the current tool execution so playback cannot deadlock the tool.
        setImmediate(async () => {
          try {
            const spoken = outcome !== 'NO_ANSWER' ? closing(result, lang) : '';
            if (spoken) await speak(spoken);
          } catch {
            console.warn('[voice] Closing playback failed');
          }
          try {
            const rooms = new RoomServiceClient(process.env.LIVEKIT_URL, process.env.LIVEKIT_API_KEY,
              process.env.LIVEKIT_API_SECRET);
            await rooms.deleteRoom(roomName);
          } catch {
            console.warn('[voice] Room cleanup failed');
          }
        });
      });

    const agent = verificationAgent(voice, llm.tool, dialogue, speak, {
      classifyTimeoutMs: 12_000,
      onClassifyArm: timer => {
        clearTimeout(classifyDeadline);
        classifyDeadline = timer;
      },
    });
    await session.start({
      agent, room: jobCtx.room, record: false,
      inputOptions: { participantIdentity: ctx.providerCallId, textEnabled: false },
      outputOptions: { transcriptionEnabled: false },
    });
    // Absent final speech or no usable model tool goes to review before the carrier deadline.
    deadline = setTimeout(() => void dialogue.propose('UNCERTAIN'), 150_000);
    await dialogue.ask(speak);
  },
});

cli.runApp(
  new ServerOptions({
    agent: fileURLToPath(import.meta.url),
    agentName: process.env.LIVEKIT_AGENT_NAME || 'northstar-cod-agent',
    host: process.env.LIVEKIT_AGENT_HTTP_HOST || '127.0.0.1',
  })
);
