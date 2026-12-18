package com.ordexa.calling.service;

import static com.ordexa.calling.dto.OutcomeDecision.Category.*;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.*;

import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;

/** Closed grammar for one uninterrupted exchange. No substring or polarity inference. */
@Component
public class CallingIntentPolicy {
    static final Map<String, List<String>> QUESTIONS = Map.of(
            "en-IN", List.of(
                    "Hello, I am an automated assistant. This call may be recorded. If you placed an order, please state your full name and order reference, in that order. Never share an OTP or payment details.",
                    "Do you want to confirm that order and accept cash on delivery? Please state your decision explicitly."),
            "hi-IN", List.of(
                    "नमस्ते, मैं एक स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। अगर आपने ऑर्डर किया है तो अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या भुगतान की जानकारी न दें।",
                    "क्या आप उसी ऑर्डर को कन्फर्म करके डिलीवरी पर नकद भुगतान करना चाहते हैं? अपना निर्णय साफ़ बताइए।"));

    private static final Set<String> CONFIRM = Set.of(
            "yes, confirm my order", "yes confirm my order", "confirm my order",
            "i confirm my order", "please confirm my order", "i confirm this order",
            "haan ji, order confirm kar dijiye", "haan ji order confirm kar dijiye",
            "order bhej do", "mera order confirm kar do", "order confirm kar dijiye",
            "हाँ जी, ऑर्डर कन्फर्म कर दीजिए", "ऑर्डर भेज दो", "मेरा ऑर्डर कन्फर्म कर दो",
            "मैं अपना ऑर्डर कन्फर्म करता हूँ", "मैं अपना ऑर्डर कन्फर्म करती हूँ");

    public OutcomeDecision evaluate(OutcomeProposal p, String name, String reference,
                                    String language, OffsetDateTime startedAt, boolean allowConfirm) {
        if (Boolean.TRUE.equals(p.customerOptOut())) return review(p, OPT_OUT_REVIEW);
        return switch (p.outcome()) {
            case WRONG_RECIPIENT -> review(p, WRONG_RECIPIENT);
            case CALLBACK_REQUESTED -> review(p, CALLBACK_PREFERENCE);
            case ADDRESS_CHANGE_REQUESTED -> review(p, ADDRESS_REVIEW);
            case HUMAN_ESCALATION -> review(p, SUPPORT_REQUEST);
            case UNCERTAIN -> clarify(p, AMBIGUOUS_INTENT);
            case NO_ANSWER, BUSY, INVALID_NUMBER, CALL_FAILED ->
                    OutcomeDecision.of(p, AUTHORIZED, TELEPHONY_RESULT);
            case CONFIRMED, CANCELLATION_REQUESTED, REJECTED ->
                    commercial(p, name, reference, language, startedAt, allowConfirm);
        };
    }

    private OutcomeDecision commercial(OutcomeProposal p, String name, String reference, String language,
                                       OffsetDateTime startedAt, boolean allowConfirm) {
        var turns = p.transcriptTurns();
        if (turns == null || turns.isEmpty()) return review(p, NO_DIALOGUE);
        var questions = QUESTIONS.get(language);
        if (questions == null || turns.size() != 4) return clarify(p, INVALID_CONTEXT);
        OffsetDateTime previous = startedAt;
        for (int i = 0; i < turns.size(); i++) {
            var turn = turns.get(i);
            boolean agent = i % 2 == 0;
            if (turn.turnIndex() != i || !(agent ? "AGENT" : "CUSTOMER").equals(turn.role())
                    || !language.equals(turn.language()) || turn.occurredAt() == null
                    || turn.occurredAt().isBefore(previous) || turn.occurredAt().isAfter(p.occurredAt())
                    || (agent && !questions.get(i / 2).equals(turn.text()))) {
                return clarify(p, INVALID_CONTEXT);
            }
            if (turn.confidence() != null && turn.confidence().compareTo(new BigDecimal("0.90")) < 0) {
                return clarify(p, LOW_CONFIDENCE);
            }
            previous = turn.occurredAt();
        }
        // Knowledge of a non-disclosed reference plus full name, on the original dialled number.
        if (name == null || name.isBlank() || reference.length() < 6
                || !(name.strip() + " " + reference).equalsIgnoreCase(turns.get(1).text().strip())) {
            return review(p, RECIPIENT_UNVERIFIED);
        }
        String response = turns.get(3).text().strip().toLowerCase(Locale.ROOT).replaceFirst("[.!।]$", "");
        if (p.outcome() == Intent.CANCELLATION_REQUESTED) {
            return Set.of("cancel my order", "order cancel kar do", "ऑर्डर कैंसिल कर दो").contains(response)
                    ? review(p, CANCELLATION_NEEDS_ASSURANCE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (p.outcome() == Intent.REJECTED) {
            return Set.of("i refuse delivery", "i did not place this order", "nahi, mujhe order nahi chahiye",
                    "मुझे यह ऑर्डर नहीं चाहिए").contains(response)
                    ? review(p, DELIVERY_DISPUTE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (!CONFIRM.contains(response)) return clarify(p, AMBIGUOUS_INTENT);
        if (!allowConfirm) return review(p, POLICY_DISABLED);
        return OutcomeDecision.of(p, AUTHORIZED, EXPLICIT_CONFIRMATION);
    }

    private static OutcomeDecision review(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_HUMAN_REVIEW, reason);
    }

    private static OutcomeDecision clarify(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_CLARIFICATION, reason);
    }
}
