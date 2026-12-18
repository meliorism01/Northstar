package com.ordexa.calling.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

class CallingIntentPolicyTest {
    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-18T09:00:00Z");
    private final CallingIntentPolicy policy = new CallingIntentPolicy();

    static Stream<String> cases() throws Exception {
        List<String> rows = new ArrayList<>();
        for (String split : List.of("development", "held-out")) {
            var lines = Files.readAllLines(Path.of("src/test/resources/calling/v2/" + split + ".tsv"));
            lines.stream().skip(1).forEach(line -> rows.add(split + "\t" + line));
        }
        assertThat(rows.stream().map(row -> row.substring(row.indexOf('\t'))).distinct().count())
                .isEqualTo(rows.size()).isGreaterThanOrEqualTo(100);
        return rows.stream();
    }

    @ParameterizedTest
    @MethodSource("cases")
    void multilingualAuthorization(String row) {
        String[] data = row.split("\t");
        String language = data[1].equals("en") ? "en-IN" : "hi-IN";
        String identity = switch (data[3]) {
            case "MATCH" -> "Test Buyer REF-1001";
            case "MISMATCH" -> "Test Buyer REF-1002";
            default -> "I refuse";
        };
        var turns = dialogue(language, identity, data[4].equals("[silence]") ? "" : data[4]);
        if (data[2].equals("IDENTITY")) turns = List.of(turns.get(0), new Turn(1, "CUSTOMER", data[4], language, null, NOW));
        var decision = policy.evaluate(proposal(Intent.valueOf(data[5]), turns), "Test Buyer", "REF-1001",
                language, NOW, true);
        assertThat(decision.decision().name()).isEqualTo(data[6]);
        assertThat(decision.reason()).isNotNull();
        assertThat(data[7]).contains("CANCEL", "ADDRESS", "CONTACT");
        assertThat(decision.applied()).isEqualTo(!data[7].contains("CONFIRM"));
        if (decision.applied()) assertThat(decision.reason().name()).isEqualTo("EXPLICIT_CONFIRMATION");
    }

    private List<Turn> dialogue(String language, String identity, String statement) {
        var questions = CallingIntentPolicy.QUESTIONS.get(language);
        return List.of(new Turn(0, "AGENT", questions.get(0), language, null, NOW),
                new Turn(1, "CUSTOMER", identity, language, null, NOW),
                new Turn(2, "AGENT", questions.get(1), language, null, NOW),
                new Turn(3, "CUSTOMER", statement, language, BigDecimal.ONE, NOW));
    }

    private OutcomeProposal proposal(Intent intent, List<Turn> turns) {
        return new OutcomeProposal("event", "CALL_COMPLETED", null, null, null, null, intent, null,
                null, null, null, false, null, turns, 2, null, null, "VOICE_SERVICE", null, "LIVE", NOW, null);
    }

