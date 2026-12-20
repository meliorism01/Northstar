# NORTHSTAR — PSTN Preflight & Controlled Pilot Operations Runbook (Phase 4B.2)

**Branch:** `feat/calling-livekit-vobiz-integration`  
**Operational CLI:** [scripts/telephony-ops.ps1](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/scripts/telephony-ops.ps1) · [voice-service/scripts/livekit-vobiz-preflight.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/scripts/livekit-vobiz-preflight.mjs)

---

## 1. Readiness Status Taxonomy

The read-only preflight verifier (`runLiveKitVobizPreflight` in [cloud-preflight.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/cloud-preflight.js)) classifies integration state into seven mutually exclusive statuses:

| Status | Meaning | Permitted Next Action |
|---|---|---|
| `BLOCKED` | Required configuration is missing/invalid, DNS/TLS/auth/permission failed, `LIVEKIT_SIP_TRUNK_ID_VOBIZ` was not found in the project, SIP domain/caller ID/`destinationCountry` (`in`) mismatched, emergency shutdown is active, or Vobiz KYC/trial is marked `REJECTED`/`BLOCKED`. | Resolve every listed `[BLOCKED]` code and re-run `preflight`. |
| `CONFIGURATION_VALID` | Offline syntax, E.164 normalization, caller-ID anti-spoofing allowlist, and local LiveKit JWT signing checks passed (`--offline`), without contacting LiveKit Cloud. | Run online read-only `preflight`. |
| `CLOUD_AUTHENTICATED` | LiveKit Cloud TLS connectivity, API key/secret authentication, and `video.roomList` permission succeeded (`--skip-trunk`), prior to trunk inspection. | Run full `preflight` to inspect outbound SIP trunk. |
| `TRUNK_DISCOVERED` | LiveKit Cloud `listSipOutboundTrunk` confirmed trunk existence, `*.vobiz.ai` SIP domain, caller-ID association, and `destinationCountry="in"` (`checkScope='TRUNK_ONLY'`). | Verify Vobiz KYC and trial outbound eligibility. |
| `PROVIDER_ELIGIBILITY_UNVERIFIED` | LiveKit Cloud auth + Vobiz trunk metadata + caller ID + India country routing are all valid on LiveKit Cloud, **but** Vobiz KYC (`VOBIZ_KYC_STATUS`) or trial outbound PSTN eligibility (`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE`) is still `UNVERIFIED`/`PENDING`. *Note: LiveKit listing a trunk never proves Vobiz will accept an outbound Indian PSTN INVITE.* | Confirm Vobiz KYC & trial outbound eligibility in Vobiz console before requesting pilot authorization. |
| `TELEPHONY_MEDIA_UNVERIFIED` | Cloud trunk and Vobiz eligibility flags are confirmed, but single-developer `CALLING_PILOT_ALLOWLIST_E164` or `CALLING_PILOT_BUDGET_LIMIT_INR` (`> 0`) is not yet armed, and PSTN RTP audio remains unverified. | Populate single developer allowlist and await explicit pilot spend authorization. |
| `READY_FOR_AUTHORIZED_PILOT` | All cloud, trunk, caller-ID, India-routing, Vobiz-eligibility, Sarvam-credential, single-allowlist, and pilot-budget checks passed with `0` active pilot rooms and `0/1` pilot attempts consumed. (`telephonyMediaStatus` remains honestly marked `TELEPHONY_MEDIA_UNVERIFIED` until the first call connects.) | Operator may explicitly authorize 1 bounded pilot call (`<= 90s`, `0` redials). |

---

## 2. Standard PowerShell Operational Commands

Run all commands from the repository root (`c:\Users\kanav\OneDrive\Desktop\Northstar-v2`):

### A. Check All Service Health (Zero Secrets)
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action health
```
Reports PostgreSQL (`:5433`), Spring Boot (`:8080`), Vite (`:5173`), OCR (`:8091`), Voice Gateway (`:3104` mode & telephony posture), Local LiveKit (`:7880`), LiveKit Worker (`:8081`), Pilot Worker status, and `voice-pilot.env` presence.

### B. Validate Private Pilot Configuration Offline
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action validate-pilot-config
```
Validates `%LOCALAPPDATA%\Northstar\voice-pilot.env` variable formats, caller-ID allowlist membership, and local JWT signing with **zero network calls** and **zero secret output**.

