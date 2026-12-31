package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallBusinessAction;
import com.ordexa.calling.entity.CallBusinessActionStatus;
import com.ordexa.calling.entity.CallBusinessActionType;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.integration.HttpVoiceServiceCallingProvider;
import com.ordexa.calling.integration.VoiceDispatchCommand;
import com.ordexa.calling.integration.VoiceDispatchResult;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallBusinessActionRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.DispatchWorker;
import com.ordexa.intervention.entity.InterventionCustomerConsent;
import com.ordexa.intervention.model.InterventionEnums.ConsentStatus;
import com.ordexa.intervention.repository.InterventionCustomerConsentRepository;
import java.math.BigDecimal;
import com.ordexa.testing.PostgresTestEnv;
import java.sql.DriverManager;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * End-to-end Phase 3D Business Action Execution & Post-Call Intelligence Integration suite
 * against real isolated PostgreSQL (:5433).
 *
 * Verifies:
 *   1. Durable CallBusinessAction persistence & replay idempotency for CONFIRMED and review outcomes.
 *   2. TRAI-DND callback scheduling, bounded maxAttempts enforcement, and NBIE duplicate-outreach suppression.
 *   3. Cancellation & delivery-dispute approval/rejection, optimistic expectedOrderVersion fencing,
 *      and real PostgreSQL concurrent operator race protection.
 *   4. Address-change approval/rejection, 6-digit PIN validation, real RTO V2 score drop (-30 pts),
 *      and NBIE ADDRESS_CLARIFICATION superseding.
 *   5. Workspace-wide customer Do-Not-Call opt-out enforcement across multi-order Calling, NBIE, and WhatsApp.
 *   6. Human escalation ownership claim, resolution outcomes, RBAC (VIEWER vs OPERATOR), and cross-tenant isolation.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.MOCK,
        properties = "spring.datasource.driver-class-name=org.postgresql.Driver")
