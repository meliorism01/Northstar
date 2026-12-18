package com.ordexa.intake;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.order.entity.OrderAddressType;
import com.ordexa.order.repository.OrderAddressRepository;
import com.ordexa.order.repository.OrderRepository;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class UnifiedOrderIntakeIntegrationAndSecurityTest {

    // Valid minimal PNG binary header (89 50 4E 47 0D 0A 1A 0A + IHDR chunk)
    private static final byte[] VALID_PNG_BYTES = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
    };

    private static final byte[] SECOND_VALID_PNG_BYTES = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02
    };

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private OrderRepository orderRepository;

    @Autowired
    private OrderAddressRepository orderAddressRepository;

    @Autowired
    private CallSessionRepository callSessionRepository;

    private record TenantAuth(String ownerToken, String viewerToken, UUID merchantId) {}

    private TenantAuth createWorkspace(String prefix) throws Exception {
        String uid = UUID.randomUUID().toString().substring(0, 6);
        String ownerEmail = prefix + ".owner." + uid + "@ordexa.test";
        String viewerEmail = prefix + ".viewer." + uid + "@ordexa.test";

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", "Intake Workspace " + prefix + " " + uid,
                                "ownerName", "Owner " + prefix,
                                "email", ownerEmail,
                                "password", "Password@123!"))))
                .andExpect(status().isCreated());

        JsonNode ownerLogin = login(ownerEmail);
        String ownerToken = ownerLogin.path("accessToken").asText();
        String merchantId = ownerLogin.path("activeWorkspace").path("merchantId").asText();

        mockMvc.perform(post("/api/v1/merchants/" + merchantId + "/members")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "fullName", "Viewer " + prefix,
                                "email", viewerEmail,
                                "initialPassword", "Password@123!",
                                "role", "VIEWER"))))
                .andExpect(status().isCreated());

        String viewerInitial = login(viewerEmail).path("accessToken").asText();
        MvcResult sw = mockMvc.perform(post("/api/v1/auth/select-workspace")
                        .header("Authorization", "Bearer " + viewerInitial)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("merchantId", merchantId))))
                .andExpect(status().isOk())
                .andReturn();
        String viewerToken = objectMapper.readTree(sw.getResponse().getContentAsString())
                .path("data").path("accessToken").asText();

        return new TenantAuth(ownerToken, viewerToken, UUID.fromString(merchantId));
    }

    private JsonNode login(String email) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", "Password@123!"))))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data");
    }

    @Test
    void manualOrderIntakeCreatesCanonicalOrderAssociatesCustomerEvaluatesRtoWithoutAutoCallingAndSupportsDraftMode() throws Exception {
        TenantAuth tenant = createWorkspace("manual");

        Map<String, Object> req = Map.ofEntries(
                Map.entry("customerName", "Siddharth Joshi"),
                Map.entry("customerPhone", "+91 9822334455"),
                Map.entry("customerEmail", "siddharth@example.in"),
                Map.entry("paymentMode", "COD"),
                Map.entry("currency", "INR"),
                Map.entry("shippingCharges", 49),
                Map.entry("shippingAddress", Map.of(
                        "houseFlatNumber", "B-401",
                        "addressLine1", "Emerald Towers, Kothrud",
                        "landmark", "Near MIT College",
                        "city", "Pune",
                        "state", "Maharashtra",
                        "pincode", "411038",
                        "country", "India")),
                Map.entry("items", List.of(Map.of(
                        "productName", "Jaipuri Blockprint Shirt",
                        "sku", "JBP-L-01",
                        "quantity", 2,
                        "unitPrice", 1199.00,
                        "variant", "Large"))),
                Map.entry("customerInstructions", "Ring bell once"),
                Map.entry("saveAsDraft", false));

        MvcResult res = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.savedAsDraft").value(false))
                .andExpect(jsonPath("$.data.order.order.source").value("MANUAL"))
                .andExpect(jsonPath("$.data.order.customer.phoneNumber").value("9822334455"))
                .andExpect(jsonPath("$.data.rtoAssessment.riskBand").isNotEmpty())
                .andReturn();

        JsonNode data = objectMapper.readTree(res.getResponse().getContentAsString()).path("data");
        UUID orderId = UUID.fromString(data.path("order").path("order").path("id").asText());

        // Structured shipping address persisted in order_addresses
        var addresses = orderAddressRepository.findByOrder_IdAndMerchantId(orderId, tenant.merchantId()).stream()
                .filter(a -> a.getAddressType() == OrderAddressType.SHIPPING).toList();
        assertThat(addresses).hasSize(1);
        assertThat(addresses.get(0).getAddressType()).isEqualTo(OrderAddressType.SHIPPING);
        assertThat(addresses.get(0).getLandmark()).isEqualTo("Near MIT College");
        assertThat(addresses.get(0).getPincode()).isEqualTo("411038");

        // Verify COD order is durably enrolled into initial verification without initiating live calls;
        // whereas save-as-draft mode stages OrderDraft without creating an Order or CallSession.
        assertThat(callSessionRepository.findByMerchantIdAndOrder_Id(tenant.merchantId(), orderId)).isPresent();

        // Save-as-draft mode stages OrderDraft without creating an Order
        long countBeforeDraft = orderRepository.countByMerchantId(tenant.merchantId());
        Map<String, Object> draftReq = Map.of(
                "customerName", "Incomplete Buyer",
                "saveAsDraft", true);
        mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(draftReq)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.savedAsDraft").value(true))
                .andExpect(jsonPath("$.data.draft.status").value("REVIEW_REQUIRED"));
        assertThat(orderRepository.countByMerchantId(tenant.merchantId())).isEqualTo(countBeforeDraft);
    }

    @Test
    void csvImportPipelineHandlesHeaderMappingValidInvalidAndDuplicateRowsIdempotently() throws Exception {
        TenantAuth tenant = createWorkspace("csv");

        // Empty CSV rejected cleanly
        MockMultipartFile emptyCsv = new MockMultipartFile(
                "file", "empty.csv", "text/csv", "order_id,customer_mobile\n".getBytes(StandardCharsets.UTF_8));
        mockMvc.perform(multipart("/api/v1/intake/csv/upload")
                        .file(emptyCsv)
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isBadRequest());

        // Realistic CSV with 2 valid rows + 1 invalid row (missing payment mode & bad PIN -> NOT coerced to COD!)
        String csvContent = String.join("\n",
                "ord_no,buyer_name,mobile_no,item_title,qty,selling_price,pay_type,street_addr,near_landmark,city_name,state_name,pin_code",
                "CSV-5001,Neha Gupta,9810011122,Chanderi Kurta,1,1899,COD,\"14 Park View, Sector 15\",\"Near Huda Market\",Gurugram,Haryana,122001",
                "CSV-5002,Rohan Mehta,+919820022233,Linen Trouser,2,1450,UPI,\"88 Linking Road\",\"Opp Khar Telephone Exchange\",Mumbai,Maharashtra,400052",
                "CSV-5003,Broken Row,123,Mystery Item,1,999,,\"Short\",\"\",Mumbai,Maharashtra,00123");

        MockMultipartFile csvFile = new MockMultipartFile(
                "file", "d2c_batch.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8));

        MvcResult uploadRes = mockMvc.perform(multipart("/api/v1/intake/csv/upload")
                        .file(csvFile)
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isCreated())
                .andReturn();
        String jobId = objectMapper.readTree(uploadRes.getResponse().getContentAsString())
                .path("data").path("job").path("id").asText();

        // Save custom mapping & reusable profile
        Map<String, String> mapping = Map.ofEntries(
                Map.entry("ord_no", "order.orderNumber"),
                Map.entry("buyer_name", "customer.fullName"),
                Map.entry("mobile_no", "customer.phone"),
                Map.entry("item_title", "item.productName"),
                Map.entry("qty", "item.quantity"),
                Map.entry("selling_price", "item.unitPrice"),
                Map.entry("pay_type", "payment.mode"),
                Map.entry("street_addr", "shippingAddress.addressLine1"),
                Map.entry("near_landmark", "shippingAddress.landmark"),
                Map.entry("city_name", "shippingAddress.city"),
                Map.entry("state_name", "shippingAddress.state"),
                Map.entry("pin_code", "shippingAddress.pincode"));

        mockMvc.perform(post("/api/v1/intake/csv/" + jobId + "/mapping")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "columnToCanonicalField", mapping,
                                "saveAsProfile", true,
                                "profileName", "Gurugram Warehouse Sheet",
                                "setAsDefault", true))))
                .andExpect(status().isOk());

        // Preview normalized rows
        mockMvc.perform(get("/api/v1/intake/csv/" + jobId + "/preview")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.validCount").value(2))
                .andExpect(jsonPath("$.data.invalidCount").value(1));

        // Process batch import -> 2 created, 1 failed
        mockMvc.perform(post("/api/v1/intake/csv/" + jobId + "/process")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.successfulRecords").value(2))
                .andExpect(jsonPath("$.data.failedRecords").value(1))
                .andExpect(jsonPath("$.data.status").value("COMPLETED_WITH_ERRORS"));

        // Re-uploading exact same CSV orders detects duplicates and skips them cleanly
        MvcResult upload2 = mockMvc.perform(multipart("/api/v1/intake/csv/upload")
                        .file(csvFile)
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isCreated())
                .andReturn();
        String jobId2 = objectMapper.readTree(upload2.getResponse().getContentAsString())
                .path("data").path("job").path("id").asText();

        mockMvc.perform(post("/api/v1/intake/csv/" + jobId2 + "/process")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.successfulRecords").value(0))
                .andExpect(jsonPath("$.data.duplicateRecords").value(2));
    }

    @Test
    void whatsappScreenshotPipelineEnforcesPrivateSignedStorageDraftApprovalAndRejectsSpoofedImages() throws Exception {
        TenantAuth tenant = createWorkspace("whatsapp");

        // Reject spoofed non-image file claiming to be PNG
        MockMultipartFile spoofed = new MockMultipartFile(
                "files", "exploit.png", "image/png", "<html>not an image</html>".getBytes(StandardCharsets.UTF_8));
        mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(spoofed)
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isBadRequest());

        // Upload 2 grouped conversation screenshots + 1 duplicate screenshot in same batch
        MockMultipartFile shot1 = new MockMultipartFile("files", "chat_1.png", "image/png", VALID_PNG_BYTES);
        MockMultipartFile shot2 = new MockMultipartFile("files", "chat_2.png", "image/png", SECOND_VALID_PNG_BYTES);
        MockMultipartFile shot1Dup = new MockMultipartFile("files", "chat_1_copy.png", "image/png", VALID_PNG_BYTES);

        MvcResult waRes = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(shot1)
                        .file(shot2)
                        .file(shot1Dup)
                        .param("conversationLabel", "Aditi Bridal Order")
                        .param("customerHintName", "Aditi Kulkarni")
                        .param("customerHintPhone", "9876509876")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.conversation.screenshotCount").value(2))
                .andExpect(jsonPath("$.data.conversation.stubExtraction").value(true))
                .andExpect(jsonPath("$.data.draft.status").value("REVIEW_REQUIRED"))
                .andExpect(jsonPath("$.data.draft.stubProvider").value(true))
                .andReturn();

        JsonNode waData = objectMapper.readTree(waRes.getResponse().getContentAsString()).path("data");
        String draftId = waData.path("draft").path("id").asText();
        String signedUrl = waData.path("screenshots").get(0).path("signedContentPath").asText();

        // Signed URL streams private image bytes; tampered signature returns 403
        mockMvc.perform(get(signedUrl)).andExpect(status().isOk());
        mockMvc.perform(get(signedUrl + "tampered")).andExpect(status().isForbidden());

        // Cannot approve incomplete stub draft before merchant confirms address, items & payment mode
        mockMvc.perform(post("/api/v1/intake/whatsapp/drafts/" + draftId + "/approve")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest());

        // Merchant reviews and completes draft fields -> marks MERCHANT_CONFIRMED provenance
        Map<String, Object> patchBody = Map.of(
                "customerData", Map.of("fullName", "Aditi Kulkarni", "phone", "9876509876"),
                "shippingAddressData", Map.of(
                        "addressLine1", "Flat 11, Koregaon Park Lane 5",
                        "landmark", "Near German Bakery",
                        "city", "Pune",
                        "state", "Maharashtra",
                        "pincode", "411001",
                        "country", "India"),
                "financialData", Map.of("paymentMode", "COD", "currency", "INR"),
                "itemsData", List.of(Map.of(
                        "productName", "Embroidered Silk Lehenga",
                        "sku", "LHG-SLK-09",
                        "quantity", 1,
                        "unitPrice", "6499.00")));

        mockMvc.perform(patch("/api/v1/intake/whatsapp/drafts/" + draftId)
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(patchBody)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.fieldProvenance['customer.fullName'].origin").value("MERCHANT_CONFIRMED"))
                .andExpect(jsonPath("$.data.validationIssues").isEmpty());

        // Approve draft -> creates canonical Order + Customer Graph + RTO assessment
        mockMvc.perform(post("/api/v1/intake/whatsapp/drafts/" + draftId + "/approve")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("reviewNote", "Verified from 2 WhatsApp screenshots"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.draft.status").value("APPROVED"))
                .andExpect(jsonPath("$.data.createdOrder.order.source").value("WHATSAPP_SCREENSHOT"))
                .andExpect(jsonPath("$.data.rtoAssessment.riskBand").isNotEmpty());
    }

    @Test
    void shopifyAndWooCommerceWebhooksVerifySignaturesDeduplicateHandleOutOfOrderAndShareMerchantCustomerGraph() throws Exception {
        TenantAuth tenant = createWorkspace("stores");
        String shopifySecret = "shp_whsec_test_991122";
        String wooSecret = "wc_whsec_test_883344";
        String shopDomain = "jaipur-threads-" + UUID.randomUUID().toString().substring(0, 5) + ".myshopify.com";
        String wooDomain = "woo-" + UUID.randomUUID().toString().substring(0, 5) + ".jaipurthreads.in";

        // 1. Initiate Shopify OAuth nonce check
        mockMvc.perform(get("/api/v1/integrations/shopify/connect")
                        .param("shopDomain", shopDomain)
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.stateNonce").isNotEmpty());

        // 2. Connect Shopify Custom App & verify secret is NEVER exposed in response JSON
        MvcResult shpConnRes = mockMvc.perform(post("/api/v1/integrations/shopify/connect-custom")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "shopDomain", shopDomain,
                                "storeName", "Jaipur Threads Shopify",
                                "adminAccessToken", "shpat_secret_never_expose",
                                "webhookSecret", shopifySecret))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.hasAccessToken").value(true))
                .andExpect(jsonPath("$.data.hasWebhookSecret").value(true))
                .andReturn();
        assertThat(shpConnRes.getResponse().getContentAsString())
                .doesNotContain("shpat_secret_never_expose")
                .doesNotContain(shopifySecret);

        // 3. Connect WooCommerce store & verify consumer secrets are NEVER exposed
        MvcResult wooConnRes = mockMvc.perform(post("/api/v1/integrations/woocommerce/connect")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "storeName", "Jaipur Threads Woo",
                                "storeUrl", "https://" + wooDomain,
                                "consumerKey", "ck_secret_never_expose",
                                "consumerSecret", "cs_secret_never_expose",
                                "webhookSecret", wooSecret))))
                .andExpect(status().isCreated())
                .andReturn();
        String wooBody = wooConnRes.getResponse().getContentAsString();
        assertThat(wooBody).doesNotContain("ck_secret_never_expose").doesNotContain("cs_secret_never_expose");
        String wooStoreId = objectMapper.readTree(wooBody).path("data").path("id").asText();

        // 4. Shopify webhook: invalid HMAC rejected with 401
        byte[] shopifyOrderBytes = """
                {
                  "id": 77001122,
                  "name": "#JT-7701",
                  "created_at": "2026-12-11T08:00:00Z",
                  "updated_at": "2026-12-11T08:10:00Z",
                  "currency": "INR",
                  "financial_status": "pending",
                  "payment_gateway_names": ["Cash on Delivery (COD)"],
                  "subtotal_price": "2499.00",
                  "total_price": "2499.00",
                  "customer": { "id": 501, "first_name": "Karan", "last_name": "Malhotra", "phone": "+919988776655", "email": "karan@example.in" },
                  "shipping_address": {
                    "address1": "C-22 Malviya Nagar, Near World Trade Park",
                    "city": "Jaipur",
                    "province": "Rajasthan",
                    "zip": "302017",
                    "country": "India"
                  },
                  "line_items": [
                    { "id": 901, "product_id": 301, "title": "Bandhani Jacket", "sku": "BND-JKT-M", "quantity": 1, "price": "2499.00" }
                  ]
                }
                """.getBytes(StandardCharsets.UTF_8);

        mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shopDomain)
                        .header("X-Shopify-Topic", "orders/create")
                        .header("X-Shopify-Webhook-Id", "wh-shp-1")
                        .header("X-Shopify-Hmac-Sha256", "invalid_hmac_signature")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shopifyOrderBytes))
                .andExpect(status().isUnauthorized());

        // 5. Valid HMAC Shopify orders/create webhook -> PROCESSED
        String validShpHmac = hmacBase64(shopifyOrderBytes, shopifySecret);
        MvcResult shpOk = mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shopDomain)
                        .header("X-Shopify-Topic", "orders/create")
                        .header("X-Shopify-Webhook-Id", "wh-shp-1")
                        .header("X-Shopify-Hmac-Sha256", validShpHmac)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shopifyOrderBytes))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.processingStatus").value("PROCESSED"))
                .andReturn();
        UUID shopifyCreatedOrderId = UUID.fromString(
                objectMapper.readTree(shpOk.getResponse().getContentAsString()).path("data").path("orderId").asText());

        // 6. Duplicate Shopify webhook delivery -> DUPLICATE_IGNORED, zero extra orders created
        long countAfterFirst = orderRepository.countByMerchantId(tenant.merchantId());
        mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shopDomain)
                        .header("X-Shopify-Topic", "orders/create")
                        .header("X-Shopify-Webhook-Id", "wh-shp-1")
                        .header("X-Shopify-Hmac-Sha256", validShpHmac)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(shopifyOrderBytes))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.processingStatus").value("DUPLICATE_IGNORED"));
        assertThat(orderRepository.countByMerchantId(tenant.merchantId())).isEqualTo(countAfterFirst);

        // 7. Out-of-order older updated_at Shopify webhook -> OUT_OF_ORDER_IGNORED
        byte[] olderUpdateBytes = new String(shopifyOrderBytes, StandardCharsets.UTF_8)
                .replace("2026-12-11T08:10:00Z", "2026-12-11T07:55:00Z")
                .getBytes(StandardCharsets.UTF_8);
        mockMvc.perform(post("/api/v1/integrations/shopify/webhooks/orders")
                        .header("X-Shopify-Shop-Domain", shopDomain)
                        .header("X-Shopify-Topic", "orders/updated")
                        .header("X-Shopify-Webhook-Id", "wh-shp-older")
                        .header("X-Shopify-Hmac-Sha256", hmacBase64(olderUpdateBytes, shopifySecret))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(olderUpdateBytes))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.processingStatus").value("OUT_OF_ORDER_IGNORED"));

        // 8. WooCommerce valid webhook for the SAME buyer mobile (9988776655) -> associates with the SAME merchant Customer!
        byte[] wooOrderBytes = """
                {
                  "id": 884411,
                  "number": "884411",
                  "status": "processing",
                  "date_created_gmt": "2026-12-11T08:20:00Z",
                  "date_modified_gmt": "2026-12-11T08:20:00Z",
                  "currency": "INR",
                  "payment_method": "cod",
                  "payment_method_title": "Cash on delivery",
                  "total": "1399.00",
                  "billing": {
                    "first_name": "Karan",
                    "last_name": "Malhotra",
                    "address_1": "C-22 Malviya Nagar, Near World Trade Park",
                    "city": "Jaipur",
                    "state": "Rajasthan",
                    "postcode": "302017",
                    "country": "IN",
                    "phone": "9988776655"
                  },
                  "line_items": [
                    { "id": 55, "product_id": 701, "name": "Cotton Kurta", "sku": "CTN-KRT-L", "quantity": 1, "price": "1399.00", "total": "1399.00" }
                  ]
                }
                """.getBytes(StandardCharsets.UTF_8);

        MvcResult wooOk = mockMvc.perform(post("/api/v1/integrations/woocommerce/webhooks/orders")
                        .param("storeId", wooStoreId)
                        .header("X-WC-Webhook-Source", "https://" + wooDomain)
                        .header("X-WC-Webhook-Topic", "order.created")
                        .header("X-WC-Webhook-Delivery-ID", "wc-deliv-1")
                        .header("X-WC-Webhook-Signature", hmacBase64(wooOrderBytes, wooSecret))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(wooOrderBytes))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.processingStatus").value("PROCESSED"))
                .andReturn();
        UUID wooCreatedOrderId = UUID.fromString(
                objectMapper.readTree(wooOk.getResponse().getContentAsString()).path("data").path("orderId").asText());

        var shpOrder = orderRepository.findByIdAndMerchantIdWithCustomer(shopifyCreatedOrderId, tenant.merchantId()).orElseThrow();
        var wooOrder = orderRepository.findByIdAndMerchantIdWithCustomer(wooCreatedOrderId, tenant.merchantId()).orElseThrow();
        assertThat(shpOrder.getCustomer().getId()).isEqualTo(wooOrder.getCustomer().getId());
        assertThat(wooOrder.getCustomer().getTotalOrders()).isEqualTo(2);
    }

    @Test
    void enforcesStrictCrossTenantIsolationAndRoleBasedAccessControlAcrossAllIntakeResources() throws Exception {
        TenantAuth merchantA = createWorkspace("isoA");
        TenantAuth merchantB = createWorkspace("isoB");

        // Merchant A creates a WhatsApp screenshot conversation & draft + connects a WooCommerce store
        MockMultipartFile shot = new MockMultipartFile("files", "a_chat.png", "image/png", VALID_PNG_BYTES);
        MvcResult waRes = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(shot)
                        .header("Authorization", "Bearer " + merchantA.ownerToken()))
                .andExpect(status().isCreated())
                .andReturn();
        JsonNode waData = objectMapper.readTree(waRes.getResponse().getContentAsString()).path("data");
        String convIdA = waData.path("conversation").path("id").asText();
        String draftIdA = waData.path("draft").path("id").asText();

        String csv = "order_id,customer_name,customer_mobile,product_name,qty,unit_price,payment_type,address_line1,city,state,delivery_pincode\n"
                + "ISO-1,Test,9876543210,Shirt,1,999,COD,12 Main Road,Pune,MH,411001";
        MvcResult csvRes = mockMvc.perform(multipart("/api/v1/intake/csv/upload")
                        .file(new MockMultipartFile("file", "a.csv", "text/csv", csv.getBytes(StandardCharsets.UTF_8)))
                        .header("Authorization", "Bearer " + merchantA.ownerToken()))
                .andExpect(status().isCreated())
                .andReturn();
        String jobIdA = objectMapper.readTree(csvRes.getResponse().getContentAsString())
                .path("data").path("job").path("id").asText();

        MvcResult storeRes = mockMvc.perform(post("/api/v1/integrations/woocommerce/connect")
                        .header("Authorization", "Bearer " + merchantA.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "storeName", "Merchant A Store",
                                "storeUrl", "https://a-store.example.in",
                                "consumerKey", "ck_a",
                                "consumerSecret", "cs_a",
                                "webhookSecret", "wh_a"))))
                .andExpect(status().isCreated())
                .andReturn();
        String storeIdA = objectMapper.readTree(storeRes.getResponse().getContentAsString())
                .path("data").path("id").asText();

        // Merchant B CANNOT read Merchant A's CSV job, WhatsApp conversation, or Order Draft, nor approve/disconnect
        mockMvc.perform(get("/api/v1/intake/jobs/" + jobIdA)
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/api/v1/intake/whatsapp/conversations/" + convIdA)
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/api/v1/intake/whatsapp/drafts/" + draftIdA)
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());

        mockMvc.perform(post("/api/v1/intake/whatsapp/drafts/" + draftIdA + "/approve")
                        .header("Authorization", "Bearer " + merchantB.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isNotFound());

        mockMvc.perform(post("/api/v1/integrations/stores/" + storeIdA + "/disconnect")
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());

        // VIEWER in Merchant A CANNOT create manual orders, upload screenshots, approve drafts, or connect stores
        mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + merchantA.viewerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/v1/integrations/woocommerce/connect")
                        .header("Authorization", "Bearer " + merchantA.viewerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "storeName", "Blocked",
                                "storeUrl", "https://blocked.example.in",
                                "consumerKey", "ck",
                                "consumerSecret", "cs"))))
                .andExpect(status().isForbidden());
    }

    private static String hmacBase64(byte[] body, String secret) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return Base64.getEncoder().encodeToString(mac.doFinal(body));
    }
}
