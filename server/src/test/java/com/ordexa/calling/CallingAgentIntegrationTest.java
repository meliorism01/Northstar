package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ordexa.calling.events.OrderCreatedForCallingEvent;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.service.CallingWorkflowService;
import com.ordexa.intervention.assembler.InterventionInputAssembler;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CallingCallbackFixture.Daytime.class)
class CallingAgentIntegrationTest extends CallingCallbackFixture {

    @Autowired
    private InterventionInputAssembler interventionInputs;

    private String registerAndLoginMerchant(String suffix) throws Exception {
        return registerAndLoginMerchant(suffix, "SANDBOX");
    }

    @ParameterizedTest
    @CsvSource({
        "CONFIRMED,Yes confirm my order", "CANCELLATION_REQUESTED,Cancel",
        "CONFIRMED,Haan", "CANCELLATION_REQUESTED,Order cancel mat karna",
        "CONFIRMED,Kal delivery hogi tabhi lunga", "CONFIRMED,Main Rohan nahi hoon",
        "CONFIRMED,MISSING", "CONFIRMED,MALFORMED", "CONFIRMED,SANDBOX_PREVIEW",
        "CONFIRMED,BAD_ATTEMPT", "CONFIRMED,DELIVERED", "CONFIRMED,CANCELLED",
        "CONFIRMED,REPLAY", "CONFIRMED,LATE", "CONFIRMED,CONFLICT"
    })
    void untrustedOutcomeCannotChangeBusinessState(String outcome, String scenario) throws Exception {
        String token = registerAndLoginMerchant("unsafe");
        var order = createOrder(token, "ORD-CASE", "9811001101", "COD", "499", "Test lane 100");
        UUID id = UUID.fromString(order.get("id").asText());
        UUID sid = callSessionRepository.findByMerchantIdAndOrder_Id(
                UUID.fromString(order.get("merchantId").asText()), id).orElseThrow().getId();
        var attempt = ensureAttempt(token, sid);
        var body = objectMapper.createObjectNode().put("eventId", UUID.randomUUID().toString())
                .put("eventType", "CALL_COMPLETED").put("callSessionId", sid.toString())
                .put("callAttemptId", attempt.getId().toString()).put("providerCallId", attempt.getProviderCallId())
                .put("roomName", attempt.getRoomName()).put("outcome", outcome);
        if (!scenario.equals("MISSING")) {
            body.putArray("transcriptTurns").addObject().put("turnIndex", 0)
                    .put("role", scenario.equals("MALFORMED") ? "TOOL" : "CUSTOMER").put("text", scenario);
        }
        String initial = "CREATED";
        switch (scenario) {
            case "SANDBOX_PREVIEW" -> body.put("executionMode", scenario);
            case "BAD_ATTEMPT" -> body.put("callAttemptId", UUID.randomUUID().toString());
            case "DELIVERED", "CANCELLED" -> {
                initial = scenario;
                jdbc.update("update orders set order_status=? where id=?", scenario, id);
            }
            case "CONFLICT", "LATE", "REPLAY" -> {
                signed(body);
                if (!scenario.equals("REPLAY")) body.put("eventId", UUID.randomUUID().toString());
                if (scenario.equals("CONFLICT")) body.put("outcome", "CANCELLATION_REQUESTED");
                if (scenario.equals("LATE")) body.put("outcome", "NO_ANSWER");
            }
        }
        signed(body);
        assertThat(jdbc.queryForObject("select order_status from orders where id=?", String.class, id))
                .as(scenario).isEqualTo(initial);
        assertThat(jdbc.queryForObject("select final_outcome from call_sessions where id=?", String.class, sid))
                .as(scenario).isNull();
    }

