package com.ordexa.calling.integration;

public interface VoiceCallingProvider {
    enum Recovery { NONE, POSITIVE_LOOKUP }

    record Capabilities(
            boolean nativeIdempotentOriginate,
            Recovery recovery,
            boolean roomParticipantCorrelation,
            boolean accountIsolated,
            boolean safeRoomTermination) {}

    String providerCode();

    VoiceDispatchResult initiateCall(VoiceDispatchCommand command);

    default Capabilities capabilities() {
        return new Capabilities(true, Recovery.NONE, false, false, false);
    }

    default Recovery recovery() { return capabilities().recovery(); }

    default VoiceDispatchResult lookup(VoiceDispatchCommand command) {
        return VoiceDispatchResult.ambiguousTimeout(providerCode(), "LOOKUP_UNSUPPORTED");
    }
}
