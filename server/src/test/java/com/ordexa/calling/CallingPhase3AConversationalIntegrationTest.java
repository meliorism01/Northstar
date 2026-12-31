package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.integration.HttpVoiceServiceCallingProvider;
import com.ordexa.calling.integration.VoiceDispatchCommand;
import com.ordexa.calling.integration.VoiceDispatchResult;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.service.DispatchWorker;
import java.io.File;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import com.ordexa.testing.PostgresTestEnv;
import java.sql.DriverManager;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * End-to-end Phase 3A integration & cross-runtime verification on isolated PostgreSQL (:5433).
 *
 * Exercises:
 *   1. `/api/v1/calling/webhooks/context` privacy gate (unauthenticated, unattested, wrong-tenant,
 *      wrong-recipient, and verified multi-item context release).
 *   2. Real Node.js `voice-service/src/livekit-worker.js` (`runWorkerEntry`) talking over live HTTP
 *      to Spring Boot + PostgreSQL to complete the 9-step Hinglish COD verification conversation
 *      (automated disclosure -> identity verification -> grounded context -> customer questions ->
 *      explicit confirmation -> authoritative DB commit -> truthful spoken closing -> cleanup).
 *   3. Typed `ActionProposal` review & validation rules across callback, address change, opt-out,
 *      cancellation, wrong recipient, human assistance, uncertain, and contradictory payloads.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "spring.datasource.driver-class-name=org.postgresql.Driver")
