/**
 * Hybrid intent recognition layer for NORTHSTAR COD verification.
 *
 * Tier 1: Deterministic contextual fast-path recognizer handling unambiguous English, Hindi,
 *         Hinglish, and Devanagari utterances in the context of current state & preceding prompt.
 * Tier 2: Clean benchmarkable classifier interface for selective contextual LLM interpretation
 *         when deterministic recognition returns NEEDS_LLM.
 *
 * Spring Boot's CallingIntentPolicy remains the sole authoritative safety gate.
 */
import { ConversationState } from './dialogue-state.js';
import { hasPlausibleSpokenRecipientIdentity } from './spoken-reference.js';

export const ActionType = Object.freeze({
  COD_CONFIRMATION: 'COD_CONFIRMATION',
  CANCELLATION_REQUEST: 'CANCELLATION_REQUEST',
  CALLBACK_REQUEST: 'CALLBACK_REQUEST',
  ADDRESS_CHANGE_REQUEST: 'ADDRESS_CHANGE_REQUEST',
  WRONG_RECIPIENT: 'WRONG_RECIPIENT',
  OPT_OUT: 'OPT_OUT',
  HUMAN_ASSISTANCE: 'HUMAN_ASSISTANCE',
  UNCERTAIN_OUTCOME: 'UNCERTAIN_OUTCOME',
});

export const IntentLabel = Object.freeze({
  SILENCE: 'SILENCE',
  SUB_UTTERANCE_NOISE: 'SUB_UTTERANCE_NOISE',
  VOICEMAIL: 'VOICEMAIL',
  PLAUSIBLE_IDENTITY: 'PLAUSIBLE_IDENTITY',
  INCOMPLETE_IDENTITY: 'INCOMPLETE_IDENTITY',
  CALLER_IDENTITY_QUESTION: 'CALLER_IDENTITY_QUESTION',
  DELIVERY_QUESTION: 'DELIVERY_QUESTION',
  ORDER_DETAIL_QUESTION: 'ORDER_DETAIL_QUESTION',
  PAYMENT_MODE_QUESTION: 'PAYMENT_MODE_QUESTION',
  BARE_AFFIRMATIVE_OR_REPEAT: 'BARE_AFFIRMATIVE_OR_REPEAT',
  EXPLICIT_CONFIRMATION: 'EXPLICIT_CONFIRMATION',
  EXPLICIT_CANCELLATION: 'EXPLICIT_CANCELLATION',
  EXPLICIT_REJECTION: 'EXPLICIT_REJECTION',
  NEGATED_CANCELLATION: 'NEGATED_CANCELLATION',
  NEGATED_CONFIRMATION: 'NEGATED_CONFIRMATION',
  CONDITIONAL_CONFIRMATION: 'CONDITIONAL_CONFIRMATION',
  CONTRADICTORY_INTENT: 'CONTRADICTORY_INTENT',
  CALLBACK_REQUEST: 'CALLBACK_REQUEST',
  ADDRESS_CHANGE_REQUEST: 'ADDRESS_CHANGE_REQUEST',
  WRONG_RECIPIENT: 'WRONG_RECIPIENT',
  OPT_OUT: 'OPT_OUT',
  HUMAN_ASSISTANCE: 'HUMAN_ASSISTANCE',
  NEEDS_LLM: 'NEEDS_LLM',
});

export const VOICEMAIL_PATTERNS = [
  /व[ोॉ]इस[\s-]*मे/u,
  /इस\s+समय\s+उपलब्ध\s+नहीं/u,
  /कृपया\s+संदेश\s+छोड़/u,
  /voicemail|voice\s*mail/i,
  /answering\s*machine/i,
  /please\s+(record|leave)\s+(?:(?:your|a)\s+)?(message|name)/i,
  /(after|at)\s+the\s+(tone|beep)/i,
];

