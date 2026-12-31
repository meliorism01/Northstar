package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import com.ordexa.testing.PostgresTestEnv;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.events.OrderCreatedForCallingEvent;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.CallingEnrollmentService;
import com.ordexa.calling.service.CallingWorkflowService;
import com.ordexa.calling.service.DispatchCoordinator;
import com.ordexa.calling.service.DispatchOutbox;
import com.ordexa.calling.service.DispatchWorker;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.intake.dto.IntakeDtos.ManualAddressInput;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderIntakeRequest;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderItemInput;
import com.ordexa.intake.service.ManualOrderIntakeService;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import com.ordexa.order.repository.OrderRepository;
import jakarta.persistence.EntityManager;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.DriverManager;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = "spring.datasource.driver-class-name=org.postgresql.Driver")
@Import(CallingCallbackFixture.Daytime.class)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingUnifiedEnrollmentPostgresTest extends CallingCallbackFixture {

    private static final String URL = PostgresTestEnv.url();
    private static final String USER = PostgresTestEnv.username();
    private static final String PASSWORD = PostgresTestEnv.password();
    private static final String SCHEMA = "enroll_" + UUID.randomUUID().toString().replace("-", "");

    @DynamicPropertySource
    static void postgresSchema(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", () -> URL + "?currentSchema=" + SCHEMA);
        r.add("spring.datasource.username", () -> USER);
        r.add("spring.datasource.password", () -> PASSWORD);
        r.add("spring.flyway.schemas", () -> SCHEMA);
    }

    @BeforeAll
    static void checkPostgres() {
        PostgresTestEnv.ensureReachable(
                URL,
                USER,
                PASSWORD,
                PostgresTestEnv.isRequired(),
                "Dedicated native PostgreSQL unavailable");
    }

    @Autowired private OrderRepository orderRepository;
    @Autowired private CustomerRepository customerRepository;
    @Autowired private CustomerCallingPreferenceRepository preferenceRepository;
    @Autowired private ManualOrderIntakeService manualOrderIntakeService;
    @Autowired private PlatformTransactionManager txManager;
    @Autowired private DispatchOutbox outbox;
    @Autowired private DispatchCoordinator coordinator;
    @Autowired private EntityManager entityManager;

    @MockitoSpyBean private CallingEnrollmentService callingEnrollmentService;
    @MockitoSpyBean private CallingWorkflowService callingWorkflowService;

    private UUID merchantIdFromToken(String token) throws Exception {
        var res = mockMvc.perform(get("/api/v1/calling/configuration").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andReturn();
        return id(objectMapper.readTree(res.getResponse().getContentAsString()).path("data"), "merchantId");
    }

    private static String hmacBase64(byte[] body, String secret) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return Base64.getEncoder().encodeToString(mac.doFinal(body));
    }

    private ManualOrderIntakeRequest manualCod1499(String orderNumber, String phone) {
        return new ManualOrderIntakeRequest(
                orderNumber,
                null,
                "Buyer " + orderNumber,
                phone,
                "buyer." + orderNumber.toLowerCase() + "@example.in",
                "COD",
                "PENDING",
                "INR",
                BigDecimal.ZERO,
                BigDecimal.ZERO,
                BigDecimal.ZERO,
                new ManualAddressInput(
                        null, "Flat 4", "22 Park Road", null, "Kothrud",
                        "Near City Library", "Pune", "Maharashtra", "411038", "India"),
                null,
                List.of(new ManualOrderItemInput(
                        null, "Handblock Kurta", "HBK-01", 1, new BigDecimal("1499.00"),
                        BigDecimal.ZERO, "M", null, null)),
                "Synthetic test order",
                "Ring bell once",
                false);
    }

    @Test
    void concurrentSameOrderEnrollmentAndConcurrentNewWorkspaceBurstSerializeCleanlyOnPostgres() throws Exception {
        String token = registerAndLoginMerchant("pg-race", "VOICE_SERVICE");
        UUID merchantId = merchantIdFromToken(token);

        // Insert a canonical COD order directly without calling enrollment yet, then race 8 threads concurrently!
        UUID orderId = UUID.randomUUID();
        new TransactionTemplate(txManager).executeWithoutResult(tx -> {
            Customer c = customerRepository.save(new Customer(
                    UUID.randomUUID(), merchantId, "Race Buyer", "9811003301", "race@example.in"));
            Order o = new Order(
                    orderId, merchantId, "RACE-1499", c, OrderSource.MANUAL,
                    OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                    new BigDecimal("1499.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1499.00"),
                    "INR", "22 Park Road, Near Library, Pune 411038", null, null);
            orderRepository.save(o);
        });

        int threads = 8;
        CyclicBarrier barrier = new CyclicBarrier(threads);
        Set<UUID> sessionIds = ConcurrentHashMap.newKeySet();
        var pool = Executors.newFixedThreadPool(threads);
        try {
            List<Future<UUID>> futures = new java.util.ArrayList<>();
            for (int i = 0; i < threads; i++) {
                final int idx = i;
                futures.add(pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    if (idx % 2 == 0) {
                        return callingEnrollmentService.enrollCanonicalOrder(merchantId, orderId, true)
                                .map(CallSession::getId).orElseThrow();
                    } else {
                        eventPublisher.publishEvent(new OrderCreatedForCallingEvent(merchantId, orderId));
                        return callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, orderId)
                                .map(CallSession::getId).orElseThrow();
                    }
                }));
            }
            for (Future<UUID> f : futures) {
                sessionIds.add(f.get(15, TimeUnit.SECONDS));
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(sessionIds).hasSize(1);
        assertThat(jdbc.queryForObject("select count(*) from call_sessions where order_id=?", Integer.class, orderId)).isOne();
        assertThat(jdbc.queryForObject("select count(*) from call_attempts where call_session_id=?",
                Integer.class, sessionIds.iterator().next())).isOne();
        assertThat(jdbc.queryForObject("select count(*) from call_dispatches where session_id=?",
                Integer.class, sessionIds.iterator().next())).isOne();

        // Brand-new workspace burst (no calling_configurations row yet -> 4 concurrent orders serialize config init cleanly)
        String regEmail = "burst." + UUID.randomUUID().toString().substring(0, 6) + "@northstar.test";
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", "Burst Brand",
                                "ownerName", "Burst Owner",
                                "email", regEmail,
                                "password", "StrongPass!123A"))))
                .andExpect(status().isCreated());
        MvcResult burstLogin = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", regEmail,
                                "password", "StrongPass!123A"))))
                .andExpect(status().isOk())
                .andReturn();
        var loginData = objectMapper.readTree(burstLogin.getResponse().getContentAsString()).path("data");
        String burstToken = loginData.path("accessToken").asText();
        UUID burstMerchant = id(loginData.path("activeWorkspace"), "merchantId");
        assertThat(jdbc.queryForObject("select count(*) from calling_configurations where merchant_id=?",
                Integer.class, burstMerchant)).isZero();

        CyclicBarrier burstBarrier = new CyclicBarrier(4);
        var burstPool = Executors.newFixedThreadPool(4);
        try {
            List<Future<Integer>> results = new java.util.ArrayList<>();
            for (int i = 0; i < 4; i++) {
                final int n = i;
                results.add(burstPool.submit(() -> {
                    burstBarrier.await(10, TimeUnit.SECONDS);
                    return mockMvc.perform(post("/api/v1/intake/manual")
                                    .header("Authorization", "Bearer " + burstToken)
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(objectMapper.writeValueAsString(
                                            manualCod1499("BURST-" + n, "981100440" + n))))
                            .andReturn().getResponse().getStatus();
                }));
            }
            for (Future<Integer> r : results) {
                assertThat(r.get(15, TimeUnit.SECONDS)).isEqualTo(201);
            }
        } finally {
            burstPool.shutdownNow();
        }
        assertThat(jdbc.queryForObject("select count(*) from calling_configurations where merchant_id=?",
                Integer.class, burstMerchant)).isOne();
        assertThat(jdbc.queryForObject("select count(*) from call_sessions where merchant_id=?",
                Integer.class, burstMerchant)).isEqualTo(4);
    }

    @Test
    void orderRollbackAndEnrollmentFailureRollbackAtomicallyWithZeroOrphanRowsOrProviderCalls() throws Exception {
        String token = registerAndLoginMerchant("pg-rollback", "VOICE_SERVICE");
        UUID merchantId = merchantIdFromToken(token);
        clearInvocations(provider);

        long ordersBefore = orderRepository.countByMerchantId(merchantId);
        int sessionsBefore = callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId).size();
        int dispatchesBefore = jdbc.queryForObject(
                "select count(*) from call_dispatches where merchant_id=?", Integer.class, merchantId);

        // 1. Rollback after canonical intake + enrollment inside outer transaction -> rolls back BOTH Order and CallSession!
        UUID ownerUserId = jdbc.queryForObject(
                "select user_id from merchant_memberships where merchant_id=? limit 1", UUID.class, merchantId);
        UUID ownerMembershipId = jdbc.queryForObject(
                "select id from merchant_memberships where merchant_id=? limit 1", UUID.class, merchantId);
        var ctx = new com.ordexa.tenant.context.TenantContext(
                ownerUserId, "owner@test.in", "Owner", ownerMembershipId,
                merchantId, "Brand", "brand", com.ordexa.membership.entity.MerchantRole.OWNER);
        new TransactionTemplate(txManager).executeWithoutResult(tx -> {
            com.ordexa.tenant.context.TenantContextHolder.setContext(ctx);
            try {
                var res = manualOrderIntakeService.submitManualOrder(
                        manualCod1499("RB-ORDER-1499", "9811005501"), "127.0.0.1");
                UUID createdId = res.order().order().id();
                assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, createdId)).isPresent();
                tx.setRollbackOnly();
            } finally {
                com.ordexa.tenant.context.TenantContextHolder.clear();
            }
        });
        assertThat(orderRepository.countByMerchantId(merchantId)).isEqualTo(ordersBefore);
        assertThat(callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId)).hasSize(sessionsBefore);
        assertThat(jdbc.queryForObject("select count(*) from call_dispatches where merchant_id=?",
                Integer.class, merchantId)).isEqualTo(dispatchesBefore);
        verify(provider, never()).initiateCall(any());

        // 2. Rollback DURING enrollment (exception inside enrollCanonicalOrder) -> rolls back canonical Order too
        // so a committed COD order NEVER silently loses its required initial verification enrollment!
        try {
            doThrow(new IllegalStateException("Simulated database fault during enrollment"))
                    .when(callingEnrollmentService).enrollCanonicalOrder(eq(merchantId), any(UUID.class), eq(true));

            mockMvc.perform(post("/api/v1/intake/manual")
                            .header("Authorization", "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(manualCod1499("RB-ENROLL-INTAKE", "9811005502"))))
                    .andExpect(status().isInternalServerError());

            mockMvc.perform(post("/api/v1/orders")
                            .header("Authorization", "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(Map.of(
                                    "orderNumber", "RB-ENROLL-DIRECT",
                                    "customerName", "Rollback Direct",
                                    "customerPhone", "9811005503",
                                    "paymentMethod", "COD",
                                    "shippingAddress", "12 Rollback Lane, Pune 411001",
                                    "items", List.of(Map.of("productName", "Kurta", "sku", "KR-RB", "quantity", 1, "unitPrice", 1499))))))
                    .andExpect(status().isInternalServerError());
        } finally {
            reset(callingEnrollmentService);
        }

        assertThat(orderRepository.countByMerchantId(merchantId)).isEqualTo(ordersBefore);
        assertThat(callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId)).hasSize(sessionsBefore);
        assertThat(jdbc.queryForObject("select count(*) from call_dispatches where merchant_id=?",
                Integer.class, merchantId)).isEqualTo(dispatchesBefore);
        verify(provider, never()).initiateCall(any());
    }

    @Test
    void separateMerchantsCrossTenantSecurityWebhookRevocationRestartRecoveryAndLegitimateRetries() throws Exception {
        String tokenA = registerAndLoginMerchant("tenant-a", "VOICE_SERVICE");
        String tokenB = registerAndLoginMerchant("tenant-b", "VOICE_SERVICE");
        UUID merchantA = merchantIdFromToken(tokenA);
        UUID merchantB = merchantIdFromToken(tokenB);

        // 1. Separate merchants ingest identical orderNumber & external storefront IDs independently
        var orderA = createOrder(tokenA, "SAME-1499", "9811006601", "COD", "1499.00", "10 Tenant A Road, Pune 411001");
        var orderB = createOrder(tokenB, "SAME-1499", "9811006601", "COD", "1499.00", "10 Tenant B Road, Pune 411001");
        UUID orderIdA = id(orderA, "id");
        UUID orderIdB = id(orderB, "id");
        CallSession sessionA = callSessionRepository.findByMerchantIdAndOrder_Id(merchantA, orderIdA).orElseThrow();
        CallSession sessionB = callSessionRepository.findByMerchantIdAndOrder_Id(merchantB, orderIdB).orElseThrow();
        assertThat(sessionA.getId()).isNotEqualTo(sessionB.getId());

        // 2. Security checks: forged cross-tenant enrollment, unauthorized session/order access,
        // simulator-to-live block, invalid provider config, and DNC opt-out bypass prevention
        assertThat(callingEnrollmentService.enrollCanonicalOrder(merchantB, orderIdA, true)).isEmpty();
        mockMvc.perform(get("/api/v1/orders/{id}", orderIdA).header("Authorization", "Bearer " + tokenB))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/calling/sessions/{id}", sessionA.getId()).header("Authorization", "Bearer " + tokenB))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", sessionA.getId())
                        .header("Authorization", "Bearer " + tokenB)
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isNotFound());
        // Simulation-to-live escalation blocked in non-sandbox / live provider config (409 Conflict)
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/simulate-outcome", sessionA.getId())
                        .header("Authorization", "Bearer " + tokenA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"outcome\":\"CONFIRMED\"}"))
                .andExpect(status().isConflict());
        // Invalid calling provider rejected (400)
        mockMvc.perform(put("/api/v1/calling/configuration")
                        .header("Authorization", "Bearer " + tokenA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":true,\"provider\":\"UNKNOWN_PROVIDER\",\"defaultLanguage\":\"hi-IN\",\"supportedLanguages\":\"hi-IN,en-IN\",\"maxAttempts\":3,\"retryBackoffMinutes1\":30,\"retryBackoffMinutes2\":120,\"callTimeoutSeconds\":90,\"dndStartHourIst\":23,\"dndEndHourIst\":5,\"autoConfirmOrderOnYes\":true,\"autoCancelOrderOnRequest\":false}"))
                .andExpect(status().isBadRequest());
        // Opt-out bypass attempt via manual retry rejected (422)
        Customer dncCust = sessionB.getCustomer();
        CustomerCallingPreference dncPref = new CustomerCallingPreference(merchantB, dncCust.getId());
        dncPref.markOptedOut("DNC active", OffsetDateTime.now(clock));
        preferenceRepository.save(dncPref);
        jdbc.update("update call_sessions set status='QUEUED' where id=?", sessionB.getId());
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", sessionB.getId())
                        .header("Authorization", "Bearer " + tokenB)
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isUnprocessableEntity());

        // 3. Storefront webhook cancellation & fulfillment revocations + deleteOrder revocation
        String shpSecret = "shp_pg_secret";
        String shpDomain = "pg-shp-" + UUID.randomUUID().toString().substring(0, 6) + ".myshopify.com";
        mockMvc.perform(post("/api/v1/integrations/shopify/connect-custom")
                        .header("Authorization", "Bearer " + tokenA)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "shopDomain", shpDomain,
                                "storeName", "PG Shopify",
                                "adminAccessToken", "shpat_pg_token",
                                "webhookSecret", shpSecret))))
                .andExpect(status().isCreated());
        byte[] shpCreate = """
                {
                  "id": 771499,
                  "name": "#PG-SHP-1499",
                  "created_at": "2026-12-18T08:50:00Z",
                  "updated_at": "2026-12-18T08:50:00Z",
                  "currency": "INR",
                  "financial_status": "pending",
                  "payment_gateway_names": ["Cash on Delivery (COD)"],
                  "subtotal_price": "1499.00",
                  "total_price": "1499.00",
                  "customer": { "id": 11, "first_name": "Kiran", "last_name": "Das", "phone": "+919811006602" },
                  "shipping_address": { "address1": "12 MG Road, Near Mall", "city": "Pune", "province": "MH", "zip": "411001", "country": "India" },
                  "line_items": [ { "id": 1, "product_id": 2, "title": "Kurta", "sku": "K-1", "quantity": 1, "price": "1499.00" } ]
                }
                """.getBytes(StandardCharsets.UTF_8);
        MvcResult shpCr = mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shpDomain)
                        .header("X-Shopify-Topic", "orders/create")
                        .header("X-Shopify-Webhook-Id", "wh-pg-1")
                        .header("X-Shopify-Hmac-Sha256", hmacBase64(shpCreate, shpSecret))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shpCreate))
                .andExpect(status().isOk())
                .andReturn();
        UUID shpOrderId = UUID.fromString(objectMapper.readTree(shpCr.getResponse().getContentAsString()).at("/data/orderId").asText());
        CallSession shpSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantA, shpOrderId).orElseThrow();
        UUID shpAttemptId = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(shpSession.getId()).orElseThrow().getId();

        byte[] shpCancel = new String(shpCreate, StandardCharsets.UTF_8)
                .replace("\"2026-12-18T08:50:00Z\"", "\"2026-12-18T08:55:00Z\"")
                .replace("\"currency\": \"INR\",", "\"cancelled_at\": \"2026-12-18T08:55:00Z\", \"currency\": \"INR\",")
                .getBytes(StandardCharsets.UTF_8);
        mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shpDomain)
                        .header("X-Shopify-Topic", "orders/cancelled")
                        .header("X-Shopify-Webhook-Id", "wh-pg-cancel")
                        .header("X-Shopify-Hmac-Sha256", hmacBase64(shpCancel, shpSecret))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shpCancel))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select state from call_dispatches where attempt_id=?", String.class, shpAttemptId))
                .isEqualTo("CANCELLED");
        assertThat(callSessionRepository.findById(shpSession.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.STOPPED);

        // Delete order while CREATED cleanly revokes & cascades
        var delOrder = createOrder(tokenA, "DEL-1499", "9811006603", "COD", "1499.00", "10 Delete Lane, Pune 411001");
        UUID delOrderId = id(delOrder, "id");
        assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(merchantA, delOrderId)).isPresent();
        mockMvc.perform(delete("/api/v1/orders/{id}", delOrderId).header("Authorization", "Bearer " + tokenA))
                .andExpect(status().isOk());
        assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(merchantA, delOrderId)).isEmpty();

        // 4. Restart recovery + Preservation of legitimate calling retries (attempt #1 BUSY -> attempt #2 READY -> ACCEPTED)
        DispatchWorker restartedWorker = new DispatchWorker(outbox, coordinator);
        var attempt1 = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sessionA.getId()).orElseThrow();
        assertThat(restartedWorker.runOne(attempt1.getId())).isTrue();
        var dispatched1 = callAttemptRepository.findById(attempt1.getId()).orElseThrow();

        var busyProposal = objectMapper.createObjectNode()
                .put("schemaVersion", 2)
                .put("eventId", "evt-busy-" + UUID.randomUUID())
                .put("eventType", "CALL_COMPLETED")
                .put("merchantId", merchantA.toString())
                .put("orderId", orderIdA.toString())
                .put("callSessionId", sessionA.getId().toString())
                .put("callAttemptId", dispatched1.getId().toString())
                .put("provider", "VOICE_SERVICE")
                .put("providerAccount", "default")
                .put("executionMode", "LIVE")
                .put("providerCallId", dispatched1.getProviderCallId())
                .put("roomName", dispatched1.getRoomName())
                .put("occurredAt", OffsetDateTime.now(clock).toString())
                .put("outcome", "BUSY");
        assertThat(signed(busyProposal, true).path("reason").asText()).isEqualTo("TELEPHONY_RESULT");
        assertThat(callSessionRepository.findById(sessionA.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.RETRY_SCHEDULED);

        // Even if duplicate OrderCreatedForCallingEvent replays while RETRY_SCHEDULED, session & retry schedule stay intact!
        eventPublisher.publishEvent(new OrderCreatedForCallingEvent(merchantA, orderIdA));
        jdbc.update("update call_sessions set next_attempt_at=? where id=?", OffsetDateTime.now(clock), sessionA.getId());
        assertThat(callingWorkflowService.dispatchDueQueuedSessions(10)).isOne();
        var attempt2 = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sessionA.getId()).orElseThrow();
        assertThat(attempt2.getAttemptNumber()).isEqualTo(2);
        assertThat(restartedWorker.runOne(attempt2.getId())).isTrue();
        assertThat(jdbc.queryForObject("select state from call_dispatches where attempt_id=?", String.class, attempt2.getId()))
                .isEqualTo("ACCEPTED");

        // 5. Defensive boundary guards on CallingEnrollmentService & CallingWorkflowService
        assertThat(CallingEnrollmentService.isEligibleForInitialVerification(null)).isFalse();
        Order nonEligible = new Order(
                UUID.randomUUID(), merchantA, "GUARD-1", sessionA.getCustomer(), OrderSource.MANUAL,
                OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                BigDecimal.TEN, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.TEN, "INR", "Addr 12345", null, null);
        nonEligible.setFulfillmentStatus(FulfillmentStatus.FULFILLED);
        assertThat(CallingEnrollmentService.isEligibleForInitialVerification(nonEligible)).isFalse();
        assertThat(callingEnrollmentService.enrollCanonicalOrder(null, orderIdA, true)).isEmpty();
        assertThat(callingEnrollmentService.enrollCanonicalOrder(merchantA, null, true)).isEmpty();
        callingEnrollmentService.reconcileOrderLifecycle(null, "TEST", "null-safe");
        callingEnrollmentService.revokeBeforeDelete(null, orderIdA, "TEST");
        callingEnrollmentService.revokeBeforeDelete(merchantA, null, "TEST");
        assertThat(callingWorkflowService.enrollCodOrderIfEligible(null, true)).isEmpty();
        callingWorkflowService.onOrderCreated(null);

        CallingEnrollmentService disabledEnrollment = new CallingEnrollmentService(
                new CallingProperties(false, "SANDBOX", "default", null, null, false, 15000L, 10, 5),
                callingWorkflowService, entityManager);
        assertThat(disabledEnrollment.enrollCanonicalOrder(merchantA, orderIdA, true)).isEmpty();
        disabledEnrollment.reconcileOrderLifecycle(nonEligible, "TEST", "disabled");
        disabledEnrollment.revokeBeforeDelete(merchantA, orderIdA, "TEST");
    }
}