    @Test
    void everyEligibleCodOrderEntersCallingWorkflowRegardlessOfRtoRiskWhilePrepaidDoesNot() throws Exception {
        String token = registerAndLoginMerchant("universal");

        // 1. Low-risk COD order (low value Rs 499, complete address with landmark)
        JsonNode lowRiskCod = createOrder(
                token, "ORD-LOW-101", "9811001101", "COD", "499.00",
                "House 14, Block C, Near City Park, Indiranagar, Bengaluru 560038");

        // 2. High-risk COD order (high value Rs 4999, brief address without landmark)
        JsonNode highRiskCod = createOrder(
                token, "ORD-HIGH-102", "9811001102", "COD", "4999.00",
                "MG Road Pune");

        // 3. Prepaid order -> must NOT enter COD calling queue
        createOrder(
                token, "ORD-PREP-103", "9811001103", "PREPAID", "1999.00",
                "Flat 201, Sector 18, Noida 201301");

        MvcResult queueRes = mockMvc.perform(get("/api/v1/calling/sessions")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andReturn();

        JsonNode items = objectMapper.readTree(queueRes.getResponse().getContentAsString())
                .path("data").path("items");
        assertThat(items.size()).isEqualTo(2);

        List<String> enrolledOrderNumbers = List.of(
                items.get(0).path("orderNumber").asText(),
                items.get(1).path("orderNumber").asText());
        assertThat(enrolledOrderNumbers).containsExactlyInAnyOrder("ORD-LOW-101", "ORD-HIGH-102");

        // Verify duplicate order event does NOT create duplicate sessions or attempts
        UUID merchantId = UUID.fromString(lowRiskCod.path("merchantId").asText());
        UUID lowOrderId = UUID.fromString(lowRiskCod.path("id").asText());
        long attemptsBefore = callAttemptRepository.countByMerchantId(merchantId);
        eventPublisher.publishEvent(new OrderCreatedForCallingEvent(merchantId, lowOrderId));
        assertThat(callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId)).hasSize(2);
        assertThat(callAttemptRepository.countByMerchantId(merchantId)).isEqualTo(attemptsBefore);

        // Verify high-risk session has HIGH risk band AND still entered queue
        String highOrderIdStr = highRiskCod.path("id").asText();
        mockMvc.perform(get("/api/v1/calling/orders/" + highOrderIdStr + "/rto-assessment")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.riskBand").value("HIGH"));
    }

    @Test
    void legacyWebhookSecurityAndTenantIsolation() throws Exception {
        String tokenA = registerAndLoginMerchant("alpha");
        String tokenB = registerAndLoginMerchant("beta");

        // Order 1: Legacy CONFIRMED with no attempt must fail closed.
        JsonNode ordConfirm = createOrder(
                tokenA, "ORD-CFM-201", "9822002201", "COD", "1599.00",
                "Flat 12B, Near Galleria Market, DLF Phase 4, Gurugram 122009");
        UUID ordConfirmId = UUID.fromString(ordConfirm.path("id").asText());
        UUID merchantA = UUID.fromString(ordConfirm.path("merchantId").asText());
        UUID sessionConfirmId = callSessionRepository
                .findByMerchantIdAndOrder_Id(merchantA, ordConfirmId).orElseThrow().getId();

        // Ensure attempt is initiated (if test runs during 23:00–05:00 IST window)
        mockMvc.perform(post("/api/v1/calling/sessions/" + sessionConfirmId + "/retry")
                        .header("Authorization", "Bearer " + tokenA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andReturn();

        // Unsigned webhook MUST fail with 401 WEBHOOK_SIGNATURE_INVALID
        String webhookBody = objectMapper.writeValueAsString(Map.of(
                "eventId", "wh-evt-confirm-201",
                "eventType", "CALL_COMPLETED",
                "callSessionId", sessionConfirmId.toString(),
                "outcome", "CONFIRMED",
                "durationSeconds", 48,
                "aiSummary", "Customer confirmed COD order and address in Hindi.",
                "customerIntent", "Confirmed Order",
                "transcriptTurns", List.of(
                        Map.of("turnIndex", 0, "role", "AGENT", "text", "Namaste, kya aap order confirm karte hain?"),
                        Map.of("turnIndex", 1, "role", "CUSTOMER", "text", "Haan ji confirm kar dijiye."))));

        mockMvc.perform(post("/api/v1/calling/webhooks/provider")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(webhookBody))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("WEBHOOK_SIGNATURE_INVALID"));

        // A valid HMAC cannot turn a legacy sandbox payload into a business action.
        assertThat(signed(objectMapper.readTree(webhookBody)).get("decision").asText()).isEqualTo("REJECTED");
        mockMvc.perform(get("/api/v1/orders/" + ordConfirmId).header("Authorization", "Bearer " + tokenA))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.order.orderStatus").value("CREATED"));

        // Tenant isolation: Merchant B cannot access Merchant A's call session
        mockMvc.perform(get("/api/v1/calling/sessions/" + sessionConfirmId)
                        .header("Authorization", "Bearer " + tokenB))
                .andExpect(status().isNotFound());

    }

    @Test
    void bindingAuthenticationAndMalformedRequests() throws Exception {
        var p = fixture();
        var other = fixture();
        for (String key : List.of("callAttemptId", "callSessionId", "merchantId", "orderId",
                "roomName", "providerCallId")) {
            var swapped = p.deepCopy().put(key, other.get(key).asText());
            assertThat(signed(swapped).get("reason").asText()).as(key).isEqualTo("BINDING_MISMATCH");
        }
        assertThat(signed(p.deepCopy().put("provider", "FAKE")).get("reason").asText()).isEqualTo("BINDING_MISMATCH");
        assertThat(signed(p.deepCopy().put("schemaVersion", 3)).get("reason").asText()).isEqualTo("UNSUPPORTED_SCHEMA");
        for (String mode : List.of("DRY_RUN", "SANDBOX_PREVIEW")) {
            assertThat(signed(next(p).put("executionMode", mode)).get("reason").asText()).isEqualTo("NOT_LIVE");
        }
        assertThat(signed(next(p), false).get("reason").asText()).isEqualTo("UNTRUSTED_CAPTURE");
        assertThat(signed(next(p).put("eventType", "CALL_PROGRESS")).get("reason").asText()).isEqualTo("INVALID_EVENT");
        assertThat(signed(next(p).put("callbackPreference", "LATER")).get("reason").asText()).isEqualTo("INVALID_EVENT");
        assertThat(signed(next(p).put("occurredAt", "2026-12-18T08:59:59Z")).get("reason").asText()).isEqualTo("STALE_EVENT");
        assertThat(signed(next(p).put("occurredAt", "2026-12-18T09:10:00Z")).get("reason").asText()).isEqualTo("STALE_EVENT");
        var progress = next(p).put("eventType", "CALL_PROGRESS");
        progress.remove("outcome");
        assertThat(signed(progress).get("reason").asText()).isEqualTo("PROGRESS");
        long ts = clock.instant().getEpochSecond();
        for (String malformed : List.of("null", "{", "{}", p + "{}", next(p).put("schemaVersion", "2").toString(),
                next(p).put("verified", true).toString(), next(p).put("outcome", "UNKNOWN").toString(),
                next(p).put("durationSeconds", -1).toString(), p.toString().replaceFirst("CONFIRMED", "BAD"),
                "{\"outcome\":1}", "{\"eventId\":\"x\",\"eventId\":\"y\"}")) {
            mockMvc.perform(post("/api/v1/calling/webhooks/provider").contentType(MediaType.APPLICATION_JSON)
                    .header("X-Northstar-Timestamp", ts)
                    .header("X-Northstar-Signature", signatureVerifier.computeSignature(ts, malformed))
                    .content(malformed)).andExpect(status().isBadRequest());
        }
        mockMvc.perform(post("/api/v1/calling/webhooks/provider").contentType(MediaType.APPLICATION_JSON)
                .header("X-Northstar-Timestamp", ts).header("X-Northstar-Signature", "bad")
                .content(p.toString())).andExpect(status().isUnauthorized());
        assertThat(orderStatus(p)).isEqualTo("CREATED");
        assertThat(orderStatus(other)).isEqualTo("CREATED");
        assertThat(signed(next(p)).get("applied").asBoolean()).isTrue();
    }

    private ObjectNode next(ObjectNode p) {
        return p.deepCopy().put("eventId", UUID.randomUUID().toString());
    }

    @ParameterizedTest
    @CsvSource({
        "CONFIRMED,AMBIGUOUS_INTENT", "REJECTED,DELIVERY_DISPUTE", "CANCELLATION_REQUESTED,CANCELLATION_NEEDS_ASSURANCE",
        "WRONG_RECIPIENT,WRONG_RECIPIENT", "CALLBACK_REQUESTED,CALLBACK_PREFERENCE",
        "ADDRESS_CHANGE_REQUESTED,ADDRESS_REVIEW", "HUMAN_ESCALATION,SUPPORT_REQUEST",
        "UNCERTAIN,AMBIGUOUS_INTENT", "LEGACY,LEGACY_EVIDENCE", "OPT_OUT,OPT_OUT_REVIEW", "DISABLED,POLICY_DISABLED"
    })
    void reviewIsTerminalAndPrivate(String scenario, String reason) throws Exception {
        var original = fixture();
        var p = original.deepCopy();
        switch (scenario) {
            case "LEGACY" -> p.remove(List.of("schemaVersion", "merchantId", "orderId", "executionMode", "provider", "providerAccount"));
            case "OPT_OUT" -> p.put("customerOptOut", true);
            case "DISABLED" -> jdbc.update("update calling_configurations set auto_confirm_order_on_yes=false where merchant_id=?",
                    id(p, "merchantId"));
            case "CONFIRMED" -> ((ObjectNode) p.at("/transcriptTurns/3")).put("text", "Don't cancel my order");
            default -> {
                p.put("outcome", scenario);
                if (scenario.equals("CALLBACK_REQUESTED")) p.put("callbackPreference", "EVENING");
                if (scenario.equals("REJECTED")) ((ObjectNode) p.at("/transcriptTurns/3")).put("text", "I refuse delivery");
                if (scenario.equals("CANCELLATION_REQUESTED")) ((ObjectNode) p.at("/transcriptTurns/3")).put("text", "Cancel my order");
            }
        }
        var reply = signed(p);
        assertThat(reply.get("reason").asText()).isEqualTo(reason);
        assertThat(reply.get("reviewRequired").asBoolean()).isTrue();
        assertThat(reply.get("applied").asBoolean()).isFalse();
        var session = callSessionRepository.findById(id(p, "callSessionId")).orElseThrow();
        assertThat(session.getStatus().name()).isEqualTo("ESCALATED");
        assertThat(session.getFinalOutcome()).isNull();
        assertThat(session.isDoNotCallFurther()).isTrue();
        assertThat(session.getNextAttemptAt()).isNull();
        assertThat(interventionInputs.assembleForOrder(session.getMerchantId(), id(original, "orderId"))
                .context().dncOptedOut()).isTrue();
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", session.getId())
                .header("Authorization", "Bearer " + fixtureToken)
                .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isUnprocessableEntity());
        assertThat(orderStatus(original)).isEqualTo("CREATED");
        assertThat(confirmations(original)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from call_transcripts where call_session_id=?",
                Integer.class, session.getId())).isZero();
        assertThat(jdbc.queryForObject("select count(*) from customer_calling_preferences where merchant_id=?",
                Integer.class, session.getMerchantId())).isZero();
        String audit = jdbc.queryForObject("select details from call_events where webhook_event_id=?",
                String.class, p.get("eventId").asText());
        assertThat(audit).contains(reason, "review=true", "applied=false").doesNotContain("Buyer", "ORD-123456");
        if (scenario.equals("CALLBACK_REQUESTED")) assertThat(audit).contains("EVENING");
        assertThat(signed(next(p).put("outcome", "CONFIRMED")).get("reason").asText()).isEqualTo("ATTEMPT_CLOSED");
    }

