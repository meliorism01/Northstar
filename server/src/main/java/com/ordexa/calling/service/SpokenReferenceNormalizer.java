package com.ordexa.calling.service;

import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Deterministic, non-fuzzy normalization for spoken alphanumeric order references
 * across English, Hindi, Hinglish, and Devanagari transcripts.
 *
 * Security invariants:
 * - Never fuzzy-matches wrong digits or wrong letters (100% character/digit equality required).
 * - Only normalizes multi-token spoken references when canonical alphanumeric skeleton has >= 6 chars and >= 1 digit.
 * - Rejects partial matches or trailing unapproved tokens.
 */
final class SpokenReferenceNormalizer {

    record SpanMatch(int startIndex, int endIndex) {}

    private record Atom(String chars, int consumed, boolean separator, boolean ambiguousFraming, boolean prefixOnly, boolean compactWithDigits) {}

    private static final Pattern COMPACT_ALNUM_TOKEN = Pattern.compile("^[a-z0-9]+(?:-[a-z0-9]+)*$");
    private static final Pattern SHORT_PREFIX_TOKEN = Pattern.compile("^[a-z]{2,5}$");
    private static final Pattern ALL_DIGITS_TOKEN = Pattern.compile("^\\d+$");

    private static final Set<String> SPOKEN_SEPARATORS = Set.of(
            "-", "dash", "hyphen", "minus", "slash", "डैश", "हाइफ़न", "हाइफन");

    private static final Set<String> COMPOUND_PILOT_TOKENS = Set.of("pilot", "पायलट");
    private static final Set<String> COMPOUND_ORD_SUBTOKENS = Set.of("ord", "order", "ऑर्डर", "आर्डर");

    private static final Map<String, Integer> REPEAT_MULTIPLIERS = Map.of(
            "double", 2, "डबल", 2,
            "triple", 3, "ट्रिपल", 3);

    private static final Map<String, Integer> TENS_BASE = Map.of(
            "twenty", 20, "thirty", 30, "forty", 40, "fifty", 50,
            "sixty", 60, "seventy", 70, "eighty", 80, "ninety", 90);

    private static final Map<String, String> SINGLE_DIGIT_WORDS;
    private static final Map<String, String> TWO_DIGIT_WORDS;
    private static final Map<String, String> SPOKEN_LETTERS;

    static {
        Map<String, String> digits = new HashMap<>();
        putAll(digits, "0", "zero", "oh", "shunya", "shoonya", "sifar", "शून्य", "सिफर", "ज़ीरो", "जीरो");
        putAll(digits, "1", "one", "ek", "एक", "वन");
        putAll(digits, "2", "two", "do", "दो", "टू");
        putAll(digits, "3", "three", "teen", "तीन", "थ्री");
        putAll(digits, "4", "four", "char", "chaar", "चार", "फ़ोर", "फोर");
        putAll(digits, "5", "five", "panch", "paanch", "पाँच", "पांच", "फ़ाइव", "फाइव");
        putAll(digits, "6", "six", "chhe", "cheh", "chhah", "छह", "छः", "सिक्स");
        putAll(digits, "7", "seven", "saat", "sat", "सात", "सेवन");
        putAll(digits, "8", "eight", "aath", "ath", "आठ", "एट");
        putAll(digits, "9", "nine", "nau", "नौ", "नाइन");
        SINGLE_DIGIT_WORDS = Map.copyOf(digits);

        Map<String, String> twoDigits = new HashMap<>();
        putAll(twoDigits, "10", "ten", "das", "दस");
        putAll(twoDigits, "11", "eleven", "gyarah", "ग्यारह");
        putAll(twoDigits, "12", "twelve", "barah", "बारह");
        putAll(twoDigits, "13", "thirteen", "terah", "तेरह");
        putAll(twoDigits, "14", "fourteen", "chaudah", "चौदह");
        putAll(twoDigits, "15", "fifteen", "pandrah", "पंद्रह");
        putAll(twoDigits, "16", "sixteen", "solah", "सोलह");
        putAll(twoDigits, "17", "seventeen", "satrah", "सत्रह");
        putAll(twoDigits, "18", "eighteen", "atharah", "अठारह");
        putAll(twoDigits, "19", "nineteen", "unnis", "उन्नीस");
        putAll(twoDigits, "20", "twenty", "bees", "बीस");
        putAll(twoDigits, "30", "thirty", "tees", "तीस");
        putAll(twoDigits, "40", "forty", "chalis", "चालीस");
        putAll(twoDigits, "50", "fifty", "pachas", "पचास");
        putAll(twoDigits, "60", "sixty", "saath", "साठ");
        putAll(twoDigits, "70", "seventy", "sattar", "सत्तर");
        putAll(twoDigits, "80", "eighty", "assi", "अस्सी");
        putAll(twoDigits, "90", "ninety", "nabbe", "नब्बे");
        TWO_DIGIT_WORDS = Map.copyOf(twoDigits);

        Map<String, String> letters = new HashMap<>();
        putAll(letters, "a", "a", "ए");
        putAll(letters, "b", "b", "bee", "बी");
        putAll(letters, "c", "c", "see", "सी");
        putAll(letters, "d", "d", "dee", "डी");
        putAll(letters, "e", "e", "ई");
        putAll(letters, "f", "f", "ef", "एफ़", "एफ");
        putAll(letters, "g", "g", "jee", "जी");
        putAll(letters, "h", "h", "aitch", "एच");
        putAll(letters, "i", "i", "आई");
        putAll(letters, "j", "j", "jay", "जे");
        putAll(letters, "k", "k", "kay", "के");
        putAll(letters, "l", "l", "el", "एल");
        putAll(letters, "m", "m", "em", "एम");
        putAll(letters, "n", "n", "en", "एन");
        putAll(letters, "o", "o", "ओ");
        putAll(letters, "p", "p", "pee", "पी");
        putAll(letters, "q", "q", "cue", "क्यू");
        putAll(letters, "r", "r", "ar", "आर");
        putAll(letters, "s", "s", "es", "एस");
        putAll(letters, "t", "t", "tee", "टी");
        putAll(letters, "u", "u", "यू");
        putAll(letters, "v", "v", "vee", "वी");
        putAll(letters, "w", "w", "doubleu", "डब्ल्यू");
        putAll(letters, "x", "x", "ex", "एक्स");
        putAll(letters, "y", "y", "why", "वाई");
        putAll(letters, "z", "z", "zed", "zee", "ज़ेड", "जेड");
        SPOKEN_LETTERS = Map.copyOf(letters);
    }

