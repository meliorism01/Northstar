package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.integration.HttpVoiceServiceCallingProvider;
import com.ordexa.calling.integration.VoiceDispatchCommand;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class VoiceDispatchContractTest {
    @Test
    void minimalSignedDispatchAndLiveSnapshotRequireValidResponse() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var settings = new CallingProperties(true, "VOICE_SERVICE", "http://127.0.0.1:" + server.getAddress().getPort(),
                UUID.randomUUID().toString(), false, null, null, null);
        var clock = Clock.systemUTC();
        var signer = new WebhookSignatureVerifier(settings, clock);
        var provider = new HttpVoiceServiceCallingProvider(settings, signer, new ObjectMapper(), clock);
        var reply = new AtomicReference<String>();
        var request = new AtomicReference<String>();
        server.createContext("/v1/calls/dispatch", exchange -> {
            var h = exchange.getRequestHeaders();
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            boolean valid = signer.verify(h.getFirst("X-Northstar-Timestamp"), h.getFirst("X-Northstar-Signature"), body);
            request.set(body);
            byte[] bytes = reply.get().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(valid ? 202 : 401, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
        try {
            var command = new VoiceDispatchCommand(UUID.randomUUID(), "private", UUID.randomUUID(), UUID.randomUUID(),
                    1, "test-id", UUID.randomUUID(), "private", UUID.randomUUID(), "private", "+12025550109",
                    "en-IN", "private", 1, null, "INR", "private", "private");
            String valid = """
                    {"accepted":true,"providerCallId":"voice-test","roomName":"room","dispatchMode":"LIVE"}
                    """;
            reply.set(valid);
            assertThat(provider.initiateCall(command).live()).isTrue();
            assertThat(request.get()).contains(command.callAttemptId().toString()).doesNotContain("private");
            reply.set(valid.replace("LIVE", "DRY_RUN"));
            assertThat(provider.initiateCall(command).live()).isFalse();
            for (String bad : new String[]{"{}", "invalid", valid.replace("true", "false"),
                    valid.replace("\"voice-test\"", "null"), valid.replace("voice-test", ""),
                    valid.replace("voice-test", "a".repeat(129)), valid.replace("\"room\"", "null"),
                    valid.replace("\"room\"", "\"\""), valid.replace("\"room\"", "\"" + "b".repeat(161) + "\""),
                    valid.replace("}", ",\"providerAccount\":\"unexpected\"}")}) {
                reply.set(bad);
                assertThat(provider.initiateCall(command).ambiguousTimeout()).as(bad).isTrue();
            }

            var acctSettings = new CallingProperties(true, "VOICE_SERVICE", "vobiz-in",
                    "http://127.0.0.1:" + server.getAddress().getPort(), settings.webhookSecret(), false, null, null, null);
            var acctProvider = new HttpVoiceServiceCallingProvider(acctSettings, new WebhookSignatureVerifier(acctSettings, clock),
                    new ObjectMapper(), clock);
            reply.set(valid);
            assertThat(acctProvider.initiateCall(command).ambiguousTimeout()).isTrue();
            reply.set(valid.replace("}", ",\"providerAccount\":\"other\"}"));
            assertThat(acctProvider.initiateCall(command).ambiguousTimeout()).isTrue();
            reply.set(valid.replace("}", ",\"providerAccount\":\"vobiz-in\"}"));
            assertThat(acctProvider.initiateCall(command).live()).isTrue();
            assertThat(request.get()).contains("\"providerAccount\":\"vobiz-in\"");
        } finally {
            server.stop(0);
        }
    }
}
