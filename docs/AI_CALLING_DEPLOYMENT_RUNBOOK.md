# NORTHSTAR — AI Calling Deployment & Operations Runbook (Phase 4E)

**Scope:** Reproducible deployment, CI verification, backup/restore, health probes, shutdown, and rollback for the NORTHSTAR AI calling subsystem.  
**Default Safety Posture:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` · `CALLING_PSTN_PILOT_MODE=false` · `CALLING_PILOT_BUDGET_LIMIT_INR=0` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY` · `CALLING_REVIEW_ONLY_MODE=true` (in `prod`).

---

## 1. Environment Separation

| Profile | Purpose | `NODE_ENV` / Spring Profile | Secrets Source | Telephony / Pilot / Voice Lab |
| :--- | :--- | :--- | :--- | :--- |
| `LOCAL_DEV` | Daily coding & unit tests | `development` / `dev` | Local `.env` (gitignored) | All disabled (`SANDBOX` / `DRY_RUN`) |
| `LOCAL_VOICE_LAB` | Browser WebRTC + Sarvam mic tests | `development` / `dev` | `voice-service/.env` + local LiveKit `:7880` | `VOICE_LAB_ENABLED=true`, PSTN `false` |
| `CLOUD_PREFLIGHT` | Read-only LiveKit Cloud + Vobiz checks | `development` / `dev` | `%LOCALAPPDATA%\Northstar\voice-pilot.env` (ACL-restricted) | Zero calls, zero trunk edits |
| `PRODUCTION` | Merchant deployment | `production` / `prod` | Secret Manager / injected env vars (no fallbacks) | `VoiceLab` / `PstnPilot` / `Simulator` **hard-blocked** (`@Profile("!prod")` + `CallingProdSecurityGuard`) |

---

## 2. Container & Docker Compose Deployment

- **Hardened files:**
  - `server/Dockerfile`: multi-stage Java 21 LTS (`eclipse-temurin:21-jdk-alpine` → `jre-alpine`), non-root `USER ordexa:ordexa`, `HEALTHCHECK` on `/api/v1/health`.
  - `server/.dockerignore`: excludes `target/`, `.env*`, dumps, logs, tests.
  - `voice-service/Dockerfile`: `node:24-alpine`, `npm ci --omit=dev`, non-root `USER node`, `HEALTHCHECK` on `/ready`, `STOPSIGNAL SIGTERM`, explicit safe env defaults.
  - `voice-service/.dockerignore`: excludes `node_modules/`, `.data/`, `.env*`, `*.sqlite*`, `*.wav`, `test/`, `benchmarks/`.
  - `docker-compose.yml`: requires `POSTGRES_PASSWORD`, `JWT_SECRET`, `INTEGRATION_ENCRYPTION_SECRET`, `CALLING_WEBHOOK_SECRET`, and `CALLING_EVIDENCE_SECRET` (zero hardcoded dev defaults), enforces `CALLING_REVIEW_ONLY_MODE=true`, `VOICE_SERVICE_REPLICAS=1`, healthchecks, resource limits, and `postgres:16-alpine` persistent volume.
- **Note on local Docker verification:** The `docker` CLI / daemon is **not installed** on the current Windows development host; therefore container image builds and `docker compose up` runtime checks remain **unverified locally** and should be exercised in a Docker-enabled staging runner before deployment.

```bash
# Required env vars in shell or untracked .env file:
# POSTGRES_PASSWORD, JWT_SECRET (>=32), INTEGRATION_ENCRYPTION_SECRET,
# CALLING_WEBHOOK_SECRET (>=32), CALLING_EVIDENCE_SECRET (distinct, >=32)
docker compose --profile full-stack up -d --build
```

---

## 3. Startup Dependency Ordering & Graceful Shutdown

1. **PostgreSQL** (`:5432` Docker / `:5433` local isolated) → wait for `pg_isready`.
2. **Spring Boot backend** (`:8080`) → runs Flyway `V1`–`V16` automatically (`validate-on-migrate: true`, `ddl-auto: validate`) → wait for `GET /actuator/health/readiness`.
3. **Node.js Voice Gateway** (`:3104`) → opens SQLite WAL ledger (`VOICE_LEDGER_PATH`, **single replica only**) → wait for `GET /ready` (`200`).
4. **LiveKit Server** (`:7880` local or LiveKit Cloud) → **LiveKit Voice Worker** (`:8081`).
5. **Frontend** (`:5173` dev / static `dist/` behind Nginx/CDN in prod).