    @ParameterizedTest
    @ValueSource(strings = {"NO_ANSWER", "BUSY", "CALL_FAILED", "INVALID_NUMBER"})
    void operationalEventsNeverConfirm(String outcome) throws Exception {
        var p = fixture().put("outcome", outcome);
        p.remove("transcriptTurns");
        assertThat(signed(p).get("reason").asText()).isEqualTo("TELEPHONY_RESULT");
        var session = callSessionRepository.findById(id(p, "callSessionId")).orElseThrow();
        assertThat(session.getFinalOutcome().name()).isEqualTo(outcome);
        if (!outcome.equals("INVALID_NUMBER")) {
            assertThat(session.getStatus().name()).isEqualTo("RETRY_SCHEDULED");
            assertThat(session.getNextAttemptAt()).isNotNull();
        }
        assertThat(orderStatus(p)).isEqualTo("CREATED");
    }

    @Test
    void changedOrderOrAttemptCannotBeOverwritten() throws Exception {
        var p = fixture();
        jdbc.update("update orders set version=version+1 where id=?", id(p, "orderId"));
        assertThat(signed(p).get("reason").asText()).isEqualTo("ORDER_INELIGIBLE");
        jdbc.update("update call_sessions set attempt_count=attempt_count+1 where id=?", id(p, "callSessionId"));
        assertThat(signed(next(p)).get("reason").asText()).isEqualTo("ATTEMPT_CLOSED");
        assertThat(orderStatus(p)).isEqualTo("CREATED");
    }

