package com.ordexa.calling.integration;

import java.util.UUID;

public record VoiceDispatchCommand(
        UUID merchantId, UUID callSessionId, UUID callAttemptId, int attemptNumber,
        String idempotencyKey, UUID orderId, String orderNumber, String phoneNumber,
        String language, String providerAccount, String dispatchMode
) {
    public String liveIdentity() { return "voice-" + providerAccount + "-" + callAttemptId; }
    public String room() { return "northstar-cod-" + providerAccount + "-" + callAttemptId; }
}
