package com.ordexa.ai.service;

import com.ordexa.ai.dto.AiDtos.ReconstructedMessageDto;
import com.ordexa.intake.entity.WhatsAppConversationScreenshot;
import com.ordexa.intake.repository.WhatsAppConversationScreenshotRepository;
import com.ordexa.ocr.dto.OcrDtos.OcrExtractedTextRegionDto;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import com.ordexa.ocr.entity.OcrDocument;
import com.ordexa.ocr.mapper.OcrResultMapper;
import com.ordexa.ocr.repository.OcrDocumentRepository;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

/**
 * Reconstructs ordered conversational messages from OCR bounding-box regions
 * or raw WhatsApp text exports prior to Qwen3-VL inference.
 *
 * Strict invariants:
 *   - Never fabricates speaker identities or timestamps.
 *   - Marks uncertain speaker attribution as {@code UNKNOWN} with {@code ambiguousSpeaker=true}.
 *   - Preserves original extracted text, OCR confidence, and screenshot/region references.
 */
@Service
public class ConversationReconstructionService {

    private static final Pattern TEXT_EXPORT_LINE = Pattern.compile(
            "^(?:\\[?(\\d{1,2}/\\d{1,2}/\\d{2,4},?\\s+\\d{1,2}:\\d{2}(?:\\s?[AaPp][Mm])?)\\]?\\s*-?\\s*)?([^:]{1,40}):\\s+(.+)$");

    private final WhatsAppConversationScreenshotRepository screenshotRepository;
    private final OcrDocumentRepository ocrDocumentRepository;
    private final OcrResultMapper ocrResultMapper;

    public ConversationReconstructionService(
            WhatsAppConversationScreenshotRepository screenshotRepository,
            OcrDocumentRepository ocrDocumentRepository,
            OcrResultMapper ocrResultMapper) {
        this.screenshotRepository = screenshotRepository;
        this.ocrDocumentRepository = ocrDocumentRepository;
        this.ocrResultMapper = ocrResultMapper;
    }

    public List<ReconstructedMessageDto> reconstructFromConversationScreenshots(UUID merchantId, UUID conversationId) {
        List<WhatsAppConversationScreenshot> screenshots = screenshotRepository
                .findByConversationIdAndMerchantIdOrderBySequenceIndexAsc(conversationId, merchantId);

        List<ReconstructedMessageDto> reconstructed = new ArrayList<>();
        int msgSeq = 1;

        for (WhatsAppConversationScreenshot shot : screenshots) {
            OcrDocument doc = ocrDocumentRepository.findByScreenshotIdAndMerchantId(shot.getId(), merchantId)
                    .orElseGet(() -> shot.getSha256Checksum() != null
                            ? ocrDocumentRepository
                                    .findByMerchantIdAndSha256Checksum(merchantId, shot.getSha256Checksum())
                                    .orElse(null)
                            : null);
            if (doc == null || doc.getOcrResult() == null) {
                continue;
            }
            OcrResultDto ocr = ocrResultMapper.fromJsonMap(doc.getOcrResult());
            if (ocr == null || ocr.extractedText() == null || ocr.extractedText().isEmpty()) {
                continue;
            }

            List<OcrExtractedTextRegionDto> sorted = ocr.extractedText().stream()
                    .sorted((a, b) -> Integer.compare(a.sequence(), b.sequence()))
                    .toList();

            List<OcrExtractedTextRegionDto> currentBubble = new ArrayList<>();
            for (OcrExtractedTextRegionDto region : sorted) {
                if (region.text() == null || region.text().isBlank()) continue;
                if (currentBubble.isEmpty()) {
                    currentBubble.add(region);
                } else {
                    OcrExtractedTextRegionDto prev = currentBubble.get(currentBubble.size() - 1);
                    if (belongsToSameBubble(prev, region)) {
                        currentBubble.add(region);
                    } else {
                        reconstructed.add(buildBubbleMessage(msgSeq++, shot.getId(), currentBubble));
                        currentBubble = new ArrayList<>();
                        currentBubble.add(region);
                    }
                }
            }
            if (!currentBubble.isEmpty()) {
                reconstructed.add(buildBubbleMessage(msgSeq++, shot.getId(), currentBubble));
            }
        }
        return reconstructed;
    }