    @Test
    void missingOrReboundSessionAndNonLiveAttemptFailClosed() throws Exception {
        var p = fixture();
        for (String key : List.of("callAttemptId", "callSessionId")) {
            var missing = next(p);
            missing.remove(key);
            assertThat(signed(missing).get("reason").asText()).isEqualTo("BINDING_MISMATCH");
        }
        assertThat(signed(next(p).put("callSessionId", UUID.randomUUID().toString())).get("reason").asText())
                .isEqualTo("BINDING_MISMATCH");
        jdbc.update("update call_attempts set live_order_version=null where id=?", id(p, "callAttemptId"));
        assertThat(signed(p).get("reason").asText()).isEqualTo("NOT_LIVE");
        assertThat(orderStatus(p)).isEqualTo("CREATED");
    }

    @Autowired
    private CallingWorkflowService workflow;

    @Test
    void timeoutClosesOnlyTheOriginalOpenAttemptAndDeniesLateConfirmation() throws Exception {
        var p = fixture();
        UUID sessionId = id(p, "callSessionId");
        UUID attemptId = id(p, "callAttemptId");
        jdbc.update("update call_sessions set last_attempt_at=?, attempt_count=2 where id=?",
                OffsetDateTime.now(clock).minusMinutes(6), sessionId);
        workflow.sweepTimedOutActiveSessions(100);
        assertThat(callAttemptRepository.findById(attemptId).orElseThrow().getEndedAt()).isNull();
        jdbc.update("update call_sessions set attempt_count=1 where id=?", sessionId);
        jdbc.update("update call_attempts set ended_at=? where id=?", OffsetDateTime.now(clock), attemptId);
        workflow.sweepTimedOutActiveSessions(100);
        assertThat(callAttemptRepository.findById(attemptId).orElseThrow().getOutcome()).isNull();
        jdbc.update("update call_attempts set ended_at=null where id=?", attemptId);
        assertThat(workflow.sweepTimedOutActiveSessions(100)).isOne();
        assertThat(signed(p).get("reason").asText()).isEqualTo("ATTEMPT_CLOSED");
        assertThat(confirmations(p)).isZero();
        assertThat(callAttemptRepository.findById(attemptId).orElseThrow().getOutcome()).isNull();
        assertThat(callSessionRepository.findById(sessionId).orElseThrow().getStatus().name()).isEqualTo("ESCALATED");
    }

