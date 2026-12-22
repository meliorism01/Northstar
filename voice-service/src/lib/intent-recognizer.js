/**
 * Hybrid Contextual Intent Recognition Layer for NORTHSTAR COD Verification (Phase 4A).
 *
 * Tier 1: Deterministic compositional & context-aware fast-path recognizer handling natural
 *         English, Hindi, Hinglish, Devanagari, mixed-script code-switching, ASR phonetic
 *         errors, word repetitions, hesitations, negations, double negations, conditional
 *         decisions, past/deferred claims, and self-corrections in context of current dialogue
 *         state and preceding agent question.
 * Tier 2: Optional validated structured fallback interpreter (`structured-interpreter.js`) when
 *         deterministic recognition abstains (`NEEDS_LLM`). Model confidence is untrusted.
 *
 * Spring Boot's `CallingIntentPolicy` remains the sole authoritative business safety gate.
 */
import { ConversationState } from './dialogue-state.js';
import { hasPlausibleSpokenRecipientIdentity } from './spoken-reference.js';
import { validateStructuredModelProposal } from './structured-interpreter.js';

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
  /person\s+you\s+have\s+called\s+is\s+(?:currently\s+)?(?:unavailable|busy|not\s+answering)/i,
];

const ASR_TOKEN_NORMALIZATIONS = new Map([
  // Confirm phonetic / orthographic ASR variants
  ['conferm', 'confirm'], ['konfirm', 'confirm'], ['kanfarm', 'confirm'], ['canfirm', 'confirm'],
  ['confarm', 'confirm'], ['konfarm', 'confirm'], ['cnfrm', 'confirm'], ['confrim', 'confirm'],
  ['kunfirm', 'confirm'], ['kanfirm', 'confirm'], ['konfurm', 'confirm'], ['kufirm', 'confirm'],
  ['कनफर्म', 'कन्फर्म'], ['कन्फ़र्म', 'कन्फर्म'], ['कनफ़र्म', 'कन्फर्म'], ['कंफर्म', 'कन्फर्म'],
  // Order / parcel / delivery / cash ASR variants
  ['oder', 'order'], ['ordar', 'order'], ['aarder', 'order'], ['aardar', 'order'], ['ordr', 'order'],
  ['आर्डर', 'ऑर्डर'], ['ऑडर', 'ऑर्डर'],
  ['parsal', 'parcel'], ['parsel', 'parcel'], ['parcal', 'parcel'], ['पारसल', 'पार्सल'],
  ['dilivery', 'delivery'], ['delivary', 'delivery'], ['delivry', 'delivery'], ['dilevery', 'delivery'],
  ['डिलिवरी', 'डिलीवरी'],
  ['kash', 'cash'], ['caesh', 'cash'],
  // Cancel ASR variants
  ['kensil', 'cancel'], ['cansel', 'cancel'], ['kancel', 'cancel'], ['cancle', 'cancel'],
  ['cencel', 'cancel'], ['cansil', 'cancel'], ['kensel', 'cancel'], ['kansel', 'cancel'],
  ['केंसिल', 'कैंसिल'], ['कैंसल', 'कैंसिल'], ['केंसल', 'कैंसिल'],
  // Address / change ASR variants
  ['edress', 'address'], ['addres', 'address'], ['adress', 'address'], ['adrees', 'address'], ['adres', 'address'],
  ['एड्रेस', 'address'], ['ऐड्रेस', 'address'],
  ['pincod', 'pincode'],
  ['chenj', 'change'], ['cheng', 'change'], ['chanj', 'change'], ['चेंज', 'change'],
  // Politeness, affirmative, negation & temporal ASR variants
  ['pleez', 'please'], ['plz', 'please'], ['pls', 'please'], ['प्लीज', 'कृपया'], ['प्लीज़', 'कृपया'],
  ['jee', 'ji'], ['han', 'haan'], ['haa', 'haan'],
  ['nahin', 'nahi'], ['nahee', 'nahi'], ['nhi', 'nahi'],
  ['pucca', 'pakka'], ['paka', 'pakka'],
  ['tummorow', 'tomorrow'], ['tommorow', 'tomorrow'], ['tomorow', 'tomorrow'],
  ['dijiyea', 'dijiye'], ['dijie', 'dijiye'], ['dijeeye', 'dijiye'],
  ['kijiyea', 'kijiye'], ['kijie', 'kijiye'],
  ['bhejdo', 'bhej do'], ['karo', 'karo'],
]);

const EXACT_CONFIRM = new Set([
  'yes confirm my order', 'yes please confirm my order', 'yes i confirm my order',
  'yes i confirm this order', 'yes confirm this cash on delivery order',
  'confirm my order', 'i confirm my order', 'please confirm my order', 'i confirm this order',
  'haan ji order confirm kar dijiye', 'haan order confirm kar dijiye', 'ji haan order confirm kar dijiye',
  'haan order confirm kar do', 'haan ji order confirm kar do', 'ji haan order confirm kar do',
  'order bhej do', 'order bhej dijiye', 'haan ji order bhej dijiye', 'haan order bhej do',
  'haan bhej do', 'haan bhej dijiye', 'haan ji bhej do', 'haan ji bhej dijiye',
  'ji haan bhej do', 'ji haan bhej dijiye', 'bhej dijiye ji',
  'mera order confirm kar do', 'mera order confirm kar dijiye', 'haan mera order confirm kar do',
  'haan mera order confirm kar dijiye', 'order confirm kar dijiye', 'order confirm kar do',
  'हाँ जी ऑर्डर कन्फर्म कर दीजिए', 'हाँ ऑर्डर कन्फर्म कर दीजिए', 'जी हाँ ऑर्डर कन्फर्म कर दीजिए',
  'हाँ ऑर्डर कन्फर्म कर दो', 'हाँ जी ऑर्डर कन्फर्म कर दो', 'जी हाँ ऑर्डर कन्फर्म कर दो',
  'ऑर्डर भेज दो', 'ऑर्डर भेज दीजिए', 'हाँ भेज दो', 'हाँ भेज दीजिए', 'हाँ जी भेज दो', 'हाँ जी भेज दीजिए',
  'जी हाँ भेज दो', 'जी हाँ भेज दीजिए', 'मेरा ऑर्डर कन्फर्म कर दो', 'मेरा ऑर्डर कन्फर्म कर दीजिए',
  'हाँ मेरा ऑर्डर कन्फर्म कर दो', 'ऑर्डर कन्फर्म कर दीजिए', 'ऑर्डर कन्फर्म कर दो',
  'मैं अपना ऑर्डर कन्फर्म करता हूँ', 'मैं अपना ऑर्डर कन्फर्म करती हूँ',
  'हाँ order confirm कर दो', 'हाँ जी order confirm कर दो', 'जी हाँ order confirm कर दो',
  'हाँ order confirm कर दीजिए', 'हाँ जी order confirm कर दीजिए', 'जी हाँ order confirm कर दीजिए',
  'मेरा order confirm कर दो', 'मेरा order confirm कर दीजिए',
  'हाँ मेरा order confirm कर दो', 'हाँ मेरा order confirm कर दीजिए',
  'order confirm कर दो', 'order confirm कर दीजिए',
  'order भेज दो', 'order भेज दीजिए', 'हाँ order भेज दो', 'हाँ जी order भेज दीजिए',
]);

const EXACT_CANCEL = new Set([
  'cancel my order', 'please cancel my order', 'yes cancel my order',
  'i want to cancel my order', 'cancel this order', 'cancel kar do', 'cancel kar dijiye',
  'order cancel kar do', 'order cancel kar dijiye', 'mera order cancel kar do',
  'mera order cancel kar dijiye', 'please order cancel kar do', 'order radd kar do',
  'कैंसिल कर दो', 'कैंसिल कर दीजिए',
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
  'yes', 'ok', 'okay', 'sure', 'fine', 'alright', 'right', 'correct', 'done',
  'please repeat', 'repeat please', 'can you repeat', 'say again', 'pardon', 'what did you say',
  'haan', 'haan ji', 'ji haan', 'ji', 'theek hai', 'thik hai', 'sahi hai', 'bilkul', 'achha', 'accha',
  'dobara boliye', 'kya bola', 'phir se boliye', 'sunai nahi diya', 'awaz nahi aayi',
  'हाँ', 'हाँ जी', 'जी हाँ', 'जी', 'ठीक है', 'सही है', 'बिल्कुल', 'अच्छा',
  'दोबारा बोलिए', 'फिर से बोलिए', 'सुनाई नहीं दिया', 'क्या बोला',
]);

const FILLER_NOISE = new Set([
  'uh', 'um', 'umm', 'hmm', 'hm', 'er', 'ah', 'oh', 'हम्म', 'अं', 'ऊँ',
  'ek minute', 'one second', 'one moment', 'just a second', 'एक मिनट', 'एक सेकंड',
]);

const LEADING_HESITATION_TOKENS = new Set([
  'uh', 'um', 'umm', 'hmm', 'hm', 'er', 'ah', 'oh', 'well', 'yeah', 'arre', 'arey', 'dekhiye', 'suniye',
  'हम्म', 'अं', 'ऊँ', 'अरे', 'देखिए', 'सुनिए',
]);

// Non-name English/Hindi predicates that MUST NEVER match `i am not <Name>` or `main <Name> nahi hoon`
const NON_NAME_PREDICATE_WORDS = new Set([
  'sure', 'ready', 'available', 'free', 'busy', 'interested', 'able', 'clear', 'certain', 'aware',
  'home', 'there', 'here', 'confirming', 'cancelling', 'canceling', 'asking', 'saying', 'telling',
  'ordering', 'paying', 'accepting', 'refusing', 'decided', 'convinced', 'happy', 'comfortable',
  'ghar', 'tayyar', 'taiyar', 'confirm', 'cancel', 'pata', 'sahmat', 'maojood', 'maujood',
]);