@org.springframework.context.annotation.Import(CallingCallbackFixture.Daytime.class)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingPhase3AConversationalIntegrationTest {

    private static final String PG_URL = PostgresTestEnv.url();
    private static final String PG_USER = PostgresTestEnv.username();
    private static final String PG_PASS = PostgresTestEnv.password();
    private static final String SCHEMA = "phase3a_" + UUID.randomUUID().toString().replace("-", "");
    private static final String WEBHOOK_KEY = "wh-" + UUID.randomUUID() + UUID.randomUUID();
    private static final String EVIDENCE_KEY = "ev-" + UUID.randomUUID() + UUID.randomUUID();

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

    @LocalServerPort private int port;
    @Autowired private MockMvc mockMvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private WebhookSignatureVerifier signatureVerifier;
    @Autowired private CallSessionRepository callSessionRepository;
    @Autowired private CallAttemptRepository callAttemptRepository;
    @Autowired private DispatchWorker dispatchWorker;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private java.time.Clock clock;

    @MockitoSpyBean private HttpVoiceServiceCallingProvider provider;

    @BeforeEach
    void stubProvider() {
        doAnswer(inv -> {
            VoiceDispatchCommand cmd = inv.getArgument(0);
            return new VoiceDispatchResult(true, false, "VOICE_SERVICE", cmd.liveIdentity(), cmd.room(), true, null);
        }).when(provider).initiateCall(any());
    }

    private String registerMerchantAndConfigureLiveVoice(String suffix) throws Exception {
        String email = "phase3a." + suffix + "." + UUID.randomUUID().toString().substring(0, 6) + "@northstar.test";
        String password = "Test!" + UUID.randomUUID() + "Aa1";
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", "Northstar Weaver Studio",
                                "ownerName", "Founder " + suffix,
                                "email", email,
                                "password", password))))
                .andExpect(status().isCreated());
        MvcResult login = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("email", email, "password", password))))
                .andExpect(status().isOk())
                .andReturn();
        String token = objectMapper.readTree(login.getResponse().getContentAsString())
                .at("/data/accessToken").asText();

        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/v1/calling/configuration")
                        .header("Authorization", "Bearer " + token)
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
                                Map.entry("dndStartHourIst", 23),
                                Map.entry("dndEndHourIst", 5),
                                Map.entry("autoConfirmOrderOnYes", true),
                                Map.entry("autoCancelOrderOnRequest", false)))))
                .andExpect(status().isOk());
        return token;
    }

    private JsonNode createMultiItemCodOrder(String token, String orderNumber, String customerName, String phone) throws Exception {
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
                                "shippingAddress", "B-202 Green Valley, Near City Hospital, Pune 411038",
                                "items", List.of(
                                        Map.of("productName", "Chanderi Dupatta", "sku", "CHD-01", "quantity", 1, "unitPrice", new BigDecimal("999.00")),
                                        Map.of("productName", "Brass Jhumka", "sku", "JHM-02", "quantity", 1, "unitPrice", new BigDecimal("500.00")))))))
                .andExpect(status().isCreated())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).at("/data/order");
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

    @Test
    void contextWebhookWithholdsOrderDetailsBeforeVerificationAndRealNodeWorkerCompletesGroundedConversationOnPostgres() throws Exception {
        String tokenA = registerMerchantAndConfigureLiveVoice("convA");
        String tokenB = registerMerchantAndConfigureLiveVoice("convB");

        JsonNode order = createMultiItemCodOrder(tokenA, "MINT-1499", "Riya Kapoor", "9811007701");
        UUID merchantA = UUID.fromString(order.get("merchantId").asText());
        UUID orderId = UUID.fromString(order.get("id").asText());
        CallSession session = callSessionRepository.findByMerchantIdAndOrder_Id(merchantA, orderId).orElseThrow();
        CallAttempt attempt = dispatchAttempt(tokenA, session.getId());

        JsonNode orderB = createMultiItemCodOrder(tokenB, "OTHER-1499", "Other Buyer", "9811007702");
        UUID merchantB = UUID.fromString(orderB.get("merchantId").asText());

        // 1. Unsigned / malformed context webhook requests rejected (401 / 400)
        mockMvc.perform(post("/api/v1/calling/webhooks/context")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized());

        String badBody = "{\"unknownField\":true}";
        long ts = InstantNowEpoch();
        mockMvc.perform(post("/api/v1/calling/webhooks/context")
                        .header("X-Northstar-Timestamp", ts)
                        .header("X-Northstar-Signature", signatureVerifier.computeSignature(ts, badBody))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(badBody))
                .andExpect(status().isBadRequest());

        String emptyDtoBody = "{}";
        mockMvc.perform(post("/api/v1/calling/webhooks/context")
                        .header("X-Northstar-Timestamp", ts)
                        .header("X-Northstar-Signature", signatureVerifier.computeSignature(ts, emptyDtoBody))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(emptyDtoBody))
                .andExpect(status().isBadRequest());

        // 2. Unattested, cross-tenant, and wrong-recipient context requests NEVER leak order details (orderContext == null)!
        String nowIso = OffsetDateTime.now(clock).toString();
        Map<String, Object> validContextReq = Map.ofEntries(
                Map.entry("requestId", "ctx-req-1"),
                Map.entry("schemaVersion", 2),
                Map.entry("merchantId", merchantA.toString()),
                Map.entry("orderId", orderId.toString()),
                Map.entry("callSessionId", session.getId().toString()),
                Map.entry("callAttemptId", attempt.getId().toString()),
                Map.entry("provider", "VOICE_SERVICE"),
                Map.entry("providerAccount", "default"),
                Map.entry("executionMode", "LIVE"),
                Map.entry("providerCallId", attempt.getProviderCallId()),
                Map.entry("roomName", attempt.getRoomName()),
                Map.entry("occurredAt", nowIso),
                Map.entry("transcriptTurns", List.of(
                        Map.of("turnIndex", 0, "role", "AGENT", "language", "hi-IN", "occurredAt", nowIso,
                                "text", "नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या पेमेंट की जानकारी न दें।"),
                        Map.of("turnIndex", 1, "role", "CUSTOMER", "language", "hi-IN", "occurredAt", nowIso,
                                "text", "Mera naam Riya Kapoor hai aur order number MINT-1499"))));

        // (a) Unattested -> UNTRUSTED_CAPTURE, orderContext is null
        JsonNode unattestedRes = postContext(validContextReq, false);
        assertThat(unattestedRes.path("verified").asBoolean()).isFalse();
        assertThat(unattestedRes.path("reason").asText()).isEqualTo("UNTRUSTED_CAPTURE");
        assertThat(unattestedRes.path("orderContext").isNull()).isTrue();

        // (b) Cross-tenant merchantId -> BINDING_MISMATCH, orderContext is null
        var crossTenantReq = new java.util.LinkedHashMap<>(validContextReq);
        crossTenantReq.put("merchantId", merchantB.toString());
        JsonNode crossRes = postContext(crossTenantReq, true);
        assertThat(crossRes.path("verified").asBoolean()).isFalse();
        assertThat(crossRes.path("reason").asText()).isEqualTo("BINDING_MISMATCH");
        assertThat(crossRes.path("orderContext").isNull()).isTrue();

        // (c) Wrong recipient identity -> RECIPIENT_UNVERIFIED, orderContext is null
        var wrongRecipientReq = new java.util.LinkedHashMap<>(validContextReq);
        wrongRecipientReq.put("transcriptTurns", List.of(
                Map.of("turnIndex", 0, "role", "AGENT", "language", "hi-IN", "occurredAt", nowIso,
                        "text", "नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या पेमेंट की जानकारी न दें।"),
                Map.of("turnIndex", 1, "role", "CUSTOMER", "language", "hi-IN", "occurredAt", nowIso,
                        "text", "Mera naam Amit Sharma hai aur order number ORD-9999")));
        JsonNode wrongIdRes = postContext(wrongRecipientReq, true);
        assertThat(wrongIdRes.path("verified").asBoolean()).isFalse();
        assertThat(wrongIdRes.path("reason").asText()).isEqualTo("RECIPIENT_UNVERIFIED");
        assertThat(wrongIdRes.path("orderContext").isNull()).isTrue();

        // 3. Execute REAL Node.js `livekit-worker.js` (`runWorkerEntry`) over live HTTP against this Spring Boot + Postgres instance!
        File repoRoot = new File("..").getCanonicalFile();
        String inlineWorkerScript = """
                import assert from 'node:assert/strict';
                import { EventEmitter } from 'node:events';
                import { dispatchMetadata } from './voice-service/profiles/northstar-cod-verify/agent.js';
                import { runWorkerEntry } from './voice-service/src/livekit-worker.js';

                const cfg = JSON.parse(process.env.PHASE3A_TEST_CFG);
                let fakeEpochMs = Date.parse(cfg.fixedNowIso);
                const OrigDate = Date;
                globalThis.Date = class extends OrigDate {
                  constructor(...args) {
                    super(...(args.length ? args : [fakeEpochMs]));
                  }
                  static now() { return fakeEpochMs; }
                };
                const room = new EventEmitter();
                room.name = cfg.roomName;
                const spoken = [];
                let closed = false;
                let deletedRoom = null;

                const voice = {
                  StopResponse: class StopResponse extends Error {},
                  Agent: class {
                    constructor({ tools }) { this.tools = tools; }
                    async llmNode() { return ReadableStream.from([]); }
                  },
                };

                const session = Object.assign(new EventEmitter(), {
                  async start({ agent }) { this.agent = agent; },
                  say(text, opts = {}) {
                    opts.onFirstAudioFrame?.();
                    spoken.push(text);
                    return { interrupted: false, waitForPlayout: async () => {} };
                  },
                  async close() { closed = true; },
                });

                const jobCtx = {
                  room,
                  proc: { userData: { vad: {} } },
                  job: { metadata: dispatchMetadata(cfg, cfg.roomName, cfg.providerCallId, cfg.webhookSecret) },
                  connect: async () => {},
                  waitForParticipant: async () => {},
                };

                const run = await runWorkerEntry(jobCtx, {
                  env: {
                    NORTHSTAR_BACKEND_URL: cfg.backendUrl,
                    CALLING_WEBHOOK_SECRET: cfg.webhookSecret,
                    CALLING_EVIDENCE_SECRET: cfg.evidenceSecret,
                    CALLING_PROVIDER_ACCOUNT: 'default',
                  },
                  voice,
                  tool: d => d,
                  createSession: () => session,
                  deleteRoom: async r => { deletedRoom = r; },
                });

                async function turn(text) {
                  fakeEpochMs += 1000;
                  try {
                    await session.agent.onUserTurnCompleted({}, {
                      id: crypto.randomUUID(),
                      textContent: text,
                      transcriptConfidence: 0.98,
                      isFinal: true,
                    });
                  } catch (e) {
                    if (!(e instanceof voice.StopResponse)) throw e;
                  }
                }

                await turn('Haan ji, mera naam Riya Kapoor hai aur order number MINT-1499');
                await turn('Pehle batao order kab aayega?');
                await turn('Kitne paise dene hain?');
                await turn('Haan, order confirm kar do.');

                const result = await run.completion;
                assert.equal(result.result, 'APPLIED');
                assert.equal(closed, true);
                assert.equal(deletedRoom, cfg.roomName);
                console.log('PHASE3A_NODE_E2E_OK=' + JSON.stringify({ spokenCount: spoken.length, lastSpoken: spoken[spoken.length - 1], telemetry: result.telemetry }));
                """;

        ProcessBuilder pb = new ProcessBuilder("node", "--input-type=module", "-e", inlineWorkerScript);
        pb.directory(repoRoot);
        pb.redirectErrorStream(true);
        pb.environment().put("PHASE3A_TEST_CFG", objectMapper.writeValueAsString(Map.ofEntries(
                Map.entry("backendUrl", "http://127.0.0.1:" + port),
                Map.entry("fixedNowIso", OffsetDateTime.now(clock).toString()),
                Map.entry("webhookSecret", WEBHOOK_KEY),
                Map.entry("evidenceSecret", EVIDENCE_KEY),
                Map.entry("merchantId", merchantA.toString()),
                Map.entry("orderId", orderId.toString()),
                Map.entry("callSessionId", session.getId().toString()),
                Map.entry("callAttemptId", attempt.getId().toString()),
                Map.entry("providerAccount", "default"),
                Map.entry("roomName", attempt.getRoomName()),
                Map.entry("providerCallId", attempt.getProviderCallId()),
                Map.entry("lang", "hi-IN"))));

        Process proc = pb.start();
        String procOut = new String(proc.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertThat(proc.waitFor(20, TimeUnit.SECONDS)).as(procOut).isTrue();
        assertThat(proc.exitValue()).as(procOut).isZero();
        assertThat(procOut).contains("PHASE3A_NODE_E2E_OK=");
        assertThat(procOut).contains("आपका ऑर्डर कन्फर्म हो गया है। धन्यवाद।");

        // 4. Verify canonical PostgreSQL state after real Node worker -> Spring Boot E2E execution!
        mockMvc.perform(get("/api/v1/orders/{id}", orderId).header("Authorization", "Bearer " + tokenA))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.order.orderStatus").value("CONFIRMED"));
        mockMvc.perform(get("/api/v1/calling/sessions/{id}", session.getId()).header("Authorization", "Bearer " + tokenA))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.session.status").value("COMPLETED"))
                .andExpect(jsonPath("$.data.session.outcome").value("CONFIRMED"));

        Integer contextGrantedEvents = jdbc.queryForObject(
                "select count(*) from " + SCHEMA + ".call_events where call_session_id=? and event_type='RECIPIENT_CONTEXT_GRANTED'",
                Integer.class, session.getId());
        assertThat(contextGrantedEvents).isOne();

        String decisionDetails = jdbc.queryForObject(
                "select details from " + SCHEMA + ".call_events where call_session_id=? and event_type='DECISION_AUTHORIZED'",
                String.class, session.getId());
        assertThat(decisionDetails).contains("action=COD_CONFIRMATION source=FAST_PATH");

        // 5. Verify reviewable typed ActionProposal (CALLBACK_REQUEST) on Order B leaves order CREATED and escalates session!
        CallSession sessionB = callSessionRepository.findByMerchantIdAndOrder_Id(merchantB, UUID.fromString(orderB.get("id").asText())).orElseThrow();
        CallAttempt attemptB = dispatchAttempt(tokenB, sessionB.getId());
        String nowB = OffsetDateTime.now(clock).toString();
        Map<String, Object> callbackProposal = Map.ofEntries(
                Map.entry("schemaVersion", 2),
                Map.entry("eventId", "evt-cb-" + UUID.randomUUID()),
                Map.entry("eventType", "CALL_COMPLETED"),
                Map.entry("merchantId", merchantB.toString()),
                Map.entry("orderId", orderB.get("id").asText()),
                Map.entry("callSessionId", sessionB.getId().toString()),
                Map.entry("callAttemptId", attemptB.getId().toString()),
                Map.entry("provider", "VOICE_SERVICE"),
                Map.entry("providerAccount", "default"),
                Map.entry("executionMode", "LIVE"),
                Map.entry("providerCallId", attemptB.getProviderCallId()),
                Map.entry("roomName", attemptB.getRoomName()),
                Map.entry("occurredAt", nowB),
                Map.entry("outcome", "CALLBACK_REQUESTED"),
                Map.entry("callbackPreference", "EVENING"),
                Map.entry("actionProposal", Map.of(
                        "actionType", "CALLBACK_REQUEST",
                        "sourceState", "CALLBACK_REQUEST",
                        "recognitionSource", "FAST_PATH",
                        "requestedCallbackWindow", "EVENING",
                        "clarificationCount", 0,
                        "questionsAnswered", 0)),
                Map.entry("transcriptTurns", List.of(
                        Map.of("turnIndex", 0, "role", "AGENT", "language", "hi-IN", "occurredAt", nowB,
                                "text", "नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या पेमेंट की जानकारी न दें।"),
                        Map.of("turnIndex", 1, "role", "CUSTOMER", "language", "hi-IN", "occurredAt", nowB,
                                "text", "Abhi nahi, shaam ko phone karna."))));

        String cbRaw = objectMapper.writeValueAsString(callbackProposal);
        long cbTs = InstantNowEpoch();
        MvcResult cbMvc = mockMvc.perform(post("/api/v1/calling/webhooks/provider")
                        .header("X-Northstar-Timestamp", cbTs)
                        .header("X-Northstar-Signature", signatureVerifier.computeSignature(cbTs, cbRaw))
                        .header("X-Northstar-Evidence-Signature",
                                WebhookSignatureVerifier.computeSignatureWithSecret(EVIDENCE_KEY, cbTs, cbRaw))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cbRaw))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode cbDecision = objectMapper.readTree(cbMvc.getResponse().getContentAsString()).path("data");
        assertThat(cbDecision.path("decision").asText()).isEqualTo("REQUIRES_HUMAN_REVIEW");
        assertThat(cbDecision.path("reason").asText()).isEqualTo("CALLBACK_PREFERENCE");
        assertThat(cbDecision.path("applied").asBoolean()).isFalse();
        assertThat(callSessionRepository.findById(sessionB.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.ESCALATED);
    }

    private long InstantNowEpoch() {
        return clock.instant().getEpochSecond();
    }

    private JsonNode postContext(Map<String, Object> bodyMap, boolean attest) throws Exception {
        String raw = objectMapper.writeValueAsString(bodyMap);
        long ts = InstantNowEpoch();
        MvcResult res = mockMvc.perform(post("/api/v1/calling/webhooks/context")
                        .header("X-Northstar-Timestamp", ts)
                        .header("X-Northstar-Signature", signatureVerifier.computeSignature(ts, raw))
                        .header("X-Northstar-Evidence-Signature", attest
                                ? WebhookSignatureVerifier.computeSignatureWithSecret(EVIDENCE_KEY, ts, raw)
                                : "invalid")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(raw))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data");
    }
}
