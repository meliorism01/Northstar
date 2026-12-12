package com.ordexa.intake.validation;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalAddressData;
import com.ordexa.intake.model.IntakeEnums.FieldVerificationState;
import com.ordexa.intake.validation.CanonicalValidationDtos.FieldValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.ValidationIssueItem;
import com.ordexa.intake.validation.PincodeLookupProvider.PincodeRegionInfo;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

@Service
public class AddressValidationService {

    private static final Pattern INDIAN_PINCODE = Pattern.compile("^[1-9][0-9]{5}$");

    private final PincodeLookupProvider pincodeLookupProvider;

    public AddressValidationService(PincodeLookupProvider pincodeLookupProvider) {
        this.pincodeLookupProvider = pincodeLookupProvider;
    }

    public void validate(
            CanonicalAddressData addr,
            String sourceLabel,
            Double aiConfidence,
            boolean isAiExtracted,
            List<ValidationIssueItem> errors,
            List<ValidationIssueItem> warnings,
            List<FieldValidationResultDto> fieldResults) {

        if (addr == null) {
            errors.add(new ValidationIssueItem(
                    "AddressValidationService",
                    "shippingAddress",
                    "ADDRESS_MISSING",
                    "Shipping address is missing.",
                    "HIGH"));
            return;
        }

        boolean hasLine1 = addr.addressLine1() != null && !addr.addressLine1().isBlank();
        boolean hasCity = addr.city() != null && !addr.city().isBlank();
        boolean hasState = addr.state() != null && !addr.state().isBlank();
        boolean hasLandmark = addr.landmark() != null && !addr.landmark().isBlank();
        String pin = addr.pincode() != null ? addr.pincode().trim() : null;

        if (!hasLine1) {
            errors.add(new ValidationIssueItem(
                    "AddressValidationService",
                    "shippingAddress.addressLine1",
                    "ADDRESS_LINE1_MISSING",
                    "Street / house address line 1 is missing.",
                    "HIGH"));
            fieldResults.add(new FieldValidationResultDto(
                    "shippingAddress.addressLine1", null, null, FieldVerificationState.NEEDS_REVIEW,
                    sourceLabel, aiConfidence, true, "Missing address line 1"));
        } else {
            fieldResults.add(new FieldValidationResultDto(
                    "shippingAddress.addressLine1", addr.addressLine1(), addr.addressLine1().trim(),
                    FieldVerificationState.DETERMINISTICALLY_VALIDATED,
                    sourceLabel, aiConfidence, isAiExtracted, "Address line present (physical deliverability unverified)"));
        }

        if (!hasCity) {
            warnings.add(new ValidationIssueItem(
                    "AddressValidationService", "shippingAddress.city", "CITY_MISSING", "City is missing.", "MEDIUM"));
        }
        if (!hasState) {
            warnings.add(new ValidationIssueItem(
                    "AddressValidationService", "shippingAddress.state", "STATE_MISSING", "State is missing.", "MEDIUM"));
        }
        if (!hasLandmark) {
            warnings.add(new ValidationIssueItem(
                    "AddressValidationService", "shippingAddress.landmark", "LANDMARK_MISSING", "Landmark is missing for Indian COD/last-mile delivery.", "MEDIUM"));
        }

        if (pin == null || pin.isBlank()) {
            errors.add(new ValidationIssueItem(
                    "AddressValidationService",
                    "shippingAddress.pincode",
                    "PINCODE_MISSING",
                    "6-digit Indian PIN code is missing.",
                    "HIGH"));
            fieldResults.add(new FieldValidationResultDto(
                    "shippingAddress.pincode", null, null, FieldVerificationState.NEEDS_REVIEW,
                    sourceLabel, aiConfidence, true, "Missing PIN code"));
        } else if (!INDIAN_PINCODE.matcher(pin).matches()) {
            errors.add(new ValidationIssueItem(
                    "AddressValidationService",
                    "shippingAddress.pincode",
                    "PINCODE_INVALID",
                    "PIN code '" + pin + "' is not a valid 6-digit Indian PIN code.",
                    "HIGH"));
            fieldResults.add(new FieldValidationResultDto(
                    "shippingAddress.pincode", pin, null, FieldVerificationState.NEEDS_REVIEW,
                    sourceLabel, aiConfidence, true, "Invalid PIN syntax"));
        } else {
            Optional<PincodeRegionInfo> region = pincodeLookupProvider.lookup(pin);
            FieldVerificationState state = region.isPresent()
                    ? FieldVerificationState.EXTERNALLY_VERIFIED
                    : FieldVerificationState.DETERMINISTICALLY_VALIDATED;
            String note = region.isPresent()
                    ? "Verified via postal lookup (" + region.get().city() + ", " + region.get().state() + ")."
                    : "Syntactically valid 6-digit Indian PIN; external postal deliverability not verified.";
            fieldResults.add(new FieldValidationResultDto(
                    "shippingAddress.pincode", pin, pin, state,
                    sourceLabel, aiConfidence, isAiExtracted, note));
        }
    }
}
