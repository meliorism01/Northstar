package com.ordexa.calling;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ordexa.calling.dto.CallingDtos.UpdateCallingConfigurationRequest;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.integration.HttpVoiceServiceCallingProvider;
import com.ordexa.calling.integration.VoiceDispatchResult;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

abstract class CallingCallbackFixture {
    static final String EVIDENCE_KEY = UUID.randomUUID().toString();
    private static final String WEBHOOK_KEY = UUID.randomUUID().toString();

    @DynamicPropertySource
    static void settings(DynamicPropertyRegistry registry) {
        registry.add("ordexa.calling.webhook-secret", () -> WEBHOOK_KEY);
        registry.add("ordexa.calling.evidence-secret", () -> EVIDENCE_KEY);
        registry.add("ordexa.calling.dispatch-mode", () -> "LIVE"); // Injected fake only
        registry.add("ordexa.calling.voice-service-url", () -> "http://127.0.0.1:1");
        registry.add("ordexa.calling.provider", () -> "VOICE_SERVICE");
        registry.add("ordexa.calling.scheduler-enabled", () -> false);
    }

    @TestConfiguration
    static class Daytime {
        @Bean @Primary Clock callbackClock() {
            return Clock.fixed(Instant.parse("2026-12-18T09:00:00Z"), java.time.ZoneOffset.UTC);
        }
    }

    @MockitoSpyBean HttpVoiceServiceCallingProvider provider;

    @BeforeEach
    void fakeProvider() {
        doAnswer(invocation -> new VoiceDispatchResult(true, false, "VOICE_SERVICE",
                "voice-" + UUID.randomUUID(), "room-" + UUID.randomUUID(), true, null))
                .when(provider).initiateCall(any());
    }

    @Autowired
    protected MockMvc mockMvc;

    @Autowired
    protected ObjectMapper objectMapper;

    @Autowired
    protected WebhookSignatureVerifier signatureVerifier;

    @Autowired
    protected CallSessionRepository callSessionRepository;

    @Autowired
    protected CallAttemptRepository callAttemptRepository;

    @Autowired
    protected ApplicationEventPublisher eventPublisher;

    @Autowired
    protected Clock clock;

