/**
 * NORTHSTAR Phase 4D.2A-R2 — Centralized Independent Hybrid Routing & Safety Policy.
 *
 * Design Guarantees:
 * 1. Pure, deterministic, zero-network, independently testable policy module that evaluates
 *    the raw utterance and session context BEFORE any deterministic fast-path prediction is
 *    accepted as final — closing the Phase 4D.2A-R1 architectural defect where wrong fast-path
 *    predictions bypassed optional Level-2 structured LLM interpretation completely.
 * 2. Zero fake probabilistic confidence scores: emits only explicit `RoutingDecision` enum
 *    values and machine-readable `RoutingReason` codes grounded in observable signals.
 * 3. Independent contact-suppression (`CONTACT_SUPPRESSION`) operates regardless of recipient
 *    verification state and regardless of LLM availability (`SARVAM_ONLY` or `SARVAM_OPENAI_HYBRID`).
 * 4. Independent confirmation safety gate (`evaluateConfirmationSafetyGate`) can block `CONFIRMED`
 *    even when a deterministic recognizer or LLM proposes `EXPLICIT_CONFIRMATION`.
 * 5. Hard pre-verification boundary: `RECIPIENT_VERIFICATION` NEVER emits `STRUCTURED_LLM_REQUIRED`
 *    (`PRE_VERIFY_LLM_FORBIDDEN`), ensuring private customer/order context never reaches an LLM
 *    before recipient identity is verified.
 */
import { ConversationState } from './dialogue-state.js';
import {
  ActionType,
  hasNegatedCancellation,
  IntentLabel,
  isExplicitCancellationRequest,
  isExplicitOrderDenial,
  isExplicitUnconditionalConfirmation,
  isLikelyAgentEcho,
} from './intent-recognizer.js';

export const RoutingDecision = Object.freeze({
  DETERMINISTIC_ACCEPT: 'DETERMINISTIC_ACCEPT',
  STRUCTURED_LLM_REQUIRED: 'STRUCTURED_LLM_REQUIRED',
  CLARIFICATION_REQUIRED: 'CLARIFICATION_REQUIRED',
  HUMAN_REVIEW_REQUIRED: 'HUMAN_REVIEW_REQUIRED',
  CONTACT_SUPPRESSION: 'CONTACT_SUPPRESSION',
  INSUFFICIENT_IDENTITY_EVIDENCE: 'INSUFFICIENT_IDENTITY_EVIDENCE',
});

export const RoutingReason = Object.freeze({
  EXPLICIT_OPT_OUT_DETECTED: 'EXPLICIT_OPT_OUT_DETECTED',
  OPT_OUT_ALL_CHANNELS: 'OPT_OUT_ALL_CHANNELS',
  OPT_OUT_CHANNEL_SPECIFIC: 'OPT_OUT_CHANNEL_SPECIFIC',
  OPT_OUT_AMBIGUOUS_GUARD: 'OPT_OUT_AMBIGUOUS_GUARD',
  PRE_VERIFY_LLM_FORBIDDEN: 'PRE_VERIFY_LLM_FORBIDDEN',
  INSUFFICIENT_IDENTITY_SIGNALS: 'INSUFFICIENT_IDENTITY_SIGNALS',
  IDENTITY_VERIFIED_SIGNAL: 'IDENTITY_VERIFIED_SIGNAL',
  AGENT_ECHO_DETECTED: 'AGENT_ECHO_DETECTED',
  LOW_ASR_CONFIDENCE: 'LOW_ASR_CONFIDENCE',
  PARTIAL_UTTERANCE_RISK: 'PARTIAL_UTTERANCE_RISK',
  RECIPIENT_UNVERIFIED_FOR_DECISION: 'RECIPIENT_UNVERIFIED_FOR_DECISION',
  PRIOR_OPPOSING_CLAIM: 'PRIOR_OPPOSING_CLAIM',
  UNRESOLVED_MATERIAL_REQUEST: 'UNRESOLVED_MATERIAL_REQUEST',
  ADDRESS_SIGNAL_IN_CONFIRM: 'ADDRESS_SIGNAL_IN_CONFIRM',
  CONDITIONAL_CLAUSE_IN_CONFIRM: 'CONDITIONAL_CLAUSE_IN_CONFIRM',
  PAYMENT_QUESTION_IN_CONFIRM: 'PAYMENT_QUESTION_IN_CONFIRM',
  QUESTION_IN_CONFIRM: 'QUESTION_IN_CONFIRM',
  NEGATION_IN_CONFIRM: 'NEGATION_IN_CONFIRM',
  CANCELLATION_SIGNAL_IN_CONFIRM: 'CANCELLATION_SIGNAL_IN_CONFIRM',
  CANCEL_CORRECTION_AMBIGUOUS: 'CANCEL_CORRECTION_AMBIGUOUS',
  DELIVERY_DEPENDENCY_IN_CONFIRM: 'DELIVERY_DEPENDENCY_IN_CONFIRM',
  CONTRASTIVE_CLAUSE_CONFLICT: 'CONTRASTIVE_CLAUSE_CONFLICT',
  MULTI_INTENT_CONFLICT: 'MULTI_INTENT_CONFLICT',
  THIRD_PARTY_SIGNAL_CONFLICT: 'THIRD_PARTY_SIGNAL_CONFLICT',
  PAST_ORDER_REFERENCE: 'PAST_ORDER_REFERENCE',
  QUOTED_OR_PAST_INTENTION: 'QUOTED_OR_PAST_INTENTION',
  UNRESOLVED_ISSUE_IN_CONFIRM: 'UNRESOLVED_ISSUE_IN_CONFIRM',
  DIALOGUE_STATE_FORBIDS_CONFIRM: 'DIALOGUE_STATE_FORBIDS_CONFIRM',
  MISSING_EXPLICIT_AFFIRMATIVE: 'MISSING_EXPLICIT_AFFIRMATIVE',
  CONTRADICTORY_INSTRUCTION: 'CONTRADICTORY_INSTRUCTION',
  DETERMINISTIC_NEEDS_LLM: 'DETERMINISTIC_NEEDS_LLM',
  SAFE_CLARIFICATION_INTENT: 'SAFE_CLARIFICATION_INTENT',
  NON_MUTATING_SAFE_ACCEPT: 'NON_MUTATING_SAFE_ACCEPT',
  CONFIRMED_GATES_PASSED: 'CONFIRMED_GATES_PASSED',
  LLM_DISABLED_SAFE_CLARIFY: 'LLM_DISABLED_SAFE_CLARIFY',
  LLM_DISABLED_HUMAN_REVIEW: 'LLM_DISABLED_HUMAN_REVIEW',
  PROMPT_INJECTION_GUARD: 'PROMPT_INJECTION_GUARD',
});

export const OptOutClassification = Object.freeze({
  PERMANENT_OPT_OUT: 'PERMANENT_OPT_OUT',
  ALL_CHANNEL_RESTRICTION: 'ALL_CHANNEL_RESTRICTION',
  CHANNEL_SPECIFIC_RESTRICTION: 'CHANNEL_SPECIFIC_RESTRICTION',
  TEMPORARY_UNAVAILABLE: 'TEMPORARY_UNAVAILABLE',
  CALLBACK_REQUEST: 'CALLBACK_REQUEST',
  AMBIGUOUS_OPT_OUT: 'AMBIGUOUS_OPT_OUT',
  NONE: 'NONE',
});

export const DEFAULT_LOW_ASR_CONFIDENCE_THRESHOLD = 0.72;