    @Test
    void cannotRebindEvidenceSignedForAnotherConversation() throws Exception {
        var first = fixture();
        var other = fixture();
        long ts = clock.instant().getEpochSecond();
        String raw = other.toString();
        mockMvc.perform(post("/api/v1/calling/webhooks/provider").contentType(MediaType.APPLICATION_JSON)
                .header("X-Northstar-Timestamp", ts)
                .header("X-Northstar-Signature", signatureVerifier.computeSignature(ts, raw))
                .header("X-Northstar-Evidence-Signature",
                        WebhookSignatureVerifier.computeSignatureWithSecret(
                                EVIDENCE_KEY, ts, first.toString()))
                .content(raw)).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reason").value("UNTRUSTED_CAPTURE"));
        assertThat(orderStatus(other)).isEqualTo("CREATED");
        assertThat(orderStatus(first)).isEqualTo("CREATED");
        // Unattested spoofing cannot suppress the legitimate attested callback for `other`
        assertThat(signed(other).get("applied").asBoolean()).isTrue();
        assertThat(orderStatus(other)).isEqualTo("CONFIRMED");
        // Once `other`'s eventId is genuinely recorded, reusing it on `first` is an EVENT_CONFLICT
        assertThat(signed(first.put("eventId", other.get("eventId").asText())).get("reason").asText())
                .isEqualTo("EVENT_CONFLICT");
    }

