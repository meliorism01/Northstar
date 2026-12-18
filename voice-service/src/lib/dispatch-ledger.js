import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// One durable local volume per provider account. Never place on a shared network filesystem.
export function openLedger(path, account, mode, secret) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS dispatch (
      account TEXT NOT NULL, tenant TEXT NOT NULL, request_key TEXT NOT NULL,
      attempt TEXT NOT NULL, digest TEXT NOT NULL, mode TEXT NOT NULL,
      room TEXT NOT NULL, call_id TEXT NOT NULL, accepted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, PRIMARY KEY(account,tenant,request_key),
      UNIQUE(account,attempt)
    ) STRICT;`);
  const find = db.prepare('SELECT * FROM dispatch WHERE account=? AND tenant=? AND request_key=?');
  const insert = db.prepare(`INSERT OR IGNORE INTO dispatch
    (account,tenant,request_key,attempt,digest,mode,room,call_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)`);
  const accept = db.prepare('UPDATE dispatch SET accepted=1 WHERE account=? AND tenant=? AND request_key=?');
  return {
    close: () => db.close(),
    async execute(body, lookup, provider, deadline) {
      const { operation, ...payload } = body;
      const tenant = body.merchantId || 'dry-run';
      const key = body.idempotencyKey;
      const attempt = body.callAttemptId || key;
      const args = [account, tenant, key];
      const digest = createHmac('sha256', secret).update(JSON.stringify(payload, Object.keys(payload).sort())).digest('hex');
      const call = mode === 'LIVE' ? 'voice-' + account + '-' + attempt : 'dryrun-' + randomUUID();
      const room = 'northstar-cod-' + account + '-' + attempt;
      // This insert commits BEFORE any provider await. Only its winner may originate.
      const won = !lookup && insert.run(...args, attempt, digest, mode, room, call, Date.now()).changes === 1;
      const row = find.get(...args);
      if (!row && lookup) return [404, { error: 'UNKNOWN_DISPATCH' }];
      if (!row || row.digest !== digest || row.mode !== mode) return [409, { error: 'KEY_CONFLICT' }];
      const correlation = { callAttemptId: attempt, providerAccount: account, dispatchMode: mode };
      if (!row.accepted) {
        try {
          if (won) {
            if (mode === 'LIVE') await provider.originate(body, row.room, row.call_id, deadline);
          } else if (!lookup || mode !== 'LIVE' || !await provider.present(row.room, row.call_id)) {
            return [503, { ...correlation, error: 'AMBIGUOUS' }];
          }
          accept.run(...args);
        } catch {
          return [503, { ...correlation, error: 'AMBIGUOUS' }];
        }
      }
      return [won ? 202 : 200, { ...correlation, ok: true, accepted: true, deduplicated: !won,
        providerCallId: row.call_id, roomName: row.room }];
    },
  };
}
