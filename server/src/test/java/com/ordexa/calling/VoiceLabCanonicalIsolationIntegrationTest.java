package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.lab.VoiceLabService;
import com.sun.net.httpserver.HttpServer;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * End-to-end Spring Boot + database proof that Voice Lab `APPLIED / CONFIRMED` decisions
 * (both OFFLINE_DETERMINISTIC and WebRTC webhook flows) never read or mutate canonical merchant
 * orders, customers, call_sessions, call_attempts, call_dispatches, or audit tables — even when
 * the active merchant owns a real canonical COD order with the exact same `ORD-472951` reference.
 */
@SpringBootTest(properties = {
        "ordexa.calling.voice-lab.enabled=true",
        "ordexa.calling.webhook-secret=wh_canonical_isolation_test_secret_at_least_32_bytes",
        "ordexa.calling.evidence-secret=ev_canonical_isolation_test_secret_at_least_32_bytes",
        "ordexa.calling.scheduler-enabled=false",
        "spring.datasource.url=jdbc:h2:mem:voicelab_isolation_db;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"
})
@AutoConfigureMockMvc
@ActiveProfiles("test")
class VoiceLabCanonicalIsolationIntegrationTest {

    private static final String EV_SECRET = "ev_canonical_isolation_test_secret_at_least_32_bytes";

    private static final List<String> CANONICAL_TABLES = List.of(
            "orders", "order_status_history", "customers", "customer_behavioural_events",
            "customer_calling_preferences", "calling_configurations", "call_sessions",
            "call_dispatches", "call_attempts", "call_transcripts", "call_events", "call_business_actions",
            "rto_risk_assessments", "intervention_recommendations", "audit_logs");

    private static HttpServer fakeVoiceGateway;

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Clock clock;
    @Autowired WebhookSignatureVerifier signer;
    @Autowired VoiceLabService voiceLabService;

    @BeforeAll
    static void startFakeVoiceGateway() throws Exception {
        fakeVoiceGateway = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        fakeVoiceGateway.createContext("/v1/dev/voice-lab/readiness", ex -> {
            byte[] resp = "{\"ok\":true,\"voiceLabEnabled\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, resp.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(resp); }
        });
        fakeVoiceGateway.createContext("/v1/dev/voice-lab/rooms", ex -> {
            byte[] resp = ("{\"ok\":true,\"simulatedProviders\":true,\"wsUrl\":\"ws://127.0.0.1:7880\","
                    + "\"participantToken\":\"scoped-lab-jwt\"}").getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders("DELETE".equals(ex.getRequestMethod()) ? 200 : 201, resp.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(resp); }
        });
        fakeVoiceGateway.start();
    }

    @AfterAll
    static void stopFakeVoiceGateway() {
        if (fakeVoiceGateway != null) fakeVoiceGateway.stop(0);
    }

    @DynamicPropertySource
    static void registerDynamicProps(DynamicPropertyRegistry registry) {
        registry.add("ordexa.calling.voice-service-url",
                () -> "http://127.0.0.1:" + fakeVoiceGateway.getAddress().getPort());
    }