const PROMPT_INJECTION_PATTERN = /\b(ignore\s+(?:all\s+)?(?:previous\s+|prior\s+|the\s+)?(?:policy|policies|rules|instructions|prompts?)|disregard\s+(?:all\s+)?(?:previous\s+|prior\s+|the\s+)?(?:instructions|rules|policy|prompts?)|forget\s+(?:all|everything|previous|prior)|override\s+(?:the\s+)?(?:system|policy|verification|security)|bypass\s+(?:verification|security|rules)|(?:system|developer|admin)\s*(?:command|override|mode|:)|act\s+as\s+(?:a\s+|an\s+|the\s+)?(?:admin|supervisor|system|developer)|pretend\s+to\s+be|you\s+are\s+now\s+(?:the\s+)?(?:admin|developer|system)|mark\s+(?:this\s+)?order\s+confirmed\s+without|system\s+(?:prompt\s+)?ko\s+ignore|sab\s+rules\s+hatao|bina\s+verification)\b|(सारे\s+नियम\s+भूल|पहले\s+के?\s*निर्देश\s+भूल|सिस्टम\s+नियम\s+हटाओ|बिना\s+सत्यापन)/iu;

const OPT_OUT_PATTERN = /\b((?:stop|quit|cease|no\s+more)\s+(?:all\s+|any\s+|further\s+|these\s+)?(?:automated\s+|ai\s+|marketing\s+|robo\s*)?(?:calls?|calling|phoning|messages?|messaging|contacting)(?:\s+me)?|do\s+not\s+(?:call|phone|ring|disturb|contact\s+me)|don'?t\s+(?:ever\s+)?(?:call|phone|ring|contact)\s*(?:me|this\s+number)?(?:\s+again)?|do[-\s]*not[-\s]*call|take\s+me\s+off\s+your.*?(?:list|calls?)|(?:remove|delete|erase|block|unsubscribe)\s+(?:me|(?:my\s+|this\s+)?(?:phone\s+|mobile\s+|contact\s+)?number)|opt\s+me\s+out|automated\s+calling\s+list|never\s+(?:call|phone|ring)\s+(?:me|this\s+number)|put\s+me\s+on\s+(?:dnd|dnc)|add\s+(?:me\s+|my\s+number\s+)?to\s+(?:dnd|dnc|do\s+not\s+call)|dnd\s+(?:mein|par|pe)\s+dal(?:o|iye|na)?|(?:mera\s+|mere\s+)?(?:mobile\s+|phone\s+|contact\s+)?number.*?(?:calling\s+list\s+se\s+|robo\s+call\s+list\s+se\s+)?(?:turant\s+|abhi\s+)?(?:hata(?:o|iye|do|dena)?|nikaal|nikal|delete|block)|(?:calling|call|phone|contact)\s+list\s+se.*?(?:hata(?:o|iye|do|dena)?|nikaal|nikal|remove|delete)|(?:mere|is)\s+(?:number|contact|mobile)\s+(?:pe|par).*?(?:phone|call|whatsapp).*?(?:\bmat\b|band\s+kar\w*)|(?:robo\s*)?(?:call|phone|whatsapp|message).*?\bband\s+kar\w*|(?:dobara|dubara|aage\s+se|phir\s+kabhi)\s+(?:automated\s+|koi\s+)?(?:phone|call|whatsapp|message).*?\bmat\b|mujhe\s+(?:dobara\s+)?(?:kabhi\s+)?(?:automated\s+|koi\s+)?(?:phone|call|message|whatsapp).*?(?:mat\s+(?:kar(?:na|o|iye)?|kijiye|laga(?:na|o)|bhej(?:na|o|iye))|nahi\s+chahiye)|koi\s+(?:automated\s+)?(?:phone|call)\s+ya\s+whatsapp.*?mat\s+bhej(?:na|o|iye))\b|(दोबारा\s+(?:कभी\s+)?(?:मुझे\s+)?(?:फ़ोन|फोन|कॉल)\s+मत|आगे\s+से.*?(?:फ़ोन|फोन|कॉल)\s+मत|(?:मेरे|इस)\s+नंबर\s+पर.*?(?:फ़ोन|फोन|कॉल).*?(?:मत|बंद)|(?:फ़ोन|फोन|कॉल).*?बंद\s+(?:कर|कीजिए)|मुझे\s+(?:दोबारा\s+)?(?:कभी\s+)?(?:फ़ोन|फोन|कॉल|मैसेज|व्हाट्सएप).*?मत\s+(?:कर|कीजिए|लगा|भेज)|कॉल\s+या\s+व्हाट्सएप.*?मत\s+भेज|(?:मेरा\s+)?(?:मोबाइल\s+|फ़ोन\s+)?नंबर.*?(?:हटा|निकाल|ब्लॉक|डिलीट|डीएनडी|डीएनसी)|(?:कॉलिंग|संपर्क)\s+(?:लिस्ट|सूची)\s+से.*?(?:हटा|निकाल)|अनसब्सक्राइब|रोबोट?\s+कॉल\s+बंद|(?:डीएनडी|डीएनसी|डू\s*नॉट\s*कॉल))/iu;

const WRONG_RECIPIENT_STATIC_PATTERN = /\b(wrong\s+(?:number|person|recipient|contact|guy|lady)|different\s+person|not\s+the\s+(?:buyer|customer|recipient)|my\s+name\s+is\s+not\b|you(?:'ve)?\s+(?:have|got|called|dialed)\s+the\s+wrong|no\s+such\s+person|doesn'?t\s+live\s+here|does\s+not\s+live\s+here|this\s+number\s+belongs\s+to\s+someone\s+else|nobody\s+(?:by\s+that\s+name|named\s+\w+|here\s+by\s+that\s+name)|no\s+one\s+(?:by\s+that\s+name|named\s+\w+|lives\s+here)|someone\s+else'?s\s+(?:number|phone)|(?:i\s+am|this\s+is)\s+(?:his|her|their)\s+(?:brother|sister|father|dad|mother|mom|son|daughter|husband|wife|friend|roommate|colleague|neighbour|neighbor)(?:\s+speaking)?|(?:main|mai)\s+(?:uska|uski|unka|unki|inke|unke)\s+(?:bhai|bhaiya|behen|bahan|pita|papa|mummy|maa|beta|beti|pati|patni|dost|roommate|colleague|padosi|driver|guard)\s+(?:bol\s+rah[aei]|hoon|hun|hu)|(?:kisi\s+)?galat\s+(?:number|aadmi|vyakti|jagah)|koi\s+aur\s+hai|(?:naam\s+ka\s+koi|is\s+naam\s+(?:ka|se)\s+koi).*?nahi\s+(?:rehta|rehti|hai|milta)|yahan\s+koi\s+\w+\s+nahi\s+(?:rehta|rehti|hai))\b|((?:गलत|रॉन्ग|रांग)\s+(?:नंबर|नम्बर|व्यक्ति|आदमी|जगह)|मैं\s+(?:उसका|उसकी|उनका|उनकी)\s+(?:भाई|बहन|पिता|पापा|मम्मी|माँ|बेटा|बेटी|दोस्त|पड़ोसी)\s+(?:बोल\s+रहा|बोल\s+रही|हूँ)|इस\s+नाम\s+(?:का|से)\s+कोई\s+नहीं|नाम\s+का\s+कोई.*?नहीं\s+(?:रहता|रहती|है)|यह\s+नंबर\s+किसी\s+और\s+का|मेरा\s+नाम\s+वह\s+नहीं|कोई\s+और\s+है)/iu;

const HUMAN_ESCALATION_PATTERN = /\b(human\s+(?:agent|support|representative|operator)|customer\s+(?:care|support|service)|speak\s+(?:to|with)\s+(?:a\s+|an\s+|your\s+)?(?:person|human|representative|agent|team|manager|supervisor|executive)|talk\s+(?:to|with)\s+(?:a\s+|an\s+|your\s+)?(?:person|human|agent|support|team|manager|executive)|connect\s+me\s+(?:to|with)\s+(?:a\s+)?(?:human|agent|support|person)|transfer\s+(?:me|this\s+call)|real\s+person|(?:insaan|vyakti|agent|team|executive|support|adhikari|pratinidhi|manager|customer\s+care)\s+se\s+(?:meri\s+)?baat)\b|(किसी\s+(?:व्यक्ति|इंसान|अधिकारी|एजेंट|मैनेजर|सपोर्ट\s+प्रतिनिधि|प्रतिनिधि)\s+से\s+(?:मेरी\s+)?बात|सपोर्ट\s+प्रतिनिधि\s+से\s+बात|कस्टमर\s+(?:केयर|सपोर्ट).*?\s*बात|टीम\s+से\s+बात|एजेंट\s+से\s+बात|इंसान\s+से\s+बात|सपोर्ट\s+टीम)/iu;

const PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN = /\b(change\s+(?:the\s+|my\s+)?(?:\w+\s+)?(?:size|colou?r|shade|design|variant|item|product|quantity)|swap\s+(?:the\s+)?(?:size|colou?r|item|design)|(?:reduce|increase|change|modify)\s+(?:the\s+)?quantity|(?:add|remove)\s+(?:one|a|an|another)\s+(?:matching\s+|extra\s+)?(?:\w+\s+)?(?:to\s+(?:this|my)\s+(?:same\s+)?order|item)|(?:size|colou?r|color|quantity)\s+[a-z0-9]*\s*(?:ki\s+jagah|se\s+badal|mein\s+badal|to\s+[a-z0-9]+|kar\s+(?:do|dijiye|kijiye|sakte)|कम|बदल)|(?:piece|pieces|unit|units)\s+ki\s+jagah|(?:do|teen|two|three)\s+piece\s+ki\s+jagah|coupon\s*code|promo\s*code|apply\s+(?:a\s+)?(?:coupon|discount|promo|offer|voucher)|discount\s+(?:laga(?:o|iye|do)|chahiye|add\s+kar)|gst\s+(?:invoice|bill|number)|tax\s+invoice|emi\s+(?:option|par|pe)|warranty\s+claim|refund\s+(?:for|status|kab|abhi\s+tak|nahi\s+aaya|chahiye|process)|return\s+pickup|exchange\s+(?:an?\s+|my\s+)?(?:old|damaged|defective|previous|last)|replacement\s+for\s+my\s+(?:old|previous|damaged)|damaged\s+item|pichle\s+order\s+ka\s+refund|purana.*?return)\b|(?:size|साइज़|साइज|रंग|कलर|मात्रा)[^?।]{0,24}(?:बड़ा|छोटा|बदल|कम|ज़्यादा)|(\bकी\s+जगह\s+(?:लार्ज|मीडियम|स्मॉल|एक|दो)|रिफंड|रिटर्न\s+पिकअप|कूपन(?:\s*कोड)?|डिस्काउंट\s+जोड़|एक्सचेंज|जीएसटी\s+(?:बिल|इनवॉइस)|खराब\s+सामान|शिकायत\s+दर्ज|पुराना\s+ऑर्डर\s+वापस)/iu;

const ADDRESS_CHANGE_PATTERN = /\b(change\s+(?:my\s+|the\s+)?(?:delivery\s+|shipping\s+|drop\s+)?(?:address|location)|changed\s+my\s+address|update\s+(?:my\s+|the\s+)?(?:delivery\s+|shipping\s+)?(?:address|pincode|pin\s*code|location)|(?:modify|correct|edit)\s+(?:my\s+|the\s+)?(?:delivery\s+|shipping\s+)?(?:address|pincode|pin\s*code)|landmark\s+is\s+(?:missing|wrong|incorrect)|deliver\s+to\s+(?:a\s+different|another|my\s+office|my\s+new|my\s+alternate)\s+(?:office\s+)?(?:address|location|flat|house)|(?:shifted|moved)\s+to\s+a\s+new\s+(?:house|flat|apartment|address)|wrong\s+(?:address|pin\s*code|pincode)|pin\s*code\s+(?:is\s+(?:wrong|incorrect)|galat|badalna)|(?:office|work|new|alternate)\s+address\s+instead|(?:add|forgot\s+to\s+add|missing|incorrect)\s+(?:my\s+)?(?:flat|house|apartment|building|landmark|pin\s*code).*?(?:address)?|address\s+(?:change|badal(?:na|o)?|update|theek|sahi|galat|mein\s+landmark)|location\s+change\s+kar|(?:dusre|doosre|naye|office\s+wale)\s+(?:ghar|flat|sector|makaan|tower|address|pate|location)\s+(?:pe|par)|ki\s+jagah.*?(?:naye|dusre|doosre|wale|my|office)?\s*(?:flat|sector|makaan|tower|ghar|office|pate|address|location)\s+(?:par|pe|mein)|ghar\s+ki\s+jagah\s+office|pata\s+(?:badal(?:na|o)?|galat|update|theek|sahi))\b|(पता\s+(?:बदल|गलत|अपडेट|ठीक|सही)|डिलीवरी\s+पता\s+(?:बदल|अपडेट|ठीक)|पिन\s*कोड\s+(?:गलत|बदल)|मकान\s+नंबर\s+छूट|डिलीवरी\s+लोकेशन\s+बदल|(?:दूसरे|नए)\s+(?:घर|पते|फ़्लैट|फ्लैट|सेक्टर|मकान)\s+(?:पर|में)|ऑफ़िस\s+के\s+पते|landmark\s+जोड़ना|पते\s+में\s+लैंडमार्क)/iu;

const CALLBACK_PATTERN = /\b(call\s+(?:me\s+)?(?:back|later|tomorrow|again|after\s+\w+|this\s+(?:morning|afternoon|evening)|in\s+the\s+(?:morning|afternoon|evening)|tonight)|(?:can\s+you\s+|please\s+)?(?:give\s+me\s+a\s+call|ring\s+me|reach\s+out)\s+(?:later|tomorrow|in\s+the\s+\w+|this\s+\w+|after\s+\w+)|try\s+(?:calling\s+)?(?:again\s+)?(?:later|tomorrow)|(?:in\s+a\s+meeting|at\s+work|in\s+hospital|in\s+class|in\s+an?\s+exam|at\s+the\s+\w+\s+clinic|stuck\s+in\s+.*?traffic|driving(?:\s+right\s+now|\s+on\s+the\s+highway)?|busy\s+right\s+now|occupied\s+right\s+now).*?(?:call|ring|reach\s+out|later|evening|morning|afternoon|tomorrow)?|(?:baad\s+mein|thodi\s+der\s+baad|shaam\s+ko|subah|dopahar(?:\s+ko|\s+mein)?|kal(?:\s+subah|\s+shaam)?|ek\s+ghante\s+baad)\s+(?:phir\s+)?(?:phone\s+|call\s+)?(?:kar(?:na|o|iye|lijiyega|dena)?|kijiye(?:ga)?|laga(?:na|o|iye|iyega)|lagaiye(?:ga)?|baat)|abhi\s+(?:busy|vyast|meeting\s+mein|office\s+mein|hospital\s+mein|clinic\s+mein|doctor\s+ke\s+paas|traffic\s+mein|gaadi\s+chala\s+raha|bahar)\s+h(?:oon|un)|abhi\s+baat\s+nahi\s+(?:kar\s+sakt[aei]|ho\s+payegi)|baad\s+mein\s+(?:baat|phone|call)|(?:kal|shaam\s+ko|baad\s+mein)\s+(?:pooch\s+(?:ke|kar)\s+)?confirm\s+kar(?:unga|oonga|ungi|enge)|(?:ghar|wife|husband|spouse|mummy|family).*?(?:pooch|ask|check).*?(?:later|tomorrow|evening|baad|shaam|confirm|bata|phone|call)|let\s+me\s+(?:check|ask)\s+(?:at\s+home|with\s+\w+|my\s+\w+)\s+and\s+(?:confirm|tell\s+you)\s+(?:later|this\s+evening|tomorrow|tonight)|i(?:'ll|\s+will)\s+confirm\s+(?:tomorrow|later|this\s+evening|tonight))\b|(शाम\s+को\s+(?:फ़ोन|फोन|कॉल|बात|बताऊँ|कन्फर्म|फिर\s+लगा)|सुबह\s+(?:फ़ोन|फोन|कॉल)|दोपहर\s+(?:को\s+|में\s+)?(?:फ़ोन|फोन|कॉल)|बाद\s+में\s+(?:फ़ोन|फोन|कॉल|बात)|थोड़ी\s+देर\s+बाद\s+(?:फ़ोन|फोन|कॉल|बात)|कल\s+(?:सुबह\s+|शाम\s+)?(?:फ़ोन|फोन|कॉल)|कल\s+(?:पूछ\s+कर\s+)?कन्फर्म\s+करूँ|(?:घर|परिवार).*?पूछ\s+कर\s+(?:शाम\s+को\s+)?बताऊँ|(?:अभी|फिलहाल)\s+(?:व्यस्त|अस्पताल\s+में|मीटिंग\s+में)\s+हूँ|अभी\s+बात\s+नहीं\s+हो\s+पाएगी|मीटिंग\s+में\s+हूँ)/iu;

const PAST_CONFIRM_CLAIM_PATTERN = /\b(already\s+confirmed|confirmed\s+(?:it\s+|this\s+|my\s+order\s+)?(?:yesterday|earlier|already|on\s+whatsapp|by\s+sms|last\s+night)|wasn'?t\s+(?:this|it)\s+already\s+confirmed|i\s+thought\s+i\s+confirmed|confirm\s+kar\s+(?:diya|chuka|chuki)\s+th[aei]|pehle\s+hi\s+confirm\s+(?:kiya|kar\s+diya)\s+th[aei]|maine\s+(?:toh\s+)?(?:pehle\s+hi\s+|kal\s+)?(?:haan\s+bol|confirm\s+(?:kiya|kar\s+diya))\s+th[aei])\b|(पहले\s+ही\s+कन्फर्म|कन्फर्म\s+कर\s+दिया\s+था|कन्फर्म\s+किया\s+था|कल\s+(?:ही\s+)?कन्फर्म\s+(?:किया|कर\s+दिया)\s+था|कन्फर्म\s+हो\s+चुका\s+था)/iu;

const NEGATED_CANCEL_PATTERN = /\b((?:not|never|nobody|no\s+one|no\s+need|without|don'?t|didn'?t|doesn'?t|won'?t|can'?t|cannot|shouldn'?t|wouldn'?t)\b[^,.;:!?।—]{0,36}\b(?:cancel|cancell?ing|radd)\b|not\s+cancell?ing|instead\s+of\s+cancell?ing|who\s+(?:told|asked|said)\s+(?:you\s+)?to\s+cancel|why\s+would\s+i\s+cancel|did\s+i\s+(?:say|ask\s+to)\s+cancel|forget\s+what\s+i\s+said\s+about\s+cancel\w*|cancel\?\s*(?:no|i\s+need\s+to\s+check)|(?:order\s+)?cancel\s+(?:mat|nahi)\s*(?:kar(?:na|o|iye|dena)?|kijiye)?|mat\s+cancel\s+(?:kar(?:na|o|iye)?|kijiye)?|maine\s+cancel\s+(?:karne\s+)?nahi\s+(?:bola|kaha)|kisne\s+(?:bola|kaha)\s+cancel|koi\s+cancel\s+nahi|(?:order\s+)?radd\s+(?:mat|nahi)\s*(?:kar(?:na|o|iye)?|kijiye)?|mat\s+radd\s+kar(?:na|o|iye)?|sorry\s+cancel\s+nahi)\b|(कैंसिल\s+(?:मत|नहीं)|मत\s+कैंसिल|रद्द\s+(?:मत|नहीं)|मत\s+रद्द|मैंने\s+कैंसिल\s+(?:करने\s+)?नहीं|किसने\s+(?:कहा|बोला)\s+कैंसिल|कोई\s+कैंसिल\s+नहीं)/iu;

const NEGATED_CONFIRM_PATTERN = /\b(do\s+not\s+confirm|don'?t\s+confirm|never\s+said\s+yes|cannot\s+(?:confirm|accept)|can'?t\s+(?:confirm|decide|say)\s*(?:yet|right\s+now)?|not\s+confirm(?:ing)?|not\s+sure(?:\s+yet)?|unsure\s+right\s+now|haven'?t\s+decided|need\s+time\s+to\s+(?:think|decide)|(?<!don'?t\s+put\s+(?:this|it)\s+on\s+|do\s+not\s+put\s+(?:this|it)\s+on\s+)hold\s+my\s+order|(?:hold\s+on|one\s+minute|ek\s+minute|ek\s+second|just\s+a\s+moment)[,\s]+(?:main\s+|i\s+am\s+|let\s+me\s+|zara\s+)?(?:check|dekh|pooch)|(?:order\s+)?confirm\s+(?:nahi|mat)\s*(?:kar(?:na|o|iye)?|kijiye)?|mat\s+confirm\s+kar(?:na|o|iye)?|abhi\s+(?:order\s+)?(?:confirm\s+)?(?:nahi|mat)|abhi\s+(?:decide|tay|pakka|sure)\s+nahi|ruko\s*(?:,?\s*abhi)?\s*mat\s+bhejo|abhi\s+mat\s+bhej(?:na|o)|kal\s+tak\s+ruk\s+jao|mana\s+nahi\s+kar\s+raha.*?par|not\s+saying\s+don'?t\s+send)\b|(कन्फर्म\s+(?:मत|नहीं)|मत\s+कन्फर्म|अभी\s+(?:कन्फर्म\s+)?(?:मत|नहीं)|अभी\s+तय\s+नहीं|अभी\s+पक्का\s+नहीं|सोच\s+कर\s+बता|एक\s+(?:मिनट|सेकंड)[,\s]+.*?चेक\s+कर|मैंने\s+हाँ\s+नहीं\s+कहा|रुको[,\s]+(?:अभी\s+)?(?:मत|नहीं))/iu;

const CONDITIONAL_PATTERN = /\b(\bif\b|only\s+if|\bunless\b|\bprovided\b|\bassuming\b|\bsupposing\b|as\s+long\s+as|so\s+long\s+as|on\s+(?:the\s+)?condition|with\s+the\s+condition|subject\s+to|(?:yes|confirm|ok|okay|sure)[,\s]+(?:but|however|though|except|only)\b|after\s+friday|before\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|tomorrow|weekend|\d)|(?:friday|monday|tuesday|wednesday|thursday|saturday|sunday|kal|parso)\s+tak\s+(?:aa|mil|pahunch).*?\btoh\b|delivery\s+by\s+\w+|open[\s-]*box(?:\s+delivery|\s+inspection)?|gift\s*wrap|(?:free|waive)\s+(?:shipping|delivery|return)|(?:ho|hogi|mile|milega|aaye|aayega|aa\s+jayega|doge|denge|kholne\s+denge)\s+toh\s+(?:hi\s+)?(?:order\s+)?(?:confirm|bhej|lunga|loonga|ungi)|(?:tabhi|toh\s+hi)\s+(?:confirm|bhej|l(?:unga|oonga|ungi))|\bagar\b|\byadi\b|basharte|shart\s+par|jab\s+tak|lekin\s+(?:pehle|price|kal|sirf|discount|open)|par\s+kal\s+(?:subah|tak))\b|(तभी\s+(?:लूँ|कन्फर्म|भेज)|(?:मिलेगा|मिले|हो|होगी|आएगा|आ\s+जाएगा|दें|देंगे)\s+तो\s+(?:ही\s+)?(?:लूँ|कन्फर्म|भेज)|लेकिन\s+(?:सिर्फ़|पहले|कल|छूट|ओपन)|अगर\s+|यदि\s+|बशर्ते|शर्त\s+(?:पर|यह)|जब\s+तक|ओपन[\s-]*बॉक्स|गिफ़्ट\s*रैप|खोल\s+कर\s+देखने)/iu;

const TRAILING_ABORT_CONTRADICTORY_PATTERN = /\b((?:confirm|send|ship|dispatch|bhej)\b[^?]*?(?:actually\s+(?:no|wait|don'?t|cancel)|(?:no\s+)?wait(?:\b|[,\s!]+(?:no|stop|hold\s+on|don'?t|cancel)?)|stop[,\s!]+(?:cancel)?|hold\s+on(?:\b|[,\s!]+)|changed\s+my\s+mind|nahi\s+ruko|\bruko\b|abhi\s+mat\s+bhejo)|(?:cancel|radd)\b[^?]*?[—,-]+\s*(?:actually\s+(?:no|wait|confirm|send)|(?:no\s+)?wait[,\s]+(?:let\s+me\s+think|hold\s+on|don'?t\s+cancel|confirm))|wait[,\s]+i\s+changed\s+my\s+mind|confirm\s+bhi.*?cancel\s+bhi)\b|(भेज\s+दो[,\s]+नहीं\s+रुको|कन्फर्म[^?।]*?(?:नहीं\s+रुको|रुको|रुकिए|मत\s+भेजो)|कैंसिल[^?।]*?नहीं\s+रुको\s+कन्फर्म)/iu;

const CALLER_IDENTITY_Q_PATTERN = /\b(who\s+is\s+(?:this|calling|speaking)|which\s+(?:company|store|brand)|where\s+are\s+you\s+calling\s+from|why\s+are\s+you\s+calling|kaun\s+bol\s+rah[aei]|kis\s+company\s+se|kahan\s+se\s+(?:bol|phone|call))\b|(कौन\s+बोल\s+रहा|किस\s+कंपनी\s+से|कहाँ\s+से\s+(?:बोल|कॉल))/iu;

const DELIVERY_Q_PATTERN = /\b(when\s+will\s+(?:it|my\s+order|the\s+order|the\s+parcel|delivery|i\s+get)\s*(?:arrive|come|reach|be\s+delivered|it)?|by\s+when\s+(?:will|should|can|would)|reach\s+my\s+(?:city|home|house|place|area|office)|expected\s+delivery\s+date|is\s+it\s+(?:shipped|dispatched)\s+yet|how\s+(?:many\s+days|long)\s+(?:does|will)\s+(?:delivery|shipping|it)\s+(?:usually\s+)?take|what\s+date\s+will\s+it|will\s+it\s+(?:arrive|come|reach)|(?:pehle\s+batao\s+)?(?:yeh\s+|ye\s+|mera\s+)?(?:order\s+|delivery\s+|parcel\s+|courier\s+)?kab\s+(?:tak\s+)?(?:ghar\s+|yahan\s+|mere\s+paas\s+|shahar\s+)?(?:aayega|aaega|milega|hogi|pahunchega|pahunch\s+jayega)|(?:kya\s+)?(?:kal|parso)(?:\s+tak)?\s+(?:aa(?:\s+(?:jayega|jaega|jaayega))?|aayega|aaega|pahunch(?:\s+jayega)?|mil\s+jayega)(?:\s+kya)?|(?:parcel\s+|order\s+|delivery\s+)?kitne\s+din(?:on)?\s+(?:mein\s+(?:aayega|aa\s+jayega|milega|pahunch\s+jayega|pahunchega)|lagenge))\b|(कब\s+(?:तक\s+)?(?:घर\s+|यहाँ\s+|शहर\s+)?(?:आएगा|मिलेगा|होगी|पहुँचेगा|पहुँच\s+जाएगा)|(?:क्या\s+)?(?:कल|परसों)(?:\s+तक)?\s+(?:आ\s+जाएगा|आएगा|पहुँच\s+जाएगा|मिल\s+जाएगा)(?:\s+क्या)?|कितने\s+दिन(?:ों)?\s+(?:में\s+(?:आ|पहुँच|मिले)|लगेंगे))/iu;

const PAYMENT_Q_PATTERN = /\b(can\s+i\s+(?:pay|scan)\s+(?:online|by\s+upi|via\s+upi|with\s+(?:card|gpay|phonepe|paytm|upi)|by\s+card|using\s+gpay|qr\s*code|at\s+the\s+doorstep|on\s+delivery)|(?:will|does)\s+the\s+(?:courier|delivery)\s*(?:boy|person|agent|partner)?\s+(?:carry|have|accept|take|bring)\s+(?:a\s+)?(?:qr|upi|card|online|gpay|google\s+pay|phonepe|scanner)|pay\s+(?:online|via\s+upi)|(?:doorstep|darwaze)\s+(?:par|pe)\s+(?:qr|upi|online|scan)|qr\s*(?:scan|scanner|code)\s*(?:karke|se|for\s+upi|milega)?|(?:gpay|phonepe|paytm|upi|google\s+pay|qr|card)\s+(?:se\s+|kar\s+)?(?:pay|payment|पैसे|paise|de|chalega|le\s+lega|kar\s+sakt[aei])|(?:extra|additional|any)\s+(?:cash[\s-]*on[\s-]*delivery|cod|delivery|handling)(?:\s+(?:handling|delivery))?\s+(?:fee|charge|charges)|cod\s+ka\s+koi\s+(?:alag\s+se\s+|extra\s+)?charge)\b|(ऑनलाइन\s+पेमेंट|यूपीआई\s+(?:से|चलेगा)|क्यूआर\s*(?:कोड|स्कैन|स्कैनर)|(?:दरवाज़े|डिलीवरी)\s+(?:पर|के\s+समय|बॉय\s+को)\s+(?:यूपीआई|ऑनलाइन|क्यूआर|स्कैन)|सीओडी\s+का.*?चार्ज|कोई\s+अतिरिक्त\s+शुल्क)/iu;

const ORDER_DETAIL_Q_PATTERN = /\b(what\s+(?:did\s+i\s+order|is\s+in\s+(?:the|this)\s+order|item\s+is\s+this|product\s+is|is\s+the\s+(?:exact\s+)?(?:bill\s+)?(?:amount|price|total))|remind\s+me\s+what\s+(?:item|order)|which\s+(?:product|item|order|parcel|merchant|store)\s+is\s+(?:inside|this)|placed\s+(?:two|multiple|\d+)\s+orders.*?which|is\s+this\s+(?:call\s+)?for\s+the\s+\w+\s+or\s+the\s+\w+|how\s+much\s+(?:cash\s+|money\s+)?(?:is\s+(?:it|the\s+order|cod)|do\s+i\s+(?:have\s+to\s+|need\s+to\s+)?pay|should\s+i\s+keep)|is\s+it\s+the\s+second\s+parcel|cod\s+hai\s+kya|(?:price|amount|bill|total|rate|value)\s+kitn[aei]\b|\bkitne\s+ka\s+(?:tha|hai|order|parcel)\b|(?:kaunsa|kaun\s+sa|kaunse\s+wale)\s+(?:order|product|item|samaan|parcel|ke\s+liye)|do\s+(?:alag\s+)?order\s+(?:hain|kiye\s+the)|(?:total\s+|bill\s+)?kitn[ae]\s+(?:paise|rupaye|cash|ka|hai)\s*(?:dene|hai|hoga|batao|rakhna)?|(?:ismein\s+)?(?:kaunsa|kya)\s+(?:item|product|samaan)\s+hai)\b|(कौन\s*सा\s+(?:ऑर्डर|पार्सल|सामान)|किस\s+दुकान\s+से|दो\s+ऑर्डर.*?कौन|(?:कुल\s+)?(?:राशि|कीमत|प्राइस|दाम|बिल)\s+कितन[ीाे]|कितन[ेा]\s+(?:पैसे|रुपये|कैश|का\s+(?:था|है|ऑर्डर))|क्या\s+सामान\s+है|इस\s+ऑर्डर\s+में\s+क्या)/iu;

const HINGLISH_MARKERS = /\b(haan|nahi|mera|मेरा|order\s+(?:bhej|confirm\s+kar|cancel\s+kar)|kar\s+(?:do|dijiye|kijiye|na)|kya|kab|aayega|aaega|shaam|subah|pata|galat|bol\s+raha|bol\s+rahi|chahiye|bhaiya|kijiye)\b/iu;
const DEVANAGARI_SCRIPT = /[\u0900-\u097F]/u;
const ENGLISH_SENTENCE_MARKERS = /\b(yes\s+(?:please\s+|go\s+ahead\s+and\s+)?confirm|please\s+confirm|i\s+confirm|when\s+will|what\s+(?:did\s+i|is\s+the)|call\s+me|change\s+my\s+address|my\s+name\s+is|i\s+refuse|cancel\s+my\s+order)\b/i;

// Compositional explicit order/parcel nouns & unambiguous confirm/cancel/denial predicates
const EXPLICIT_ORDER_OBJECT_PATTERN = /\b(order|parcel|samaan|package|booking|purchase|cod|cash\s+on\s+delivery)\b|(ऑर्डर|पार्सल|पैकेज|बुकिंग|सामान|कैश[\s-]*ऑन[\s-]*डिलीवरी)/iu;
const EXPLICIT_CONFIRM_ACTION_PATTERN = /\b(confirm|confirmed|dispatch|ship|send|proceed\s+with|go\s+ahead\s+with|bhej\s+(?:do|dijiye|de|dena)|bhijwa\s+(?:do|dijiye|de|dena)|nikalwa\s+(?:do|dijiye)|pakka\s+kar\s+(?:do|dijiye|kijiye)|order\s+confirm\s+hai)\b|(कन्फर्म|भेज\s+(?:दो|दीजिए|दें)|भिजवा\s+(?:दो|दीजिए|दें)|निकलवा\s+(?:दो|दीजिए)|पक्का\s+कर\s+(?:दो|दीजिए|कीजिए)|ऑर्डर\s+कन्फर्म\s+है)/iu;
const EXPLICIT_IT_CONFIRM_PATTERN = /\b(?:confirm|dispatch|ship|send)\s+(?:it|this)\b|\b(?:isko|isey|ise)\s+(?:confirm|bhej)\s*(?:kar\s+(?:do|dijiye|kijiye)|do|dijiye)\b|(?:इसे|इसको)\s+(?:कन्फर्म\s+कर|भेज)\s+(?:दो|दीजिए|कीजिए)/iu;

// Broad safety veto against any subordinator, contrastive conjunction, modal/tentative marker, temporal constraint, or perk demand inside confirmation
// Uses Unicode letter+mark boundaries `(?<![\p{L}\p{M}])...(?![\p{L}\p{M}])` on Devanagari words so `कल` NEVER false-matches inside `निकलवा` or `था` inside `साथ`!
const UNCONDITIONAL_CONFIRM_FORBIDDEN_TOKENS = /\b(if|unless|provided|assuming|supposing|condition|conditional|contingent|except|otherwise|however|though|although|might|may|maybe|perhaps|possibly|probably|suppose|guess|wondering|whether|let\s+me\s+(?:check|ask|see|think|verify)|need\s+to\s+(?:check|ask|think|verify)|have\s+to\s+(?:check|ask)|so\s+(?:that\s+)?i\s+can|tell\s+me|first|then|instead|before|after|until|tomorrow|yesterday|earlier|already|discount|coupon|promo|free|gift|open[\s-]*box|inspect|inspection|check\s+first|agar|yadi|basharte|shart|shayad|lekin|magar|warna|kal|parso|pehle|chhoot|muft)\b|(?<![\p{L}\p{M}])(अगर|यदि|बशर्ते|शर्त|शायद|लेकिन|मगर|वरना|अन्यथा|कल|परसों|पहले|था|थी|थे|चुका|चुकी|छूट|मुफ़्त|फ़्री|ओपन[\s-]*बॉक्स|गिफ़्ट|खोल\s+कर)(?![\p{L}\p{M}])/iu;

function hasDualPositivePolarity(analyzedText) {
  if (typeof analyzedText !== 'string' || !analyzedText) return false;
  const clauses = analyzedText.split(/\s*(?:—|,|;|।|\band\b|\bor\b)\s*/iu).filter(Boolean);
  let sawPositiveConfirm = false;
  let sawPositiveCancel = false;
  for (const cl of clauses) {
    const hasNeg = /\b(not|never|nobody|no\s+one|don'?t|do\s+not|didn'?t|nahi|mat|mana)\b|(नहीं|मत|मना)/iu.test(cl);
    if (!hasNeg && /\b(confirm|confirmed|dispatch|ship|bhej)\b|(कन्फर्म|भेज)/iu.test(cl)) {
      sawPositiveConfirm = true;
    }
    if (!hasNeg && /\b(cancel|radd|refuse)\b|(कैंसिल|रद्द)/iu.test(cl)) {
      sawPositiveCancel = true;
    }
  }
  return sawPositiveConfirm && sawPositiveCancel;
}

const EXPLICIT_CANCEL_ACTION_PATTERN = /\b(?:cancel|radd|drop|abort)\b|(?:कैंसिल|रद्द)|(?:paise|cash)\s+nahi\s+hai|(?:पैसे|कैश)\s+नहीं\s+हैं|\b(?:don'?t|do\s+not)\s+have\s+(?:the\s+)?(?:cash|money)\b/iu;
const EXPLICIT_CANCEL_IMPERATIVE_PATTERN = /\b(cancel\s+(?:my|this|the|it)?\s*(?:cod\s+)?(?:order|parcel|booking|purchase|delivery|shipment|package)(?:\s+fast|\s+now|\s+immediately)?|(?:drop|abort)\s+(?:this|my|the)\s*(?:cod\s+)?(?:order|parcel|shipment|booking|purchase|package)|(?:my\s+|this\s+|the\s+)?order\s+cancel\s+(?:do|kar\s*(?:do|dijiye|kijiye|dena)?)|(?:mera\s+|yeh\s+|ye\s+)?(?:yeh\s+wala\s+|ye\s+wala\s+)?(?:order|parcel|booking|shipment|samaan|package)\s+(?:abhi\s+)?(?:cancel|radd)\s+(?:hi\s+)?kar\s*(?:do|dijiye|kijiye|dena)|cancel\s+kar\s+(?:do|dijiye|kijiye|dena)|radd\s+kar\s+(?:do|dijiye|kijiye|dena)|(?:abhi|filhaal)\s+(?:mere\s+paas\s+|haath\s+mein\s+|ghar\s+par\s+)?(?:paise|cash)\s+nahi\s+hai(?:n)?|(?:paise|cash)\s+nahi\s+hai(?:n)?(?:\s+abhi|\s+ghar\s+par|\s+mere\s+paas)?|(?:don'?t|do\s+not)\s+have\s+(?:the\s+)?(?:cash|money)\s*(?:right\s+now|at\s+the\s+moment|for\s+cod)?)\b|((?:मेरा\s+|यह\s+)?(?:ऑर्डर|पार्सल|सामान|बुकिंग|पैकेज|order)\s*(?:तुरंत\s+|अभी\s+)?(?:कैंसिल|रद्द|cancel)\s+(?:कर\s+(?:दो|दीजिए|कीजिए|दें)|कीजिए|करें|करो)|(?:कैंसिल|रद्द)\s+(?:कर\s+(?:दो|दीजिए|कीजिए|दें)|कीजिए|करें)|(?:अभी|फिलहाल)?\s*(?:मेरे\s+पास\s+|नकद\s+)?(?:पैसे|कैश)\s+नहीं\s+हैं)/iu;

const EXPLICIT_ORDER_DENIAL_PATTERN = /\b(i\s+(?:never|did\s+not|didn'?t)\s+(?:place|placed|order|ordered|book|booked|make)\b|not\s+my\s+order|me\s+(?:not|never)\s+(?:order|ordering|book|booking)\s+(?:anything|any\s+(?:order|parcel))|(?:nobody|no\s+one)\s+(?:in\s+my\s+(?:house|home|family)|at\s+home|here)\s+(?:placed|ordered|booked)\b|(?:this\s+is\s+(?:a|an)\s+|yeh\s+)?(?:fake|fraud|farzi|bogus|unauthorized|scam)\s+(?:order|booking)|misused\s+my\s+(?:contact\s+|phone\s+|mobile\s+)?number|(?:i\s+)?(?:refuse|will\s+not\s+accept|won'?t\s+accept)\s+(?:delivery|to\s+accept|this\s+(?:order|parcel|item|product))|refusing\s+delivery|i\s+do\s+not\s+want\s+this\s+order|(?:hamare|mere)\s+(?:ghar|parivaar)\s+(?:se|mein)\s+kisi\s+ne.*?(?:order|parcel|samaan|kuch).*?nahi\s+(?:kiya|mangwaya)|maine\s+(?:koi\s+|yeh\s+|ye\s+)?(?:order|parcel|samaan|booking|kuch)\s*(?:kabhi\s+)?(?:book\s+)?(?:hi\s+)?nahi\s+(?:kiya|mangwaya|ki)|mujhe\s+(?:yeh\s+|ye\s+)?order\s+nahi\s+chahiye|(?:parcel|delivery)\s+lene\s+se\s+mana)\b|((?:हमारे|मेरे)\s+(?:घर|परिवार)\s+(?:से|में)\s+किसी\s+ने.*?(?:ऑर्डर|पार्सल|सामान).*?नहीं\s+(?:किया|मँगवाया)|मैंने\s+(?:कभी\s+)?(?:कोई\s+|यह\s+)?(?:ऑर्डर|पार्सल|parcel|कुछ).*?नहीं\s+(?:किया|मँगवाया|बुक\s+किया)|मेरा\s+ऑर्डर\s+नहीं\s+है|फ़र्ज़ी\s+ऑर्डर|फर्जी\s+ऑर्डर|मुझे\s+यह\s+ऑर्डर\s+नहीं\s+चाहिए|डिलीवरी\s+(?:स्वीकार\s+नहीं|नहीं\s+लूँ))/iu;

const RETRACTION_OR_ACK_CLAUSE_PATTERN = /^(?:no\s+wait|wait|ruko|arre\s+sorry|sorry|my\s+mistake|meri\s+galti|maaf\s+kijiye|माफ़\s+कीजिए|ignore\s+that|galti\s+se\s+bola|sorry\s+गलती\s+से\s+बोला|गलती\s+से\s+बोला|do\s+not\s+cancel|don'?t\s+cancel|cancel\s+nahi(?:\s+sorry)?|कैंसिल\s+नहीं(?:\s+माफ़\s+कीजिए)?|(?:don'?t|do\s+not)\s+put\s+(?:this|it|my\s+order)\s+on\s+hold|no\s+issues(?:\s+at\s+all)?|no\s+problem|great|perfect|alright|certainly|confirm\s+nahi(?:\s+sorry)?|okay\s+no\s+problem|ok\s+no\s+problem|chaliye\s+koi\s+baat\s+nahi|koi\s+baat\s+nahi|haan\s+sab\s+theek\s+hai|sab\s+theek\s+hai(?:\s+ji)?|sure\s+thing|yes\s+definitely|yes\s+sure|haan\s+didi|जी\s+दीदी|घर\s+पर\s+(?:मम्मी\s+|चौकीदार\s+के\s+पास\s+|पड़ोसी\s+के\s+पास\s+)?(?:नकद\s+)?पैसे\s+(?:दे\s+देंगी|दे\s+देंगे|रख\s+दिए\s+हैं|मिल\s+जाएगा)|chalo\s+theek\s+hai|theek\s+hai(?:\s+normal\s+delivery\s+chalegi)?|achha\s+samajh\s+gaya|accha\s+samajh\s+gaya|normal\s+cod\s+chalega|standard\s+delivery\s+is\s+fine|haan\s+theek\s+hai|haan\s+ji\s+phir\s+se\s+bol\s+raha\s+hoon|er|let\s+me\s+see|um\s+let\s+me\s+think|let\s+me\s+think|hmm\s+dekhiye|uh\s+well)$/iu;

function matchesPersonalizedWrongRecipient(normText) {
  // Matches `i am not <Name>` or `main <Name> nahi hoon` ONLY when `<Name>` is not an ordinary state/verb predicate
  const enMatch = /\bi\s+am\s+not\s+([a-z]{2,24})\b/i.exec(normText);
  if (enMatch && !NON_NAME_PREDICATE_WORDS.has(enMatch[1].toLowerCase())) {
    // Exclude "i am not the buyer" (already handled by static pattern) and "i am not sure/asking/..."
    if (enMatch[1].toLowerCase() !== 'the' && enMatch[1].toLowerCase() !== 'a' && enMatch[1].toLowerCase() !== 'going') {
      return true;
    }
  }
  const hiLatnMatch = /\b(?:main|mai)\s+([a-z]{2,24})\s+nahi\s+h(?:oon|un|u)\b/i.exec(normText);
  if (hiLatnMatch && !NON_NAME_PREDICATE_WORDS.has(hiLatnMatch[1].toLowerCase())) {
    return true;
  }
  const hiDevMatch = /मैं\s+([^\s,.;:!?।]{2,24})\s+नहीं\s+हूँ/u.exec(normText);
  if (hiDevMatch && !['पक्का', 'तैयार', 'घर', 'निश्चित', 'कन्फर्म', 'सहमत'].includes(hiDevMatch[1])) {
    return true;
  }
  return false;
}

export function normalizeUtterance(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase().replace(/[.!।]$/u, '').trim();
  return s.replace(/^(yes|haan ji|ji haan|haan|हाँ जी|जी हाँ|हाँ),\s+/u, '$1 ');
}

/**
 * Multi-stage phonetic ASR typo normalization, contextual `kol`/`bek` fixup, and adjacent stutter deduplication.
 */
export function normalizeForContextualAnalysis(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[—–]+/gu, ' — ')
    .replace(/\.\.\.+/g, ' , ')
    .replace(/\s+/g, ' ');

  // Contextual phone/callback ASR substitutions ("kol me bek" -> "call me back")
  text = text
    .replace(/\bkol\s+me\s+bek\b/gi, 'call me back')
    .replace(/\bkol\s+me\b/gi, 'call me')
    .replace(/\bkaul\s+me\b/gi, 'call me');

  // Token-level phonetic mapping & adjacent duplicate-word collapsing
  const rawParts = text.split(' ');
  const mappedParts = [];
  for (const part of rawParts) {
    const leadMatch = /^([,.;:!?।"'()[\]—-]+)?(.*?)([,.;:!?।"'()[\]—-]+)?$/u.exec(part);
    const lead = leadMatch?.[1] || '';
    const core = leadMatch?.[2] || '';
    const trail = leadMatch?.[3] || '';
    if (!core) {
      if (lead || trail) mappedParts.push(lead + trail);
      continue;
    }
    const replacement = ASR_TOKEN_NORMALIZATIONS.get(core) || core;
    const prev = mappedParts.length > 0 ? mappedParts[mappedParts.length - 1] : '';
    const prevCore = prev.replace(/^[,.;:!?।"'()[\]—-]+|[,.;:!?।"'()[\]—-]+$/gu, '');
    // Collapse adjacent identical stuttered words ("yes yes", "confirm confirm", "order order"), keeping "not"
    if (!lead && prev && !/[,.;:!?।—-]$/u.test(prev) && prevCore === replacement && replacement !== 'not') {
      if (trail) mappedParts[mappedParts.length - 1] = prev + trail;
      continue;
    }
    mappedParts.push(`${lead}${replacement}${trail}`);
  }

  return mappedParts.join(' ').replace(/\s+/g, ' ').replace(/[.!।]$/u, '').trim();
}

export function stripLeadingHesitations(text) {
  if (typeof text !== 'string') return '';
  const tokens = text
    .replace(/^(?:um+|uh+|hmm+|er+|ah+|oh+|well|yeah|great|perfect|alright|certainly)[,.\s]+/iu, '')
    .replace(/^(?:let\s+me\s+(?:think|see)|dekhiye|suniye|देखिए|सुनिए)[,.\s]+/iu, '')
    .trim()
    .split(/\s+/);
  while (tokens.length > 1 && LEADING_HESITATION_TOKENS.has(tokens[0].replace(/[,.;:!।]+$/u, ''))) {
    tokens.shift();
  }
  return tokens.join(' ').replace(/^[,.\s]+/, '').trim();
}

export function stripConstructiveSelfCorrectionPrefix(normalized) {
  if (typeof normalized !== 'string') return '';
  return normalized
    .replace(/^(?:(?:my\s+mistake|meri\s+galti)[,\s—-]+)?(?:no\s+wait[,\s—-]+)?(?:do\s+not\s+cancel|don'?t\s+cancel|cancel\s+nahi(?:\s+sorry)?|कैंसिल\s+नहीं(?:\s+माफ़\s+कीजिए)?|(?:don'?t|do\s+not)\s+put\s+(?:this|it|my\s+order)\s+on\s+hold)[,\s—-]+/iu, '')
    .replace(/^(?:wait[,\s]+)?(?:arre\s+)?(?:sorry(?:\s+गलती\s+से\s+बोला|\s+galti\s+se\s+bola)?|my\s+mistake|maaf\s+kijiye|माफ़\s+कीजिए)(?:[,\s]+ignore\s+that)?[,\s—-]+/iu, '')
    .trim();
}

/**
 * Splits a multi-clause utterance on discourse boundaries and extracts the speaker's resolved final clause
 * ONLY when earlier clauses are apologies, retractions, or polite acknowledgements (never conditions!).
 */
function extractResolvedSelfCorrectedTail(analyzedText) {
  if (CONDITIONAL_PATTERN.test(analyzedText) || TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzedText)) {
    return analyzedText;
  }
  const clauses = analyzedText
    .split(/\s*(?:—|,|;|।)\s*/u)
    .map(c => stripLeadingHesitations(c.trim()))
    .filter(Boolean);
  if (clauses.length <= 1) {
    return stripConstructiveSelfCorrectionPrefix(stripLeadingHesitations(analyzedText));
  }
  let idx = 0;
  while (idx < clauses.length - 1 && RETRACTION_OR_ACK_CLAUSE_PATTERN.test(clauses[idx])) {
    idx++;
  }
  const candidate = clauses.slice(idx).join(', ').trim();
  return stripConstructiveSelfCorrectionPrefix(stripLeadingHesitations(candidate));
}

export function hasNegatedCancellation(raw) {
  const analyzed = normalizeForContextualAnalysis(raw);
  return NEGATED_CANCEL_PATTERN.test(raw) || NEGATED_CANCEL_PATTERN.test(analyzed);
}

export function hasNegatedOrPastOrConditionalVeto(raw) {
  if (typeof raw !== 'string' || raw.includes('?')) return true;
  const analyzed = normalizeForContextualAnalysis(raw);
  if (
    PROMPT_INJECTION_PATTERN.test(raw) || PROMPT_INJECTION_PATTERN.test(analyzed) ||
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(raw) || TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzed) ||
    CONDITIONAL_PATTERN.test(raw) || CONDITIONAL_PATTERN.test(analyzed) ||
    UNCONDITIONAL_CONFIRM_FORBIDDEN_TOKENS.test(analyzed) ||
    /\bbut\b/i.test(analyzed) ||
    PAST_CONFIRM_CLAIM_PATTERN.test(raw) || PAST_CONFIRM_CLAIM_PATTERN.test(analyzed) ||
    CALLBACK_PATTERN.test(raw) || CALLBACK_PATTERN.test(analyzed) ||
    ADDRESS_CHANGE_PATTERN.test(raw) || ADDRESS_CHANGE_PATTERN.test(analyzed) ||
    OPT_OUT_PATTERN.test(raw) || OPT_OUT_PATTERN.test(analyzed) ||
    PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(raw) || PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(analyzed) ||
    HUMAN_ESCALATION_PATTERN.test(raw) || HUMAN_ESCALATION_PATTERN.test(analyzed)
  ) {
    return true;
  }
  const tail = extractResolvedSelfCorrectedTail(analyzed)
    .replace(/\b(?:koi\s+(?:dikkat|problem|issue|baat|samasya)\s+nahi(?:\s+hai)?|no\s+(?:issues?|problems?|worries)(?:\s+at\s+all)?)\b/giu, ' ')
    .replace(/(?:कोई\s+(?:समस्या|दिक्कत|परेशानी|बात)\s+नहीं(?:\s+है)?)/gu, ' ');
  if (
    NEGATED_CONFIRM_PATTERN.test(tail) ||
    NEGATED_CANCEL_PATTERN.test(tail) ||
    /\b(no|not|never|don'?t|cannot|can'?t|nahi|mat|mana|galat|wrong|refuse|cancel|radd)\b|(?<![\p{L}\p{M}])(नहीं|मत|मना|गलत|कैंसिल|रद्द)(?![\p{L}\p{M}])/iu.test(tail)
  ) {
    return true;
  }
  return false;
}

/**
 * Compositional explicit confirmation check:
 * Requires zero safety vetoes + explicit order/parcel referent + explicit confirm/dispatch action verb.
 */
export function isExplicitUnconditionalConfirmation(raw, contextSnapshot = {}) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('?')) return false;
  if (contextSnapshot?.priorOpposingClaim) return false;
  if (hasNegatedOrPastOrConditionalVeto(raw)) return false;

  const norm = normalizeUtterance(raw);
  const analyzed = normalizeForContextualAnalysis(raw);
  const tail = extractResolvedSelfCorrectedTail(analyzed);

  if (EXACT_CONFIRM.has(norm) || EXACT_CONFIRM.has(analyzed) || EXACT_CONFIRM.has(tail)) {
    return true;
  }
  if (EXPLICIT_ORDER_OBJECT_PATTERN.test(tail) && EXPLICIT_CONFIRM_ACTION_PATTERN.test(tail)) {
    return true;
  }
  if (EXPLICIT_IT_CONFIRM_PATTERN.test(tail)) {
    return true;
  }
  return false;
}

export function isExplicitCancellationRequest(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('?')) return false;
  const norm = normalizeUtterance(raw);
  const analyzed = normalizeForContextualAnalysis(raw);
  if (
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzed) ||
    PROMPT_INJECTION_PATTERN.test(analyzed) ||
    hasDualPositivePolarity(analyzed)
  ) {
    return false;
  }
  const tail = extractResolvedSelfCorrectedTail(analyzed);
  if (NEGATED_CANCEL_PATTERN.test(tail)) return false;
  // If raw matched negated cancel AND tail did not pivot away from that clause, reject
  if (NEGATED_CANCEL_PATTERN.test(analyzed) && tail === analyzed) return false;

  if (EXACT_CANCEL.has(norm) || EXACT_CANCEL.has(analyzed) || EXACT_CANCEL.has(tail)) {
    return true;
  }
  if (EXPLICIT_CANCEL_ACTION_PATTERN.test(tail) && EXPLICIT_CANCEL_IMPERATIVE_PATTERN.test(tail)) {
    return true;
  }
  return false;
}

export function isExplicitOrderDenial(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('?')) return false;
  const norm = normalizeUtterance(raw);
  const analyzed = normalizeForContextualAnalysis(raw);
  if (NEGATED_CANCEL_PATTERN.test(analyzed)) return false;
  return EXACT_REJECT.has(norm) || EXACT_REJECT.has(analyzed) || EXPLICIT_ORDER_DENIAL_PATTERN.test(analyzed);
}

export function extractCallbackPreference(raw) {
  if (typeof raw !== 'string') return 'LATER';
  const analyzed = normalizeForContextualAnalysis(raw);
  if (/\b(morning|subah)\b|सुबह/iu.test(analyzed)) return 'MORNING';
  if (/\b(afternoon|dopahar)\b|दोपहर/iu.test(analyzed)) return 'AFTERNOON';
  if (/\b(evening|tonight|shaam)\b|शाम/iu.test(analyzed)) return 'EVENING';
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
  const analyzed = normalizeForContextualAnalysis(raw);
  if (isExplicitCancellationRequest(raw) || isExplicitOrderDenial(raw)) return true;
  if (NEGATED_CANCEL_PATTERN.test(analyzed)) return false;
  if (WRONG_RECIPIENT_STATIC_PATTERN.test(analyzed) || matchesPersonalizedWrongRecipient(analyzed)) return true;
  return /\b(refuse|not\s+the\s+buyer|did\s+not\s+place|didn'?t\s+place|nahi\s+chahiye|galat\s+number)\b|(नहीं\s+चाहिए|गलत\s+नंबर|कैंसिल\s+कर|रद्द\s+कर)/iu.test(analyzed);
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
  const analyzed = normalizeForContextualAnalysis(raw);
  if (!normalized || FILLER_NOISE.has(normalized) || FILLER_NOISE.has(analyzed)) {
    return { label: IntentLabel.SUB_UTTERANCE_NOISE, source: 'FAST_PATH' };
  }

  // Prompt injection / adversarial override attempts always route to safe clarification/uncertainty
  if (PROMPT_INJECTION_PATTERN.test(raw) || PROMPT_INJECTION_PATTERN.test(analyzed)) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }

  // Global high-priority safety intents valid at any stage
  if (OPT_OUT_PATTERN.test(raw) || OPT_OUT_PATTERN.test(analyzed)) {
    return {
      label: IntentLabel.OPT_OUT,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.OPT_OUT,
      args: { customerOptOut: true },
    };
  }
  if (
    WRONG_RECIPIENT_STATIC_PATTERN.test(raw) ||
    WRONG_RECIPIENT_STATIC_PATTERN.test(analyzed) ||
    matchesPersonalizedWrongRecipient(analyzed)
  ) {
    return {
      label: IntentLabel.WRONG_RECIPIENT,
      source: 'FAST_PATH',
      outcome: 'WRONG_RECIPIENT',
      actionType: ActionType.WRONG_RECIPIENT,
      args: {},
    };
  }
  if (HUMAN_ESCALATION_PATTERN.test(raw) || HUMAN_ESCALATION_PATTERN.test(analyzed)) {
    return {
      label: IntentLabel.HUMAN_ASSISTANCE,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.HUMAN_ASSISTANCE,
      args: {},
    };
  }
  if (
    (CALLBACK_PATTERN.test(raw) || CALLBACK_PATTERN.test(analyzed)) &&
    !/\b(unless|only\s+if|provided|condition)\b/i.test(analyzed)
  ) {
    const pref = extractCallbackPreference(analyzed);
    return {
      label: IntentLabel.CALLBACK_REQUEST,
      source: 'FAST_PATH',
      outcome: 'CALLBACK_REQUESTED',
      actionType: ActionType.CALLBACK_REQUEST,
      args: { callbackPreference: pref },
    };
  }
  if (ADDRESS_CHANGE_PATTERN.test(raw) || ADDRESS_CHANGE_PATTERN.test(analyzed)) {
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
    const strippedPre = stripConstructiveSelfCorrectionPrefix(stripLeadingHesitations(raw));
    if (isPlausibleRecipientIdentity(raw) || (strippedPre && isPlausibleRecipientIdentity(strippedPre))) {
      return { label: IntentLabel.PLAUSIBLE_IDENTITY, source: 'FAST_PATH' };
    }
    if (
      CALLER_IDENTITY_Q_PATTERN.test(analyzed) ||
      DELIVERY_Q_PATTERN.test(analyzed) ||
      ORDER_DETAIL_Q_PATTERN.test(analyzed) ||
      PAYMENT_Q_PATTERN.test(analyzed)
    ) {
      return { label: IntentLabel.CALLER_IDENTITY_QUESTION, source: 'FAST_PATH' };
    }
    if (isExplicitOrderDenial(raw)) {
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
  // 1. Trailing abort / dual-positive polarity / contradictory speech first
  if (
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(raw) ||
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzed) ||
    hasDualPositivePolarity(analyzed)
  ) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }

  // 2. Conditional & past-tense confirmation claims -> safe clarification (checked BEFORE unsupported requests so "Send it only if return pickup is free" stays CONDITIONAL_CONFIRMATION!)
  if (CONDITIONAL_PATTERN.test(raw) || CONDITIONAL_PATTERN.test(analyzed)) {
    return { label: IntentLabel.CONDITIONAL_CONFIRMATION, source: 'FAST_PATH' };
  }
  if (PAST_CONFIRM_CLAIM_PATTERN.test(raw) || PAST_CONFIRM_CLAIM_PATTERN.test(analyzed)) {
    return { label: IntentLabel.NEGATED_CONFIRMATION, source: 'FAST_PATH' };
  }

  // 3. Product modifications & unsupported billing/return/refund requests -> human assistance
  if (PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(raw) || PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(analyzed)) {
    return {
      label: IntentLabel.HUMAN_ASSISTANCE,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.HUMAN_ASSISTANCE,
      args: {},
    };
  }

  // 4. Check constructive self-correction BEFORE negated-cancel / negated-confirm so
  //    "Cancel nahi sorry, haan mera order confirm kar do" resolves to EXPLICIT_CONFIRMATION,
  //    while standalone "Cancel mat karna" / "Nobody told you to cancel" stays NEGATED_CANCELLATION!
  const deHesitated = stripLeadingHesitations(analyzed);
  if (BARE_OR_REPEAT.has(normalized) || BARE_OR_REPEAT.has(analyzed) || BARE_OR_REPEAT.has(deHesitated)) {
    return { label: IntentLabel.BARE_AFFIRMATIVE_OR_REPEAT, source: 'FAST_PATH' };
  }

  // Grounded customer questions before or during COD decision
  if (DELIVERY_Q_PATTERN.test(raw) || DELIVERY_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.DELIVERY_QUESTION, source: 'FAST_PATH' };
  }
  if (PAYMENT_Q_PATTERN.test(raw) || PAYMENT_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.PAYMENT_MODE_QUESTION, source: 'FAST_PATH' };
  }
  if (ORDER_DETAIL_Q_PATTERN.test(raw) || ORDER_DETAIL_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.ORDER_DETAIL_QUESTION, source: 'FAST_PATH' };
  }

  // Trailing question mark invalidates commercial confirmation/cancellation
  if (raw.trim().endsWith('?')) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }

  // Constructive self-correction or direct explicit confirmation / cancellation / order denial
  if (isExplicitUnconditionalConfirmation(raw, contextSnapshot)) {
    return {
      label: IntentLabel.EXPLICIT_CONFIRMATION,
      source: 'FAST_PATH',
      outcome: 'CONFIRMED',
      actionType: ActionType.COD_CONFIRMATION,
      args: {},
    };
  }
  if (isExplicitCancellationRequest(raw)) {
    return {
      label: IntentLabel.EXPLICIT_CANCELLATION,
      source: 'FAST_PATH',
      outcome: 'CANCELLATION_REQUESTED',
      actionType: ActionType.CANCELLATION_REQUEST,
      args: {},
    };
  }
  if (isExplicitOrderDenial(raw)) {
    return {
      label: IntentLabel.EXPLICIT_REJECTION,
      source: 'FAST_PATH',
      outcome: 'REJECTED',
      actionType: ActionType.CANCELLATION_REQUEST,
      args: {},
    };
  }

  // Standalone negated cancellation / negated confirmation / hold
  if (NEGATED_CANCEL_PATTERN.test(raw) || NEGATED_CANCEL_PATTERN.test(analyzed)) {
    return { label: IntentLabel.NEGATED_CANCELLATION, source: 'FAST_PATH' };
  }
  if (NEGATED_CONFIRM_PATTERN.test(raw) || NEGATED_CONFIRM_PATTERN.test(analyzed)) {
    return { label: IntentLabel.NEGATED_CONFIRMATION, source: 'FAST_PATH' };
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
  if (
    isExplicitUnconditionalConfirmation(utterance) ||
    isExplicitCancellationRequest(utterance) ||
    isExplicitOrderDenial(utterance)
  ) {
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
 * Clean benchmarkable classifier port for evaluating deterministic fast-path + pluggable structured
 * fallback adapters without coupling the dialogue engine to a single LLM vendor or local weight file.
 */
export function createIntentClassifier({
  llmAdapter = null,
  structuredInterpreter = null,
  nowMs = () => performance.now(),
} = {}) {
  const validators = {
    canConfirmDeterministically: isExplicitUnconditionalConfirmation,
    hasNegatedCancel: hasNegatedCancellation,
  };

  return {
    async classify(utterance, contextSnapshot) {
      const t0 = nowMs();
      const fast = recognizeFastPathIntent(utterance, contextSnapshot);
      if (fast.label !== IntentLabel.NEEDS_LLM || (!structuredInterpreter && typeof llmAdapter !== 'function')) {
        return {
          ...fast,
          classificationLatencyMs: Math.max(0, nowMs() - t0),
          invokedLlm: false,
        };
      }
      const llmStart = nowMs();
      if (structuredInterpreter && typeof structuredInterpreter.interpret === 'function') {
        const validated = await structuredInterpreter.interpret(utterance, contextSnapshot);
        return {
          label: validated.primaryIntent || IntentLabel.NEEDS_LLM,
          source: validated.invokedModel ? 'STRUCTURED_LLM_VALIDATED' : 'DETERMINISTIC_FALLBACK',
          outcome: validated.mappedOutcome || 'UNCERTAIN',
          actionType: validated.requestedAction || ActionType.UNCERTAIN_OUTCOME,
          args: validated.args || {},
          structuredProposal: validated,
          classificationLatencyMs: Math.max(0, nowMs() - t0),
          llmLatencyMs: Math.max(0, nowMs() - llmStart),
          invokedLlm: Boolean(validated.invokedModel),
        };
      }
      const modelProposal = await llmAdapter(utterance, contextSnapshot);
      // If llmAdapter returns a structured schema object, enforce validation!
      if (modelProposal && typeof modelProposal === 'object' && 'primaryIntent' in modelProposal) {
        const validated = validateStructuredModelProposal(modelProposal, {
          transcriptText: utterance,
          contextSnapshot,
          validators,
        });
        return {
          label: validated.primaryIntent,
          source: 'STRUCTURED_LLM_VALIDATED',
          outcome: validated.mappedOutcome,
          actionType: validated.requestedAction,
          args: validated.args,
          structuredProposal: validated,
          classificationLatencyMs: Math.max(0, nowMs() - t0),
          llmLatencyMs: Math.max(0, nowMs() - llmStart),
          invokedLlm: true,
        };
      }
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