    public List<ReconstructedMessageDto> reconstructFromTextLines(List<String> lines) {
        List<ReconstructedMessageDto> out = new ArrayList<>();
        if (lines == null) return out;
        int seq = 1;
        for (String rawLine : lines) {
            if (rawLine == null || rawLine.isBlank()) continue;
            String trimmed = rawLine.trim();
            Matcher m = TEXT_EXPORT_LINE.matcher(trimmed);
            String ts = null;
            String role = "UNKNOWN";
            boolean ambiguous = true;
            String text = trimmed;
            if (m.matches()) {
                ts = m.group(1);
                String speakerLabel = m.group(2).trim().toLowerCase();
                text = m.group(3).trim();
                if (speakerLabel.contains("seller") || speakerLabel.contains("store") || speakerLabel.contains("merchant")
                        || speakerLabel.contains("support") || speakerLabel.contains("ordexa")) {
                    role = "SELLER";
                    ambiguous = false;
                } else if (speakerLabel.contains("customer") || speakerLabel.contains("buyer")) {
                    role = "BUYER";
                    ambiguous = false;
                }
            }
            out.add(new ReconstructedMessageDto(
                    String.format("MSG-%03d", seq),
                    seq,
                    role,
                    text,
                    ts,
                    1.0,
                    null,
                    List.of(),
                    ambiguous,
                    false));
            seq++;
        }
        return out;
    }

    private boolean belongsToSameBubble(OcrExtractedTextRegionDto prev, OcrExtractedTextRegionDto next) {
        if (prev.boundingBox() == null || next.boundingBox() == null) {
            return false;
        }
        if ("CENTER_SYSTEM".equals(prev.probableRole()) || "CENTER_SYSTEM".equals(next.probableRole())) {
            return false;
        }
        // Only merge vertically adjacent lines that share horizontal bubble alignment
        int prevBottom = prev.boundingBox().y() + prev.boundingBox().height();
        int verticalGap = next.boundingBox().y() - prevBottom;
        int xDelta = Math.abs(prev.boundingBox().x() - next.boundingBox().x());
        boolean sameRole = prev.probableRole() != null && prev.probableRole().equals(next.probableRole());
        return verticalGap >= -6 && verticalGap <= 28 && (sameRole || xDelta <= 45);
    }

    private ReconstructedMessageDto buildBubbleMessage(
            int msgSeq,
            UUID screenshotId,
            List<OcrExtractedTextRegionDto> regions) {

        StringBuilder joined = new StringBuilder();
        List<Integer> regionSeqs = new ArrayList<>();
        double confSum = 0.0;
        String tsHint = null;
        boolean anyUncertain = false;

        for (OcrExtractedTextRegionDto r : regions) {
            regionSeqs.add(r.sequence());
            confSum += r.confidence();
            if (r.uncertain() || r.confidence() < 0.65) {
                anyUncertain = true;
            }
            if ("TIMESTAMP".equals(r.regionType()) && r.timestampHint() != null) {
                tsHint = r.timestampHint();
                continue;
            }
            if (r.timestampHint() != null && tsHint == null) {
                tsHint = r.timestampHint();
            }
            if (joined.length() > 0) joined.append(' ');
            joined.append(r.text().trim());
        }

        String text = joined.toString().trim();
        if (text.isEmpty() && !regions.isEmpty()) {
            text = regions.get(0).text();
        }
        double avgConf = regions.isEmpty() ? 0.0 : Math.round((confSum / regions.size()) * 10000.0) / 10000.0;

        String probableRole = regions.get(0).probableRole();
        String senderRole = "UNKNOWN";
        boolean ambiguous = true;
        if ("LEFT_ALIGNED_INCOMING".equals(probableRole)) {
            // In WhatsApp seller screenshots, left-aligned bubbles are typically incoming buyer messages,
            // though visual alignment alone is never definitive proof.
            senderRole = "BUYER";
            ambiguous = true;
        } else if ("RIGHT_ALIGNED_OUTGOING".equals(probableRole)) {
            senderRole = "SELLER";
            ambiguous = true;
        }

        return new ReconstructedMessageDto(
                String.format("MSG-%03d", msgSeq),
                msgSeq,
                senderRole,
                text,
                tsHint,
                avgConf,
                screenshotId != null ? screenshotId.toString() : null,
                regionSeqs,
                ambiguous,
                anyUncertain);
    }
}
