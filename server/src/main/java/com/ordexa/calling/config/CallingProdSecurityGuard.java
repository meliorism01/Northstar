package com.ordexa.calling.config;

import jakarta.annotation.PostConstruct;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * Fail-closed startup guard active exclusively under the {@code prod} Spring profile.
 * Prevents launching production with placeholder signing secrets, shared webhook/evidence
 * keys, invalid provider account identifiers, or development-only endpoints enabled.
 */
@Component
@Profile("prod")
public class CallingProdSecurityGuard {

    private final CallingProperties properties;
    private final String evidenceSecret;
    private final String dispatchMode;
    private final boolean voiceLabEnabled;
    private final boolean pstnPilotEnabled;
    private final boolean simulatorEnabled;

    public CallingProdSecurityGuard(
            CallingProperties properties,
            @Value("${ordexa.calling.evidence-secret:}") String evidenceSecret,
            @Value("${ordexa.calling.dispatch-mode:DRY_RUN}") String dispatchMode,
            @Value("${ordexa.calling.voice-lab.enabled:false}") boolean voiceLabEnabled,
            @Value("${ordexa.calling.pstn-pilot.enabled:false}") boolean pstnPilotEnabled,
            @Value("${ordexa.calling.simulator-enabled:false}") boolean simulatorEnabled) {
        this.properties = properties;
        this.evidenceSecret = evidenceSecret;
        this.dispatchMode = dispatchMode;
        this.voiceLabEnabled = voiceLabEnabled;
        this.pstnPilotEnabled = pstnPilotEnabled;
        this.simulatorEnabled = simulatorEnabled;
    }

    @PostConstruct
    public void validateProductionPosture() {
        String wh = properties.webhookSecret();
        if (!isStrongNonDevSecret(wh)) {
            throw new IllegalStateException(
                    "Production requires CALLING_WEBHOOK_SECRET (>= 32 chars, non-placeholder).");
        }
        if (!isStrongNonDevSecret(evidenceSecret) || evidenceSecret.equals(wh)) {
            throw new IllegalStateException(
                    "Production requires a distinct CALLING_EVIDENCE_SECRET (>= 32 chars, non-placeholder).");
        }
        if (voiceLabEnabled || pstnPilotEnabled || simulatorEnabled) {
            throw new IllegalStateException(
                    "Voice Lab, PSTN pilot, and simulator modes must remain disabled in prod profile.");
        }
        if ("VOICE_SERVICE".equalsIgnoreCase(properties.provider())
                && "LIVE".equalsIgnoreCase(dispatchMode)) {
            String acct = properties.providerAccount();
            if (acct == null || !acct.matches("[a-z0-9][a-z0-9_-]{1,31}")) {
                throw new IllegalStateException(
                        "Production LIVE VOICE_SERVICE mode requires a valid CALLING_PROVIDER_ACCOUNT.");
            }
        }
    }

    static boolean isStrongNonDevSecret(String secret) {
        return secret != null && secret.length() >= 32 && !secret.startsWith("northstar-dev-");
    }
}