### C. Run Authenticated Read-Only LiveKit Cloud + Vobiz Preflight
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action preflight
# Optional machine-readable sanitized JSON:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action preflight -Json
```
Executes read-only `RoomServiceClient.listRooms` and `SipClient.listSipOutboundTrunk` in an isolated child process. Never modifies remote trunks, never dials PSTN, and never alters the running local Browser Voice Lab.

### D. Start Local Browser Voice Laboratory (`ws://127.0.0.1:7880`)
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action start-lab
```
Stops any pilot worker first, enforces `SANDBOX` / `DRY_RUN` / `TELEPHONY_DISABLED`, and starts local `livekit-server.exe` (`:7880`) + local worker (`:8081`) without loading `voice-pilot.env`.

### E. Start Isolated Pilot Runtime *(Only When Explicitly Authorized in Future Phase)*
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action start-pilot -AuthorizeSinglePilotCall
```
Fails closed unless `-AuthorizeSinglePilotCall` is supplied, preflight returns `READY_FOR_AUTHORIZED_PILOT`, and `CALLING_TELEPHONY_ENABLED=true` + `CALLING_PSTN_PILOT_MODE=true` are set. Automatically stops local `:7880`/`:8081` first so duplicate workers cannot exist.

### F. Stop Isolated Pilot Runtime
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action stop-pilot
```

### G. Emergency Telephony Shutdown (Kill Switch)
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action emergency-shutdown
```
Immediately terminates any pilot worker/gateway process tree, sets `emergency_shutdown = 1` in `voice-service/.data/pstn-pilot-guard.sqlite` (aborting any active reservation without touching `live-budget-guard.sqlite`), and keeps local development intact.

### H. Return Cleanly to Local Development Mode
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action return-local
```
Stops any pilot processes, ensures the `DRY_RUN` voice gateway on `:3104` is running, and restores the local loopback Voice Lab stack (`:7880` + `:8081`).

---

## 3. Troubleshooting Common Preflight Blockers

| Blocker Code | Root Cause | Exact Remediation |
|---|---|---|
| `INVALID_LIVEKIT_CLOUD_URL` | `LIVEKIT_URL` is blank, uses `ws://` instead of `wss://`, or does not end with `.livekit.cloud`. | Set `LIVEKIT_URL=wss://<project>.livekit.cloud` in `%LOCALAPPDATA%\Northstar\voice-pilot.env`. |
| `LIVEKIT_AUTH_FAILED` | `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` do not match the LiveKit Cloud project (`HTTP 401`). | Copy a matching Key/Secret pair from LiveKit Cloud → Settings → Keys. |
| `LIVEKIT_SIP_ADMIN_PERMISSION_DENIED` | API key lacks `sip.admin` grant (`HTTP 403`). | Enable SIP Admin permissions on the API key in LiveKit Cloud. |
| `TRUNK_NOT_FOUND_IN_PROJECT` | `LIVEKIT_SIP_TRUNK_ID_VOBIZ` (`ST_...`) belongs to a different project or was deleted. | Copy the active Outbound Trunk `ST_...` ID from LiveKit Cloud → Telephony → Trunks. Do **not** create duplicate trunks blindly. |
| `WRONG_SIP_DOMAIN` | Trunk `address` on LiveKit Cloud is not `*.vobiz.ai` or mismatches `VOBIZ_SIP_DOMAIN`. | Verify the trunk's outbound SIP address in LiveKit Cloud matches Vobiz's outbound SIP domain (no `sip:` prefix). |
| `CALLER_ID_NOT_ON_TRUNK` | `CALLING_SIP_CALLER_ID` is missing from the trunk's `numbers` array in LiveKit Cloud. | Match `CALLING_SIP_CALLER_ID` and `CALLING_PROVISIONED_CALLER_IDS` to the exact E.164 `+91...` number attached to the trunk. |
| `INVALID_TRUNK_INDIA_ROUTING` | Trunk `destination_country` on LiveKit Cloud is unset or not `"in"`. | Update the existing trunk in LiveKit Cloud so `destination_country = "in"`. |
| `VOBIZ_KYC_REJECTED` | DigiLocker / Vobiz KYC rejection unresolved. | Complete Vobiz KYC verification with Vobiz support before attempting Indian PSTN calls. |
