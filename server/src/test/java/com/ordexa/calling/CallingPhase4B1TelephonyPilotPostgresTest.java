package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.integration.VoiceCallingProvider;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.DispatchWorker;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.order.repository.OrderRepository;
import org.springframework.jdbc.core.JdbcTemplate;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "spring.datasource.driver-class-name=org.postgresql.Driver")
@AutoConfigureMockMvc
@Import(CallingCallbackFixture.Daytime.class)
@ActiveProfiles("test")
class CallingPhase4B1TelephonyPilotPostgresTest {

    private static final String PG_URL =
            System.getenv().getOrDefault("NORTHSTAR_TEST_PG_URL", "jdbc:postgresql://127.0.0.1:5433/ordexa_test_db");
    private static final String PG_USER = System.getenv().getOrDefault("NORTHSTAR_TEST_PG_USER", "ordexa_app");
    private static final String PG_PASS = System.getenv().getOrDefault("NORTHSTAR_TEST_PG_PASSWORD", "");
    private static final String SCHEMA = "phase4b1_" + UUID.randomUUID().toString().replace("-", "");
    private static final String ALLOWLISTED_DEV_PHONE = "+919811990001";

    @DynamicPropertySource
    static void registerProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> PG_URL + "?currentSchema=" + SCHEMA);
        registry.add("spring.datasource.username", () -> PG_USER);
        registry.add("spring.datasource.password", () -> PG_PASS);
        registry.add("spring.flyway.schemas", () -> SCHEMA);
        registry.add("ordexa.calling.enabled", () -> "true");
        registry.add("ordexa.calling.provider", () -> "VOICE_SERVICE");
        registry.add("ordexa.calling.provider-account", () -> "default");
        registry.add("ordexa.calling.voice-service-url", () -> "http://127.0.0.1:1");
        registry.add("ordexa.calling.dispatch-mode", () -> "LIVE");
        registry.add("ordexa.calling.scheduler-enabled", () -> "false");
        registry.add("ordexa.calling.webhook-secret", () -> "wh_phase4b1_pilot_it_secret_min_32_bytes_long_1");
        registry.add("ordexa.calling.evidence-secret", () -> "ev_phase4b1_pilot_it_secret_min_32_bytes_long_2");
        registry.add("ordexa.calling.pstn-pilot.enabled", () -> "true");
        registry.add("ordexa.calling.pstn-pilot.allowlist-e164", () -> ALLOWLISTED_DEV_PHONE);
        registry.add("ordexa.calling.pstn-pilot.max-duration-seconds", () -> "90");
        registry.add("ordexa.calling.pstn-pilot.budget-limit-inr", () -> "5.00");
        registry.add("ordexa.calling.pstn-pilot.default-reservation-inr", () -> "3.50");
        registry.add("ordexa.calling.pstn-pilot.forward-to-gateway", () -> "false");
    }

    @BeforeAll
    static void verifyPostgres() throws Exception {
        try (Connection conn = DriverManager.getConnection(PG_URL, PG_USER, PG_PASS)) {
            org.junit.jupiter.api.Assumptions.assumeTrue(conn.isValid(2), "Dedicated native PostgreSQL unavailable");
        }
    }

    @Autowired private MockMvc mockMvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private OrderRepository orderRepository;
    @Autowired private CustomerRepository customerRepository;
    @Autowired private CallSessionRepository callSessionRepository;
    @Autowired private CallAttemptRepository callAttemptRepository;
    @Autowired private CustomerCallingPreferenceRepository preferenceRepository;
    @Autowired private JdbcTemplate jdbcTemplate;
    @Autowired private DispatchWorker dispatchWorker;
    @Autowired private Clock clock;

    @MockitoSpyBean
    @Qualifier("httpVoiceServiceCallingProvider")
    private VoiceCallingProvider voiceProvider;

    @Test
    void controlledPstnPilotBlocksGeneralMerchantDispatchEnforcesRbacAllowlistOptOutSingleAttemptAndZeroCanonicalMutations()
            throws Exception {
        String id = UUID.randomUUID().toString().substring(0, 6);
        String ownerEmail = "owner.pilot." + id + "@northstar.test";
        String opEmail = "op.pilot." + id + "@northstar.test";
        String viewerEmail = "viewer.pilot." + id + "@northstar.test";
        String password = "Password@123!";

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", "Pilot Safety Merchant " + id,
                                "ownerName", "Admin " + id,
                                "email", ownerEmail,
                                "password", password))))
                .andExpect(status().isCreated());

        JsonNode ownerLogin = login(ownerEmail, password);
        String ownerToken = ownerLogin.path("accessToken").asText();
        UUID merchantId = UUID.fromString(ownerLogin.path("activeWorkspace").path("merchantId").asText());

        mockMvc.perform(post("/api/v1/merchants/{id}/members", merchantId)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "fullName", "Operator " + id,
                                "email", opEmail,
                                "initialPassword", password,
                                "role", "OPERATOR"))))
                .andExpect(status().isCreated());

        mockMvc.perform(post("/api/v1/merchants/{id}/members", merchantId)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "fullName", "Viewer " + id,
                                "email", viewerEmail,
                                "initialPassword", password,
                                "role", "VIEWER"))))
                .andExpect(status().isCreated());

        String opToken = selectWorkspace(login(opEmail, password).path("accessToken").asText(), merchantId);
        String viewerToken = selectWorkspace(login(viewerEmail, password).path("accessToken").asText(), merchantId);

        mockMvc.perform(put("/api/v1/calling/configuration")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.ofEntries(
                                Map.entry("enabled", true),
                                Map.entry("provider", "VOICE_SERVICE"),
                                Map.entry("defaultLanguage", "hi-IN"),
                                Map.entry("supportedLanguages", "hi-IN,en-IN"),
                                Map.entry("maxAttempts", 3),
                                Map.entry("retryBackoffMinutes1", 30),
                                Map.entry("retryBackoffMinutes2", 120),
                                Map.entry("callTimeoutSeconds", 90),
                                Map.entry("dndStartHourIst", 21),
                                Map.entry("dndEndHourIst", 9),
                                Map.entry("autoConfirmOrderOnYes", true),
                                Map.entry("autoCancelOrderOnRequest", false)))))
                .andExpect(status().isOk());

        // 1. General merchant COD order dispatch MUST be blocked while PSTN pilot mode is active!
        MvcResult merchantOrderRes = mockMvc.perform(post("/api/v1/orders")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "ORD-MERCH-BLOCK1",
                                "source", "MANUAL",
                                "customerName", "Priya Nair",
                                "customerPhone", "+919811880022",
                                "paymentMethod", "COD",
                                "currency", "INR",
                                "shippingAddress", "Flat 101, Rose Villa, Near Park, Pune 411038",
                                "items", List.of(Map.of(
                                        "productName", "Cotton Dupatta",
                                        "sku", "CD-01",
                                        "quantity", 1,
                                        "unitPrice", new BigDecimal("999.00")))))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID merchOrderId = UUID.fromString(objectMapper.readTree(merchantOrderRes.getResponse().getContentAsString())
                .at("/data/order/id").asText());
        CallSession merchSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, merchOrderId).orElseThrow();
        CallAttempt merchAttempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(merchSession.getId()).orElseThrow();
        assertThat(dispatchWorker.runOne(merchAttempt.getId())).isTrue();

        verify(voiceProvider, never()).initiateCall(any());
        assertThat(callSessionRepository.findById(merchSession.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.ESCALATED);
        assertThat(jdbcTemplate.queryForObject(
                        "select state from " + SCHEMA + ".call_dispatches where attempt_id = ?",
                        String.class,
                        merchAttempt.getId()))
                .isEqualTo("CANCELLED");
        assertThat(jdbcTemplate.queryForObject(
                        "select reason from " + SCHEMA + ".call_dispatches where attempt_id = ?",
                        String.class,
                        merchAttempt.getId()))
                .isEqualTo("PSTN_PILOT_MODE_BLOCKS_GENERAL_DISPATCH");

        // Snapshot canonical row counts BEFORE pilot endpoints execute
        long ordersBefore = orderRepository.count();
        long customersBefore = customerRepository.count();
        long sessionsBefore = callSessionRepository.count();
        long attemptsBefore = callAttemptRepository.count();

        // 2. RBAC enforcement: OPERATOR and VIEWER receive 403 Forbidden on pilot endpoints
        mockMvc.perform(get("/api/v1/dev/pstn-pilot/readiness")
                        .header("Authorization", "Bearer " + opToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/dev/pstn-pilot/readiness")
                        .header("Authorization", "Bearer " + viewerToken))
                .andExpect(status().isForbidden());

        // ADMIN / OWNER inspects readiness
        mockMvc.perform(get("/api/v1/dev/pstn-pilot/readiness")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.pilotModeEnabled").value(true))
                .andExpect(jsonPath("$.data.generalMerchantDispatchBlocked").value(true))
                .andExpect(jsonPath("$.data.allowlistValid").value(true))
                .andExpect(jsonPath("$.data.maxConcurrentCalls").value(1))
                .andExpect(jsonPath("$.data.maxAuthorizedAttempts").value(1))
                .andExpect(jsonPath("$.data.automaticRedialsAllowed").value(0))
                .andExpect(jsonPath("$.data.syntheticOrder.syntheticOrderRef").value("PILOT-ORD-472951"));

        // 3. Consent flag false & non-allowlisted phone MUST be rejected
        mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "destinationPhone", ALLOWLISTED_DEV_PHONE,
                                "confirmConsentingDeveloperDestination", false))))
                .andExpect(status().isBadRequest());

        mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "destinationPhone", "+919811999999",
                                "confirmConsentingDeveloperDestination", true))))
                .andExpect(status().isForbidden());

        // 4. Opt-out protection even for allowlisted number: create opted-out customer & verify 422, then clear
        MvcResult devCustOrder = mockMvc.perform(post("/api/v1/orders")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "ORD-DEV-OPTOUT-CHK",
                                "source", "MANUAL",
                                "customerName", "Developer Tester",
                                "customerPhone", ALLOWLISTED_DEV_PHONE,
                                "paymentMethod", "PREPAID",
                                "currency", "INR",
                                "shippingAddress", "House 1, Indiranagar, Near Metro, Bengaluru 560038",
                                "items", List.of(Map.of(
                                        "productName", "Test Item",
                                        "sku", "TI-01",
                                        "quantity", 1,
                                        "unitPrice", new BigDecimal("499.00")))))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID devCustomerId = UUID.fromString(objectMapper.readTree(devCustOrder.getResponse().getContentAsString())
                .at("/data/order/customerId").asText());
        CustomerCallingPreference pref = new CustomerCallingPreference(merchantId, devCustomerId);
        pref.markOptedOut("Developer opt-out test", OffsetDateTime.now(clock));
        preferenceRepository.saveAndFlush(pref);

        mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "destinationPhone", ALLOWLISTED_DEV_PHONE,
                                "confirmConsentingDeveloperDestination", true))))
                .andExpect(status().isUnprocessableEntity());

        UUID ownerUserId = jdbcTemplate.queryForObject(
                "select id from " + SCHEMA + ".users where email = ?", UUID.class, ownerEmail);
        pref.restoreContactEligibility(ownerUserId, "Developer re-consented for pilot check", OffsetDateTime.now(clock));
        preferenceRepository.saveAndFlush(pref);

        ordersBefore = orderRepository.count();
        customersBefore = customerRepository.count();
        sessionsBefore = callSessionRepository.count();
        attemptsBefore = callAttemptRepository.count();

        // 5. Admit the single authorized synthetic pilot session
        MvcResult admittedRes = mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "destinationPhone", "9811990001",
                                "confirmConsentingDeveloperDestination", true,
                                "language", "hi-IN",
                                "maxDurationSeconds", 75,
                                "reservationInr", new BigDecimal("3.50")))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.status").value("ADMITTED"))
                .andExpect(jsonPath("$.data.maxDurationSeconds").value(75))
                .andExpect(jsonPath("$.data.redialsAllowed").value(0))
                .andReturn();

        UUID pilotSessionId = UUID.fromString(objectMapper.readTree(admittedRes.getResponse().getContentAsString())
                .at("/data/sessionId").asText());

        // Concurrent 2nd session while active -> 409 Conflict
        mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "destinationPhone", ALLOWLISTED_DEV_PHONE,
                                "confirmConsentingDeveloperDestination", true))))
                .andExpect(status().isConflict());

        // 6. Evaluate pilot outcome (`BUSY` handset decline -> AUTHORIZED / TELEPHONY_RESULT, zero redials)
        mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions/{id}/evaluate-outcome", pilotSessionId)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "outcome", "BUSY",
                                "failureReason", "CALLEE_REJECTED_RINGING",
                                "transcriptTurns", List.of()))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("COMPLETED_NO_REDIAL"))
                .andExpect(jsonPath("$.data.finalDecision.decision").value("AUTHORIZED"))
                .andExpect(jsonPath("$.data.finalDecision.reason").value("TELEPHONY_RESULT"));

        // Attempting a second pilot call after completion is blocked (consumedAttempts == 1, 0 redials!)
        mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "destinationPhone", ALLOWLISTED_DEV_PHONE,
                                "confirmConsentingDeveloperDestination", true))))
                .andExpect(status().isForbidden());

        // 7. Emergency shutdown endpoint locks future admissions (423 Locked)
        mockMvc.perform(post("/api/v1/dev/pstn-pilot/emergency-shutdown")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("reason", "Completed offline pilot check"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.emergencyShutdownActive").value(true));

        mockMvc.perform(post("/api/v1/dev/pstn-pilot/sessions")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "destinationPhone", ALLOWLISTED_DEV_PHONE,
                                "confirmConsentingDeveloperDestination", true))))
                .andExpect(status().isLocked());

        // 8. Canonical PostgreSQL tables had ZERO rows added or mutated by the synthetic pilot coordinator!
        assertThat(orderRepository.count()).isEqualTo(ordersBefore);
        assertThat(customerRepository.count()).isEqualTo(customersBefore);
        assertThat(callSessionRepository.count()).isEqualTo(sessionsBefore);
        assertThat(callAttemptRepository.count()).isEqualTo(attemptsBefore);
        assertThat(orderRepository.findById(merchOrderId).orElseThrow().getOrderStatus().name()).isEqualTo("CREATED");
    }

    private JsonNode login(String email, String password) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("email", email, "password", password))))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data");
    }

    private String selectWorkspace(String token, UUID merchantId) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/v1/auth/select-workspace")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("merchantId", merchantId.toString()))))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).at("/data/accessToken").asText();
    }
}
