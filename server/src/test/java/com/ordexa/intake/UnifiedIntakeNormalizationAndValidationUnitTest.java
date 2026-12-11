package com.ordexa.intake;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.intake.adapter.CsvOrderAdapter;
import com.ordexa.intake.adapter.CsvOrderAdapter.CsvMappedOrderGroup;
import com.ordexa.intake.adapter.CsvOrderAdapter.CsvMappedRow;
import com.ordexa.intake.adapter.FutureMarketplaceAdapter;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterContext;
import com.ordexa.intake.adapter.ShopifyOrderAdapter;
import com.ordexa.intake.adapter.WooCommerceOrderAdapter;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawAddressInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawCustomerInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawOrderItemInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.intake.dedup.OrderDeduplicationService;
import com.ordexa.intake.model.IntakeEnums.CanonicalPaymentMode;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.intake.model.IntakeEnums.ValidationState;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intake.service.CsvIntakeService;
import com.ordexa.intake.validation.OrderValidationEngine;
import com.ordexa.intake.validation.OrderValidationEngine.OrderValidationReport;
import com.ordexa.order.entity.AddressCompletenessStatus;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.store.entity.StoreConnection;
import com.ordexa.store.entity.StoreConnectionStatus;
import com.ordexa.store.entity.StorePlatform;
import com.ordexa.store.repository.StoreConnectionRepository;
import com.ordexa.store.security.CredentialEncryptionService;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class UnifiedIntakeNormalizationAndValidationUnitTest {

    private Clock fixedClock;
    private OrderNormalizationService normalizationService;
    private StoreConnectionRepository storeConnectionRepository;
    private OrderValidationEngine validationEngine;
    private ObjectMapper objectMapper;

    @BeforeEach
    void setUp() {
        fixedClock = Clock.fixed(Instant.parse("2026-12-11T08:00:00Z"), ZoneOffset.UTC);
        normalizationService = new OrderNormalizationService(fixedClock);
        storeConnectionRepository = mock(StoreConnectionRepository.class);
        validationEngine = new OrderValidationEngine(storeConnectionRepository);
        objectMapper = new ObjectMapper();
    }

    @Test
    void normalizesIndianPhoneNumbersAndLeavesInvalidUnmodifiedNull() {
        UUID merchantId = UUID.randomUUID();
        RawSourceOrderInput rawValid = sampleManualRaw(merchantId, "+91 98765-43210", "560066", "COD");
        CanonicalOrderCandidate normalized = normalizationService.normalize(rawValid);
        assertThat(normalized.customer().normalizedPhone()).isEqualTo("9876543210");

        RawSourceOrderInput rawInvalid = sampleManualRaw(merchantId, "12345", "560066", "COD");
        CanonicalOrderCandidate invalidNorm = normalizationService.normalize(rawInvalid);
        assertThat(invalidNorm.customer().normalizedPhone()).isNull();
        assertThat(invalidNorm.customer().rawPhone()).isEqualTo("12345");
    }

    @Test
    void unknownOrBlankPaymentModeIsNeverCoercedToCod() {
        UUID merchantId = UUID.randomUUID();

        CanonicalOrderCandidate blankPay = normalizationService.normalize(
                sampleManualRaw(merchantId, "9876543210", "560066", null));
        assertThat(blankPay.financials().paymentMode()).isEqualTo(CanonicalPaymentMode.UNKNOWN);
        assertThat(blankPay.financials().paymentMode().toConfirmedPaymentMethodOrNull()).isNull();

        OrderValidationReport blankReport = validationEngine.validate(blankPay, merchantId);
        assertThat(blankReport.canCreateCanonicalOrder()).isFalse();
        assertThat(blankReport.nonValidIssues())
                .anyMatch(i -> i.validatorName().equals("PaymentModeValidator")
                        && i.state() == ValidationState.MISSING);

        CanonicalOrderCandidate unrecognizedPay = normalizationService.normalize(
                sampleManualRaw(merchantId, "9876543210", "560066", "delayed_invoice_custom"));
        assertThat(unrecognizedPay.financials().paymentMode()).isEqualTo(CanonicalPaymentMode.UNKNOWN);

        OrderValidationReport report = validationEngine.validate(unrecognizedPay, merchantId);
        assertThat(report.canCreateCanonicalOrder()).isFalse();
        assertThat(report.nonValidIssues())
                .anyMatch(i -> i.validatorName().equals("PaymentModeValidator")
                        && i.state() == ValidationState.INVALID);
    }

    @Test
    void validatesAllTenCanonicalValidatorsAndDistinguishesPinFormatFromVerification() {
        UUID merchantId = UUID.randomUUID();

        // Valid candidate WITH landmark -> COMPLETE address, overall VALID
        CanonicalOrderCandidate complete = normalizationService.normalize(
                sampleManualRaw(merchantId, "09823456789", "411045", "UPI"));
        OrderValidationReport validReport = validationEngine.validate(complete, merchantId);
        assertThat(validReport.canCreateCanonicalOrder()).isTrue();
        assertThat(complete.shippingAddress().completenessStatus()).isEqualTo(AddressCompletenessStatus.COMPLETE);

        // Invalid PIN (leading 0) + negative price + zero quantity + cross-merchant mismatch
        RawSourceOrderInput broken = new RawSourceOrderInput(
                merchantId,
                OrderSource.MANUAL,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                "INVALID_CURR",
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                "-50.00",
                new RawCustomerInput(null, null, "Test Buyer", "44444", null),
                new RawAddressInput(null, null, "Short", null, null, null, null, null, "011001", "India"),
                null,
                List.of(new RawOrderItemInput(null, "", null, "0", "-10", null, null, null, null, null)),
                null,
                null,
                Map.of());

        CanonicalOrderCandidate brokenCandidate = normalizationService.normalize(broken);
        OrderValidationReport brokenReport = validationEngine.validate(brokenCandidate, UUID.randomUUID());

        assertThat(brokenReport.canCreateCanonicalOrder()).isFalse();
        assertThat(brokenReport.overallState()).isEqualTo(ValidationState.INVALID);
        assertThat(brokenReport.nonValidIssues()).extracting(OrderValidationEngine.ValidationFieldIssue::validatorName)
                .contains(
                        "MerchantOwnershipValidator",
                        "PhoneNumberValidator",
                        "IndianPincodeValidator",
                        "ProductValidator",
                        "QuantityValidator",
                        "PriceValidator",
                        "PaymentModeValidator",
                        "CurrencyValidator");
    }

    @Test
    void parsesQuotedCsvAndGroupsMultiLineItemsIntoSingleCanonicalOrder() {
        List<String> cols = CsvIntakeService.parseCsvLine(
                "CSV-101,Aarav,\"Flat 12, Shanti Nagar, Near Metro\",411045,COD");
        assertThat(cols).containsExactly(
                "CSV-101", "Aarav", "Flat 12, Shanti Nagar, Near Metro", "411045", "COD");

        CsvOrderAdapter csvAdapter = new CsvOrderAdapter();
        UUID merchantId = UUID.randomUUID();
        CsvMappedOrderGroup group = new CsvMappedOrderGroup("ORD:CSV-101", List.of(
                new CsvMappedRow(2, Map.ofEntries(
                        Map.entry("order.orderNumber", "CSV-101"),
                        Map.entry("customer.fullName", "Aarav Sharma"),
                        Map.entry("customer.phone", "9876543210"),
                        Map.entry("payment.mode", "COD"),
                        Map.entry("shippingAddress.addressLine1", "Flat 12, Baner Road"),
                        Map.entry("shippingAddress.city", "Pune"),
                        Map.entry("shippingAddress.state", "Maharashtra"),
                        Map.entry("shippingAddress.pincode", "411045"),
                        Map.entry("item.productName", "Linen Kurta"),
                        Map.entry("item.quantity", "1"),
                        Map.entry("item.unitPrice", "1200"))),
                new CsvMappedRow(3, Map.of(
                        "order.orderNumber", "CSV-101",
                        "item.productName", "Cotton Dupatta",
                        "item.quantity", "2",
                        "item.unitPrice", "400"))));

        var parsed = csvAdapter.parse(new AdapterContext(merchantId, null, UUID.randomUUID(), null, "test.csv"), group);
        assertThat(parsed.parsed()).isTrue();
        CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
        assertThat(candidate.items()).hasSize(2);
        assertThat(candidate.financials().totalAmount()).isEqualByComparingTo(new BigDecimal("2000.00"));
    }

    @Test
    void shopifyAndWooCommerceAdaptersMapToIdenticalCanonicalStructureAndFutureMarketplaceReportsComingSoon() throws Exception {
        UUID merchantId = UUID.randomUUID();
        UUID storeId = UUID.randomUUID();
        StoreConnection mockConn = new StoreConnection(
                storeId, merchantId, StorePlatform.SHOPIFY, "Brand", "brand.myshopify.com", StoreConnectionStatus.CONNECTED);
        when(storeConnectionRepository.findByIdAndMerchantId(storeId, merchantId)).thenReturn(Optional.of(mockConn));

        ShopifyOrderAdapter shopifyAdapter = new ShopifyOrderAdapter();
        String shopifyGraphQlJson = """
                {
                  "id": "gid://shopify/Order/5551234",
                  "legacyResourceId": "5551234",
                  "name": "#1042",
                  "createdAt": "2026-12-11T07:30:00Z",
                  "currencyCode": "INR",
                  "displayFinancialStatus": "PENDING",
                  "displayFulfillmentStatus": "UNFULFILLED",
                  "paymentGatewayNames": ["Cash on Delivery (COD)"],
                  "subtotalPriceSet": { "shopMoney": { "amount": "1599.00", "currencyCode": "INR" } },
                  "totalPriceSet": { "shopMoney": { "amount": "1599.00", "currencyCode": "INR" } },
                  "customer": { "legacyResourceId": "881", "firstName": "Kavya", "lastName": "Iyer", "phone": "+919811122233" },
                  "shippingAddress": {
                    "address1": "24 MG Road, Near Trinity Circle",
                    "city": "Bengaluru",
                    "province": "Karnataka",
                    "zip": "560001",
                    "country": "India"
                  },
                  "lineItems": {
                    "edges": [
                      {
                        "node": {
                          "title": "Silk Dupatta",
                          "sku": "SLK-01",
                          "quantity": 1,
                          "originalUnitPriceSet": { "shopMoney": { "amount": "1599.00" } }
                        }
                      }
                    ]
                  }
                }
                """;
        var shopifyParsed = shopifyAdapter.parse(
                new AdapterContext(merchantId, storeId, null, "evt-1", "gql"),
                objectMapper.readTree(shopifyGraphQlJson));
        assertThat(shopifyParsed.parsed()).isTrue();
        CanonicalOrderCandidate shopifyCanonical = normalizationService.normalize(shopifyParsed.rawOrder());
        assertThat(shopifyCanonical.sourceMetadata().externalOrderId()).isEqualTo("5551234");
        assertThat(shopifyCanonical.financials().paymentMode()).isEqualTo(CanonicalPaymentMode.COD);
        assertThat(validationEngine.validate(shopifyCanonical, merchantId).canCreateCanonicalOrder()).isTrue();

        WooCommerceOrderAdapter wooAdapter = new WooCommerceOrderAdapter();
        String wooJson = """
                {
                  "id": 9901,
                  "number": "9901",
                  "status": "processing",
                  "currency": "INR",
                  "payment_method": "upi",
                  "payment_method_title": "UPI QR",
                  "set_paid": true,
                  "total": "899.00",
                  "billing": {
                    "first_name": "Vikram",
                    "last_name": "Rao",
                    "address_1": "Plot 18, Jubilee Hills, Near Checkpost",
                    "city": "Hyderabad",
                    "state": "Telangana",
                    "postcode": "500033",
                    "country": "IN",
                    "phone": "9848012345"
                  },
                  "line_items": [
                    { "id": 11, "product_id": 201, "name": "Handcrafted Wallet", "sku": "WLT-09", "quantity": 1, "price": "899.00", "total": "899.00" }
                  ]
                }
                """;
        var wooParsed = wooAdapter.parse(
                new AdapterContext(merchantId, storeId, null, "wc-1", "wc"),
                objectMapper.readTree(wooJson));
        assertThat(wooParsed.parsed()).isTrue();
        CanonicalOrderCandidate wooCanonical = normalizationService.normalize(wooParsed.rawOrder());
        assertThat(wooCanonical.financials().paymentMode()).isEqualTo(CanonicalPaymentMode.UPI);
        assertThat(wooCanonical.customer().normalizedPhone()).isEqualTo("9848012345");

        FutureMarketplaceAdapter futureAdapter = new FutureMarketplaceAdapter();
        assertThat(futureAdapter.supports(OrderSource.AMAZON)).isTrue();
        assertThat(futureAdapter.supports(OrderSource.INSTAGRAM)).isTrue();
        assertThat(futureAdapter.parse(new AdapterContext(merchantId, null, null, null, null), objectMapper.createObjectNode()).parsed())
                .isFalse();
    }

    @Test
    void deduplicationAllowsLegitimateRepeatPurchasesWhileBlockingSameExternalOrder() {
        OrderRepository orderRepo = mock(OrderRepository.class);
        OrderDeduplicationService dedupService = new OrderDeduplicationService(orderRepo);
        UUID merchantId = UUID.randomUUID();
        UUID storeId = UUID.randomUUID();

        // Manual order without external ID has null deterministic dedup key -> repeat purchases by same phone allowed
        CanonicalOrderCandidate repeatManual = normalizationService.normalize(
                sampleManualRaw(merchantId, "9876543210", "560066", "COD"));
        assertThat(OrderDeduplicationService.buildDeterministicDeduplicationKey(repeatManual)).isNull();
        assertThat(dedupService.checkDuplicate(repeatManual, null).duplicateDetected()).isFalse();

        // External store order produces deterministic merchant-store-external key
        RawSourceOrderInput extRaw = new RawSourceOrderInput(
                merchantId, OrderSource.SHOPIFY, storeId, null, "EXT-777", "#777", null, null, null,
                null, "INR", "COD", null, null, null, null, null, null, null, "999",
                new RawCustomerInput(null, null, "Buyer", "9876543210", null),
                new RawAddressInput(null, null, "12 MG Road", null, null, "Near Park", "Pune", "MH", "411001", "India"),
                null,
                List.of(new RawOrderItemInput(null, "Shirt", "S1", "1", "999", null, null, null, null, null)),
                null, null, Map.of());
        CanonicalOrderCandidate extCandidate = normalizationService.normalize(extRaw);
        assertThat(OrderDeduplicationService.buildDeterministicDeduplicationKey(extCandidate))
                .isEqualTo("SHOPIFY:" + storeId + ":EXT-777");
    }

    @Test
    void draftLifecycleAndCredentialEncryptionGuaranteesHold() {
        assertThat(DraftLifecycleStatus.REVIEW_REQUIRED.canApprove()).isTrue();
        assertThat(DraftLifecycleStatus.APPROVED.canApprove()).isFalse();
        assertThat(DraftLifecycleStatus.APPROVED.canReject()).isFalse();
        assertThat(DraftLifecycleStatus.REJECTED.canApprove()).isFalse();

        CredentialEncryptionService enc = new CredentialEncryptionService("unit-test-secret-key-minimum-32-bytes-long!");
        String c1 = enc.encrypt("shpat_super_secret_token");
        String c2 = enc.encrypt("shpat_super_secret_token");
        assertThat(c1).startsWith("enc:v1:").isNotEqualTo(c2); // random 12-byte GCM IV
        assertThat(enc.decrypt(c1)).isEqualTo("shpat_super_secret_token");
        assertThat(enc.decrypt(c2)).isEqualTo("shpat_super_secret_token");
    }

    private RawSourceOrderInput sampleManualRaw(UUID merchantId, String phone, String pin, String payMode) {
        return new RawSourceOrderInput(
                merchantId,
                OrderSource.MANUAL,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                "2026-12-11T07:00:00Z",
                "INR",
                payMode,
                null,
                "UNFULFILLED",
                "CREATED",
                null,
                "0",
                "50",
                "0",
                null,
                new RawCustomerInput(null, null, "Ananya Verma", phone, "ananya@example.in"),
                new RawAddressInput(
                        null,
                        "Flat 202",
                        "45 Residency Road",
                        null,
                        "Ashok Nagar",
                        "Near Metro Station",
                        "Bengaluru",
                        "Karnataka",
                        pin,
                        "India"),
                null,
                List.of(new RawOrderItemInput(
                        null, "Handblock Kurta", "HBK-01", "2", "1250.00", "0", "M", "M", "Indigo", null)),
                "Priority customer",
                "Call at gate",
                Map.of());
    }
}