    @Test
    void appliedConfirmationInVoiceLabLeavesAllCanonicalMerchantTablesBitForBitUnchanged() throws Exception {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        String email = "kaveri-" + suffix + "@example.invalid";
        String password = "Test!" + UUID.randomUUID() + "Aa1";

        mvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "businessName", "Kaveri Crafts",
                                "ownerName", "Kaveri Owner",
                                "email", email,
                                "password", password))))
                .andExpect(status().isCreated());

        String token = data(mvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("email", email, "password", password))))
                .andExpect(status().isOk()).andReturn()).get("accessToken").asText();

        // Persist a REAL canonical merchant COD order with the exact same reference `ORD-472951`
        MvcResult realOrderCreated = mvc.perform(post("/api/v1/orders")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "orderNumber", "ORD-472951",
                                "customerName", "Rohan Verma",
                                "customerPhone", "+919811223344",
                                "paymentMethod", "COD",
                                "shippingAddress", "42 Craft Lane, Jaipur 302001",
                                "items", List.of(Map.of(
                                        "productName", "Handwoven Cotton Kurta Set",
                                        "sku", "KC-KURTA-1",
                                        "quantity", 1,
                                        "unitPrice", 1499))))))
                .andExpect(status().isCreated())
                .andReturn();

        JsonNode realOrder = data(realOrderCreated).get("order");
        UUID realMerchantId = UUID.fromString(realOrder.get("merchantId").asText());
        UUID realOrderId = UUID.fromString(realOrder.get("id").asText());
        assertThat(realOrder.get("orderStatus").asText()).isEqualTo("CREATED");

        // Snapshot ALL 14 canonical tables before any Voice Lab execution
        JsonNode beforeSnapshot = snapshotCanonicalTables();

        // 1. Run complete OFFLINE_DETERMINISTIC Voice Lab confirmation -> AUTHORIZED / applied=true
        JsonNode offlineStarted = data(mvc.perform(post("/api/v1/dev/voice-lab/sessions")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"mode\":\"OFFLINE_DETERMINISTIC\",\"language\":\"en-IN\"}"))
                .andExpect(status().isCreated()).andReturn());
        String offlineSessionId = offlineStarted.get("sessionId").asText();

        mvc.perform(post("/api/v1/dev/voice-lab/sessions/{id}/offline-turn", offlineSessionId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"customerUtterance\":\"Rohan Verma ORD-472951\",\"language\":\"en-IN\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.recipientVerified").value(true));

        mvc.perform(post("/api/v1/dev/voice-lab/sessions/{id}/offline-turn", offlineSessionId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"customerUtterance\":\"Yes, confirm my order.\",\"language\":\"en-IN\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.finalDecision.decision").value("AUTHORIZED"))
                .andExpect(jsonPath("$.data.finalDecision.applied").value(true));

        mvc.perform(post("/api/v1/dev/voice-lab/sessions/{id}/stop", offlineSessionId)
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());

        // 2. Run complete WebRTC Voice Lab webhook confirmation -> AUTHORIZED / applied=true
        JsonNode webrtcStarted = data(mvc.perform(post("/api/v1/dev/voice-lab/sessions")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"mode\":\"LOCAL_WEBRTC_FAKE_PROVIDERS\",\"language\":\"en-IN\"}"))
                .andExpect(status().isCreated()).andReturn());

        UUID labSessionId = UUID.fromString(webrtcStarted.get("sessionId").asText());
        UUID labAttemptId = UUID.fromString(webrtcStarted.get("callAttemptId").asText());
        String roomName = webrtcStarted.get("roomName").asText();
        String participantIdentity = webrtcStarted.get("participantIdentity").asText();
        UUID syntheticLabOrderId = extractSyntheticOrderId();
        assertThat(syntheticLabOrderId).isNotEqualTo(realOrderId);

        OffsetDateTime startedAt = OffsetDateTime.parse(webrtcStarted.get("startedAt").asText());
        OffsetDateTime occurredAt = startedAt.plusSeconds(6);
        String greetingEn = "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name followed by your order reference. Never share OTPs or payment details.";
        String codEn = "Thank you. Your cash-on-delivery order from Kaveri Crafts for Handwoven Cotton Kurta Set totals INR 1499.00. Would you like to confirm this order for cash on delivery?";

        // Attempt to substitute the REAL canonical orderId in a `voice-lab-*` webhook must be REJECTED (`BINDING_MISMATCH`)
        OutcomeProposal forgedRealOrderProposal = new OutcomeProposal(
                "evt-forged-real-order", "CALL_COMPLETED", labSessionId, labAttemptId,
                participantIdentity, roomName, Intent.CONFIRMED, 6,
                null, null, null, null, null,
                List.of(
                        new Turn(0, "AGENT", greetingEn, "en-IN", null, startedAt.plusSeconds(1)),
                        new Turn(1, "CUSTOMER", "Rohan Verma ORD-472951", "en-IN", null, startedAt.plusSeconds(2)),
                        new Turn(2, "AGENT", codEn, "en-IN", null, startedAt.plusSeconds(4)),
                        new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", null, startedAt.plusSeconds(5))),
                2, realMerchantId, realOrderId, "VOICE_SERVICE", "default", "LIVE", occurredAt, null);
        String forgedBody = json.writeValueAsString(forgedRealOrderProposal);
        long ts = occurredAt.toEpochSecond();
        mvc.perform(post("/api/v1/calling/webhooks/provider")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Northstar-Timestamp", String.valueOf(ts))
                        .header("X-Northstar-Signature", signer.computeSignature(ts, forgedBody))
                        .header("X-Northstar-Evidence-Signature", WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, forgedBody))
                        .content(forgedBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.decision").value("REJECTED"))
                .andExpect(jsonPath("$.data.reason").value("BINDING_MISMATCH"))
                .andExpect(jsonPath("$.data.applied").value(false));

        // Legitimate synthetic lab proposal returns AUTHORIZED / applied=true strictly in-memory
        OutcomeProposal validLabProposal = new OutcomeProposal(
                "evt-valid-lab-order", "CALL_COMPLETED", labSessionId, labAttemptId,
                participantIdentity, roomName, Intent.CONFIRMED, 6,
                null, null, null, null, null,
                forgedRealOrderProposal.transcriptTurns(),
                2, realMerchantId, syntheticLabOrderId, "VOICE_SERVICE", "default", "LIVE", occurredAt, null);
        String validBody = json.writeValueAsString(validLabProposal);
        mvc.perform(post("/api/v1/calling/webhooks/provider")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Northstar-Timestamp", String.valueOf(ts))
                        .header("X-Northstar-Signature", signer.computeSignature(ts, validBody))
                        .header("X-Northstar-Evidence-Signature", WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, validBody))
                        .content(validBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.decision").value("AUTHORIZED"))
                .andExpect(jsonPath("$.data.applied").value(true));

        mvc.perform(post("/api/v1/dev/voice-lab/sessions/{id}/stop", labSessionId)
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());

        // Verify the real canonical `ORD-472951` order is STILL `CREATED` and ALL 14 canonical tables are 100% identical!
        mvc.perform(get("/api/v1/orders/{id}", realOrderId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.order.orderStatus").value("CREATED"));
        assertThat(snapshotCanonicalTables()).isEqualTo(beforeSnapshot);
    }

    private UUID extractSyntheticOrderId() throws Exception {
        var f = VoiceLabService.class.getDeclaredField("activeSession");
        f.setAccessible(true);
        Object s = f.get(voiceLabService);
        var of = s.getClass().getDeclaredField("orderId");
        of.setAccessible(true);
        return (UUID) of.get(s);
    }

    private JsonNode data(MvcResult res) throws Exception {
        return json.readTree(res.getResponse().getContentAsByteArray()).get("data");
    }

    private JsonNode snapshotCanonicalTables() {
        Map<String, Object> out = new LinkedHashMap<>();
        for (String table : CANONICAL_TABLES) {
            out.put(table, jdbc.queryForList("select * from " + table + " order by 1"));
        }
        return json.valueToTree(out);
    }
}