    @Test
    void authorizedConfirmationAndReplay() throws Exception {
        var p = fixture();
        var result = signed(p);
        assertThat(result.get("reason").asText()).isEqualTo("EXPLICIT_CONFIRMATION");
        assertThat(result.get("applied").asBoolean()).isTrue();
        assertThat(orderStatus(p)).isEqualTo("CONFIRMED");
        assertThat(signed(p).get("decision").asText()).isEqualTo("DUPLICATE");
        assertThat(signed(p.put("outcome", "REJECTED")).get("reason").asText()).isEqualTo("EVENT_CONFLICT");
        assertThat(signed(p.put("eventId", UUID.randomUUID().toString())).get("reason").asText()).isEqualTo("ATTEMPT_CLOSED");
        assertThat(confirmations(p)).isOne();
        mockMvc.perform(get("/api/v1/calling/overview").header("Authorization", "Bearer " + fixtureToken))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.confirmedOrders").value(1));
        var session = callSessionRepository.findById(id(p, "callSessionId")).orElseThrow();
        assertThat(session.getUpdatedRtoRiskScore()).isNotNull();
        assertThat(jdbc.queryForObject("select count(*) from customer_behavioural_events where order_id=? " +
                "and event_type='CALL_VERIFICATION_CONFIRMED'", Integer.class, id(p, "orderId"))).isOne();
    }

    @Test
    void unattestedDigestIsolationAccountMismatchDisclosedReferenceAndSixTurnClarification() throws Exception {
        var p = fixture();
        // 1. Foreign or missing providerAccount fails closed with BINDING_MISMATCH
        assertThat(signed(next(p).put("providerAccount", "foreign-acct")).get("reason").asText())
                .isEqualTo("BINDING_MISMATCH");
        var missingAccount = next(p);
        missingAccount.remove("providerAccount");
        assertThat(signed(missingAccount).get("reason").asText()).isEqualTo("BINDING_MISMATCH");

        // 2. 6-turn bounded clarification / constructive self-correction, PLUS unattested eventId non-interference:
        // An unattested v2 delivery is rejected without claiming eventId, so a subsequent legitimate attested
        // delivery carrying the SAME eventId succeeds cleanly.
        var clarified = next(p);
        String now = OffsetDateTime.now(clock).toString();
        var turns = clarified.putArray("transcriptTurns");
        var text = List.of(
                "नमस्ते, मैं एक स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। अगर आपने ऑर्डर किया है तो अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या भुगतान की जानकारी न दें।",
                "मेरा नाम Buyer ORD-123456 है, ऑर्डर नंबर ORD-123456।",
                "क्या आप उसी ऑर्डर को कन्फर्म करके डिलीवरी पर नकद भुगतान करना चाहते हैं? अपना निर्णय साफ़ बताइए।",
                "हाँ",
                "कृपया अपना निर्णय पूरे शब्दों में साफ़ बताइए, या बताइए यदि आप हमारी टीम से बात करना चाहते हैं।",
                "हाँ जी, ऑर्डर कन्फर्म कर दीजिए।");
        for (int i = 0; i < text.size(); i++) {
            turns.addObject().put("role", i % 2 == 0 ? "AGENT" : "CUSTOMER").put("text", text.get(i))
                    .put("turnIndex", i).put("language", "hi-IN").put("occurredAt", now);
        }
        assertThat(signed(clarified, false).get("reason").asText()).isEqualTo("UNTRUSTED_CAPTURE");
        assertThat(orderStatus(p)).isEqualTo("CREATED");
        var confirmed = signed(clarified, true);
        assertThat(confirmed.get("applied").asBoolean()).isTrue();
        assertThat(confirmed.get("reason").asText()).isEqualTo("EXPLICIT_CONFIRMATION");
        assertThat(orderStatus(p)).isEqualTo("CONFIRMED");

        // 4. Agent-disclosed order reference fails closed to REQUIRES_HUMAN_REVIEW / RECIPIENT_UNVERIFIED
        var disclosed = fixture();
        ((ObjectNode) disclosed.at("/transcriptTurns/0")).put("text",
                "नमस्ते, ऑर्डर ORD-123456 के लिए अपना नाम और ऑर्डर नंबर बताइए।");
        var review = signed(disclosed);
        assertThat(review.get("applied").asBoolean()).isFalse();
        assertThat(review.get("decision").asText()).isEqualTo("REQUIRES_HUMAN_REVIEW");
        assertThat(review.get("reason").asText()).isEqualTo("RECIPIENT_UNVERIFIED");
        assertThat(orderStatus(disclosed)).isEqualTo("CREATED");
    }
}
