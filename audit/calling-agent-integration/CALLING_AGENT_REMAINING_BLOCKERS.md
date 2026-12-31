# AI Calling Agent — Remaining External Blockers

**Date:** 2026-12-31

The AI Calling Agent is **architecturally integrated and locally verified**, while **live outbound PSTN/AI calling** remains blocked on the following external dependencies and credentials (all safety gates fail closed by design):

| Blocker | Category | Impact | Required Action |
|---|---|---|---|
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Infrastructure / Cloud | Live WebRTC / SIP room creation blocked | Provision LiveKit Cloud project & supply credentials in runtime env |
| `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID`, Vobiz SIP digest creds | Telecom / Carrier | Outbound Indian PSTN dialing blocked | Complete Vobiz DLT/KYC approval, fund INR balance, and configure outbound SIP trunk |
| `SARVAM_API_KEY` (and optional `OPENAI_API_KEY`) | AI Speech / LLM Providers | Live Sarvam Saaras v4 STT / Bulbul v4 TTS & OpenAI hybrid escalation blocked | Supply funded API keys and set `CALLING_DISPATCH_MODE=LIVE` only after pilot sign-off |
| LiveKit Egress / Object Storage | Recording Storage | Call audio recording archival unconfigured | Configure S3/Supabase-compatible Egress bucket for call recordings |
| Docker Engine (Local Host) | Local Test Infrastructure | `PostgresTestcontainersIntegrationTest` skipped (`1` test) | Run in CI (`.github/workflows/calling-ci.yml`) or install Docker locally |
| GitHub Collaborator Access | Repository Governance | Merging preserves `Kanav-prog` commit authorship but does not grant write access | Repository owner must invite collaborator in GitHub Settings if write access is desired |
