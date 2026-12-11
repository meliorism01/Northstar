package com.ordexa.intake.service;

import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.intake.adapter.CsvOrderAdapter;
import com.ordexa.intake.adapter.CsvOrderAdapter.CsvMappedOrderGroup;
import com.ordexa.intake.adapter.CsvOrderAdapter.CsvMappedRow;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterContext;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterParseResult;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.config.IntakeProperties;
import com.ordexa.intake.dedup.OrderDeduplicationService;
import com.ordexa.intake.dedup.OrderDeduplicationService.DeduplicationCheckResult;
import com.ordexa.intake.dto.IntakeDtos.CanonicalCsvFieldOptionDto;
import com.ordexa.intake.dto.IntakeDtos.CsvMappingUpdateRequest;
import com.ordexa.intake.dto.IntakeDtos.CsvPreviewRecordDto;
import com.ordexa.intake.dto.IntakeDtos.CsvPreviewResponseDto;
import com.ordexa.intake.dto.IntakeDtos.CsvUploadResponseDto;
import com.ordexa.intake.dto.IntakeDtos.ImportJobDto;
import com.ordexa.intake.dto.IntakeDtos.ImportMappingProfileDto;
import com.ordexa.intake.dto.IntakeDtos.SaveCsvProfileRequest;
import com.ordexa.intake.dto.IntakeDtos.ValidationIssueDto;
import com.ordexa.intake.entity.ImportJob;
import com.ordexa.intake.entity.ImportMappingProfile;
import com.ordexa.intake.job.IntakeBackgroundJobExecutor;
import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intake.repository.ImportJobRepository;
import com.ordexa.intake.repository.ImportMappingProfileRepository;
import com.ordexa.intake.service.CanonicalOrderIngestionService.IngestionOutcome;
import com.ordexa.intake.storage.IntakeObjectStorageService;
import com.ordexa.intake.storage.IntakeObjectStorageService.StoredObject;
import com.ordexa.intake.validation.OrderValidationEngine;
import com.ordexa.intake.validation.OrderValidationEngine.OrderValidationReport;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/**
 * Full multi-step CSV Order Intake pipeline supporting Indian e-commerce header auto-detection,
 * reusable merchant mapping profiles, normalized preview, deterministic validation,
 * duplicate detection, streaming/batch execution, and row-level error reporting.
 */
@Service
public class CsvIntakeService {