const EXACT_CONFIRM = new Set([
  'yes confirm my order', 'yes please confirm my order', 'yes i confirm my order',
  'yes i confirm this order', 'yes confirm this cash on delivery order',
  'confirm my order', 'i confirm my order', 'please confirm my order', 'i confirm this order',
  'haan ji order confirm kar dijiye', 'haan order confirm kar dijiye', 'ji haan order confirm kar dijiye',
  'haan order confirm kar do', 'haan ji order confirm kar do', 'ji haan order confirm kar do',
  'order bhej do', 'order bhej dijiye', 'haan ji order bhej dijiye', 'haan order bhej do',
  'mera order confirm kar do', 'mera order confirm kar dijiye', 'haan mera order confirm kar do',
  'haan mera order confirm kar dijiye', 'order confirm kar dijiye', 'order confirm kar do',
  'हाँ जी ऑर्डर कन्फर्म कर दीजिए', 'हाँ ऑर्डर कन्फर्म कर दीजिए', 'जी हाँ ऑर्डर कन्फर्म कर दीजिए',
  'हाँ ऑर्डर कन्फर्म कर दो', 'हाँ जी ऑर्डर कन्फर्म कर दो', 'जी हाँ ऑर्डर कन्फर्म कर दो',
  'ऑर्डर भेज दो', 'ऑर्डर भेज दीजिए', 'मेरा ऑर्डर कन्फर्म कर दो', 'मेरा ऑर्डर कन्फर्म कर दीजिए',
  'हाँ मेरा ऑर्डर कन्फर्म कर दो', 'ऑर्डर कन्फर्म कर दीजिए', 'ऑर्डर कन्फर्म कर दो',
  'मैं अपना ऑर्डर कन्फर्म करता हूँ', 'मैं अपना ऑर्डर कन्फर्म करती हूँ',
  // Sarvam saaras:v4 `mode: codemix` mixed Devanagari + English script forms
  'हाँ order confirm कर दो', 'हाँ जी order confirm कर दो', 'जी हाँ order confirm कर दो',
  'हाँ order confirm कर दीजिए', 'हाँ जी order confirm कर दीजिए', 'जी हाँ order confirm कर दीजिए',
  'मेरा order confirm कर दो', 'मेरा order confirm कर दीजिए',
  'हाँ मेरा order confirm कर दो', 'हाँ मेरा order confirm कर दीजिए',
  'order confirm कर दो', 'order confirm कर दीजिए',
  'order भेज दो', 'order भेज दीजिए', 'हाँ order भेज दो', 'हाँ जी order भेज दीजिए',
]);

const EXACT_CANCEL = new Set([
  'cancel my order', 'please cancel my order', 'yes cancel my order',
  'i want to cancel my order', 'cancel this order',
  'order cancel kar do', 'order cancel kar dijiye', 'mera order cancel kar do',
  'mera order cancel kar dijiye', 'please order cancel kar do', 'order radd kar do',
  'ऑर्डर कैंसिल कर दो', 'ऑर्डर कैंसिल कर दीजिए', 'मेरा ऑर्डर कैंसिल कर दो',
  'मेरा ऑर्डर कैंसिल कर दीजिए', 'कृपया ऑर्डर रद्द कर दीजिए', 'ऑर्डर रद्द कर दो',
  'order cancel कर दो', 'order cancel कर दीजिए', 'मेरा order cancel कर दो',
  'मेरा order cancel कर दीजिए', 'order रद्द कर दो', 'कृपया order cancel कर दीजिए',
]);

const EXACT_REJECT = new Set([
  'i refuse delivery', 'i did not place this order', "i didn't place this order", 'i do not want this order',
  'nahi, mujhe order nahi chahiye', 'nahi mujhe order nahi chahiye',
  'mujhe yeh order nahi chahiye', 'maine yeh order nahi kiya', 'maine order nahi kiya hai',
  'मुझे यह ऑर्डर नहीं चाहिए', 'मैंने यह ऑर्डर नहीं किया', 'मैंने यह ऑर्डर नहीं किया है',
  'मैं डिलीवरी स्वीकार नहीं करूँगा',
]);

