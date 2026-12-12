package com.ordexa.intake.validation;

import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * Extensible provider interface for external Indian PIN code / postal region verification.
 *
 * No external postal lookup API is invented by default; when no provider is configured,
 * syntactic 6-digit PIN validity remains distinct from external deliverability verification.
 */
public interface PincodeLookupProvider {

    record PincodeRegionInfo(String pinCode, String city, String state, boolean deliverable) {
    }

    Optional<PincodeRegionInfo> lookup(String pinCode);

    @Component
    class NoOpPincodeLookupProvider implements PincodeLookupProvider {
        @Override
        public Optional<PincodeRegionInfo> lookup(String pinCode) {
            return Optional.empty();
        }
    }
}
