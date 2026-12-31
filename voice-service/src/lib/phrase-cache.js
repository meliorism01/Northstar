/**
 * Strictly non-sensitive static phrase audio cache for low-latency playback.
 *
 * Security & privacy invariants:
 * 1. ONLY static template prompt kinds and fixed closing strings are eligible.
 * 2. Grounded prompts containing merchantName, itemSummary, or totalAmount are NEVER cached.
 * 3. Every cached entry must ALSO match an explicit allowlist of static template texts.
 * 4. Stored PCM samples are deep-copied (`Int16Array.from`) so no caller can mutate cached audio,
 *    and each cache hit emits a fresh `ReadableStream<AudioFrame>` with zero cross-tenant leakage.
 */
import { ReadableStream } from 'node:stream/web';

export const STATIC_PROMPT_KINDS = new Set([
  'GREETING_IDENTITY',
  'CLARIFY_IDENTITY',
  'PRE_VERIFY_CALLER_INFO',
  'CONFIRM_COD_GENERIC',
  'ANSWER_CALLER_IDENTITY',
  'ANSWER_DELIVERY',
  'ANSWER_PAYMENT',
  'ANSWER_ORDER_DETAIL_GENERIC',
  'CLARIFY_INTENT',
  'CLARIFY_NEGATED_CANCEL',
  'CLARIFY_CONDITIONAL',
  'HOLD_PATIENTLY',
  'LANGUAGE_SWITCH',
  'AUDIO_ISSUE_REPEAT',
  'SILENCE_CHECK_1',
  'SILENCE_CHECK_2',
  'CLOSING',
]);

export function createStaticPhraseAudioCache({
  allowedStaticTexts = new Set(),
  maxEntries = 64,
  createFrame = null,
} = {}) {
  if (!(allowedStaticTexts instanceof Set)) {
    throw new Error('allowedStaticTexts must be an explicit Set of non-sensitive template strings');
  }
  const store = new Map();
  let hits = 0;
  let misses = 0;
  let blockedDynamic = 0;

  function isEligible(kind, text) {
    if (!STATIC_PROMPT_KINDS.has(kind) || typeof text !== 'string' || !text) {
      blockedDynamic++;
      return false;
    }
    if (!allowedStaticTexts.has(text)) {
      blockedDynamic++;
      return false;
    }
    return true;
  }

  function makeKey({ providerKey, lang, kind, text }) {
    return `${providerKey}|${lang}|${kind}|${text}`;
  }

  function cloneFrameRecord(frame) {
    const pcmCopy = Int16Array.from(frame.data);
    return Object.freeze({
      data: pcmCopy,
      sampleRate: frame.sampleRate,
      channels: frame.channels ?? frame.numChannels ?? 1,
      samplesPerChannel: frame.samplesPerChannel ?? Math.floor(pcmCopy.length / (frame.channels ?? 1)),
    });
  }

  function materializeFrame(record) {
    const pcm = Int16Array.from(record.data);
    if (typeof createFrame === 'function') {
      return createFrame(pcm, record.sampleRate, record.channels, record.samplesPerChannel);
    }
    return {
      data: pcm,
      sampleRate: record.sampleRate,
      channels: record.channels,
      samplesPerChannel: record.samplesPerChannel,
    };
  }

  return {
    canCache(kind, text) {
      return STATIC_PROMPT_KINDS.has(kind) && typeof text === 'string' && allowedStaticTexts.has(text);
    },

    getStream({ providerKey, lang, kind, text }) {
      if (!isEligible(kind, text)) return null;
      const key = makeKey({ providerKey, lang, kind, text });
      const records = store.get(key);
      if (!records || records.length === 0) {
        misses++;
        return null;
      }
      hits++;
      let index = 0;
      return new ReadableStream({
        pull(controller) {
          if (index >= records.length) {
            controller.close();
            return;
          }
          controller.enqueue(materializeFrame(records[index++]));
        },
      });
    },

    putFrames({ providerKey, lang, kind, text, frames }) {
      if (!isEligible(kind, text) || !Array.isArray(frames) || frames.length === 0) {
        return false;
      }
      const key = makeKey({ providerKey, lang, kind, text });
      if (!store.has(key) && store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        store.delete(oldestKey);
      }
      store.set(key, Object.freeze(frames.map(cloneFrameRecord)));
      return true;
    },

    stats() {
      const totalLookups = hits + misses;
      return Object.freeze({
        entries: store.size,
        hits,
        misses,
        blockedDynamic,
        hitRate: totalLookups > 0 ? Number((hits / totalLookups).toFixed(4)) : 0,
      });
    },

    clear() {
      store.clear();
    },
  };
}