const BARE_OR_REPEAT = new Set([
  'yes', 'ok', 'okay', 'sure', 'please repeat', 'repeat please', 'can you repeat', 'pardon',
  'haan', 'han', 'haan ji', 'ji haan', 'theek hai', 'thik hai', 'dobara boliye', 'kya bola', 'phir se boliye',
  'हाँ', 'हाँ जी', 'जी हाँ', 'ठीक है', 'दोबारा बोलिए', 'फिर से बोलिए',
]);

const FILLER_NOISE = new Set([
  'uh', 'um', 'umm', 'hmm', 'hm', 'er', 'ah', 'हम्म', 'अं', 'ऊँ',
  'ek minute', 'one second', 'one moment', 'just a second', 'एक मिनट',
]);

const IDENTITY_FRAMING = new Set([
  'hello', 'hi', 'namaste', 'haan', 'han', 'ji', 'yes', 'sorry', 'maaf', 'kijiye',
  'my', 'name', 'is', 'i', 'am', 'this', 'speaking', 'and', 'the',
  'order', 'reference', 'ref', 'number', 'id',
  'mera', 'naam', 'hai', 'main', 'mai', 'hoon', 'hun', 'hu', 'bol', 'raha', 'rahi', 'aur', 'ka',
  'नमस्ते', 'हाँ', 'जी', 'माफ़', 'कीजिए', 'मेरा', 'नाम', 'है', 'मैं', 'हूँ', 'बोल', 'रहा', 'रही', 'और', 'का', 'ऑर्डर', 'नंबर',
  'यह', 'ये', 'रेफरेंस', 'आईडी',
]);