**Graceful shutdown:**
- Spring Boot uses `server.shutdown: graceful`; `DispatchWorker` flips `stopping = true` via `@PreDestroy` so in-flight claims finish or cleanly release via 30 s lease expiry.
- Voice Gateway traps `SIGTERM` and `SIGINT`, marks `/ready` → `503`, closes HTTP server + SQLite ledgers within a bounded 5 s deadline.

---

## 4. Health, Readiness & Metrics Endpoints

| Service | Liveness | Readiness | Metrics |
| :--- | :--- | :--- | :--- |
| Spring Boot (`:8080`) | `GET /actuator/health/liveness` | `GET /actuator/health/readiness` (`db` probe) | Micrometer (`calling.dispatch.transitions`, `calling.webhooks.signature_invalid`, `calling.webhooks.outcomes`, `calling.outcomes.opt_out`) — bounded tags only |
| Voice Gateway (`:3104`) | `GET /health` | `GET /ready` (`503` on emergency shutdown / closing) | `GET /metrics` (Prometheus text, bounded counters, zero PII) |
| LiveKit Worker (`:8081`) | `GET /` (`200`) | LiveKit registration log | Session diagnostics in `session-*.json` (lab/billable only) |

---

## 5. GitHub Actions CI Workflow

Workflow file: `.github/workflows/calling-ci.yml`.
- **Job 1 (`voice-service-tests`):** Node 24, `npm ci`, cross-platform `voice-service` test suite with V8 coverage (zero paid providers; explicitly notes 3 Windows `livekit-server.exe` tests run on Windows dev hosts or Linux with `livekit-server`).
- **Job 2 (`backend-java-postgres`):** Java 21 Temurin, PostgreSQL `16-alpine` service container, `./mvnw -B -Pjava21 package` (verifies Flyway `V1`–`V16` + native PG concurrency/dispatch/action tests).
- **Job 3 (`frontend-build-and-secrets`):** Node 24, `npm ci`, `npm run build`, grep secret scan across `src/`, `dist/`, `server/src/main/`, `voice-service/src/`.

---

## 6. Database Backup, Restore & Migration Rules

- **Preserve `V1`–`V16` unchanged.** Any future schema change must be an additive migration (`V17__*.sql`). Never run `flyway repair` on production.
- **Logical backup (custom format, reproducible):**
  ```bash
  pg_dump -h <DB_HOST> -p <DB_PORT> -U <DB_USER> -d <DB_NAME> -Fc -f northstar-backup-$(date +%Y%m%d).dump
  ```
- **Restore verification (ALWAYS into a disposable DB first, never over live DB):**
  ```bash
  createdb -h <DB_HOST> -p <DB_PORT> -U <DB_USER> northstar_restore_verify
  pg_restore -h <DB_HOST> -p <DB_PORT> -U <DB_USER> -d northstar_restore_verify --no-owner --no-privileges northstar-backup-*.dump
  psql -h <DB_HOST> -p <DB_PORT> -U <DB_USER> -d northstar_restore_verify -c "SELECT count(*) FROM flyway_schema_history;"
  dropdb -h <DB_HOST> -p <DB_PORT> -U <DB_USER> northstar_restore_verify
  ```
- **SQLite ledger backups:** Stop the gateway (or use SQLite online backup API) and archive `.sqlite`, `.sqlite-wal`, and `.sqlite-shm` together from local host storage (never NFS/SMB).

---

## 7. Rollback Procedure

1. Pause queue dispatching immediately: set `CALLING_SCHEDULER_ENABLED=false` across Spring Boot replicas (keep `/api/v1/calling/webhooks/provider` online to drain in-flight callbacks).
2. If telephony is active, activate emergency shutdown (`CALLING_EMERGENCY_SHUTDOWN=true` / `scripts/telephony-ops.ps1 -Action emergency-shutdown`).
3. Roll back application containers/JAR to previous tag. Note: `V16` only changes `DEFAULT FALSE` on `calling_configurations.auto_confirm_order_on_yes` and is **100% backward-compatible** with older app versions (no destructive rollback SQL required).
4. Verify `GET /actuator/health/readiness` and `GET /ready`, confirm zero orphaned LiveKit rooms, and re-enable scheduler only after incident review.
