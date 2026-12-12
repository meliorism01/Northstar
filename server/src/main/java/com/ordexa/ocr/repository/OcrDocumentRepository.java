package com.ordexa.ocr.repository;

import com.ordexa.ocr.entity.OcrDocument;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

public interface OcrDocumentRepository extends JpaRepository<OcrDocument, UUID> {
    Optional<OcrDocument> findByIdAndMerchantId(UUID id, UUID merchantId);
    Optional<OcrDocument> findByMerchantIdAndSha256Checksum(UUID merchantId, String sha256Checksum);
    Optional<OcrDocument> findByScreenshotIdAndMerchantId(UUID screenshotId, UUID merchantId);
    Page<OcrDocument> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId, Pageable pageable);
}
