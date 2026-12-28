import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stt } from '@livekit/agents';
import { SarvamStreamingSTT } from '../src/lib/sarvam-adapters.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

class FakeSarvamWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
    queueMicrotask(() => this.emit('open'));
  }
  send(data) { this.sent.push(data); }
  close(code = 1000, reason = '') {
    this.readyState = 3;
    this.emit('close', code, Buffer.from(reason));
  }
  emitJson(obj) { this.emit('message', Buffer.from(JSON.stringify(obj))); }
}

test('Phase 4F: late FINAL_TRANSCRIPT after END_SPEECH preserves monotonic speech timestamps and clears vadSpeechDetected', async () => {
  let ws;
  const sttClient = new SarvamStreamingSTT(
    { apiKey: 'sk_test_phase4f_dummy', languageCode: 'hi-IN', sampleRate: 16000 },
    {
      wsFactory: () => {
        ws = new FakeSarvamWs();
        return ws;
      },
    },
  );
  const stream = sttClient.stream();
  const events = [];
  const reader = (async () => {
    for await (const ev of stream) {
      events.push(ev.type);
      if (ev.type === stt.SpeechEventType.FINAL_TRANSCRIPT) {
        stream.endInput();
        break;
      }
    }
  })();

  await new Promise((r) => setTimeout(r, 25));
  ws.emitJson({ type: 'events', data: { signal_type: 'START_SPEECH' } });
  await new Promise((r) => setTimeout(r, 15));
  ws.emitJson({ type: 'events', data: { signal_type: 'END_SPEECH' } });
  await new Promise((r) => setTimeout(r, 25));
  ws.emitJson({
    type: 'data',
    data: { transcript: 'Mera order confirm hai', language_code: 'hi-IN', is_final: true },
  });
  await reader;
  ws.close();
  await stream.close();

  const stats = sttClient.stats();
  assert.equal(stats.vadSpeechDetected, false);
  assert.ok(stats.lastSpeechStartAtMs !== null && stats.lastSpeechEndAtMs !== null);
  assert.ok(
    stats.lastSpeechStartAtMs <= stats.lastSpeechEndAtMs,
    `expected start (${stats.lastSpeechStartAtMs}) <= end (${stats.lastSpeechEndAtMs})`,
  );
  assert.deepEqual(events, [
    stt.SpeechEventType.START_OF_SPEECH,
    stt.SpeechEventType.END_OF_SPEECH,
    stt.SpeechEventType.FINAL_TRANSCRIPT,
  ]);
});

test('Phase 4F: final-only Sarvam transcript without START_SPEECH/END_SPEECH opens and closes cleanly', async () => {
  let ws;
  const sttClient = new SarvamStreamingSTT(
    { apiKey: 'sk_test_phase4f_dummy', languageCode: 'en-IN', sampleRate: 16000 },
    {
      wsFactory: () => {
        ws = new FakeSarvamWs();
        return ws;
      },
    },
  );
  const stream = sttClient.stream();
  const events = [];
  const reader = (async () => {
    for await (const ev of stream) {
      events.push(ev.type);
      if (ev.type === stt.SpeechEventType.END_OF_SPEECH) {
        stream.endInput();
        break;
      }
    }
  })();

  await new Promise((r) => setTimeout(r, 25));
  ws.emitJson({
    type: 'data',
    data: { transcript: 'Yes confirm please', language_code: 'en-IN', is_final: true },
  });
  await reader;
  ws.close();
  await stream.close();

  const stats = sttClient.stats();
  assert.equal(stats.vadSpeechDetected, false);
  assert.ok(stats.lastSpeechStartAtMs <= stats.lastSpeechEndAtMs);
  assert.deepEqual(events, [
    stt.SpeechEventType.START_OF_SPEECH,
    stt.SpeechEventType.FINAL_TRANSCRIPT,
    stt.SpeechEventType.END_OF_SPEECH,
  ]);
});

test('Phase 4F: livekit-worker defers SIGINT/SIGTERM to cli.runApp graceful drain with bounded shutdownProcessTimeout', () => {
  const src = readFileSync(resolve(__dirname, '../src/livekit-worker.js'), 'utf8');
  assert.ok(src.includes('shutdownProcessTimeout:'), 'expected bounded shutdownProcessTimeout in ServerOptions');
  assert.equal(
    /process\.once\(['"]SIGINT['"],\s*\(\)\s*=>\s*\{\s*cleanupLock\(\);\s*process\.exit\(0\)/.test(src),
    false,
    'SIGINT must not call process.exit(0) before cli.runApp drains child job processes',
  );
  assert.equal(
    /process\.once\(['"]SIGTERM['"],\s*\(\)\s*=>\s*\{\s*cleanupLock\(\);\s*process\.exit\(0\)/.test(src),
    false,
    'SIGTERM must not call process.exit(0) before cli.runApp drains child job processes',
  );
});
