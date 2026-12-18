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
                null, null, null, false, null, turns, 2, null, null, "VOICE_SERVICE", "LIVE", NOW, null);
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
}