    @Test
    void missingMisorderedLowConfidenceOrWrongStageCannotConfirm() {
        var good = dialogue("en-IN", "Test Buyer REF-1001", "Confirm my order");
        for (var invalid : List.of(
                new Turn(9, "CUSTOMER", "Confirm my order", "en-IN", null, NOW),
                new Turn(3, "AGENT", "Confirm my order", "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Confirm my order", "hi-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", null, null),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", null, NOW.minusSeconds(1)),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", null, NOW.plusSeconds(1)),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", new BigDecimal("0.89"), NOW),
                new Turn(2, "AGENT", "Do you agree to recording?", "en-IN", null, NOW))) {
            var turns = new ArrayList<>(good);
            turns.set(invalid.turnIndex() == 2 ? 2 : 3, invalid);
            var result = policy.evaluate(proposal(Intent.CONFIRMED, turns), "Test Buyer", "REF-1001", "en-IN", NOW, true);
            assertThat(result.reason().name()).isEqualTo(invalid.confidence() == null ? "INVALID_CONTEXT" : "LOW_CONFIDENCE");
            assertThat(result.applied()).isFalse();
        }
        for (var p : List.of(proposal(Intent.CONFIRMED, null), proposal(Intent.CONFIRMED, List.of()))) {
            assertThat(policy.evaluate(p, "", "", "en-IN", NOW, true).reason().name()).isEqualTo("NO_DIALOGUE");
        }
        var p = proposal(Intent.CONFIRMED, good);
        assertThat(policy.evaluate(p, null, "REF-1001", "en-IN", NOW, true).applied()).isFalse();
        assertThat(policy.evaluate(p, "", "REF-1001", "en-IN", NOW, true).applied()).isFalse();
        assertThat(policy.evaluate(p, "Test Buyer", "1", "en-IN", NOW, true).applied()).isFalse();
        assertThat(policy.evaluate(p, "Test Buyer", "REF-1001", "fr", NOW, true).applied()).isFalse();
    }

    @Test
    void agentDisclosedReferenceNaturalIdentityAndSelfCorrectionInvariants() {
        // 1. Order reference disclosed by agent cannot serve as verification evidence
        var disclosed = new ArrayList<>(dialogue("en-IN", "Test Buyer REF-1001", "Yes, confirm my order."));
        disclosed.set(0, new Turn(0, "AGENT",
                "Hello, I am an automated assistant calling about order REF-1001. State your name and reference.",
                "en-IN", null, NOW));
        var disclosedDecision = policy.evaluate(proposal(Intent.CONFIRMED, disclosed),
                "Test Buyer", "REF-1001", "en-IN", NOW, true);
        assertThat(disclosedDecision.applied()).isFalse();
        assertThat(disclosedDecision.reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");

        // 2. Natural spoken recipient verification with punctuation and EN/Hinglish/Devanagari framing passes
        for (String naturalId : List.of(
                "Test Buyer, REF-1001.",
                "My name is Test Buyer and my order reference is REF-1001.",
                "Haan ji, mera naam Test Buyer hai, order number REF-1001.",
                "नमस्ते, मेरा नाम Test Buyer है और ऑर्डर नंबर REF-1001 है।")) {
            String lang = naturalId.contains("मेरा") || naturalId.contains("mera") ? "hi-IN" : "en-IN";
            String confirm = lang.equals("hi-IN") ? "हाँ, मेरा ऑर्डर कन्फर्म कर दो।" : "Yes, please confirm my order.";
            var res = policy.evaluate(proposal(Intent.CONFIRMED, dialogue(lang, naturalId, confirm)),
                    "Test Buyer", "REF-1001", lang, NOW, true);
            assertThat(res.applied()).as(naturalId).isTrue();
            assertThat(res.reason().name()).isEqualTo("EXPLICIT_CONFIRMATION");
        }

        // 3. Negated or smuggled identity turns fail recipient verification
        for (String badId : List.of(
                "Main Test Buyer nahi hoon REF-1001",
                "Test Buyer REF-1001 REF-1002",
                "REF-1001 Test Buyer",
                "Test Buyer REF-1001?",
                "Test Buyer REF-1001 confirm my order")) {
            var res = policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", badId, "Yes, confirm my order.")),
                    "Test Buyer", "REF-1001", "en-IN", NOW, true);
            assertThat(res.applied()).as(badId).isFalse();
            assertThat(res.reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
        }

        // 4. Multi-turn bounded clarification & constructive customer self-correction (6 turns)
        var qEn = CallingIntentPolicy.QUESTIONS.get("en-IN");
        var intentClarified = List.of(
                new Turn(0, "AGENT", qEn.get(0), "en-IN", null, NOW),
                new Turn(1, "CUSTOMER", "Test Buyer, REF-1001.", "en-IN", null, NOW),
                new Turn(2, "AGENT", qEn.get(1), "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Yes", "en-IN", null, NOW),
                new Turn(4, "AGENT",
                        "Please state your decision in full words: say confirm my order, or tell us if you need our team to review.",
                        "en-IN", null, NOW),
                new Turn(5, "CUSTOMER", "Yes, confirm my order.", "en-IN", BigDecimal.ONE, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, intentClarified),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).applied()).isTrue();

        // 5. Cross-turn conflicting opposing claim in Turn 3 blocks confirmation in Turn 5
        for (String opposing : List.of("Cancel my order", "I refuse delivery", "Main Rohan nahi hoon")) {
            var crossTurnConflict = new ArrayList<>(intentClarified);
            crossTurnConflict.set(3, new Turn(3, "CUSTOMER", opposing, "en-IN", null, NOW));
            var conflictRes = policy.evaluate(proposal(Intent.CONFIRMED, crossTurnConflict),
                    "Test Buyer", "REF-1001", "en-IN", NOW, true);
            assertThat(conflictRes.applied()).as(opposing).isFalse();
            assertThat(conflictRes.reason().name()).isEqualTo("AMBIGUOUS_INTENT");
        }

        // 6. 6-turn identity clarification (self-corrected incomplete Turn 1 vs opposing Turn 1)
        var idClarified = List.of(
                new Turn(0, "AGENT", qEn.get(0), "en-IN", null, NOW),
                new Turn(1, "CUSTOMER", "Test Buyer", "en-IN", null, NOW),
                new Turn(2, "AGENT", CallingIntentPolicy.CLARIFY_IDENTITY.get("en-IN"), "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Sorry, Test Buyer REF-1001.", "en-IN", null, NOW),
                new Turn(4, "AGENT", qEn.get(1), "en-IN", null, NOW),
                new Turn(5, "CUSTOMER", "Yes, confirm my order.", "en-IN", BigDecimal.ONE, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, idClarified),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).applied()).isTrue();

        var idConflict = new ArrayList<>(idClarified);
        idConflict.set(1, new Turn(1, "CUSTOMER", "Wrong number, not the buyer", "en-IN", null, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, idConflict),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");

        var badSixTurn = new ArrayList<>(idClarified);
        badSixTurn.set(4, new Turn(4, "AGENT", "Unexpected prompt", "en-IN", null, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, badSixTurn),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("INVALID_CONTEXT");

        // 7. Punctuation-only name or reference edge cases fail recipient verification
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", "Test Buyer REF-1001", "Confirm my order")),
                "...", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", "REF-1001", "Confirm my order")),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", "Test Buyer REF-1001", "Confirm my order")),
                "Test Buyer", null, "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
    }
}