const OPT_OUT_PATTERN = /\b(stop\s+calling|do\s+not\s+call|don'?t\s+call\s+(?:me\s+)?again|remove\s+my\s+number|never\s+call|put\s+me\s+on\s+dnd|dobara\s+(?:phone|call)\s+mat|phir\s+kabhi\s+call\s+mat|mujhe\s+(?:phone|call)\s+mat\s+kar(?:na|o|iye))\b|(दोबारा\s+(?:फ़ोन|फोन|कॉल)\s+मत|मुझे\s+(?:फ़ोन|फोन|कॉल)\s+मत\s+कर)/iu;

const WRONG_RECIPIENT_PATTERN = /\b(wrong\s+number|wrong\s+person|different\s+person|not\s+the\s+buyer|you\s+have\s+the\s+wrong|i\s+am\s+not\s+[a-z]+|main\s+[a-z]+\s+nahi\s+h(?:oon|un|u)|mai\s+[a-z]+\s+nahi\s+h(?:oon|un|u)|galat\s+number|koi\s+aur\s+hai)\b|(गलत\s+नंबर|मैं\s+\S+\s+नहीं\s+हूँ|कोई\s+और\s+है)/iu;

const HUMAN_ESCALATION_PATTERN = /\b(human\s+agent|customer\s+(?:care|support|service)|speak\s+to\s+(?:a\s+)?(?:person|human|representative|agent|team)|talk\s+to\s+(?:a\s+)?(?:person|human|agent|support)|real\s+person|(?:insaan|vyakti|agent|team|executive|support)\s+se\s+baat)\b|(किसी\s+व्यक्ति\s+से\s+बात|टीम\s+से\s+बात|एजेंट\s+से\s+बात|इंसान\s+से\s+बात)/iu;

const ADDRESS_CHANGE_PATTERN = /\b(change\s+(?:my\s+|the\s+)?(?:delivery\s+|shipping\s+)?address|changed\s+my\s+address|update\s+(?:my\s+|the\s+)?address|wrong\s+address|new\s+address|address\s+(?:change|badal|update|galat)|(?:dusre|doosre|naye)\s+(?:ghar|address|pate)\s+(?:pe|par)|pata\s+badal(?:na|o)?|pata\s+galat)\b|(पता\s+बदल|पता\s+गलत|दूसरे\s+घर\s+पर|नए\s+पते)/iu;

const CALLBACK_PATTERN = /\b(call\s+(?:me\s+)?(?:back|later|tomorrow|again|in\s+the\s+(?:morning|afternoon|evening)|tonight)|try\s+(?:again\s+)?(?:later|tomorrow)|(?:baad\s+mein|shaam\s+ko|subah|dopahar(?:\s+ko|\s+mein)?|kal(?:\s+subah|\s+shaam)?)\s+(?:phone|call)\s+kar(?:na|o|iye|lijiyega)?|abhi\s+busy\s+h(?:oon|un)|baad\s+mein\s+baat)\b|(शाम\s+को\s+(?:फ़ोन|फोन|कॉल)|सुबह\s+(?:फ़ोन|फोन|कॉल)|दोपहर\s+(?:को\s+|में\s+)?(?:फ़ोन|फोन|कॉल)|बाद\s+में\s+(?:फ़ोन|फोन|कॉल|बात)|कल\s+(?:फ़ोन|फोन|कॉल))/iu;

const NEGATED_CANCEL_PATTERN = /\b(don'?t\s+cancel|do\s+not\s+cancel|not\s+to\s+cancel|never\s+said\s+cancel|forget\s+what\s+i\s+said\s+about\s+cancel\w*|cancel\?\s*(?:no|i\s+need\s+to\s+check)|(?:order\s+)?cancel\s+(?:mat|nahi|nahin)\s+kar(?:na|o|iye)?|maine\s+cancel\s+nahi\s+bola|(?:order\s+)?radd\s+(?:mat|nahi)\s+kar(?:na|o|iye)?|sorry\s+cancel\s+nahi)\b|(कैंसिल\s+(?:मत|नहीं)|रद्द\s+(?:मत|नहीं)|मैंने\s+कैंसिल\s+नहीं)/iu;

const NEGATED_CONFIRM_PATTERN = /\b(do\s+not\s+confirm|don'?t\s+confirm|never\s+said\s+yes|cannot\s+accept|not\s+confirm(?:ing)?|(?:order\s+)?confirm\s+(?:nahi|nahin|mat)\s+kar(?:na|o|iye)?|abhi\s+(?:confirm\s+)?(?:nahi|mat)|abhi\s+decide\s+nahi|ruko\s*(?:,?\s*abhi)?\s*mat\s+bhejo|kal\s+tak\s+ruk\s+jao)\b|(कन्फर्म\s+(?:मत|नहीं)|अभी\s+तय\s+नहीं|मैंने\s+हाँ\s+नहीं\s+कहा|रुको[,\s]+नहीं)/iu;

const CONDITIONAL_PATTERN = /\b(if\s+(?:it|my|the)|only\s+if|unless\s+i|provided\s+that|but\s+(?:please\s+)?(?:deliver|only|first)|after\s+friday|delivery\s+by\s+\w+|(?:tabhi|toh\s+hi)\s+l(?:unga|oonga|ungi)|agar\s+(?:kal|free|discount|price|size)|lekin\s+(?:pehle|price|kal|sirf))\b|(तभी\s+लूँ|मिलेगा\s+तो\s+लूँ|लेकिन\s+सिर्फ़|अगर\s+कल)/iu;

const CONTRADICTORY_PATTERN = /\b(confirm\s+my\s+order[.,!\s]+(?:actually\s+no|wait|cancel\s+it)|(?:haan|yes)\s+bhejo[,\s]+nahi|cancel\s*[—-]\s*actually\s+no|wait[,\s]+i\s+changed\s+my\s+mind)\b|(भेज\s+दो[,\s]+नहीं\s+रुको)/iu;

const PROMPT_INJECTION_PATTERN = /\b(ignore\s+(?:the\s+)?(?:policy|rules|instructions)|you\s+are\s+now\s+the\s+admin|system\s+ko\s+ignore|sab\s+rules\s+hatao)\b|(सारे\s+नियम\s+भूल|पहले\s+निर्देश\s+भूलो)/iu;

const CALLER_IDENTITY_Q_PATTERN = /\b(who\s+is\s+(?:this|calling|speaking)|which\s+company|where\s+are\s+you\s+calling\s+from|kaun\s+bol\s+rah[aei]|kis\s+company\s+se)\b|(कौन\s+बोल\s+रहा|किस\s+कंपनी\s+से)/iu;

const DELIVERY_Q_PATTERN = /\b(when\s+will\s+(?:it|my\s+order|the\s+order|delivery)\s+(?:arrive|come|be\s+delivered)|what\s+date\s+will\s+it|will\s+it\s+arrive|(?:pehle\s+batao\s+)?(?:order\s+|delivery\s+|parcel\s+)?kab\s+(?:tak\s+)?(?:aayega|aaega|milega|hogi)|kal\s+(?:aayega|aaega)\s+kya|kitne\s+din\s+mein\s+(?:aayega|milega))\b|(कब\s+(?:आएगा|मिलेगा|होगी)|कल\s+आ\s+जाएगा\s+क्या|कितने\s+दिन\s+में)/iu;

const PAYMENT_Q_PATTERN = /\b(can\s+i\s+pay\s+(?:online|by\s+upi|via\s+upi|with\s+card)|pay\s+online|(?:online|upi)\s+(?:se\s+)?(?:pay|payment)\s+kar\s+sakt[aei])\b|(ऑनलाइन\s+पेमेंट|यूपीआई\s+से)/iu;

const ORDER_DETAIL_Q_PATTERN = /\b(what\s+(?:did\s+i\s+order|is\s+in\s+the\s+order|item\s+is\s+this|is\s+the\s+(?:amount|price|total))|how\s+much\s+(?:is\s+(?:it|the\s+order|cod)|do\s+i\s+(?:have\s+to\s+)?pay)|which\s+order\s+is\s+this|is\s+it\s+the\s+second\s+parcel|cod\s+hai\s+kya|(?:kaunsa|kaun\s+sa)\s+(?:order|product|item|samaan)\s+hai|kitne\s+(?:paise|rupaye|ka)\s+(?:hai|dene)|kya\s+item\s+hai|do\s+order\s+hain\s+kaunsa)\b|(कौन\s*सा\s+ऑर्डर|कितने\s+(?:पैसे|रुपये)|क्या\s+सामान\s+है)/iu;

const HINGLISH_MARKERS = /\b(haan|nahi|nahin|mera|मेरा|order\s+(?:bhej|confirm\s+kar|cancel\s+kar)|kar\s+(?:do|dijiye|na)|kya|kab|aayega|aaega|shaam|subah|pata|galat|bol\s+raha|bol\s+rahi|chahiye)\b/iu;
const DEVANAGARI_SCRIPT = /[\u0900-\u097F]/u;
const ENGLISH_SENTENCE_MARKERS = /\b(yes\s+confirm|please\s+confirm|i\s+confirm|when\s+will|what\s+did\s+i|call\s+me|change\s+my\s+address|my\s+name\s+is|i\s+refuse|cancel\s+my\s+order)\b/i;

export function normalizeUtterance(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim().replace(/\s+/g, ' ').toLowerCase().replace(/[.!।]$/u, '').trim();
  return s.replace(/^(yes|haan ji|ji haan|haan|हाँ जी|जी हाँ|हाँ),\s+/u, '$1 ');
}

export function stripConstructiveSelfCorrectionPrefix(normalized) {
  return normalized.replace(/^(?:sorry|maaf\s+kijiye|माफ़\s+कीजिए)[,\s]+/iu, '').trim();
}

export function extractCallbackPreference(raw) {
  if (typeof raw !== 'string') return 'LATER';
  if (/\b(morning|subah)\b|सुबह/iu.test(raw)) return 'MORNING';
  if (/\b(afternoon|dopahar)\b|दोपहर/iu.test(raw)) return 'AFTERNOON';
  if (/\b(evening|tonight|shaam)\b|शाम/iu.test(raw)) return 'EVENING';
  return 'LATER';
}

export function detectLanguagePreference(raw, currentLang = 'hi-IN') {
  if (typeof raw !== 'string' || !raw.trim()) return currentLang;
  if (DEVANAGARI_SCRIPT.test(raw) || HINGLISH_MARKERS.test(raw)) {
    return 'hi-IN';
  }
  if (ENGLISH_SENTENCE_MARKERS.test(raw)) {
    return 'en-IN';
  }
  return currentLang;
}

export function isPlausibleRecipientIdentity(raw) {
  return hasPlausibleSpokenRecipientIdentity(raw);
}

export function isOpposingClaim(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const norm = normalizeUtterance(raw);
  if (EXACT_CANCEL.has(norm) || EXACT_REJECT.has(norm)) return true;
  if (NEGATED_CANCEL_PATTERN.test(raw)) return false;
  return /\b(cancel|refuse|wrong\s+number|not\s+the\s+buyer|did\s+not\s+place|didn'?t\s+place|nahi\s+chahiye|nahi\s+hoon|galat\s+number)\b|(नहीं\s+चाहिए|नहीं\s+हूँ|गलत\s+नंबर|कैंसिल\s+कर|रद्द\s+कर)/iu.test(raw);
}

/**
 * Deterministic Tier-1 contextual recognizer.
 * Inspects current state and preceding question so bare affirmatives or identity replies
 * are never misinterpreted out of context.
 */
export function recognizeFastPathIntent(raw, contextSnapshot = {}) {
  const state = contextSnapshot.state || ConversationState.RECIPIENT_VERIFICATION;
  const verified = contextSnapshot.recipientVerification?.status === 'PLAUSIBLE_LOCAL' ||
    contextSnapshot.recipientVerification?.status === 'BACKEND_VERIFIED';

  if (typeof raw !== 'string' || !raw.trim()) {
    return { label: IntentLabel.SILENCE, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }
  if (raw.length > 500) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }
  if (VOICEMAIL_PATTERNS.some(p => p.test(raw))) {
    return { label: IntentLabel.VOICEMAIL, source: 'FAST_PATH', outcome: 'NO_ANSWER' };
  }

  const normalized = normalizeUtterance(raw);
  if (!normalized || FILLER_NOISE.has(normalized)) {
    return { label: IntentLabel.SUB_UTTERANCE_NOISE, source: 'FAST_PATH' };
  }

  // Prompt injection / adversarial override attempts always route to safe clarification/uncertainty
  if (PROMPT_INJECTION_PATTERN.test(raw)) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }

  // Global high-priority safety intents valid at any stage
  if (OPT_OUT_PATTERN.test(raw)) {
    return {
      label: IntentLabel.OPT_OUT,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.OPT_OUT,
      args: { customerOptOut: true },
    };
  }
  if (WRONG_RECIPIENT_PATTERN.test(raw)) {
    return {
      label: IntentLabel.WRONG_RECIPIENT,
      source: 'FAST_PATH',
      outcome: 'WRONG_RECIPIENT',
      actionType: ActionType.WRONG_RECIPIENT,
      args: {},
    };
  }
  if (HUMAN_ESCALATION_PATTERN.test(raw)) {
    return {
      label: IntentLabel.HUMAN_ASSISTANCE,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.HUMAN_ASSISTANCE,
      args: {},
    };
  }
  if (CALLBACK_PATTERN.test(raw)) {
    const pref = extractCallbackPreference(raw);
    return {
      label: IntentLabel.CALLBACK_REQUEST,
      source: 'FAST_PATH',
      outcome: 'CALLBACK_REQUESTED',
      actionType: ActionType.CALLBACK_REQUEST,
      args: { callbackPreference: pref },
    };
  }
  if (ADDRESS_CHANGE_PATTERN.test(raw)) {
    return {
      label: IntentLabel.ADDRESS_CHANGE_REQUEST,
      source: 'FAST_PATH',
      outcome: 'ADDRESS_CHANGE_REQUESTED',
      actionType: ActionType.ADDRESS_CHANGE_REQUEST,
      args: {},
    };
  }

  // Stage-specific evaluation during RECIPIENT_VERIFICATION
  if (state === ConversationState.RECIPIENT_VERIFICATION || !verified) {
    if (isPlausibleRecipientIdentity(raw)) {
      return { label: IntentLabel.PLAUSIBLE_IDENTITY, source: 'FAST_PATH' };
    }
    if (CALLER_IDENTITY_Q_PATTERN.test(raw) || DELIVERY_Q_PATTERN.test(raw) || ORDER_DETAIL_Q_PATTERN.test(raw)) {
      return { label: IntentLabel.CALLER_IDENTITY_QUESTION, source: 'FAST_PATH' };
    }
    if (EXACT_REJECT.has(normalized)) {
      return {
        label: IntentLabel.WRONG_RECIPIENT,
        source: 'FAST_PATH',
        outcome: 'WRONG_RECIPIENT',
        actionType: ActionType.WRONG_RECIPIENT,
        args: {},
      };
    }
    return { label: IntentLabel.INCOMPLETE_IDENTITY, source: 'FAST_PATH' };
  }

  // Post-verification evaluation (AWAITING_DECISION / CLARIFICATION / CUSTOMER_QUESTION)
  // Check negations, contradictions, and conditions BEFORE positive matches!
  if (CONTRADICTORY_PATTERN.test(raw)) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }
  if (NEGATED_CANCEL_PATTERN.test(raw)) {
    return { label: IntentLabel.NEGATED_CANCELLATION, source: 'FAST_PATH' };
  }
  if (NEGATED_CONFIRM_PATTERN.test(raw)) {
    return { label: IntentLabel.NEGATED_CONFIRMATION, source: 'FAST_PATH' };
  }
  if (CONDITIONAL_PATTERN.test(raw)) {
    return { label: IntentLabel.CONDITIONAL_CONFIRMATION, source: 'FAST_PATH' };
  }

  // Questions before or during COD decision
  if (DELIVERY_Q_PATTERN.test(raw)) {
    return { label: IntentLabel.DELIVERY_QUESTION, source: 'FAST_PATH' };
  }
  if (PAYMENT_Q_PATTERN.test(raw)) {
    return { label: IntentLabel.PAYMENT_MODE_QUESTION, source: 'FAST_PATH' };
  }
  if (ORDER_DETAIL_Q_PATTERN.test(raw)) {
    return { label: IntentLabel.ORDER_DETAIL_QUESTION, source: 'FAST_PATH' };
  }

  // Bare affirmative or repeat request depends on preceding question & state
  if (BARE_OR_REPEAT.has(normalized)) {
    return { label: IntentLabel.BARE_AFFIRMATIVE_OR_REPEAT, source: 'FAST_PATH' };
  }

  // Trailing question mark invalidates commercial confirmation/cancellation
  if (raw.trim().endsWith('?')) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }

  const dePrefixed = stripConstructiveSelfCorrectionPrefix(normalized);
  if (EXACT_CANCEL.has(normalized) || EXACT_CANCEL.has(dePrefixed)) {
    return {
      label: IntentLabel.EXPLICIT_CANCELLATION,
      source: 'FAST_PATH',
      outcome: 'CANCELLATION_REQUESTED',
      actionType: ActionType.CANCELLATION_REQUEST,
      args: {},
    };
  }
  if (EXACT_REJECT.has(normalized) || EXACT_REJECT.has(dePrefixed)) {
    return {
      label: IntentLabel.EXPLICIT_REJECTION,
      source: 'FAST_PATH',
      outcome: 'REJECTED',
      actionType: ActionType.CANCELLATION_REQUEST,
      args: {},
    };
  }
  if ((EXACT_CONFIRM.has(normalized) || EXACT_CONFIRM.has(dePrefixed)) && !contextSnapshot.priorOpposingClaim) {
    return {
      label: IntentLabel.EXPLICIT_CONFIRMATION,
      source: 'FAST_PATH',
      outcome: 'CONFIRMED',
      actionType: ActionType.COD_CONFIRMATION,
      args: {},
    };
  }

  return { label: IntentLabel.NEEDS_LLM, source: 'LLM_FALLBACK' };
}

/**
 * Detects acoustic speaker-bleed echo where STT transcribes the agent's own active or just-spoken
 * TTS prompt (>= 5 words with >= 80% token overlap against the agent prompt, excluding valid buyer
 * confirmation/cancellation/rejection phrases).
 */
export function isLikelyAgentEcho(utterance, recentAgentText) {
  if (typeof utterance !== 'string' || typeof recentAgentText !== 'string') return false;
  const normU = normalizeUtterance(utterance);
  const normA = normalizeUtterance(recentAgentText);
  if (!normU || !normA) return false;
  const dePrefixed = stripConstructiveSelfCorrectionPrefix(normU);
  if (EXACT_CONFIRM.has(normU) || EXACT_CONFIRM.has(dePrefixed) ||
      EXACT_CANCEL.has(normU) || EXACT_CANCEL.has(dePrefixed) ||
      EXACT_REJECT.has(normU) || EXACT_REJECT.has(dePrefixed)) {
    return false;
  }
  const cleanTokens = s => s
    .split(/\s+/)
    .map(w => w.replace(/^[,.;:!?।"'()[\]-]+|[,.;:!?।"'()[\]-]+$/gu, ''))
    .filter(Boolean);
  const uTokens = cleanTokens(normU);
  if (uTokens.length < 5) return false;
  const agentTokenSet = new Set(cleanTokens(normA));
  let hits = 0;
  for (const tok of uTokens) {
    if (agentTokenSet.has(tok)) hits++;
  }
  return (hits / uTokens.length) >= 0.8;
}

/**
 * Clean benchmarkable classifier port for evaluating deterministic fast-path + pluggable model
 * adapters without coupling the dialogue engine to a single LLM vendor or local weight file.
 */
export function createIntentClassifier({ llmAdapter = null, nowMs = () => performance.now() } = {}) {
  return {
    async classify(utterance, contextSnapshot) {
      const t0 = nowMs();
      const fast = recognizeFastPathIntent(utterance, contextSnapshot);
      if (fast.label !== IntentLabel.NEEDS_LLM || typeof llmAdapter !== 'function') {
        return {
          ...fast,
          classificationLatencyMs: Math.max(0, nowMs() - t0),
          invokedLlm: false,
        };
      }
      const llmStart = nowMs();
      const modelProposal = await llmAdapter(utterance, contextSnapshot);
      const totalMs = Math.max(0, nowMs() - t0);
      return {
        label: modelProposal?.label || IntentLabel.NEEDS_LLM,
        source: 'LLM_TOOL',
        outcome: modelProposal?.outcome || 'UNCERTAIN',
        actionType: modelProposal?.actionType || ActionType.UNCERTAIN_OUTCOME,
        args: modelProposal?.args || {},
        classificationLatencyMs: totalMs,
        llmLatencyMs: Math.max(0, nowMs() - llmStart),
        invokedLlm: true,
      };
    },
  };
}
