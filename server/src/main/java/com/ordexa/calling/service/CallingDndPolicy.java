package com.ordexa.calling.service;

import com.ordexa.calling.dto.OutcomeProposal.CallbackPreference;
import java.time.DateTimeException;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.regex.Pattern;

/**
 * Merchant quiet-hours calling window policy (default 21:00–09:05 Asia/Kolkata),
 * callback slot scheduler, and E.164 phone normalization / masking utilities.
 *
 * <p>Note: Enforces configured application-level quiet hours and merchant timezone
 * boundaries only; scheduling logic alone does not constitute telecom regulatory
 * or carrier-registry DND compliance.
 */
public final class CallingDndPolicy {

    public static final ZoneId DEFAULT_ZONE = ZoneId.of("Asia/Kolkata");
    private static final Pattern INDIAN_MOBILE_E164 = Pattern.compile("^\\+91[6-9]\\d{9}$");
    private static final Pattern INTERNATIONAL_E164 = Pattern.compile("^\\+[1-9]\\d{7,14}$");

    private CallingDndPolicy() {
    }

    public static ZoneId validateZoneId(String rawZoneId) {
        if (rawZoneId == null || rawZoneId.isBlank()) {
            throw new IllegalArgumentException("Merchant timezone must not be blank");
        }
        try {
            return ZoneId.of(rawZoneId.trim());
        } catch (DateTimeException ex) {
            throw new IllegalArgumentException("Unsupported IANA timezone: " + rawZoneId.trim(), ex);
        }
    }

    public static ZoneId resolveZoneOrDefault(String rawZoneId) {
        if (rawZoneId == null || rawZoneId.isBlank()) {
            return DEFAULT_ZONE;
        }
        try {
            return ZoneId.of(rawZoneId.trim());
        } catch (DateTimeException ignored) {
            return DEFAULT_ZONE;
        }
    }

    public static void validateWindowBounds(int dndStartHour, int dndEndHour, int dndResumeMinute) {
        if (dndStartHour < 0 || dndStartHour > 23) {
            throw new IllegalArgumentException("dndStartHour must be between 0 and 23");
        }
        if (dndEndHour < 0 || dndEndHour > 23) {
            throw new IllegalArgumentException("dndEndHour must be between 0 and 23");
        }
        if (dndResumeMinute < 0 || dndResumeMinute > 59) {
            throw new IllegalArgumentException("dndResumeMinute must be between 0 and 59");
        }
    }

    public static String normalizeToE164(String rawPhone) {
        if (rawPhone == null || rawPhone.isBlank()) {
            return null;
        }
        String s = rawPhone.trim().replaceAll("[\\s\\-().]", "");
        if (s.startsWith("+")) {
            if (s.startsWith("+91")) {
                return INDIAN_MOBILE_E164.matcher(s).matches() ? s : null;
            }
            return INTERNATIONAL_E164.matcher(s).matches() ? s : null;
        }
        if (s.startsWith("0") && s.length() == 11) {
            s = s.substring(1);
        }
        if (s.length() == 10 && s.charAt(0) >= '6' && s.charAt(0) <= '9' && s.chars().allMatch(Character::isDigit)) {
            return "+91" + s;
        }
        if (s.startsWith("91")) {
            String candidate = "+" + s;
            return INDIAN_MOBILE_E164.matcher(candidate).matches() ? candidate : null;
        }
        if (s.length() > 10 && s.charAt(0) >= '1' && s.charAt(0) <= '9' && s.chars().allMatch(Character::isDigit)) {
            String candidate = "+" + s;
            return INTERNATIONAL_E164.matcher(candidate).matches() ? candidate : null;
        }
        return null;
    }

    public static boolean isRoutablePhone(String rawPhone) {
        return normalizeToE164(rawPhone) != null;
    }

    public static boolean isInDndWindow(
            OffsetDateTime utcWhen,
            int dndStartHourIst,
            int dndEndHourIst,
            int dndResumeMinuteIst) {
        return isInDndWindow(utcWhen, DEFAULT_ZONE, dndStartHourIst, dndEndHourIst, dndResumeMinuteIst);
    }

    public static boolean isInDndWindow(
            OffsetDateTime when,
            ZoneId merchantZone,
            int dndStartHour,
            int dndEndHour,
            int dndResumeMinute) {
        validateWindowBounds(dndStartHour, dndEndHour, dndResumeMinute);
        ZoneId zone = merchantZone != null ? merchantZone : DEFAULT_ZONE;
        ZonedDateTime local = when.atZoneSameInstant(zone);
        int h = local.getHour();
        int m = local.getMinute();

        if (dndStartHour == dndEndHour) {
            return dndResumeMinute > 0 && h == dndEndHour && m < dndResumeMinute;
        }
        if (dndStartHour > dndEndHour) {
            // Overnight quiet window crossing midnight (e.g., 21:00 -> 09:05, or 22:00 -> 00:00)
            if (h >= dndStartHour) {
                return true;
            }
            if (h < dndEndHour) {
                return true;
            }
            return h == dndEndHour && m < dndResumeMinute;
        }
        // Same-day quiet window within one calendar day (e.g., 00:00 -> 09:05 or 13:00 -> 15:00)
        if (h < dndStartHour) {
            return false;
        }
        if (h < dndEndHour) {
            return true;
        }
        return h == dndEndHour && m < dndResumeMinute;
    }

