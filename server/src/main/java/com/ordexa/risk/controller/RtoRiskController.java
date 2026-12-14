package com.ordexa.risk.controller;

import com.ordexa.common.response.ApiResponse;
import com.ordexa.risk.entity.CourierEvent;
import com.ordexa.risk.entity.MerchantRiskConfiguration;
import com.ordexa.risk.entity.PinCodePerformance;
import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import com.ordexa.risk.service.CourierEventNormalizationService;
import com.ordexa.risk.service.CourierEventNormalizationService.CourierIngestResult;
import com.ordexa.risk.service.CourierEventNormalizationService.IngestCourierEventRequest;
import com.ordexa.risk.service.MerchantRiskConfigurationService;
import com.ordexa.risk.service.MerchantRiskConfigurationService.UpdateRiskConfigRequest;
import com.ordexa.risk.service.PinCodeIntelligenceService;
import com.ordexa.risk.service.RtoCalibrationService;
import com.ordexa.risk.service.RtoCalibrationService.CalibrationReportDto;
import com.ordexa.risk.service.RtoRiskAssessmentService;
import com.ordexa.risk.service.RtoRiskAssessmentService.PersistedOrderRiskItemDto;
import com.ordexa.risk.service.RtoRiskAssessmentService.RiskAnalyticsSummaryDto;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.Clock;
import java.util.List;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/risk")
@Tag(name = "Phase 4 RTO Risk Intelligence", description = "Explainable 4-pillar RTO assessments, courier outcome normalization, PIN intelligence, and calibration")
public class RtoRiskController {

    private final RtoRiskAssessmentService assessmentService;
    private final MerchantRiskConfigurationService configService;
    private final CourierEventNormalizationService courierService;
    private final PinCodeIntelligenceService pinCodeService;
    private final RtoCalibrationService calibrationService;
    private final Clock clock;

    public RtoRiskController(
            RtoRiskAssessmentService assessmentService,
            MerchantRiskConfigurationService configService,
            CourierEventNormalizationService courierService,
            PinCodeIntelligenceService pinCodeService,
            RtoCalibrationService calibrationService,
            Clock clock) {
        this.assessmentService = assessmentService;
        this.configService = configService;
        this.courierService = courierService;
        this.pinCodeService = pinCodeService;
        this.calibrationService = calibrationService;
        this.clock = clock;
    }

    @GetMapping("/orders/{orderId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get latest persistent RTO risk assessment for an order")
    public ResponseEntity<ApiResponse<RtoRiskAssessmentRecord>> getOrderRisk(@PathVariable UUID orderId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(assessmentService.getLatestOrAssess(ctx.merchantId(), orderId), clock));
    }

    @PostMapping("/orders/{orderId}/assess")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Re-assess and persist a new RTO risk snapshot for an order")
    public ResponseEntity<ApiResponse<RtoRiskAssessmentRecord>> assessOrder(@PathVariable UUID orderId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(assessmentService.assessAndPersist(ctx.merchantId(), orderId), clock));
    }

    @GetMapping("/orders/{orderId}/history")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Inspect persistent RTO risk assessment history for an order")
    public ResponseEntity<ApiResponse<List<RtoRiskAssessmentRecord>>> getOrderRiskHistory(@PathVariable UUID orderId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(assessmentService.getHistory(ctx.merchantId(), orderId), clock));
    }

    @GetMapping("/analytics")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get merchant-scoped RTO risk distribution, courier event counts, and PIN performance")
    public ResponseEntity<ApiResponse<RiskAnalyticsSummaryDto>> getAnalytics() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(assessmentService.getAnalytics(ctx.merchantId()), clock));
    }

    @GetMapping("/assessments")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List latest persisted backend RTO risk assessments per order for the active merchant")
    public ResponseEntity<ApiResponse<List<PersistedOrderRiskItemDto>>> listAssessments(
            @org.springframework.web.bind.annotation.RequestParam(required = false) String band,
            @org.springframework.web.bind.annotation.RequestParam(defaultValue = "50") int limit) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(
                assessmentService.listLatestAssessments(ctx.merchantId(), band, limit), clock));
    }

    @GetMapping("/configuration")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get merchant-specific RTO risk thresholds and sample minimums")
    public ResponseEntity<ApiResponse<MerchantRiskConfiguration>> getConfiguration() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(configService.getOrCreateForMerchant(ctx.merchantId()), clock));
    }

    @PutMapping("/configuration")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Update merchant-specific RTO risk thresholds (versioned)")
    public ResponseEntity<ApiResponse<MerchantRiskConfiguration>> updateConfiguration(
            @RequestBody UpdateRiskConfigRequest request) {
        return ResponseEntity.ok(ApiResponse.success(configService.updateForActiveMerchant(request), clock));
    }

    @GetMapping("/calibration")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Evaluate historical RTO calibration metrics (precision, recall, F1, FPR, FNR)")
    public ResponseEntity<ApiResponse<CalibrationReportDto>> getCalibration() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(calibrationService.evaluateMerchantCalibration(ctx.merchantId()), clock));
    }

    @PostMapping("/courier-events")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Idempotently ingest and normalize a courier outcome webhook/event")
    public ResponseEntity<ApiResponse<CourierIngestResult>> ingestCourierEvent(
            @jakarta.validation.Valid @RequestBody IngestCourierEventRequest request) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(courierService.ingestEvent(ctx.merchantId(), request), clock));
    }

    @GetMapping("/courier-events/{orderId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List normalized courier outcome events for an order")
    public ResponseEntity<ApiResponse<List<CourierEvent>>> getOrderCourierEvents(@PathVariable UUID orderId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(courierService.getOrderEvents(ctx.merchantId(), orderId), clock));
    }

    @GetMapping("/pincodes/{pinCode}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get merchant-scoped PIN code delivery/RTO/NDR performance")
    public ResponseEntity<ApiResponse<PinCodePerformance>> getPinCodePerformance(@PathVariable String pinCode) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        PinCodePerformance perf = pinCodeService.getPinPerformance(ctx.merchantId(), pinCode)
                .orElseGet(() -> new PinCodePerformance(UUID.randomUUID(), ctx.merchantId(), pinCode, java.time.OffsetDateTime.now(clock)));
        return ResponseEntity.ok(ApiResponse.success(perf, clock));
    }
}