    private SpokenReferenceNormalizer() {}

    private static void putAll(Map<String, String> map, String value, String... keys) {
        for (String key : keys) {
            map.put(key, value);
        }
    }

    static String replaceDevanagariDigits(String raw) {
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char ch = raw.charAt(i);
            if (ch >= '०' && ch <= '९') {
                sb.append((char) ('0' + (ch - '०')));
            } else {
                sb.append(ch);
            }
        }
        return sb.toString();
    }

    static String canonicalSkeleton(String cleanRef) {
        String normalized = replaceDevanagariDigits(cleanRef).toLowerCase(Locale.ROOT);
        StringBuilder sb = new StringBuilder(normalized.length());
        for (int i = 0; i < normalized.length(); i++) {
            char c = normalized.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    static boolean hasDigit(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '0' && c <= '9') return true;
        }
        return false;
    }

    static SpanMatch matchTargetReference(List<String> tokens, int startFrom, String cleanRef, Set<String> framingWords) {
        String exactToken = replaceDevanagariDigits(cleanRef).toLowerCase(Locale.ROOT);
        for (int i = startFrom; i < tokens.size(); i++) {
            if (tokens.get(i).equals(exactToken)) {
                return new SpanMatch(i, i + 1);
            }
        }
        String skeleton = canonicalSkeleton(cleanRef);
        if (skeleton.length() < 6 || !hasDigit(skeleton)) {
            return null;
        }
        for (int i = startFrom; i < tokens.size(); i++) {
            SpanMatch span = matchAt(tokens, i, skeleton, framingWords);
            if (span != null) {
                return span;
            }
        }
        return null;
    }

    private static SpanMatch matchAt(List<String> tokens, int startIndex, String targetSkeleton, Set<String> framingWords) {
        StringBuilder acc = new StringBuilder();
        int idx = startIndex;
        boolean seenCompactWithDigits = false;
        while (idx < tokens.size()) {
            Atom atom = consumeAtom(tokens, idx, framingWords, acc.toString());
            if (atom == null) break;
            if (acc.isEmpty() && (atom.separator() || atom.ambiguousFraming())) break;
            if (atom.prefixOnly() && !acc.isEmpty()) break;
            if (atom.compactWithDigits() && (seenCompactWithDigits || (acc.length() >= 6 && hasDigit(acc.toString())))) break;
            acc.append(atom.chars());
            if (atom.compactWithDigits()) seenCompactWithDigits = true;
            idx += atom.consumed();
            if (!targetSkeleton.startsWith(acc.toString())) {
                return null;
            }
            if (acc.length() == targetSkeleton.length()) {
                return new SpanMatch(startIndex, idx);
            }
        }
        return null;
    }

    private static Atom consumeAtom(List<String> tokens, int index, Set<String> framingWords, String currentAcc) {
        String tok = tokens.get(index);
        if (SPOKEN_SEPARATORS.contains(tok)) {
            return new Atom("", 1, true, false, false, false);
        }
        if (currentAcc.isEmpty() && COMPOUND_PILOT_TOKENS.contains(tok) && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1);
            if (SPOKEN_SEPARATORS.contains(next) || COMPOUND_ORD_SUBTOKENS.contains(next)
                    || SINGLE_DIGIT_WORDS.containsKey(next) || TWO_DIGIT_WORDS.containsKey(next)
                    || REPEAT_MULTIPLIERS.containsKey(next) || "o".equals(SPOKEN_LETTERS.get(next))
                    || ALL_DIGITS_TOKEN.matcher(next).matches()
                    || next.startsWith("ord-") || (next.startsWith("ord") && hasDigit(next))) {
                return new Atom("pilot", 1, false, false, true, false);
            }
        }
        if ("pilot".equals(currentAcc) && COMPOUND_ORD_SUBTOKENS.contains(tok) && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1);
            if (SPOKEN_SEPARATORS.contains(next) || SINGLE_DIGIT_WORDS.containsKey(next)
                    || TWO_DIGIT_WORDS.containsKey(next) || REPEAT_MULTIPLIERS.containsKey(next)
                    || ALL_DIGITS_TOKEN.matcher(next).matches()) {
                return new Atom("ord", 1, false, false, false, false);
            }
        }
        Integer repeat = REPEAT_MULTIPLIERS.get(tok);
        if (repeat != null && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1);
            String singleDigit = SINGLE_DIGIT_WORDS.get(next);
            if (singleDigit == null && next.length() == 1 && next.charAt(0) >= '0' && next.charAt(0) <= '9') {
                singleDigit = next;
            }
            if (singleDigit != null) {
                return new Atom(singleDigit.repeat(repeat), 2, false, false, false, false);
            }
            String singleLetter = SPOKEN_LETTERS.get(next);
            if (singleLetter != null) {
                return new Atom(singleLetter.repeat(repeat), 2, false, false, false, false);
            }
            return null;
        }
        Integer tens = TENS_BASE.get(tok);
        if (tens != null && index + 1 < tokens.size()) {
            String unit = SINGLE_DIGIT_WORDS.get(tokens.get(index + 1));
            if (unit != null && !"0".equals(unit)) {
                return new Atom(String.valueOf(tens + Integer.parseInt(unit)), 2, false, false, false, false);
            }
        }
        String singleDigit = SINGLE_DIGIT_WORDS.get(tok);
        if (singleDigit == null && tok.length() == 1 && tok.charAt(0) >= '0' && tok.charAt(0) <= '9') {
            singleDigit = tok;
        }
        if (singleDigit != null) {
            return new Atom(singleDigit, 1, false, false, false, false);
        }
        String twoDigit = TWO_DIGIT_WORDS.get(tok);
        if (twoDigit != null) {
            return new Atom(twoDigit, 1, false, false, false, false);
        }
        String letter = SPOKEN_LETTERS.get(tok);
        if (letter != null) {
            return new Atom(letter, 1, false, framingWords.contains(tok), false, false);
        }
        if (COMPACT_ALNUM_TOKEN.matcher(tok).matches() && !framingWords.contains(tok) && hasDigit(tok)) {
            return new Atom(tok.replace("-", ""), 1, false, false, false, true);
        }
        if (SHORT_PREFIX_TOKEN.matcher(tok).matches()
                && (!framingWords.contains(tok) || "ref".equals(tok))
                && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1);
            if (SPOKEN_SEPARATORS.contains(next) || SINGLE_DIGIT_WORDS.containsKey(next)
                    || TWO_DIGIT_WORDS.containsKey(next) || REPEAT_MULTIPLIERS.containsKey(next)
                    || ALL_DIGITS_TOKEN.matcher(next).matches()) {
                return new Atom(tok, 1, false, false, true, false);
            }
        }
        return null;
    }
}
