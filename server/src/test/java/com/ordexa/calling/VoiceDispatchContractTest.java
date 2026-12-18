package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.integration.HttpVoiceServiceCallingProvider;
import com.ordexa.calling.integration.SandboxVoiceCallingProvider;
import com.ordexa.calling.integration.VoiceCallingProvider;
import com.ordexa.calling.integration.VoiceDispatchCommand;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class VoiceDispatchContractTest {
    @Test
    void minimalSignedDispatchAndLiveSnapshotRequireValidResponse() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var settings = new CallingProperties(true, "VOICE_SERVICE", "default",
                "http://127.0.0.1:" + server.getAddress().getPort(),
                UUID.randomUUID().toString(), false, null, null, null);
        var clock = Clock.systemUTC();
        var signer = new WebhookSignatureVerifier(settings, clock);
        var provider = new HttpVoiceServiceCallingProvider(settings, signer, new ObjectMapper(), clock);
        assertThat(provider.capabilities()).isEqualTo(
                new VoiceCallingProvider.Capabilities(false, VoiceCallingProvider.Recovery.POSITIVE_LOOKUP, true, true, true));
        assertThat(new SandboxVoiceCallingProvider().capabilities().recovery())
                .isEqualTo(VoiceCallingProvider.Recovery.NONE);

        var reply = new AtomicReference<String>();
        var request = new AtomicReference<String>();
        var status = new AtomicInteger(202);
        var proof = new AtomicBoolean(true);
        for (String path : new String[]{"/v1/calls/dispatch", "/v1/calls/status"}) {
            server.createContext(path, exchange -> {
                var h = exchange.getRequestHeaders();
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                boolean valid = signer.verify(h.getFirst("X-Northstar-Timestamp"), h.getFirst("X-Northstar-Signature"), body);
                request.set(body);
                byte[] bytes = reply.get().getBytes(StandardCharsets.UTF_8);
                long ts = Long.parseLong(h.getFirst("X-Northstar-Timestamp"));
                if (proof.get()) {
                    exchange.getResponseHeaders().set("X-Northstar-Signature", signer.computeSignature(ts,
                            "response:" + h.getFirst("X-Northstar-Signature") + ":" + status.get() + ":" + reply.get()));
                }
                exchange.sendResponseHeaders(valid ? status.get() : 401, bytes.length);
                exchange.getResponseBody().write(bytes);
                exchange.close();
            });
        }
        server.start();
        try {
            var command = new VoiceDispatchCommand(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                    1, "test-id", UUID.randomUUID(), "private", "+12025550109", "en-IN", "default", "LIVE");
            String valid = """
                    {"accepted":true,"providerCallId":"%s","roomName":"%s","dispatchMode":"LIVE",
                    "providerAccount":"default","callAttemptId":"%s"}
                    """.formatted(command.liveIdentity(), command.room(), command.callAttemptId());
            reply.set(valid);
            assertThat(provider.initiateCall(command).live()).isTrue();
            assertThat(request.get()).contains(command.callAttemptId().toString()).doesNotContain("private");
            reply.set(valid.replace("LIVE", "DRY_RUN"));
            assertThat(provider.initiateCall(command).ambiguousTimeout()).isTrue();
            for (String bad : new String[]{"{}", "invalid", valid.replace("true", "false"),
                    valid.replace("default", "other"),
                    valid.replace(command.callAttemptId().toString(), UUID.randomUUID().toString()),
                    valid.replace("\"" + command.liveIdentity() + "\"", "null"),
                    valid.replace(command.liveIdentity(), ""),
                    valid.replace(command.liveIdentity(), "a".repeat(129)),
                    valid.replace("\"" + command.room() + "\"", "null"),
                    valid.replace(command.room(), ""),
                    valid.replace(command.room(), "b".repeat(161))}) {
                reply.set(bad);
                assertThat(provider.initiateCall(command).ambiguousTimeout()).as(bad).isTrue();
            }

            var dry = new VoiceDispatchCommand(command.merchantId(), command.callSessionId(), command.callAttemptId(),
                    1, "test-id", command.orderId(), "private", command.phoneNumber(), "en-IN", "default", "DRY_RUN");
            reply.set(valid.replace("LIVE", "DRY_RUN").replace(command.liveIdentity(), "dryrun-" + UUID.randomUUID()));
            assertThat(provider.initiateCall(dry).accepted()).isTrue();
            assertThat(provider.initiateCall(dry).live()).isFalse();
            reply.set(valid.replace("LIVE", "DRY_RUN"));
            assertThat(provider.initiateCall(dry).ambiguousTimeout()).isTrue();
            reply.set(reply.get().replace("\"" + command.liveIdentity() + "\"", "null"));
            assertThat(provider.initiateCall(dry).ambiguousTimeout()).isTrue();

            reply.set(valid);
            proof.set(false);
            assertThat(provider.initiateCall(command).ambiguousTimeout()).isTrue();
            proof.set(true);
            status.set(422);
            assertThat(provider.initiateCall(command).ambiguousTimeout()).isFalse();
            assertThat(provider.lookup(command).ambiguousTimeout()).isTrue();
            for (int code : new int[]{403, 404, 409, 500, 503}) {
                status.set(code);
                assertThat(provider.initiateCall(command).ambiguousTimeout()).isTrue();
            }
            status.set(200);
            assertThat(provider.lookup(command).live()).isTrue();
            assertThat(request.get()).contains("STATUS");
        } finally {
            server.stop(0);
        }
    }
}
