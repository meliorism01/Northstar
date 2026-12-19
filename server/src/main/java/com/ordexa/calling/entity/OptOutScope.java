package com.ordexa.calling.entity;

/**
 * Distinguishes automated voice-calling opt-outs from broader all-channel
 * communication opt-outs according to the customer's actual stated request.
 */
public enum OptOutScope {
    /** Suppresses automated voice calling while preserving separately consented non-voice channels. */
    VOICE_ONLY,

    /** Suppresses automated voice calling and revokes non-voice outreach channels (e.g., WhatsApp/SMS). */
    ALL_CHANNELS;

    public boolean blocksNonVoiceOutreach() {
        return this == ALL_CHANNELS;
    }
}
