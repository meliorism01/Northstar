# NORTHSTAR — LiveKit Cloud + Vobiz Outbound SIP Setup Guide (Phase 4B.2)

**Branch:** `feat/calling-livekit-vobiz-integration`  
**Default Safety Posture:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` (`TELEPHONY_DISABLED`) · `CALLING_PSTN_PILOT_MODE=false` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`

---

## 1. Architecture & Isolation Overview

NORTHSTAR separates four operational profiles so cloud telephony credentials never interfere with local development or the local Browser Voice Laboratory (`ws://127.0.0.1:7880`):

| Profile | Environment Sources | LiveKit Target | Outbound PSTN / SIP | Purpose |
|---|---|---|---|---|
| **A. `LOCAL_DEV`** | `server/.env` + `voice-service/.env` (`SARVAM_*` only) | `ws://127.0.0.1:7880` | **Hard-Disabled** (`SANDBOX` / `DRY_RUN`) | Everyday Spring Boot, PostgreSQL, Vite, and Calling Intelligence UI development. |
| **B. `LOCAL_VOICE_LAB`** | `server/target/phase0/voice-lab.env` + `voice-service/.env` (`SARVAM_*` only) | `ws://127.0.0.1:7880` (`livekit-server.exe`) | **Hard-Disabled** (`TELEPHONY_DISABLED`) | Browser microphone & synthetic WebRTC testing at `http://127.0.0.1:5173/dev/voice-lab`. Never loads `voice-pilot.env`. |
| **C. `CLOUD_PREFLIGHT`** | `%LOCALAPPDATA%\Northstar\voice-pilot.env` + reused `SARVAM_*` & HMAC secrets | `wss://<project>.livekit.cloud` | **Hard-Disabled** (`DRY_RUN` · read-only RPCs) | Authenticated, non-billable verification of LiveKit Cloud auth, outbound SIP trunk existence, Vobiz domain, caller ID, and India routing. |
| **D. `AUTHORIZED_PSTN_PILOT`** | `%LOCALAPPDATA%\Northstar\voice-pilot.env` + explicit `-AuthorizeSinglePilotCall` | `wss://<project>.livekit.cloud` | **Restricted Single-Attempt Pilot** (`<= 90s`, `0` redials, `PILOT-ORD-472951`) | Future single consenting developer mobile PSTN test (gated behind Vobiz KYC/trial eligibility and explicit spend approval). |

---

## 2. Private Pilot Configuration File (Outside OneDrive & Git)

All LiveKit Cloud and Vobiz trunk identifiers are stored outside the OneDrive-synchronized repository in an ACL-restricted file:

```text
%LOCALAPPDATA%\Northstar\voice-pilot.env
```

On this workstation, that resolves to:
`C:\Users\kanav\AppData\Local\Northstar\voice-pilot.env`

### Required Fields to Populate Manually in `%LOCALAPPDATA%\Northstar\voice-pilot.env`

Open `%LOCALAPPDATA%\Northstar\voice-pilot.env` in your local editor (**never** paste credentials into AI chat, logs, screenshots, or Git-tracked files) and populate:

1. `LIVEKIT_URL=wss://<your-project-subdomain>.livekit.cloud`
   - Must begin with `wss://` and end with `.livekit.cloud` (regional subdomains such as `wss://<proj>.india.rtc.livekit.cloud` are also supported).
2. `LIVEKIT_API_KEY=API...`
   - Your LiveKit Cloud API Key (must hold `video.roomList` and `sip.admin` permissions for preflight, plus `sip.call` for future pilot origination).
3. `LIVEKIT_API_SECRET=<your-livekit-api-secret>`
   - Corresponding API Secret (`>= 24` characters; `>= 32` characters recommended).
4. `LIVEKIT_SIP_TRUNK_ID_VOBIZ=ST_...`
   - The Outbound SIP Trunk ID already created in your LiveKit Cloud project for Vobiz.
   - **Do NOT run `vobiz-livekit-trunk-setup.mjs --apply` / `--execute` if your trunk already exists** — reuse the existing `ST_...` ID.
5. `CALLING_SIP_CALLER_ID=+91XXXXXXXXXX`
   - Your active Indian voice DID / trial number attached to the Vobiz outbound SIP trunk in strict E.164 format.