    private static final List<CanonicalCsvFieldOptionDto> CANONICAL_CSV_FIELDS = List.of(
            new CanonicalCsvFieldOptionDto("order.orderNumber", "Order ID / Order Number", false, "Order"),
            new CanonicalCsvFieldOptionDto("order.externalOrderId", "External Order ID", false, "Order"),
            new CanonicalCsvFieldOptionDto("order.createdAt", "Order Timestamp", false, "Order"),
            new CanonicalCsvFieldOptionDto("customer.fullName", "Customer Name", true, "Customer"),
            new CanonicalCsvFieldOptionDto("customer.phone", "Customer Mobile / Phone", true, "Customer"),
            new CanonicalCsvFieldOptionDto("customer.email", "Customer Email", false, "Customer"),
            new CanonicalCsvFieldOptionDto("item.productName", "Product Name", true, "Line Item"),
            new CanonicalCsvFieldOptionDto("item.sku", "SKU", false, "Line Item"),
            new CanonicalCsvFieldOptionDto("item.quantity", "Quantity", true, "Line Item"),
            new CanonicalCsvFieldOptionDto("item.unitPrice", "Unit Price", true, "Line Item"),
            new CanonicalCsvFieldOptionDto("item.variant", "Variant", false, "Line Item"),
            new CanonicalCsvFieldOptionDto("item.size", "Size", false, "Line Item"),
            new CanonicalCsvFieldOptionDto("item.color", "Color", false, "Line Item"),
            new CanonicalCsvFieldOptionDto("payment.mode", "Payment Mode (COD / Prepaid / UPI)", true, "Payment"),
            new CanonicalCsvFieldOptionDto("payment.status", "Payment Status", false, "Payment"),
            new CanonicalCsvFieldOptionDto("order.totalAmount", "Total Order Amount", false, "Financials"),
            new CanonicalCsvFieldOptionDto("order.discount", "Order Discount", false, "Financials"),
            new CanonicalCsvFieldOptionDto("order.shippingCharges", "Shipping Charges", false, "Financials"),
            new CanonicalCsvFieldOptionDto("order.taxAmount", "Tax / GST Amount", false, "Financials"),
            new CanonicalCsvFieldOptionDto("order.currency", "Currency", false, "Financials"),
            new CanonicalCsvFieldOptionDto("shippingAddress.addressLine1", "Shipping Address Line 1", true, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.addressLine2", "Shipping Address Line 2", false, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.houseFlatNumber", "House / Flat No.", false, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.locality", "Locality / Area", false, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.landmark", "Landmark", false, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.city", "City", true, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.state", "State", true, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.pincode", "PIN Code (6-digit)", true, "Address"),
            new CanonicalCsvFieldOptionDto("shippingAddress.country", "Country", false, "Address"),
            new CanonicalCsvFieldOptionDto("order.notes", "Order Notes", false, "Notes"),
            new CanonicalCsvFieldOptionDto("order.customerInstructions", "Delivery Instructions", false, "Notes")
    );

    private final IntakeObjectStorageService storageService;
    private final ImportJobRepository importJobRepository;
    private final ImportMappingProfileRepository mappingProfileRepository;
    private final CsvOrderAdapter csvOrderAdapter;
    private final OrderNormalizationService normalizationService;
    private final OrderValidationEngine validationEngine;
    private final OrderDeduplicationService deduplicationService;
    private final CanonicalOrderIngestionService canonicalIngestionService;
    private final IntakeBackgroundJobExecutor jobExecutor;
    private final IntakeProperties intakeProperties;

    public CsvIntakeService(
            IntakeObjectStorageService storageService,
            ImportJobRepository importJobRepository,
            ImportMappingProfileRepository mappingProfileRepository,
            CsvOrderAdapter csvOrderAdapter,
            OrderNormalizationService normalizationService,
            OrderValidationEngine validationEngine,
            OrderDeduplicationService deduplicationService,
            CanonicalOrderIngestionService canonicalIngestionService,
            IntakeBackgroundJobExecutor jobExecutor,
            IntakeProperties intakeProperties) {
        this.storageService = storageService;
        this.importJobRepository = importJobRepository;
        this.mappingProfileRepository = mappingProfileRepository;
        this.csvOrderAdapter = csvOrderAdapter;
        this.normalizationService = normalizationService;
        this.validationEngine = validationEngine;
        this.deduplicationService = deduplicationService;
        this.canonicalIngestionService = canonicalIngestionService;
        this.jobExecutor = jobExecutor;
        this.intakeProperties = intakeProperties;
    }

    @Transactional
    public CsvUploadResponseDto uploadCsv(MultipartFile file) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        if (file == null || file.isEmpty()) {
            throw new OrdexaException("CSV file is empty or missing", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }

        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException ex) {
            throw new OrdexaException("Failed to read uploaded CSV file", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }

        String safeFileName = file.getOriginalFilename() != null ? file.getOriginalFilename() : "orders.csv";
        StoredObject stored = storageService.putMerchantObject(
                ctx.merchantId(),
                "csv-imports",
                UUID.randomUUID() + "_" + safeFileName,
                "text/csv",
                bytes);

        ParsedCsvPreview parsed = readHeadersAndSampleRows(ctx.merchantId(), stored.objectKey(), 8);
        if (parsed.headers().isEmpty()) {
            throw new OrdexaException("CSV file does not contain a valid header row", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }
        if (parsed.totalDataRows() == 0) {
            throw new OrdexaException("CSV file contains headers only and zero order rows", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }

        List<ImportMappingProfile> profiles = mappingProfileRepository
                .findByMerchantIdOrderByCreatedAtDesc(ctx.merchantId());
        Map<String, String> suggested = suggestColumnMapping(parsed.headers(), profiles);

        String idempKey = "CSV:" + ctx.merchantId() + ":" + stored.sha256Hex() + ":" + UUID.randomUUID();
        ImportJob job = new ImportJob(
                UUID.randomUUID(),
                ctx.merchantId(),
                OrderSource.CSV,
                null,
                idempKey,
                safeFileName,
                stored.objectKey(),
                stored.sha256Hex(),
                ImportJobStatus.READY_TO_PROCESS,
                ctx.userId());
        job.setDetectedHeaders(parsed.headers());
        job.setMappingConfig(suggested);
        job.setTotalRecords(parsed.totalDataRows());
        ImportJob savedJob = importJobRepository.save(job);

        return new CsvUploadResponseDto(
                toJobDto(savedJob),
                parsed.headers(),
                suggested,
                parsed.sampleRows(),
                CANONICAL_CSV_FIELDS,
                profiles.stream().map(this::toProfileDto).toList());
    }

    @Transactional
    public ImportJobDto updateMapping(UUID jobId, CsvMappingUpdateRequest request) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        ImportJob job = requireCsvJob(jobId, ctx.merchantId());

        if (request == null || request.columnToCanonicalField() == null || request.columnToCanonicalField().isEmpty()) {
            throw new OrdexaException("Column mapping configuration cannot be empty", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }

        Map<String, String> cleanMap = new LinkedHashMap<>();
        request.columnToCanonicalField().forEach((col, target) -> {
            if (col != null && !col.isBlank() && target != null && !target.isBlank() && !"IGNORE".equalsIgnoreCase(target)) {
                cleanMap.put(col.trim(), target.trim());
            }
        });

        validateMappingCoversEssentialFields(cleanMap);
        job.setMappingConfig(cleanMap);
        job.setStatus(ImportJobStatus.READY_TO_PROCESS);
        ImportJob saved = importJobRepository.save(job);

        if (Boolean.TRUE.equals(request.saveAsProfile()) && request.profileName() != null && !request.profileName().isBlank()) {
            upsertProfile(ctx.merchantId(), ctx.userId(), request.profileName().trim(), cleanMap, Boolean.TRUE.equals(request.setAsDefault()));
        }

        return toJobDto(saved);
    }

    @Transactional(readOnly = true)
    public CsvPreviewResponseDto previewNormalizedCsv(UUID jobId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        ImportJob job = requireCsvJob(jobId, ctx.merchantId());
        List<CsvMappedOrderGroup> groups = streamAndGroupCsvOrders(ctx.merchantId(), job, 50);

        List<CsvPreviewRecordDto> previewRecords = new ArrayList<>();
        int validCount = 0;
        int invalidCount = 0;
        int duplicateCount = 0;

        for (CsvMappedOrderGroup group : groups) {
            AdapterParseResult parsed = csvOrderAdapter.parse(
                    new AdapterContext(ctx.merchantId(), null, job.getId(), null, job.getStorageObjectKey()),
                    group);
            if (!parsed.parsed()) {
                invalidCount++;
                continue;
            }
            CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
            OrderValidationReport report = validationEngine.validate(candidate, ctx.merchantId());
            String csvDedupKey = buildCsvOrderDedupKey(ctx.merchantId(), job, group, candidate);
            DeduplicationCheckResult dedup = deduplicationService.checkDuplicate(candidate, csvDedupKey);

            boolean valid = report.canCreateCanonicalOrder() && !dedup.duplicateDetected();
            if (dedup.duplicateDetected()) {
                duplicateCount++;
            } else if (report.canCreateCanonicalOrder()) {
                validCount++;
            } else {
                invalidCount++;
            }

            List<ValidationIssueDto> issues = report.nonValidIssues().stream()
                    .map(i -> new ValidationIssueDto(i.validatorName(), i.field(), i.state().name(), i.code(), i.message()))
                    .toList();

            previewRecords.add(new CsvPreviewRecordDto(
                    group.rows().get(0).rowNumber(),
                    group.groupingKey(),
                    candidate.customer().fullName(),
                    candidate.customer().normalizedPhone(),
                    candidate.shippingAddress().pincode(),
                    candidate.shippingAddress().city(),
                    candidate.shippingAddress().state(),
                    candidate.financials().paymentMode().name(),
                    candidate.financials().totalAmount(),
                    candidate.items().size(),
                    valid,
                    dedup.duplicateDetected(),
                    dedup.reason(),
                    issues));
        }

        return new CsvPreviewResponseDto(
                job.getId(),
                groups.size(),
                validCount,
                invalidCount,
                duplicateCount,
                previewRecords);
    }

    @Transactional
    public ImportJobDto processCsvImport(UUID jobId, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        ImportJob existingJob = requireCsvJob(jobId, ctx.merchantId());
        validateMappingCoversEssentialFields(existingJob.getMappingConfig());

        ImportJob completedJob = jobExecutor.executeTrackedJob(ctx.merchantId(), existingJob.getId(), job -> {
            List<CsvMappedOrderGroup> allGroups = streamAndGroupCsvOrders(
                    ctx.merchantId(),
                    job,
                    Math.max(10_000, intakeProperties.getCsvBatchSize() * 100));

            int success = 0;
            int failed = 0;
            int duplicates = 0;
            List<Map<String, Object>> errors = new ArrayList<>();

            for (CsvMappedOrderGroup group : allGroups) {
                int primaryRow = group.rows().get(0).rowNumber();
                try {
                    AdapterParseResult parsed = csvOrderAdapter.parse(
                            new AdapterContext(ctx.merchantId(), null, job.getId(), "CSV_ROW_" + primaryRow, job.getStorageObjectKey()),
                            group);
                    if (!parsed.parsed()) {
                        failed++;
                        errors.add(rowError(primaryRow, group.groupingKey(), "PARSE_ERROR", "Row failed CSV adapter parsing"));
                        continue;
                    }

                    CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
                    OrderValidationReport report = validationEngine.validate(candidate, ctx.merchantId());
                    if (!report.canCreateCanonicalOrder()) {
                        failed++;
                        String detail = report.nonValidIssues().stream()
                                .map(i -> i.field() + " [" + i.state() + "]: " + i.message())
                                .reduce((a, b) -> a + "; " + b)
                                .orElse("Canonical validation failed");
                        errors.add(rowError(primaryRow, group.groupingKey(), "VALIDATION_FAILED", detail));
                        continue;
                    }

                    String dedupKey = buildCsvOrderDedupKey(ctx.merchantId(), job, group, candidate);
                    DeduplicationCheckResult dedup = deduplicationService.checkDuplicate(candidate, dedupKey);
                    if (dedup.duplicateDetected()) {
                        duplicates++;
                        errors.add(rowError(primaryRow, group.groupingKey(), "DUPLICATE_SKIPPED",
                                dedup.reason() != null ? dedup.reason() : "Duplicate order skipped"));
                        continue;
                    }

                    IngestionOutcome outcome = canonicalIngestionService.ingestValidatedOrder(
                            candidate,
                            ctx.merchantId(),
                            ctx.userId(),
                            ctx.fullName(),
                            dedupKey,
                            false,
                            clientIp);
                    if (outcome.createdNew()) {
                        success++;
                    } else {
                        duplicates++;
                    }
                } catch (Exception ex) {
                    failed++;
                    errors.add(rowError(primaryRow, group.groupingKey(), "INGESTION_ERROR",
                            ex.getMessage() != null ? ex.getMessage() : "Unexpected CSV row error"));
                }
            }

            job.setTotalRecords(allGroups.size());
            job.setSuccessfulRecords(success);
            job.setFailedRecords(failed);
            job.setDuplicateRecords(duplicates);
            job.setErrorReport(errors);
        });

        return toJobDto(completedJob);
    }

    @Transactional(readOnly = true)
    public List<Map<String, Object>> getCsvJobErrors(UUID jobId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        ImportJob job = requireCsvJob(jobId, ctx.merchantId());
        return job.getErrorReport() != null ? job.getErrorReport() : List.of();
    }

    @Transactional(readOnly = true)
    public List<ImportMappingProfileDto> listProfiles() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return mappingProfileRepository
                .findByMerchantIdOrderByCreatedAtDesc(ctx.merchantId())
                .stream()
                .map(this::toProfileDto)
                .toList();
    }

    @Transactional
    public ImportMappingProfileDto saveProfile(SaveCsvProfileRequest request) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        validateMappingCoversEssentialFields(request.fieldMappings());
        ImportMappingProfile saved = upsertProfile(
                ctx.merchantId(),
                ctx.userId(),
                request.profileName().trim(),
                request.fieldMappings(),
                Boolean.TRUE.equals(request.defaultProfile()));
        return toProfileDto(saved);
    }

    public ImportJobDto toJobDto(ImportJob job) {
        return new ImportJobDto(
                job.getId(),
                job.getSourceType(),
                job.getStoreConnectionId(),
                job.getFileName(),
                job.getDetectedHeaders(),
                job.getMappingConfig(),
                job.getStatus(),
                job.getTotalRecords(),
                job.getSuccessfulRecords(),
                job.getFailedRecords(),
                job.getDuplicateRecords(),
                job.getDraftRecords(),
                job.getAttemptCount(),
                job.getErrorReport(),
                job.getStartedAt(),
                job.getCompletedAt(),
                job.getCreatedAt());
    }

    private ImportMappingProfile upsertProfile(
            UUID merchantId,
            UUID userId,
            String profileName,
            Map<String, String> mappings,
            boolean setDefault) {
        if (setDefault) {
            for (ImportMappingProfile existing : mappingProfileRepository
                    .findByMerchantIdOrderByCreatedAtDesc(merchantId)) {
                if (existing.isDefaultProfile()) {
                    existing.setDefaultProfile(false);
                    mappingProfileRepository.save(existing);
                }
            }
        }
        ImportMappingProfile profile = mappingProfileRepository
                .findByMerchantIdAndProfileNameIgnoreCase(merchantId, profileName)
                .orElseGet(() -> new ImportMappingProfile(
                        merchantId,
                        profileName,
                        mappings,
                        setDefault));
        profile.setColumnMappings(mappings);
        profile.setDefaultProfile(setDefault);
        return mappingProfileRepository.save(profile);
    }

    private ImportMappingProfileDto toProfileDto(ImportMappingProfile p) {
        return new ImportMappingProfileDto(
                p.getId(),
                p.getProfileName(),
                p.getSourceType(),
                p.getColumnMappings(),
                p.isDefaultProfile(),
                p.getCreatedAt());
    }

    private ImportJob requireCsvJob(UUID jobId, UUID merchantId) {
        return importJobRepository.findByIdAndMerchantId(jobId, merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("CSV import job not found"));
    }

    private void validateMappingCoversEssentialFields(Map<String, String> mapping) {
        if (mapping == null || mapping.isEmpty()) {
            throw new OrdexaException("CSV column mapping is required", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }
        var targets = mapping.values();
        if (!targets.contains("customer.phone")) {
            throw new OrdexaException(
                    "CSV mapping must map a column to Customer Mobile / Phone (customer.phone)",
                    ErrorCode.CSV_IMPORT_INVALID,
                    HttpStatus.BAD_REQUEST);
        }
        if (!targets.contains("item.productName")) {
            throw new OrdexaException(
                    "CSV mapping must map a column to Product Name (item.productName)",
                    ErrorCode.CSV_IMPORT_INVALID,
                    HttpStatus.BAD_REQUEST);
        }
    }

    private record ParsedCsvPreview(
            List<String> headers,
            List<Map<String, String>> sampleRows,
            int totalDataRows
    ) {
    }

    private ParsedCsvPreview readHeadersAndSampleRows(UUID merchantId, String objectKey, int maxSamples) {
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(storageService.openMerchantObjectStream(merchantId, objectKey), StandardCharsets.UTF_8))) {
            String headerLine = reader.readLine();
            if (headerLine == null || headerLine.isBlank()) {
                return new ParsedCsvPreview(List.of(), List.of(), 0);
            }
            if (headerLine.startsWith("\uFEFF")) {
                headerLine = headerLine.substring(1);
            }
            List<String> headers = parseCsvLine(headerLine).stream()
                    .map(String::trim)
                    .filter(h -> !h.isEmpty())
                    .toList();

            List<Map<String, String>> samples = new ArrayList<>();
            int rowCount = 0;
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.isBlank()) continue;
                rowCount++;
                if (samples.size() < maxSamples) {
                    List<String> cols = parseCsvLine(line);
                    Map<String, String> rowMap = new LinkedHashMap<>();
                    for (int i = 0; i < headers.size(); i++) {
                        rowMap.put(headers.get(i), i < cols.size() ? cols.get(i).trim() : "");
                    }
                    samples.add(rowMap);
                }
            }
            return new ParsedCsvPreview(headers, samples, rowCount);
        } catch (IOException ex) {
            throw new OrdexaException("Failed to stream CSV headers", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }
    }

    private List<CsvMappedOrderGroup> streamAndGroupCsvOrders(UUID merchantId, ImportJob job, int maxGroups) {
        Map<String, String> mapping = job.getMappingConfig();
        Map<String, List<CsvMappedRow>> grouped = new LinkedHashMap<>();

        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(storageService.openMerchantObjectStream(merchantId, job.getStorageObjectKey()), StandardCharsets.UTF_8))) {
            String headerLine = reader.readLine();
            if (headerLine == null) return List.of();
            if (headerLine.startsWith("\uFEFF")) {
                headerLine = headerLine.substring(1);
            }
            List<String> headers = parseCsvLine(headerLine).stream().map(String::trim).toList();

            String line;
            int lineNum = 1;
            while ((line = reader.readLine()) != null) {
                lineNum++;
                if (line.isBlank()) continue;
                List<String> cols = parseCsvLine(line);
                Map<String, String> canonicalValues = new LinkedHashMap<>();
                for (int i = 0; i < headers.size(); i++) {
                    String header = headers.get(i);
                    String targetField = mapping.get(header);
                    if (targetField != null && !targetField.isBlank()) {
                        String cell = i < cols.size() ? cols.get(i).trim() : "";
                        if (!cell.isEmpty()) {
                            canonicalValues.put(targetField, cell);
                        }
                    }
                }
                String explicitOrderKey = canonicalValues.get("order.externalOrderId");
                if (explicitOrderKey == null || explicitOrderKey.isBlank()) {
                    explicitOrderKey = canonicalValues.get("order.orderNumber");
                }
                String groupKey = (explicitOrderKey != null && !explicitOrderKey.isBlank())
                        ? "ORD:" + explicitOrderKey.trim().toUpperCase(Locale.ROOT)
                        : "ROW:" + lineNum;

                if (!grouped.containsKey(groupKey) && grouped.size() >= maxGroups) {
                    break;
                }
                grouped.computeIfAbsent(groupKey, k -> new ArrayList<>())
                        .add(new CsvMappedRow(lineNum, canonicalValues));
            }
        } catch (IOException ex) {
            throw new OrdexaException("Failed to stream CSV rows during import", ErrorCode.CSV_IMPORT_INVALID, HttpStatus.BAD_REQUEST);
        }

        return grouped.entrySet().stream()
                .map(e -> new CsvMappedOrderGroup(e.getKey(), e.getValue()))
                .toList();
    }

    private String buildCsvOrderDedupKey(
            UUID merchantId,
            ImportJob job,
            CsvMappedOrderGroup group,
            CanonicalOrderCandidate candidate) {
        if (candidate.sourceMetadata().externalOrderId() != null && !candidate.sourceMetadata().externalOrderId().isBlank()) {
            return OrderDeduplicationService.buildDeterministicDeduplicationKey(candidate);
        }
        return "CSVFILE:" + merchantId + ":" + job.getContentSha256() + ":" + group.groupingKey();
    }

    private Map<String, Object> rowError(int row, String groupKey, String code, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("row", row);
        m.put("groupKey", groupKey);
        m.put("code", code);
        m.put("message", message);
        return m;
    }

    private Map<String, String> suggestColumnMapping(List<String> headers, List<ImportMappingProfile> profiles) {
        Map<String, String> suggested = new LinkedHashMap<>();
        ImportMappingProfile defaultProfile = profiles.stream()
                .filter(ImportMappingProfile::isDefaultProfile)
                .findFirst()
                .orElse(null);

        for (String h : headers) {
            if (defaultProfile != null && defaultProfile.getColumnMappings().containsKey(h)) {
                suggested.put(h, defaultProfile.getColumnMappings().get(h));
                continue;
            }
            String norm = h.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
            String guessed = switch (norm) {
                case "orderid", "ordernumber", "orderno", "orderref", "suborderno" -> "order.orderNumber";
                case "externalorderid", "channelorderid" -> "order.externalOrderId";
                case "orderdate", "createdat", "timestamp" -> "order.createdAt";
                case "customername", "buyername", "name", "fullname", "recipientname", "consigneename" -> "customer.fullName";
                case "phone", "mobile", "phonenumber", "customermobile", "customerphone", "contact", "mobilenumber" -> "customer.phone";
                case "email", "customeremail", "buyeremail" -> "customer.email";
                case "product", "productname", "itemname", "title", "item" -> "item.productName";
                case "sku", "itemsku", "productsku", "sellerksku" -> "item.sku";
                case "quantity", "qty", "units" -> "item.quantity";
                case "price", "unitprice", "itemprice", "sellingprice", "mrp" -> "item.unitPrice";
                case "variant", "varianttitle" -> "item.variant";
                case "size" -> "item.size";
                case "color", "colour" -> "item.color";
                case "paymentmode", "paymentmethod", "paymenttype", "paymode" -> "payment.mode";
                case "paymentstatus", "financialstatus" -> "payment.status";
                case "total", "totalamount", "ordervalue", "grandtotal", "amount" -> "order.totalAmount";
                case "discount", "discountamount" -> "order.discount";
                case "shipping", "shippingcharges", "shippingfee", "deliverycharge" -> "order.shippingCharges";
                case "tax", "gst", "taxamount" -> "order.taxAmount";
                case "currency" -> "order.currency";
                case "address", "shippingaddress", "address1", "addressline1", "streetaddress" -> "shippingAddress.addressLine1";
                case "address2", "addressline2" -> "shippingAddress.addressLine2";
                case "house", "flat", "houseno", "flatno" -> "shippingAddress.houseFlatNumber";
                case "locality", "area", "sector", "colony" -> "shippingAddress.locality";
                case "landmark", "near" -> "shippingAddress.landmark";
                case "city", "town", "district" -> "shippingAddress.city";
                case "state", "province", "region" -> "shippingAddress.state";
                case "pincode", "pin", "zip", "zipcode", "postalcode", "deliverypincode" -> "shippingAddress.pincode";
                case "country" -> "shippingAddress.country";
                case "notes", "ordernotes", "remarks" -> "order.notes";
                case "instructions", "deliveryinstructions", "customerinstructions" -> "order.customerInstructions";
                default -> null;
            };
            if (guessed != null) {
                suggested.put(h, guessed);
            }
        }
        return suggested;
    }

    public static List<String> parseCsvLine(String line) {
        List<String> fields = new ArrayList<>();
        if (line == null) return fields;
        StringBuilder sb = new StringBuilder();
        boolean inQuotes = false;
        for (int i = 0; i < line.length(); i++) {
            char ch = line.charAt(i);
            if (ch == '"') {
                if (inQuotes && i + 1 < line.length() && line.charAt(i + 1) == '"') {
                    sb.append('"');
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (ch == ',' && !inQuotes) {
                fields.add(sb.toString());
                sb.setLength(0);
            } else {
                sb.append(ch);
            }
        }
        fields.add(sb.toString());
        return fields;
    }
}