@Import(CallingCallbackFixture.Daytime.class)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingPhase3DBusinessActionsPostgresIntegrationTest {

    private static final String PG_URL = PostgresTestEnv.url();
    private static final String PG_USER = PostgresTestEnv.username();
    private static final String PG_PASS = PostgresTestEnv.password();
    private static final String SCHEMA = "phase3d_" + UUID.randomUUID().toString().replace("-", "");
    private static final String WEBHOOK_KEY = "wh-" + UUID.randomUUID() + UUID.randomUUID();
    private static final String EVIDENCE_KEY = "ev-" + UUID.randomUUID() + UUID.randomUUID();

    private static final String EN_GREETING =
            "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name followed by your order reference. Never share OTPs or payment details.";
    private static final String EN_COD_PROMPT =
            "Do you want to confirm that order and accept cash on delivery? Please state your decision explicitly.";

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> PG_URL + "?currentSchema=" + SCHEMA);
        registry.add("spring.datasource.username", () -> PG_USER);
        registry.add("spring.datasource.password", () -> PG_PASS);
        registry.add("spring.flyway.schemas", () -> SCHEMA);
        registry.add("ordexa.calling.webhook-secret", () -> WEBHOOK_KEY);
        registry.add("ordexa.calling.evidence-secret", () -> EVIDENCE_KEY);
        registry.add("ordexa.calling.dispatch-mode", () -> "LIVE");
        registry.add("ordexa.calling.provider", () -> "VOICE_SERVICE");
        registry.add("ordexa.calling.provider-account", () -> "default");
        registry.add("ordexa.calling.voice-service-url", () -> "http://127.0.0.1:1");
        registry.add("ordexa.calling.scheduler-enabled", () -> false);
    }

    @BeforeAll
    static void checkPostgres() {
        PostgresTestEnv.ensureReachable(
                PG_URL,
                PG_USER,
                PG_PASS,
                PostgresTestEnv.isRequired(),
                "Dedicated native PostgreSQL unavailable");
    }

    @Autowired private MockMvc mockMvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private WebhookSignatureVerifier signatureVerifier;
    @Autowired private CallSessionRepository callSessionRepository;
    @Autowired private CallAttemptRepository callAttemptRepository;
    @Autowired private CallBusinessActionRepository actionRepository;
    @Autowired private CustomerCallingPreferenceRepository preferenceRepository;
    @Autowired private InterventionCustomerConsentRepository consentRepository;
    @Autowired private DispatchWorker dispatchWorker;
    @Autowired private com.ordexa.calling.service.CallingWorkflowService callingWorkflowService;
    @Autowired private com.ordexa.risk.service.RtoRiskAssessmentService rtoRiskAssessmentService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private Clock clock;

    @MockitoSpyBean private HttpVoiceServiceCallingProvider provider;

    private record WorkspaceContext(UUID merchantId, String ownerToken, String operatorToken, String viewerToken) {}

    @BeforeEach
    void stubProvider() {
        doAnswer(inv -> {
            VoiceDispatchCommand cmd = inv.getArgument(0);
            return new VoiceDispatchResult(true, false, "VOICE_SERVICE", cmd.liveIdentity(), cmd.room(), true, null);
        }).when(provider).initiateCall(any());
    }

    @Test
    void durableConfirmationCallbackSchedulingAndAttemptCapWithNbieSuppressionOnPostgres() throws Exception {
        WorkspaceContext ws = provisionWorkspace("cb", 2);

        // 1. Explicit verified COD confirmation persists APPLIED_AUTOMATICALLY CallBusinessAction + RTO V2 + NBIE
        JsonNode confOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-CONF1", "Aarav Sharma", "9811220001",
                "Flat 301, Lotus Enclave, Near City Mall, Jaipur 302001", "1499.00");
        UUID confOrderId = UUID.fromString(confOrder.get("id").asText());
        UUID confCustomerId = UUID.fromString(confOrder.get("customerId").asText());
        grantAllSandboxConsent(ws.merchantId(), confCustomerId);

        CallSession confSession = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), confOrderId).orElseThrow();
        CallAttempt confAttempt = dispatchAttempt(ws.operatorToken(), confSession.getId());

        String evtConfirm = "evt-3d-conf-" + UUID.randomUUID();
        Map<String, Object> confirmPayload = buildOutcomePayload(
                evtConfirm, ws.merchantId(), confOrderId, confSession.getId(), confAttempt,
                "CONFIRMED", null, false,
                Map.of(
                        "actionType", "COD_CONFIRMATION",
                        "sourceState", "CLOSING",
                        "recognitionSource", "FAST_PATH",
                        "clarificationCount", 0,
                        "questionsAnswered", 0),
                fourTurnDialogue("Aarav Sharma ORD-3D-CONF1", "Yes, confirm my order."));

        JsonNode confirmReply = postAttestedWebhook(confirmPayload);
        assertThat(confirmReply.path("decision").asText()).isEqualTo("AUTHORIZED");
        assertThat(confirmReply.path("applied").asBoolean()).isTrue();
        // Replay with identical eventId must be DUPLICATE and must NOT insert a second CallBusinessAction
        assertThat(postAttestedWebhook(confirmPayload).path("decision").asText()).isEqualTo("DUPLICATE");

        List<CallBusinessAction> confActions =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), confOrderId);
        assertThat(confActions).hasSize(1);
        CallBusinessAction appliedAction = confActions.get(0);
        assertThat(appliedAction.getActionType()).isEqualTo(CallBusinessActionType.COD_CONFIRMATION);
        assertThat(appliedAction.getStatus()).isEqualTo(CallBusinessActionStatus.APPLIED_AUTOMATICALLY);
        assertThat(appliedAction.getRtoAssessmentId()).isNotNull();
        assertThat(appliedAction.getNbieRecommendationId()).isNotNull();

        // NBIE recommendation on confirmed order must be NO_INTERVENTION (never duplicate COD_CONFIRMATION)
        MvcResult nbieAfterConf = mockMvc.perform(get("/api/v1/interventions/orders/{id}/recommendations", confOrderId)
                        .header("Authorization", "Bearer " + ws.viewerToken()))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode nbieConfItems = objectMapper.readTree(nbieAfterConf.getResponse().getContentAsString()).path("data");
        assertThat(nbieConfItems.get(0).path("primaryRecommendation").path("type").asText())
                .isEqualTo("NO_INTERVENTION");

        // 2. Callback Request -> Schedule EVENING Callback -> NBIE suppresses duplicate VOICE_SANDBOX outreach -> Attempt Cap Enforcement
        JsonNode cbOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-CB001", "Meera Nair", "9811220002",
                "House 14, Green Park, Near Metro Gate 1, New Delhi 110016", "1499.00");
        UUID cbOrderId = UUID.fromString(cbOrder.get("id").asText());
        UUID cbCustomerId = UUID.fromString(cbOrder.get("customerId").asText());
        grantAllSandboxConsent(ws.merchantId(), cbCustomerId);

        CallSession cbSession = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), cbOrderId).orElseThrow();
        CallAttempt cbAttempt1 = dispatchAttempt(ws.operatorToken(), cbSession.getId()); // attempt 1 of maxAttempts=2

        Map<String, Object> cbPayload1 = buildOutcomePayload(
                "evt-3d-cb1-" + UUID.randomUUID(), ws.merchantId(), cbOrderId, cbSession.getId(), cbAttempt1,
                "CALLBACK_REQUESTED", "EVENING", false,
                Map.of(
                        "actionType", "CALLBACK_REQUEST",
                        "sourceState", "CALLBACK_REQUEST",
                        "recognitionSource", "FAST_PATH",
                        "requestedCallbackWindow", "EVENING",
                        "clarificationCount", 0,
                        "questionsAnswered", 0),
                twoTurnDialogue("Abhi nahi, shaam ko phone karna."));
        assertThat(postAttestedWebhook(cbPayload1).path("reason").asText()).isEqualTo("CALLBACK_PREFERENCE");

        CallBusinessAction cbAction1 = actionRepository
                .findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), cbOrderId).get(0);
        assertThat(cbAction1.getStatus()).isEqualTo(CallBusinessActionStatus.PENDING_REVIEW);
        assertThat(cbAction1.getActionType()).isEqualTo(CallBusinessActionType.CALLBACK_REQUEST);

        // Past scheduledAt must be rejected (400)
        mockMvc.perform(post("/api/v1/calling/actions/{id}/schedule-callback", cbAction1.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "scheduledAt", OffsetDateTime.now(clock).minusHours(2).toString()))))
                .andExpect(status().isBadRequest());

        // Schedule EVENING callback within attempt cap (attempt 1 < max 2)
        MvcResult scheduledRes = mockMvc.perform(post("/api/v1/calling/actions/{id}/schedule-callback", cbAction1.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "preferredWindow", "EVENING",
                                "expectedOrderVersion", cbAction1.getCapturedOrderVersion(),
                                "note", "Customer requested evening callback"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("SCHEDULED"))
                .andExpect(jsonPath("$.data.callbackPreference").value("EVENING"))
                .andExpect(jsonPath("$.data.scheduledCallbackAt").isNotEmpty())
                .andReturn();

        CallSession reloadedCbSession = callSessionRepository.findById(cbSession.getId()).orElseThrow();
        assertThat(reloadedCbSession.getStatus()).isEqualTo(CallSessionStatus.RETRY_SCHEDULED);
        assertThat(reloadedCbSession.isDoNotCallFurther()).isFalse();
        assertThat(reloadedCbSession.getNextAttemptAt()).isNotNull();

        // NBIE recommendation while RETRY_SCHEDULED must suppress duplicate VOICE_SANDBOX outreach -> HUMAN_REVIEW fallback
        JsonNode scheduledActionJson = objectMapper.readTree(scheduledRes.getResponse().getContentAsString()).path("data");
        assertThat(scheduledActionJSONField(scheduledActionJson, "nbiePrimaryAction")).isEqualTo("HUMAN_REVIEW");

        // Advance session to attempt 2/2 and receive another CALLBACK_REQUESTED -> scheduling 3rd attempt MUST be blocked (maxAttempts=2)
        jdbc.update("update " + SCHEMA + ".call_sessions set next_attempt_at=? where id=?",
                OffsetDateTime.now(clock).minusMinutes(1), cbSession.getId());
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", cbSession.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk());
        CallAttempt cbAttempt2 = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(cbSession.getId()).orElseThrow();
        assertThat(dispatchWorker.runOne(cbAttempt2.getId())).isTrue();
        cbAttempt2 = callAttemptRepository.findById(cbAttempt2.getId()).orElseThrow();

        // Earlier SCHEDULED action is superseded once attempt #2 completes with a new CALLBACK_REQUESTED
        Map<String, Object> cbPayload2 = buildOutcomePayload(
                "evt-3d-cb2-" + UUID.randomUUID(), ws.merchantId(), cbOrderId, cbSession.getId(), cbAttempt2,
                "CALLBACK_REQUESTED", "MORNING", false, null,
                twoTurnDialogue("Kal subah call karna."));
        postAttestedWebhook(cbPayload2);

        List<CallBusinessAction> cbActionsAfter2 =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), cbOrderId);
        CallBusinessAction cbAction2 = cbActionsAfter2.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW)
                .findFirst().orElseThrow();
        assertThat(cbActionsAfter2.stream().anyMatch(a -> a.getStatus() == CallBusinessActionStatus.SUPERSEDED)).isTrue();

        mockMvc.perform(post("/api/v1/calling/actions/{id}/schedule-callback", cbAction2.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("preferredWindow", "MORNING"))))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.errorCode").value("CALL_ACTION_NOT_ALLOWED"));

        // Invalid preferredWindow enum string returns 400 Bad Request
        mockMvc.perform(post("/api/v1/calling/actions/{id}/schedule-callback", cbAction2.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"preferredWindow\":\"MIDNIGHT_INVALID\"}"))
                .andExpect(status().isBadRequest());

        // Merchant timezone validation & persistence via PUT /api/v1/calling/configuration
        mockMvc.perform(put("/api/v1/calling/configuration")
                        .header("Authorization", "Bearer " + ws.ownerToken())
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
                                Map.entry("dndStartHourIst", 0),
                                Map.entry("dndEndHourIst", 8),
                                Map.entry("autoConfirmOrderOnYes", true),
                                Map.entry("autoCancelOrderOnRequest", false),
                                Map.entry("merchantTimezone", "Not/ATimezone")))))
                .andExpect(status().isBadRequest());

        mockMvc.perform(put("/api/v1/calling/configuration")
                        .header("Authorization", "Bearer " + ws.ownerToken())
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
                                Map.entry("dndStartHourIst", 0),
                                Map.entry("dndEndHourIst", 8),
                                Map.entry("autoConfirmOrderOnYes", true),
                                Map.entry("autoCancelOrderOnRequest", false),
                                Map.entry("merchantTimezone", "Asia/Dubai")))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.merchantTimezone").value("Asia/Dubai"));

        // Expired callback (>12h overdue) is cancelled safely & routed to ESCALATED with 0 RTO inflation;
        // repeated assessAndPersist calls with unchanged state return the exact same assessmentId!
        JsonNode expCbOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-CBEXP", "Devika Menon", "9811220088",
                "Flat 404, Lotus Enclave, Near Park, Mumbai 400050", "1499.00");
        UUID expCbOrderId = UUID.fromString(expCbOrder.get("id").asText());
        CallSession expCbSession = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), expCbOrderId).orElseThrow();
        CallAttempt expCbAtt = dispatchAttempt(ws.operatorToken(), expCbSession.getId());
        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-cbexp-" + UUID.randomUUID(), ws.merchantId(), expCbOrderId, expCbSession.getId(), expCbAtt,
                "CALLBACK_REQUESTED", "EVENING", false, null,
                twoTurnDialogue("Shaam ko call karna.")));
        CallBusinessAction expCbAct =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), expCbOrderId).get(0);
        mockMvc.perform(post("/api/v1/calling/actions/{id}/schedule-callback", expCbAct.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("preferredWindow", "EVENING"))))
                .andExpect(status().isOk());

        // Simulate 14-hour scheduler outage so callback window is expired
        OffsetDateTime staleSlot = OffsetDateTime.now(clock).minusHours(14);
        jdbc.update("update " + SCHEMA + ".call_business_actions set scheduled_callback_at=? where id=?", staleSlot, expCbAct.getId());
        jdbc.update("update " + SCHEMA + ".call_sessions set next_attempt_at=? where id=?", staleSlot, expCbSession.getId());

        assertThat(callingWorkflowService.dispatchDueQueuedSessions(50)).isZero();
        CallBusinessAction expiredReloaded = actionRepository.findById(expCbAct.getId()).orElseThrow();
        assertThat(expiredReloaded.getStatus()).isEqualTo(CallBusinessActionStatus.CANCELLED);
        assertThat(expiredReloaded.getResolutionCode()).isEqualTo("CALLBACK_WINDOW_EXPIRED");
        CallSession expiredSessionReloaded = callSessionRepository.findById(expCbSession.getId()).orElseThrow();
        assertThat(expiredSessionReloaded.getStatus()).isEqualTo(CallSessionStatus.ESCALATED);
        assertThat(expiredSessionReloaded.getAttemptCount()).isEqualTo(1); // Did NOT dial stale callback!

        var rto1 = rtoRiskAssessmentService.assessAndPersist(ws.merchantId(), expCbOrderId);
        var rto2 = rtoRiskAssessmentService.assessAndPersist(ws.merchantId(), expCbOrderId);
        assertThat(rto2.getId()).isEqualTo(rto1.getId()); // Zero duplicate assessment rows on unchanged state!
        assertThat(rto1.getCallingScore()).isZero(); // Operational callback expiry does NOT inflate RTO risk!
    }

    @Test
    void cancellationAndAddressApprovalEnforceOrderVersionPinValidationConcurrencyAndRtoV2Drop() throws Exception {
        WorkspaceContext ws = provisionWorkspace("approvals", 3);

        // ── Part A: Rejecting cancellation keeps CREATED; concurrent approval race allows exactly one winner ──
        JsonNode cancelOrder1 = createCodOrder(
                ws.ownerToken(), "ORD-3D-CANC1", "Vikram Joshi", "9811220003",
                "Flat 12B, Skyline Towers, Near Central Mall, Pune 411038", "1499.00");
        UUID cancelOrder1Id = UUID.fromString(cancelOrder1.get("id").asText());
        CallSession cancelSess1 = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), cancelOrder1Id).orElseThrow();
        CallAttempt cancelAtt1 = dispatchAttempt(ws.operatorToken(), cancelSess1.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-canc1-" + UUID.randomUUID(), ws.merchantId(), cancelOrder1Id, cancelSess1.getId(), cancelAtt1,
                "CANCELLATION_REQUESTED", null, false, null,
                fourTurnDialogue("Vikram Joshi ORD-3D-CANC1", "Cancel my order.")));

        CallBusinessAction rejectableCancel =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), cancelOrder1Id).get(0);

        mockMvc.perform(post("/api/v1/calling/actions/{id}/reject", rejectableCancel.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("note", "Customer clarified via support chat to keep order"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REJECTED"))
                .andExpect(jsonPath("$.data.orderStatus").value("CREATED"));

        // Second order for stale version + real PostgreSQL concurrent race
        JsonNode cancelOrder2 = createCodOrder(
                ws.ownerToken(), "ORD-3D-CANC2", "Sneha Iyer", "9811220004",
                "Plot 9, Indiranagar, Near Metro Station, Bengaluru 560038", "1999.00");
        UUID cancelOrder2Id = UUID.fromString(cancelOrder2.get("id").asText());
        CallSession cancelSess2 = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), cancelOrder2Id).orElseThrow();
        CallAttempt cancelAtt2 = dispatchAttempt(ws.operatorToken(), cancelSess2.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-canc2-" + UUID.randomUUID(), ws.merchantId(), cancelOrder2Id, cancelSess2.getId(), cancelAtt2,
                "CANCELLATION_REQUESTED", null, false, null,
                fourTurnDialogue("Sneha Iyer ORD-3D-CANC2", "Order cancel kar do.")));

        CallBusinessAction raceCancel =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), cancelOrder2Id).get(0);
        long expectedVer = raceCancel.getCapturedOrderVersion();

        // Stale order version -> 409 CONFLICT
        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-cancellation", raceCancel.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "expectedOrderVersion", expectedVer + 99L,
                                "note", "Stale version check"))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("CONCURRENT_MODIFICATION"));

        // Real concurrent race on native PostgreSQL: two operators simultaneously act on the same actionId
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        List<Callable<Integer>> racers = List.of(
                () -> {
                    ready.countDown();
                    start.await(5, TimeUnit.SECONDS);
                    return mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-cancellation", raceCancel.getId())
                                    .header("Authorization", "Bearer " + ws.operatorToken())
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(objectMapper.writeValueAsString(Map.of(
                                            "expectedOrderVersion", expectedVer,
                                            "note", "Operator A approved cancellation"))))
                            .andReturn().getResponse().getStatus();
                },
                () -> {
                    ready.countDown();
                    start.await(5, TimeUnit.SECONDS);
                    return mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-cancellation", raceCancel.getId())
                                    .header("Authorization", "Bearer " + ws.ownerToken())
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(objectMapper.writeValueAsString(Map.of(
                                            "expectedOrderVersion", expectedVer,
                                            "note", "Operator B concurrent duplicate"))))
                            .andReturn().getResponse().getStatus();
                });

        List<Future<Integer>> futures = new ArrayList<>();
        for (Callable<Integer> c : racers) futures.add(pool.submit(c));
        assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
        start.countDown();
        List<Integer> statuses = List.of(futures.get(0).get(10, TimeUnit.SECONDS), futures.get(1).get(10, TimeUnit.SECONDS));
        pool.shutdownNow();

        assertThat(statuses).containsExactlyInAnyOrder(200, 409);
        mockMvc.perform(get("/api/v1/orders/{id}", cancelOrder2Id)
                        .header("Authorization", "Bearer " + ws.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.order.orderStatus").value("CANCELLED"));

        // NBIE recommendation on cancelled order transitions to NOT_APPLICABLE_CANCELLED
        CallBusinessAction finalizedCancel = actionRepository.findById(raceCancel.getId()).orElseThrow();
        assertThat(finalizedCancel.getStatus()).isEqualTo(CallBusinessActionStatus.APPROVED);
        String cancelEvalStatus = jdbc.queryForObject(
                "select evaluation_status from " + SCHEMA + ".intervention_recommendations where id=?",
                String.class, finalizedCancel.getNbieRecommendationId());
        assertThat(cancelEvalStatus).isEqualTo("NOT_APPLICABLE_CANCELLED");

        // ── Part B: Address-Change Approval validates PIN, checks version, and drops RTO V2 by 30 pts ──
        // Short address "MG Lane 201301" (<16 chars, no detail marker) triggers +30 ADDRESS_INCOMPLETE -> initial HIGH risk (76)
        JsonNode addrOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-ADDR1", "Karan Malhotra", "9811220005",
                "MG Lane 201301", "1499.00");
        UUID addrOrderId = UUID.fromString(addrOrder.get("id").asText());
        CallSession addrSession = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), addrOrderId).orElseThrow();
        CallAttempt addrAttempt = dispatchAttempt(ws.operatorToken(), addrSession.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-addr1-" + UUID.randomUUID(), ws.merchantId(), addrOrderId, addrSession.getId(), addrAttempt,
                "ADDRESS_CHANGE_REQUESTED", null, false, null,
                twoTurnDialogue("Address change karna hai.")));

        CallBusinessAction addrAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), addrOrderId).get(0);
        int rtoBeforeAddressFix = jdbc.queryForObject(
                "select risk_score from " + SCHEMA + ".rto_risk_assessments where id=?",
                Integer.class, addrAction.getRtoAssessmentId());
        assertThat(rtoBeforeAddressFix).isGreaterThanOrEqualTo(64);

        // Missing PIN code must fail validation (400)
        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-address", addrAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "expectedOrderVersion", addrAction.getCapturedOrderVersion(),
                                "verifiedShippingAddress", "Flat 502 Sapphire Heights Near Metro Sector 62 Noida"))))
                .andExpect(status().isBadRequest());

        // Valid address with landmark & 6-digit PIN + follow-up callback drops RTO V2 score by >= 30 points!
        String verifiedAddr = "Flat 502, Sapphire Heights, Near Metro Pillar 18, Sector 62, Noida 201301";
        MvcResult addrApprovedRes = mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-address", addrAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "expectedOrderVersion", addrAction.getCapturedOrderVersion(),
                                "verifiedShippingAddress", verifiedAddr,
                                "scheduleVerificationCallback", true,
                                "note", "Verified complete Noida address with buyer"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("APPROVED"))
                .andExpect(jsonPath("$.data.verifiedShippingAddress").value(verifiedAddr))
                .andReturn();

        int rtoAfterAddressFix = objectMapper.readTree(addrApprovedRes.getResponse().getContentAsString())
                .path("data").path("rtoRiskScore").asInt();
        assertThat(rtoAfterAddressFix).isLessThanOrEqualTo(rtoBeforeAddressFix - 30);

        mockMvc.perform(get("/api/v1/orders/{id}", addrOrderId)
                        .header("Authorization", "Bearer " + ws.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.order.shippingAddress").value(verifiedAddr));

        CallSession addrSessionAfter = callSessionRepository.findById(addrSession.getId()).orElseThrow();
        assertThat(addrSessionAfter.getStatus()).isEqualTo(CallSessionStatus.RETRY_SCHEDULED);
        assertThat(addrSessionAfter.isDoNotCallFurther()).isFalse();
    }

    @Test
    void optOutEnforcesWorkspaceDncAcrossMultiOrderCallingNbieAndWhatsAppAndEscalationEnforcesRbacAndTenantIsolation()
            throws Exception {
        WorkspaceContext wsA = provisionWorkspace("optoutA", 3);
        WorkspaceContext wsB = provisionWorkspace("optoutB", 3);

        // ── Part A: Voice-Only vs All-Channel Opt-Out, Immediate Provisional Suppression & ADMIN Restoration ──
        JsonNode optOrder1 = createCodOrder(
                wsA.ownerToken(), "ORD-3D-OPT1", "Neha Gupta", "9811220006",
                "House 22, Defence Colony, Near Market, New Delhi 110024", "1499.00");
        JsonNode optOrder2 = createCodOrder(
                wsA.ownerToken(), "ORD-3D-OPT2", "Neha Gupta", "9811220006",
                "House 22, Defence Colony, Near Market, New Delhi 110024", "1699.00");
        UUID optOrder1Id = UUID.fromString(optOrder1.get("id").asText());
        UUID optOrder2Id = UUID.fromString(optOrder2.get("id").asText());
        UUID optCustomerId = UUID.fromString(optOrder1.get("customerId").asText());
        grantAllSandboxConsent(wsA.merchantId(), optCustomerId);

        CallSession optSess1 = callSessionRepository.findByMerchantIdAndOrder_Id(wsA.merchantId(), optOrder1Id).orElseThrow();
        CallSession optSess2 = callSessionRepository.findByMerchantIdAndOrder_Id(wsA.merchantId(), optOrder2Id).orElseThrow();
        CallAttempt optAtt1 = dispatchAttempt(wsA.operatorToken(), optSess1.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-opt1-" + UUID.randomUUID(), wsA.merchantId(), optOrder1Id, optSess1.getId(), optAtt1,
                "HUMAN_ESCALATION", null, true,
                Map.of(
                        "actionType", "OPT_OUT",
                        "sourceState", "CLOSING",
                        "recognitionSource", "FAST_PATH",
                        "optOutRequested", true,
                        "clarificationCount", 0,
                        "questionsAnswered", 0),
                twoTurnDialogue("Do not call me again.")));

        CallBusinessAction optAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(wsA.merchantId(), optOrder1Id).get(0);
        assertThat(optAction.getActionType()).isEqualTo(CallBusinessActionType.OPT_OUT);
        assertThat(optAction.isProvisionalOptOutActive()).isTrue();
        assertThat(optAction.getOptOutScope().name()).isEqualTo("VOICE_ONLY");

        // IMMEDIATE provisional suppression BEFORE operator approval:
        // Sibling Order 2 is already STOPPED, manual retry is blocked (422), and new COD enrollment is immediately STOPPED!
        CallSession immediateSess2 = callSessionRepository.findById(optSess2.getId()).orElseThrow();
        assertThat(immediateSess2.getStatus()).isEqualTo(CallSessionStatus.STOPPED);
        assertThat(immediateSess2.isDoNotCallFurther()).isTrue();
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", optSess2.getId())
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isUnprocessableEntity());

        JsonNode optOrderPreApprove = createCodOrder(
                wsA.ownerToken(), "ORD-3D-OPT-PROV", "Neha Gupta", "9811220006",
                "House 22, Defence Colony, Near Market, New Delhi 110024", "1199.00");
        UUID optOrderPreApproveId = UUID.fromString(optOrderPreApprove.get("id").asText());
        CallSession provSess = callSessionRepository.findByMerchantIdAndOrder_Id(wsA.merchantId(), optOrderPreApproveId).orElseThrow();
        assertThat(provSess.getStatus()).isEqualTo(CallSessionStatus.STOPPED);
        assertThat(provSess.getAttemptCount()).isZero();

        // RBAC check: VIEWER can list/read actions (200) but is denied on every mutating endpoint (403)
        mockMvc.perform(get("/api/v1/calling/actions/summary")
                        .header("Authorization", "Bearer " + wsA.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.pendingOptOutsCount").value(1));
        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-opt-out", optAction.getId())
                        .header("Authorization", "Bearer " + wsA.viewerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isForbidden());

        // Cross-tenant isolation check: Tenant B operator gets 404 NOT_FOUND on Tenant A's actionId
        mockMvc.perform(get("/api/v1/calling/actions/{id}", optAction.getId())
                        .header("Authorization", "Bearer " + wsB.operatorToken()))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-opt-out", optAction.getId())
                        .header("Authorization", "Bearer " + wsB.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isNotFound());

        // Operator approves VOICE_ONLY Opt-Out: voice calling stays suppressed while consented WhatsApp remains available!
        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-opt-out", optAction.getId())
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("note", "Customer opted out of voice calls only"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("APPROVED"))
                .andExpect(jsonPath("$.data.customerOptedOut").value(true));

        assertThat(preferenceRepository.findByMerchantIdAndCustomerId(wsA.merchantId(), optCustomerId)
                .orElseThrow().isOptedOut()).isTrue();
        assertThat(preferenceRepository.findByMerchantIdAndCustomerId(wsA.merchantId(), optCustomerId)
                .orElseThrow().getOptOutScope().name()).isEqualTo("VOICE_ONLY");
        InterventionCustomerConsent voiceOnlyConsent = consentRepository
                .findByMerchantIdAndCustomerId(wsA.merchantId(), optCustomerId).orElseThrow();
        assertThat(voiceOnlyConsent.getConsentStatus()).isEqualTo(ConsentStatus.GRANTED);
        assertThat(voiceOnlyConsent.getPermittedChannels()).isEqualTo("WHATSAPP_SANDBOX");

        // Consented WhatsApp rescue succeeds under VOICE_ONLY opt-out!
        mockMvc.perform(post("/api/v1/nbie/whatsapp/send")
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderId", optOrder2Id.toString(),
                                "workflowType", "COD_CONFIRMATION",
                                "languageCode", "hinglish"))))
                .andExpect(status().isOk());

        // OPERATOR cannot restore automated voice contact eligibility (403); ADMIN/OWNER can with mandatory audit reason (200)
        mockMvc.perform(post("/api/v1/calling/customers/{id}/restore-contact-eligibility", optCustomerId)
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("reason", "Attempted unauthorized operator restore"))))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/calling/customers/{id}/restore-contact-eligibility", optCustomerId)
                        .header("Authorization", "Bearer " + wsA.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("reason", "Customer explicitly re-requested voice verification via signed support ticket"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.voiceCallingSuppressed").value(false));

        // All-Channel Opt-Out ("Do not call or WhatsApp message me again.") blocks BOTH voice and WhatsApp (409)!
        JsonNode allOptOrder1 = createCodOrder(
                wsA.ownerToken(), "ORD-3D-ALLOPT1", "Meera Nair", "9811220099",
                "House 10, Hauz Khas, Near Deer Park, New Delhi 110016", "1499.00");
        JsonNode allOptOrder2 = createCodOrder(
                wsA.ownerToken(), "ORD-3D-ALLOPT2", "Meera Nair", "9811220099",
                "House 10, Hauz Khas, Near Deer Park, New Delhi 110016", "1599.00");
        UUID allOptOrder1Id = UUID.fromString(allOptOrder1.get("id").asText());
        UUID allOptOrder2Id = UUID.fromString(allOptOrder2.get("id").asText());
        UUID allOptCustomerId = UUID.fromString(allOptOrder1.get("customerId").asText());
        grantAllSandboxConsent(wsA.merchantId(), allOptCustomerId);

        CallSession allOptSess1 = callSessionRepository.findByMerchantIdAndOrder_Id(wsA.merchantId(), allOptOrder1Id).orElseThrow();
        CallAttempt allOptAtt1 = dispatchAttempt(wsA.operatorToken(), allOptSess1.getId());
        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-allopt-" + UUID.randomUUID(), wsA.merchantId(), allOptOrder1Id, allOptSess1.getId(), allOptAtt1,
                "HUMAN_ESCALATION", null, true,
                Map.of(
                        "actionType", "OPT_OUT",
                        "sourceState", "CLOSING",
                        "recognitionSource", "FAST_PATH",
                        "optOutRequested", true,
                        "clarificationCount", 0,
                        "questionsAnswered", 0),
                twoTurnDialogue("Do not call or WhatsApp message me again.")));

        // Even BEFORE operator approval, provisional ALL_CHANNELS opt-out immediately blocks WhatsApp (409)!
        mockMvc.perform(post("/api/v1/nbie/whatsapp/send")
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderId", allOptOrder2Id.toString(),
                                "workflowType", "COD_CONFIRMATION",
                                "languageCode", "hinglish"))))
                .andExpect(status().isConflict());

        CallBusinessAction allOptAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(wsA.merchantId(), allOptOrder1Id).get(0);
        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-opt-out", allOptAction.getId())
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("note", "Customer requested all-channel DNC removal"))))
                .andExpect(status().isOk());

        assertThat(consentRepository.findByMerchantIdAndCustomerId(wsA.merchantId(), allOptCustomerId)
                .orElseThrow().getConsentStatus()).isEqualTo(ConsentStatus.DENIED);

        // New COD order #3 from opted-out customer enrolls directly into STOPPED (SKIPPED_DNC_OPT_OUT)
        JsonNode optOrder3 = createCodOrder(
                wsA.ownerToken(), "ORD-3D-OPT3", "Meera Nair", "9811220099",
                "House 10, Hauz Khas, Near Deer Park, New Delhi 110016", "1299.00");
        CallSession optSess3 = callSessionRepository
                .findByMerchantIdAndOrder_Id(wsA.merchantId(), UUID.fromString(optOrder3.get("id").asText()))
                .orElseThrow();
        assertThat(optSess3.getStatus()).isEqualTo(CallSessionStatus.STOPPED);
        assertThat(optSess3.getAttemptCount()).isZero();

        // ── Part B: Human Escalation Assignment & CONFIRMED_BY_HUMAN Resolution ──
        JsonNode escOrder = createCodOrder(
                wsA.ownerToken(), "ORD-3D-ESC1", "Rohan Kulkarni", "9811220007",
                "B-104, Emerald Residency, Near Lake View, Pune 411021", "1499.00");
        UUID escOrderId = UUID.fromString(escOrder.get("id").asText());
        CallSession escSess = callSessionRepository.findByMerchantIdAndOrder_Id(wsA.merchantId(), escOrderId).orElseThrow();

        // Manual escalate endpoint creates durable HUMAN_ESCALATION action
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/escalate", escSess.getId())
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("reason", "VIP customer requested specialist call"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.businessActions.length()").value(1));

        CallBusinessAction escAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(wsA.merchantId(), escOrderId).get(0);
        assertThat(escAction.getActionType()).isEqualTo(CallBusinessActionType.HUMAN_ESCALATION);

        // Assigning foreign user ID fails validation (400)
        mockMvc.perform(post("/api/v1/calling/actions/{id}/assign", escAction.getId())
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("assigneeUserId", UUID.randomUUID().toString()))))
                .andExpect(status().isBadRequest());

        // Claim & resolve as CONFIRMED_BY_HUMAN -> Order becomes CONFIRMED & RTO V2 drops!
        mockMvc.perform(post("/api/v1/calling/actions/{id}/assign", escAction.getId())
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("slaMinutes", 20))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.assignedToName").isNotEmpty());

        mockMvc.perform(post("/api/v1/calling/actions/{id}/resolve-escalation", escAction.getId())
                        .header("Authorization", "Bearer " + wsA.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "outcome", "CONFIRMED_BY_HUMAN",
                                "expectedOrderVersion", escAction.getCapturedOrderVersion(),
                                "note", "Spoke with buyer on support desk; confirmed COD readiness"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("RESOLVED"))
                .andExpect(jsonPath("$.data.orderStatus").value("CONFIRMED"))
                .andExpect(jsonPath("$.data.nbiePrimaryAction").value("NO_INTERVENTION"));
    }

    @Test
    void deliveryDisputeEscalationVariantsActionFiltersAndOrderLifecycleRevocationCoverAllBranches()
            throws Exception {
        WorkspaceContext ws = provisionWorkspace("branches", 3);

        // 1. DELIVERY_DISPUTE (REJECTED proposal) -> approveCancellation -> Order CANCELLED + finalOutcome REJECTED
        JsonNode dispOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-DISP1", "Arjun Nair", "9811220011",
                "House 19, Civil Lines, Near Clock Tower, Jaipur 302006", "1499.00");
        UUID dispOrderId = UUID.fromString(dispOrder.get("id").asText());
        CallSession dispSess = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), dispOrderId).orElseThrow();
        CallAttempt dispAtt = dispatchAttempt(ws.operatorToken(), dispSess.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-disp1-" + UUID.randomUUID(), ws.merchantId(), dispOrderId, dispSess.getId(), dispAtt,
                "REJECTED", null, false, null,
                fourTurnDialogue("Arjun Nair ORD-3D-DISP1", "I did not place this order.")));

        CallBusinessAction dispAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), dispOrderId).get(0);
        assertThat(dispAction.getActionType()).isEqualTo(CallBusinessActionType.DELIVERY_DISPUTE);

        // Wrong action endpoint on DELIVERY_DISPUTE fails with 422
        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-opt-out", dispAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnprocessableEntity());

        mockMvc.perform(post("/api/v1/calling/actions/{id}/approve-cancellation", dispAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "expectedOrderVersion", dispAction.getCapturedOrderVersion(),
                                "note", "Confirmed buyer dispute; cancelling pre-dispatch order"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("APPROVED"))
                .andExpect(jsonPath("$.data.orderStatus").value("CANCELLED"));
        assertThat(callSessionRepository.findById(dispSess.getId()).orElseThrow().getFinalOutcome().name())
                .isEqualTo("REJECTED");

        // 2. WRONG_RECIPIENT -> resolveEscalation(WRONG_RECIPIENT_CONFIRMED)
        JsonNode wrOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-WR001", "Pooja Hegde", "9811220012",
                "Flat 8, Bandra West, Near Carter Road, Mumbai 400050", "1499.00");
        UUID wrOrderId = UUID.fromString(wrOrder.get("id").asText());
        CallSession wrSess = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), wrOrderId).orElseThrow();
        CallAttempt wrAtt = dispatchAttempt(ws.operatorToken(), wrSess.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-wr1-" + UUID.randomUUID(), ws.merchantId(), wrOrderId, wrSess.getId(), wrAtt,
                "WRONG_RECIPIENT", null, false, null,
                twoTurnDialogue("Main Pooja nahi hoon.")));

        CallBusinessAction wrAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), wrOrderId).get(0);
        mockMvc.perform(post("/api/v1/calling/actions/{id}/resolve-escalation", wrAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "outcome", "WRONG_RECIPIENT_CONFIRMED",
                                "note", "Confirmed wrong number; awaiting buyer email reply"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.resolutionCode").value("WRONG_RECIPIENT_CONFIRMED"));

        // 3. UNCERTAIN (CLARIFICATION_REQUIRED) -> resolveEscalation(CANCELLED_BY_HUMAN) & missing version check
        JsonNode uncOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-UNC01", "Deepak Verma", "9811220013",
                "Plot 44, Salt Lake, Near Sector 5 Metro, Kolkata 700091", "1499.00");
        UUID uncOrderId = UUID.fromString(uncOrder.get("id").asText());
        CallSession uncSess = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), uncOrderId).orElseThrow();
        CallAttempt uncAtt = dispatchAttempt(ws.operatorToken(), uncSess.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-unc1-" + UUID.randomUUID(), ws.merchantId(), uncOrderId, uncSess.getId(), uncAtt,
                "UNCERTAIN", null, false, null,
                twoTurnDialogue("Hmm pata nahi.")));

        CallBusinessAction uncAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), uncOrderId).get(0);
        assertThat(uncAction.getActionType()).isEqualTo(CallBusinessActionType.CLARIFICATION_REQUIRED);

        // Missing expectedOrderVersion on CANCELLED_BY_HUMAN returns 400
        mockMvc.perform(post("/api/v1/calling/actions/{id}/resolve-escalation", uncAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "outcome", "CANCELLED_BY_HUMAN",
                                "note", "Missing version"))))
                .andExpect(status().isBadRequest());

        mockMvc.perform(post("/api/v1/calling/actions/{id}/resolve-escalation", uncAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "outcome", "CANCELLED_BY_HUMAN",
                                "expectedOrderVersion", uncAction.getCapturedOrderVersion(),
                                "note", "Buyer asked specialist to cancel"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.orderStatus").value("CANCELLED"));

        // 4. HUMAN_ESCALATION -> RETAINED_PENDING + listActions filters & search + external lifecycle revocation
        JsonNode retOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-RET01", "Simran Kaur", "9811220014",
                "House 7, Model Town, Near Rose Garden, Ludhiana 141002", "1499.00");
        UUID retOrderId = UUID.fromString(retOrder.get("id").asText());
        CallSession retSess = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), retOrderId).orElseThrow();
        CallAttempt retAtt = dispatchAttempt(ws.operatorToken(), retSess.getId());

        postAttestedWebhook(buildOutcomePayload(
                "evt-3d-ret1-" + UUID.randomUUID(), ws.merchantId(), retOrderId, retSess.getId(), retAtt,
                "HUMAN_ESCALATION", null, false, null,
                twoTurnDialogue("Team se baat karwao.")));

        CallBusinessAction retAction =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), retOrderId).get(0);

        mockMvc.perform(get("/api/v1/calling/actions")
                        .param("actionType", "HUMAN_ESCALATION")
                        .param("status", "PENDING_REVIEW")
                        .param("search", "ORD-3D-RET01")
                        .header("Authorization", "Bearer " + ws.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalElements").value(1));

        mockMvc.perform(get("/api/v1/calling/actions")
                        .param("search", "NON-EXISTENT-ORDER-XYZ")
                        .header("Authorization", "Bearer " + ws.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalElements").value(0));

        mockMvc.perform(post("/api/v1/calling/actions/{id}/resolve-escalation", retAction.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "outcome", "RETAINED_PENDING",
                                "note", "Left voicemail; keeping order pending"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.resolutionCode").value("RETAINED_PENDING"));

        // External order status transition cancels open business actions automatically
        JsonNode lifeOrder = createCodOrder(
                ws.ownerToken(), "ORD-3D-LIFE1", "Kabir Bedi", "9811220015",
                "Flat 5, Jubilee Hills, Near Apollo, Hyderabad 500033", "1499.00");
        UUID lifeOrderId = UUID.fromString(lifeOrder.get("id").asText());
        CallSession lifeSess = callSessionRepository.findByMerchantIdAndOrder_Id(ws.merchantId(), lifeOrderId).orElseThrow();
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/escalate", lifeSess.getId())
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/v1/orders/{id}/status", lifeOrderId)
                        .header("Authorization", "Bearer " + ws.operatorToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "newStatus", "CANCELLED",
                                "reason", "Cancelled directly from Orders console"))))
                .andExpect(status().isOk());

        CallBusinessAction cancelledByLifecycle =
                actionRepository.findByMerchantIdAndOrderIdOrderByCreatedAtDesc(ws.merchantId(), lifeOrderId).get(0);
        assertThat(cancelledByLifecycle.getStatus()).isEqualTo(CallBusinessActionStatus.CANCELLED);
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private static String scheduledActionJSONField(JsonNode node, String field) {
        return node.path(field).asText();
    }

    private WorkspaceContext provisionWorkspace(String suffix, int maxAttempts) throws Exception {
        String idPart = suffix + "." + UUID.randomUUID().toString().substring(0, 6);
        String ownerEmail = "owner." + idPart + "@northstar.test";
        String opEmail = "op." + idPart + "@northstar.test";
        String viewerEmail = "viewer." + idPart + "@northstar.test";
        String password = "Password@123!";

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", "Northstar Store " + suffix,
                                "ownerName", "Owner " + suffix,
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
                                "fullName", "Specialist " + suffix,
                                "email", opEmail,
                                "initialPassword", password,
                                "role", "OPERATOR"))))
                .andExpect(status().isCreated());

        mockMvc.perform(post("/api/v1/merchants/{id}/members", merchantId)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "fullName", "Viewer " + suffix,
                                "email", viewerEmail,
                                "initialPassword", password,
                                "role", "VIEWER"))))
                .andExpect(status().isCreated());

        mockMvc.perform(put("/api/v1/calling/configuration")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.ofEntries(
                                Map.entry("enabled", true),
                                Map.entry("provider", "VOICE_SERVICE"),
                                Map.entry("defaultLanguage", "en-IN"),
                                Map.entry("supportedLanguages", "hi-IN,en-IN"),
                                Map.entry("maxAttempts", maxAttempts),
                                Map.entry("retryBackoffMinutes1", 30),
                                Map.entry("retryBackoffMinutes2", 120),
                                Map.entry("callTimeoutSeconds", 90),
                                Map.entry("dndStartHourIst", 21),
                                Map.entry("dndEndHourIst", 9),
                                Map.entry("autoConfirmOrderOnYes", true),
                                Map.entry("autoCancelOrderOnRequest", false)))))
                .andExpect(status().isOk());

        String opToken = selectWorkspace(login(opEmail, password).path("accessToken").asText(), merchantId);
        String viewerToken = selectWorkspace(login(viewerEmail, password).path("accessToken").asText(), merchantId);
        return new WorkspaceContext(merchantId, ownerToken, opToken, viewerToken);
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
        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data").path("accessToken").asText();
    }

    private void grantAllSandboxConsent(UUID merchantId, UUID customerId) {
        consentRepository.save(new InterventionCustomerConsent(
                merchantId,
                customerId,
                ConsentStatus.GRANTED,
                "VOICE_SANDBOX,WHATSAPP_SANDBOX",
                "CHECKOUT_OPT_IN",
                null,
                OffsetDateTime.now(clock)));
    }

    private JsonNode createCodOrder(
            String token,
            String orderNumber,
            String customerName,
            String phone,
            String address,
            String amount) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/v1/orders")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", orderNumber,
                                "source", "MANUAL",
                                "customerName", customerName,
                                "customerPhone", phone,
                                "paymentMethod", "COD",
                                "currency", "INR",
                                "shippingAddress", address,
                                "items", List.of(Map.of(
                                        "productName", "Handwoven Silk Dupatta",
                                        "sku", "NS-SILK-1",
                                        "quantity", 1,
                                        "unitPrice", new BigDecimal(amount)))))))
                .andExpect(status().isCreated())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data").path("order");
    }

    private CallAttempt dispatchAttempt(String token, UUID sessionId) throws Exception {
        if (callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sessionId).isEmpty()) {
            mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", sessionId)
                            .header("Authorization", "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{}"))
                    .andExpect(status().isOk());
        }
        CallAttempt attempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sessionId).orElseThrow();
        assertThat(dispatchWorker.runOne(attempt.getId())).isTrue();
        return callAttemptRepository.findById(attempt.getId()).orElseThrow();
    }

    private List<Map<String, Object>> twoTurnDialogue(String customerReply) {
        String t0 = OffsetDateTime.now(clock).toString();
        return List.of(
                Map.of("turnIndex", 0, "role", "AGENT", "language", "en-IN", "occurredAt", t0, "text", EN_GREETING),
                Map.of("turnIndex", 1, "role", "CUSTOMER", "language", "en-IN", "occurredAt", t0, "text", customerReply));
    }

    private List<Map<String, Object>> fourTurnDialogue(String identityReply, String decisionReply) {
        String t0 = OffsetDateTime.now(clock).toString();
        return List.of(
                Map.of("turnIndex", 0, "role", "AGENT", "language", "en-IN", "occurredAt", t0, "text", EN_GREETING),
                Map.of("turnIndex", 1, "role", "CUSTOMER", "language", "en-IN", "occurredAt", t0, "text", identityReply),
                Map.of("turnIndex", 2, "role", "AGENT", "language", "en-IN", "occurredAt", t0, "text", EN_COD_PROMPT),
                Map.of("turnIndex", 3, "role", "CUSTOMER", "language", "en-IN", "occurredAt", t0, "text", decisionReply));
    }

    private Map<String, Object> buildOutcomePayload(
            String eventId,
            UUID merchantId,
            UUID orderId,
            UUID sessionId,
            CallAttempt attempt,
            String outcome,
            String callbackPreference,
            boolean customerOptOut,
            Map<String, Object> actionProposal,
            List<Map<String, Object>> turns) {
        var map = new java.util.LinkedHashMap<String, Object>();
        map.put("schemaVersion", 2);
        map.put("eventId", eventId);
        map.put("eventType", "CALL_COMPLETED");
        map.put("merchantId", merchantId.toString());
        map.put("orderId", orderId.toString());
        map.put("callSessionId", sessionId.toString());
        map.put("callAttemptId", attempt.getId().toString());
        map.put("provider", "VOICE_SERVICE");
        map.put("providerAccount", "default");
        map.put("executionMode", "LIVE");
        map.put("providerCallId", attempt.getProviderCallId());
        map.put("roomName", attempt.getRoomName());
        map.put("occurredAt", OffsetDateTime.now(clock).toString());
        map.put("outcome", outcome);
        map.put("durationSeconds", 18);
        map.put("customerOptOut", customerOptOut);
        if (callbackPreference != null) {
            map.put("callbackPreference", callbackPreference);
        }
        if (actionProposal != null) {
            map.put("actionProposal", actionProposal);
        }
        map.put("transcriptTurns", turns);
        return map;
    }

    private JsonNode postAttestedWebhook(Map<String, Object> payload) throws Exception {
        String raw = objectMapper.writeValueAsString(payload);
        long ts = clock.instant().getEpochSecond();
        MvcResult res = mockMvc.perform(post("/api/v1/calling/webhooks/provider")
                        .header("X-Northstar-Timestamp", ts)
                        .header("X-Northstar-Signature", signatureVerifier.computeSignature(ts, raw))
                        .header("X-Northstar-Evidence-Signature",
                                WebhookSignatureVerifier.computeSignatureWithSecret(EVIDENCE_KEY, ts, raw))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(raw))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data");
    }
}