6. `CALLING_PROVISIONED_CALLER_IDS=+91XXXXXXXXXX`
   - Exact comma-separated allowlist of numbers owned by your Vobiz account (must include `CALLING_SIP_CALLER_ID`; prevents CLI spoofing).
7. `CALLING_PILOT_ALLOWLIST_E164=+919XXXXXXXXX`
   - Optional during read-only preflight; **mandatory** before any future authorized pilot call. Must contain **exactly one** consenting developer-owned Indian mobile number (`+91[6-9]XXXXXXXXX`).
8. `VOBIZ_SIP_DOMAIN=<your-trunk>.sip.vobiz.ai` *(optional verification hint)*
   - If set, read-only preflight verifies that the LiveKit Cloud trunk's `address` matches this exact Vobiz SIP domain. Leave blank to accept any valid `*.vobiz.ai` host.
   - **Do NOT store `VOBIZ_SIP_PASSWORD` in `voice-pilot.env`** — LiveKit Cloud already holds your SIP digest credentials server-side.

### Automatically Reused Local Credentials (No Duplication Required)

The preflight and isolated pilot loader (`voice-service/src/lib/env-loader.js`) automatically reuse:
- `SARVAM_API_KEY`, `SARVAM_STT_MODEL` (`saaras:v4`), `SARVAM_TTS_MODEL` (`bulbul:v4-flash`), `SARVAM_SPEAKER` (`simran_enhi_customer`), and `VOICE_PROVIDER_PROFILE` (`SARVAM_ONLY`) from [voice-service/.env](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/.env).
- `CALLING_WEBHOOK_SECRET` and `CALLING_EVIDENCE_SECRET` from `server/.env` and `server/target/phase0/voice-lab.env`.

---

## 3. Verifying Vobiz Account, KYC, Trial Number & LiveKit Trunk Settings

Before authorizing any future PSTN call, verify these four items in your provider consoles:

1. **Vobiz KYC Status (`VOBIZ_KYC_STATUS`):**
   - If Vobiz individual KYC previously encountered a DigiLocker rejection, check the Vobiz dashboard under **KYC / Compliance** to confirm whether verification is currently `VERIFIED`, `PENDING`, or `REJECTED`.
   - Keep `VOBIZ_KYC_STATUS=UNVERIFIED` (or `REJECTED`) in `voice-pilot.env` until Vobiz explicitly confirms active outbound PSTN eligibility.
2. **Vobiz Trial Number Outbound PSTN Eligibility (`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE`):**
   - Indian VoIP/SIP trial accounts (`INR 25` trial credit) frequently restrict outbound PSTN dialing to verified destination numbers or block domestic `+91` PSTN termination until KYC/DLT checks clear.
   - Keep `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED` until confirmed in the Vobiz SIP trunk console.
3. **LiveKit Outbound Trunk India Routing (`destination_country = "in"`):**
   - In LiveKit Cloud → **Telephony → Trunks**, confirm your Vobiz outbound trunk has:
     - **Address:** `<your-trunk>.sip.vobiz.ai` (without `sip:` scheme prefix)
     - **Numbers:** includes your `+91...` Vobiz number
     - **Destination Country:** `in` (ISO 3166-1 alpha-2 lowercase)
     - **Authentication:** Vobiz SIP username & password populated
4. **US Project Data Region vs India SIP Routing (`LIVEKIT_CLOUD_DATA_REGION=us`):**
   - Your LiveKit Cloud project data region is **United States (`us`)**.
   - Setting `destination_country = "in"` instructs LiveKit Cloud to prefer India SIP edge servers for signaling/RTP media toward Vobiz; however, LiveKit Cloud does **not** guarantee a hard region lock if edge fallback occurs, and Vobiz SBC IP/region policies must accept LiveKit's egress IPs.

---

## 4. Running Read-Only Validation & Cloud Preflight

```powershell
# 1. Validate %LOCALAPPDATA%\Northstar\voice-pilot.env offline (zero network calls, zero secrets printed):
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action validate-pilot-config

# 2. Run authenticated, read-only LiveKit Cloud + Vobiz trunk preflight (zero PSTN calls, INR 0.00):
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action preflight
```

You can also inspect read-only preflight status visually in the developer Voice Laboratory at `http://127.0.0.1:5173/dev/voice-lab` (**Cloud Telephony & Vobiz Preflight Readiness** panel).