    public static OffsetDateTime adjustForDnd(
            OffsetDateTime targetWhen,
            int dndStartHourIst,
            int dndEndHourIst,
            int dndResumeMinuteIst) {
        return adjustForDnd(targetWhen, DEFAULT_ZONE, dndStartHourIst, dndEndHourIst, dndResumeMinuteIst);
    }

    public static OffsetDateTime adjustForDnd(
            OffsetDateTime targetWhen,
            ZoneId merchantZone,
            int dndStartHour,
            int dndEndHour,
            int dndResumeMinute) {
        ZoneId zone = merchantZone != null ? merchantZone : DEFAULT_ZONE;
        if (!isInDndWindow(targetWhen, zone, dndStartHour, dndEndHour, dndResumeMinute)) {
            return targetWhen;
        }
        ZonedDateTime local = targetWhen.atZoneSameInstant(zone);
        boolean wrapsToNextDay = dndStartHour > dndEndHour && local.getHour() >= dndStartHour;
        ZonedDateTime resumeDate = wrapsToNextDay ? local.plusDays(1) : local;
        ZonedDateTime nextSafe = resumeDate
                .withHour(dndEndHour)
                .withMinute(dndResumeMinute)
                .withSecond(0)
                .withNano(0);
        return nextSafe.toOffsetDateTime();
    }

    public static OffsetDateTime resolveCallbackSlot(
            OffsetDateTime now,
            CallbackPreference preference,
            OffsetDateTime explicitScheduledAt,
            int fallbackBackoffMinutes,
            int dndStartHourIst,
            int dndEndHourIst,
            int dndResumeMinuteIst) {
        return resolveCallbackSlot(
                now,
                DEFAULT_ZONE,
                preference,
                explicitScheduledAt,
                fallbackBackoffMinutes,
                dndStartHourIst,
                dndEndHourIst,
                dndResumeMinuteIst);
    }

    public static OffsetDateTime resolveCallbackSlot(
            OffsetDateTime now,
            ZoneId merchantZone,
            CallbackPreference preference,
            OffsetDateTime explicitScheduledAt,
            int fallbackBackoffMinutes,
            int dndStartHour,
            int dndEndHour,
            int dndResumeMinute) {
        validateWindowBounds(dndStartHour, dndEndHour, dndResumeMinute);
        ZoneId zone = merchantZone != null ? merchantZone : DEFAULT_ZONE;
        if (explicitScheduledAt != null) {
            OffsetDateTime base = explicitScheduledAt.isBefore(now) ? now.plusMinutes(1) : explicitScheduledAt;
            return adjustForDnd(base, zone, dndStartHour, dndEndHour, dndResumeMinute);
        }
        ZonedDateTime nowLocal = now.atZoneSameInstant(zone);
        CallbackPreference pref = preference != null ? preference : CallbackPreference.LATER;
        OffsetDateTime candidate = switch (pref) {
            case MORNING -> {
                int hour = (dndStartHour > dndEndHour || dndStartHour == 0)
                        ? Math.max(dndEndHour, 9)
                        : 9;
                int minute = hour == dndEndHour ? Math.max(30, dndResumeMinute) : 30;
                ZonedDateTime slot = nowLocal.withHour(hour).withMinute(minute).withSecond(0).withNano(0);
                if (!slot.isAfter(nowLocal.plusMinutes(5))) {
                    slot = slot.plusDays(1);
                }
                yield slot.toOffsetDateTime();
            }
            case AFTERNOON -> {
                ZonedDateTime slot = nowLocal.withHour(14).withMinute(0).withSecond(0).withNano(0);
                if (!slot.isAfter(nowLocal.plusMinutes(5))) {
                    slot = slot.plusDays(1);
                }
                yield slot.toOffsetDateTime();
            }
            case EVENING -> {
                int eveningHour = 18;
                if (dndStartHour > dndEndHour && dndStartHour > 12) {
                    eveningHour = Math.min(18, dndStartHour - 1);
                }
                ZonedDateTime slot = nowLocal.withHour(eveningHour).withMinute(0).withSecond(0).withNano(0);
                if (!slot.isAfter(nowLocal.plusMinutes(5))) {
                    slot = slot.plusDays(1);
                }
                yield slot.toOffsetDateTime();
            }
            case LATER -> now.plusMinutes(Math.max(5, fallbackBackoffMinutes));
        };
        return adjustForDnd(candidate, zone, dndStartHour, dndEndHour, dndResumeMinute);
    }

    public static String maskPhone(String phone) {
        if (phone == null || phone.length() < 7) {
            return "****";
        }
        if (phone.startsWith("+91") && phone.length() == 13) {
            return "+91 " + phone.substring(3, 5) + "••••" + phone.substring(9);
        }
        int keepEnd = Math.min(4, phone.length());
        return phone.substring(0, Math.min(4, phone.length() - keepEnd))
                + "••••"
                + phone.substring(phone.length() - keepEnd);
    }
}
