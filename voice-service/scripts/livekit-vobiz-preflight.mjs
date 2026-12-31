/**
 * CLI Entrypoint: Read-Only LiveKit Cloud + Vobiz Outbound SIP Preflight Check.
 *
 * Usage:
 *   node scripts/livekit-vobiz-preflight.mjs                   # Full read-only LiveKit Cloud + trunk preflight
 *   node scripts/livekit-vobiz-preflight.mjs --offline         # Offline config validation only (zero network calls)
 *   node scripts/livekit-vobiz-preflight.mjs --skip-trunk      # Cloud auth + room check only
 *   node scripts/livekit-vobiz-preflight.mjs --json            # Machine-readable sanitized JSON output
 *
 * Safety:
 * - Strictly read-only (`listRooms` + `listSipOutboundTrunk`).
 * - Never creates trunks, never modifies trunks, never dials PSTN, never invokes paid STT/TTS.
 * - Never prints credentials, tokens, or unmasked phone numbers.
 */
import { fileURLToPath } from 'node:url';
import { PreflightStatus, runLiveKitVobizPreflight } from '../src/lib/cloud-preflight.js';

function parseArgs(argv = []) {
  const args = argv.slice(2);
  let offlineOnly = false;
  let skipTrunkCheck = false;
  let jsonOutput = false;
  let pilotEnvPath;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--offline') offlineOnly = true;
    else if (a === '--skip-trunk') skipTrunkCheck = true;
    else if (a === '--json') jsonOutput = true;
    else if (a === '--pilot-env' && args[i + 1]) {
      pilotEnvPath = args[++i];
    }
  }
  return { offlineOnly, skipTrunkCheck, jsonOutput, pilotEnvPath };
}