    protected String registerAndLoginMerchant(String suffix, String provider) throws Exception {
        String email = "calling." + suffix + "." + UUID.randomUUID().toString().substring(0, 6) + "@northstar.test";
        String password = "Test!" + UUID.randomUUID() + "Aa1";
        Map<String, Object> reg = Map.of(
                "businessName", "Northstar Calling Brand " + suffix,
                "ownerName", "Founder " + suffix,
                "email", email,
                "password", password);

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(reg)))
                .andExpect(status().isCreated());

        MvcResult loginRes = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", password))))
                .andExpect(status().isOk())
                .andReturn();

        JsonNode root = objectMapper.readTree(loginRes.getResponse().getContentAsString());
        String token = root.path("data").path("accessToken").asText();

        var cfg = new UpdateCallingConfigurationRequest(
                true,
                provider,
                "hi-IN",
                "hi-IN,en-IN",
                3,
                30,
                120,
                90,
                23,
                5,
                true,
                true);

        mockMvc.perform(put("/api/v1/calling/configuration")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(cfg)))
                .andExpect(status().isOk());

        return token;
    }

    protected JsonNode createOrder(
            String token,
            String orderNumber,
            String phone,
            String paymentMethod,
            String unitPrice,
            String address) throws Exception {
        Map<String, Object> req = Map.of(
                "orderNumber", orderNumber,
                "source", "MANUAL",
                "customerName", "Buyer " + orderNumber,
                "customerPhone", phone,
                "paymentMethod", paymentMethod,
                "currency", "INR",
                "shippingAddress", address,
                "items", List.of(Map.of(
                        "productName", "Ayurvedic Kumkumadi Serum",
                        "sku", "NS-SERUM-01",
                        "quantity", 1,
                        "unitPrice", new java.math.BigDecimal(unitPrice))));

        MvcResult res = mockMvc.perform(post("/api/v1/orders")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isCreated())
                .andReturn();

        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data").path("order");
    }

    @Autowired protected com.ordexa.calling.service.DispatchWorker worker;
    @Autowired protected JdbcTemplate jdbc;

    protected JsonNode signed(JsonNode body) throws Exception {
        return signed(body, true);
    }

    protected JsonNode signed(JsonNode body, boolean attest) throws Exception {
        return signed(body, attest, 200);
    }

    protected JsonNode signed(JsonNode body, boolean attest, int statusCode) throws Exception {
        String raw = body.toString();
        long ts = clock.instant().getEpochSecond();
        var response = mockMvc.perform(post("/api/v1/calling/webhooks/provider")
                .header("X-Northstar-Timestamp", ts)
                .header("X-Northstar-Evidence-Signature", attest
                        ? WebhookSignatureVerifier.computeSignatureWithSecret(EVIDENCE_KEY, ts, raw) : "invalid")
                .header("X-Northstar-Signature", signatureVerifier.computeSignature(ts, raw))
                .contentType(MediaType.APPLICATION_JSON).content(raw))
                .andExpect(status().is(statusCode)).andReturn().getResponse();
        return objectMapper.readTree(response.getContentAsString()).get("data");
    }

    protected CallAttempt ensureAttempt(String token, UUID sessionId) throws Exception {
        if (callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sessionId).isEmpty()) {
            mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", sessionId)
                            .header("Authorization", "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{}"))
                    .andExpect(status().isOk());
        }
        var attempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sessionId).orElseThrow();
        worker.runOne(attempt.getId());
        return callAttemptRepository.findById(attempt.getId()).orElseThrow();
    }


    protected String fixtureToken;

    protected ObjectNode fixture() throws Exception {
        String token = registerAndLoginMerchant("fixture", "VOICE_SERVICE");
        fixtureToken = token;
        var order = createOrder(token, "ORD-123456", "9811001101", "COD", "499", "Test lane 100");
        UUID id = UUID.fromString(order.get("id").asText());
        UUID sid = callSessionRepository.findByMerchantIdAndOrder_Id(
                UUID.fromString(order.get("merchantId").asText()), id).orElseThrow().getId();
        var attempt = ensureAttempt(token, sid);
        return proposal(order, sid, attempt);
    }

    protected ObjectNode proposal(JsonNode order, UUID sid, CallAttempt attempt) {
        UUID id = id(order, "id");
        String now = OffsetDateTime.now(clock).toString();
        var p = objectMapper.createObjectNode().put("eventId", UUID.randomUUID().toString())
                .put("eventType", "CALL_COMPLETED").put("schemaVersion", 2)
                .put("merchantId", order.get("merchantId").asText()).put("orderId", id.toString())
                .put("provider", "VOICE_SERVICE").put("providerAccount", "default").put("executionMode", "LIVE")
                .put("callSessionId", sid.toString()).put("callAttemptId", attempt.getId().toString())
                .put("providerCallId", attempt.getProviderCallId()).put("roomName", attempt.getRoomName())
                .put("occurredAt", now).put("outcome", "CONFIRMED");
        var turns = p.putArray("transcriptTurns");
        var text = List.of(
                "नमस्ते, मैं एक स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। अगर आपने ऑर्डर किया है तो अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या भुगतान की जानकारी न दें।",
                "Buyer ORD-123456 ORD-123456",
                "क्या आप उसी ऑर्डर को कन्फर्म करके डिलीवरी पर नकद भुगतान करना चाहते हैं? अपना निर्णय साफ़ बताइए।",
                "हाँ जी, ऑर्डर कन्फर्म कर दीजिए।");
        for (int i = 0; i < text.size(); i++) {
            turns.addObject().put("role", i % 2 == 0 ? "AGENT" : "CUSTOMER").put("text", text.get(i))
                    .put("turnIndex", i).put("language", "hi-IN").put("occurredAt", now);
        }
        return p;
    }

    protected UUID id(JsonNode p, String key) {
        return UUID.fromString(p.get(key).asText());
    }

    protected String orderStatus(JsonNode p) {
        return jdbc.queryForObject("select order_status from orders where id=?", String.class, id(p, "orderId"));
    }

    protected int confirmations(JsonNode p) {
        return jdbc.queryForObject("select count(*) from order_status_history where order_id=? and new_status='CONFIRMED'",
                Integer.class, id(p, "orderId"));
    }
}
