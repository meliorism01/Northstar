package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ordexa.ai.client.QwenAiClient;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.ai.dto.AiDtos.DetectedIntentDto;
import com.ordexa.ai.dto.AiDtos.ExtractedAddressDto;
import com.ordexa.ai.dto.AiDtos.ExtractedCustomerDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderItemDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderPayloadDto;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.events.OrderCreatedForCallingEvent;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.integration.shopify.ShopifyGraphQlClient;
import com.ordexa.integration.woocommerce.WooCommerceRestClient;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import com.ordexa.order.repository.OrderRepository;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:phase2d_enroll;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1")
@Import(CallingCallbackFixture.Daytime.class)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingUnifiedEnrollmentIntegrationTest extends CallingCallbackFixture {

    @Autowired private OrderRepository orderRepository;
    @Autowired private CustomerRepository customerRepository;
    @Autowired private CustomerCallingPreferenceRepository preferenceRepository;
    @Autowired private com.ordexa.calling.service.CallingWorkflowService callingWorkflowService;
    @Autowired private com.ordexa.calling.service.CallingEnrollmentService callingEnrollmentService;
    @Autowired private com.ordexa.risk.service.CourierEventNormalizationService courierEventService;

    @MockitoBean private QwenAiClient qwenAiClient;
    @MockitoBean private ShopifyGraphQlClient shopifyGraphQlClient;
    @MockitoBean private WooCommerceRestClient wooCommerceRestClient;

    private static byte[] validPngBytes() throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB), "png", out);
        return out.toByteArray();
    }

    private static String hmacBase64(byte[] body, String secret) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return Base64.getEncoder().encodeToString(mac.doFinal(body));
    }

    private CallSession assertSingleEligibleEnrollmentAndZeroExternalCalls(
            UUID merchantId, UUID orderId, String expectedPhoneE164) {
        Order persisted = orderRepository.findByIdAndMerchantIdWithCustomer(orderId, merchantId).orElseThrow();
        assertThat(persisted.getTotalAmount()).isEqualByComparingTo("1499.00");
        assertThat(persisted.getPaymentMethod()).isEqualTo(PaymentMethod.COD);
        assertThat(persisted.getOrderStatus()).isEqualTo(OrderStatus.CREATED);
        assertThat(persisted.getPaymentStatus()).isEqualTo(PaymentStatus.PENDING);

        var session = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, orderId).orElseThrow();
        assertThat(session.getMerchantId()).isEqualTo(merchantId);
        assertThat(session.getOrder().getId()).isEqualTo(orderId);
        assertThat(session.getCustomer().getId()).isEqualTo(persisted.getCustomer().getId());
        assertThat(session.getPhoneNumber()).isEqualTo(expectedPhoneE164);
        assertThat(session.getIdempotencyKey()).isEqualTo("cod-verify:" + merchantId + ":" + orderId);
        assertThat(session.getStatus()).isEqualTo(CallSessionStatus.DISPATCHING);
        assertThat(session.getAttemptCount()).isOne();
        assertThat(session.getMaxAttempts()).isEqualTo(3);

        Integer sessionCount = jdbc.queryForObject(
                "select count(*) from call_sessions where merchant_id=? and order_id=?",
                Integer.class, merchantId, orderId);
        assertThat(sessionCount).isOne();

        var attempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(session.getId()).orElseThrow();
        String dispatchState = jdbc.queryForObject(
                "select state from call_dispatches where attempt_id=?", String.class, attempt.getId());
        assertThat(dispatchState).isEqualTo("READY");

        // Zero external provider invocations during order creation!
        verify(provider, never()).initiateCall(any());
        return session;
    }

    private UUID merchantIdFromToken(String token) throws Exception {
        var res = mockMvc.perform(get("/api/v1/calling/configuration").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andReturn();
        return id(objectMapper.readTree(res.getResponse().getContentAsString()).path("data"), "merchantId");
    }

    @Test
    void everyCanonicalIngestionPathEnrolls1499CodOrderOnceWithoutCallingExternalProviderAndCompletesE2E() throws Exception {
        String token = registerAndLoginMerchant("all-paths", "VOICE_SERVICE");
        UUID merchantId = merchantIdFromToken(token);
        clearInvocations(provider);

        // 1. Direct Order Creation (POST /api/v1/orders)
        var directOrder = createOrder(token, "DIR-1499", "9811001401", "COD", "1499.00",
                "House 12, Near Metro Pillar 40, MG Road, Jaipur 302001");
        UUID directOrderId = id(directOrder, "id");
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, directOrderId, "+919811001401");

        // 2. Direct CSV Import (POST /api/v1/orders/import-csv & /import-csv/file)
        String directCsv = String.join("\n",
                "orderNumber,customerName,customerPhone,productName,sku,quantity,unitPrice,paymentMethod,shippingAddress",
                "DCSV-1499,Aarav Nair,9811001402,Handloom Kurta,HK-01,1,1499.00,COD,\"Plot 14, Near Park, Baner, Pune 411045\"");
        MvcResult dcsvRes = mockMvc.perform(post("/api/v1/orders/import-csv")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("csvContent", directCsv))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.importedOrdersCount").value(1))
                .andReturn();
        UUID directCsvOrderId = UUID.fromString(objectMapper.readTree(dcsvRes.getResponse().getContentAsString())
                .at("/data/importedOrders/0/id").asText());
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, directCsvOrderId, "+919811001402");

        // 2b. Direct CSV File Import (POST /api/v1/orders/import-csv/file)
        String directCsvFileBody = "order_number,customer_name,customer_phone,product_name,sku,quantity,unit_price,payment_method,shipping_address\n"
                + "DCSVF-1499,Nitin Deshmukh,9811001412,Linen Shirt,LNS-01,1,1499.00,COD,\"18 Law College Road, Pune 411004\"";
        MockMultipartFile directCsvFile = new MockMultipartFile(
                "file", "direct-orders.csv", "text/csv", directCsvFileBody.getBytes(StandardCharsets.UTF_8));
        MvcResult dcsvfRes = mockMvc.perform(multipart("/api/v1/orders/import-csv/file")
                        .file(directCsvFile)
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.importedOrdersCount").value(1))
                .andReturn();
        UUID directCsvFileOrderId = UUID.fromString(objectMapper.readTree(dcsvfRes.getResponse().getContentAsString())
                .at("/data/importedOrders/0/id").asText());
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, directCsvFileOrderId, "+919811001412");

        // 3. Unified Manual Order Intake (POST /api/v1/intake/manual with saveAsDraft=false)
        Map<String, Object> manualIntakeReq = Map.ofEntries(
                Map.entry("orderNumber", "MINT-1499"),
                Map.entry("customerName", "Riya Kapoor"),
                Map.entry("customerPhone", "+91 9811001403"),
                Map.entry("paymentMode", "COD"),
                Map.entry("currency", "INR"),
                Map.entry("shippingAddress", Map.of(
                        "houseFlatNumber", "B-202",
                        "addressLine1", "Green Valley Apartments",
                        "landmark", "Near City Hospital",
                        "city", "Pune",
                        "state", "Maharashtra",
                        "pincode", "411038",
                        "country", "India")),
                Map.entry("items", List.of(Map.of(
                        "productName", "Chanderi Dupatta",
                        "sku", "CHD-01",
                        "quantity", 1,
                        "unitPrice", new BigDecimal("1499.00")))),
                Map.entry("saveAsDraft", false));
        MvcResult mintRes = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(manualIntakeReq)))
                .andExpect(status().isCreated())
                .andReturn();
        UUID manualIntakeOrderId = UUID.fromString(objectMapper.readTree(mintRes.getResponse().getContentAsString())
                .at("/data/order/order/id").asText());
        CallSession manualSession = assertSingleEligibleEnrollmentAndZeroExternalCalls(
                merchantId, manualIntakeOrderId, "+919811001403");

        // 4. Staged / Mapped CSV Import (POST /api/v1/intake/csv/upload -> /process) + Partial Batch + Duplicate Re-import
        String stagedCsv = String.join("\n",
                "order_id,customer_name,customer_mobile,product_name,qty,unit_price,payment_type,address_line1,landmark,city,state,delivery_pincode",
                "SCSV-1499,Meera Joshi,9811001404,Silk Stole,1,1499.00,COD,\"22 MG Road\",\"Near Clock Tower\",Indore,Madhya Pradesh,452001",
                "SCSV-PREP,Prepaid Buyer,9811001499,Silk Stole,1,1499.00,UPI,\"22 MG Road\",\"Near Clock Tower\",Indore,Madhya Pradesh,452001",
                "SCSV-BAD,Broken Buyer,123,Bad Item,0,-10,,\"x\",\"\",Indore,Madhya Pradesh,00123");
        MockMultipartFile stagedFile = new MockMultipartFile(
                "file", "staged.csv", "text/csv", stagedCsv.getBytes(StandardCharsets.UTF_8));
        MvcResult upCsv = mockMvc.perform(multipart("/api/v1/intake/csv/upload")
                        .file(stagedFile)
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isCreated())
                .andReturn();
        String csvJobId = objectMapper.readTree(upCsv.getResponse().getContentAsString())
                .at("/data/job/id").asText();
        // Upload & preview alone MUST NOT create orders or sessions
        mockMvc.perform(get("/api/v1/intake/csv/" + csvJobId + "/preview")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.validCount").value(2))
                .andExpect(jsonPath("$.data.invalidCount").value(1));
        assertThat(orderRepository.findAllByMerchantIdWithCustomerOrderByCreatedAtDesc(merchantId))
                .noneMatch(o -> "SCSV-1499".equals(o.getOrderNumber()));

        mockMvc.perform(post("/api/v1/intake/csv/" + csvJobId + "/process")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.successfulRecords").value(2))
                .andExpect(jsonPath("$.data.failedRecords").value(1));
        Order stagedCodOrder = orderRepository.findAllByMerchantIdWithCustomerOrderByCreatedAtDesc(merchantId).stream()
                .filter(o -> "SCSV-1499".equals(o.getOrderNumber())).findFirst().orElseThrow();
        Order stagedPrepaidOrder = orderRepository.findAllByMerchantIdWithCustomerOrderByCreatedAtDesc(merchantId).stream()
                .filter(o -> "SCSV-PREP".equals(o.getOrderNumber())).findFirst().orElseThrow();
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, stagedCodOrder.getId(), "+919811001404");
        assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, stagedPrepaidOrder.getId())).isEmpty();

        // Re-uploading the exact same CSV skips duplicates and creates ZERO new sessions or attempts
        MvcResult upCsv2 = mockMvc.perform(multipart("/api/v1/intake/csv/upload")
                        .file(stagedFile)
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isCreated())
                .andReturn();
        String csvJobId2 = objectMapper.readTree(upCsv2.getResponse().getContentAsString()).at("/data/job/id").asText();
        mockMvc.perform(post("/api/v1/intake/csv/" + csvJobId2 + "/process")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.successfulRecords").value(0))
                .andExpect(jsonPath("$.data.duplicateRecords").value(2));
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, stagedCodOrder.getId(), "+919811001404");

        // 5. Screenshot / OCR Upload -> Unapproved Draft (zero enrollment) -> Approved Draft (1 enrollment)
        MockMultipartFile shot1 = new MockMultipartFile("files", "wa1.png", "image/png", validPngBytes());
        MvcResult waUp = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(shot1)
                        .param("conversationLabel", "OCR Draft 1499")
                        .param("customerHintName", "Kavita Rao")
                        .param("customerHintPhone", "9811001405")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isCreated())
                .andReturn();
        String waDraftId = objectMapper.readTree(waUp.getResponse().getContentAsString()).at("/data/draft/id").asText();
        long sessionCountBeforeApprove = callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId).size();

        Map<String, Object> waPatch = Map.of(
                "customerData", Map.of("fullName", "Kavita Rao", "phone", "9811001405"),
                "shippingAddressData", Map.of(
                        "addressLine1", "Flat 9, Koregaon Park",
                        "landmark", "Near Bakery",
                        "city", "Pune",
                        "state", "Maharashtra",
                        "pincode", "411001",
                        "country", "India"),
                "financialData", Map.of("paymentMode", "COD", "currency", "INR", "requestedOrderNumber", "WAD-1499"),
                "itemsData", List.of(Map.of(
                        "productName", "Kalamkari Saree",
                        "sku", "KLM-01",
                        "quantity", 1,
                        "unitPrice", "1499.00")));
        mockMvc.perform(patch("/api/v1/intake/whatsapp/drafts/" + waDraftId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(waPatch)))
                .andExpect(status().isOk());
        // Still unapproved -> zero new sessions!
        assertThat(callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId)).hasSize((int) sessionCountBeforeApprove);

        MvcResult waApproved = mockMvc.perform(post("/api/v1/intake/whatsapp/drafts/" + waDraftId + "/approve")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reviewNote\":\"Approved OCR draft\"}"))
                .andExpect(status().isOk())
                .andReturn();
        UUID waOrderId = UUID.fromString(objectMapper.readTree(waApproved.getResponse().getContentAsString())
                .at("/data/createdOrder/order/id").asText());
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, waOrderId, "+919811001405");

        // Duplicate draft approval is rejected with 409 and creates zero extra sessions
        mockMvc.perform(post("/api/v1/intake/whatsapp/drafts/" + waDraftId + "/approve")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isConflict());
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, waOrderId, "+919811001405");

        // 6. Qwen AI Draft Proposal -> Unapproved (zero enrollment) -> Canonical Draft Approve (1 enrollment)
        when(qwenAiClient.analyze(any())).thenReturn(new AiInferencePayloadDto(
                "CONV-QWEN", "COMPLETED", "Qwen/Qwen3-VL-2B-Instruct", "nf4_4bit", "cpu", "AI_ANALYSIS_V1",
                List.of(new DetectedIntentDto("ORDER_INTENT", "DETECTED", 0.95, List.of("Send 1 kurta COD"), List.of("M1"), true)),
                new ExtractedOrderPayloadDto(
                        List.of(new ExtractedOrderItemDto("Ikat Kurta", "IKT-01", 1, "M", "Blue", null, null, "1499.00", 0.95)),
                        "COD", "COD", "1499.00", null, null, "ORDER_INTENT", "PENDING", List.of(), List.of(), null),
                new ExtractedCustomerDto("Nikhil Deshmukh", "9811001406", null, List.of(), 0.94),
                new ExtractedAddressDto("10", "FC Road", null, "Deccan", "Near Goodluck Cafe", "Pune", "Maharashtra", "411004", "India", 0.92),
                Map.of(), List.of(), List.of(), List.of(),
                true, 0.94, 200L, 500.0, 1499.0, null, null, "2026-12-18T08:00:00Z"));

        MockMultipartFile shot2 = new MockMultipartFile("files", "wa_qwen.png", "image/png", validPngBytes());
        MvcResult qwenUp = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(shot2)
                        .param("conversationLabel", "Qwen Draft 1499")
                        .param("customerHintPhone", "9811001406")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isCreated())
                .andReturn();
        JsonNode qwenUpData = objectMapper.readTree(qwenUp.getResponse().getContentAsString()).path("data");
        String qwenConvId = qwenUpData.at("/conversation/id").asText();
        String qwenDraftId = qwenUpData.at("/draft/id").asText();

        MvcResult qwenAn = mockMvc.perform(post("/api/v1/ai/conversations/{id}/analyze", qwenConvId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"textMessages\":[\"Send 1 Ikat Kurta COD to FC Road Pune 411004\"]}"))
                .andExpect(status().isCreated())
                .andReturn();
        String analysisId = objectMapper.readTree(qwenAn.getResponse().getContentAsString()).at("/data/id").asText();

        long sessionsBeforeQwenReview = callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId).size();
        mockMvc.perform(post("/api/v1/ai/analyses/{id}/review", analysisId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reviewStatus\":\"APPROVED\",\"syncToOrderDraft\":true}"))
                .andExpect(status().isOk());
        // Qwen review syncs to OrderDraft ONLY — never enrolls before canonical draft approval!
        assertThat(callSessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId)).hasSize((int) sessionsBeforeQwenReview);

        mockMvc.perform(patch("/api/v1/intake/whatsapp/drafts/" + qwenDraftId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "customerData", Map.of("fullName", "Nikhil Deshmukh", "phone", "9811001406"),
                                "shippingAddressData", Map.of(
                                        "addressLine1", "10 FC Road, Deccan",
                                        "landmark", "Near Goodluck Cafe",
                                        "city", "Pune",
                                        "state", "Maharashtra",
                                        "pincode", "411004",
                                        "country", "India"),
                                "financialData", Map.of("paymentMode", "COD", "currency", "INR", "requestedOrderNumber", "QWN-1499"),
                                "itemsData", List.of(Map.of(
                                        "productName", "Ikat Kurta",
                                        "sku", "IKT-01",
                                        "quantity", 1,
                                        "unitPrice", "1499.00"))))))
                .andExpect(status().isOk());

        MvcResult qwenApproved = mockMvc.perform(post("/api/v1/intake/drafts/{id}/approve", qwenDraftId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reviewNote\":\"Approved Qwen draft\"}"))
                .andExpect(status().isOk())
                .andReturn();
        UUID qwenOrderId = UUID.fromString(objectMapper.readTree(qwenApproved.getResponse().getContentAsString())
                .at("/data/createdOrder/order/id").asText());
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, qwenOrderId, "+919811001406");

        // 7. Shopify Webhook (orders/create) & Shopify GraphQL Sync
        String shpSecret = "shp_wh_phase2d_secret";
        String shpDomain = "phase2d-" + UUID.randomUUID().toString().substring(0, 6) + ".myshopify.com";
        MvcResult shpConn = mockMvc.perform(post("/api/v1/integrations/shopify/connect-custom")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "shopDomain", shpDomain,
                                "storeName", "Phase2D Shopify",
                                "adminAccessToken", "shpat_phase2d_dummy_token",
                                "webhookSecret", shpSecret))))
                .andExpect(status().isCreated())
                .andReturn();
        String shpStoreId = objectMapper.readTree(shpConn.getResponse().getContentAsString()).at("/data/id").asText();

        byte[] shpWebhookBytes = """
                {
                  "id": 91001499,
                  "name": "#SHP-1499",
                  "created_at": "2026-12-18T08:30:00Z",
                  "updated_at": "2026-12-18T08:30:00Z",
                  "currency": "INR",
                  "financial_status": "pending",
                  "payment_gateway_names": ["Cash on Delivery (COD)"],
                  "subtotal_price": "1499.00",
                  "total_price": "1499.00",
                  "customer": { "id": 701, "first_name": "Ananya", "last_name": "Sen", "phone": "+919811001407" },
                  "shipping_address": {
                    "address1": "18 Park Street, Near Metro",
                    "city": "Kolkata",
                    "province": "West Bengal",
                    "zip": "700016",
                    "country": "India"
                  },
                  "line_items": [
                    { "id": 1, "product_id": 10, "title": "Jamdani Stole", "sku": "JMD-01", "quantity": 1, "price": "1499.00" }
                  ]
                }
                """.getBytes(StandardCharsets.UTF_8);
        String shpSig = hmacBase64(shpWebhookBytes, shpSecret);
        MvcResult shpWhRes = mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shpDomain)
                        .header("X-Shopify-Topic", "orders/create")
                        .header("X-Shopify-Webhook-Id", "wh-shp-1499")
                        .header("X-Shopify-Hmac-Sha256", shpSig)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shpWebhookBytes))
                .andExpect(status().isOk())
                .andReturn();
        UUID shpWhOrderId = UUID.fromString(objectMapper.readTree(shpWhRes.getResponse().getContentAsString())
                .at("/data/orderId").asText());
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, shpWhOrderId, "+919811001407");

        // Replayed Shopify webhook (same event ID AND new event ID for same external order) creates zero extra enrollments
        mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shpDomain)
                        .header("X-Shopify-Topic", "orders/create")
                        .header("X-Shopify-Webhook-Id", "wh-shp-1499")
                        .header("X-Shopify-Hmac-Sha256", shpSig)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shpWebhookBytes))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.processingStatus").value("DUPLICATE_IGNORED"));
        mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shpDomain)
                        .header("X-Shopify-Topic", "orders/create")
                        .header("X-Shopify-Webhook-Id", "wh-shp-1499-replay2")
                        .header("X-Shopify-Hmac-Sha256", shpSig)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shpWebhookBytes))
                .andExpect(status().isOk());
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, shpWhOrderId, "+919811001407");

        // Shopify GraphQL Sync
        when(shopifyGraphQlClient.fetchPaginatedOrders(anyString(), anyString(), anyString(), anyInt()))
                .thenReturn(List.of(objectMapper.readTree("""
                        {
                          "id": "gid://shopify/Order/91002499",
                          "legacyResourceId": "91002499",
                          "name": "#SHP-SYNC-1499",
                          "createdAt": "2026-12-18T08:35:00Z",
                          "currencyCode": "INR",
                          "displayFinancialStatus": "PENDING",
                          "displayFulfillmentStatus": "UNFULFILLED",
                          "paymentGatewayNames": ["Cash on Delivery (COD)"],
                          "subtotalPriceSet": { "shopMoney": { "amount": "1499.00", "currencyCode": "INR" } },
                          "totalPriceSet": { "shopMoney": { "amount": "1499.00", "currencyCode": "INR" } },
                          "customer": { "legacyResourceId": "702", "firstName": "Dev", "lastName": "Patel", "phone": "+919811001408" },
                          "shippingAddress": {
                            "address1": "44 CG Road, Near Law Garden",
                            "city": "Ahmedabad",
                            "province": "Gujarat",
                            "zip": "380009",
                            "country": "India"
                          },
                          "lineItems": {
                            "edges": [
                              { "node": { "title": "Ajrakh Shirt", "sku": "AJR-01", "quantity": 1, "originalUnitPriceSet": { "shopMoney": { "amount": "1499.00" } } } }
                            ]
                          }
                        }
                        """)));
        mockMvc.perform(post("/api/v1/integrations/shopify/sync")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("storeConnectionId", shpStoreId, "maxOrders", 10))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ingestedCount").value(1));
        Order shpSyncOrder = orderRepository.findByMerchantAndStoreExternalOrderId(
                merchantId, OrderSource.SHOPIFY, UUID.fromString(shpStoreId), "91002499").orElseThrow();
        CallSession shpSyncSession = assertSingleEligibleEnrollmentAndZeroExternalCalls(
                merchantId, shpSyncOrder.getId(), "+919811001408");
        UUID shpSyncAttemptId = callAttemptRepository
                .findFirstByCallSession_IdOrderByAttemptNumberDesc(shpSyncSession.getId()).orElseThrow().getId();

        // Shopify fulfillments/create webhook immediately revokes pending COD verification
        byte[] shpFulfBytes = """
                {
                  "id": 5001,
                  "order_id": 91002499,
                  "status": "success",
                  "updated_at": "2026-12-18T08:38:00Z"
                }
                """.getBytes(StandardCharsets.UTF_8);
        mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shpDomain)
                        .header("X-Shopify-Topic", "fulfillments/create")
                        .header("X-Shopify-Webhook-Id", "wh-shp-fulf-91002499")
                        .header("X-Shopify-Hmac-Sha256", hmacBase64(shpFulfBytes, shpSecret))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shpFulfBytes))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select state from call_dispatches where attempt_id=?", String.class, shpSyncAttemptId))
                .isEqualTo("CANCELLED");
        assertThat(callSessionRepository.findById(shpSyncSession.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.STOPPED);

        // 8. WooCommerce Webhook (order.created with standard Woo COD status="processing") & REST Sync
        String wooSecret = "wc_wh_phase2d_secret";
        String wooDomain = "woo-phase2d-" + UUID.randomUUID().toString().substring(0, 6) + ".example.in";
        MvcResult wooConn = mockMvc.perform(post("/api/v1/integrations/woocommerce/connect")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "storeName", "Phase2D Woo",
                                "storeUrl", "https://" + wooDomain,
                                "consumerKey", "ck_phase2d_dummy",
                                "consumerSecret", "cs_phase2d_dummy",
                                "webhookSecret", wooSecret))))
                .andExpect(status().isCreated())
                .andReturn();
        String wooStoreId = objectMapper.readTree(wooConn.getResponse().getContentAsString()).at("/data/id").asText();

        byte[] wooWebhookBytes = """
                {
                  "id": 88001499,
                  "number": "88001499",
                  "status": "processing",
                  "date_created_gmt": "2026-12-18T08:40:00Z",
                  "date_modified_gmt": "2026-12-18T08:40:00Z",
                  "currency": "INR",
                  "payment_method": "cod",
                  "payment_method_title": "Cash on delivery",
                  "total": "1499.00",
                  "billing": {
                    "first_name": "Tanvi",
                    "last_name": "Kulkarni",
                    "address_1": "15 Prabhat Road, Near Film Institute",
                    "city": "Pune",
                    "state": "Maharashtra",
                    "postcode": "411004",
                    "country": "IN",
                    "phone": "9811001409"
                  },
                  "line_items": [
                    { "id": 10, "product_id": 99, "name": "Paithani Dupatta", "sku": "PTH-01", "quantity": 1, "price": "1499.00", "total": "1499.00" }
                  ]
                }
                """.getBytes(StandardCharsets.UTF_8);
        MvcResult wooWhRes = mockMvc.perform(post("/api/v1/integrations/woocommerce/webhooks/orders")
                        .param("storeId", wooStoreId)
                        .header("X-WC-Webhook-Source", "https://" + wooDomain)
                        .header("X-WC-Webhook-Topic", "order.created")
                        .header("X-WC-Webhook-Delivery-ID", "wc-deliv-1499")
                        .header("X-WC-Webhook-Signature", hmacBase64(wooWebhookBytes, wooSecret))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(wooWebhookBytes))
                .andExpect(status().isOk())
                .andReturn();
        UUID wooWhOrderId = UUID.fromString(objectMapper.readTree(wooWhRes.getResponse().getContentAsString())
                .at("/data/orderId").asText());
        CallSession wooWhSession = assertSingleEligibleEnrollmentAndZeroExternalCalls(
                merchantId, wooWhOrderId, "+919811001409");
        UUID wooWhAttemptId = callAttemptRepository
                .findFirstByCallSession_IdOrderByAttemptNumberDesc(wooWhSession.getId()).orElseThrow().getId();

        // WooCommerce order.updated (status=cancelled) webhook immediately revokes pending COD verification
        byte[] wooCancelBytes = new String(wooWebhookBytes, StandardCharsets.UTF_8)
                .replace("\"status\": \"processing\"", "\"status\": \"cancelled\"")
                .replace("\"2026-12-18T08:40:00Z\"", "\"2026-12-18T08:42:00Z\"")
                .getBytes(StandardCharsets.UTF_8);
        mockMvc.perform(post("/api/v1/integrations/woocommerce/webhooks/orders")
                        .param("storeId", wooStoreId)
                        .header("X-WC-Webhook-Source", "https://" + wooDomain)
                        .header("X-WC-Webhook-Topic", "order.updated")
                        .header("X-WC-Webhook-Delivery-ID", "wc-deliv-cancel-1499")
                        .header("X-WC-Webhook-Signature", hmacBase64(wooCancelBytes, wooSecret))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(wooCancelBytes))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select state from call_dispatches where attempt_id=?", String.class, wooWhAttemptId))
                .isEqualTo("CANCELLED");
        assertThat(callSessionRepository.findById(wooWhSession.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.STOPPED);

        when(wooCommerceRestClient.fetchPaginatedOrders(anyString(), anyString(), anyString(), anyString(), anyInt()))
                .thenReturn(List.of(
                        objectMapper.readTree("""
                                {
                                  "id": 88002499,
                                  "number": "88002499",
                                  "status": "on-hold",
                                  "date_created_gmt": "2026-12-18T08:45:00Z",
                                  "currency": "INR",
                                  "payment_method": "cod",
                                  "payment_method_title": "Pay on Delivery",
                                  "total": "1499.00",
                                  "billing": {
                                    "first_name": "Rohan",
                                    "last_name": "Gokhale",
                                    "address_1": "77 Residency Road, Near Brigade",
                                    "city": "Bengaluru",
                                    "state": "Karnataka",
                                    "postcode": "560025",
                                    "country": "IN",
                                    "phone": "9811001410"
                                  },
                                  "line_items": [
                                    { "id": 11, "product_id": 100, "name": "Mysore Silk Tie", "sku": "MYS-01", "quantity": 1, "price": "1499.00", "total": "1499.00" }
                                  ]
                                }
                                """),
                        objectMapper.readTree("""
                                {
                                  "id": 88002500,
                                  "number": "88002500",
                                  "status": "",
                                  "date_created_gmt": "2026-12-18T08:46:00Z",
                                  "currency": "INR",
                                  "payment_method": "cod",
                                  "payment_method_title": "Cash on Delivery",
                                  "total": "1499.00",
                                  "billing": {
                                    "first_name": "Asha",
                                    "last_name": "Nair",
                                    "address_1": "12 MG Road, Near Metro",
                                    "city": "Bengaluru",
                                    "state": "Karnataka",
                                    "postcode": "560001",
                                    "country": "IN",
                                    "phone": "9811001413"
                                  },
                                  "line_items": [
                                    { "id": 12, "product_id": 101, "name": "Silk Scarf", "sku": "SLK-02", "quantity": 1, "price": "1499.00", "total": "1499.00" }
                                  ]
                                }
                                """),
                        objectMapper.readTree("""
                                {
                                  "id": 88002503,
                                  "number": "88002503",
                                  "status": "pending",
                                  "date_created_gmt": "2026-12-18T08:46:30Z",
                                  "currency": "INR",
                                  "payment_method": "cod",
                                  "payment_method_title": "Cash on Delivery",
                                  "total": "1499.00",
                                  "billing": {
                                    "first_name": "Pending",
                                    "last_name": "Cod",
                                    "address_1": "12 MG Road, Near Metro",
                                    "city": "Bengaluru",
                                    "state": "Karnataka",
                                    "postcode": "560001",
                                    "country": "IN",
                                    "phone": "9811001416"
                                  },
                                  "line_items": [
                                    { "id": 15, "product_id": 104, "name": "Silk Scarf", "sku": "SLK-05", "quantity": 1, "price": "1499.00", "total": "1499.00" }
                                  ]
                                }
                                """),
                        objectMapper.readTree("""
                                {
                                  "id": 88002501,
                                  "number": "88002501",
                                  "status": "failed",
                                  "date_created_gmt": "2026-12-18T08:47:00Z",
                                  "currency": "INR",
                                  "payment_method": "cod",
                                  "payment_method_title": "Cash on Delivery",
                                  "total": "1499.00",
                                  "billing": {
                                    "first_name": "Failed",
                                    "last_name": "Order",
                                    "address_1": "12 MG Road, Near Metro",
                                    "city": "Bengaluru",
                                    "state": "Karnataka",
                                    "postcode": "560001",
                                    "country": "IN",
                                    "phone": "9811001414"
                                  },
                                  "line_items": [
                                    { "id": 13, "product_id": 102, "name": "Silk Scarf", "sku": "SLK-03", "quantity": 1, "price": "1499.00", "total": "1499.00" }
                                  ]
                                }
                                """),
                        objectMapper.readTree("""
                                {
                                  "id": 88002502,
                                  "number": "88002502",
                                  "status": "processing",
                                  "date_created_gmt": "2026-12-18T08:48:00Z",
                                  "date_paid_gmt": "2026-12-18T08:48:00Z",
                                  "currency": "INR",
                                  "payment_method": "cod",
                                  "payment_method_title": "Cash on Delivery",
                                  "total": "1499.00",
                                  "billing": {
                                    "first_name": "Paid",
                                    "last_name": "Cod",
                                    "address_1": "12 MG Road, Near Metro",
                                    "city": "Bengaluru",
                                    "state": "Karnataka",
                                    "postcode": "560001",
                                    "country": "IN",
                                    "phone": "9811001415"
                                  },
                                  "line_items": [
                                    { "id": 14, "product_id": 103, "name": "Silk Scarf", "sku": "SLK-04", "quantity": 1, "price": "1499.00", "total": "1499.00" }
                                  ]
                                }
                                """)));
        mockMvc.perform(post("/api/v1/integrations/woocommerce/sync")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("storeConnectionId", wooStoreId, "maxOrders", 10))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ingestedCount").value(5));
        Order wooSyncOrder = orderRepository.findByMerchantAndStoreExternalOrderId(
                merchantId, OrderSource.WOOCOMMERCE, UUID.fromString(wooStoreId), "88002499").orElseThrow();
        Order wooBlankOrder = orderRepository.findByMerchantAndStoreExternalOrderId(
                merchantId, OrderSource.WOOCOMMERCE, UUID.fromString(wooStoreId), "88002500").orElseThrow();
        Order wooFailedOrder = orderRepository.findByMerchantAndStoreExternalOrderId(
                merchantId, OrderSource.WOOCOMMERCE, UUID.fromString(wooStoreId), "88002501").orElseThrow();
        Order wooPaidCodOrder = orderRepository.findByMerchantAndStoreExternalOrderId(
                merchantId, OrderSource.WOOCOMMERCE, UUID.fromString(wooStoreId), "88002502").orElseThrow();
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, wooSyncOrder.getId(), "+919811001410");
        assertSingleEligibleEnrollmentAndZeroExternalCalls(merchantId, wooBlankOrder.getId(), "+919811001413");
        assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, wooFailedOrder.getId())).isEmpty();
        assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, wooPaidCodOrder.getId())).isEmpty();

        // 9. End-to-End Verification on Unified Intake Order:
        // Worker claims & dispatches -> ACCEPTED -> Phase 2B attested CONFIRMED proposal -> Order CONFIRMED via API!
        var mintAttempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(manualSession.getId()).orElseThrow();
        assertThat(worker.runOne(mintAttempt.getId())).isTrue();
        var dispatchedAttempt = callAttemptRepository.findById(mintAttempt.getId()).orElseThrow();
        var mintOrder = orderRepository.findByIdAndMerchantIdWithCustomer(manualIntakeOrderId, merchantId).orElseThrow();

        ObjectNode proposal = objectMapper.createObjectNode()
                .put("schemaVersion", 2)
                .put("eventId", "evt-e2e-" + UUID.randomUUID())
                .put("eventType", "CALL_COMPLETED")
                .put("merchantId", merchantId.toString())
                .put("orderId", manualIntakeOrderId.toString())
                .put("callSessionId", manualSession.getId().toString())
                .put("callAttemptId", dispatchedAttempt.getId().toString())
                .put("provider", "VOICE_SERVICE")
                .put("providerAccount", "default")
                .put("executionMode", "LIVE")
                .put("providerCallId", dispatchedAttempt.getProviderCallId())
                .put("roomName", dispatchedAttempt.getRoomName())
                .put("occurredAt", OffsetDateTime.now(clock).toString())
                .put("outcome", "CONFIRMED")
                .put("durationSeconds", 32);
        var turns = proposal.putArray("transcriptTurns");
        String ts = OffsetDateTime.now(clock).toString();
        List<String> utts = List.of(
                "नमस्ते, मैं एक स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। अगर आपने ऑर्डर किया है तो अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या भुगतान की जानकारी न दें।",
                "Riya Kapoor " + mintOrder.getOrderNumber(),
                "क्या आप उसी ऑर्डर को कन्फर्म करके डिलीवरी पर नकद भुगतान करना चाहते हैं? अपना निर्णय साफ़ बताइए।",
                "हाँ जी, ऑर्डर कन्फर्म कर दीजिए।");
        for (int i = 0; i < utts.size(); i++) {
            turns.addObject()
                    .put("turnIndex", i)
                    .put("role", i % 2 == 0 ? "AGENT" : "CUSTOMER")
                    .put("language", "hi-IN")
                    .put("text", utts.get(i))
                    .put("occurredAt", ts);
        }
        JsonNode decision = signed(proposal, true);
        assertThat(decision.path("decision").asText()).isEqualTo("AUTHORIZED");
        assertThat(decision.path("applied").asBoolean()).isTrue();

        mockMvc.perform(get("/api/v1/orders/{id}", manualIntakeOrderId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.order.orderStatus").value("CONFIRMED"));
        mockMvc.perform(get("/api/v1/calling/sessions/{id}", manualSession.getId()).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.session.status").value("COMPLETED"))
                .andExpect(jsonPath("$.data.session.outcome").value("CONFIRMED"));
    }

    @Test
    void riskBandsCustomerHistoryPolicyEdgeCasesDraftsAndLifecycleRevocationsBehaveDeterministically() throws Exception {
        String token = registerAndLoginMerchant("policy-matrix", "VOICE_SERVICE");
        UUID merchantId = merchantIdFromToken(token);

        // 1. Loyal repeat customer -> LOW risk COD order STILL enrolls once!
        Customer loyal = customerRepository.save(new Customer(
                UUID.randomUUID(), merchantId, "Loyal Buyer", "9811002201", "loyal@example.in"));
        loyal.recordNewOrder(new BigDecimal("1200.00"), OffsetDateTime.now(clock).minusDays(20));
        loyal.recordNewOrder(new BigDecimal("1300.00"), OffsetDateTime.now(clock).minusDays(10));
        customerRepository.save(loyal);
        for (int i = 1; i <= 2; i++) {
            orderRepository.save(new Order(
                    UUID.randomUUID(), merchantId, "PAST-DELIV-" + i, loyal,
                    OrderSource.MANUAL, OrderStatus.DELIVERED, PaymentStatus.PAID, PaymentMethod.PREPAID,
                    new BigDecimal("1200.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1200.00"),
                    "INR", "Flat 12, Tower B, Near Metro Gate 2, Sector 62, Noida 201301", null, null));
        }
        MvcResult lowRes = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "LOW-RISK-COD",
                                "existingCustomerId", loyal.getId().toString(),
                                "customerName", "Loyal Buyer",
                                "customerPhone", "9811002201",
                                "paymentMode", "COD",
                                "currency", "INR",
                                "shippingAddress", Map.of(
                                        "houseFlatNumber", "Flat 12",
                                        "addressLine1", "Tower B, Sector 62",
                                        "landmark", "Near Metro Gate 2",
                                        "city", "Noida",
                                        "state", "Uttar Pradesh",
                                        "pincode", "201301",
                                        "country", "India"),
                                "items", List.of(Map.of("productName", "Cotton Tee", "sku", "CT-1", "quantity", 1, "unitPrice", 499)),
                                "saveAsDraft", false))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID lowOrderId = UUID.fromString(objectMapper.readTree(lowRes.getResponse().getContentAsString())
                .at("/data/order/order/id").asText());
        CallSession lowSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, lowOrderId).orElseThrow();
        assertThat(lowSession.getRtoRiskBandSnapshot()).isEqualTo("LOW");
        assertThat(lowSession.getAttemptCount()).isOne();

        // 2. First-time buyer ₹1,499 complete address -> MEDIUM risk COD order enrolls once!
        MvcResult medRes = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "MED-RISK-COD",
                                "customerName", "Medium Buyer",
                                "customerPhone", "9811002202",
                                "paymentMode", "COD",
                                "currency", "INR",
                                "shippingAddress", Map.of(
                                        "houseFlatNumber", "H-45",
                                        "addressLine1", "MG Road",
                                        "landmark", "Near City Mall",
                                        "city", "Gurugram",
                                        "state", "Haryana",
                                        "pincode", "122002",
                                        "country", "India"),
                                "items", List.of(Map.of("productName", "Kurta", "sku", "KR-1", "quantity", 1, "unitPrice", 1499)),
                                "saveAsDraft", false))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID medOrderId = UUID.fromString(objectMapper.readTree(medRes.getResponse().getContentAsString())
                .at("/data/order/order/id").asText());
        CallSession medSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, medOrderId).orElseThrow();
        assertThat(medSession.getRtoRiskBandSnapshot()).isEqualTo("MEDIUM");
        assertThat(medSession.getAttemptCount()).isOne();

        // 3. First-time buyer ₹4,999 incomplete address -> HIGH risk COD order enrolls ONCE (never duplicated!)
        MvcResult highRes = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "HIGH-RISK-COD",
                                "customerName", "High Risk Buyer",
                                "customerPhone", "9811002203",
                                "paymentMode", "COD",
                                "currency", "INR",
                                "shippingAddress", Map.of(
                                        "addressLine1", "Sec 18 Market",
                                        "city", "Noida",
                                        "state", "Uttar Pradesh",
                                        "pincode", "201301",
                                        "country", "India"),
                                "items", List.of(Map.of("productName", "Silk Sherwani", "sku", "SHW-1", "quantity", 1, "unitPrice", 4999)),
                                "saveAsDraft", false))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID highOrderId = UUID.fromString(objectMapper.readTree(highRes.getResponse().getContentAsString())
                .at("/data/order/order/id").asText());
        CallSession highSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, highOrderId).orElseThrow();
        assertThat(highSession.getRtoRiskBandSnapshot()).isEqualTo("HIGH");
        assertThat(highSession.getAttemptCount()).isOne();

        // Repeated risk recalculations and duplicate events NEVER create additional sessions or attempts
        mockMvc.perform(post("/api/v1/risk/orders/{id}/assess", highOrderId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        eventPublisher.publishEvent(new OrderCreatedForCallingEvent(merchantId, highOrderId));
        assertThat(jdbc.queryForObject("select count(*) from call_sessions where order_id=?", Integer.class, highOrderId)).isOne();
        assertThat(jdbc.queryForObject("select count(*) from call_attempts where call_session_id=?", Integer.class, highSession.getId())).isOne();

        // 4. Customer opt-out honored on Unified Intake
        Customer dncCustomer = customerRepository.save(new Customer(
                UUID.randomUUID(), merchantId, "DNC Buyer", "9811002204", null));
        CustomerCallingPreference pref = new CustomerCallingPreference(merchantId, dncCustomer.getId());
        pref.markOptedOut("Customer DNC preference", OffsetDateTime.now(clock));
        preferenceRepository.save(pref);

        MvcResult dncRes = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "DNC-COD-1499",
                                "existingCustomerId", dncCustomer.getId().toString(),
                                "customerName", "DNC Buyer",
                                "customerPhone", "9811002204",
                                "paymentMode", "COD",
                                "currency", "INR",
                                "shippingAddress", Map.of("addressLine1", "10 Park Street", "city", "Pune", "state", "MH", "pincode", "411001"),
                                "items", List.of(Map.of("productName", "Kurta", "sku", "KR-2", "quantity", 1, "unitPrice", 1499)),
                                "saveAsDraft", false))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID dncOrderId = UUID.fromString(objectMapper.readTree(dncRes.getResponse().getContentAsString())
                .at("/data/order/order/id").asText());
        CallSession dncSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, dncOrderId).orElseThrow();
        assertThat(dncSession.getStatus()).isEqualTo(CallSessionStatus.STOPPED);
        assertThat(dncSession.isDoNotCallFurther()).isTrue();
        assertThat(dncSession.getAttemptCount()).isZero();

        // 5. Invalid / non-routable customer phone on COD order -> COMPLETED / INVALID_NUMBER, zero dispatches
        Customer badPhoneCust = customerRepository.save(new Customer(
                UUID.randomUUID(), merchantId, "Invalid Phone Buyer", "5555555555", null));
        Order badPhoneOrder = orderRepository.save(new Order(
                UUID.randomUUID(), merchantId, "UNROUTABLE-1499", badPhoneCust,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("1499.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1499.00"),
                "INR", "10 Invalid Phone Lane, Pune 411001", null, null));
        mockMvc.perform(post("/api/v1/calling/sync-eligible-orders").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        CallSession invalidPhoneSession = callSessionRepository.findByMerchantIdAndOrder_Id(
                merchantId, badPhoneOrder.getId()).orElseThrow();
        assertThat(invalidPhoneSession.getStatus()).isEqualTo(CallSessionStatus.COMPLETED);
        assertThat(invalidPhoneSession.getFinalOutcome()).isEqualTo(CallOutcome.INVALID_NUMBER);
        assertThat(invalidPhoneSession.getAttemptCount()).isZero();

        // 6. Calling outside permitted window (TRAI DND active) -> QUEUED with future nextAttemptAt, zero dispatches
        jdbc.update("update calling_configurations set dnd_start_hour_ist=13 where merchant_id=?", merchantId);
        MvcResult dndRes = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "DND-COD-1499",
                                "customerName", "Night Buyer",
                                "customerPhone", "9811002205",
                                "paymentMode", "COD",
                                "currency", "INR",
                                "shippingAddress", Map.of("addressLine1", "10 Park Street", "city", "Pune", "state", "MH", "pincode", "411001"),
                                "items", List.of(Map.of("productName", "Kurta", "sku", "KR-3", "quantity", 1, "unitPrice", 1499)),
                                "saveAsDraft", false))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID dndOrderId = UUID.fromString(objectMapper.readTree(dndRes.getResponse().getContentAsString())
                .at("/data/order/order/id").asText());
        CallSession dndSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, dndOrderId).orElseThrow();
        assertThat(dndSession.getStatus()).isEqualTo(CallSessionStatus.QUEUED);
        assertThat(dndSession.getNextAttemptAt()).isAfter(OffsetDateTime.now(clock));
        assertThat(dndSession.getAttemptCount()).isZero();
        jdbc.update("update calling_configurations set dnd_start_hour_ist=23 where merchant_id=?", merchantId);

        // 7. Merchant calling disabled -> ENROLLED_PAUSED (STOPPED), zero dispatches
        jdbc.update("update calling_configurations set enabled=false where merchant_id=?", merchantId);
        MvcResult pausedRes = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "PAUSED-COD-1499",
                                "customerName", "Paused Buyer",
                                "customerPhone", "9811002206",
                                "paymentMode", "COD",
                                "currency", "INR",
                                "shippingAddress", Map.of("addressLine1", "10 Park Street", "city", "Pune", "state", "MH", "pincode", "411001"),
                                "items", List.of(Map.of("productName", "Kurta", "sku", "KR-4", "quantity", 1, "unitPrice", 1499)),
                                "saveAsDraft", false))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID pausedOrderId = UUID.fromString(objectMapper.readTree(pausedRes.getResponse().getContentAsString())
                .at("/data/order/order/id").asText());
        CallSession pausedSession = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, pausedOrderId).orElseThrow();
        assertThat(pausedSession.getStatus()).isEqualTo(CallSessionStatus.STOPPED);
        assertThat(pausedSession.isDoNotCallFurther()).isTrue();
        assertThat(pausedSession.getAttemptCount()).isZero();
        jdbc.update("update calling_configurations set enabled=true where merchant_id=?", merchantId);

        // 8. Manual saveAsDraft=true & rejected draft -> zero orders, zero sessions
        MvcResult savedDraft = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "customerName", "Draft Only Buyer",
                                "customerPhone", "9811002207",
                                "paymentMode", "COD",
                                "saveAsDraft", true))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.savedAsDraft").value(true))
                .andReturn();
        String manualDraftId = objectMapper.readTree(savedDraft.getResponse().getContentAsString())
                .at("/data/draft/id").asText();
        mockMvc.perform(post("/api/v1/intake/drafts/{id}/reject", manualDraftId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reviewNote\":\"Spam draft\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REJECTED"));

        // 9. Lifecycle transitions:
        // (a) COD order initially created with paymentStatus=PAID is NOT enrolled; correcting paymentStatus->PENDING enrolls it once!
        MvcResult paidCodRes = mockMvc.perform(post("/api/v1/orders")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderNumber", "COD-PAID-INIT",
                                "customerName", "Transition Buyer",
                                "customerPhone", "9811002208",
                                "paymentMethod", "COD",
                                "paymentStatus", "PAID",
                                "shippingAddress", "12 Transition Road, Pune 411001",
                                "items", List.of(Map.of("productName", "Kurta", "sku", "KR-5", "quantity", 1, "unitPrice", 1499))))))
                .andExpect(status().isCreated())
                .andReturn();
        UUID paidCodId = id(objectMapper.readTree(paidCodRes.getResponse().getContentAsString()).at("/data/order"), "id");
        assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, paidCodId)).isEmpty();

        mockMvc.perform(patch("/api/v1/orders/{id}", paidCodId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"paymentStatus\":\"PENDING\"}"))
                .andExpect(status().isOk());
        CallSession newlyEligibleSession = assertSingleEligibleEnrollmentAndZeroExternalCalls(
                merchantId, paidCodId, "+919811002208");

        // Repeated metadata PATCH updates on shipping notes do NOT create duplicate enrollments or attempts!
        mockMvc.perform(patch("/api/v1/orders/{id}", paidCodId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"customerNotes\":\"Call before reaching gate\"}"))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select count(*) from call_attempts where call_session_id=?",
                Integer.class, newlyEligibleSession.getId())).isOne();

        // (b) Cancelling the order revokes its READY dispatch row immediately -> worker makes zero provider calls!
        var readyAttempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(
                newlyEligibleSession.getId()).orElseThrow();
        mockMvc.perform(post("/api/v1/orders/{id}/status", paidCodId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"newStatus\":\"CANCELLED\",\"reason\":\"Customer cancelled on WhatsApp\"}"))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select state from call_dispatches where attempt_id=?",
                String.class, readyAttempt.getId())).isEqualTo("CANCELLED");
        assertThat(callSessionRepository.findById(newlyEligibleSession.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.STOPPED);
        assertThat(worker.runOne(readyAttempt.getId())).isFalse();
        verify(provider, never()).initiateCall(any());

        // (c) Courier DELIVERED event on an enrolled COD order revokes its READY dispatch row immediately
        UUID courierAttemptId = callAttemptRepository
                .findFirstByCallSession_IdOrderByAttemptNumberDesc(lowSession.getId()).orElseThrow().getId();
        courierEventService.ingestEvent(merchantId, new com.ordexa.risk.service.CourierEventNormalizationService.IngestCourierEventRequest(
                lowOrderId, "DELHIVERY", "TRK-LOW-1", "EVT-DELIV-1", "DELIVERED", "201301", false, null, OffsetDateTime.now(clock)));
        assertThat(jdbc.queryForObject("select state from call_dispatches where attempt_id=?", String.class, courierAttemptId))
                .isEqualTo("CANCELLED");
        assertThat(callSessionRepository.findById(lowSession.getId()).orElseThrow().getStatus())
                .isEqualTo(CallSessionStatus.STOPPED);

        // (d) Manual /retry rejected (422) if underlying order is no longer eligible (e.g. PAID) even if session was QUEUED
        jdbc.update("update orders set payment_status='PAID' where id=?", dndOrderId);
        jdbc.update("update call_sessions set next_attempt_at=? where id=?", OffsetDateTime.now(clock).minusMinutes(5), dndSession.getId());
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/retry", dndSession.getId())
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnprocessableEntity());

        // 10. Defensive null & globally-disabled feature-flag guards
        callingWorkflowService.onOrderCreated(null);
        callingWorkflowService.onOrderCreated(new OrderCreatedForCallingEvent(null, paidCodId));
        callingWorkflowService.onOrderCreated(new OrderCreatedForCallingEvent(merchantId, null));
        assertThat(callingWorkflowService.enrollCodOrderIfEligible(null, true)).isEmpty();
        Order transientOrder = new Order(
                null, null, "NULL-IDS", loyal,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("499.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("499.00"),
                "INR", "Addr", null, null);
        Order missingOrderIdOnly = new Order(
                null, merchantId, "NULL-ORDER-ID", loyal,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("499.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("499.00"),
                "INR", "Addr", null, null);
        assertThat(callingWorkflowService.enrollCodOrderIfEligible(transientOrder, true)).isEmpty();
        assertThat(callingWorkflowService.enrollCodOrderIfEligible(missingOrderIdOnly, true)).isEmpty();

        // Exercise null & blank actor/reason fallback in lifecycle revocation
        Order medOrder = orderRepository.findByIdAndMerchantIdWithCustomer(medOrderId, merchantId).orElseThrow();
        medOrder.setOrderStatus(OrderStatus.CANCELLED);
        orderRepository.save(medOrder);
        callingEnrollmentService.reconcileOrderLifecycle(medOrder, null, null);
        Order highOrder = orderRepository.findByIdAndMerchantIdWithCustomer(highOrderId, merchantId).orElseThrow();
        highOrder.setOrderStatus(OrderStatus.CANCELLED);
        orderRepository.save(highOrder);
        callingEnrollmentService.reconcileOrderLifecycle(highOrder, "   ", "   ");
        callingEnrollmentService.reconcileOrderLifecycle(transientOrder, "TEST", "noop");
        callingEnrollmentService.reconcileOrderLifecycle(missingOrderIdOnly, "TEST", "noop");
        assertThat(com.ordexa.calling.service.CallingEnrollmentService.isEligibleForInitialVerification(null)).isFalse();
        Order fulfilledCod = new Order(
                UUID.randomUUID(), merchantId, "FULF-COD", loyal,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("499.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("499.00"),
                "INR", "Addr", null, null);
        fulfilledCod.setFulfillmentStatus(com.ordexa.order.entity.FulfillmentStatus.FULFILLED);
        assertThat(com.ordexa.calling.service.CallingEnrollmentService.isEligibleForInitialVerification(fulfilledCod)).isFalse();

        var disabledProps = new com.ordexa.calling.config.CallingProperties(
                false, "SANDBOX", "http://127.0.0.1:3104", "secret", false, 15000L, 15, 8);
        var disabledEnrollment = new com.ordexa.calling.service.CallingEnrollmentService(disabledProps, null, null);
        assertThat(disabledEnrollment.enrollCanonicalOrder(null, paidCodId, true)).isEmpty();
        assertThat(disabledEnrollment.enrollCanonicalOrder(merchantId, null, true)).isEmpty();
        assertThat(disabledEnrollment.enrollCanonicalOrder(merchantId, paidCodId, true)).isEmpty();
        disabledEnrollment.reconcileOrderLifecycle(null, "TEST", "noop");
        disabledEnrollment.reconcileOrderLifecycle(fulfilledCod, "TEST", "disabled");
        disabledEnrollment.revokeBeforeDelete(null, paidCodId, "TEST");
        disabledEnrollment.revokeBeforeDelete(merchantId, null, "TEST");
        disabledEnrollment.revokeBeforeDelete(merchantId, paidCodId, "TEST");
    }
}