export function formatPreflightHumanReport(report) {
  const lines = [
    '======================================================================',
    ' NORTHSTAR — LIVEKIT CLOUD + VOBIZ READ-ONLY TELEPHONY PREFLIGHT',
    '======================================================================',
    ` Checked At          : ${report.checkedAtIso}`,
    ` Overall Status      : ${report.overallStatus}`,
    ` Provider Eligibility: ${report.providerEligibilityStatus}`,
    ` Telephony Media     : ${report.telephonyMediaStatus}`,
    ` Calls Placed        : ${report.callsPlaced} (read-only non-billable)`,
    ` Pilot Env File      : ${report.pilotEnvFile.locationHint} (exists=${report.pilotEnvFile.configured})`,
    ...(report.pilotEnvFile.credentialSources
      ? [` Credential Sources  : voice=${report.pilotEnvFile.credentialSources.voiceEnv}, server=${report.pilotEnvFile.credentialSources.serverEnv}, lab=${report.pilotEnvFile.credentialSources.voiceLabEnv}, pilot=${report.pilotEnvFile.credentialSources.pilotEnv}`]
      : []),
    '----------------------------------------------------------------------',
    ' Stage Progression:',
    `   [1] CONFIGURATION_VALID           : ${report.stageChecklist.CONFIGURATION_VALID}`,
    `   [2] CLOUD_AUTHENTICATED           : ${report.stageChecklist.CLOUD_AUTHENTICATED}`,
    `   [3] TRUNK_DISCOVERED              : ${report.stageChecklist.TRUNK_DISCOVERED}`,
    `   [4] PROVIDER_ELIGIBILITY_VERIFIED : ${report.stageChecklist.PROVIDER_ELIGIBILITY_VERIFIED}`,
    `   [5] TELEPHONY_MEDIA_VERIFIED      : ${report.stageChecklist.TELEPHONY_MEDIA_VERIFIED}`,
    `   [6] READY_FOR_AUTHORIZED_PILOT    : ${report.stageChecklist.READY_FOR_AUTHORIZED_PILOT}`,
    '----------------------------------------------------------------------',
    ' Variable Readiness (Names Only — Zero Secret Values):',
    ...report.pilotConfigVariables.map(
      v => `   - ${v.name.padEnd(32)}: present=${String(v.present).padEnd(5)} valid=${v.valid}${v.reusedFromLocalVoiceEnv ? ' (reused from voice-service/.env)' : ''}`,
    ),
    '----------------------------------------------------------------------',
    ' LiveKit Cloud & Outbound SIP Trunk Summary:',
    `   - Cloud Host         : ${report.liveKitCloud.liveKitHostname || 'not configured'}`,
    `   - Cloud Auth         : ${report.liveKitCloud.authenticated} (roomList=${report.liveKitCloud.roomListPermissionGranted}, sipAdmin=${report.liveKitCloud.sipAdminPermissionGranted})`,
    `   - Active Cloud Rooms : ${report.liveKitCloud.activeRoomsTotal ?? 'unchecked'} (pilot=${report.liveKitCloud.activePilotRooms ?? 'n/a'})`,
    `   - Trunk Discovered   : ${report.sipTrunk.discovered} (projectTrunks=${report.sipTrunk.projectOutboundTrunkCount ?? 'n/a'})`,
    `   - SIP Domain         : ${report.sipTrunk.sipDomainHost || 'n/a'} (matchesVobiz=${report.sipTrunk.sipDomainMatchesVobiz})`,
    `   - Caller ID Match    : ${report.sipTrunk.callerIdAssociatedOnTrunk} (callerId=${report.sipTrunk.maskedConfiguredCallerId || 'missing'})`,
    `   - Trunk Auth User    : present=${report.sipTrunk.authUsernamePresent} (remoteVobizDigestVerified=${report.sipTrunk.vobizRemoteDigestAuthVerified})`,
    `   - Transport / SRTP   : ${report.sipTrunk.transport || 'n/a'} / ${report.sipTrunk.srtpEncryption || 'n/a'}`,
    `   - Trunk Dest Country : ${report.sipTrunk.destinationCountry || 'n/a'} (indiaConfigured=${report.sipTrunk.indiaCountryConfiguredOnTrunk})`,
    `   - Project Data Region: ${report.indiaRoutingAndRegion.projectDataRegion} (hardRegionPinGuaranteed=${report.indiaRoutingAndRegion.hardRegionPinGuaranteed})`,
    `   - Vobiz KYC / Trial  : kyc=${report.vobizAccountEligibility.kycStatus}, trialOutbound=${report.vobizAccountEligibility.trialOutboundEligible}`,
    `   - Local Worker (:8081): ${report.workerReadiness.status}`,
  ];

  if (report.blockers.length > 0) {
    lines.push('----------------------------------------------------------------------');
    lines.push(` Blockers (${report.blockers.length}):`);
    for (const b of report.blockers) {
      lines.push(`   [BLOCKED] ${b.code}: ${b.message}`);
    }
  }
  if (report.warnings.length > 0) {
    lines.push('----------------------------------------------------------------------');
    lines.push(` Advisories & Warnings (${report.warnings.length}):`);
    for (const w of report.warnings) {
      lines.push(`   [WARN] ${w.code}: ${w.message}`);
    }
  }
  lines.push('======================================================================');
  return lines.join('\n');
}

export async function runPreflightCli(argv = process.argv, deps = {}) {
  const opts = parseArgs(argv);
  const report = await runLiveKitVobizPreflight({
    offlineOnly: opts.offlineOnly,
    skipTrunkCheck: opts.skipTrunkCheck,
    ...(opts.pilotEnvPath ? { pilotEnvPath: opts.pilotEnvPath } : {}),
    ...deps,
  });

  const outStream = deps.stdout || process.stdout;
  if (opts.jsonOutput) {
    outStream.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    outStream.write(`${formatPreflightHumanReport(report)}\n`);
  }
  return report.overallStatus === PreflightStatus.BLOCKED ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const exitCode = await runPreflightCli(process.argv);
  process.exitCode = exitCode;
}
