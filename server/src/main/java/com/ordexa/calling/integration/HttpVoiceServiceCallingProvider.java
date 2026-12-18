package com.ordexa.calling.integration;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/** Signed dispatch and positive-only lookup against the account-isolated Node voice gateway. */
@Component
public class HttpVoiceServiceCallingProvider implements VoiceCallingProvider {

    public static final String CODE = "VOICE_SERVICE";
    private static final Logger log = LoggerFactory.getLogger(HttpVoiceServiceCallingProvider.class);
    private static final Capabilities CAPABILITIES =
            new Capabilities(false, Recovery.POSITIVE_LOOKUP, true, true, true);

    private final CallingProperties properties;
    private final WebhookSignatureVerifier signatureVerifier;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final HttpClient httpClient;

    public HttpVoiceServiceCallingProvider(
            CallingProperties properties,
            WebhookSignatureVerifier signatureVerifier,
            ObjectMapper objectMapper,
            Clock clock) {
        this.properties = properties;
        this.signatureVerifier = signatureVerifier;
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(Math.min(5, properties.httpTimeoutSeconds())))
                .build();
    }

    @Override
    public String providerCode() {
        return CODE;
    }

    @Override
    public Capabilities capabilities() {
        return CAPABILITIES;
    }

    @Override
    public VoiceDispatchResult initiateCall(VoiceDispatchCommand command) {
        return exchange(command, false);
    }

    @Override
    public VoiceDispatchResult lookup(VoiceDispatchCommand command) {
        return exchange(command, true);
    }

    private VoiceDispatchResult exchange(VoiceDispatchCommand command, boolean lookup) {
        try {
            Map<String, Object> bodyMap = new LinkedHashMap<>();
            bodyMap.put("operation", lookup ? "STATUS" : "DISPATCH");
            bodyMap.put("providerAccount", command.providerAccount());
            bodyMap.put("dispatchMode", command.dispatchMode());
            bodyMap.put("profile", "northstar-cod-verify");
            bodyMap.put("idempotencyKey", command.idempotencyKey());
            bodyMap.put("merchantId", command.merchantId().toString());
            bodyMap.put("callSessionId", command.callSessionId().toString());
            bodyMap.put("callAttemptId", command.callAttemptId().toString());
            bodyMap.put("attemptNumber", command.attemptNumber());
            bodyMap.put("orderId", command.orderId().toString());
            bodyMap.put("phone", command.phoneNumber());
            bodyMap.put("lang", command.language());
            String jsonBody = objectMapper.writeValueAsString(bodyMap);
            long ts = Instant.now(clock).getEpochSecond();
            String signature = signatureVerifier.computeSignature(ts, jsonBody);

            String endpoint = properties.voiceServiceUrl().replaceAll("/+$", "")
                    + (lookup ? "/v1/calls/status" : "/v1/calls/dispatch");
            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(endpoint))
                    .timeout(Duration.ofSeconds(properties.httpTimeoutSeconds()))
                    .header("Content-Type", "application/json")
                    .header("X-Idempotency-Key", command.idempotencyKey())
                    .header("X-Northstar-Timestamp", String.valueOf(ts))
                    .header("X-Northstar-Signature", signature)
                    .POST(HttpRequest.BodyPublishers.ofString(jsonBody))
                    .build();

            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            int status = response.statusCode();
            String proof = "response:" + signature + ":" + status + ":" + response.body();
            if (!signatureVerifier.verify(Long.toString(ts),
                    response.headers().firstValue("X-Northstar-Signature").orElse(null), proof)) {
                log.warn("calling attempt={} op={} status={} result=UNVERIFIED_RESPONSE",
                        command.callAttemptId(), lookup ? "STATUS" : "DISPATCH", status);
                return VoiceDispatchResult.ambiguousTimeout(CODE, "UNVERIFIED_RESPONSE");
            }
            if (status == 422 && !lookup) {
                log.warn("calling attempt={} op=DISPATCH status=422 result=PREFLIGHT_REJECTED", command.callAttemptId());
                return VoiceDispatchResult.rejected(CODE, "PREFLIGHT_REJECTED");
            }
            if (status != 200 && status != 202) {
                log.warn("calling attempt={} op={} status={} result=AMBIGUOUS",
                        command.callAttemptId(), lookup ? "STATUS" : "DISPATCH", status);
                return VoiceDispatchResult.ambiguousTimeout(CODE, "NO_PROOF");
            }

            JsonNode root = objectMapper.readTree(response.body());
            String call = root.path("providerCallId").textValue();
            boolean live = "LIVE".equals(command.dispatchMode());
            if (!root.path("accepted").isBoolean() || !root.path("accepted").booleanValue()
                    || !command.providerAccount().equals(root.path("providerAccount").textValue())
                    || !command.callAttemptId().toString().equals(root.path("callAttemptId").textValue())
                    || !command.dispatchMode().equals(root.path("dispatchMode").textValue())
                    || !command.room().equals(root.path("roomName").textValue())
                    || !(live ? command.liveIdentity().equals(call) : call != null && call.matches("dryrun-[a-f0-9-]{36}"))) {
                log.warn("calling attempt={} op={} result=BINDING_MISMATCH",
                        command.callAttemptId(), lookup ? "STATUS" : "DISPATCH");
                return VoiceDispatchResult.ambiguousTimeout(CODE, "BINDING_MISMATCH");
            }
            log.info("calling attempt={} op={} status={} replay={} result=ACCEPTED",
                    command.callAttemptId(), lookup ? "STATUS" : "DISPATCH", status,
                    root.path("deduplicated").asBoolean(false));
            return new VoiceDispatchResult(true, false, CODE, call, command.room(), live, null);
        } catch (Exception ex) {
            log.warn("calling attempt={} op={} error={} result=AMBIGUOUS",
                    command.callAttemptId(), lookup ? "STATUS" : "DISPATCH", ex.getClass().getSimpleName());
            if (ex instanceof InterruptedException) Thread.currentThread().interrupt();
            return VoiceDispatchResult.ambiguousTimeout(CODE, "Dispatch response could not be verified");
        }
    }
}
