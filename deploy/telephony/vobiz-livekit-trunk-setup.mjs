/**
 * Entrypoint wrapper delegating to `voice-service/scripts/vobiz-livekit-trunk-setup.mjs`
 * so `livekit-server-sdk` and `@livekit/protocol` resolve cleanly from `voice-service/node_modules`.
 */
import { fileURLToPath } from 'node:url';
import { runCli, validateVobizTrunkProvisioningEnv } from '../../voice-service/scripts/vobiz-livekit-trunk-setup.mjs';

export { runCli, validateVobizTrunkProvisioningEnv };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = await runCli();
  process.exit(code);
}