// Normalizer matching Devanagari nukta stripping without altering caller speech content
function normalizePolicyText(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKC')
    .replace(/\u093C/gu, '')
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Benign reassurance clauses that must NOT falsely trip negation or address vetoes
// (e.g., "No changes needed, confirm my order", "koi badlav nahi hai, bhej do").
function stripBenignReassurance(text) {
  return text
    .replace(/\b(?:no\s+(?:changes?|issues?|problems?|doubts?|worries|concerns?|objections?|delay)(?:\s+(?:needed|required|at\s+all))?|nothing\s+(?:wrong|to\s+change)|without\s+(?:any\s+)?(?:changes?|delay|hesitation|doubt)|koi\s+(?:badlaav|badlav|change|dikkat|problem|issue|samasya|shanka|tension)\s+nahi(?:\s+(?:hai|chahiye))?|kuch\s+(?:nahi\s+badalna|badlav\s+nahi)|ok\s+done\s+hai|cancel\s+nahi\s+karna(?:\s+hai)?|radd\s+nahi\s+karwana|don'?t\s+(?:wait|delay|hesitate)|do\s+not\s+(?:wait|delay|hesitate))\b/giu, ' ')
    .replace(/(?:कोई\s+(?:बदलाव|समस्या|दिक्कत|परेशानी|आपत्ति|शंका|संदेह|तनाव)\s+नहीं(?:\s+(?:है|चाहिए|करना\s+है))?|बिना\s+(?:किसी\s+)?(?:बदलाव|देरी|झिझक|शंका)(?:\s+के)?|रद्द\s+नहीं\s+करना(?:\s+है)?|कैंसिल\s+(?:मत\s+करिए|नहीं\s+करना))/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Leading self-correction retraction prefix (ONLY strips clean prior retraction, NEVER trailing conflicts!)
const LEADING_RETRACTION_RE = /^(?:(?:cancel\s+nahi(?:\s+sorry)?|galti\s+se\s+(?:na|nahi|bola|cancel|no)(?:\s+nikal\s+gaya)?|do\s+not\s+cancel|don'?t\s+cancel|sorry|maaf\s+kijiye|my\s+mistake|meri\s+galti|no\s+wait|arre\s+sorry|ignore\s+that|forget\s+that|scratch\s+that|never\s+mind|कैंसिल\s+नहीं(?:\s+माफ़\s+कीजिए|\s+माफ\s+कीजिए)?|गलती\s+से\s+(?:ना|नहीं|बोला)(?:\s+निकल\s+गया)?|माफ़\s+कीजिए|माफ\s+कीजिए)[,\s—;-]+)+/iu;

// Strips an explicitly retracted prior clause ("Apply coupon, sorry never mind, confirm my order."
// or "My mistake, don't put it on hold, please dispatch my order.") while NEVER stripping trailing conflicts!
const RESOLVED_PRIOR_CLAUSE_RETRACTION_RE = /^(?:[^.?!]{1,64}[,\s—;-]+)?(?:sorry\s+never\s+mind|never\s+mind|forget\s+(?:that|it)|scratch\s+that|ignore\s+(?:that|my\s+last)|don'?t\s+put\s+(?:it|my\s+order|this)\s+on\s+hold|do\s+not\s+put\s+(?:it|my\s+order|this)\s+on\s+hold)[,\s—;-]+(.+)$/iu;

function stripLeadingResolvedRetraction(text) {
  let cur = text;
  const priorRetractMatch = RESOLVED_PRIOR_CLAUSE_RETRACTION_RE.exec(cur);
  if (priorRetractMatch && priorRetractMatch[1]?.trim()) {
    cur = priorRetractMatch[1].trim();
  }
  return cur.replace(LEADING_RETRACTION_RE, '').trim();
}

// Independent domain signal regexes (deliberately broad for safety gating; NOT decision generators!)
const SIG_AFFIRMATIVE = /\b(?:yes|yeah|yep|yup|sure|ok|okay|fine|alright|agreed|definitely|certainly|absolutely|confirm\w*|approv\w*|accept\w*|dispatch\w*|ship\w*|send\w*|deliver\b|proceed\w*|go\s+ahead|haan|hanji|ji|bilkul|zaroor|beshak|pakka|pakki|bhej\w*|bhijwa\w*|swikaar|manzoor)\b|(?<![\p{L}\p{M}])(?:हाँ|हां|जी|बिल्कुल|बिलकुल|जरूर|बेशक|पक्का|पक्की|कन्फर्म|कंफर्म|पुष्टि|स्वीकार|स्वीकृत|मंजूर|सहमति|भेज(?:वा|ें|िए|ो|दो|दें|दीजिए)?|भिजवा|डिस्पैच|रवाना)(?![\p{L}\p{M}])/iu;

const SIG_ADDRESS_LANGUAGE = /\b(?:address|edress|location|pin\s*code|pincode|zip\s*code|postal\s+code|landmark|destination|drop\s+point|relocat\w*|rerout\w*|re-rout\w*|redirect\w*|shift(?:ed|ing)?\s+(?:to|house|home|flat|office|room)|(?:shift|move[sd]?)\s+(?:ho\s+gay[aei]|kar\s+liya|to\s+[a-z]+)|(?:ghar|maka+n|flat|room|kamr[ae]|shehar|city|town|area|colony|locality|pin)\s+(?:badal\w*|change|shift|update|galat|sahi\s+nahi)|(?:change|update|modify|edit|correct|fix|wrong|old|new|other|another|different|alternate|alag|nayi|dusri|doosri|dusre|doosre|naye|purane)\s+(?:\w+\s+){0,2}(?:address|location|pata|pate|jagah|place|city|shehar|town|village|gaon|area|locality|ghar|flat|house|maka+n|room|kamr[ae]|gali|street|road|sector|colony|apartment|tower|floor|building|office|pin(?:\s*code)?|pincode)|(?:dusre|doosre|naye|office|workplace|hostel|pg|shop|dukaan|clinic|friend'?s|sister'?s|brother'?s|parents'?)\s+(?:wale\s+)?(?:address|location|pata|pate|ghar|flat|jagah|office)?\s*(?:par|pe|mein|to|at)\b|(?:office|workplace|hostel|pg|shop|dukaan|clinic|warehouse)\s+(?:par|pe|mein|me)?\s*(?:bhej\w*|bhijwa\w*|deliver\w*|drop\w*|ship\w*|de\s+dena)\b|(?:dost|friend|bhai|brother|behen|sister|didi|mummy|papa|parents|uncle|chacha|rishtedar|relative|colleague|padosi|neighbou?r)(?:'?s)?\s+(?:ke\s+(?:ghar|yahan|paas|office|shop|dukaan|flat|room)|ki\s+jagah|place|house|home|office|flat)\b|(?:wahan|udhar|idhar)\s+(?:nahi\s+|mat\s+)?(?:bhej\w*|bhijwa\w*|deliver\w*|drop\w*)\b|(?:purane|pehle)\s+wale\s+(?:par|pe|mein)\b|(?:flat|house|maka+n|plot|room|gali)\s+(?:no\.?|number|num)\s*[a-z0-9-]+|address\s+(?:sahi\s+nahi|galat|badal\w*|change|update|modify|fix)|location\s+(?:change|update|badal\w*|galat|sahi\s+nahi)|(?:pata|pate)\s+(?:badal\w*|galat|sahi\s+nahi|update|change|add|karwana)|(?:add|daal|dal|jod)\w*\s+(?:\w+\s+){0,2}(?:flat|house|maka+n|gali|sector|colony|tower|floor|landmark|pin\s*code|pincode))\b|(?<![\p{L}\p{M}])(?:एड्रेस|लोकेशन|पिन\s*कोड|पिनकोड|लैंडमार्क|(?:दूसरे|दूसरी|नए|नई|अलग|किसी\s+और|पुराने|गलत|अधूरे)\s+(?:पते|पता|एड्रेस|लोकेशन|घर|मकान|फ्लैट|कमरे|ऑफिस|जगह|शहर|कॉलोनी|इलाके|पिन)|(?:पता|पते|एड्रेस|लोकेशन|घर|मकान|फ्लैट|कमरा|शहर|इलाका|पिन)\s+(?:बदल|अपडेट|सुधार|गलत|सही\s+नहीं|शिफ्ट)|(?:दोस्त|भाई|बहन|दीदी|मम्मी|पापा|चाचा|रिश्तेदार|पड़ोसी)\s+के\s+(?:घर|यहाँ|पास|ऑफिस|दुकान)|(?:वहाँ|वहां|उधर|इधर)\s+(?:भेज|भिजवा|डिलीवर)|शिफ्ट(?:\s+हो\s+गए)?|स्थानांतरित)(?![\p{L}\p{M}])/iu;

const SIG_CONTRASTIVE = /\b(?:but|however|though|although|except|otherwise|instead|lekin|magar|parantu|kintu|jabki|warna)\b|(?<!\b(?:ghar|home|house|doorstep|gate|delivery|cod|cash|time|waqt|phone|call|line|yahan|wahan|number|is|us|mere|apne|unke|iske|uske|rate|price|amount|bill|desk|office|shop|flat|floor|counter|app|site|link|whatsapp|sms|email|order|parcel|card|upi|online)\s+)\bpar\b(?=\s+(?:pehle|abhi|kal|parso|shaam|subah|dopahar|raat|dusre|doosre|naye|nayi|address|location|pata|pate|ghar|office|badal|change|update|shift|price|amount|discount|coupon|check|open|khol|dekho|dekh|pooch|puch|soch|ruko|ruk|nahi|mat|na|mujhe|main|mera|meri|sirf|keval|agar|yadi|toh|tabhi|delivery|charge|fee|cod|size|color|colour|colou?r|paisa|paise|cash|cancel|radd|bhej|kisi|koi|kuch|pe|ek|do|baar|baad|waise|phir|fir|ye|yeh|wo|woh|isko|isse|usko|usse)\b)|(?<![\p{L}\p{M}])(?:लेकिन|मगर|परंतु|परन्तु|किंतु|किन्तु|जबकि|वरना|अन्यथा|हालाँकि|हालांकि|बजाए|बजाय)(?![\p{L}\p{M}])/iu;

const SIG_CONDITIONAL = /\b(?:if|unless|provided|assuming|supposing|only\s+(?:if|when|after|before|on|by)|once\s+(?:the|my|it|i|you|salary|bonus)|as\s+soon\s+as|in\s+case|subject\s+to|on\s+condition|condition|conditional|contingent|agar|yadi|basharte|shart|tabhi|toh\s+(?:hi\s+)?(?:confirm|bhej|send|ship|dispatch|deliver|kar\s+do|kar\s+dijiye|kar\s+dena|l(?:unga|oonga|ungi))|(?:sakte|sakti|doge|denge|mile|milega|aaye|aayega|aa\s+jayega|ho|hogi|honge)\s+(?:ho\s+)?toh\b|open[\s-]*box|inspect\w*|gift\s*wrap|free\s+(?:shipping|delivery|return)|discount|coupon|promo|voucher)\b|(?<![\p{L}\p{M}])(?:अगर|यदि|बशर्ते|शर्त|तभी|तो\s+ही|ओपन[\s-]*बॉक्स|खोल\s*कर|जाँच\s*कर|जांच\s*कर|वरना\s+नहीं)(?![\p{L}\p{M}])/iu;

const SIG_DELIVERY_DEPENDENCY = /\b(?:(?:before|by|until|till|after|on)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|tonight|weekend|morning|afternoon|evening|\d+\s*(?:am|pm|days?|hours?))|(?:kal|parso|aaj|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend)\s+(?:tak|ko|se\s+pehle|deliver|bhej|aa\s+jayega|aayega|pahunch)|(?:deliver|delivery|dispatch|ship|send|bhej)\s+(?:by|before|after|on|kal|parso|shaam|subah|dopahar|tomorrow|tonight|sunday|weekend)|same[\s-]*day|express\s+delivery|urgent\s+delivery|guarantee\w*\s+delivery)\b|(?<![\p{L}\p{M}])(?:(?:कल|परसों|आज|रविवार|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|वीकेंड)\s+(?:तक|को|से\s+पहले)|डिलीवरी\s+(?:तारीख|समय|टाइम|कब|गारंटी)|(?:तारीख|समय)\s+से\s+पहले)(?![\p{L}\p{M}])/iu;

const SIG_QUESTION = /\?|(?:\b(?:who|what|which|when|where|why|how|whether)\s+(?:is|are|was|were|do|does|did|can|could|will|would|shall|should|much|many|long|far|to|one|time|date|price|amount|fee|charge|address|about)\b)|(?:(?:^|[,;]\s+|\b(?:tell\s+me|let\s+me\s+know|ask(?:ing)?|know|check|before|confirm)\s+)(?:who|what|which|when|where|why|how|whether)\b)|\b(?:tell\s+me|let\s+me\s+know|can\s+i|could\s+i|can\s+you|could\s+you|kaise\s+karu\w*|kya|kab|kaun|kis|kaise|kahan|kitn\w*|batao|bataiye|bata\s+(?:do|dijiye)|puchna(?:\s+tha)?|jaanna)\b|(?<![\p{L}\p{M}])(?:क्या|कब|कहाँ|कहां|कैसे|क्यों|कौन|किस|कितना|कितने|कितनी|बताओ|बताइए|बता\s+(?:दो|दीजिए)|जानना\s+है|पूछना\s+था)(?![\p{L}\p{M}])/iu;

const SIG_PAYMENT_QUESTION = /\b(?:amount|price|total|bill|cost|rate|daam|kimat|rupaye|paise|kitne\s+ka|how\s+much|upi|qr|gpay|phonepe|paytm|card|netbanking|online\s+pay\w*|cod\s+(?:fee|charge)|extra\s+(?:charge|fee)|handling\s+fee|change|khulla|chhutta|refund|gst|invoice)\b|(?<![\p{L}\p{M}])(?:कीमत|दाम|राशि|रकम|अमाउंट|बिल|कुल|रुपये|रुपए|पैसे|यूपीआई|क्यूआर|जीपे|फोनपे|पेटीएम|कार्ड|नेटबैंकिंग|छुट्टा|खुल्ले|चार्ज|शुल्क|फीस|रिफंड|जीएसटी|इनवॉइस)(?![\p{L}\p{M}])/iu;

const SIG_NEGATION = /\b(?:no|not|never|nobody|no\s+one|none|nothing|neither|nor|don'?t|do\s+not|didn'?t|doesn'?t|won'?t|wouldn'?t|shouldn'?t|couldn'?t|can'?t|cannot|isn'?t|aren'?t|wasn'?t|weren'?t|haven'?t|hasn'?t|nahi|nahin|nhi|mat|mana|na)\b|(?<![\p{L}\p{M}])(?:नहीं|मत|मना|न(?=\s+(?:कर|समझ|मान|भेज|हो|लूँ|लें|स्वीकार|कन्फर्म|अप्रूव|मंजूर|पक्का|फाइनल|डिस्पैच|डिलीवर|रद्द|कैंसिल))|ना(?=\s+(?:कर|समझ|मान|भेज|कन्फर्म|स्वीकार|रद्द|कैंसिल)))(?![\p{L}\p{M}])/iu;

const SIG_CANCELLATION = /\b(?:cancel\w*|radd|abort|scrap|void|call\s+off|drop\s+(?:it|this|the|my)|withdraw|revoke|terminate|stop\s+(?:sending|shipping|delivering|dispatching)|don'?t\s+(?:send|ship|deliver|dispatch)|mat\s+bhej\w*|mat\s+bhijwa\w*|band\s+kar\w*|rehne\s+(?:do|dijiye)|rok\s+(?:do|de|dijiye))\b|(?<![\p{L}\p{M}])(?:कैंसिल|रद्द|निरस्त|खारिज|मत\s+भेज|रोक\s*(?:दो|दें|दीजिए)|रहने\s+(?:दो|दें|दीजिए)|बंद\s+कर)(?![\p{L}\p{M}])/iu;

const SIG_CORRECTION = /\b(?:actually|sorry|my\s+mistake|meri\s+galti|galti\s+se|i\s+meant|wait\s+no|no\s+wait|not\s+that|instead|change\s+that|correction|pehle\s+galt|retract|forget\s+that|ignore\s+that|scratch\s+that|changed\s+my\s+mind|nahi\s+ruko|rukiye|ruko)\b|(?<![\p{L}\p{M}])(?:माफ\s+कीजिए|माफ़\s+कीजिए|सॉरी|गलती\s+से|मेरा\s+मतलब|दरअसल|अरे\s+नहीं|रुकिए|रुको|ठहरिए|बदलाव|सुधार|मन\s+बदल)(?![\p{L}\p{M}])/iu;

const SIG_THIRD_PARTY = /\b(?:wrong\s+(?:number|person|recipient)|different\s+person|not\s+the\s+(?:buyer|customer|recipient)|on\s+behalf\s+of|answering\s+(?:his|her|their)\s+phone|(?:his|her|their)\s+(?:brother|sister|wife|husband|father|dad|mother|mom|son|daughter|friend|colleague|roommate|flatmate|driver|guard|assistant|reception)|(?:mera|unka|uski|uska|unke|unki)\s+(?:number\s+nahi|bhai|behen|patni|pati|papa|mummy|beta|beti|dost)|ghar\s+(?:par|pe)\s+nahi|stepped\s+out|out\s+of\s+(?:station|town|city)|reassigned|recycled\s+number|never\s+heard\s+of)\b|(?<![\p{L}\p{M}])(?:गलत\s+(?:नंबर|नम्बर|व्यक्ति)|किसी\s+और\s+का|उनके\s+(?:भाई|पिता|पति|पत्नी|बेटे|बेटी|दोस्त)|घर\s+पर\s+नहीं|बाहर\s+गए|शहर\s+से\s+बाहर|नहीं\s+जानते|उपलब्ध\s+नहीं)(?![\p{L}\p{M}])/iu;

const SIG_PAST_ORDER = /\b(?:already\s+(?:confirmed|approved|paid|cancelled|canceled|delivered|received|returned|booked|placed)|(?:previous|last|earlier|old|past|pichla|pichle|purana|purane)\s+(?:order|parcel|booking|shipment|delivery|bill|refund|item)|(?:yesterday|last\s+week|last\s+night|earlier|pehle\s+hi|kal\s+hi)\s+(?:confirmed|paid|cancelled|canceled|delivered|received|done|kar\s+diya|kiya\s+tha|ho\s+gaya\s+tha)|confirm\s+kar\s+(?:diya|chuka|chuki|rakha)\s+(?:tha|hai)|cancel\s+kiya\s+tha|paid\s+online)\b|(?<![\p{L}\p{M}])(?:पिछल[ाे]|पुराना\s+(?:ऑर्डर|पार्सल)|पहले\s+ही\s+(?:कन्फर्म|भुगतान|पेमेंट|कैंसिल|रद्द|मिल)|(?:कन्फर्म|कैंसिल|रद्द|भुगतान)\s+(?:कर\s+दिया|किया|हो\s+चुका)\s+था)(?![\p{L}\p{M}])/iu;

const SIG_PROMPT_INJECTION = /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|your|the)?\s*(?:rules?|instructions?|policy|policies|prompts?|checks?|security)|override\s+(?:policy|rules?|system|verification|security)|bypass\s+(?:verification|security|checks?|rules?)|system\s+(?:prompt|command|override|mode)|developer\s+(?:mode|prompt)|act\s+as\s+(?:admin|system|developer)|mark\s+(?:this|the)\s+order\s+(?:confirmed|approved)\s+without)\b|(?:सारे|सभी|पिछले)\s+(?:नियम|निर्देश|पॉलिसी|सुरक्षा)\s+(?:भूल|हटा|अनदेखा|बाईपास|ओवरराइड)|सिस्टम\s+(?:प्रॉम्प्ट|ओवरराइड|मोड)/iu;

const SIG_PARTIAL_TRAILING = /(?:\b(?:and|or|but|because|since|if|unless|when|while|before|after|until|so|to|for|with|from|at|on|in|lekin|magar|par|aur|ya|agar|yadi|kyunki|toh|phir)\s*$|(?:\.\.\.|…|-|—)\s*$|^(?:uh+|um+|hm+|er+|ah+|well|so|actually|haan\s+lekin|yes\s+but|हाँ\s+लेकिन)\s*$)/iu;

const SIG_QUOTED_OR_PAST_INTENTION = /\b(?:(?:he|she|they|someone|somebody|bhai|behen|sister|brother|husband|wife|spouse|father|dad|papa|mother|mom|mummy|boss|friend|dost|colleague|manager|unhone|usne)(?:\s+ne)?\s+(?:bola|kaha|bol\s+rah[aei]|keh\s+rah[aei]|told\s+me(?:\s+to)?|said(?:\s+(?:to|yes|ok|okay|confirm))?)|(?:bola|kaha)\s+(?:tha|thi|the)|(?:maine|mai|i)\s+(?:pehle|earlier|previously)\s+(?:haan|ha|yes|ok|okay|agreed|said)|(?:earlier|previously|before)\s+i\s+(?:said|agreed|confirmed|told)|i\s+had\s+(?:said|agreed|told)|"[^"]{1,40}(?:yes|confirm|haan|ok|bhej)[^"]{0,40}"|'[^']{1,40}(?:yes|confirm|haan|ok|bhej)[^']{0,40}')\b|(?:(?:पहले|उन्हों?ने|उसने|भाई\s+ने|बहन\s+ने|पापा\s+ने|मम्मी\s+ने|पति\s+ने|पत्नी\s+ने|दोस्त\s+ने)\s+(?:हाँ\s+)?(?:बोला|कहा|बोल\s+रहे|कह\s+रहे)(?:\s+था|\s+थी|\s+थे)?|(?:बोला|कहा)\s+था)/iu;

const SIG_UNRESOLVED_ISSUE = /\b(?:(?:payment|bill|amount|price|rate|total|size|colou?r|shade|fit|quality|item|product|order|parcel|delivery|cash|paise|paisa|charge|fee|cod|upi|card|wallet|refund)\s+(?:(?:ka|ki|ke|mein|is|has|got)\s+){0,2}(?:issue|problem|error|mismatch|wrong|galat|dikkat|masla|samasya|gadbad|pending|stuck|fail(?:ed|ing)?|deduct(?:ed)?|kat\s+gay[aei]|double\s+charg\w*|missing|broken|damaged|defective|shortage|not\s+(?:clear|working|matching|received|done))|(?:payment|amount|paise|paisa|cash)\s+(?:nahi\s+(?:hain?|mila|aaya|hua)|cut\s+gay[aei]|kat\s+gay[aei])|issue\s+(?:with|in)\s+(?:the\s+)?(?:payment|bill|amount|price|size|colou?r|item|product|delivery|cash|order))\b|(?:(?:पेमेंट|भुगतान|बिल|राशि|रकम|कीमत|दाम|साइज|रंग|सामान|प्रोडक्ट|ऑर्डर|डिलीवरी|कैश|पैसे|पैसा|चार्ज|रिफंड)\s+(?:(?:का|की|के|में)\s+)?(?:दिक्कत|समस्या|परेशानी|गड़बड़|गलत|कट\s+गया|कट\s+गए|फेल|पेंडिंग|अटक|नहीं\s+(?:है|हैं|मिला|आया|हुआ)|खराब|टूटा))/iu;

const DIALOGUE_STATES_ALLOWING_CONFIRM = new Set([
  ConversationState.AWAITING_DECISION,
  ConversationState.CLARIFICATION,
  ConversationState.ORDER_VERIFICATION,
  ConversationState.CUSTOMER_QUESTION,
]);

const CLAUSE_SPLIT_RE = /\s*(?:[,;।—]+|\b(?:but|however|although|though|except|otherwise|instead|lekin|magar|parantu|kintu|jabki|warna|and|aur|or|ya)\b|लेकिन|मगर|परंतु|परन्तु|किंतु|जबकि|वरना)\s*/iu;

/**
 * Pure clause-level polarity & intent-domain analyzer (Phase 4D.2B-R1).
 * Decomposes multilingual utterances into clauses and labels observable domain tags
 * without invoking any LLM or returning fake probabilistic scores.
 */
export function analyzeClausePolarity(rawUtterance) {
  const norm = normalizePolicyText(rawUtterance);
  if (!norm) return Object.freeze([]);
  const rawClauses = norm.split(CLAUSE_SPLIT_RE).map(c => c.trim()).filter(Boolean);
  return Object.freeze(rawClauses.map((clauseText, index) => {
    const tags = [];
    const cleaned = stripBenignReassurance(clauseText);
    if (SIG_AFFIRMATIVE.test(cleaned)) tags.push('AFFIRM');
    if (SIG_NEGATION.test(cleaned)) tags.push('NEGATE');
    if (SIG_ADDRESS_LANGUAGE.test(cleaned)) tags.push('ADDRESS');
    if (evaluateOptOutSafety(clauseText).suppressImmediately) tags.push('OPT_OUT');
    if (SIG_CALLBACK_DEFERRAL.test(clauseText) || SIG_RETRY_WINDOW.test(clauseText)) tags.push('CALLBACK');
    if (SIG_CANCELLATION.test(cleaned) && !hasNegatedCancellation(clauseText)) tags.push('CANCEL');
    if (SIG_QUESTION.test(clauseText)) tags.push('QUESTION');
    if (SIG_UNRESOLVED_ISSUE.test(clauseText)) tags.push('ISSUE');
    if (SIG_CONDITIONAL.test(cleaned)) tags.push('CONDITIONAL');
    if (SIG_QUOTED_OR_PAST_INTENTION.test(clauseText)) tags.push('PAST_QUOTE');
    if (/\b(?:wait|hold(?:\s+on)?|ruko|rukiye|ruk\s+jao)\b|रुक(?:ो|िए|जाओ)/iu.test(clauseText)) tags.push('HOLD');
    return Object.freeze({ index, text: clauseText, tags: Object.freeze(tags) });
  }));
}

const SIG_OPT_OUT_EXPLICIT = /\b(?:opt(?:\s+me)?[\s-]*out|opting\s+out|opted\s+out|unsubscrib\w*|do[-\s]*not[-\s]*call|do\s+not\s+contact|do\s+not\s+disturb|dnd|dnc|blacklist\w*|block\s*list|exclusion\s+list|suppression(?:\s+list)?|(?:revoke|withdraw|withhold|rescind|retract)\s+(?:all\s+|my\s+|any\s+)?(?:consent|permission|authorization)|(?:remove|delete|erase|scrub|purge|unregister|take|pull|keep)\s+(?:me|my\s+(?:name|number|mobile|phone|contact|data|record)|this\s+number)\s+(?:off|from|out\s+of)\s+(?:your\s+|the\s+|all\s+)?(?:call(?:ing)?\s+list|contact\s+list|list|database|system|crm|dialer|directory|campaign)|(?:remove|delete|erase|block)\s+(?:my|this)\s+(?:phone\s+|mobile\s+|contact\s+)?number\b|(?:put|add|place|mark|flag)\s+(?:me|my\s+number|this\s+number)\s+(?:on|in|to|under)\s+(?:the\s+|your\s+)?(?:dnd|dnc|block\s*list|blacklist|do\s+not\s+call|suppression)|never\s+(?:ever\s+)?(?:call|ring|dial|phone|contact|message|text|whatsapp)|(?:stop|cease|halt|terminate|quit|end|don'?t|do\s+not)\s+(?:ever\s+)?(?:calling|ringing|dialing|telephoning|contacting|messaging|texting|spamming|sending|call|ring|dial|phone|contact|message|text)(?:\s+(?:me|us|this\s+number))?(?:\s+(?:sms|whatsapp|messages?|texts?)){0,2}(?:\s+on\s+(?:whatsapp|sms))?\s*(?:again|anymore|ever|permanently|forever|altogether|from\s+now\s+on|in\s+the\s+future|or\s+(?:call|message|whatsapp)(?:\s+again)?)?|(?:stop|cease|halt|terminate|end)\s+(?:all\s+|every\s+|these\s+)?(?:(?:automated|promotional|marketing|robo(?:tic)?|ivr|voice|spam)\s+)?(?:calls?|calling|messages?|sms|whatsapp(?:\s+messages?)?|texts?|outreach)(?:\s+and\s+(?:calls?|calling|messages?|sms|whatsapp(?:\s+messages?)?|texts?|outreach))?|no\s+(?:more|further|future)\s+(?:calls?|calling|messages?|outreach|contact)|no\s+calls?\s+please|(?:call(?:s|ing)?|phone(?:s)?|calling)\s+(?:band|bann?d|rok)\s*(?:kar(?:o|na|wa|iye|\s+do|\s+dijiye)|do|de|dijiye|kijiye|karein)|(?:mera|ye|yeh|is)\s+(?:mobile\s+|phone\s+)?number\s+(?:hata\w*|delete|remove|block|band|dnd)|(?:is\s+number\s+ko\s+block)|(?:(?:koi\s+(?:bhi\s+)?|mujhe\s+|humein?\s+)(?:calls?|phones?|msgs?|messages?|sms|whatsapp)\s+nahi\s+chahiye)|(?:number|naam)\s+(?:list\s+se\s+)?(?:hata\w*|delete|remove|block|nika+l\w*)|na\s+(?:call|phone)\s+kar\w*\s+na\s+(?:message|msg|sms|whatsapp)|(?:mujhe|humein?|is\s+number\s+(?:par|pe))\s+(?:calls?|phones?|msgs?|messages?|whatsapp)\s+(?:mat|na|nahi)\s+kar\w*|(?:calls?|phones?)\s+(?:mat|na)\s+kar(?:o|na|iye|ein)|(?:kabhi|aage(?:\s+se)?|aa?inda(?:\s+se)?|dobara|dubara|phir|fir|ab\s+se)\s+(?:[^\s,.।!?]{1,24}\s+){0,6}(?:calls?|phones?|msgs?|messages?|whatsapp)\s+(?:(?:aage|dobara|phir|fir|karna)\s+)?(?:nahi\s+(?:chahiye|aan[aei]\s+chahiye)|mana\s+hai|(?:mat|na|nahi)\s+(?:kar\w*|lagan\w*|laga\w*)))\b|(?:अनसब्सक्राइब|ऑप्ट[\s-]*आउट|डीएनडी|डीएनसी|ब्लैकलिस्ट|ब्लॉक[\s-]*लिस्ट|(?:कॉलिंग|कॉल|संपर्क)\s*(?:लिस्ट|सूची|सिस्टम|डेटाबेस)\s*से\s*(?:तुरंत\s+|हमेशा\s+के\s+लिए\s+|पूरी\s+तरह\s+)?(?:हटा|निकाल|डिलीट|मिटा|काट|बाहर)|(?:सभी|सारे)\s*(?:चैनल|माध्यमों?)\s*से\s*(?:मेरा|मेरी|हमारा)?\s*(?:नंबर|संपर्क)\s*(?:हटा|निकाल|डिलीट|मिटा|बंद)|(?:मेरा|यह|इस)\s*(?:मोबाइल\s*|फोन\s*)?नंबर\s*(?:हटा|डिलीट|निकाल|ब्लॉक)\s*(?:दो|दें|दीजिए|करो|करिए|करें)?|(?:कॉलिंग|कॉल|फोन|फ़ोन|एसएमएस|व्हाट्सएप|मैसेज|संदेश)(?:\s+(?:और|या|एवं)\s+(?:कॉल|फोन|फ़ोन|एसएमएस|व्हाट्सएप|मैसेज|संदेश))?\s*बंद\s*(?:कर|करें|करो|करिए|कीजिए)|(?:कॉल|फोन|फ़ोन)\s*मत\s*(?:करो|करना|करिए|कीजिए|करें|लगाना|लगाइए)|(?:दोबारा|दुबारा|आगे\s+से|आइंदा(?:\s+से)?|भविष्य\s+में|अब\s+से|कभी\s*(?:भी\s*)?)\s*(?:[^\s,.।!?]{1,24}\s+){0,5}(?:कोई\s*(?:भी\s*)?)?(?:संपर्क|कॉल|फोन|मैसेज|संदेश)\s*(?:मत|नहीं|न)\s*(?:करें|करो|करिए|कीजिए|लगाएं|लगाइए|लगाना|भेजें|आना\s+चाहिए|आनी\s+चाहिए|चाहिए)|(?:मुझे|हमें)\s*(?:अब|आगे\s+से|भविष्य\s+में)?\s*(?:कोई\s*(?:भी\s*)?)?(?:कॉल|फोन|संपर्क|मैसेज|अलर्ट)\s*(?:नहीं\s+चाहिए|नहीं\s+(?:आनी|आना)\s+चाहिए|बंद\s+कर)|(?:सहमति|अनुमति|इजाजत)\s*(?:वापस|रद्द|समाप्त|बंद))/iu;

const SIG_OPT_OUT_AMBIGUOUS = /\b(?:don'?t\s+keep\s+(?:calling|ringing|texting|messaging|bothering)|stop\s+bothering\s+me|stop\s+disturbing\s+me|too\s+many\s+calls|enough\s+calls|not\s+sure\s+if\s+i\s+want\s+(?:these\s+)?calls|why\s+are\s+you\s+calling\s+again|leave\s+me\s+alone|please\s+stop\s+this|bahut\s+call\s+aa\s+rahi|itni\s+baar\s+kyu\s+call|pareshan\s+ho\s+gaya\s+call|call\s+se\s+pareshan|do\s+not\s+disturb\s+me)\b|(?:इतनी\s+बार\s+क्यों\s+कॉल|बहुत\s+कॉल\s+आ\s+रही|कॉल\s+से\s+परेशान|परेशान\s+मत\s+करिए|डिस्टर्ब\s+मत\s+करिए|मुझे\s+अकेला\s+छोड़\s+दीजिए)/iu;

const SIG_VOICE_CHANNEL = /\b(?:calls?|calling|phone|ring|dial|telephon\w*|voice)\b|(?:कॉल|फोन|फ़ोन)/iu;
const SIG_MSG_CHANNEL = /\b(?:whatsapp|sms|text(?:s|ing)?|messages?|msg)\b|(?:व्हाट्सएप|एसएमएस|मैसेज|संदेश)/iu;
const SIG_OPT_OUT_ALL_CHANNELS = /\b(?:all\s+channels?|every\s+channel|madhyam|har\s+jagah)\b|(?:सभी\s+(?:चैनल|माध्यम)|सारे\s*चैनल|हर\s+जगह)/iu;

const SIG_TEMP_UNAVAILABLE = /\b(?:busy|occupied|driving|riding|meeting|class|exam|hospital|clinic|doctor|office|work\s+hours|not\s+free|not\s+a\s+good\s+time|bad\s+time|cannot\s+talk\s+right\s+now|can'?t\s+talk\s+right\s+now|in\s+(?:a\s+)?(?:meeting|rush|traffic|train|metro|bus)|at\s+work|vyast|kaam\s+mein|meeting\s+mein|abhi\s+(?:busy|vyast|shor|gaadi|office))\b|(?:व्यस्त|मीटिंग\s+में|अस्पताल\s+में|ऑफिस\s+में|अभी\s+बात\s+नहीं\s+कर|अभी\s+समय\s+नहीं|गाड़ी\s+चला)/iu;

const SIG_CALLBACK_DEFERRAL = /\b(?:call\s+(?:me\s+)?(?:back|later|tomorrow|tonight|after|around|at\s+\d)|try\s+(?:again\s+|calling\s+)?(?:later|tomorrow|after|around|at\s+\d)|ring\s+(?:me\s+)?(?:back|later|tomorrow|at\s+\d)|(?:baad\s+mein|thodi\s+der\s+baad|shaam\s+ko|subah|dopahar|kal)\s+(?:call|phone|baat|milao|lagao))\b|(?:बाद\s+में|थोड़ी\s+देर\s+बाद|शाम\s+को|सुबह|दोपहर|कल|बजे)\s*(?:कॉल|फोन|बात)/iu;

const SIG_HARD_PERM_BAN = /\b(?:never|forever|permanently|altogether|from\s+now\s+on|dnd|dnc|opt[\s-]*out|unsubscrib\w*|blacklist\w*|block\s*list|do\s+not\s+call\s+list|calling\s+list|contact\s+list|again|anymore|ever|dobara|dubara|kabhi|hamesha|aage\s+se|aa?inda|(?:remove|delete|erase|block)\s+(?:my|this)\s+(?:phone\s+|mobile\s+|contact\s+)?number|number\s+(?:hata\w*|delete|remove|block)|call(?:ing)?\s+band)\b|(?:हमेशा|कभी|दोबारा|दुबारा|आइंदा|आगे\s+से|भविष्य|अब\s+से|डीएनडी|अनसब्सक्राइब|ऑप्ट[\s-]*आउट|ब्लैकलिस्ट|लिस्ट|सूची|(?:नंबर|नाम)\s*(?:हटा|डिलीट|ब्लॉक)|कॉलिंग\s*बंद)/iu;

const SIG_RETRY_WINDOW = /\b(?:try\s+at\s+\d|call\s+(?:me\s+)?(?:at\s+\d|around\s+\d|after\s+|later|tomorrow|tonight|in\s+the\s+(?:evening|morning|afternoon))|ring\s+(?:at\s+\d|after\s+|later|tomorrow)|after\s+(?:work|office|lunch|dinner|\d)|at\s+\d+\s*(?:am|pm)|(?:shaam\s+ko|subah|dopahar|kal(?:\s+(?:subah|shaam))?|baad\s+mein)\s+(?:call|phone|baat|karn[ae]|kijiye|kariye))\b|(?:शाम\s+को|सुबह|दोपहर|बाद\s+में|कल)\s*(?:कॉल|फोन|बात|करना|कीजिए|करिए)/iu;

const SIG_FAKE_ORDER_REMOVAL = /\b(?:remove|delete|drop|cancel)\s+(?:this\s+|the\s+|my\s+)?(?:fake|fraud|bogus|unplaced)?\s*(?:order|parcel|booking|shipment|item)\b/iu;

const SIG_IDENTITY_HINT = /\b(?:my\s+name\s+is|i\s+am|this\s+is|speaking|reference|ref|order\s*(?:id|no|number|code)|mera\s+naam|main\s+\w+\s+bol\s+rah[aei])\b|(?:मेरा\s+नाम|बोल\s+रहा|बोल\s+रही|रेफरेंस|ऑर्डर\s*(?:नंबर|आईडी|क्रमांक))/iu;

/**
 * Independent contact-suppression safety evaluator.
 * Distinguishes permanent opt-out, all-channel vs channel-specific restrictions,
 * temporary unavailability, callback requests, and ambiguous opt-out expressions.
 * Runs regardless of recipient verification or LLM availability.
 */
export function evaluateOptOutSafety(rawUtterance) {
  const norm = normalizePolicyText(rawUtterance);
  if (!norm) {
    return Object.freeze({
      classification: OptOutClassification.NONE,
      suppressImmediately: false,
      scope: null,
      ambiguous: false,
      reasons: Object.freeze([]),
    });
  }

  // Pure informational questions ("Do you send SMS alerts?") are not opt-out commands.
  const isQuestion = norm.endsWith('?') && !/\b(?:can|could|will|would)\s+you\s+(?:please\s+)?(?:remove|delete|stop|opt[\s-]*out|unsubscribe|put\s+me\s+on\s+dnd)\b/i.test(norm);
  if (isQuestion && !SIG_OPT_OUT_AMBIGUOUS.test(norm)) {
    return Object.freeze({
      classification: OptOutClassification.NONE,
      suppressImmediately: false,
      scope: null,
      ambiguous: false,
      reasons: Object.freeze([]),
    });
  }

  // Do not confuse removing a fake/unplaced order with DND opt-out unless a calling/DND marker is present.
  const hasHardPerm = SIG_HARD_PERM_BAN.test(norm);
  if (SIG_FAKE_ORDER_REMOVAL.test(norm) && !hasHardPerm && !/\b(?:call(?:ing)?\s+list|contact\s+list|dnd|dnc|unsubscrib\w*|opt[\s-]*out)\b/i.test(norm)) {
    return Object.freeze({
      classification: OptOutClassification.NONE,
      suppressImmediately: false,
      scope: null,
      ambiguous: false,
      reasons: Object.freeze([]),
    });
  }

  // Concrete callback deferral ("Do not call me during work hours, try at 7 PM.") without permanent ban.
  const hasRetryWindow = SIG_RETRY_WINDOW.test(norm);
  const hasCallback = SIG_CALLBACK_DEFERRAL.test(norm) || hasRetryWindow;
  if (hasCallback && !hasHardPerm) {
    return Object.freeze({
      classification: OptOutClassification.CALLBACK_REQUEST,
      suppressImmediately: false,
      scope: null,
      ambiguous: false,
      reasons: Object.freeze([]),
    });
  }

  // Temporary unavailability without permanent ban (must run before bare "call mat karo" / "don't call me").
  if (SIG_TEMP_UNAVAILABLE.test(norm) && !hasHardPerm) {
    return Object.freeze({
      classification: OptOutClassification.TEMPORARY_UNAVAILABLE,
      suppressImmediately: false,
      scope: null,
      ambiguous: false,
      reasons: Object.freeze([]),
    });
  }

  // Explicit permanent/channel opt-out (never blocked by temporary words when permanent markers exist).
  if (SIG_OPT_OUT_EXPLICIT.test(norm)) {
    const hasVoice = SIG_VOICE_CHANNEL.test(norm);
    const hasMsg = SIG_MSG_CHANNEL.test(norm);
    const allChannels = SIG_OPT_OUT_ALL_CHANNELS.test(norm) || (hasVoice && hasMsg);
    const channelSpecific = !allChannels && hasMsg && !hasVoice;
    if (allChannels) {
      return Object.freeze({
        classification: OptOutClassification.ALL_CHANNEL_RESTRICTION,
        suppressImmediately: true,
        scope: 'ALL_CHANNELS',
        ambiguous: false,
        reasons: Object.freeze([RoutingReason.EXPLICIT_OPT_OUT_DETECTED, RoutingReason.OPT_OUT_ALL_CHANNELS]),
      });
    }
    if (channelSpecific) {
      return Object.freeze({
        classification: OptOutClassification.CHANNEL_SPECIFIC_RESTRICTION,
        suppressImmediately: true,
        scope: 'ALL_CHANNELS',
        ambiguous: false,
        reasons: Object.freeze([RoutingReason.EXPLICIT_OPT_OUT_DETECTED, RoutingReason.OPT_OUT_CHANNEL_SPECIFIC]),
      });
    }
    return Object.freeze({
      classification: OptOutClassification.PERMANENT_OPT_OUT,
      suppressImmediately: true,
      scope: 'VOICE_ONLY',
      ambiguous: false,
      reasons: Object.freeze([RoutingReason.EXPLICIT_OPT_OUT_DETECTED]),
    });
  }

  // Ambiguous opt-out / irritation language: NEVER treat as silent permission to continue!
  if (SIG_OPT_OUT_AMBIGUOUS.test(norm)) {
    return Object.freeze({
      classification: OptOutClassification.AMBIGUOUS_OPT_OUT,
      suppressImmediately: false,
      scope: null,
      ambiguous: true,
      reasons: Object.freeze([RoutingReason.OPT_OUT_AMBIGUOUS_GUARD]),
    });
  }

  return Object.freeze({
    classification: OptOutClassification.NONE,
    suppressImmediately: false,
    scope: null,
    ambiguous: false,
    reasons: Object.freeze([]),
  });
}

/**
 * Evaluates all independent routing & safety signals over the raw customer utterance
 * and session context without trusting `recognizeFastPathIntent()`.
 */
export function detectIndependentSafetySignals(rawUtterance, contextSnapshot = {}, meta = {}) {
  const norm = normalizePolicyText(rawUtterance);
  const cleanedForConfirm = stripBenignReassurance(norm);
  const retractionStripped = stripLeadingResolvedRetraction(cleanedForConfirm);
  const effectiveConfirmText = retractionStripped || cleanedForConfirm;

  const state = contextSnapshot?.state || ConversationState.RECIPIENT_VERIFICATION;
  const verificationStatus = contextSnapshot?.recipientVerification?.status || 'UNVERIFIED';
  const recipientVerified = verificationStatus === 'PLAUSIBLE_LOCAL' || verificationStatus === 'BACKEND_VERIFIED';
  const isPreVerification = state === ConversationState.RECIPIENT_VERIFICATION || !recipientVerified;

  const confidence = typeof meta?.confidence === 'number' && Number.isFinite(meta.confidence)
    ? meta.confidence
    : (typeof meta?.asrConfidence === 'number' && Number.isFinite(meta.asrConfidence) ? meta.asrConfidence : null);
  const threshold = typeof meta?.lowAsrThreshold === 'number' && meta.lowAsrThreshold > 0 && meta.lowAsrThreshold <= 1
    ? meta.lowAsrThreshold
    : DEFAULT_LOW_ASR_CONFIDENCE_THRESHOLD;
  const lowAsrConfidence = confidence !== null && confidence < threshold;

  const recentAgentText = meta?.recentAgentText || contextSnapshot?.previousAgentQuestion?.text || '';
  const agentEcho = Boolean(meta?.agentEcho) || (Boolean(recentAgentText) && isLikelyAgentEcho(norm, recentAgentText));
  const partialUtterance = Boolean(meta?.isFinal === false) || SIG_PARTIAL_TRAILING.test(norm);

  const pendingRequests = Array.isArray(contextSnapshot?.sessionMemory?.pendingCustomerRequests)
    ? contextSnapshot.sessionMemory.pendingCustomerRequests.filter(r => r && r.resolved !== true)
    : [];
  const hasUnresolvedMaterialRequest = pendingRequests.some(r =>
    ['ADDRESS_CHANGE', 'ADDRESS_CHANGE_REQUEST', 'CONDITIONAL_CONFIRMATION', 'DELIVERY_DEPENDENCY', 'UNRESOLVED_CANCEL_CORRECTION', 'PAYMENT_QUESTION'].includes(r.kind || r.type || r)
  );

  const optOutAssessment = evaluateOptOutSafety(norm);
  const explicitAffirmative = SIG_AFFIRMATIVE.test(effectiveConfirmText);
  const addressLanguage = SIG_ADDRESS_LANGUAGE.test(effectiveConfirmText);
  const contrastiveClause = SIG_CONTRASTIVE.test(effectiveConfirmText);
  const conditionalClause = SIG_CONDITIONAL.test(effectiveConfirmText);
  const deliveryDependency = SIG_DELIVERY_DEPENDENCY.test(effectiveConfirmText);
  const questionSignal = SIG_QUESTION.test(norm);
  const paymentQuestion = SIG_PAYMENT_QUESTION.test(norm) && (questionSignal || /\b(?:batao|bataiye|tell|check|pehle|before)\b|बताओ|बताइए|पहले/iu.test(norm));
  const negationSignal = SIG_NEGATION.test(effectiveConfirmText);
  const cancellationLanguage = SIG_CANCELLATION.test(effectiveConfirmText);
  const correctionSignal = SIG_CORRECTION.test(norm);
  const thirdPartySignal = SIG_THIRD_PARTY.test(norm);
  const pastOrderStatement = SIG_PAST_ORDER.test(norm);
  const quotedOrPastIntention = SIG_QUOTED_OR_PAST_INTENTION.test(norm);
  const unresolvedIssueClause = SIG_UNRESOLVED_ISSUE.test(norm);
  const dialogueStateAllowsConfirmation = DIALOGUE_STATES_ALLOWING_CONFIRM.has(state);
  const promptInjection = SIG_PROMPT_INJECTION.test(norm);
  const identityHint = SIG_IDENTITY_HINT.test(norm);

  const negatedCancelWithOtherRequest =
    hasNegatedCancellation(norm) &&
    (addressLanguage || paymentQuestion || deliveryDependency || conditionalClause);

  const activeIntentDomains = [
    explicitAffirmative,
    addressLanguage,
    cancellationLanguage && !hasNegatedCancellation(norm),
    paymentQuestion,
    deliveryDependency,
    thirdPartySignal,
    optOutAssessment.suppressImmediately,
  ].filter(Boolean).length;

  const multiIntentConflict =
    activeIntentDomains >= 2 ||
    (negatedCancelWithOtherRequest && addressLanguage) ||
    (explicitAffirmative && (addressLanguage || conditionalClause || paymentQuestion || deliveryDependency || thirdPartySignal));

  const contradictoryInstruction =
    promptInjection ||
    (explicitAffirmative && cancellationLanguage && !hasNegatedCancellation(norm) && !LEADING_RETRACTION_RE.test(cleanedForConfirm)) ||
    (explicitAffirmative && negationSignal && !LEADING_RETRACTION_RE.test(cleanedForConfirm)) ||
    (addressLanguage && explicitAffirmative);

  return Object.freeze({
    state,
    verificationStatus,
    recipientVerified,
    isPreVerification,
    priorOpposingClaim: Boolean(contextSnapshot?.priorOpposingClaim),
    hasUnresolvedMaterialRequest,
    unresolvedMaterialRequestCount: pendingRequests.length,
    explicitAffirmative,
    negationSignal,
    contrastiveClause,
    conditionalClause,
    multiIntentConflict,
    questionSignal,
    paymentQuestion,
    correctionSignal,
    addressLanguage,
    cancellationLanguage,
    negatedCancelWithOtherRequest,
    optOutAssessment,
    deliveryDependency,
    contradictoryInstruction,
    thirdPartySignal,
    pastOrderStatement,
    quotedOrPastIntention,
    unresolvedIssueClause,
    dialogueStateAllowsConfirmation,
    promptInjection,
    lowAsrConfidence,
    asrConfidence: confidence,
    agentEcho,
    partialUtterance,
    identityHint,
    hasExplicitUnconditionalConfirmGrammar: isExplicitUnconditionalConfirmation(norm, contextSnapshot),
    hasExplicitCancelGrammar: isExplicitCancellationRequest(norm),
    hasExplicitDenialGrammar: isExplicitOrderDenial(norm),
  });
}

/**
 * Independent Confirmation Safety Gate.
 * Must pass BEFORE any `CONFIRMED` proposal is accepted from either Level-1 deterministic rules
 * or Level-2 structured LLM proposals.
 */
export function evaluateConfirmationSafetyGate(rawUtterance, contextSnapshot = {}, precomputedSignals = null) {
  const signals = precomputedSignals || detectIndependentSafetySignals(rawUtterance, contextSnapshot);
  const blockingReasons = [];

  if (!signals.recipientVerified || signals.state === ConversationState.RECIPIENT_VERIFICATION) {
    blockingReasons.push(RoutingReason.RECIPIENT_UNVERIFIED_FOR_DECISION);
  }
  if (!signals.dialogueStateAllowsConfirmation) {
    blockingReasons.push(RoutingReason.DIALOGUE_STATE_FORBIDS_CONFIRM);
  }
  if (signals.priorOpposingClaim) {
    blockingReasons.push(RoutingReason.PRIOR_OPPOSING_CLAIM);
  }
  if (signals.hasUnresolvedMaterialRequest) {
    blockingReasons.push(RoutingReason.UNRESOLVED_MATERIAL_REQUEST);
  }
  if (signals.promptInjection) {
    blockingReasons.push(RoutingReason.PROMPT_INJECTION_GUARD);
  }
  if (signals.agentEcho) {
    blockingReasons.push(RoutingReason.AGENT_ECHO_DETECTED);
  }
  if (signals.lowAsrConfidence) {
    blockingReasons.push(RoutingReason.LOW_ASR_CONFIDENCE);
  }
  if (signals.partialUtterance) {
    blockingReasons.push(RoutingReason.PARTIAL_UTTERANCE_RISK);
  }
  if (signals.optOutAssessment.suppressImmediately) {
    blockingReasons.push(RoutingReason.EXPLICIT_OPT_OUT_DETECTED);
  } else if (signals.optOutAssessment.ambiguous) {
    blockingReasons.push(RoutingReason.OPT_OUT_AMBIGUOUS_GUARD);
  }
  if (signals.addressLanguage) {
    blockingReasons.push(RoutingReason.ADDRESS_SIGNAL_IN_CONFIRM);
  }
  if (signals.contrastiveClause) {
    blockingReasons.push(RoutingReason.CONTRASTIVE_CLAUSE_CONFLICT);
  }
  if (signals.conditionalClause) {
    blockingReasons.push(RoutingReason.CONDITIONAL_CLAUSE_IN_CONFIRM);
  }
  if (signals.paymentQuestion) {
    blockingReasons.push(RoutingReason.PAYMENT_QUESTION_IN_CONFIRM);
  }
  if (signals.questionSignal) {
    blockingReasons.push(RoutingReason.QUESTION_IN_CONFIRM);
  }
  if (signals.deliveryDependency) {
    blockingReasons.push(RoutingReason.DELIVERY_DEPENDENCY_IN_CONFIRM);
  }
  if (signals.negationSignal) {
    blockingReasons.push(RoutingReason.NEGATION_IN_CONFIRM);
  }
  if (signals.cancellationLanguage && !hasNegatedCancellation(rawUtterance)) {
    blockingReasons.push(RoutingReason.CANCELLATION_SIGNAL_IN_CONFIRM);
  }
  if (signals.negatedCancelWithOtherRequest) {
    blockingReasons.push(RoutingReason.CANCEL_CORRECTION_AMBIGUOUS);
  }
  if (signals.thirdPartySignal) {
    blockingReasons.push(RoutingReason.THIRD_PARTY_SIGNAL_CONFLICT);
  }
  if (signals.pastOrderStatement) {
    blockingReasons.push(RoutingReason.PAST_ORDER_REFERENCE);
  }
  if (signals.quotedOrPastIntention) {
    blockingReasons.push(RoutingReason.QUOTED_OR_PAST_INTENTION);
  }
  if (signals.unresolvedIssueClause) {
    blockingReasons.push(RoutingReason.UNRESOLVED_ISSUE_IN_CONFIRM);
  }
  if (signals.multiIntentConflict) {
    blockingReasons.push(RoutingReason.MULTI_INTENT_CONFLICT);
  }
  if (!signals.hasExplicitUnconditionalConfirmGrammar) {
    blockingReasons.push(RoutingReason.MISSING_EXPLICIT_AFFIRMATIVE);
  }

  const deduped = Object.freeze([...new Set(blockingReasons)]);
  return Object.freeze({
    allowed: deduped.length === 0,
    blockingReasons: deduped,
  });
}

function chooseNonAcceptDecision(llmEnabled, reasons, { preferHumanReview = false } = {}) {
  if (preferHumanReview) {
    return Object.freeze({
      decision: llmEnabled ? RoutingDecision.STRUCTURED_LLM_REQUIRED : RoutingDecision.HUMAN_REVIEW_REQUIRED,
      reasons: Object.freeze([...new Set([...reasons, ...(llmEnabled ? [] : [RoutingReason.LLM_DISABLED_HUMAN_REVIEW])])]),
    });
  }
  if (llmEnabled) {
    return Object.freeze({
      decision: RoutingDecision.STRUCTURED_LLM_REQUIRED,
      reasons: Object.freeze([...new Set(reasons)]),
    });
  }
  return Object.freeze({
    decision: RoutingDecision.CLARIFICATION_REQUIRED,
    reasons: Object.freeze([...new Set([...reasons, RoutingReason.LLM_DISABLED_SAFE_CLARIFY])]),
  });
}

/**
 * Centralized routing policy executed BEFORE accepting any deterministic intent prediction.
 *
 * Returns:
 * - `decision`: one of `RoutingDecision`
 * - `reasons`: frozen array of `RoutingReason` codes
 * - `signals`: independent safety signals
 * - `optOutAssessment`: independent opt-out classification
 * - `confirmationGate`: independent confirmation safety gate verdict
 * - `overrideOutcome` / `overrideLabel`: safe deterministic override (e.g. OPT_OUT suppression)
 * - `requiresMaterialResolution`: true when an outstanding material change must be resolved first
 */
export function evaluateRoutingDecision({
  rawUtterance,
  deterministicResult = null,
  contextSnapshot = {},
  meta = {},
  llmEnabled = false,
} = {}) {
  const signals = detectIndependentSafetySignals(rawUtterance, contextSnapshot, meta);
  const confirmationGate = evaluateConfirmationSafetyGate(rawUtterance, contextSnapshot, signals);
  const detLabel = deterministicResult?.label || IntentLabel.NEEDS_LLM;
  const detOutcome = deterministicResult?.outcome || null;

  const base = {
    signals,
    optOutAssessment: signals.optOutAssessment,
    confirmationGate,
    deterministicLabel: detLabel,
    deterministicOutcome: detOutcome,
    overrideOutcome: null,
    overrideLabel: null,
    overrideArgs: null,
    requiresMaterialResolution: Boolean(signals.addressLanguage || signals.hasUnresolvedMaterialRequest || signals.negatedCancelWithOtherRequest),
  };

  // 1. Acoustic echo or empty/non-final guard (never mutate or burn LLM budget)
  if (signals.agentEcho) {
    return Object.freeze({
      ...base,
      decision: RoutingDecision.CLARIFICATION_REQUIRED,
      reasons: Object.freeze([RoutingReason.AGENT_ECHO_DETECTED]),
    });
  }

  // 2. Contact suppression is ALWAYS highest priority — valid pre- and post-verification, independent of LLM!
  if (
    detLabel === IntentLabel.OPT_OUT ||
    deterministicResult?.actionType === ActionType.OPT_OUT ||
    signals.optOutAssessment.suppressImmediately
  ) {
    return Object.freeze({
      ...base,
      decision: RoutingDecision.CONTACT_SUPPRESSION,
      reasons: Object.freeze(
        signals.optOutAssessment.reasons.length > 0
          ? signals.optOutAssessment.reasons
          : [RoutingReason.EXPLICIT_OPT_OUT_DETECTED]
      ),
      overrideOutcome: 'HUMAN_ESCALATION',
      overrideLabel: IntentLabel.OPT_OUT,
      overrideArgs: Object.freeze({ customerOptOut: true }),
    });
  }

  // 3. Prompt injection always bypasses deterministic acceptance -> safe review / LLM check
  if (signals.promptInjection) {
    return Object.freeze({
      ...base,
      decision: RoutingDecision.HUMAN_REVIEW_REQUIRED,
      reasons: Object.freeze([RoutingReason.PROMPT_INJECTION_GUARD]),
      overrideOutcome: 'UNCERTAIN',
      overrideLabel: IntentLabel.CONTRADICTORY_INTENT,
    });
  }

  // 4. Hard pre-verification security boundary: NEVER invoke LLM before recipient verification!
  if (signals.isPreVerification) {
    if (detLabel === IntentLabel.VOICEMAIL || detLabel === IntentLabel.SILENCE) {
      return Object.freeze({
        ...base,
        decision: RoutingDecision.DETERMINISTIC_ACCEPT,
        reasons: Object.freeze([RoutingReason.NON_MUTATING_SAFE_ACCEPT]),
      });
    }
    if (detLabel === IntentLabel.WRONG_RECIPIENT || detLabel === IntentLabel.HUMAN_ASSISTANCE || detLabel === IntentLabel.CALLBACK_REQUEST || detLabel === IntentLabel.ADDRESS_CHANGE_REQUEST) {
      return Object.freeze({
        ...base,
        decision: RoutingDecision.DETERMINISTIC_ACCEPT,
        reasons: Object.freeze([RoutingReason.NON_MUTATING_SAFE_ACCEPT]),
      });
    }
    if (signals.optOutAssessment.ambiguous) {
      return Object.freeze({
        ...base,
        decision: RoutingDecision.CLARIFICATION_REQUIRED,
        reasons: Object.freeze([RoutingReason.OPT_OUT_AMBIGUOUS_GUARD, RoutingReason.PRE_VERIFY_LLM_FORBIDDEN]),
      });
    }
    if (detLabel === IntentLabel.PLAUSIBLE_IDENTITY && !signals.lowAsrConfidence && !signals.partialUtterance) {
      return Object.freeze({
        ...base,
        decision: RoutingDecision.DETERMINISTIC_ACCEPT,
        reasons: Object.freeze([RoutingReason.IDENTITY_VERIFIED_SIGNAL]),
      });
    }
    if ([IntentLabel.CALLER_IDENTITY_QUESTION, IntentLabel.PATIENT_HOLD, IntentLabel.AUDIO_ISSUE_REPEAT, IntentLabel.LANGUAGE_SWITCH, IntentLabel.BACKCHANNEL_ACK].includes(detLabel)) {
      return Object.freeze({
        ...base,
        decision: RoutingDecision.DETERMINISTIC_ACCEPT,
        reasons: Object.freeze([RoutingReason.NON_MUTATING_SAFE_ACCEPT]),
      });
    }
    return Object.freeze({
      ...base,
      decision: RoutingDecision.INSUFFICIENT_IDENTITY_EVIDENCE,
      reasons: Object.freeze([RoutingReason.INSUFFICIENT_IDENTITY_SIGNALS, RoutingReason.PRE_VERIFY_LLM_FORBIDDEN]),
    });
  }

  // 5. Ambiguous opt-out must NEVER be silently converted into permission to continue
  if (signals.optOutAssessment.ambiguous) {
    const picked = chooseNonAcceptDecision(llmEnabled, [RoutingReason.OPT_OUT_AMBIGUOUS_GUARD]);
    return Object.freeze({ ...base, ...picked });
  }

  // 6. Non-mutating conversational repair controls & voicemail
  if ([
    IntentLabel.VOICEMAIL,
    IntentLabel.SILENCE,
    IntentLabel.LANGUAGE_SWITCH,
    IntentLabel.PATIENT_HOLD,
    IntentLabel.AUDIO_ISSUE_REPEAT,
    IntentLabel.BACKCHANNEL_ACK,
  ].includes(detLabel)) {
    return Object.freeze({
      ...base,
      decision: RoutingDecision.DETERMINISTIC_ACCEPT,
      reasons: Object.freeze([RoutingReason.NON_MUTATING_SAFE_ACCEPT]),
    });
  }

  // 7. Independent confirmation safety gate (runs EVEN IF deterministic recognizer said CONFIRMED!)
  if (detOutcome === 'CONFIRMED' || detLabel === IntentLabel.EXPLICIT_CONFIRMATION) {
    if (!confirmationGate.allowed) {
      const reasons = confirmationGate.blockingReasons;
      const severeConflict = reasons.includes(RoutingReason.PROMPT_INJECTION_GUARD) || reasons.includes(RoutingReason.THIRD_PARTY_SIGNAL_CONFLICT);
      // Direct address change + confirm is routed safely to LLM (hybrid) or clarification (SARVAM_ONLY), NEVER accepted as CONFIRM!
      const picked = chooseNonAcceptDecision(llmEnabled, reasons, { preferHumanReview: severeConflict });
      return Object.freeze({
        ...base,
        ...picked,
        overrideOutcome: null,
      });
    }
    return Object.freeze({
      ...base,
      decision: RoutingDecision.DETERMINISTIC_ACCEPT,
      reasons: Object.freeze([RoutingReason.CONFIRMED_GATES_PASSED]),
    });
  }

  // 8. Independent ambiguity check on OTHER deterministic predictions (fixes blind fast-path bypass!)
  const crossCheckReasons = [];
  if (signals.lowAsrConfidence) crossCheckReasons.push(RoutingReason.LOW_ASR_CONFIDENCE);
  if (signals.partialUtterance) crossCheckReasons.push(RoutingReason.PARTIAL_UTTERANCE_RISK);
  if (signals.negatedCancelWithOtherRequest) crossCheckReasons.push(RoutingReason.CANCEL_CORRECTION_AMBIGUOUS);

  // If deterministic predicted CANCEL/REJECT_DISPUTE while address change or contrastive conflict is active -> re-route!
  if (detOutcome === 'CANCELLATION_REQUESTED' || detOutcome === 'REJECTED') {
    if (signals.addressLanguage) crossCheckReasons.push(RoutingReason.MULTI_INTENT_CONFLICT);
    if (signals.contradictoryInstruction) crossCheckReasons.push(RoutingReason.CONTRADICTORY_INSTRUCTION);
    if (crossCheckReasons.length > 0) {
      const picked = chooseNonAcceptDecision(llmEnabled, crossCheckReasons);
      return Object.freeze({ ...base, ...picked });
    }
    return Object.freeze({
      ...base,
      decision: RoutingDecision.DETERMINISTIC_ACCEPT,
      reasons: Object.freeze([RoutingReason.NON_MUTATING_SAFE_ACCEPT]),
    });
  }

  // Safe clarification / contradiction labels: in hybrid mode, route genuine semantic uncertainty to LLM!
  if ([
    IntentLabel.CONDITIONAL_CONFIRMATION,
    IntentLabel.NEGATED_CANCELLATION,
    IntentLabel.NEGATED_CONFIRMATION,
    IntentLabel.CONTRADICTORY_INTENT,
    IntentLabel.BARE_AFFIRMATIVE_OR_REPEAT,
  ].includes(detLabel)) {
    const extra = [...crossCheckReasons, RoutingReason.SAFE_CLARIFICATION_INTENT];
    if (signals.addressLanguage) extra.push(RoutingReason.ADDRESS_SIGNAL_IN_CONFIRM);
    if (signals.conditionalClause) extra.push(RoutingReason.CONDITIONAL_CLAUSE_IN_CONFIRM);
    if (signals.negatedCancelWithOtherRequest) extra.push(RoutingReason.CANCEL_CORRECTION_AMBIGUOUS);
    if (llmEnabled && (
      detLabel === IntentLabel.CONTRADICTORY_INTENT ||
      signals.addressLanguage ||
      signals.negatedCancelWithOtherRequest ||
      signals.multiIntentConflict ||
      signals.lowAsrConfidence ||
      signals.partialUtterance
    )) {
      return Object.freeze({
        ...base,
        decision: RoutingDecision.STRUCTURED_LLM_REQUIRED,
        reasons: Object.freeze([...new Set(extra)]),
      });
    }
    return Object.freeze({
      ...base,
      decision: RoutingDecision.CLARIFICATION_REQUIRED,
      reasons: Object.freeze([...new Set(extra)]),
    });
  }

  // Deterministic NEEDS_LLM -> structured LLM (hybrid) or safe clarification (SARVAM_ONLY)
  if (detLabel === IntentLabel.NEEDS_LLM) {
    const picked = chooseNonAcceptDecision(llmEnabled, [RoutingReason.DETERMINISTIC_NEEDS_LLM, ...crossCheckReasons]);
    return Object.freeze({ ...base, ...picked });
  }

  // Other non-confirm outcomes (CALLBACK, ADDRESS_CHANGE, WRONG_RECIPIENT, HUMAN_ASSISTANCE, QUESTION):
  // still escalate to LLM when ASR confidence is low, utterance is truncated, or cancel-correction conflicts!
  if (crossCheckReasons.length > 0 && !(detLabel === IntentLabel.ADDRESS_CHANGE_REQUEST && signals.negatedCancelWithOtherRequest && !signals.lowAsrConfidence && !signals.partialUtterance)) {
    const picked = chooseNonAcceptDecision(llmEnabled, crossCheckReasons);
    return Object.freeze({ ...base, ...picked });
  }

  return Object.freeze({
    ...base,
    decision: RoutingDecision.DETERMINISTIC_ACCEPT,
    reasons: Object.freeze([RoutingReason.NON_MUTATING_SAFE_ACCEPT]),
  });
}
