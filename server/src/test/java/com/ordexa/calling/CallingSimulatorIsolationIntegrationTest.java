package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertAll;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallAttemptStatus;
import com.ordexa.calling.integration.HttpVoiceServiceCallingProvider;
import com.ordexa.calling.integration.SandboxVoiceCallingProvider;
import com.ordexa.calling.integration.VoiceDispatchResult;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = {
        "ordexa.calling.simulator-enabled=true",
        "spring.datasource.url=jdbc:h2:mem:calling_simulator_test;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1",
        "ordexa.calling.scheduler-enabled=true",
        "ordexa.calling.scheduler-interval-ms=3600000"
})
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingSimulatorIsolationIntegrationTest {

    private static final List<String> BUSINESS_TABLES = List.of(
            "orders", "order_status_history", "customers", "customer_behavioural_events",
            "customer_calling_preferences", "calling_configurations", "call_sessions",
            "call_dispatches", "call_attempts", "call_transcripts", "call_events", "call_business_actions",
            "rto_risk_assessments",
            "intervention_recommendations", "intervention_recommendation_items",
            "intervention_execution_logs", "intervention_outcomes", "rescue_effectiveness_records",
            "whatsapp_rescue_messages", "audit_logs");

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired CallSessionRepository sessions;
    @Autowired CallAttemptRepository attempts;
    @Autowired Clock clock;
    @Autowired WebhookSignatureVerifier signer;
    @Autowired PlatformTransactionManager transactions;
    @MockitoSpyBean HttpVoiceServiceCallingProvider externalProvider;
    @MockitoSpyBean SandboxVoiceCallingProvider sandboxProvider;

    @TestConfiguration
    static class FixedClock {
        @Bean
        @Primary
        Clock simulatorClock() {
            return Clock.fixed(Instant.parse("2026-12-18T17:00:00Z"), java.time.ZoneOffset.UTC);
        }
    }

    @BeforeEach
    void fixTimeInsideDndAndInstallProviderDoubles() {
        doReturn(VoiceDispatchResult.accepted("VOICE_SERVICE", "fake-provider-call", "fake-room"))
                .when(externalProvider).initiateCall(any());
        doReturn(VoiceDispatchResult.accepted("SANDBOX", "fake-sandbox-call", "fake-room"))
                .when(sandboxProvider).initiateCall(any());
    }

    @Test
    void liveMerchantConfigurationCannotDispatchOrWrite() throws Exception {
        Fixture fixture = createFixture("VOICE_SERVICE");
        JsonNode before = snapshot();
        clearInvocations(externalProvider, sandboxProvider);
        var result = simulate(fixture, CallOutcome.CONFIRMED);
        assertAll(
                () -> assertThat(result.getResponse().getStatus()).isEqualTo(409),
                () -> verifyNoInteractions(externalProvider, sandboxProvider),
                () -> assertThat(snapshot()).isEqualTo(before));
    }

    @ParameterizedTest
    @EnumSource(CallOutcome.class)
    void everySandboxOutcomeLeavesCanonicalStateAndOperationalMetricsUnchanged(CallOutcome outcome)
            throws Exception {
        Fixture fixture = createFixture("SANDBOX");
        JsonNode overview = overview(fixture.token());
        JsonNode before = snapshot();
        clearInvocations(externalProvider, sandboxProvider);
        var result = simulate(fixture, outcome);
        assertAll(
                () -> assertThat(result.getResponse().getStatus()).isEqualTo(200),
                () -> verifyNoInteractions(externalProvider, sandboxProvider),
                () -> assertThat(snapshot()).isEqualTo(before),
                () -> assertThat(overview(fixture.token())).isEqualTo(overview));
        JsonNode preview = data(result);
        assertThat(preview.get("mode").asText()).isEqualTo("SANDBOX_PREVIEW");
        assertThat(preview.get("outcome").asText()).isEqualTo(outcome.name());
        assertThat(preview.get("customerOptOutRequested").asBoolean()).isTrue();
        assertThat(preview.toString()).doesNotContain("Synthetic Buyer", "+12025550106", "14 Test Park",
                "eventId", "callSessionId", "callAttemptId");
    }

    @Test
    void sandboxMerchantCannotPreviewASessionWithNonSandboxAttemptHistory() throws Exception {
        Fixture fixture = createFixture("SANDBOX");
        var session = sessions.findById(fixture.sessionId()).orElseThrow();
        attempts.save(new CallAttempt(null, fixture.merchantId(), session, 1, UUID.randomUUID().toString(),
                "VOICE_SERVICE", "historical-fake-id", null, CallAttemptStatus.COMPLETED,
                "hi-IN", OffsetDateTime.now(clock)));
        // A later sandbox attempt cannot hide the historical provider.
        attempts.save(new CallAttempt(null, fixture.merchantId(), session, 2, UUID.randomUUID().toString(),
                "SANDBOX", "sandbox-fake-id", null, CallAttemptStatus.COMPLETED,
                "hi-IN", OffsetDateTime.now(clock)));
        JsonNode before = snapshot();
        clearInvocations(externalProvider, sandboxProvider);
        assertThat(simulate(fixture, CallOutcome.CONFIRMED).getResponse().getStatus()).isEqualTo(409);
        assertThat(snapshot()).isEqualTo(before);
        verifyNoInteractions(externalProvider, sandboxProvider);
    }

    @Test
    void anonymousViewerAndOtherWorkspaceCannotPreview() throws Exception {
        Fixture owner = createFixture("SANDBOX");
        Fixture foreign = createFixture("SANDBOX");
        String email = "viewer-" + UUID.randomUUID() + "@example.invalid";
        String password = "LocalViewer!" + UUID.randomUUID();
        mvc.perform(post("/api/v1/merchants/{id}/members", owner.merchantId())
                .header("Authorization", "Bearer " + owner.token()).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("email", email, "fullName", "Fixture Viewer",
                        "initialPassword", password, "role", "VIEWER")))).andExpect(status().isCreated());
        String viewer = login(email, password);
        JsonNode before = snapshot();
        clearInvocations(externalProvider, sandboxProvider);
        mvc.perform(post("/api/v1/calling/sessions/{id}/simulate-outcome", owner.sessionId())
                .contentType(MediaType.APPLICATION_JSON).content("{\"outcome\":\"CONFIRMED\"}"))
                .andExpect(status().isUnauthorized());
        assertThat(simulate(new Fixture(viewer, owner.sessionId(), owner.merchantId()), CallOutcome.CONFIRMED)
                .getResponse().getStatus()).isEqualTo(403);
        assertThat(simulate(new Fixture(foreign.token(), owner.sessionId(), foreign.merchantId()),
                CallOutcome.CONFIRMED).getResponse().getStatus()).isEqualTo(404);
        assertThat(snapshot()).isEqualTo(before);
        verifyNoInteractions(externalProvider, sandboxProvider);
    }

    @Test
    void invalidInputsAndProviderReplayHaveNoEffects() throws Exception {
        Fixture fixture = createFixture("SANDBOX");
        JsonNode before = snapshot();
        clearInvocations(externalProvider, sandboxProvider);
        for (Map<String, Object> invalid : List.<Map<String, Object>>of(
                Map.<String, Object>of("durationSeconds", 0),
                Map.<String, Object>of("outcome", "UNKNOWN"),
                Map.of("outcome", "CONFIRMED", "durationSeconds", -1),
                Map.of("outcome", "CONFIRMED", "durationSeconds", 601),
                Map.of("outcome", "CONFIRMED", "language", "bad/path"),
                Map.<String, Object>of("outcome", "CONFIRMED", "summaryOverride", "x".repeat(501)),
                Map.<String, Object>of("outcome", "CONFIRMED", "customerUtterance", "x".repeat(501)))) {
            mvc.perform(post("/api/v1/calling/sessions/{id}/simulate-outcome", fixture.sessionId())
                    .header("Authorization", "Bearer " + fixture.token()).contentType(MediaType.APPLICATION_JSON)
                    .content(json.writeValueAsString(invalid))).andExpect(status().isBadRequest());
        }
        String preview = json.writeValueAsString(data(simulate(fixture, CallOutcome.CONFIRMED)));
        long timestamp = clock.instant().getEpochSecond();
        mvc.perform(post("/api/v1/calling/webhooks/provider")
                .header("X-Northstar-Timestamp", Long.toString(timestamp))
                .header("X-Northstar-Signature", signer.computeSignature(timestamp, preview))
                .contentType(MediaType.APPLICATION_JSON).content(preview))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_ERROR"));
        assertThat(snapshot()).isEqualTo(before);
        verifyNoInteractions(externalProvider, sandboxProvider);
    }

    @Test
    void concurrentReplayAndCallerRollbackLeaveNoBusinessWrites() throws Exception {
        Fixture fixture = createFixture("SANDBOX");
        JsonNode before = snapshot();
        clearInvocations(externalProvider, sandboxProvider);
        JsonNode expected = data(simulate(fixture, CallOutcome.CANCELLATION_REQUESTED));
        var pool = Executors.newFixedThreadPool(4);
        try {
            List<Future<JsonNode>> results = new ArrayList<>();
            for (int i = 0; i < 8; i++) {
                results.add(pool.submit(() -> data(simulate(fixture, CallOutcome.CANCELLATION_REQUESTED))));
            }
            for (Future<JsonNode> result : results) {
                assertThat(result.get(20, TimeUnit.SECONDS)).isEqualTo(expected);
            }
        } finally {
            pool.shutdownNow();
        }
        new TransactionTemplate(transactions).executeWithoutResult(transaction -> {
            assertThat(org.junit.jupiter.api.Assertions.assertDoesNotThrow(
                    () -> data(simulate(fixture, CallOutcome.CANCELLATION_REQUESTED)))).isEqualTo(expected);
            assertThat(snapshot()).isEqualTo(before);
            transaction.setRollbackOnly();
        });
        assertThat(snapshot()).isEqualTo(before);
        verifyNoInteractions(externalProvider, sandboxProvider);
    }

    private Fixture createFixture(String provider) throws Exception {
        String suffix = UUID.randomUUID().toString();
        String email = "sim-" + suffix + "@example.invalid";
        String password = "LocalTest!" + UUID.randomUUID();
        mvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("businessName", "Simulator Fixture", "ownerName",
                        "Fixture Owner", "email", email, "password", password))))
                .andExpect(status().isCreated());
        String token = login(email, password);
        mvc.perform(put("/api/v1/calling/configuration").header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(new com.ordexa.calling.dto.CallingDtos.UpdateCallingConfigurationRequest(
                        true, provider, "hi-IN", "hi-IN,en-IN", 3, 30, 120, 90, 21, 9, true, true))))
                .andExpect(status().isOk());
        var created = mvc.perform(post("/api/v1/orders").header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("orderNumber", "SIM-" + suffix.substring(0, 8),
                        "customerName", "Synthetic Buyer", "customerPhone", "+12025550106",
                        "paymentMethod", "COD", "shippingAddress", "14 Test Park, Example City 560038",
                        "items", List.of(Map.of("productName", "Test Item", "sku", "SIM-ITEM",
                                "quantity", 1, "unitPrice", 1499))))))
                .andExpect(status().isCreated()).andReturn();
        JsonNode order = data(created).get("order");
        UUID merchant = UUID.fromString(order.get("merchantId").asText());
        UUID orderId = UUID.fromString(order.get("id").asText());
        var session = sessions.findByMerchantIdAndOrder_Id(merchant, orderId).orElseThrow();
        assertThat(session.getAttemptCount()).isZero();
        return new Fixture(token, session.getId(), merchant);
    }

    private String login(String email, String password) throws Exception {
        return data(mvc.perform(post("/api/v1/auth/login").contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("email", email, "password", password))))
                .andExpect(status().isOk()).andReturn()).get("accessToken").asText();
    }

    private MvcResult simulate(Fixture fixture, CallOutcome outcome) throws Exception {
        return mvc.perform(post("/api/v1/calling/sessions/{id}/simulate-outcome", fixture.sessionId())
                .header("Authorization", "Bearer " + fixture.token()).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(Map.of("outcome", outcome, "customerOptOut", true))))
                .andReturn();
    }

    private JsonNode data(MvcResult response) throws Exception {
        return json.readTree(response.getResponse().getContentAsByteArray()).get("data");
    }

    private JsonNode overview(String token) throws Exception {
        return data(mvc.perform(get("/api/v1/calling/overview").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andReturn());
    }

    private JsonNode snapshot() {
        Map<String, Object> tables = new LinkedHashMap<>();
        BUSINESS_TABLES.forEach(table -> tables.put(table, jdbc.queryForList("select * from " + table + " order by 1")));
        return json.valueToTree(tables);
    }

    private record Fixture(String token, UUID sessionId, UUID merchantId) {}
}
