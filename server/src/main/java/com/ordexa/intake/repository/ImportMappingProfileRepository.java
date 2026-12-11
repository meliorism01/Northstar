package com.ordexa.intake.repository;

import com.ordexa.intake.entity.ImportMappingProfile;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ImportMappingProfileRepository extends JpaRepository<ImportMappingProfile, UUID> {
    List<ImportMappingProfile> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId);
    Optional<ImportMappingProfile> findByIdAndMerchantId(UUID id, UUID merchantId);
    Optional<ImportMappingProfile> findByMerchantIdAndProfileNameIgnoreCase(UUID merchantId, String profileName);
}
