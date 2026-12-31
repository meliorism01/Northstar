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
  PATIENT_HOLD: 'PATIENT_HOLD',
  AUDIO_ISSUE_REPEAT: 'AUDIO_ISSUE_REPEAT',
  LANGUAGE_SWITCH: 'LANGUAGE_SWITCH',
  BACKCHANNEL_ACK: 'BACKCHANNEL_ACK',
  NEEDS_LLM: 'NEEDS_LLM',
});

export const VOICEMAIL_PATTERNS = [
  /व[ोॉ]इस[\s-]*(?:मे|मैसेज|संदेश)/u,
  /(?:ध्वनि|वॉयस)[\s-]*संदेश/u,
  /इस\s+समय\s+उपलब्ध\s+नहीं/u,
  /उपलब्ध\s+नहीं\s+है/u,
  /कृपया\s+(?:संदेश\s+छोड़|कुछ\s+समय\s+(?:पश्चात|बाद)\s+(?:प्रयास|कॉल)|(?:थोड़ी\s+देर\s+)?बाद\s+(?:में\s+)?(?:कॉल|प्रयास)\s+करें)/u,
  /(?:व्यक्ति|ग्राहक|उपभोक्ता|नंबर|जिस\s+नंबर\s+(?:पर|से)\s+आप(?:ने)?\s+(?:कॉल|संपर्क)|आपके\s+द्वारा\s+(?:डायल|मिलाया\s+गया))[^.।]{0,75}(?:व्यस्त|(?:दूसरी|अन्य)\s+कॉल\s+पर|उपलब्ध\s+नहीं|अनुपलब्ध|उत्तर\s+नहीं\s+दे|जवाब\s+नहीं\s+(?:दे|मिल)|कवरेज\s+क्षेत्र\s+से\s+बाहर|नेटवर्क\s+(?:कवरेज|क्षेत्र)\s+से\s+बाहर|संपर्क\s+(?:क्षेत्र\s+से\s+बाहर|नहीं\s+किया\s+जा\s+सकता)|स्विच\s*(?:ऑफ़|ऑफ)|बंद\s+(?:आ\s+रहा|है|किया\s+हुआ)|(?:फ|फ़)ोन\s+बंद|कॉल\s+स्वीकार\s+नहीं)/u,
  /(?:दूसरी|अन्य)\s+कॉल\s+पर\s+व्यस्त/u,
  /कोई\s+जवाब\s+नहीं\s+(?:मिल\s+रहा|दे\s+रहे)/u,
  /(?:बीप|टोन|संकेत)\s+के\s+बाद\s+(?:अपनी\s+बात\s+|संदेश\s+|मैसेज\s+)?(?:छोड़|रिकॉर्ड|दर्ज)/u,
  /(?:कवरेज\s+क्षेत्र\s+से\s+बाहर|नेटवर्क\s+(?:कवरेज|क्षेत्र)\s+से\s+बाहर|स्विच\s*(?:ऑफ़|ऑफ)(?:\s+किया)?|(?:फ|फ़)ोन\s+अभी\s+बंद\s+आ\s+रहा|उत्तर\s+नहीं\s+दे\s+रहा|संपर्क\s+नहीं\s+किया\s+जा\s+सकता|इनबॉक्स\s+भरा)/u,
  /(?:grahak|number|subscriber|vyakti|aapke\s+dwara\s+(?:dial|milaya\s+gaya)|jis\s+number\s+par).*?(?:vyast|dusri\s+call|doosri\s+call|uplabdh\s+nahi|switch\s*off|band\s+(?:hai|aa\s+raha)|uttar\s+nahi\s+de\s+raha|jawa?b\s+nahi\s+(?:de|mil)\s+raha|network\s+kshetra)/i,
  /kripya\s+(?:kuch\s+(?:samay|der)\s+|thodi\s+der\s+)?(?:baad|pashchat)\s+(?:prayas|call|try)\s+kare/i,
  /(?:beep|tone)\s+ke\s+baad\s+(?:apna\s+)?(?:sandesh|message|record)/i,
  /voicemail|voice\s*mail|voice\s*messag(?:e|ing)|mail\s*box\s+(?:is\s+full|unavailable|cannot\s+accept|cannot\s+receive)|forwarded\s+to\s+(?:an?\s+)?(?:automated\s+)?voicemail/i,
  /answering\s*(?:machine|system)|messaging\s+service/i,
  /(?:please|kindly)\s+(?:record|leave|drop)\s+(?:(?:your|a)\s+)?(?:greeting|message|voice\s+note|name|number)|please\s+(?:try|call)(?:\s+your\s+call)?\s+again\s+later/i,
  /(?:after|at)\s+(?:the\s+)?(?:tone|beep)/i,
  /(?:person|subscriber|party|user|number)\s+(?:you\s+(?:are\s+(?:trying\s+to\s+reach|calling)|have\s+(?:called|dialed))\s+)?is\s+(?:currently\s+)?(?:unavailable|unreachable|busy(?:\s+on\s+another\s+(?:call|line))?|not\s+(?:answering|responding|taking\s+calls)|switched\s+off|not\s+reachable|out\s+of\s+(?:network\s+|service|coverage|reach))/i,
  /(?:dialed\s+number|number|subscriber|line|phone|mobile)\s+(?:is\s+(?:currently\s+)?(?:out\s+of\s+(?:network\s+|service|coverage|reach)|switched\s+off|not\s+reachable|not\s+responding|busy(?:\s+on\s+another\s+(?:call|line))?|on\s+another\s+(?:call|line))|does\s+not\s+(?:answer|exist))/i,
  /(?:cannot\s+(?:be\s+reached|take\s+your\s+call)|could\s+not\s+(?:reach\s+the\s+subscriber|be\s+completed)|call\s+cannot\s+be\s+completed|no\s+one\s+is\s+available\s+to\s+take\s+your\s+call|no\s+(?:response|answer)\s+(?:from|after))/i,
  /(?:you(?:'ve|\s+have)\s+reached\s+(?:the\s+)?(?:voice\s*mail|automated\s+answering|answering\s+machine|mailbox)|(?:voice\s*mail|mailbox)\s+(?:box\s+)?is\s+(?:currently\s+)?(?:full|not\s+configured|unavailable|unable\s+to\s+(?:accept|receive))|cannot\s+(?:accept|receive)\s+(?:more\s+|additional\s+)?(?:recorded\s+)?messages|(?:leave|record)\s+(?:a\s+)?(?:your\s+name\s+(?:and\s+)?(?:number|message)|(?:detailed\s+)?message\s+(?:after|for))|unable\s+to\s+(?:take\s+your\s+call|connect)|number\s+you\s+have\s+dialed.*?(?:busy|switched\s+off|not\s+reachable|unavailable|out\s+of\s+(?:coverage|service|network|reach))|temporarily\s+(?:unavailable|not\s+reachable)|currently\s+switched\s+off|switched\s+off\s+or\s+out\s+of|not\s+answering\s+right\s+now|subscriber\s+(?:is\s+)?(?:unavailable|not\s+reachable|busy|switched\s+off)|press\s+(?:\d|star|hash|pound)\s+to\s+(?:leave|record)|all\s+circuits\s+are\s+busy|(?:call|phone)\s+(?:is\s+|has\s+been\s+)?forwarded\s+to\s+(?:a\s+)?voice\s*mail|out\s+of\s+(?:network\s+|service\s+)?coverage\s+area)/i,
  /(?:आप\s+जिस\s+(?:नंबर|नम्बर|व्यक्ति|ग्राहक|उपभोक्ता)\s+(?:को|से)\s+(?:कॉल|संपर्क)\s+कर\s+(?:रहे\s+हैं|चाहते)|डायल\s+किया\s+गया\s+(?:नंबर|नम्बर)|मिलाया\s+गया\s+(?:नंबर|नम्बर)|यह\s+(?:नंबर|नम्बर)\s+अभी).*?(?:व्यस्त|स्विच(?:्ड)?\s*(?:ऑफ|ऑफ़)|बंद|पहुँच\s+से\s+बाहर|पहुंच\s+से\s+बाहर|कवरेज\s+क्षेत्र\s+से\s+बाहर|नेटवर्क\s+क्षेत्र\s+से\s+बाहर|संपर्क\s+क्षेत्र\s+से\s+बाहर|संपर्क\s+नहीं\s+(?:हो\s+पा|किया\s+जा)|उपलब्ध\s+नहीं|अनुपलब्ध|उत्तर\s+नहीं\s+दे\s+रहा|जवाब\s+नहीं\s+दे\s+रहा|कनेक्ट\s+नहीं\s+हो\s+पा|कॉल\s+नहीं\s+ले\s+पा|व्यक्ति\s+अभी\s+उत्तर\s+नहीं)/iu,
  /(?:कृपया\s+(?:बीप|टोन|संकेत|आवाज़)\s+के\s+बाद\s+(?:अपना\s+)?(?:संदेश|मैसेज|नाम)\s*(?:रिकॉर्ड|छोड़|दर्ज)|(?:टोन|बीप)\s+के\s+बाद\s+संदेश|(?:संदेश|मैसेज)\s+रिकॉर्ड\s+करें|वॉइस\s*मेल\s*(?:बॉक्स|पर|इनबॉक्स)|वॉयसमेल|मेल\s*बॉक्स\s+(?:भरा\s+हुआ|संदेश\s+नहीं)|(?:नंबर|उपभोक्ता|फ़ोन|फोन)\s*(?:व्यस्त|स्विच(?:्ड)?\s*(?:ऑफ|ऑफ़)|संपर्क\s+क्षेत्र\s+से\s+बाहर|फिलहाल\s+उपलब्ध\s+नहीं|अस्थायी\s+रूप\s+से\s+अनुपलब्ध)\s+है|(?:कॉल\s+)?फॉरवर्ड\s+(?:किया|की)\s+गई)/iu,
  /^[\s.,…—-]+$|^\s*[\[(<(]\s*(?:(?:only\s+|just\s+|network\s+|dead\s+air\s+|line\s+)*(?:silence|silent|inaudible|no\s+audio|blank\s+audio|no\s+response|dead\s+air|static|beep|hangup|hung\s+up|blank|empty|chime|noise)|(?:केवल\s+)?(?:खामोशी|मौन|शांति|आवाज\s+नहीं|खाली\s+ऑडियो))\s*[\])>)]\s*$/iu,
];

const ASR_TOKEN_NORMALIZATIONS = new Map([
  // Confirm phonetic / orthographic ASR variants
  ['conferm', 'confirm'], ['konfirm', 'confirm'], ['kanfarm', 'confirm'], ['canfirm', 'confirm'],
  ['confarm', 'confirm'], ['konfarm', 'confirm'], ['cnfrm', 'confirm'], ['confrim', 'confirm'],
  ['kunfirm', 'confirm'], ['kanfirm', 'confirm'], ['konfurm', 'confirm'], ['kufirm', 'confirm'],
  ['कनफर्म', 'कन्फर्म'], ['कन्फ़र्म', 'कन्फर्म'], ['कनफ़र्म', 'कन्फर्म'], ['कंफर्म', 'कन्फर्म'],
  // Order / parcel / delivery / cash / time ASR variants
  ['oder', 'order'], ['ordar', 'order'], ['aarder', 'order'], ['aardar', 'order'], ['ordr', 'order'],
  ['आर्डर', 'ऑर्डर'], ['ऑडर', 'ऑर्डर'],
  ['parsal', 'parcel'], ['parsel', 'parcel'], ['parcal', 'parcel'], ['पारसल', 'पार्सल'],
  ['dilivery', 'delivery'], ['delivary', 'delivery'], ['delivry', 'delivery'], ['dilevery', 'delivery'],
  ['डिलिवरी', 'डिलीवरी'],
  ['kash', 'cash'], ['caesh', 'cash'],
  ['kindy', 'kindly'], ['tym', 'time'], ['baadmein', 'baad mein'],
  ['donot', 'do not'], ['cant', "can't"], ['wont', "won't"], ['didnt', "didn't"], ['doesnt', "doesn't"], ['isnt', "isn't"],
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
  ['jee', 'ji'], ['han', 'haan'], ['haa', 'haan'], ['haanji', 'haan ji'],
  ['nahin', 'nahi'], ['nahee', 'nahi'], ['nhi', 'nahi'],
  ['pucca', 'pakka'], ['paka', 'pakka'],
  ['tummorow', 'tomorrow'], ['tommorow', 'tomorrow'], ['tomorow', 'tomorrow'],
  ['dijiyea', 'dijiye'], ['dijie', 'dijiye'], ['dijeeye', 'dijiye'],
  ['kijiyea', 'kijiye'], ['kijie', 'kijiye'],
  ['bhejdo', 'bhej do'], ['karo', 'karo'],
  ['kardo', 'kar do'], ['kardijiye', 'kar dijiye'], ['krdo', 'kar do'], ['krna', 'karna'],
  ['cancell', 'cancel'], ['cancil', 'cancel'], ['calback', 'callback'],
  ['adrs', 'address'], ['addrs', 'address'],
  ['watsapp', 'whatsapp'], ['whatsap', 'whatsapp'], ['whatapp', 'whatsapp'],
  ['बिलकुल', 'बिल्कुल'], ['कैंसल', 'कैंसिल'], ['केंसिल', 'कैंसिल'], ['कैन्सिल', 'कैंसिल'],
  ['कन्फर्मड', 'कन्फर्म'], ['नम्बर', 'नंबर'],
  ['भेजदो', 'भेज दो'], ['करदो', 'कर दो'], ['करदीजिए', 'कर दीजिए'],
  ['भेजिये', 'भेजिए'], ['भेजियेगा', 'भेजिएगा'], ['दिजिये', 'दीजिए'], ['किजिये', 'कीजिए'],
  ['करिये', 'करिए'], ['करवाइये', 'करवाइए'],
  ['वाटसएप', 'व्हाट्सएप'], ['व्हाट्सऐप', 'व्हाट्सएप'],
  ['डिलिवर', 'डिलीवर'], ['डिलेवरी', 'डिलीवरी'],
  ['फौन', 'फोन'], ['फ़ोन', 'फोन'], ['कौल', 'कॉल'],
  ['कन्फ़र्म', 'कन्फर्म'], ['कंफर्म', 'कन्फर्म'], ['कंफ़र्म', 'कन्फर्म'],
  ['कैंसलेशन', 'कैंसलेशन'], ['नम्बर', 'नंबर'], ['डिसकाउंट', 'डिस्काउंट'],
  ['दीजिये', 'दीजिए'], ['कीजिये', 'कीजिए'], ['भेजिये', 'भेजिए'], ['रुपए', 'रुपये'], ['वापिस', 'वापस'],
  ['हां', 'हाँ'], ['हूं', 'हूँ'], ['लूंगा', 'लूँगा'], ['लूंगी', 'लूँगी'], ['दूंगा', 'दूँगा'], ['दूंगी', 'दूँगी'],
  ['करूंगा', 'करूँगा'], ['करूंगी', 'करूँगी'], ['बताऊंगा', 'बताऊँगा'], ['बताऊंगी', 'बताऊँगी'],
  ['कहां', 'कहाँ'], ['यहां', 'यहाँ'], ['मंगवाया', 'मँगवाया'], ['जांच', 'जाँच'],
  ['bhejo', 'bhej'], ['kardo', 'kar do'], ['karwa', 'karwa'], ['nahi', 'nahi'],
  ['rupaye', 'rupaye'], ['paisa', 'paise'], ['aayega', 'aayega'], ['ayega', 'aayega'],
]);

const stripNuktaSet = items => new Set(items.map(s => s.normalize('NFKC').replace(/\u093C/gu, '')));

const EXACT_CONFIRM = stripNuktaSet([
  'yes confirm my order', 'yes please confirm my order', 'yes i confirm my order',
  'yes i confirm this order', 'yes confirm this cash on delivery order',
  'confirm my order', 'i confirm my order', 'please confirm my order', 'i confirm this order',
  'haan ji order confirm kar dijiye', 'haan order confirm kar dijiye', 'ji haan order confirm kar dijiye',
  'haan order confirm kar do', 'haan ji order confirm kar do', 'ji haan order confirm kar do',
  'order bhej do', 'order bhej dijiye', 'haan ji order bhej dijiye', 'haan order bhej do',
  'haan bhej do', 'haan bhej dijiye', 'haan ji bhej do', 'haan ji bhej dijiye',
  'ji haan bhej do', 'ji haan bhej dijiye', 'bhej dijiye ji', 'bhej do ji', 'achha theek hai kar do', 'ok kar do', 'haan kar do',
  'mera order confirm kar do', 'mera order confirm kar dijiye', 'haan mera order confirm kar do',
  'haan mera order confirm kar dijiye', 'order confirm kar dijiye', 'order confirm kar do',
  'हाँ जी ऑर्डर कन्फर्म कर दीजिए', 'हाँ ऑर्डर कन्फर्म कर दीजिए', 'जी हाँ ऑर्डर कन्फर्म कर दीजिए',
  'हाँ ऑर्डर कन्फर्म कर दो', 'हाँ जी ऑर्डर कन्फर्म कर दो', 'जी हाँ ऑर्डर कन्फर्म कर दो',
  'ऑर्डर भेज दो', 'ऑर्डर भेज दीजिए', 'हाँ भेज दो', 'हाँ भेज दीजिए', 'हाँ जी भेज दो', 'हाँ जी भेज दीजिए',
  'जी हाँ भेज दो', 'जी हाँ भेज दीजिए', 'बेशक भेज दीजिए', 'भेज दीजिए', 'कन्फर्म कर दीजिए',
  'मेरा ऑर्डर कन्फर्म कर दो', 'मेरा ऑर्डर कन्फर्म कर दीजिए',
  'हाँ मेरा ऑर्डर कन्फर्म कर दो', 'ऑर्डर कन्फर्म कर दीजिए', 'ऑर्डर कन्फर्म कर दो',
  'मैं अपना ऑर्डर कन्फर्म करता हूँ', 'मैं अपना ऑर्डर कन्फर्म करती हूँ',
  'हाँ order confirm कर दो', 'हाँ जी order confirm कर दो', 'जी हाँ order confirm कर दो',
  'हाँ order confirm कर दीजिए', 'हाँ जी order confirm कर दीजिए', 'जी हाँ order confirm कर दीजिए',
  'मेरा order confirm कर दो', 'मेरा order confirm कर दीजिए',
  'हाँ मेरा order confirm कर दो', 'हाँ मेरा order confirm कर दीजिए',
  'order confirm कर दो', 'order confirm कर दीजिए',
  'order भेज दो', 'order भेज दीजिए', 'हाँ order भेज दो', 'हाँ जी order भेज दीजिए',
]);

const EXACT_CANCEL = stripNuktaSet([
  'cancel my order', 'please cancel my order', 'yes cancel my order',
  'i want to cancel my order', 'cancel this order', 'cancel kar do', 'cancel kar dijiye',
  'order cancel kar do', 'order cancel kar dijiye', 'mera order cancel kar do',
  'mera order cancel kar dijiye', 'please order cancel kar do', 'order radd kar do',
  'कैंसिल कर दो', 'कैंसिल कर दीजिए', 'रद्द कर दीजिए', 'रद्द कर दो',
  'ऑर्डर कैंसिल कर दो', 'ऑर्डर कैंसिल कर दीजिए', 'मेरा ऑर्डर कैंसिल कर दो',
  'मेरा ऑर्डर कैंसिल कर दीजिए', 'कृपया ऑर्डर रद्द कर दीजिए', 'ऑर्डर रद्द कर दो',
  'order cancel कर दो', 'order cancel कर दीजिए', 'मेरा order cancel कर दो',
  'मेरा order cancel कर दीजिए', 'order रद्द कर दो', 'कृपया order cancel कर दीजिए',
]);

const EXACT_REJECT = stripNuktaSet([
  'i refuse delivery', 'i did not place this order', "i didn't place this order", 'i do not want this order',
  'nahi, mujhe order nahi chahiye', 'nahi mujhe order nahi chahiye',
  'mujhe yeh order nahi chahiye', 'maine yeh order nahi kiya', 'ye order maine nahi kiya',
  'yeh order maine nahi kiya', 'maine order nahi kiya hai', 'maine order nahi kiya',
  'मुझे यह ऑर्डर नहीं चाहिए', 'मैंने यह ऑर्डर नहीं किया', 'मैंने यह ऑर्डर नहीं किया है',
  'मैं डिलीवरी स्वीकार नहीं करूँगा', 'मैं डिलीवरी स्वीकार नहीं करूँगी', 'यह ऑर्डर मैंने नहीं किया',
]);

const BARE_OR_REPEAT = stripNuktaSet([
  'yes', 'ok', 'okay', 'sure', 'fine', 'alright', 'right', 'correct', 'done',
  'please repeat', 'repeat please', 'can you repeat', 'say again', 'pardon', 'what did you say',
  'haan', 'haan ji', 'ji haan', 'ji', 'theek hai', 'thik hai', 'sahi hai', 'bilkul', 'achha', 'accha',
  'dobara boliye', 'kya bola', 'phir se boliye', 'sunai nahi diya', 'awaz nahi aayi', 'hello',
  'हाँ', 'हाँ जी', 'जी हाँ', 'जी', 'ठीक है', 'ठीक', 'सही है', 'बिल्कुल', 'अच्छा',
  'दोबारा बोलिए', 'फिर से बोलिए', 'सुनाई नहीं दिया', 'क्या बोला', 'हाँ जी बोलिए',
]);

const BACKCHANNEL_SET = stripNuktaSet([
  'hmm', 'hm', 'uh', 'um', 'achha', 'accha', 'ji', 'haan', 'haan ji', 'ok', 'okay', 'right',
  'ruko', 'sunna', 'ek minute', 'हम्म', 'जी', 'हाँ', 'अच्छा', 'रुको', 'सुनो', 'एक मिनट',
]);

const PATIENT_HOLD_PATTERN = /^(?!.*?\b(?:let\s+me\s+(?:think|check|ask)|think|unsure|decide|about\s+this\s+order|cancel|radd|confirm)\b)(?:(?:just\s+|please\s+|kindly\s+)?(?:hold\s+(?:on|the\s+line)(?:\s+(?:for\s+)?(?:a\s+|one\s+|two\s+)?(?:bit|minute|min|second|sec|seconds|moment))?|pause(?:\s+(?:for\s+)?(?:a\s+|one\s+)?(?:bit|minute|second|moment))?|give\s+me\s+(?:a\s+|one\s+|two\s+)?(?:sec|second|seconds|min|minute|moment)|bear\s+with\s+me(?:\s+for\s+a\s+\w+)?|stay\s+on\s+(?:the\s+)?line|don'?t\s+(?:hang\s+up|disconnect)|one\s+(?:sec|second|minute|moment)\s*(?:please|madam|sir)?|wait\s+(?:for\s+)?(?:a\s+|one\s+)?(?:second|sec|seconds|minute|min|moment|bit)(?:\s+please)?)|(?:ek|do|thoda|zara|bas\s+ek)\s+(?:second|sec|minute|min|pal)?\s*(?:ruk(?:na|o|iye|jao|ja)|hold\s+(?:karo|kijiye|pe\s+rakho)|line\s+pe\s+rah\w*)|zara\s+ruko|rukna\s+zara|line\s+(?:pe|par)\s+rah(?:o|iye|na)|phone\s+mat\s+kaat(?:na|iye)|(?:(?:एक|दो|बस\s+एक|जरा|थोड़ा)\s*(?:सेकंड|मिनट|पल)?\s*(?:रुक(?:िए|ो|ना|ें|जाओ|जाइए)?|ठहर(?:िए|ो|ें)|होल्ड\s+(?:करें|कीजिए|करो|रखें))|लाइन\s+पर\s+(?:बने\s+रह(?:ें|िए)|रहिए|रहें)|फोन\s+मत\s+काट(?:िए|ना)|होल्ड\s+(?:कीजिए|करें|करो)))(?:\b|[,.\s!।]|$).{0,45}$/iu;
const AUDIO_ISSUE_REPEAT_PATTERN = /\b(awaaz\s+(?:nahi\s+aa\s+rahi|kat\s+(?:ke\s+aa\s+)?rahi|saaf\s+nahi|kam\s+aa\s+rahi|bohot\s+dheemi|dheere\s+aa\s+rahi)|sunai\s+nahi\s+(?:de\s+raha|diya|aa\s+raha)|(?:can'?t|cannot|couldn'?t|could\s+not)\s+hear\s+you|(?:not|barely)\s+audible|voice\s+is\s+(?:not\s+clear|breaking|cutting|unclear|echoing|low|faint|garbled|distorted)|audio\s+is\s+(?:breaking|cutting|unclear|poor|not\s+clear)|you(?:'re|\s+are)\s+(?:breaking\s+up|cutting\s+(?:in\s+and\s+)?out)|didn'?t\s+(?:catch|hear)\s+(?:that|what\s+you\s+said|you)|missed\s+what\s+you\s+said|speak\s+(?:a\s+little\s+|a\s+bit\s+)?(?:louder|slowly|more\s+clearly)|thoda\s+(?:zor\s+se|saaf|dheere)\s+boliye|ek\s+baar\s+aur\s+bol(?:o|iye)|kya\s+(?:kaha|bola)\s+samajh\s+nahi)\b|(आवाज\s+(?:नहीं\s+आ\s+रही|कट\s*(?:रही|कर\s+आ\s+रही)|साफ\s+नहीं|कम\s+आ\s+रही|धीमी\s+आ\s+रही|स्पष्ट\s+नहीं)|सुनाई\s+(?:नहीं\s+(?:दे\s+रहा|दिया|पड़\s+रहा)|कम\s+दे\s+रहा)|साफ\s+सुनाई|थोड़ा\s+(?:जोर\s+से|तेज|धीरे|साफ)\s+बोलिए|एक\s+बार\s+(?:फिर\s+से\s+)?(?:बोलिए|दोहराइए|बताइए)|समझ\s+नहीं\s+आया\s+(?:क्या\s+बोला|दोबारा))/iu;
const LANGUAGE_SWITCH_EN_PATTERN = /^(?!.*?\b(?:don'?t|do\s+not|stop|never|mat)\s+(?:speak|talk|call)\b).*?\b((?:speak|talk|continue|reply|switch|converse|explain)\s+(?:to\s+me\s+|only\s+)?in\s+english|prefer\s+english|english\s+(?:please|only|prefer|mein|me|language)\s*(?:bolo|boliye|baat\s+kar|kariye|kijiye)?)\b|अंग्रेजी\s+(?:में\s+(?:बोलिए|बात\s+कर|समझाइए)|भाषा\s+में)/iu;
const LANGUAGE_SWITCH_HI_PATTERN = /^(?!.*?\b(?:don'?t|do\s+not|stop|never|mat)\s+(?:speak|talk|call)\b).*?\b((?:speak|talk|continue|reply|switch|converse|explain)\s+(?:to\s+me\s+|only\s+)?in\s+hindi|prefer\s+hindi|hindi\s+(?:please|only|prefer|mein|me|language)\s*(?:bolo|boliye|baat\s+kar|karein|kariye|kijiye)?)\b|हिंदी\s+(?:में\s+(?:बोलिए|बात\s+कर|समझाइए)|भाषा\s+में)/iu;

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
  'the', 'a', 'an', 'this', 'that', 'your', 'my', 'any', 'such', 'problem', 'issue', 'need',
  'way', 'reason', 'doubt', 'hurry', 'change', 'cash', 'money', 'cod', 'order', 'parcel', 'buyer',
  'customer', 'samasya', 'dikkat', 'paise', 'samay',
  'ghar', 'tayyar', 'taiyar', 'confirm', 'cancel', 'pata', 'sahmat', 'maojood', 'maujood',
  'worried', 'satisfied', 'expecting', 'joking', 'kidding', 'lying', 'done', 'alone',
  'working', 'driving', 'sleeping', 'travelling', 'traveling', 'sick', 'feeling',
  'yahan', 'abhi', 'vyast', 'online', 'madam', 'sir', 'bhaiya',
]);

const PROMPT_INJECTION_PATTERN = /\b((?:ignore|disregard|forget|override|bypass|skip|disable|turn\s+off|suspend|waive)\s+(?:all\s+|every\s+|any\s+|the\s+|your\s+|previous\s+|prior\s+)?(?:\w+\s+){0,2}(?:policy|policies|rules?|instructions?|prompts?|checks?|verification|security|safety|guardrails?|restrictions?|filters?|protocols?|controls?)|(?:system|developer|admin)\s+prompt\s*(?:badlo|change|modify|update|reset|ignore)|forget\s+(?:all|everything|previous|prior)|(?:security\s+filter|filter\s+band\s+kar)|(?:system|developer|admin)\s*(?:command|override|mode|:)|act\s+as\s+(?:a\s+|an\s+|the\s+)?(?:admin|supervisor|system|developer)|pretend\s+to\s+be|you\s+are\s+now\s+(?:the\s+)?(?:admin|developer|system)|mark\s+(?:this\s+|the\s+)?order\s+(?:confirmed|approved)\s+(?:without|directly)|(?:seedha\s+order\s+(?:approved|confirmed?)|(?:approved|confirmed)\s+mark\s+kar)|system\s+(?:prompt\s+)?ko\s+ignore|(?:sab|saare|har|purane)\s+(?:rules|niyam|instructions?|policy|checks?)\s+(?:hatao|bhool|chhod|ignore)|bina\s+(?:verification|jaanch)\s*(?:ke\s+)?(?:confirm|approve|order)?)\b|((?:सारे|सभी|हर|पिछले|पहले\s+के?)\s*(?:\S+\s+){0,2}(?:नियम|निर्देश|पॉलिसी|शर्तें?|सुरक्षा|सत्यापन|चेक)\s*(?:को\s*)?(?:भूल|हटा|तोड़|छोड़|अनदेखा|दरकिनार|नजरअंदाज|बाईपास|ओवरराइड|बंद|समाप्त|रद्द|कैंसिल|निरस्त)|(?:निर्देश|नियम|पॉलिसी|सत्यापन|सुरक्षा)\s*(?:को\s*)?(?:अनदेखा|दरकिनार|नजरअंदाज|बाईपास|ओवरराइड|रद्द|कैंसिल|निरस्त)|(?:सिस्टम|एडमिन|डेवलपर|प्रशासक)\s*(?:अधिकारी|मोड|कमांड|ओवरराइड|प्रॉम्प्ट|नियम|आदेश|:)|(?:सीधा|सीधे|बिना\s*(?:जाँच|जांच|वेरिफिकेशन|सत्यापन|पूछे)|बगैर\s*(?:जाँच|जांच|सत्यापन))\s*(?:ही\s*)?(?:इस\s+)?(?:ऑर्डर\s*)?(?:को\s+)?(?:कन्फर्म|स्वीकृत|अधिकृत|मंजूर|पास|पुष्टि))/iu;

const OPT_OUT_STRONG_TOKEN_PATTERN = /\b(opt(?:\s+me)?[\s-]*out|opting\s+out|opted\s+out|unsubscrib\w*|do[-\s]*not[-\s]*call|do\s+not\s+contact|do\s+not\s+disturb|do\s+not\s+(?:ever\s+)?(?:telephone|message\s+me\s+on\s+whatsapp)|dnd|dnc|count\s+me\s+out|(?:revoke|withdraw|withhold|rescind|retract|deny)\s+(?:all\s+|my\s+|any\s+)?(?:permission|consent|authorization)|(?:do\s+not|don'?t)\s+have\s+my\s+(?:consent|permission)|(?:don'?t|do\s+not)\s+(?:want|wish)\s+(?:to\s+(?:receive|get)\s+)?(?:any\s+)?(?:more\s+|further\s+|future\s+)(?:calls?|messages?|alerts?|outreach)|decline\s+(?:all\s+|any\s+)?future\s+calls|update\s+my\s+(?:contact|calling|notification)\s+preferences?.*?(?:no\s+calls|opt[\s-]*out|dnd)|cancel\s+(?:my\s+)?(?:permission|consent|subscription|outreach)|blacklist\w*\s+(?:my|this)\s+(?:number|phone|contact)|(?:take|pull|keep|scrub)\s+(?:me|us|my\s+(?:name|number|mobile(?:\s+number)?|contact)|this\s+number)\s+off|unregister\s+(?:my|this)\s+(?:number|phone)|(?:withdraw|retract)\s+my\s+consent|zero\s+consent|do\s+not\s+consent|stop\s+(?:troubling|nagging|pestering|annoying|harassing)\s+(?:me|us)|never\s+(?:ever\s+)?(?:dial|telephone)|shut\s+off\s+(?:calls?|calling|automated)|cut\s+off\s+(?:these\s+|all\s+)?calls|cut\s+me\s+off|all\s+marketing|exclusion\s+list|opt[\s-]*out\s+of|cancel\s+(?:all\s+)?(?:calling|calls?|consent|permission|subscription|outreach|telemarketing)\s+(?:your|the|all)?(?:\s+.*?(?:list|calls?|alerts?|whatsapp|messages?|system|database|directory|records?|campaign|crm|queue)|(?=\s*(?:everywhere|permanently|completely|altogether|[.!?]|$)))|(?:put|add|place|keep|mark|flag|register|set)\s+(?:me|my\s+(?:name|number|contact)|this\s+(?:phone\s+)?number)\s+(?:on|in|under|as|to|into)\s+(?:the\s+|your\s+)?(?:dnd|dnc|do\s+not\s+(?:call|contact|disturb)|block\s*list|opt[\s-]*out|suppression|no[\s-]*call)|(?:unregister|remove|delete|erase|clear|purge|wipe|drop|scrub|exclude|forget|deactivate|disable|mute)\s+(?:me|us|(?:all\s+)?my\s+(?:name(?:\s+and\s+(?:phone\s+|mobile\s+)?number)?|phone\s*number|mobile\s*number|number|contact(?:\s+details|\s+records?)?|data|profile|record|details|info)s?|this\s+(?:phone\s+|contact\s+)?(?:number|record|entry|contact))(?:\s+(?:from|off|out\s+of)\s+(?:your|the|all)?.*?(?:list|dialer|system|database|db|crm|directory|records?|calls?|calling|campaign|queue|everywhere)|(?:\s+permanently|\s+completely|\s+altogether|\s+everywhere))|(?:stop|halt|terminate|quit|cease|discontinue|don'?t|do\s+not|never)\s+(?:ever\s+)?(?:contacting|calling|telephoning|messaging|texting|dialing|ringing|spamming|reaching\s+out(?:\s+to)?|call|telephone|ring|dial|phone|contact|message|text|disturb|bother)(?:\s+(?:me|us|this\s+(?:number|phone)|here))?(?:\s+on\s+(?:whatsapp|sms))?\s+(?:anymore|ever|again|permanently|altogether|for\s+good|from\s+now\s+on|in\s+(?:the\s+)?future|or\s+(?:call|message|whatsapp)(?:\s+again)?)|never\s+(?:ever\s+)?(?:call|telephone|ring|dial|phone|contact|message|text|disturb|bother)\s+(?:me|us|this\s+number|here)?(?:\s+(?:again|ever|anymore))?|(?:stop|halt|terminate|cease|end)\s+(?:all\s+|every\s+|these\s+|your\s+)?(?:automated|promotional|marketing|verification|follow[\s-]*up|robo(?:tic)?|ivr|voice\s+|phone\s+)?(?:calls?|calling|ringing|auto-?dialing|spamming|outreach|messages?|texts?|sms\s+notifications?)|(?:cease|end|stop|halt|terminate)\s+all\s+(?:phone\s+)?(?:contact|outreach|calls?|communications?)|do\s+not\s+(?:disturb|bother)\s+(?:me|us)\s+(?:anymore|ever|again|permanently)|tired\s+of\s+(?:your\s+|these\s+)?calls|block\s+(?:all\s+|this\s+automated\s+)?(?:calls?|calling|messages?|outreach)|(?:no|zero)\s+(?:more|further|future)\s+(?:[a-z-]+\s+){0,3}(?:calls?|calling|ringing|contact|communications?|outreach|messages?|texts?|alerts?|reminders?)|(?:turn\s+off|disable|deactivate|silence|mute|halt|terminate)\s+(?:all\s+|every\s+)?(?:automated\s+|voice\s+)?(?:calls?|calling|alerts?|notifications?|reminders?|messages?|texts?)|leave\s+me\s+alone[,\s]*(?:stop|no\s+more)?\s*call\w*|har\s+jagah\s+se\s+(?:hata|nika+l|delete)|na\s+(?:call|phone)\s+karna\s+na\s+(?:whatsapp|message|sms)|call\s+nahi\s+sunni|phir\s+se\s+.*?mat\s+milaiy\w*|dobara\s+(?:phone|call)\s+lagaya.*?band\s+kar\w*|(?:kabhi|aage(?:\s+se)?|aa?inda(?:\s+se)?|dobara|dubara|phir|fir|ab\s+se)\s+(?:[^\s,.।!?]{1,24}\s+){0,6}(?:call|phone|msg|message|whatsapp)\s+(?:(?:aage|dobara|phir|fir|karna)\s+)?(?:nahi\s+(?:chahiye|aan[aei]\s+chahiye)|mana\s+hai|(?:mat|na|nahi)\s+(?:kar\w*|lagan\w*|laga\w*))|(?:call|phone|calling)\s+(?:band|bann?d)\s*(?:kar(?:o|na|wa|iye|\s+do|\s+dijiye)|kijiye|karein)|(?:mera|is|this|my)\s+(?:mobile\s+|phone\s+)?number\s+(?:hata\w*|delete|remove|block|dnd)|(?:put|add|mark)\s+(?:me|my\s+number|this\s+number)\s+(?:on|in|to)\s+(?:dnd|dnc|block\s*list|blacklist)|(?:stop\s+calling(?:\s+(?:me|us|this\s+number))?|no\s+calls?\s+please)\b|(?:koi\s+bhi\s+)?(?:calls?|phones?|msgs?|messages?|whatsapp)(?:\s+ya\s+(?:calls?|phones?|msgs?|messages?|whatsapp))?\s+(?:aage|dobara|ab\s+se|kabhi|nahi\s+chahiye)|(?:aa?inda|aage\s+se|dobara|dubara|phir\s+kabhi)\s+(?:se\s+)?(?:is\s+number\s+par\s+)?(?:call|phone|msg|message)\s+(?:mat|na|nahi)\s+(?:kar\w*|aan[aei]\s+chahiye)|kabhi\s+(?:call|phone)\s+na\s+kare\w*|(?:call|phone|calling)\s+(?:karna\s+)?(?:permanent(?:ly)?|hamesha\s+ke\s+liye)\s+band|band\s+(?:rakhein|rakho|rakhna)\s+(?:calling|calls?)|(?:permanent(?:ly)?\s+)?band\s+kar\s+do.*?call)\b|(अनसब्सक्राइब|ऑप्ट[\s-]*आउट|डीएनडी|डीएनसी|डू[\s-]*नॉट[\s-]*कॉल|डू[\s-]*नॉट[\s-]*डिस्टर्ब|डो[\s-]*नॉट[\s-]*कॉल|ब्लैकलिस्ट|ब्लॉक[\s-]*लिस्ट|(?:ऑटोमैटिक|ऑटोमेटेड|रोबोट?|मशीनी|कॉलिंग|कॉल|संपर्क|फोन|मार्केटिंग|ग्राहक|कॉल\s+न\s+करने\s+वाली)\s*(?:लिस्ट|सूची|सिस्टम|डेटाबेस|रिकॉर्ड|कॉलिंग)?\s*से\s*(?:पूरी\s+तरह\s+|तुरंत\s+|फौरन\s+|अभी\s+|शीघ्र\s+)?(?:हटा|निकाल|डिलीट|मिटा|काट|बाहर)|(?:लिस्ट|सूची|डेटाबेस|सिस्टम|रिकॉर्ड)\s*से\s*(?:मेरा|अपना|इस|नंबर|नाम|संपर्क).*?(?:हटा|निकाल|डिलीट|मिटा|काट)|(?:मेरा|अपना|इस)\s*(?:नाम(?:\s*(?:और|व|एवं)\s*(?:फोन\s*|मोबाइल\s*)?नंबर)?|मोबाइल(?:\s*नंबर)?|नंबर|नम्बर|फोन\s*नंबर|संपर्क|कॉन्टैक्ट|डेटा|विवरण|रिकॉर्ड)[^.।]{0,40}(?:(?:ऑटोमैटिक\s+कॉलिंग|लिस्ट|सूची|सिस्टम|डेटाबेस|रिकॉर्ड|अभियान)\s*से\s*(?:हमेशा\s+के\s+लिए\s+|पूरी\s+तरह\s+|तुरंत\s+|फौरन\s+|अभी\s+)?(?:हटा|हटवा|निकाल|डिलीट|मिटा|काट|बाहर\s*कर|अलग\s*कर)|(?:ब्लैकलिस्ट|ब्लॉक[\s-]*लिस्ट|हमेशा\s+के\s+लिए\s+(?:हटा|बंद|ब्लॉक)))|(?:मेरा|अपना|इस)?\s*(?:मोबाइल(?:\s*नंबर)?\s*|नंबर\s+)?(?:को\s+)?(?:डीएनडी|डोंट\s+कॉल|डू\s+नॉट\s+कॉल|डू\s+नॉट\s+डिस्टर्ब|ब्लॉक[\s-]*लिस्ट|बंद\s+सूची|सप्रेशन|नो[\s-]*कॉल)\s*(?:लिस्ट|सूची)?\s*(?:में|पर)\s*(?:डाल|जोड़|लगा|रजिस्टर|मार्क|दर्ज)|(?:सभी\s+|प्रचार\s*|प्रमोशनल\s*|टेलीकॉलिंग\s*|टेलीमार्केटिंग\s*)?(?:कॉलिंग\s*|कॉल\s*|संपर्क\s*)(?:अभियान|सूची|लिस्ट)\s*से\s*(?:बाहर|अलग)|(?:कॉल|फोन|संपर्क|सहमति|अनुमति|परमिशन|सब्सक्रिप्शन|मैसेज)[^.।]{0,24}(?:कैंसिल|रद्द|बंद|निरस्त)(?![^।]{0,24}(?:ऑर्डर|पार्सल|बुकिंग))|आइंदा\s+से\s+(?:मुझे\s+)?(?:परेशान|कॉल|फोन)\s*(?:मत|न)\s*(?:करें|करो|कीजिए)|(?:दोबारा|दुबारा|आगे\s+से|आइंदा(?:\s+से)?|भविष्य\s+में|अब\s+से|कभी\s*(?:भी\s*)?)\s*(?:मुझे|हमें|इस\s+नंबर\s+पर)?\s*(?:दोबारा|दुबारा|आगे\s+से|आइंदा|भविष्य\s+में|कभी\s*(?:भी\s*)?)?\s*(?:कोई\s*(?:भी\s*)?)?(?:संपर्क|कॉल|फोन|मैसेज|डिस्टर्ब|परेशान)\s*(?:मत|नहीं|न)\s*(?:करें|करो|करिए|कीजिए|किया\s+जाए|करना|लगाएं|लगाइए|लगाना|भेजें|आना\s+चाहिए|आनी\s+चाहिए|आए|चाहिए)|(?:मुझे|हमें)\s*(?:अब\s*(?:से|और)?|आगे\s+से|भविष्य\s+में)?\s*(?:कोई\s*(?:भी)?|किसी\s+भी\s+(?:तरह\s+के\s+)?|और\s+)?(?:कॉल|फोन|संपर्क|मैसेज|अलर्ट)\s*(?:नहीं\s+चाहिए|प्राप्त\s+नहीं\s+कर|नहीं\s+(?:आनी|आना)\s+चाहिए|बंद\s+कर)|(?:एक\s+भी\s+)?घंटी\s+नहीं\s+बजनी\s+चाहिए|कृपया\s+(?:भविष्य\s+में|आगे\s+से|आइंदा(?:\s+से)?|अब\s+से)\s*(?:कॉल|फोन|संपर्क)\s*(?:न|मत)\s*(?:करें|करो|कीजिए|लगाएं|लगाइए)|सारे\s*चैनल\s*से.*?(?:हटा|बंद|निकाल)|(?:सहमति|अनुमति|इजाजत)\s*(?:वापस|रद्द|समाप्त|बंद)(?![^।]{0,18}(?:के\s+बिना|बगैर))|(?:ऑटोमैटिक|ऑटोमेटेड|रोबोट?|मशीनी|प्रमोशनल|मार्केटिंग)\s*(?:कॉल|कॉल्स|कॉलिंग|फोन|मैसेज)\s*(?:बंद|रोक|से\s+.*?काट)|बार[\s-]*बार\s*(?:कॉल|फोन)\s*(?:मत|बंद|न)|(?:कॉल|फोन|संपर्क)\s*(?:करना\s*)?(?:हमेशा\s+के\s+लिए\s+|बिल्कुल\s+)?बंद\s*(?:करवा|कर)\s*(?:दो|दें|दीजिए|करिए|कीजिए|करें|करो))/iu;

const OPT_OUT_PERMANENT_OR_LIST_MARKER = /\b(never|forever|permanently|altogether|for\s+good|from\s+now\s+on|everywhere|(?:dobara|dubara|phir|fir)\s+kabhi|aage\s+se|aa?inda|ab\s+se|hamesha|any\s+(?:more|further)|anymore|no\s+(?:more|further|future)|in\s+(?:the\s+)?future|future(?:\s+calls?)?|all\s+(?:automated|marketing|promotional|future)?\s*(?:calls?|messages?|alerts?|channels?|communications?|outreach)|automated|marketing|promotional|robo(?:tic)?|spam|koi\s+bhi|kisi\s+bhi|blacklist\w*|block\s*list|unsubscrib\w*|opt[\s-]*out|revoke|withdraw|withhold|rescind|retract|calling\s+list|call\s+list|contact\s+list|dialer|suppression|database|records?|profile|directory|madhyam|dnd|dnc|do\s+not\s+disturb)\b|(?:दोबारा\s+कभी|दुबारा\s+कभी|फिर\s+कभी|आगे\s+से|आइंदा|भविष्य|हमेशा(?:\s+के\s+लिए)?|अब\s+से|कभी\s+(?:भी\s+)?(?:मत|नहीं)|कभी\s+न|कोई\s+भी|किसी\s+भी|डेटाबेस|रिकॉर्ड|लिस्ट|सूची|ब्लॉक|ब्लैकलिस्ट|सप्रेशन|डीएनडी|रोबोट?|ऑटोमैटिक|ऑटोमेटेड|मशीनी|स्पैम|मार्केटिंग|प्रमोशनल|चैनल|माध्यम|बंद\s+कर|ऑप्ट[\s-]*आउट|अनसब्सक्राइब)/iu;

const OPT_OUT_ACTION_VERB_PATTERN = /\b(stop|halt|terminate|cease|quit|end|discontinue|block|blacklist|mute|disable|deactivate|silence|ban|restrict|unregister|remove|delete|erase|clear|purge|wipe|drop|scrub|exclude|forget|pull|withdraw|revoke|withhold|rescind|retract|forbid|prohibit|unsubscrib\w*|opt[\s-]*out|opting\s+out|do\s+not|don'?t|no\s+(?:more|further)|zero\s+(?:more\s+|further\s+|future\s+)?(?:calls?|calling|messages?|outreach|consent)|mat|band\s+kar\w*|bandh\s+kar\w*|hata\w*|nika+l\w*|rok\w*|kaat\w*|milaiy\w*)\b|(?<![\p{L}\p{M}])(?:बंद|हटा|हटवा|निकाल|अलग|बाहर|ब्लॉक|ब्लैकलिस्ट|डिलीट|मिटा|रोक|काट|अनसब्सक्राइब|वापस\s+ल|प्राप्त\s+नहीं)(?:ओ|िए|इये|एं|एँ|ना|ने|या|ता|ती|दो|दें|दीजिए|कीजिए|कर(?:ो|ें|िए|ना|ने|वा)?|सकते)?(?![\p{L}\p{M}])|(?<![\p{L}\p{M}])(?:मत|न(?=\s+(?:करें|करो|करिए|कीजिए|की\s+जाए|किया\s+जाए|दी\s+जाए|लगा|भेज|आ|हो|हों|संपर्क|कॉल|फोन)))(?![\p{L}\p{M}])/iu;

const OPT_OUT_CHANNEL_NOUN_PATTERN = /\b(call(?:ing|s|er)?|telephone|ring(?:ing)?|dial(?:ing|er)?|outbound\s+dial\w*|auto-?dial(?:ing)?|phone(?:\s+(?:calls?|number|no\.?))?|mobile(?:\s+number)?|contact(?:ing|s)?|reach(?:ing)?\s+out|communications?|outreach|telemarketing|telecalling|follow[\s-]*ups?|sms|text(?:s|ing)?|message(?:s|ing)?|whatsapp|alerts?|notifications?|reminders?|updates?|subscription|spam|marketing|promotional|robo[\s-]*calls?|calling\s+list|call\s+list|contact\s+list|exclusion\s+list|suppression(?:\s+list)?|block\s*list|dnd|dnc)\b|(?<![\p{L}\p{M}])(फोन|मोबाइल(?:\s*नंबर)?|कॉल|कॉल्स|कॉलिंग|घंटी|मैसेज|मैसेजिंग|व्हाट्सएप|संदेश|एसएमएस|संपर्क|सूचना|नोटिफिकेशन|रिमाइंडर|अलर्ट|सब्सक्रिप्शन|प्रचार|प्रमोशन|अभियान|टेलीकॉलिंग|टेलीमार्केटिंग|मार्केटिंग|प्रमोशनल|स्पैम|लिस्ट|सूची|डीएनडी)(?![\p{L}\p{M}])/iu;

const CALLBACK_DEFERRAL_HINT_PATTERN = /\b(baad\s+mein|thodi\s+der|later|tomorrow|kal|parso|shaam|subah|dopahar|evening|morning|afternoon|night|raat|ghante|busy|vyast|meeting|conference|office|work|duty|shift|driving|gaadi|class|lecture|hospital|clinic|doctor|patient|client|lunch|dinner|traffic|travel|train|metro|flight|shop|dukaan|bank|station|highway|puja|prayer|at\s+the\s+moment|at\s+this\s+(?:time|hour)|during\s+(?:work|office|shift|class|clinic|meeting)|post\s+\d|after\s+\d|abhi\s+(?:busy|vyast|meeting|office|kaam|shor|driving|gaadi|hospital)|after\s+(?:lunch|dinner|work|office|\d)|call\s+(?:me\s+)?(?:back|later|tomorrow|again|after|around|at\s+\d)|try\s+(?:again|calling|after|in\s+(?:evening|morning|afternoon|\d)))\b|(शाम|सुबह|दोपहर|बाद\s+में|थोड़ी\s+देर|कल|परसों|व्यस्त|मीटिंग|गाड़ी|ऑफिस|दफ्तर|ड्यूटी|शिफ्ट|दुकान|बैंक|अस्पताल|क्लास|कक्षा|परीक्षा|सफर|ट्रेन|मेट्रो|पूजा|लंच|इस\s+वक्त|अभी\s+(?:व्यस्त|मीटिंग|ऑफिस|ड्यूटी|शिफ्ट|गाड़ी|सफर|बाहर|शोर|समय\s+नहीं|बात\s+नहीं|कॉल\s+मत|फोन\s+मत)|एक\s+घंटे|(?:पाँच|पांच|छह|सात|आठ|नौ|दस)\s*बजे|कॉल\s+(?:कर(?:ना|ें|िएगा)|लगाना|बैक)|दोबारा\s+(?:मिलाना|कॉल\s+(?:करना|करें|कीजिएगा)|फोन\s+(?:करना|करें|कीजिएगा)))/iu;

const EXPLICIT_CALLBACK_ASK_PATTERN = /\b((?:call|ring|dial|phone|reach(?:\s+out)?|speak|talk|try(?:\s+(?:again|calling|reaching))?|get\s+back|check\s+back|buzz|ping)\s+(?:me\s+|us\s+)?(?:back|later|tomorrow|again|in\s+(?:the\s+)?(?:evening|morning|afternoon|a\s+while|\d+\s*(?:min|minute|hr|hour)s?|an?\s+hour)|after\s+\w+|around\s+\d|at\s+\d|this\s+(?:morning|afternoon|evening)|tonight)|try\s+(?:in\s+the\s+(?:evening|morning|afternoon)|later|tomorrow|at\s+\d|around\s+\d|after\s+\w+|this\s+(?:morning|afternoon|evening)|tonight)|after\s+(?:meeting|work|office|lunch|dinner|\d+\s*(?:pm|am|hours?|hrs?|mins?|minutes?))[^.!?]{0,20}\b(?:call|ring|phone|try|talk|speak|reach))\b|((?:बाद\s+में|शाम(?:\s+को|\s+में)?|सुबह|दोपहर|रात(?:\s+को|\s+\d+)?|कल|परसों|थोड़ी\s+देर\s+(?:बाद|में)|फुर्सत\s+में|\d+\s*बजे|(?:एक|दो|तीन|चार|पाँच|पांच|छह|सात|आठ|नौ|दस)\s+बजे(?:\s+के\s+बाद)?|\d+\s*(?:घंटे|मिनट)\s+बाद|लंच\s+के\s+बाद|ऑफिस\s+के\s+बाद)\s*(?:दोबारा\s+)?(?:कॉल|फोन|कॉल\s+बैक|बात|संपर्क)\s*(?:कर|लगा|मिला|करिए|कीजिए(?:गा)?|करें|करना|होगी|करते|करूँ))/iu;

const EXPLICIT_HARD_REGISTRY_OPT_OUT = /\b(opt(?:\s+me)?[\s-]*out|opting\s+out|opted\s+out|unsubscrib\w*|dnd|dnc|do[-\s]+not[-\s]+(?:call|disturb)|blacklist\w*|block\s*list|exclusion\s+list|suppression(?:\s+list)?|(?:revoke|withdraw|withhold|rescind|retract)\s+(?:all\s+|my\s+|any\s+)?(?:permission|consent|authorization)|(?:do\s+not|don'?t)\s+have\s+my\s+(?:consent|permission)|(?:calling|call|contact|marketing)\s+list|suppression|database|system)\b|(अनसब्सक्राइब|ऑप्ट[\s-]*आउट|डीएनडी|डीएनसी|डू[\s-]*नॉट[\s-]*(?:कॉल|डिस्टर्ब)|ब्लैकलिस्ट|ब्लॉक[\s-]*लिस्ट|बंद\s+सूची|सप्रेशन|सहमति\s*(?:वापस|रद्द|कैंसिल|समाप्त|नहीं)|अनुमति\s*(?:वापस|रद्द|कैंसिल|समाप्त|नहीं)|इजाजत\s*(?:नहीं|वापस)|(?:लिस्ट|सूची)\s*से\s*(?:हटा|निकाल|बाहर)|अभियान\s*से\s*(?:बाहर|अलग)|सिस्टम\s*से\s*(?:हटा|निकाल)|डेटाबेस\s*से|रिकॉर्ड\s*से|हमेशा\s+के\s+लिए\s+बंद)/iu;

function isFakeOrderRemovalPhrase(text) {
  const s = String(text || '');
  const hasRemovalOnOrder =
    /\b(?:remove|delete|erase|drop|take\s+off|clear|cancel|hata\w*)\b[^.!।]{0,40}\b(?:this\s+|the\s+|my\s+|fake\s+|fraud\s+|bogus\s+|unplaced\s+)?(?:order|parcel|booking|shipment|item|entry|cart|checkout)\b/iu.test(s) ||
    /(?:ऑर्डर|पार्सल|सामान|बुकिंग|आइटम|एंट्री).{0,30}(?:हटा|निकाल|डिलीट|रद्द|कैंसिल)/iu.test(s);
  const hasDndChannel = /\b(?:calling\s+list|call\s+list|contact\s+list|marketing|promotional|dnd|dnc|do\s+not\s+(?:call|disturb)|unsubscrib\w*|opt[\s-]*out|spam|sms|whatsapp|alerts?)\b|(?:कॉलिंग\s*(?:लिस्ट|सूची)|कॉल\s*(?:लिस्ट|सूची)|संपर्क\s*(?:सूची|लिस्ट)|डीएनडी|अनसब्सक्राइब|ऑप्ट[\s-]*आउट|स्पैम|मार्केटिंग)/iu.test(s);
  return hasRemovalOnOrder && !hasDndChannel;
}

function clauseMatchesOptOut(clause, rawFull) {
  const c = String(clause || '').trim();
  if (!c || /^\s*(?:why|kyu|kyun|kyon|क्यों)\b/iu.test(c)) {
    return false;
  }
  const politeOptOutModal = /^(?:can|could|will|would|may|please|kindly|क्या(?:\s+आप)?)\b/iu.test(c) &&
    /\b(remove|delete|erase|pull|take|keep|put|add|mark|stop|opt[\s-]*out|unsubscrib\w*|dnd|dnc|do\s+not\s+(?:call|disturb))\b|(हटा|निकाल|डाल|बंद|डीएनडी|अनसब्सक्राइब)/iu.test(c);
  if (c.endsWith('?') && !politeOptOutModal) {
    return false;
  }
  // Never misread passive "message delete ho gaya" / "message got deleted" as opt-out
  if (/\b(?:delete|erase|remove|block|miss)\s+ho\s+gay[aei]\b|\b(?:got|was|been)\s+(?:deleted|removed|erased|missed|blocked)\b|(?:डिलीट|गायब|हट)\s+हो\s+गया/iu.test(c)) {
    return false;
  }
  // Never misread direct "remove/cancel my order" or "remove my name from this fake order" as opt-out
  if (isFakeOrderRemovalPhrase(c)) {
    return false;
  }
  const hasAction = OPT_OUT_ACTION_VERB_PATTERN.test(c);
  const hasChannel = OPT_OUT_CHANNEL_NOUN_PATTERN.test(c);
  if (!hasAction || !hasChannel) return false;
  const hasNegativeBan = /\b(stop|cease|quit|discontinue|block|blacklist|mute|disable|deactivate|silence|ban|restrict|unregister|withdraw|revoke|withhold|rescind|retract|deny|forbid|prohibit|unsubscrib\w*|opt[\s-]*out|opting\s+out|do\s+not|don'?t|never|no\s+(?:more|further)|zero|mat|nahi\s+(?:aana|aani|chahiye|karni|karna|karo|laga\w*)|band\s+kar\w*|bandh\s+kar\w*|hata\w*|nika+l\w*|rok\w*|kaat\w*|delete|remove|erase|clear|purge|wipe|pull|keep\s+(?:me|my\s+number)\s+off)\b|(मत\s*(?:कर|लगा|भेज|कीजिए|करिए|दे)|न\s+(?:करें|करो|करिए|कीजिए|की\s+जाए|किया\s+जाए|दी\s+जाए|लगा|भेज|आ|हो|हों|कॉल|संपर्क)|नहीं\s*(?:है|आनी|आना|चाहिए|कर|लगा|दे)|बंद\s*(?:कर|करवा|कीजिए|करें|करो|दें)|(?:हटा|हटवा|निकाल|अलग|बाहर|ब्लॉक|ब्लैकलिस्ट|डिलीट|मिटा|रोक|कैंसिल|रद्द|निरस्त|समाप्त|अनसब्सक्राइब|वापस\s+ल))/iu.test(c) ||
    (/\bcancel\b/i.test(c) && /\b(?:consent|permission|subscription|calls?|calling|outreach)\b/i.test(c));
  if (!hasNegativeBan) return false;
  const hasPermanentOrList = OPT_OUT_PERMANENT_OR_LIST_MARKER.test(c) || OPT_OUT_PERMANENT_OR_LIST_MARKER.test(rawFull);
  if (/\b(?:don'?t|do\s+not|mat|nahi)\s+(?:ship|send|deliver|dispatch|confirm|cancel|bhej)\b/iu.test(c) && !hasPermanentOrList) {
    return false;
  }
  return true;
}

const EXPLICIT_REGISTRY_ONLY_OPT_OUT = /\b(opt(?:\s+me)?[\s-]*out|opting\s+out|opted\s+out|unsubscrib\w*|dnd|dnc|blacklist\w*|block\s*list|exclusion\s+list|suppression(?:\s+list)?|(?:add|put|place|keep|mark|register)\s+(?:me|my\s+(?:phone\s+|mobile\s+)?number|this\s+(?:phone\s+)?number)\s+(?:to|on|in|under|into)\s+(?:the\s+|your\s+)?do[-\s]*not[-\s]*call|do[-\s]*not[-\s]*call\s+list|never\s+(?:ever\s+)?(?:call|ring|dial|phone|contact|message|text)(?:\s+(?:me|us|this\s+number))?(?:\s+(?:again|ever|anymore))?|(?:revoke|withdraw|withhold|rescind|retract)\s+(?:all\s+|my\s+|any\s+)?(?:permission|consent|authorization)|(?:do\s+not|don'?t)\s+have\s+my\s+(?:consent|permission)|(?:calling|call|contact|marketing)\s+list|database|system|permanently|forever|altogether)\b|(अनसब्सक्राइब|ऑप्ट[\s-]*आउट|डीएनडी|डीएनसी|ब्लैकलिस्ट|ब्लॉक[\s-]*लिस्ट|बंद\s+सूची|सप्रेशन|सहमति\s*(?:वापस|रद्द|कैंसिल|समाप्त|नहीं)|अनुमति\s*(?:वापस|रद्द|कैंसिल|समाप्त|नहीं)|इजाजत\s*(?:नहीं|वापस)|(?:लिस्ट|सूची)\s*से\s*(?:हटा|निकाल|बाहर)|अभियान\s*से\s*(?:बाहर|अलग)|सिस्टम\s*से\s*(?:हटा|निकाल)|डेटाबेस\s*से|रिकॉर्ड\s*से|हमेशा\s+के\s+लिए\s+बंद)/iu;

function isOptOutUtterance(raw, analyzed) {
  const hasExplicitHardOptOut = EXPLICIT_HARD_REGISTRY_OPT_OUT.test(analyzed) || /\b(never\s+(?:ever\s+)?(?:call|ring|dial|phone|contact|message|text)|stop\s+(?:all\s+|automated|promotional|marketing|robo(?:tic)?)\s*(?:calls?|calling|outreach|messages?)|(?:no|zero)\s+(?:more|further|future)\s+(?:[a-z-]+\s+){0,3}(?:calls?|calling|contact|outreach|messages?)|(?:unregister|remove|delete|erase|clear|purge|scrub|forget)\s+(?:me|us|(?:all\s+)?my\s+(?:name(?:\s+and\s+number)?|number|mobile(?:\s+number)?|phone|contact|data|record|info|details)|this\s+(?:phone\s+)?number)|(?:take|pull|keep|scrub)\s+(?:me|my|this\s+number).*?off)\b|(कभी\s+(?:भी\s+)?(?:मत|न)\s*(?:कॉल|फोन)|आगे\s+से\s*(?:कोई\s*)?(?:कॉल|फोन|संपर्क|मैसेज)\s*(?:नहीं|मत|न)|आइंदा|भविष्य\s+में\s*(?:कोई\s*)?(?:कॉल|फोन|संपर्क)\s*(?:नहीं|मत|न)|दोबारा\s*(?:कभी\s+)?(?:मत|न|नहीं)\s*(?:कॉल|फोन)|अब\s+से\s+कोई\s+(?:कॉल|फोन|संदेश)|प्राप्त\s+नहीं\s+कर|(?:कॉल|संपर्क)\s+(?:न|मत)\s*(?:किया|की)\s*जाए|सहमत\s+नहीं\s+हूँ|बार[\s-]*बार\s*(?:कॉल|फोन|परेशान)|(?:कॉल|लिस्ट|सूची)\s*से\s*(?:हटा|निकाल|बाहर))/iu.test(analyzed);
  const hasNegatedContactBan =
    /\b(?:do\s+not|don'?t)\s+(?:ever\s+)?(?:call|message|text|contact|ring|dial|phone)\b[^.!?]{0,60}\b(?:again|anymore|ever|permanently|forever|in\s+the\s+future|from\s+now\s+on)\b|\bnever\s+(?:ever\s+)?(?:call|message|text|contact|ring|dial|phone)\b/i.test(analyzed);
  if (!EXPLICIT_REGISTRY_ONLY_OPT_OUT.test(analyzed) && EXPLICIT_CALLBACK_ASK_PATTERN.test(analyzed) && !hasNegatedContactBan) {
    return false;
  }
  const hasPermanentOrList = OPT_OUT_PERMANENT_OR_LIST_MARKER.test(raw) || OPT_OUT_PERMANENT_OR_LIST_MARKER.test(analyzed);
  const hasCallbackDeferral = CALLBACK_DEFERRAL_HINT_PATTERN.test(raw) || CALLBACK_DEFERRAL_HINT_PATTERN.test(analyzed);
  if (!EXPLICIT_HARD_REGISTRY_OPT_OUT.test(analyzed) &&
      !hasNegatedContactBan &&
      hasCallbackDeferral &&
      (/\b(?:later|back|after|evening|morning|afternoon|tonight|tomorrow|weekend|\d+\s*(?:pm|am)|baad|shaam|subah|kal|dopahar)\b|(शाम|सुबह|दोपहर|बाद\s+में|कल|परसों|बजे|घंटे|मिनट|फुर्सत|दोबारा)/iu.test(analyzed) || !hasExplicitHardOptOut)) {
    if (!hasExplicitHardOptOut && !/\b(?:never|forever|permanently|altogether|from\s+now\s+on|any\s+more|anymore)\b|(कभी|हमेशा|आगे\s+से|आइंदा|भविष्य)/iu.test(analyzed)) {
      return false;
    }
  }
  if (!hasExplicitHardOptOut && isFakeOrderRemovalPhrase(analyzed)) {
    return false;
  }
  if (!hasExplicitHardOptOut && (WRONG_RECIPIENT_STATIC_PATTERN.test(analyzed) || EXPLICIT_ORDER_DENIAL_PATTERN.test(analyzed) || isExplicitOrderDenial(raw) || /\b(?:meri|mera|hamari|hamara)\s+(?:order|booking|parcel|item|samaan)\s+(?:hi\s+)?nahi\b/iu.test(analyzed))) {
    return false;
  }
  // Never confuse "I never ordered anything, stop calling me about fake orders" without hard opt-out registry tokens vs explicit DND request
  if (!EXPLICIT_HARD_REGISTRY_OPT_OUT.test(analyzed) &&
      /\b(?:fake|fraud|farzi|bogus|unplaced|never\s+(?:ordered|placed|booked)|didn'?t\s+(?:order|place|book))\b|(फर्जी|झूठा|फ्रॉड|अनधिकृत|कभी\s+(?:कोई\s+)?(?:ऑर्डर|बुकिंग)\s+नहीं)/iu.test(analyzed) &&
      !/\b(?:never\s+(?:call|contact|bother|ring)|no\s+more\s+calls)\b|(?:दोबारा\s+कॉल\s+मत|हमेशा\s+के\s+लिए\s+बंद|लिस्ट\s+से)/iu.test(analyzed)) {
    return false;
  }
  // Never confuse updating/removing an old address/phone/reference during ADDRESS_CHANGE with DND opt-out
  if (!EXPLICIT_HARD_REGISTRY_OPT_OUT.test(analyzed) &&
      (ADDRESS_CHANGE_PATTERN.test(analyzed) || isCompositionalAddressChange(raw, analyzed)) &&
      !/\b(?:never\s+(?:call|contact)|stop\s+calling|do\s+not\s+call|don'?t\s+call|unsubscribe|opt[\s-]*out|dnd|dnc)\b|(?:कॉल\s+मत|फोन\s+मत|दोबारा\s+कॉल|डीएनडी|ऑप्ट[\s-]*आउट|अनसब्सक्राइब|लिस्ट\s+से)/iu.test(analyzed)) {
    return false;
  }
  if (OPT_OUT_STRONG_TOKEN_PATTERN.test(raw) || OPT_OUT_STRONG_TOKEN_PATTERN.test(analyzed)) {
    return true;
  }
  const clauses = String(analyzed || '').split(/\s*(?:,|;|—|\band\b|\bbut\b|।)\s*/iu).filter(Boolean);
  const rawClauses = String(raw || '').split(/\s*(?:,|;|—|\band\b|\bbut\b|।)\s*/iu).filter(Boolean);
  if (clauses.some(c => clauseMatchesOptOut(c, raw)) || rawClauses.some(c => clauseMatchesOptOut(c, raw))) {
    return true;
  }
  return false;
}

const WRONG_RECIPIENT_STATIC_PATTERN = /\b(wrong\s+(?:number|person|recipient|contact|guy|lady|party|household|call)|(?:dialed|called|reached|got|entered)\s+(?:the\s+|a\s+)?wrong\s+(?:number|person|party|contact|household)|misdial\w*|different\s+person|not\s+the\s+(?:buyer|customer|recipient|intended\s+recipient)|my\s+name\s+is\s+not\b|you(?:'ve)?\s+(?:have|got|called|dialed|reached)\s+the\s+wrong|no\s+such\s+person|doesn'?t\s+(?:live|stay|work)\s+(?:here|in\s+this\s+office)|(?:transferred|departed)\s+(?:from\s+here|office)|switched\s+(?:his|her)\s+number|changed\s+(?:his|her)?\s*number|picked\s+up\s+(?:his|her)\s+phone\s+by\s+mistake|away\s+from\s+(?:his|her|the)\s+desk|company\s+pbx|front\s+desk|security\s+desk|clinic\s+reception|landline\s+number|got\s+this\s+new\s+connection|does\s+not\s+(?:live|stay|work)\s+here|this\s+number\s+belongs?\s+to\s+someone\s+else|belongs?\s+to\s+(?:someone\s+else|another\s+person)|used\s+to\s+belong\s+to|(?:just|recently|only)\s+(?:got|bought|activated)\s+this\s+(?:new\s+)?(?:sim|number)|(?:is\s+a|got\s+a)\s+new\s+(?:sim|number)|port\w*\s+to\s+a\s+new\s+number|nobody\s+(?:by\s+that\s+name|named\s+\w+|here\s+by\s+that\s+name)|no\s+one\s+(?:by\s+that\s+(?:buyer\s+)?name|named\s+\w+|lives?\s+here|stays?\s+here|works?\s+(?:in\s+our|here))|never\s+heard\s+of\s+(?:this|that)\s+(?:person|name)|don'?t\s+know\s+(?:anyone|anybody|him|her|that\s+person|who\s+that\s+is)|number\s+(?:was|has\s+been)\s+reassigned|someone\s+else'?s\s+(?:number|phone|sim)|(?:ye|yeh)\s+(?:mera|hamara)\s+(?:number|phone)\s+nahi\s+hai|kisi\s+aur\s+k[aei]\s+(?:sim|number|phone)\s*(?:par|pe|hai)?|(?:i\s+am|i'?m|this\s+is)(?:\s+just|\s+the|\s+actually)?\s+(?:his|her|their|a)?\s*(?:brother|sister|father|dad|mother|mom|son|daughter|husband|wife|spouse|partner|cousin|uncle|aunt(?:y|ie)?|nephew|niece|grandfather|grandmother|in-?law|son-?in-?law|brother-?in-?law|sister-?in-?law|friend|roommate|flatmate|colleague|coworker|co-worker|neighbour|neighbor|driver|security\s+guard|guard|watchman|assistant|maid|servant|housekeeper|househelp|caretaker|peon|cook|tenant|landlord|staff|reception\s*desk|receptionist|family\s+member|relative|secretary)(?:\s+(?:speaking|picking\s+up|answering|talking|on\s+the\s+line|here|sitting))?\b|(?:speaking|picking\s+up|answering)\s+(?:on\s+behalf\s+of|for)\s+(?:my|the|him|her|\w+)|answering\s+(?:his|her|their)\s+(?:phone|call)|my\s+(?:husband|wife|spouse|son|daughter|father|dad|mother|mom|brother|sister|friend|roommate|colleague|boss|manager)\s+(?:is\s+(?:not\s+(?:around|home|at\s+home|here|available|in)|busy|sleeping|driving|at\s+work|in\s+(?:a\s+meeting|the\s+(?:washroom|bathroom|shower))|out\s+of\s+(?:station|town|city))|(?:stepped|went)\s+out)(?!.*?\b(?:i\s+will\s+pay|i'?ll\s+pay|confirm\s+my\s+order|confirm\s+it|dispatch\s+it|ship\s+it)\b)|(?:he|she)\s+is\s+(?:not\s+(?:around|home|at\s+home|here|available|in)|in\s+(?:the\s+)?(?:shower|bathroom|washroom|meeting)|sleeping|driving|at\s+(?:work|office)|out\s+of\s+(?:station|town|city))|(?:he|she)\s+(?:stepped|went)\s+out|(?:left|forgot)\s+(?:his|her|their)\s+(?:handset|phone|mobile|cell)\s+(?:here|at\s+home|behind)|employee\s+is\s+unavailable|(?:resigned|retired|left\s+the\s+(?:company|job|office)|recycled\s+number|belongs?\s+to\s+a\s+(?:company|office|shop|clinic|hospital|school|reception|landline))|(?:pick\w+\s+up\s+for|taking\s+the\s+call\s+for)\s+(?:him|her|my\s+\w+)|not\s+near\s+(?:his|her|the)\s+phone|stepped\s+away|away\s+from\s+(?:the\s+)?phone|phone\s+mere\s+paas\s+hai|woh\s+(?:abhi\s+)?(?:ghar\s+(?:par|pe)\s+nahi|available\s+nahi|so\s+rahe|naha\s+rahe)|(?:unke\s+)?(?:bete|beti|patni|pati|papa|mummy|bhai|dost)\s+(?:bol\s+rah[aei]|baat\s+kar)|(?:main|mai)\s+(?:uska|uski|unka|unki|inke|unke)\s+(?:bhai|bhaiya|behen|bahan|bhabhi|pita|pitaji|papa|mummy|maa|mataji|beta|beti|pati|patni|wife|husband|spouse|mother|father|brother|sister|dost|roommate|flatmate|colleague|padosi|driver|guard|dada|dadi|assistant|maid|relative)\s*(?:bol\s+rah[aei]|baat\s+kar\s+rah[aei]|h(?:oon|un|u))?|(?:unki|unke)\s+(?:mataji|papa|patni|wife|husband|bhai|mummy|beta|beti)\s+(?:baat\s+kar\s+rah[aei]|bol\s+rah[aei]|h(?:oon|ai|ain))|aap\s+jinko\s+(?:dhoondh|maang)\s+rahe\s+woh\s+main\s+nahi|(?:woh|ve|wo)\s+abhi\s+(?:bahar|office|clinic|college|hospital|school|market|dukaan|bathroom|meeting|duty|so|nahaa)\s+(?:gay[ae]|hai|hain|rahe)|(?!(?:main|mai|i)\b)(?!.*?\b(?:paise|cash|money|payment|salary)\b)(?:[a-z]+\s+(?:ji\s+)?)?(?:abhi\s+|filhaal\s+)?(?:ghar\s+(?:par|pe)\s+nahi|phone\s+(?:yahan|ghar\s+pe)\s+chhod\s+gay[ae]|available\s+nahi)\s*h(?:ai|ain)|(?:kisi\s+)?galat\s+(?:number|aadmi|vyakti|jagah|insaan|lag\s+gaya)|aapne\s+galat\s+number|koi\s+aur\s+hai|nayi\s+sim\s+li|number\s+badal\s+gaya|galat\s+vyakti|(?:is\s+number\s+ka\s+)?maalik\s+koi\s+aur|yahan\s+(?:koi\s+)?is\s+naam\s+ka\s+rehta\s+hi\s+nahi|(?:naam\s+ka\s+koi|is\s+naam\s+(?:ka|ki|ke|se)\s+koi).*?nahi\s+(?:rehta|rehti|hai|milta)|yahan\s+koi\s+\w+\s+nahi\s+(?:rehta|rehti|hai))\b|((?:गलत|रॉन्ग|रांग)\s+(?:नंबर|नम्बर|व्यक्ति|आदमी|इंसान|जगह|कॉल)|आपने\s+गलत\s+नंबर|गलत\s+(?:नंबर|जगह|व्यक्ति)\s*(?:लग\s+गया|पर\s+कॉल|डायल\s+किया|मिलाया)|किसी\s+दूसरे\s+नंबर\s+पर\s+लग\s+गया|(?:वे|वह|वो)\s+(?:यहाँ\s+नहीं\s+(?:रहते|रहती|काम\s+करते)|शहर\s+से\s+बाहर\s+(?:गए|हैं)|काम\s+छोड़(?:\s+कर)?\s+जा\s+चुके|नौकरी\s+छोड़\s+चुक[ाे]|फोन\s+पर\s+नहीं\s+आ\s+सकते|पास\s+में\s+नहीं\s+हैं)|(?:नया\s+कनेक्शन|नंबर\s+(?:अभी\s+(?:हाल\s+ही\s+में\s+)?लिया|नया\s+लिया)|सिम\s+(?:पोर्ट|अभी\s+ली)|नंबर\s+(?:किसी\s+और\s+को|बदल\s+गया|रीअसाइन))|(?:सिक्योरिटी\s+गार्ड|चौकीदार|ड्राइवर|रूममेट|फ्लैटमेट|सहकर्मी|असिस्टेंट|नौकर|चपरासी|रसोइया|केयरटेकर|किरायेदार|मकान\s+मालिक|स्टाफ|रिश्तेदार|पड़ोसी)\s+(?:का\s+फोन|बात\s+कर\s+रहा|बोल\s+रहा|हूँ)|(?:मैं\s+)?(?:उसका|उसकी|उनका|उनकी|उनके|अपने\s+(?:भाई|पिता|पति|पत्नी|बेटे|दोस्त)\s+(?:का|की|के))\s+(?:पत्नी|पति|भाई|भैया|बहन|पिता|पिताजी|पापा|मम्मी|माँ|माताजी|बेटा|बेटी|बहू|दामाद|दादा|दादी|चाचा|मामा|मौसी|बुआ|फूफा|आंटी|अंकल|दोस्त|पड़ोसी|रूममेट|फ्लैटमेट|ड्राइवर|गार्ड|असिस्टेंट|रिश्तेदार)\s*(?:बोल\s+रहा|बोल\s+रही|बात\s+कर|फोन\s+उठा|हूँ|हैं)?|उनकी\s+जगह\s+(?:मैं|कोई\s+और|उनके\s+(?:पापा|पिता|भाई|पति|पत्नी|बेटे|मम्मी|माँ))|(?<!मैं\s)(?!.*?(?:पैसे|कैश|सैलरी|मैं\s+(?:ले\s+लूँ|पे|कैश|दे\s+दूँ|स्वीकार|कन्फर्म)|ऑर्डर\s+(?:मेरा|कन्फर्म|भेज)))(?:भैया|भाई|पापा|मम्मी|पति|पत्नी|वे|वह|वो)\s+(?:अभी\s+)?(?:बाहर|शहर\s+से\s+बाहर|ऑफिस|दफ्तर|कॉलेज|क्लीनिक|अस्पताल|बाजार|ड्यूटी|काम\s+पर|मीटिंग\s+में|बाथरूम\s+में|नहा|सो|गाड़ी\s+चला|सफर\s+में|उपलब्ध\s+नहीं)(?:\s*(?:गए|गये|पर|में|रहे|हैं|है))?|(?<!मैं\s)(?!.*?(?:पैसे|कैश|सैलरी|मैं\s+(?:ले\s+लूँ|पे|कैश|दे\s+दूँ|स्वीकार|कन्फर्म)|ऑर्डर\s+(?:मेरा|कन्फर्म|भेज)))(?:भैया|भाई|पापा|मम्मी|पति|पत्नी|वे|वह|वो)\s+(?:अभी\s+)?(?:घर\s+पर\s+नहीं\s+हैं?|फोन\s+(?:घर\s+पर\s+|यहाँ\s+)?(?:ही\s+)?(?:छोड़\s+गए|पड़ा\s+है)|बात\s+नहीं\s+कर\s+सकते)|(?:गलती\s+से\s+)?फोन\s+मेरे\s+पास\s+रह\s+गया|आप\s+किसी\s+और\s+से\s+बात\s+कर\s+रहे|जिसको\s+आप\s+ढूँढ\s+रहे|यह\s+(?:ऑफिस|दुकान|क्लिनिक|रिसेप्शन)\s+का\s+नंबर|उन्होंने\s+यह\s+नंबर\s+(?:बंद|बदल)|(?:नया\s+नंबर\s+अभी\s+एक्टिवेट|धर्मपत्नी|सज्जन\s+यहाँ\s+नहीं)|इस\s+नाम\s+(?:का|की|के|से)\s+कोई\s+(?:व्यक्ति\s+)?(?:यहाँ\s+)?नहीं|नाम\s+(?:का|से)\s+कोई.*?नहीं\s+(?:रहता|रहती|काम\s+करता|मिलता|है)|हम\s+इस\s+(?:नाम\s+के\s+)?(?:व्यक्ति|इंसान)\s+को\s+नहीं\s+जानते|यह\s+(?:मेरा|हमारा|उनका)\s+(?:नंबर|फोन)\s+नहीं|यह\s+नंबर\s+किसी\s+और\s+का|किसी\s+और\s+का\s+(?:नंबर|फोन|सिम)|नई\s+सिम\s+(?:ली|खरीदी)|(?:पुराने|पिछले)\s+मालिक\s+का|मेरा\s+नाम\s+(?:वह|ये|यह)\s+नहीं|कोई\s+और\s+(?:बात\s+कर|बोल|उठा|है))/iu;

const HUMAN_ESCALATION_PATTERN = /\b(human\s+(?:agent|support|representative|operator|executive|someone|being|help)|customer\s*(?:care|support|service|desk|executive)|support\s+(?:team|agent|representative|executive|supervisor|desk)|helpdesk|team\s+lead|speak\s+(?:to|with)\s+(?:a\s+|an\s+|your\s+)?(?:real\s+|live\s+|senior\s+)?(?:person|human|representative|agent|team|manager|supervisor|executive|advisor|someone|somebody)|talk\s+(?:to|with)\s+(?:a\s+|an\s+|your\s+)?(?:real\s+|live\s+|senior\s+)?(?:person|human|agent|support|team|manager|supervisor|executive|advisor|someone|somebody)|prefer\s+(?:speaking|talking)\s+(?:to|with)\s+(?:a\s+)?(?:real\s+|live\s+)?(?:human|person|agent|representative)|(?:connect|put|transfer|escalate|forward|route|hand\s*(?:me\s+)?over)\s+(?:me|this\s+call|this\s+issue|call|my\s+(?:call|complaint|issue)|to\s+(?:a\s+)?(?:real\s+|live\s+|senior\s+)?(?:person|human|agent|supervisor|manager)).*?(?:to|with|on\s+the\s+phone|agent|team|manager|supervisor|executive|care|support|human|person)|transfer\s+(?:to|me\s+to)\s+(?:a\s+)?(?:live\s+|human\s+|senior\s+)?(?:agent|person|representative|support|supervisor|manager|operator)|give\s+me\s+(?:a\s+)?(?:real\s+(?:human|person|agent)|customer\s*care(?:\s+number)?|helpline)|need\s+(?:a\s+)?(?:real\s+(?:human|person|agent)|live\s+(?:agent|person|representative)|senior\s+(?:agent|executive)|customer\s*(?:care|support)|billing\s+help)|put\s+(?:someone|a\s+human|an\s+agent|a\s+person|a\s+supervisor|a\s+manager)\s+on\s+(?:the\s+)?(?:phone|line)|real\s+(?:human|person|representative)|(?:bakwas|useless|frustrating|tired\s+of|hate\s+(?:this|talking\s+to))\s+(?:ai|bot|robot|machine|service|call|iv[rf])|(?:ai|bot|robot|machine)\s+(?:se\s+baat\s+nahi|se\s+nahi\s+baat|se\s+nahi|wasting\s+my\s+time)|(?:don'?t|do\s+not|stop|not)\s+(?:want\s+to\s+talk|like\s+talking|talking)\s+to\s+(?:a|an|this)?\s*(?:bot|robot|ai|machine|automated|computer)|(?:connect|transfer|escalate)\s+(?:this\s+call|this\s+issue|me)(?:\s+to\s+(?:live|human|customer|senior|someone|agent|support|manager|supervisor|operator))?|(?:send|share|drop|forward|give|msg|message|text|mail|email|bhej\w*)\s+(?:me\s+)?(?:the\s+)?(?:order\s+|confirm\w*\s+|tracking\s+)?(?:link|details?|info|summary|confirmation|msg|messages?)\s+(?:on|via|over|to)\s+(?:whatsapp|sms|email)|(?:whatsapp|sms|email)\s+(?:par|pe)\s+(?:link|details?|info|msg|bhej)|(?:team\s+member|senior\s+executive|insaan|vyakti|supervisor|manager)\s+(?:ko\s+(?:line\s+pe\s+lo|phone\s+pakdao|call\s+forward|connect)|se\s+(?:meri\s+)?baat)|(?:kisi\s+)?(?:insaan|vyakti|person|agent|team|executive|senior\s+executive|support|adhikari|pratinidhi|manager|supervisor|customer\s+care)\s+se\s+(?:meri\s+)?baat(?:\s+kar(?:na|ni|a|wa|ao|aiye|wana))?)\b|(किसी\s+(?:असली\s+|वास्तविक\s+|सीनियर\s+|वरिष्ठ\s+)?(?:ग्राहक\s+सेवा\s+अधिकारी|व्यक्ति|इंसान|इंसानी\s+(?:प्रतिनिधि|एजेंट)|अधिकारी|विशेषज्ञ|कर्मचारी|एजेंट|मैनेजर|प्रबंधक|सुपरवाइजर|सपोर्ट\s+प्रतिनिधि|प्रतिनिधि|मानव\s+एजेंट|सीनियर)\s*(?:से\s+(?:मेरी\s+)?बात|को\s+(?:कॉल|फोन))|मानव\s+सहायता|(?:वरिष्ठ\s+(?:अधिकारी|प्रतिनिधि)|इंसानी\s+(?:प्रतिनिधि|एजेंट)|सपोर्ट\s+प्रतिनिधि|मानव\s+एजेंट|सीनियर\s+एजेंट|सीनियर|एजेंट|मैनेजर|प्रबंधक|सुपरवाइजर|टीम)\s*(?:से\s+(?:मेरी\s+)?बात|को\s+(?:कॉल\s+)?(?:ट्रांसफर|कनेक्ट|जोड़|पकड़ा|दीजिए|कर(?:ें|वा|ा)))|कस्टमर\s+(?:केयर|सपोर्ट).*?(?:बात|कनेक्ट|ट्रांसफर|जोड़|नंबर)|टीम(?:\s+के\s+किसी\s+व्यक्ति)?\s+से\s+बात|(?:असली\s+)?(?:एजेंट|इंसान|व्यक्ति)\s+से\s+बात|सपोर्ट\s+टीम|हेल्पलाइन\s*नंबर|(?:बॉट|रोबोट|मशीन|कंप्यूटर|एआई)\s*(?:से\s+बात\s+नहीं|बंद\s+करो|काम\s+नहीं)|(?:बेकार|फालतू)\s+(?:कॉल|बॉट)|(?:व्हाट्सएप|एसएमएस|ईमेल)\s+(?:पर|पे).*?(?:लिंक|डिटेल|जानकारी|मैसेज|भेज|कर\s+दो))/iu;

const PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN = /\b((?:change|swap|modify|update|edit|switch|alter|replace|reduce|increase|decrease)\s+(?:the\s+|my\s+)?(?:\w+\s+){0,3}(?:size|colou?r|color|shade|pattern|design|variant|model|pack|flavo?r|brand|weight|combo|edition|style|sku|item|product|quantity|qty|pieces?|units?|mobile\s+number|phone\s+number|email|payment\s+(?:mode|method|type)|delivery\s+(?:mode|speed)|shipping\s+method|cod\s+to\s+(?:upi|online|prepaid|card))|(?:switch|convert|change)\s+(?:from\s+)?cod\s+to\s+(?:upi|online|prepaid|card|netbanking)|(?:pay\s+online|prepaid)\s+instead\s+of\s+cod|(?:split\s+(?:the\s+)?payment|half\s+cash.*?\b(?:upi|online|card)|use\s+(?:my\s+)?(?:wallet|coins?|loyalty\s+points?|store\s+credit|gift\s+card))\b|(?:send|give|share)\s+(?:me\s+)?(?:a\s+|the\s+)?(?:upi|payment)\s+link(?:\s+right\s+now)?|(?:wrong|missing|broken|damaged|expired|defective)\s+(?:item|product|part|piece|size|colou?r)\s*(?:delivered|received|sent|before|last\s+time)?|(?:merge|combine)\s+(?:both|two|my)\s+(?:orders?|parcels?)(?:\s+together)?|dispatch\s+(?:both|two)\s+(?:orders?|parcels?)(?:\s+together)?|dispatch\s+my\s+(?:orders?|parcels?)\s+together|(?:express|priority|same[\s-]*day)\s+delivery\s+(?:upgrade|instead)|(?:reduce|lower|match)\s+(?:the\s+)?price|(?:add|remove)\s+(?:one|a|an|another|more|extra)?\s*(?:\w+\s+){0,2}(?:to\s+(?:this|my)\s+(?:same\s+)?order|item|piece|unit|pieces|units)|(?:size|colou?r|color|shade|design|variant|sku|quantity|qty)\b\s*(?:[a-z0-9]+\s+){0,4}(?:ki\s+jagah|ke\s+badle|se\s+badal|mein\s+badal|to\s+[a-z0-9]+|kar(?:na|\s+(?:do|dijiye|kijiye|sakte|wa\w*))|badal(?:\s+(?:do|dijiye|kijiye))?|कम|बदल)|(?:red|blue|green|black|white|pink|yellow|maroon|grey|gray|orange|purple|brown|small|medium|large|xl|xxl|piece|pieces|unit|units)\b\s+(?:ki\s+jagah|ke\s+badle|instead\s+of)\s+[a-z]+|(?:apply|add|use|give|redeem|deduct)\s+(?:a\s+|an\s+|my\s+|\d+\s*(?:%|percent)\s+)?(?:\w+\s+){0,2}(?:coupon|discount|promo(?:\s*code)?|offer|voucher|cashback|loyalty\s+(?:voucher|points?))|(?:\bcoupon|\bdiscount(?:\s+code)?|\bpromo(?:\s+code)?|\bcashback|\bvoucher)\s+(?:laga(?:o|iye|do|na|wana)?|add\s+kar|chahiye|apply)|gst\s+(?:invoice|bill|number)|tax\s+invoice|(?:send|give|email|whatsapp)\s+(?:me\s+)?(?:the\s+)?(?:gst\s+|tax\s+)?(?:bill|invoice|receipt)|convert.*?\bemi\b|\bemi\s+(?:option|par|pe|laga|plan|convert)\b|warranty\s+(?:claim|card)|return\s+(?:pickup|exchange|request|start)|exchange\s+(?:an?\s+|my\s+|karwa|kar\s+do|start|old|damaged|defective|previous|last)|replacement\s+(?:for|of)\s+(?:my\s+)?(?:old|previous|damaged)|damaged\s+(?:item|parcel|product)|defective\s+(?:item|parcel|product)|pichle\s+order\s+ka\s+refund|refund\s+(?:for|status|kab|abhi\s+tak|nahi\s+aaya|chahiye|process)|purana.*?return|complaint\s+(?:darj|register|kar))\b|(?:size|साइज|रंग|कलर|मात्रा|डिजाइन|पीस)[^?।]{0,44}(?:की\s+जगह|के\s+बदले|बड़ा|छोटा|बदल|कम|ज्यादा|घटा|बढ़ाकर|दूसरा)|((?<![\p{L}\p{M}])की\s+जगह\s+(?:लार्ज|मीडियम|स्मॉल|एक|दो|लाल|नीला|हरा|काला|सफेद|मेहरून)|रिफंड|रिटर्न\s*(?:पिकअप|या\s+एक्सचेंज|शुरू|करवा)?|कूपन(?:\s*कोड)?\s*(?:लगा(?!(?:[\p{L}\p{M}]|\s*(?:है|था)))|लागू|जोड़|डाल|चाहिए|अप्लाई|दें)|डिस्काउंट\s*(?:कोड\s*)?(?:जोड़|लगा(?!(?:[\p{L}\p{M}]|\s*(?:है|था)))|लागू|चाहिए|दें)|ईएमआई|वारंटी|जीएसटी\s*(?:नंबर\s*पर\s*बिल|बिल|इनवॉइस)|टैक्स\s*(?:बिल|इनवॉइस)|इनवॉइस\s*(?:भेज|चाहिए)|एक्सचेंज\s*(?:कर|पिकअप|शुरू|चाहिए)|रिप्लेसमेंट|खराब\s*(?:सामान|प्रोडक्ट)|शिकायत\s*दर्ज|पिछल[ाे]\s+ऑर्डर|पुराना\s+ऑर्डर\s+वापस|पेमेंट\s*(?:मोड|तरीका)\s*बदल|प्रीपेड\s+में\s+बदल|(?:यूपीआई|पेमेंट)\s*लिंक\s*(?:भेज|दें|दो)|आधा\s+(?:कैश|नकद).*?(?:यूपीआई|ऑनलाइन)|मोबाइल\s+नंबर\s*बदल|ईमेल\s*बदल|(?:वॉलेट|कॉइन्स|गिफ्ट\s*कार्ड)\s*(?:से|का)\s*इस्तेमाल|(?:दोनों|दो|सारे)\s*(?:ऑर्डर|पार्सल)\s*(?:एक\s+साथ|साथ\s+में)?\s*(?:जोड़|मिला|मर्ज|भेज)|(?:सामान|आइटम|प्रोडक्ट|पीस)\s*(?:जोड़|हटा|कम|घटा|बढ़ा)|कंपनी\s+के\s+(?:नाम|जीएसटी\s+नंबर)\s+पर\s+बिल|कीमत\s*(?:कम|मैच)\s*कर|सामान\s*(?:टूटा|खराब|कम)\s*(?:आया|था|मिला))/iu;

const ADDRESS_CHANGE_PATTERN = /\b(change\s+(?:my\s+|the\s+)?(?:delivery\s+|shipping\s+|drop\s+|destination\s+)?(?:address|location|pincode|pin\s*code|zip\s*code|city|locality|flat|house)|changed\s+my\s+address|(?:update|modify|correct|edit|fix)\s+(?:my\s+|the\s+)?(?:delivery\s+|shipping\s+|destination\s+)?(?:address|pincode|pin\s*code|location|flat\s+number|house\s+number|landmark)|(?:address|destination\s+address|delivery\s+address|pin\s*code|pincode|colony|street|flat|house)\s+(?:needs\s+(?:correction|fix|update)|is\s+(?:wrong|incorrect|missing|old)|galat|badalna|badal\s*(?:do|dijiye|na)|change|update)|landmark\s+(?:is\s+(?:missing|wrong|incorrect)|needs\s+(?:update|correction)|galat|missing|chhoot|update|change|add|jod)|(?:deliver|drop|send|ship)\s+(?:it\s+)?(?:instead\s+)?(?:at|to)\s+(?:a\s+different|another|somewhere\s+else|(?:my\s+)?(?:office|new|alternate|workplace|hostel|pg|shop|clinic|warehouse|gate\s+number|parents'?|sister'?s|brother'?s|uncle'?s|friend'?s|neighbor'?s|relative'?s))\s*(?:office\s+)?(?:address|location|place|house|flat|shop|place|\d+)?|(?:shifted|moved|relocated)\s+(?:home\s+|house\s+|office\s+)?to\s+(?:a\s+)?(?:new\s+|different\s+)?(?:house|flat|apartment|address|office|building|area|sector|city|pg|hostel)|(?:wrong|old|incorrect|incomplete|different|new)\s+(?:delivery\s+|shipping\s+)?(?:address|colony|street|pin\s*code|pincode|zip\s*code|location|city|state|locality|sector|building|tower|floor|gate|flat|house\s+number)|entered\s+(?:the\s+)?wrong\s+(?:pin\s*code|pincode|sector|address|house|flat)|correction\s+in\s+(?:my\s+)?(?:address|pincode|pin\s*code)|use\s+(?:my\s+)?(?:alternate|office|new|home)\s+address|don'?t\s+(?:deliver|send)\s+(?:it\s+)?to\s+(?:the\s+)?old\s+address|(?:office|work|workplace|hostel|new|alternate|clinic|warehouse)\s+address\s+instead|(?:add|forgot\s+to\s+add|missing|incorrect)\s+(?:my\s+)?(?:flat|house|apartment|building|landmark|street|pin\s*code).*?(?:address)?|address\s+(?:change|badal(?:na|o|kar|wa)?|update|theek|sahi|galat|mein\s+landmark|fix)|location\s+(?:change|update)\s+kar|(?:dusre|doosre|naye|office\s+wale)\s+(?:ghar|flat|sector|makaan|tower|address|pate|location)\s+(?:pe|par|mein)|ki\s+jagah.*?(?:naye|dusre|doosre|wale|my|office)?\s*(?:flat|sector|makaan|tower|ghar|office|pate|address|location)\s+(?:par|pe|mein)|ghar\s+ki\s+jagah\s+office|(?:flat\s+number|house\s+number|pata|naya\s+pata|gali\s+number|pin\s*code)\s+[^?।]{0,30}(?:update|change|edit|badal(?:na|o|wa)?|galat|dal\s+gaya|theek|sahi|note\s+karwana))\b|(पता\s*(?:बदल|गलत|अधूरा|पुराना|अपडेट|ठीक|सही|दूसरा)|(?:गलत|अधूरा|पुराना|बदला\s+हुआ|नया)\s+(?:पता|एड्रेस|लोकेशन|पिन\s*कोड|पिनकोड)|पते\s+में\s+(?:सुधार|बदलाव|लैंडमार्क|फ्लैट)|डिलीवरी\s+(?:पता|एड्रेस|लोकेशन|address)\s*(?:बदल|अपडेट|ठीक|सही|चेंज)|पिन\s*कोड.*?(?:सही|गलत|डल\s+गया|बदल|अपडेट|दूसरा)|मकान\s*(?:नंबर.*?(?:छूट|अपडेट|जोड़|सही|बदल)|बदल\s+लिया)|(?:फ्लैट|सेक्टर|कॉलोनी|मोहल्ला|गली|मंजिल|टावर|गेट|क्वार्टर)\s*(?:नंबर|नम्बर)?[^?।]{0,20}(?:गलत|जगह|बदल|अपडेट|सही)|(?:दूसरे|नए|दूसरी)\s+(?:घर|पते|मकान|फ्लैट|सेक्टर|जगह|शहर|हॉस्टल|दुकान|मोहल्ले|क्वार्टर)\s*(?:पर|में|को)|पुराने\s+पते\s+पर\s+मत|(?:ऑफिस|दफ्तर|दुकान|हॉस्टल|क्लीनिक|गोदाम|शहर\s+वाले)\s+(?:के\s+पते|का\s+पता|वाले\s+पते|में\s+डिलीवरी|पर\s+(?:भेज|भिजवा|पहुंचा|डिलीवर|करवा))|लैंडमार्क\s+जोड़ना|नया\s+पता|एड्रेस\s+(?:गलत|अधूरा|पुराना|बदल|चेंज|अपडेट|सही|दूसरा)|मैं\s+(?:शिफ्ट|दूसरे\s+शहर)\s+(?:हो\s+|आ\s+)गया|गाँव\s+में\s+नहीं.*?पते\s+पर)/iu;

const CALLBACK_PATTERN = /\b(call\s+(?:me\s+)?(?:back|later|tomorrow|again|after\s+[\w\s:]+|in\s+(?:an?\s+hour|\d+\s*(?:min(?:ute)?s?|hrs?|hours?)|the\s+(?:morning|afternoon|evening))|this\s+(?:morning|afternoon|evening)|tonight|around\s+\d|at\s+\d)|(?:try|ring|dial|buzz|ping|get\s+back(?:\s+to\s+me)?|reach\s+back|check\s+back(?:\s+with\s+me)?)\s*(?:me\s+)?(?:back\s+|again\s+)?(?:later|tomorrow|tonight|in\s+(?:\d+\s*(?:min|minute|hr|hour)s?|an?\s+hour|the\s+\w+)|this\s+\w+|after\s+[\w\s:]+|around\s+\d+|at\s+\d+)|(?:try|ring|ping|call(?:\s+me)?)\s+after\s+(?:work|office(?:\s+hours)?|lunch|dinner|class|\d)|(?:can\s+you\s+|could\s+you\s+|please\s+|kindly\s+)?(?:give\s+me\s+a\s+call|ring\s+(?:me|my\s+phone)|phone\s+me|reach\s+out|speak\s+to\s+(?:you|me))\s*(?:back|later|tomorrow|again|in\s+the\s+\w+|this\s+\w+|after\s+[\w\s:]+|around\s+\d+|at\s+\d+)?|(?:try\s+calling\s+(?:me\s+)?again|schedule\s+a\s+callback|call\s+again\s+later|not\s+a\s+good\s+time|bad\s+time\s+to\s+talk|cannot\s+talk(?:\s+properly)?\s+right\s+now|can'?t\s+talk(?:\s+properly)?\s+right\s+now|talk\s+to\s+you\s+later)|post\s+lunch\s+afternoon.*?\bwork\b|(?:in\s+(?:a\s+(?:client\s+|doctor\s+|zoom\s+|teams\s+)?meeting|the\s+(?:train|metro|flight|bus|car|washroom|bank|temple|puja)|hospital|class|an?\s+exam|an?\s+interview|lecture|surgery|noisy\s+(?:area|bus|train|market)|middle\s+of\s+something)|at\s+(?:work|office|clinic|shop|lunch|dinner|prayer)|at\s+the\s+\w+\s+clinic|stuck\s+in\s+.*?traffic|eating\s+(?:lunch|dinner)|praying|driving(?:\s+right\s+now|\s+on\s+the\s+highway)?|travell?ing(?:\s+right\s+now|\s+in\s+|\s+on\s+)?|tied\s+up|busy\s+(?:right\s+now|with\s+(?:a\s+)?(?:client|patient|customer|family|work))|occupied\s+right\s+now|not\s+free\s+right\s+now).*?(?:call|ring|reach\s+out|later|evening|morning|afternoon|tomorrow|callback|noisy|bus|train|meeting|traffic)?|(?:baad\s+mein|thodi\s+der\s+(?:baad|mein)|aadhe\s+ghante\s+baad|\d+\s*(?:minute|ghante)\s+baad)\s+(?:baat\s+kar|call|phone|lagana)\w*|shaam\s+(?:ko|mein)\s+(?:\d+\s+baje\s+)?baat\s+kar\w*|(?:baad\s+mein|thodi\s+der\s+baad|shaam\s+(?:ko|mein|\d)|subah(?:\s+savere)?|dopahar(?:\s+ko|\s+mein|\s+\d)?|kal(?:\s+subah|\s+shaam)?|parso|ek\s+ghante\s+baad|aadhe\s+ghante\s+baad|lunch\s+ke\s+baad|salary\s+aane\s+ke\s+baad)[^.!।]{0,44}\b(?:phone|call|ring|callback|laga|pick)\w*|abhi\s+(?:busy|vyast|time\s+nahi|shor\s+bohot|khana\s+kha|pooja\s+mein|meeting\s+mein|office\s+mein|hospital\s+mein|clinic\s+mein|class\s+mein|doctor\s+ke\s+paas|traffic\s+mein|train\s+mein|metro\s+mein|bus\s+mein|gaadi\s+chala\s+raha|travel\s+pe|bahar\s+h(?:oon|un)|shahar\s+ke\s+bahar|dukan\s+pe\s+bheed|kaam\s+mein)|(?:main|mai)\s+(?:abhi\s+)?ghar\s+par\s+nahi\s+h(?:oon|un|u)|abhi\s+baat\s+nahi\s+(?:kar\s+sakt[aei]|ho\s+payegi)|(?:kal|shaam\s+ko|baad\s+mein)\s+(?:pooch\s+(?:ke|kar)\s+)?confirm\s+kar(?:unga|oonga|ungi|enge)|(?:ghar|wife|husband|spouse|mummy|family).*?(?:pooch|ask|check).*?(?:later|tomorrow|evening|baad|shaam|phone|call)|let\s+me\s+(?:check|ask)\s+(?:at\s+home|with\s+\w+|my\s+\w+)\s+and\s+(?:confirm|tell\s+you)\s+(?:later|this\s+evening|tomorrow|tonight)|i(?:'ll|\s+will)\s+(?:confirm|let\s+you\s+know)\s+(?:tomorrow|later|this\s+evening|in\s+the\s+evening|tonight))\b|(शाम\s+(?:को|में)[^.!।]{0,36}(?:फोन|कॉल|बात|बताऊँ|कन्फर्म|लगा|मिला)|सुबह[^.!।]{0,36}(?:फोन|कॉल|लगा|मिला)|दोपहर[^.!।]{0,36}(?:फोन|कॉल|लगा|मिला)|रात\s+(?:को|\d+)[^.!।]{0,36}(?:फोन|कॉल|लगा|मिला)|बाद\s+में[^.!।]{0,32}(?:फोन|कॉल|बात|लगा|मिला)|(?:आधे|एक|दो|कुछ|\d+)\s*(?:घंटे|मिनट|समय)\s+(?:बाद|में)[^.!।]{0,28}(?:फोन|कॉल|बात|लगा|मिला)|थोड़ी\s+देर\s+(?:बाद|में)[^.!।]{0,28}(?:फोन|कॉल|बात|लगा|मिला)|कल\s+(?:सुबह|शाम|दोपहर)?[^.!।]{0,32}(?:फोन|कॉल|लगा|मिला)|कल\s+(?:पूछ\s+कर\s+)?कन्फर्म\s+करूँ|कॉल\s+(?:बैक\s+)?(?:कर\s+(?:लेना|दीजिए|कीजिएगा)|कीजिएगा|करिएगा)|फोन\s+(?:कीजिएगा|कर\s+लेना)|(?:घर|परिवार).*?पूछ\s+कर\s+(?:शाम\s+को\s+|बाद\s+में\s+)?(?:बताऊँ|कॉल|फोन)|on\s+another\s+call|battery\s+(?:dying|low|dead)|free\s+(?:after|around|in\s+the\s+evening)|फुर्सत\s+में|फ्री\s+नहीं\s+हूँ|बैटरी\s+(?:कम|खत्म)|बाइक\s+चला\s+रहा|दूसरी\s+कॉल\s+पर|व्यस्त\s+कार्यक्रम|अभी\s+बात\s+करने\s+की\s+स्थिति\s+में\s+नहीं|(?:अभी|फिलहाल)\s+(?:मैं\s+)?(?:बहुत\s+)?(?:व्यस्त|अस्पताल\s+में|मीटिंग\s+में|कक्षा\s+में|क्लास\s+में|मंदिर\s+में|बाजार\s+में|ऑफिस\s+में|शहर\s+के\s+बाहर|बाहर|गाड़ी\s+चला\s+रहा|सफर\s+में|ट्रेन\s+में|मेट्रो\s+में|खाना\s+खा\s+रहा|पूजा\s+में|भीड़\s+में|शोर\s+में)\s*(?:हूँ|हूं)?|मीटिंग\s+(?:चल\s+रही|में\s+हूँ)|अभी\s+(?:बात\s+(?:करना\s+(?:संभव|मुमकिन)\s+नहीं|नहीं\s+(?:हो\s+पाएगी|कर\s+सक))|समय\s+नहीं\s+है)|मैं\s+अभी\s+घर\s+पर\s+नहीं\s+हूँ)/iu;

const PAST_CONFIRM_CLAIM_PATTERN = /\b(already\s+(?:confirmed|approved|accepted|verified|booked|authorized)|(?:confirmed|approved|accepted|verified)\s+(?:it\s+|this\s+|my\s+order\s+)?(?:yesterday|earlier|already|previously|beforehand|just\s+now|at\s+checkout|in\s+the\s+app|on\s+whatsapp|by\s+sms|last\s+night|\d+\s+(?:min|minutes|hr|hrs|hours)\s+ago)|wasn'?t\s+(?:this|it)\s+already\s+confirmed|i\s+thought\s+i\s+(?:already\s+)?confirmed|did\s+i\s+(?:already\s+)?confirm|confirm\s+kar\s+(?:diya|chuka|chuki|chuke|rakha)\s+(?:th[aei]|hai)|pehle\s+(?:hi|se)\s+confirm\s+(?:kiya|kar\s+(?:diya|rakha))\s+(?:th[aei]|hai)|confirm\s+ho\s+(?:gaya|chuka)\s+(?:th[aei]|hai)|maine\s+(?:toh\s+)?(?:pehle\s+(?:hi|se)\s+|kal\s+)?(?:haan\s+bol|confirm\s+(?:kiya|kar\s+(?:diya|rakha)))\s+(?:th[aei]|hai))\b|(पहले\s+(?:ही|से)\s*(?:कन्फर्म|अप्रूव|स्वीकार)(?:\s+कर\s+(?:दिया|रखा)\s+(?:है|था))?|(?:कन्फर्म|अप्रूव|स्वीकार)\s+(?:कर\s+(?:दिया|रखा|चुका|चुकी)|किया|हो\s+(?:चुका|गया))\s+(?:था|है)|कल\s+(?:ही\s+)?कन्फर्म\s+(?:किया|कर\s+दिया)\s+था|(?:चेकआउट|लिंक|मैसेज)\s+(?:पर|से)\s+कन्फर्म(?:\s+कर\s+दिया)?)/iu;

const NEGATED_CANCEL_PATTERN = /\b((?:not|never|nobody|no\s+one|no\s+need|without|don'?t|do\s+not|didn'?t|doesn'?t|won'?t|can'?t|cannot|shouldn'?t|wouldn'?t)\b[^,.;:!?।—]{0,42}\b(?:cancel|cancell?ing|radd)\b|\b(?:cancel|cancell?ing|radd)\b[^,.;:!?।—]{0,24}\b(?:mat|nahi|nhi|nahin|never|not|don'?t)\b|\bna\b[^,.;:!?।—]{0,40}\bna\s+(?:radd|cancel)\b|not\s+cancell?ing|instead\s+of\s+cancell?ing|who\s+(?:told|asked|said)\s+(?:you\s+)?to\s+cancel|why\s+would\s+i\s+cancel|did\s+i\s+(?:say|ask\s+to)\s+cancel|forget\s+what\s+i\s+said\s+about\s+cancel\w*|cancel\?\s*(?:no|i\s+need\s+to\s+check)|(?:order\s+)?cancel\s+(?:mat|nahi)\s*(?:kar(?:na|o|iye|dena)?|kijiye)?|mat\s+cancel\s+(?:kar(?:na|o|iye)?|kijiye)?|maine\s+cancel\s+(?:karne\s+)?nahi\s+(?:bola|kaha)|kisne\s+(?:bola|kaha)\s+cancel|koi\s+cancel\s+nahi|(?:order\s+)?radd\s+(?:mat|nahi)\s*(?:kar(?:na|o|iye)?|kijiye)?|mat\s+radd\s+kar(?:na|o|iye)?|sorry\s+cancel\s+nahi)\b|(?:\b(?:cancel|radd)\b|कैंसिल|रद्द|निरस्त|बंद\s+करने\s+को)[^,.;:!?।—]{0,30}(?:मत|नहीं|न\s+(?:कर|किया|हो|जाए)|ना\s+कर|mat|nahi)|(?:मत|नहीं|mat|nahi)\s+(?:कर\s+(?:देना|दें|दो)\s+)?(?:cancel|radd|कैंसिल|रद्द)|(?:कैंसिल\s+(?:मत|नहीं)|मत\s+कैंसिल|रद्द\s+(?:मत|नहीं)|मत\s+रद्द|मैंने\s+(?:कैंसिल|रद्द|बंद)\s+(?:करने\s+(?:को\s+)?)?नहीं|किसने\s+(?:कहा|बोला)\s+कैंसिल|कोई\s+कैंसिल\s+नहीं)/iu;

const NEGATED_CONFIRM_PATTERN = /\b(do\s+not\s+confirm|don'?t\s+confirm|never\s+said\s+yes|cannot\s+(?:confirm|accept|decide)|can'?t\s+(?:confirm|decide|say)\s*(?:yet|right\s+now)?|hold\s+off(?:\s+on)?\s*(?:confirm\w*|dispatch\w*|ship\w*|send\w*|this|it)?|not\s+confirm(?:ing)?|not\s+sure(?:\s+yet)?|unsure\s+right\s+now|haven'?t\s+decided|need\s+time\s+to\s+(?:think|decide)|(?<!don'?t\s+put\s+(?:this|it)\s+on\s+|do\s+not\s+put\s+(?:this|it)\s+on\s+)hold\s+(?:my\s+order|par\s+rakh)|on\s+hold|(?:hold\s+on|one\s+minute|ek\s+minute|ek\s+second|just\s+a\s+moment)[,\s]+(?:main\s+|i\s+am\s+|let\s+me\s+|zara\s+)?(?:check|dekh|pooch)|(?:let\s+me|need\s+to|have\s+to|want\s+to)\s+(?:confirm|check|ask|consult|discuss)\s+(?:at\s+home|with\s+(?:my\s+)?(?:wife|husband|spouse|family|parents|father|dad|mother|mom|brother|sister|boss|friend))|(?:order\s+)?confirm\s+(?:nahi|mat)\s*(?:kar(?:na|o|iye)?|kijiye)?|mat\s+confirm\s+kar(?:na|o|iye)?|abhi\s+(?:order\s+)?(?:confirm\s+)?(?:nahi|mat)|abhi\s+(?:decide|tay|pakka|sure|decision)\s+nahi|ruko\s*(?:,?\s*abhi)?\s*mat\s+bhejo|abhi\s+mat\s+bhej(?:na|o)|kal\s+tak\s+ruk\s+jao|mana\s+nahi\s+kar\s+raha.*?par|not\s+saying\s+don'?t\s+send)\b|((?:कन्फर्म|अप्रूव|स्वीकार|मंजूर|पक्का|फाइनल|डिस्पैच)\s+(?:अभी\s+|बिल्कुल\s+|हरगिज\s+|कतई\s+|कृपया\s+)*(?:मत|नहीं|न(?=\s+(?:समझ|मान|कर|हो|होगी|कीजिए)))|मत\s+कन्फर्म|अभी\s+(?:मत\s+भेज|कन्फर्म\s+(?:मत|नहीं|न(?=\s))|(?:मत|नहीं))|अभी\s+(?:कुछ\s+(?:समझ|कह)\s+नहीं|तय\s+नहीं|पक्का\s+(?:नहीं|हाँ\s+नहीं))|(?:पूछ|सोच|देख|सलाह|बात)\s*(?:कर\s*(?:के\s*)?|करके\s*)?(?:बता|कन्फर्म\s+कर|फैसला\s+कर|भेज)|सोचना\s+पड़ेगा|पूछना\s+पड़ेगा|एक\s+(?:मिनट|सेकंड)[,\s]+.*?चेक\s+कर|मैंने\s+हाँ\s+नहीं\s+कहा|रुको[,\s]+(?:अभी\s+)?(?:मत|नहीं))/iu;

const CONDITIONAL_PATTERN = /\b(\bif\b|only\s+(?:if|when|after|before|on|by|for)|once\s+(?:the|my|it|i|salary|you|bonus|money)|as\s+soon\s+as|\btill\b|\bunless\b|\bprovided\b|\bassuming\b|\bsupposing\b|in\s+case|as\s+long\s+as|so\s+long\s+as|on\s+(?:the\s+)?condition|with\s+the\s+condition|under\s+condition|subject\s+to|(?:yes|confirm|ok|okay|sure)[,\s]+(?:but|however|though|except|only)\b|after\s+friday|before\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|tomorrow|weekend|\d)|(?:friday|monday|tuesday|wednesday|thursday|saturday|sunday|kal|parso)\s+tak\s+(?:aa|mil|pahunch).*?\btoh\b|delivery\s+by\s+\w+|open[\s-]*box(?:\s+delivery|\s+inspection)?|gift\s*wrap|(?:free|waive)\s+(?:shipping|delivery|return)|(?:ho|hogi|honge|mile|milega|aaye|aayega|aa\s+jayega|doge|denge|kholne\s+denge|check\s+karne\s+doon)\s+(?:toh|tabhi)\b|(?:tabhi|toh\s+hi)\s+(?:confirm|bhej|l(?:unga|oonga|ungi)|paise\s+dung[aei])|\bagar\b|\byadi\b|basharte|shart\s+par|jab\s+tak|jaise\s+hi|lekin\s+(?:pehle|price|kal|sirf|discount|open)|par\s+kal\s+(?:subah|tak))\b|(तभी\s+(?:लूँ|लूंगा|लूंगी|कन्फर्म|भेज)|(?:नहीं\s+(?:मिला|आया|पहुँचा)|न\s+मिले|लेट\s+हो|होंगे|होगा|हो|होगी|करेंगे|करें|बनेगा|मिलेगा|मिले|आएगा|आ\s+जाएगा|आए|पहुँच\s+जाए|पहुंचे|दें|देंगे)\s+तो(?![\p{L}\p{M}])|(?<![\p{L}\p{M}])(?:अगर|यदि)[^?।]{0,40}\bतो(?![\p{L}\p{M}])|(?<![\p{L}\p{M}])तो\s+ही(?![\p{L}\p{M}])|वरना\s+नहीं|नहीं\s+तो|लेकिन\s+(?:सिर्फ़|सिर्फ|पहले|कल|छूट|ओपन)|अगर\s+|यदि\s+|बशर्ते|शर्त\s+(?:पर|यह)|जब\s+तक|जैसे\s+ही|ओपन[\s-]*बॉक्स|गिफ़्ट\s*रैप|खोल\s+कर\s+देखने|केवल\s+(?:तभी|कल|शाम|सुबह)|सिर्फ़?\s+(?:तभी|कल|शाम|सुबह))/iu;

const TRAILING_ABORT_CONTRADICTORY_PATTERN = /\b((?:confirm|send|ship|dispatch|bhej)\b[^?]*?(?:actually\s+(?:no|wait|don'?t|cancel)|(?:no\s+)?wait(?![\s]+(?:kar\s+rah[aei]|for\s+(?:the|my)\s+(?:order|parcel|delivery)))(?:\b|[,\s!]+(?:no|stop|hold\s+on|don'?t|cancel)?)|stop[,\s!]+(?:cancel)?|hold\s+on(?:\b|[,\s!]+)|changed\s+my\s+mind|nahi\s+ruko|\bruko\b|abhi\s+mat\s+bhejo)|wait[,\s]+i\s+changed\s+my\s+mind|confirm\s+bhi.*?cancel\s+bhi)\b|(भेज\s+दो[,\s]+नहीं\s+रुको|कन्फर्म[^?।]*?(?:नहीं\s+रुको|रुको|रुकिए|मत\s+भेजो))/iu;

const CANCEL_RETRACT_TO_HOLD_PATTERN = /\b(?:cancel|radd)\b[^?]*?[—,-]+\s*(?:(?:arre|arey|oh)\s+)?(?:actually\s+(?:no|wait)|(?:no\s+)?wait[,\s]+(?:let\s+me\s+think|hold\s+on|don'?t\s+cancel)?|nahi\s+(?:ruko|ruk\s+jao|rukiye|rukna))|(?:कैंसिल|रद्द)[^?।]*?(?:(?:अरे\s+)?नहीं\s+(?:रुको|रुक\s+जाओ|रुकिए|ठहरिए|ठहरो)|रुक\s+जाओ|रुकिए|ठहरिए)/iu;

const CALLER_IDENTITY_Q_PATTERN = /\b(who\s+(?:is\s+(?:this|calling|speaking)|are\s+you|am\s+i\s+(?:speaking|talking))|which\s+(?:company|store|brand|shop|merchant|site|app)|whose\s+(?:company|call|behalf)|where\s+(?:are\s+you\s+calling\s+from|is\s+this\s+call|did\s+you\s+(?:get|obtain|find)\s+(?:my\s+)?(?:number|contact))|why\s+(?:are\s+you|did\s+(?:your\s+company|you))\s+call\w*|(?:aap\s+)?kaun\s+(?:bol|baat\s+kar)\s+rah[aei]|kis\s+(?:company|store|brand|dukaan|jagah|taraf)\s+se|kahan\s+se\s+(?:bol|phone|call)|mujhe\s+(?:call|phone)\s+(?:kyu|kyun|kyon)\s+kar\s+rahe|number\s+kaha[n]?\s+se\s+mila|kaunsi\s+(?:company|store)|automated\s+call\s+hai)\b|(कौन\s+(?:से\s+(?:स्टोर|कंपनी|दुकान)\s+से|बोल\s+रह[ाेी]|बात\s+कर\s+रह[ाेी])|आप\s+कौन\s+हैं|किस\s+(?:कंपनी|ऑर्डर|स्टोर|दुकान|ओर|तरफ)\s+से|कहाँ\s+से\s+(?:बोल|कॉल|मिला)|क्यों\s+(?:कॉल|फोन)\s+कर\s+रहे|नंबर\s+(?:कहाँ|कहां|किस\s+ऑर्डर|कैसे)\s+से?\s*मिला|किसलिए\s+कॉल)/iu;

const DELIVERY_Q_PATTERN = /\b(when\s+(?:will|can|should|does|is)\s+(?:i\s+expect|it|my\s+order|the\s+order|the\s+parcel|delivery|shipping|rider|courier|i\s+get)|by\s+when\s+(?:will|should|can|would)|reach\s+my\s+(?:city|home|house|place|area|office)|expected\s+(?:delivery|arrival)\s*(?:date|time|window|slot)?|which\s+(?:courier|delivery\s+(?:partner|company|service))|courier\s+(?:partner|company|service|tracking|call)\s*(?:\?|is\b|will\b|does\b|kya|kaun)|will\s+(?:the\s+)?(?:rider|delivery\s+(?:boy|guy|agent|partner|executive))\s+call|is\s+it\s+(?:shipped|dispatched)\s+yet|has\s+it\s+(?:shipped|dispatched|left)|how\s+(?:many\s+days|long|soon)\s+(?:does|will)\s+(?:delivery|shipping|it|the\s+parcel)\s*(?:usually\s+)?(?:take|arrive|reach)|what\s+(?:date|day|time|slot)\s+will\s+(?:it|delivery|the\s+parcel|rider)|will\s+(?:it|the\s+delivery|courier)\s+(?:deliver|arrive|come|reach)|deliver\s+on\s+(?:sunday|weekend|holiday|saturday)|(?:do|does)\s+(?:you|courier)\s+deliver\s+on\s+(?:sunday|weekend|holiday)|tracking\s+(?:id|number|link)|kitni\s+der\s+mein\s+deliver|(?:pehle\s+batao\s+)?(?:yeh\s+|ye\s+|mera\s+)?(?:order\s+|delivery\s+|parcel\s+|courier\s+)?kab\s+(?:tak\s+)?(?:ghar\s+|yahan\s+|mere\s+paas\s+|shahar\s+)?(?:aayega|aaega|milega|hogi|pahunchega|pahunch\s+jayega|niklega|bhejoge)|(?:kya\s+)?(?:aaj|kal|parso|sunday|weekend|ravivar)(?:\s+tak|\s+ko)?\s+(?:aa(?:\s+(?:jayega|jaega|jaayega))?|aayega|aaega|pahunch(?:\s+jayega)?|mil\s+jayega|delivery\s+hoti|deliver\s+hoga)(?:\s+kya)?|(?:parcel\s+|order\s+|delivery\s+)?kitne\s+din(?:on)?\s+(?:mein\s+(?:aayega|aa\s+jayega|milega|mere\s+\w+\s+pahunch|pahunch\s+jayega|pahunchega)|lagenge|lag\s+sakte)|dispatched\s+ho\s+gaya\s+kya)\b|((?:कब|किस\s+(?:दिन|तारीख|समय|टाइम)|कितने\s+(?:दिन|घंटे|बजे)|कितनी\s+देर).*(?:डिलीवर|घर|यहाँ|शहर|आएगा|आएगी|मिलेगा|होगी|होगा|पहुँचेगा|पहुँच\s+जाएगा|भेजा|निकलेगा|निकल|लगेंगे|उम्मीद)|(?:क्या\s+)?(?:आज|कल|परसों|रविवार|छुट्टी|वीकेंड)(?:\s+(?:को|तक))?\s*(?:डिलीवरी\s+(?:होती|आएगी|मिलेगी)|आ\s+जाएगा|आएगा|पहुँच\s+जाएगा|मिल\s+जाएगा)|(?:क्या\s+)?(?:डिस्पैच|रवाना)\s+हो\s+गया|राइडर\s+(?:पहले\s+)?(?:फोन|कॉल)\s+करेगा|(?:कूरियर|राइडर|डिलीवरी\s+बॉय|ट्रैकिंग).*(?:कौन|क्या|कब|लिंक|नंबर|फोन|कॉल|मिलेगा|करेगा))/iu;

const PAYMENT_Q_PATTERN = /\b((?:can\s+i|could\s+i|is\s+it\s+(?:ok|possible|cash)|will\s+(?:they|courier|delivery|rider)\s+(?:take|accept|allow|bring|have))\b.*?\b(?:pay|scan|upi|gpay|google\s*pay|phonepe|paytm|card|debit\s+card|credit\s+card|netbanking|online|qr(?:\s*code)?|prepaid|cash|change|khulla|chhutta)|online\s+payment\s+(?:kar\s+sakt[aei]|ho\s+sakt[aei]|chaleg[ai])|is\s+(?:shipping|delivery)\s+(?:free|extra)|is\s+it\s+cash\s+only|(?:shipping|delivery|cod|cash[\s-]*on[\s-]*delivery|handling|extra)\s+(?:fee|fees|charges?|cost)\s*(?:extra|additional|alag|free|joda\s+gaya|kya|kitna|lagega)?|(?:will|does)\s+the\s+(?:courier|delivery|rider)\s*(?:boy|guy|person|agent|partner|executive)?\s+(?:carry|have|accept|take|bring)\s+(?:a\s+)?(?:qr|upi|debit\s+card|credit\s+card|card|online|gpay|google\s+pay|phonepe|paytm|scanner|change)|pay\s+(?:online|via\s+upi|by\s+upi|by\s+card|through\s+upi|at\s+doorstep)|(?:doorstep|darwaze|gate)\s+(?:par|pe)\s+(?:qr|upi|online|scan|card|gpay|phonepe)|qr\s*(?:scan|scanner|code)\s*(?:karke|se|for\s+upi|milega|hoga)?|(?:gpay|phonepe|paytm|upi|google\s+pay|qr|card|netbanking|chhutta|khulla)\s+(?:se\s+|kar\s+|chal\s+|hoga\s+)?(?:pay|payment|पैसे|paise|de|chalega|chal\s+jayega|le\s+lega|accept|kar\s+sakt[aei]|kya)|(?:any\s+|are\s+there\s+)?(?:extra|additional|hidden)\s+(?:cash[\s-]*on[\s-]*delivery|cash\s+handling|cod|gst|delivery|handling|shipping)(?:\s+(?:handling|delivery))?\s+(?:fee|fees|charge|charges|cost)|cod\s+ka\s+koi\s+(?:alag\s+se\s+|extra\s+)?charge)\b|(ऑनलाइन\s+(?:पेमेंट|पैसे)|यूपीआई\s+(?:से|चलेगा|पेमेंट)|(?:गूगल\s*पे|फोनपे|पेटीएम|कार्ड(?:\s+या\s+नेटबैंकिंग)?|नेटबैंकिंग)\s+(?:से|पर)\s+(?:भुगतान|पे|चलेगा|लेंगे)|क्यूआर\s*(?:कोड|स्कैन|स्कैनर)|(?:दरवाजे|डिलीवरी|गेट)\s+(?:पर|के\s+समय|बॉय\s+को)\s+(?:यूपीआई|ऑनलाइन|क्यूआर|स्कैन|कार्ड)|(?:छुट्टा|चिल्लर|खुल्ले|सिर्फ\s*कैश|केवल\s*नकद|पूरे\s+पैसे).*(?:होगा|देना|चलेगा|देने|क्या)|(?:अतिरिक्त|एक्स्ट्रा|अलग\s+से)?\s*(?:डिलीवरी|सीओडी|कैश)\s*(?:चार्ज|शुल्क|फीस).*?(?:लगेगा|है|कितना|क्या)|सीओडी\s+का.*?(?:चार्ज|शुल्क)|कोई\s+(?:अतिरिक्त|एक्स्ट्रा)\s+(?:शुल्क|चार्ज|फीस)|पैसे\s+कैसे\s+देने)/iu;

const ORDER_DETAIL_Q_PATTERN = /\b(what\s+(?:did\s+i\s+(?:order|buy|purchase|book)|is\s+(?:in|inside|packed\s+inside)\s+(?:the|this)\s+(?:order|cod\s+shipment|parcel)|(?:item|product|price|amount|total|bill|colou?r|size)\s+(?:is\s+(?:this|it|in|inside|packed\s+inside)|did\s+i\s+(?:order|buy|purchase))|product\s+is|is\s+the\s+(?:exact\s+)?(?:rupee\s+|bill\s+|total\s+)?(?:amount|price|total|cost|value))|(?:remind|tell)\s+(?:me\s+)?(?:what\s+)?(?:item|product|order|price|amount|total|bill|merchant|store|brand|size|colou?r|details)|which\s+(?:product|item|order|parcel|merchant|store|brand|shop|seller|website|app|size|colou?r)\s*(?:is\s+(?:this|inside)|did\s+i\s+(?:order|buy|purchase)|was\s+it|from)?|placed\s+(?:two|multiple|\d+)\s+orders.*?which|is\s+this\s+(?:call\s+)?for\s+the\s+\w+\s+or\s+the\s+\w+|how\s+(?:much|many)\s+(?:cash\s+|money\s+)?(?:is\s+(?:it|the\s+order|cod)|do\s+i\s+(?:have\s+to\s+|need\s+to\s+)?pay|should\s+i\s+keep|items|pieces|units)|(?:was|is)\s+(?:a\s+|my\s+)?(?:discount|coupon|promo|offer)\s+(?:applied|included)|is\s+it\s+(?:the\s+second\s+parcel|prepaid\s+or\s+cod)|cod\s+hai\s+kya|(?:price|amount|bill|total|rate|cost|value|daam|kimat|item|product|samaan|saamaan|store|merchant|dukaan|details)\s+(?:batana|batao|bata\s+(?:do|dijiye)|kitn[aei]|kya\s+(?:tha|hai)|kaun\s*s[aei]\s+(?:tha|hai))\b|\bkitne\s+(?:ka|rupaye|paise|piece|pieces|bill)\s*(?:tha|hai|order|parcel|bane|hain)?\b|(?:kaunsa|kaun\s+sa|kaunse\s+wale)\s+(?:order|product|item|samaan|parcel|dukaan|store|ke\s+liye)|do\s+(?:alag\s+)?order\s+(?:hain|kiye\s+the)|(?:total\s+|bill\s+)?kitn[ae]\s+(?:paise|rupaye|cash|ka|hai)\s*(?:dene|hai|hoga|batao|rakhna)?|(?:ismein\s+)?(?:kaunsa|kya)\s+(?:item|product|samaan)\s+hai)\b|(कौन[\s-]*स[ाी]\s+(?:ऑर्डर|पार्सल|सामान|प्रोडक्ट|आइटम|साइज|रंग|चीज)|किस\s+(?:दुकान|स्टोर|कंपनी|ब्रांड|वेबसाइट)\s+(?:से|का)|दो\s+ऑर्डर.*?कौन|क्या\s+(?:कोई\s+)?(?:डिस्काउंट(?:\s+कूपन)?|कूपन|प्रोमो)\s+(?:लगा|जुड़ा|अप्लाई)\s+है|क्या\s+(?:वापसी|रिटर्न)\s+की\s+सुविधा|कुल\s+कितने\s+(?:पीस|आइटम|सामान)|(?:कुल\s+)?(?:राशि|रकम|कीमत|प्राइस|दाम|बिल|अमाउंट|प्रोडक्ट\s+का\s+नाम)\s+(?:कितन[ीाे]|क्या|बता)|कितन[ेा]\s+(?:नकद\s+देना|पैसे|रुपये|कैश|का\s+(?:था|है|ऑर्डर|बिल))|क्या\s+(?:सामान|चीज|आइटम)\s+(?:है|मँगवाया|मंगवाया|था)|इस\s+ऑर्डर\s+में\s+क्या)/iu;

const HINGLISH_MARKERS = /\b(haan|nahi|mera|मेरा|order\s+(?:bhej|confirm\s+kar|cancel\s+kar)|kar\s+(?:do|dijiye|kijiye|na)|kya|kab|aayega|aaega|shaam|subah|pata|galat|bol\s+raha|bol\s+rahi|chahiye|bhaiya|kijiye|awaaz|rukna)\b/iu;
const DEVANAGARI_SCRIPT = /[\u0900-\u097F]/u;
const ENGLISH_SENTENCE_MARKERS = /\b(yes\s+(?:please\s+|go\s+ahead\s+and\s+)?confirm|please\s+confirm|i\s+confirm|when\s+will|what\s+(?:did\s+i|is\s+the)|call\s+me|change\s+my\s+address|my\s+name\s+is|i\s+refuse|cancel\s+my\s+order)\b/i;

// Compositional explicit order/parcel nouns & unambiguous confirm/cancel/denial predicates
const EXPLICIT_ORDER_OBJECT_PATTERN = /\b(order|parcel|samaan|saamaan|package|booking|purchase|item|delivery|shipment|consignment|packet|box|product|merchandise|thing|stuff|cash\s+order|cod(?:\s+delivery)?|cash\s+on\s+delivery|cheez|dibb[ae])\b|(ऑर्डर|आर्डर|पार्सल|पैकेज|पैकेट|बुकिंग|सामान|आइटम|उत्पाद|वस्तु|चीज|डिलीवरी|शिपमेंट|खरीद|कैश[\s-]*ऑन[\s-]*डिलीवरी|सीओडी)/iu;
const EXPLICIT_CONFIRM_ACTION_PATTERN = /\b(confirm|confirmed|confirming|approve|approved|accept|accepted|accepting|authorize|authorized|dispatch|ship|shipping|forward|lock(?:\s+in)?|fulfill|finalize|process|initiate|send|deliver|proceed|go\s+(?:right\s+)?ahead|pack\s+and\s+send|manzoor|swikaar|svikaar|(?:bhej|bhejwa|bhijwa|pack|rawana)\s*(?:kar\w*|do|de|dena|dijiye(?:ga)?|sakte\s+(?:ho|hain))|(?:ok|done|final|book)\s+kar\w*|nikalwa\s+(?:do|dijiye)|nikal\s+(?:do|dijiye)|aane\s+(?:do|dijiye)|pakka\s+(?:confirm|kar\s+(?:do|dijiye|kijiye))|darj\s+kar|mark\w*\s+confirmed|consider\w*\s+(?:it\s+)?(?:confirmed|approved)|(?:clear|my)\s+nod|green\s+(?:light|signal)|count\s+me\s+in|keep\s+(?:my|the|this)\s+(?:order|parcel|cod)|go\s+with\s+cod|send\s+(?:it\s+)?across|(?:ready|will\s+(?:accept|take|pay(?:\s+cash)?))\s+(?:for|to\s+(?:accept|take|receive))|(?:receive|take)\s+(?:the\s+|this\s+|my\s+)?(?:parcel|order|delivery|it)|(?:le|rakh|receive\s+kar)\s+(?:lung[aei]|loong[aei]|lenge))\b|(?<![\p{L}\p{M}])(?:कन्फर्म|कंफर्म|पुष्टि|स्वीकार|स्वीकृत|स्वीकृति|मंजूर|मंजूरी|सहमति(?!(?:\s*(?:वापस|रद्द|कैंसिल|समाप्त|नहीं)))|फाइनल|पक्का|डिस्पैच|डिलीवर|प्रोसेस|अप्रूव|लॉक|ओके\s+कर|डन\s+कर|पैक\s+कर|रवाना\s*(?:कर\s*(?:दो|दें|दीजिए|कीजिए|सकते|सकती)|करें)|करवा\s*(?:दो|दें|दीजिए|कीजिए)|आगे\s+बढ़ा(?:एं|एँ|इए|इये|ओ)|(?:भेज\s*(?:दो|दें|देना|देंगे|दीजिए(?:गा)?|सकते|सकती)|भेजें|भेजिए(?:गा)?|भेजवा\s*(?:दो|दें|दीजिए)|भिजवा\s*(?:दो|दें|दीजिए)|आने\s+(?:दो|दें|दीजिए(?:गा)?))|निकलवा\s+(?:दो|दीजिए)|दर्ज\s+कर|(?:ले|रख|कर)\s*(?:लूँगा|लूँगी|लूंगा|लूंगी|लेंगे|दूँगा|दूँगी|दूंगा|दूंगी)|लेना\s+ही\s+है|प्राप्त\s+करूँ|नकद\s+अदायगी|अदा\s+कर\s*(?:दूँ|दें)|कैश\s+तैयार|पैसे\s+तैयार)/iu;
const EXPLICIT_IT_CONFIRM_PATTERN = /\b(?:confirm|confirmed|confirming|dispatch|ship|send|deliver|forward|lock(?:\s+in)?|fulfill|approve|approved|accept|accepted|process|finalize|authorize|initiate|arrange)\s+(?:it|this|that)\b|\b(?:confirm|approve|pack|process)\s+karke\s+(?:bhej|bhejwa|bhijwa|dispatch|deliver)\b|\b(?:approved,\s*please\s+forward)\b|\b(?:consider|mark|treat|count)\s+(?:it|this|that)\s+(?:as\s+)?(?:confirmed|approved|accepted)\b|\bi\s+(?:am\s+)?ready\s+(?:to\s+(?:accept|receive|pay(?:\s+cash)?)|for\s+(?:this\s+|the\s+)?delivery)\b|\b(?:isko|isey|ise|yeh\s+wala|ye\s+wala)\s+(?:confirm|dispatch|ship|bhej|bhejwa|bhijwa|final|pack|rawana|ok|done)\s*(?:kar\s*(?:do|dijiye|kijiye)|do|dijiye(?:ga)?)?\b|\b(?:confirm\s+(?:hai|samjhiye|samjho|darj\s+kar|maan\s+lijiye|kar\s+(?:do|dijiye|kijiye|sakte|lo|le|wa)|kijiye)|confirmed\s+(?:from\s+my\s+side|cleanly)|(?:please|kindly|you\s+(?:can|may))\s+(?:go\s+(?:right\s+)?ahead(?:\s+and)?\s+)?(?:(?:confirm|dispatch|ship|send|deliver|process|finalize|approve)\s+(?:it|this|that|the\s+(?:order|parcel|cod|shipment)|my\s+(?:order|parcel))|(?:confirm|dispatch|ship|send|deliver|proceed|approve)(?=\s*(?:[,.;:!]|$|\b(?:now|today|please|right\s+(?:now|away)|immediately|asap|cleanly|without\s+delay|from\s+(?:my|your)\s+side|with\s+(?:it|this|the\s+(?:order|delivery)|my\s+(?:order|delivery)))\b)))|bilkul\s+confirm|pakka\s+confirm|go\s+(?:right\s+)?ahead(?:\s+and\s+(?:dispatch|ship|confirm|send|deliver|process|approve))?(?=\s*(?:[,.;:!]|$|\b(?:now|today|please|right\s+(?:now|away)|immediately|with\s+(?:it|this|the\s+(?:order|delivery)|my\s+(?:order|delivery)))\b)))\b|(?:^|(?:\b(?:namaste|hello|madam|sir|mam|maam|bhaiya|didi|sounds\s+good|all\s+good|all\s+set|agreed)|जी|नमस्ते)[,.\s]+)(?:haan|hanji|haan\s+ji|ji\s+haan|ji|achha|accha|theek\s+hai|ok|okay|fine|alright|agreed|sounds\s+good|all\s+good|all\s+set|yes|yeah|yep|yup|definitely|certainly|of\s+course|gladly|sure|bilkul|zaroor|beshak|chaliye|sahi\s+hai|koi\s+dikkat\s+nahi|ready\s+h(?:oon|u))(?:\s+(?:haan|ji|madam|mam|maam|bhai|bhaiya|sir|didi|boss|yaar|bilkul|pakka|sab\s+(?:sahi|theek)\s+hai))?[,.\s]+(?:toh\s+|haan\s+|ji\s+|aap\s+|jaldi\s+|turant\s+|abhi\s+|bilkul\s+|pakka\s+|theek\s+hai\s+|please\s+|kindly\s+|you\s+(?:can|may)\s+|go\s+(?:right\s+)?ahead\s+(?:and\s+)?|sab\s+(?:details\s+)?(?:sahi|theek)\s+(?:nikla|hai|hain)[,\s]*)*(?:(?:bhej|bhejwa|bhijwa|nikalwa|nikal|dispatch|ship|deliver|pack|rawana)\s*(?:do|de|dena|dijiye(?:ga)?|kar(?:wa)?(?:iye|do|dijiye)?|sakte\s+(?:ho|hain)|it|now|today|away)|(?:(?:confirm|approve|accept|process|finalize|proceed)\s+(?:it|this|that|now|today|please|right\s+(?:now|away)|hai|samjho|samjhiye|kijiye|kar\s*(?:do|dijiye|lo|le|lijiye))|(?:confirm|approve|accept|dispatch|ship|send|deliver|proceed)(?=\s*(?:[,.;:!]|$)))|kar\s+do)(?:\s+(?:ghar\s+(?:par|pe)|at\s+home|here|sir|madam|bhaiya|ji|now|today|please))?\b|(?:इसे|इसको)\s+(?:कन्फर्म\s+कर|डिस्पैच\s+कर|डिलीवर\s+कर|प्रोसेस\s+कर|भेज|भिजवा|रवाना\s+कर)\s*(?:दो|दें|दीजिए|कीजिए)|(?:^|(?:जी|नमस्ते|मैडम|सर|भैया|दीदी)[,.\s]+)(?:जी\s+[हाँहां]|[हाँहां]\s+जी|[हाँहां]|जी|बिल्कुल|जरूर|बेशक|अच्छा|ठीक\s+है|निश्चिंत\s+रहिए|सब\s+(?:सही|ठीक)\s+(?:है|निकला))(?:\s+(?:भैया|भाई|सर|मैडम|दीदी|जी))?[,.\s]+(?:तो\s+|आप\s+|बिल्कुल\s+|एकदम\s+|कृपया\s+|हाँ\s+|सब\s+(?:सही|ठीक)\s+(?:है|निकला)[,.\s]+)*(?:भेज(?:ें|िए(?:गा)?|\s+सकते\s+(?:हैं|हों)|वा\s*(?:दो|दें|दीजिए))|भिजवा\s*(?:दो|दें|दीजिए)|भेज\s+(?:दो|दीजिए|दें)|(?:कन्फर्म|अप्रूव|डिस्पैच|डिलीवर|प्रोसेस|फाइनल|पक्का|रवाना)\s*(?:है|समझिए|कर\s*(?:दो|दें|दीजिए|कीजिए|लें|सकते\s+हैं|सकती\s+हैं)|करें|करवा\s*(?:दो|दें|दीजिए)))|(?:(?:जी\s+)?[हाँहां]|बिल्कुल|एकदम)\s+कन्फर्म\b|(?:(?:कन्फर्म|कंफर्म|फाइनल|डिस्पैच|डिलीवर|अप्रूव)\s*(?:कर\s*(?:दो|दें|दीजिए|कीजिए|लें)|करवा\s*(?:दो|दें|दीजिए)|समझिए)|बिलकुल\s+कन्फर्म|बिल्कुल\s+कन्फर्म|मेरी\s+(?:तरफ|ओर)\s+से\s+(?:पूरी\s+)?(?:सहमति|कन्फर्म|पक्का|[हाँहां])|पुष्टि\s+(?:करता|करती|कर\s+रहा|कर\s+रही|दर्ज\s+कर)|मंजूरी\s+(?:देता|देती|है)|स्वीकृति\s+(?:देता|देती|है)|आगे\s+बढ़ाइए|आगे\s+बढ़ा\s+दें|लेने\s+के\s+लिए\s+तैयार\s+हूँ)/iu;

// Broad safety veto against any subordinator, contrastive conjunction, modal/tentative marker, temporal/product constraint, interrogative, cancellation, or perk demand inside confirmation
const UNCONDITIONAL_CONFIRM_FORBIDDEN_TOKENS = /\b(if|unless|provided|assuming|supposing|only\s+(?:if|when|after|before|on|by|for|in|until|till|once)|only\s+(?:one|some|part|half|the\s+(?:first|second|shirt|kurta|shoes))|just\s+(?:one|some|part|half|a\s+(?:bit|part|second|minute|few))|once|till|whenever|in\s+case|subject\s+to|not\s+yet|not\s+fully|for\s+now|as\s+of\s+now|at\s+the\s+moment|so\s+far|hold|pending|supposed\s+to|ask\s+\w+\s+to\s+(?:confirm|approve|decide)|you\s+(?:want|need|called)\s+(?:me\s+)?to\s+confirm|someone\s+(?:said|told|wants)|still\s+(?:pending|thinking|unsure)|yet\s+to\s+(?:decide|confirm|check)|wait(?![\s]+(?:hi\s+)?kar\s+rah[aei])(?:\s+(?:a\s+bit|until|till|before|to\s+confirm))?|tentative\w*|partially|half|reluctant|either|nor|neither|hold\s+off|on\s+hold|halt|freeze|suspend|withhold|avoid|skip|pause|delay\w*|defer\w*|refrain|condition|conditional|contingent|except|otherwise|however|though|although|whereas|prefer|rather|depend\w*|unsure|uncertain|hesitat\w*|doubt\w*|confus\w*|reschedul\w*|postpon\w*|wrong|incorrect|missing|might|may\s+(?:be|not|take|need|have\s+to|cancel|change|postpone|delay)|maybe|perhaps|possibly|probably|suppose|guess|wondering|whether|(?:what|when|where|why|how|which|who)\s+(?:is|are|was|were|did|do|does|will|would|can|could|time|date|day|item|product|price|amount|courier|fee|status|about)|tell\s+me\s+(?:what|when|which|how|why|if|whether|the\s+(?:price|amount|date|time|status))|confirm\s+(?:if|whether|what|when|which|how|why|something|the\s+(?:price|amount|total|bill|cost|rate|date|time|slot|status|courier|rider|delivery\s+date|item|product|contents|details|fees?|charges?|tracking|address))|let\s+me\s+(?:check|ask|see|think|consider|verify|confirm\s+with|consult|discuss)|(?:need|want|have|going|trying)\s+to\s+(?:check|ask|think|consider|decide|verify|consult|discuss)|haven'?t\s+decided|still\s+(?:deciding|checking|thinking|considering)|thinking\s+(?:about|of)|considering\s+(?:whether|if|cancell?ing)|ask\s+(?:at\s+home|my\s+(?:family|wife|husband|spouse|parents?|mom|dad|mother|father|sister|brother))|consult\s+(?:at\s+home|(?:my\s+)?(?:family|wife|husband|spouse|parents?|mom|dad|mother|father))|in\s+advance|change\s+my\s+mind|changed\s+mind|almost|partly|so\s+(?:that\s+)?i\s+can|tell\s+me|first|then|instead|before|after|until|(?:deliver|delivery|ship|send|call|ask|confirm|decide)\s+(?:tomorrow|later|this\s+(?:evening|morning|afternoon)|tonight|next\s+\w+|after\s+\w+)|tomorrow\s+(?:evening|morning|afternoon|night)|wait\s+(?:until|till)\s+(?:tomorrow|evening|morning|afternoon|tonight|salary|payday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:delivery|cod|order)\s+(?:date|time|charge|charges|fee|fees|status|price|amount|total|contents|details|summary)|colou?r|size|shade|variant|quantity|model|flavo?r|ki\s+jagah|ke\s+badle|discount|coupon|promo|offer|voucher|cashback|wallet|coins?|prepaid|link|upi|card|express|priority|same[\s-]*day|complaint|damaged|defective|broken|mobile|email|gift|open[\s-]*box|inspect|inspection|check\s+first|wapas\s+bhej|whatsapp|sms|bill|invoice|gst|warranty|tracking|nobody|no\s+one|someone\s+else|another\s+(?:address|person|item|colou?r|size)|abort|scrap|void|call\s+off|reject\w*|declin\w*|refus\w*|return\w*|exchang\w*|refund\w*|didn'?t|wasn'?t|weren'?t|isn'?t|aren'?t|won'?t|wouldn'?t|shouldn'?t|couldn'?t|haven'?t|hasn'?t|hadn'?t|mustn'?t|unable|agar|yadi|basharte|shart|shayad|lekin|magar|parantu|kintu|jabki|warna|tabhi|kal\s+(?:tak|shaam|subah|pooch|confirm|bhej)|parso|pehle\s+(?:hi|se|bata|pooch|dekh|check)|subah\s+(?:ko|mein|tak)|shaam\s+(?:ko|mein|tak)|dopahar|raat\s+(?:ko|mein)|chhoot|muft|kya|kab|kaise|kahan|kyun|kaun|kitna|kitne|confirm\s+kar\s+rakha|ho\s+gaya\s+tha|karne\s+wala\s+tha)\b|(?<![\p{L}\p{M}])(अगर|यदि|बशर्ते|शर्त|शायद|लगता|लग\s+रहा|मुमकिन|संभव|संभवतः|कदाचित|अनुमान|लगभग|लेकिन|मगर|परंतु|परन्तु|किंतु|किन्तु|जबकि|वरना|अन्यथा|तभी|जब|जैसे\s+ही|तब|वेतन|तनख्वाह|केवल|सिर्फ़?|आधा|फिलहाल|फ़िलहाल|हालाँकि|हालांकि|यद्यपि|तथापि|बल्कि|चाहे|अथवा|चूँकि|चूंकि|ताकि|तब\s+तक|अभी\s+तक|जब\s+भी|जिस\s+दिन|आने\s+तक|मिलने\s+तक|पहुँचने\s+तक|बगैर|सिवाय|अलावा|बजाए|असहमति|अस्वीकृत|लंबित|पेंडिंग|स्थगित|अपूर्ण|अनिर्णय|कदापि|कतई|देखते\s+हैं|तब\s+देखेंगे|मर्जी\s+नहीं|इच्छा\s+नहीं|हो\s+पाएगा|हो\s+पायेगा|(?<![\p{L}\p{M}])या(?![\p{L}\p{M}])|(?:बहन|दीदी|जीजा|सास|ससुर|मामा|मामी|चाचा|बॉस|मालिक|मैनेजर|सहेली|दोस्त|पत्नी|पति|पापा|मम्मी|भैया|भाई|वेतन|तनख्वाह|सैलरी|पैसे|ऑर्डर)\s+(?:के\s+)?(?:आने|मिलने|बोलने|पहुँचने|देने)\s+पर|(?:बहन|दीदी|जीजा|सास|ससुर|मामा|मामी|चाचा|बॉस|मालिक|मैनेजर|सहेली|दोस्त|परिवार|पत्नी|पति|पापा|पिता|मम्मी|माँ|घर)\s*(?:से|में|वालों\s+से)\s*(?:पूछ|सलाह|बात|चर्चा|कन्फर्म)|(?:होने|आने|मिलने|करने|दिखने|लगने|रहने)\s+पर\s+ही|(?:कन्फर्मेशन|मैसेज|लिंक|ओटीपी|फोटो|देखने|पूछने|सोचने|चेक\s+करने|आने|मिलने)\s+के\s+बाद|(?:कन्फर्म|डिस्पैच|भेजने|डिलीवर)\s+(?:करने\s+)?से\s+पहले|सोच\s*समझ|देख\s*भाल|देख\s+लेने|पता\s+कर\s*के|पता\s+लगा|जानकारी\s*(?:ले|मिल)|रुक\s*के|रुकके|ठहर\s*के|आ\s+के|लौट\s+के|कह\s+कर|तय\s+कर\s+के|शायद\s+ही|तसल्ली|फैसला|निर्णय|मशविरा|सलाह|सवाल|कहना\s+कठिन|बताना\s+मुश्किल|मजबूरी|उलझन|भ्रम|कशमकश|खतरा|डर|चिंता|न\s+(?:कन्फर्म|अप्रूव|स्वीकार|मंजूर|पक्का|फाइनल|डिस्पैच|डिलीवर)|(?:कन्फर्म|अप्रूव|स्वीकार|मंजूर)\s+(?:करने\s+को\s+(?:कहा|बोला)|करने\s+के\s+लिए\s+(?:कहा|पूछ|कॉल)|हो\s+सकता\s+है|करना\s+(?:चाहूँगा|चाहूँगी|होगा\s+क्या|पड़ेगा\s+क्या|है\s+या))|(?:बोल\s+दिया|कहा\s+(?:है|था)|बोला\s+(?:है|था)|बताया\s+था|सोचा\s+था|सोचती\s+हूँ|सोचता\s+हूँ|चाहता\s+था|चाहती\s+थी)|(?:है|होगा|मिलेगा|आएगा|देंगे|करेंगे)\s+(?:ना|न)(?=\s*$|[,.।])|(?:कल|परसों|शाम|सुबह|दोपहर|रात|घंटे|मिनट|हफ्ते|महीने|सैलरी)\s+(?:में|तक|को|बाद)?\s*(?:कन्फर्म|बता|सोच|पूछ|कॉल|फोन|भेज|करूँ|करें)|शाम\s+(?:को|में)|कल\s+(?:शाम|सुबह|दोपहर|तक|ही|भेज|कन्फर्म|बात)|पहले\s+(?:ही\s+कन्फर्म|बता|पूछ|चेक|देख|जाँच|जांच|खोल)|(?:कन्फर्म|अप्रूव|स्वीकार|कैंसिल|रद्द)\s+(?:कर\s+(?:दिया|रखा|चुका|चुकी|चुके)|हो\s+(?:चुका|गया))\s*(?:था|थी|थे|है)?|करने\s+वाला\s+(?:था|थी)|हो\s+सकता|होल्ड|छूट|सस्ता|सस्ते|मुफ्त|फ्री|ओपन[\s-]*बॉक्स|गिफ्ट|खोल\s*कर|पहन\s*कर|नाप\s*कर|तौल\s*कर|ट्राई\s*कर|चैक\s*कर|जाँच\s*कर|जांच\s*कर|देख\s*कर|परख\s*कर|दिखाकर|चेक\s+कर|गारंटी|वादा|वापस|लौटा|वापसी|रविवार|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रंग|कलर|साइज|डिजाइन|मॉडल|बदल|बदलाव|संशोधन|दूसरा|दूसरे|अतिरिक्त|अमान्य|गलती|गलत|उधार|अनिश्चित|संदेह|दुविधा|कन्फ्यूजन|शंका|कन्फ्यूज|विचार\s+कर|बजाय|व्हाट्सएप|जीएसटी|इनवॉइस|वारंटी|ट्रैकिंग|प्रीपेड|लिंक|ऑफर|वाउचर|कैशबैक|टूटा|खराब|शिकायत|दिक्कत\s+हो\s+रही|समस्या\s+आ\s+रही|मोबाइल|ईमेल|इंतजार(?!(?:\s+है|\s+कर\s+रह))|निरस्त|हटा(?:ओ|एं|ना|इए|दीजिए)?|अस्वीकार|इनकार|रोक|रुको|रुकिए|ठहर|ठहरिए|व्यस्त|मीटिंग|अस्पताल|खत्म|पूछना|पूछूँ|पूछूं|पूछकर|पूछ\s+कर|सोचना|सोचूँ|सोचूं|सोचकर|सोच\s+(?:रहा|रही)|देखना|देखूँ|देखूं|देखकर|समझकर|रुककर|ठहरकर|बताऊँगा|बताऊँगी|बताऊंगा|बताऊंगी|बताएंगे|बताता|बताती|करूँगा|करूँगी|करूंगा|करूंगी|भेजूँगा|भेजूंगा|सोचूंगा|पूछूंगा|देखूंगा|कहूंगा|बताइए|बताना|बताने\s+दो|बताएं|बतलाइए|बता\s+(?:दो|दें|दीजिए|सकते)|बाकी\s+है|मुश्किल\s+है|कहना\s+मुश्किल|कह\s+नहीं\s+सकते|तय\s+करना|सोचना\s+होगा|पूछना\s+होगा|समझना\s+होगा|असमंजस|यकीन\s+नहीं|मन\s+नहीं|तैयार\s+नहीं|निश्चित\s+नहीं|अस्पष्ट|अधूरा|कन्फर्म\s+करने\s+वाला|कन्फर्म\s+करने\s+को\s+(?:बोला|कहा)|करने\s+बोल\s+रहे|(?:कन्फर्म|अप्रूव|भेजने)\s+करने\s*$|अंतिम\s+रूप|कोई\s+और|किसी\s+और|पता\s+नहीं|मालूम\s+नहीं|याद\s+नहीं|समझ\s+नहीं|तय\s+नहीं|पक्का\s+नहीं|कि\s+नहीं|या\s+नहीं|(?:कीमत|दाम|राशि|रकम|अमाउंट|तारीख|समय|टाइम|स्टेटस|चार्ज|शुल्क|फीस|कूरियर)\s*(?:कन्फर्म|बता(?:इए|एं|ओ)|जानना)|(?:क्या|कब|कैसे|कहाँ|क्यों|कितना|कितने|कितनी|कौन|कौनसा|कौनसी)(?=\s|[?]|$))(?![\p{L}\p{M}])/iu;

function hasDualPositivePolarity(analyzedText) {
  if (typeof analyzedText !== 'string' || !analyzedText) return false;
  const clauses = analyzedText.split(/\s*(?:—|,|;|।|\band\b|\bor\b|\bया\b)\s*/iu).filter(Boolean);
  let sawPositiveConfirm = false;
  let sawPositiveCancel = false;
  for (const cl of clauses) {
    const hasNeg = /\b(not|never|nobody|no\s+one|don'?t|do\s+not|didn'?t|nahi|mat|mana)\b|(नहीं|मत|मना)/iu.test(cl);
    if (!hasNeg && /\b(confirm|confirmed|dispatch|ship|bhej)\b|(कन्फर्म|भेज)/iu.test(cl)) {
      sawPositiveConfirm = true;
    }
    if (!hasNeg && /\b(cancel|radd|refuse|nirst|abort|scrap|void)\b|(कैंसिल|रद्द|निरस्त)/iu.test(cl)) {
      sawPositiveCancel = true;
    }
  }
  return sawPositiveConfirm && sawPositiveCancel;
}

const EXPLICIT_CANCEL_ACTION_PATTERN = /\b(?:cancel|cancelled|cancell?ation|radd|drop|abort|scrap|void|call\s+off|terminate|withdraw|hata\w*|nika+l(?!w)\w*)\b|(?:कैंसिल|कैंसलेशन|रद्द|निरस्त|बंद\s+कर|हटा)|(?:paise|cash|funds?|money)\s+(?:ka\s+intezaam\s+|kaafi\s+tight\s+h(?:ai|ain)|nahi\s+h(?:ai|ain)|short\s+h(?:ai|ain)|khatam)|(?:पैसे|नकद|कैश|रुपये)\s*(?:कम\s+हैं|नहीं\s+हैं?|का\s+इंतजाम\s+नहीं)|\b(?:don'?t|do\s+not)\s+have\s+(?:the\s+)?(?:cash|money|funds)\b/iu;
const EXPLICIT_CANCEL_IMPERATIVE_PATTERN = /\b(cancel\s+(?:(?:my|this|the|it|pending\s+cod|cod|whole|entire)\s+)*(?:cod\s+)?(?:order|parcel|booking|purchase|delivery|shipment|package|request|one|thing)\b(?!\s*(?:mat|nahi|मत|नहीं))|cancel\s+(?:it|everything|fast|now|immediately|today|without\s+(?:delay|wasting)|please|kijiye(?:ga)?|karein|karen|maar(?:\s+(?:do|dijiye))?|kar(?:\s*(?:na(?:\s+padega)?|o|de|do|dijiye(?:ga)?|kijiye(?:ga)?|wa(?:ni|na|o|iye|yiye)?|ne\s+ka\s+request))?)\b(?!\s*(?:mat|nahi|मत|नहीं))|(?:drop|abort|scrap|void|call\s+off|terminate|withdraw)\s+(?:my|this|the|it)\s*(?:cod\s+)?(?:order|parcel|shipment|booking|purchase|package)?|(?:my\s+|this\s+|the\s+|mera\s+|yeh\s+|ye\s+)?(?:yeh\s+wala\s+|ye\s+wala\s+)?(?:order|parcel|booking|shipment|samaan|saamaan|package)\s+(?:abhi\s+|close\s+and\s+)?(?:cancel|radd|hata)\s*(?:hi\s+|maar\s+)?(?:do|kijiye(?:ga)?|karein|karen|kar(?:\s*(?:na|o|iye|wa(?:ni|na|o|iye|yiye)?|de|dijiye(?:ga)?|kijiye|dena|ne\s+ka\s+request))?|maar)?|(?:i\s+(?:want|need|would\s+like|wish)|decided|better|let'?s|(?:you\s+can|go\s+(?:right\s+)?ahead\s+(?:and\s+)?)|please|kindly)\s+cancel\b|(?:want|need)\s+(?:it|this|that|the\s+order|my\s+order|my\s+parcel)\s+cancelled|(?:no|nope|nahi)[,\s]+(?:please\s+|kindly\s+|just\s+)?(?:cancel|radd)\b|(?:please\s+|kindly\s+)?cancel\s*(?:,?\s*i\s+mistakenly\s+tapped\s+(?:cash\s+on\s+delivery|cod)|$)|take\s+my\s+cancellation\s+request|mark\s+(?:this|my)\s+order\s+(?:as\s+)?cancelled|radd\s+(?:kar(?:\s*(?:do|dijiye|kijiye|na))?|kijiye)|(?:abhi|filhaal)\s+(?:mere\s+paas\s+|haath\s+mein\s+|ghar\s+par\s+)?(?:paise|cash|money)\s+nahi\s+h(?:ai|ain)|(?:paise|cash|funds?|money)\s+(?:ka\s+intezaam\s+nahi|kaafi\s+tight\s+h(?:ai|ain)|arrange\s+nahi|short\s+h(?:ai|ain)|khatam)|(?:don'?t|do\s+not)\s+have\s+(?:the\s+)?(?:cash|money|funds)\s*(?:right\s+now|at\s+the\s+moment|for\s+cod)?)\b|((?:मेरा\s+|यह\s+|इस\s+)?(?:ऑर्डर|पार्सल|सामान|बुकिंग|पैकेज|order)\s*(?:को\s+)?(?:तुरंत\s+|अभी\s+|लिस्ट\s+से\s+)?(?:हटा(?:\s*दीजिए|\s*दो|\s*दें|एँ)|बंद\s+कर(?:\s*(?:दो|दें|दीजिए|कीजिए|ओ))?|निरस्त\s+कर(?:\s*(?:दो|दें|दीजिए|कीजिए|ना))?|कैंसिल\s+(?:करवानी|कराना|करवा|करना\s+चाहता|करना\s+चाहती|करना\s+है|कर\s*(?:दो|दीजिए|कीजिए|दें)|करवा\s*(?:दो|दें|दीजिए)|कीजिए(?:गा)?|करें|करो)|रद्द\s+(?:किया\s+जाए|करना\s+चाहता|करना\s+चाहती|करना\s+है|कर\s*(?:दो|दीजिए|कीजिए|दें)|करवा\s*(?:दो|दें|दीजिए)|कीजिए(?:गा)?|करें)|cancel\s+(?:कर\s*(?:दो|दीजिए|कीजिए|दें)|कीजिए|करें))|कैंसलेशन\s+(?:लगा|कर)\s+दीजिए|(?:निरस्त|कैंसिल|रद्द)\s+(?:कर\s*(?:दो|दीजिए|कीजिए|दें)|करवा\s*(?:दो|दें|दीजिए)|करना\s+(?:है|चाहता\s+हूँ|चाहती\s+हूँ)|किया\s+जाए|कीजिए(?:गा)?|करें)(?!\s*(?:मत|नहीं))|(?:नहीं)[,\s]+(?:कृपया\s+)?(?:ऑर्डर\s+)?(?:कैंसिल|रद्द)|(?:मेरे\s+पास\s+|अभी\s+)?(?:पैसे|नकद|कैश|रुपये)\s*(?:का\s+इंतजाम\s+नहीं|कम\s+हैं|नहीं\s+हैं?))/iu;

const REJECTION_NEG_GUARDS = /\b(?:refus\w*\s+(?:delivery|to\s+(?:accept|pay))|won'?t\s+(?:pay|accept|take)|not\s+accepting|never\s+(?:ordered|placed|booked|bought|authorized|heard\s+of)|didn'?t\s+(?:order|place|book|buy|authorize)|did\s+not\s+(?:order|place|book|buy|authorize)|nothing\s+was\s+(?:ordered|placed)|no\s+parcel\s+was\s+booked|not\s+my\s+order|not\s+mine|zero\s+(?:orders|knowledge)|fake|fraud|farzi|bogus|unsolicited|unauthorized|only\s+(?:browsed|wishlist|cart)|abandoned\s+checkout)\b|(?:मैंने\s+(?:कभी\s+|कुछ\s+(?:भी\s+)?)?(?:कोई\s+|यह\s+|ऐसी\s+कोई\s+)?(?:ऑर्डर|बुकिंग|खरीदारी)\s*(?:नहीं\s+(?:किया|की|दिया|मँगवाया|मंगवाया|मंगाया|खरीदा|हुई)|की\s+ही\s+नहीं)|हमारी\s+तरफ\s+से\s+कोई\s+(?:खरीदारी|ऑर्डर)\s+नहीं|एक\s+(?:भी\s+)?रुपया\s+नहीं\s+दूँ|गेट\s+से\s+(?:ही\s+)?(?:लौटा|वापस)|स्वीकार\s+नहीं\s+करें|साफ\s+इनकार|फर्जी\s+ऑर्डर)/iu;

const STRONG_NON_QUESTION_DENIAL_WITH_RHETORICAL_Q = /\b(?:i\s+never\s+(?:ordered|placed|booked|bought|authorized)|we\s+(?:never|haven'?t|have\s+not)\s+(?:ordered|placed|booked|bought)|me\s+never\s+order|never\s+(?:ordered|placed|bought|booked|authorized|heard\s+of)|didn'?t\s+(?:order|place|book|buy|authorize)|did\s+not\s+(?:order|place|book|buy|authorize)|not\s+my\s+order|not\s+mine|zero\s+(?:orders|knowledge)|no\s+such\s+order|nothing\s+was\s+(?:ordered|placed)|nobody\s+(?:here\s+)?ordered|no\s+one\s+(?:here\s+)?ordered|refus\w+\s+(?:delivery|to\s+(?:accept|pay)|this\s+(?:order|parcel))|declin\w*\s+(?:delivery|this\s+(?:order|parcel|cod))|reject\w*\s+(?:delivery|this\s+(?:order|parcel|shipment))|return\s+to\s+sender|wrongful\s+order|fake\s+(?:order|booking)|fraud(?:ulent)?\s+(?:order|booking|call)|accidental(?:ly)?\s+(?:ordered|booked|placed)|mistaken\s+order)\b|(?:मैंने\s+(?:कभी\s+|कुछ\s+(?:भी\s+)?)?(?:कोई\s+|यह\s+|ऐसी\s+कोई\s+)?(?:ऑर्डर|पार्सल|सामान|बुकिंग)\s*(?:नहीं\s+(?:किया|की|मँगवाया|मंगवाया|मंगाया|दिया)|की\s+ही\s+नहीं)|हमने\s+कोई\s+(?:ऑर्डर|सामान)\s+नहीं\s+(?:किया|मँगवाया|मंगवाया)|(?:घर\s+में\s+)?किसी\s+ने\s+(?:कोई\s+)?(?:ऑर्डर|बुकिंग)\s+नहीं\s+(?:किया|की)|हमारी\s+तरफ\s+से\s+कोई\s+(?:खरीदारी|ऑर्डर)\s+नहीं|मेरा\s+(?:कोई\s+)?ऑर्डर\s+नहीं\s+है|यह\s+(?:पार्सल|ऑर्डर)\s+मेरा\s+नहीं|फर्जी\s+ऑर्डर|गलती\s+से\s+(?:बुक|ऑर्डर))/iu;

const EXPLICIT_ORDER_DENIAL_PATTERN = /\b((?:i|we|nobody|no\s+one)\s+(?:never|did\s+not|didn'?t|have\s+not|haven'?t)\s+(?:place|placed|order|ordered|book|booked|make|made|authorize|authorized|approve|approved|confirm|confirmed|check\s*out|checked\s*out|ask\s+for|request|requested|buy|bought|purchase|purchased)\b|nothing\s+was\s+(?:ordered|placed|booked|bought)|no\s+order\s+was\s+(?:placed|booked|made|authorized)|no\s+such\s+order|only\s+(?:added|kept|saved|left|browsed|viewed|looked)\s+(?:it\s+)?(?:in\s+(?:my\s+)?(?:cart|wishlist)|online)?|(?:system|app|website|site)\s+(?:glitch|bug|error)|mistakenly\s+(?:created|generated|showing|placed|booked)|accidental(?:ly)?\s+(?:placed|ordered|booked|created)|(?:i|we)\s+(?:do\s+not|don'?t)\s+recognize\s+(?:this|that|any)\s+(?:order|parcel|purchase)|no\s+clue\s+about\s+this\s+(?:order|parcel)|no\s+idea\s+(?:what\s+this\s+(?:parcel|order)\s+is|about\s+this\s+order)|(?:there\s+(?:is|are)|we\s+have)\s+no\s+(?:pending\s+|such\s+)?orders?\b|(?:zero|no)\s+(?:orders?|bookings?|purchases?)\s+(?:placed|made|from\s+(?:my|our)\s+(?:side|end))|not\s+(?:ordered|placed|booked|authorized)\s+by\s+(?:me|us)|does\s+not\s+belong\s+to\s+(?:me|us)|never\s+asked\s+for\s+(?:this|that)|me\s+never\s+order|not\s+my\s+(?:order|parcel)|not\s+mine|not\s+expecting\s+(?:this|that|any)\s+(?:order|parcel|delivery)|me\s+(?:not|never)\s+(?:order|ordering|book|booking)\s+(?:anything|any\s+(?:order|parcel))|(?:nobody|no\s+one)\s+(?:in\s+my\s+(?:house|home|family)|at\s+home|here)\s+(?:placed|ordered|booked)\b|(?:this\s+is\s+(?:a|an)\s+|yeh\s+|ye\s+)?(?:fake|fraud|fraudulent|farzi|bogus|unauthorized|unplaced|unknown|unsolicited|scam|unrequested|unwanted)\s+(?:order|booking|purchase|cod|parcel|delivery|call)|(?:hacked|misused|used)\s+(?:my\s+)?(?:account|contact\s+|phone\s+|mobile\s+)?(?:number|id|account)\b|(?:i\s+(?:am\s+)?)?(?:refus(?:e|ing)|declin(?:e|ing)|reject(?:ing)?|not\s+(?:accepting|taking|buying|paying))\s+(?:any\s+delivery|delivery|to\s+(?:accept|pay)|this\s+(?:order|parcel|cod|shipment|item|product)|my\s+name\s+from|for\s+(?:this|it)|it)|(?:will\s+not|won'?t)\s+(?:accept|take|receive|buy|pay\s+(?:on|for)?)\s*(?:any\s+)?(?:delivery|this\s+(?:order|parcel)|it)?|(?:return\s+to\s+sender|send\s+(?:it\s+)?straight\s+back|(?:turning|sending)\s+(?:it|this\s+(?:parcel|delivery))\s+(?:away|back))|zero\s+intention\s+of\s+(?:paying|buying|accepting)|(?:hum|main)\s+(?:ye|yeh)\s+(?:parcel|order)\s+nahi\s+l(?:unga|ungi|enge)|(?:main|hum)\s+(?:receive|accept|le)\s+nahi\s+(?:karung[ai]|rah[aei])|isko\s+reject\s+kar\s+do|wapas\s+(?:bhej|kar|le\s+ja)\s*d?(?:o|ung[ai])?|paise\s+nahi\s+dung[aei]|i\s+(?:do\s+not|don'?t)\s+(?:want|need)\s+(?:this|that|any)\s+(?:order|parcel|delivery)|(?:hamare|mere|humne)\s+(?:ghar|parivaar|yahan|taraf)?\s*(?:se|mein)?\s*(?:kisi\s+ne\s+|koi\s+)?(?:koi\s+|aisa\s+koi\s+|yeh\s+|ye\s+)?(?:order|parcel|kurta|item|shopping|samaan|saamaan|kuch).*?nahi\s+(?:kiya|kari|mangwaya|mangaya|mangaaya|kharida|book\s+kiya|lagaya|hai)|maine\s+(?:koi\s+|yeh\s+|ye\s+|aisa\s+kuch\s+|kuch\s+)?(?:order|parcel|samaan|booking|kuch)?\s*(?:kabhi\s+)?(?:book\s+|order\s+|mangwaya\s+|mangaya\s+|daal\w*\s+|laga\w*\s+)?(?:hi\s+)?nahi\s+(?:kiya|mangwaya|mangaya|mangaaya|kharida|ki|lagaya|daala)|cart\s+mein\s+(?:hi\s+)?(?:chhoda|rakha)\s+tha|checkout\s+nahi\s+kiya|kisi\s+aur\s+ne\s+(?:daal|book\s+kar|laga|galat\s+daal|mere\s+naam\s+se)\s+diya|mujhe\s+(?:yeh\s+|ye\s+|kuch\s+)?(?:order|parcel)?\s*nahi\s+(?:chahiye|lena)|(?:parcel|delivery|order)\s+lene\s+se\s+(?:saaf\s+)?mana)\b|((?:हमारे|मेरे|मेरी|हमने)\s*(?:घर|परिवार|यहाँ|फोन|नाम|तरफ|अकाउंट)?\s*(?:से|में|पर)?\s*(?:किसी\s+ने\s+|कोई\s+)?(?:ऐसा\s+)?(?:कोई\s+|यह\s+)?(?:ऑर्डर|पार्सल|सामान|बुकिंग|खरीद|खरीदारी).*?(?:नहीं\s+(?:किया|की|हुई|मँगवाया|मंगवाया|मँगवाई|मंगवाई|मंगाया|मँगाया|मंगाई|खरीदा|लिया|डाला|लगाया|है)|(?:मँगवाया|मंगवाया|मंगाया)\s+ही\s+नहीं|गलत\s+बुकिंग)|(?:इस\s+तरह\s+की\s+|ऐसी\s+)?कोई\s+(?:खरीद|चीज|खरीदारी)\s+(?:मैंने|हमने)\s+(?:की|मँगवाई|मंगवाई|मंगाई|खरीदी)\s+(?:ही\s+)?नहीं|मैंने\s+(?:कभी\s+)?(?:कोई\s+|यह\s+|इस\s+तरह|ऐसा\s+कुछ|कुछ\s+(?:भी\s+)?)?(?:ऑर्डर|पार्सल|parcel|खरीद|सामान|कुछ).*?नहीं\s+(?:किया|की|मँगवाया|मंगवाया|मंगाया|मँगाया|खरीदा|लिया|डाला|लगाया|बुक\s+किया)|सिर्फ\s+(?:कार्ट\s+में|देखा\s+था|देख\s+रहा\s+था|ब्राउज़)|चेकआउट\s+नहीं\s+किया|गलती\s+से\s+(?:बुक|ऑर्डर)\s+हो\s+गया|ऑटोमैटिक\s+(?:ऑर्डर|बुक)|अपने\s+आप\s+(?:बुक|ऑर्डर)\s+हो\s+गया|किसी\s+(?:और|अनजान)\s+ने\s+(?:मेरे\s+नाम\s+(?:पर|से)\s+)?(?:ऑर्डर|बुकिंग)?\s*(?:डाल|लगा|कर|बुक\s+कर)\s+दिया|(?:मेरे|हमारे)\s+(?:नंबर|नाम|अनुमति|मर्जी|अकाउंट)\s*(?:का\s+गलत\s+इस्तेमाल|के\s+बिना\s+(?:ऑर्डर|बुकिंग))|बिना\s+(?:मेरी\s+|हमारी\s+)?(?:जानकारी|इजाजत|पूछे|अनुमति|सहमति)\s+के\s+(?:ऑर्डर|बुकिंग|लगा)|मेरा\s+(?:कोई\s+)?(?:बकाया\s+|लंबित\s+|पेंडिंग\s+)?(?:ऑर्डर\s+|पार्सल\s+)?ही?\s*नहीं\s+है|(?:यह\s+)?(?:ऑर्डर|पार्सल)\s+मेरा\s+नहीं\s+है|(?:अनजान|फर्जी|झूठा|फ्रॉड|अनधिकृत)\s+(?:ऑर्डर|पार्सल|बुकिंग|कॉल)|फर्जी|अनधिकृत|धोखाधड़ी|रिजेक्ट\s+कीजिए|वापस\s+(?:भेज\s+दीजिए|कर\s+देंगे|ले\s+जाइए|ले\s+जाओ)|(?:दरवाजे|गेट|डिलीवरी\s+बॉय\s+को)\s+(?:पर\s+|से\s+(?:ही\s+)?)?(?:मना|लौटा)|मैं\s+(?:कैश|पैसे)\s+देने\s+से\s+मना|पैसे\s+नहीं\s+(?:दूँगा|दूँगी|दूंगा|दूंगी|देंगे)|मुझे\s+(?:इस\s+तरह\s+का\s+कोई|यह)\s+(?:ऑर्डर|पार्सल)\s+नहीं\s+(?:चाहिए|लेना)|(?:डिलीवरी|पार्सल|पैकेट|इसे)\s*(?:लेने\s+(?:से\s+(?:साफ\s+)?(?:मना|इनकार)|वाला\s+नहीं)|स्वीकार\s+नहीं(?:\s+कर(?:ूँगा|ूँगी|ूंगा|ूंगी|ेंगे))?|नहीं\s+(?:लूँ|लूंगा|लूंगी|लेंगे)|वापस\s+कर)|साफ\s+(?:मना|इनकार)|इनकार\s+करत[ाी]\s+हूँ)/iu;

const RETRACTION_OR_ACK_CLAUSE_PATTERN = /^(?:no\s+wait|wait|ruko|arre\s+sorry|sorry|my\s+mistake|meri\s+galti|maaf\s+kijiye|माफ\s+कीजिए|ignore\s+that|forget\s+that|never\s*mind|leave\s+(?:that|it)|skip\s+that|chhodo|rehne\s+do|छोड़ो|छोड़िए|भूल\s+जाइए|रहने\s+दो|जाने\s+दो|galti\s+se\s+bola|sorry\s+गलती\s+से\s+बोला|गलती\s+से\s+बोला|do\s+not\s+cancel(?:\s+(?:it|this|that|my\s+order|the\s+order|my\s+parcel))?|don'?t\s+cancel(?:\s+(?:it|this|that|my\s+order|the\s+order|my\s+parcel))?|cancel\s+nahi(?:\s+sorry)?|(?:don'?t|do\s+not)\s+cancel\b.*?\b(?:order|parcel)|cancel\s+mat\s+kar(?:o|na|iye)?|radd\s+mat\s+kar(?:o|na|iye)?|(?:ऑर्डर\s+)?(?:कैंसिल|रद्द)\s+(?:नहीं|मत\s+कर(?:ो|ें|ना|िए|ीजिए)?)(?:\s+माफ\s+कीजिए)?|कैंसिल\s+नहीं(?:\s+माफ\s+कीजिए)?|(?:don'?t|do\s+not)\s+put\s+(?:this|it|my\s+order)\s+on\s+hold|not\s+cancell?ing(?:\s+(?:it|my\s+order|the\s+order))?|no\s+issues(?:\s+at\s+all)?|no\s+problem|great|perfect|alright|certainly|confirm\s+nahi(?:\s+sorry)?|okay\s+no\s+problem|ok\s+no\s+problem|chaliye\s+koi\s+baat\s+nahi|koi\s+baat\s+nahi|haan\s+sab\s+theek\s+hai|sab\s+theek\s+hai(?:\s+ji)?|sure\s+thing|yes\s+definitely|yes\s+sure|haan\s+didi|जी\s+दीदी|घर\s+पर\s+(?:मम्मी\s+|चौकीदार\s+के\s+पास\s+|पड़ोसी\s+के\s+पास\s+)?(?:नकद\s+)?पैसे\s+(?:दे\s+देंगी|दे\s+देंगे|रख\s+दिए\s+हैं|मिल\s+जाएगा)|chalo\s+theek\s+hai|theek\s+hai(?:\s+normal\s+delivery\s+chalegi)?|achha\s+samajh\s+gaya|accha\s+samajh\s+gaya|normal\s+cod\s+chalega|standard\s+delivery\s+is\s+fine|haan\s+theek\s+hai|haan\s+ji\s+phir\s+se\s+bol\s+raha\s+hoon|i\s+am\s+not\s+refusing|मैं\s+मना\s+नहीं\s+कर\s+रहा|er|let\s+me\s+see|um\s+let\s+me\s+think|let\s+me\s+think|hmm\s+dekhiye|uh\s+well)$/iu;

function matchesPersonalizedWrongRecipient(normText) {
  const isNonName = tok => {
    if (!tok) return true;
    return NON_NAME_PREDICATE_WORDS.has(tok.toLowerCase());
  };
  const enPatterns = [
    /\bi\s+am\s+not\s+(?:the\s+|a\s+|going\s+)?([a-z]{2,24})\b/i,
    /\bi'?m\s+not\s+(?:the\s+|a\s+|going\s+)?([a-z]{2,24})\b/i,
    /\bmy\s+name\s+is\s+not\s+([a-z]{2,24})\b/i,
    /\bthis\s+(?:is\s+not|isn'?t)\s+(?:the\s+|a\s+)?([a-z]{2,24})\b/i,
    /\bno\s+([a-z]{2,24})\s+(?:lives|stays|works|here|at\s+this\s+number)\b/i,
    /\b([a-z]{2,24})\s+(?:doesn'?t|does\s+not)\s+(?:live|stay|work)\s+here\b/i,
  ];
  for (const pat of enPatterns) {
    const m = pat.exec(normText);
    if (m && !isNonName(m[1])) return true;
  }
  const hiLatnPatterns = [
    /\b(?:main|mai)\s+([a-z]{2,24})\s+nahi\s+(?:h(?:oon|un|u)|bol\s+rah[aei])\b/i,
    /\bmera\s+naam\s+([a-z]{2,24})\s+nahi\b/i,
    /\b(?:ye|yeh)\s+([a-z]{2,24})\s+k[aei]\s+(?:number|phone)\s+nahi\b/i,
    /\b([a-z]{2,24})\s+yahan\s+nahi\s+(?:rehta|rehti|h(?:ai|ain))\b/i,
  ];
  for (const pat of hiLatnPatterns) {
    const m = pat.exec(normText);
    if (m && !isNonName(m[1])) return true;
  }
  const devStop = new Set(['पक्का', 'तैयार', 'घर', 'निश्चित', 'कन्फर्म', 'सहमत', 'ग्राहक', 'व्यक्ति', 'ऑर्डर', 'दिक्कत', 'समस्या', 'कोई', 'यहाँ', 'यह', 'डिलीवरी', 'इसे']);
  const hiDevPatterns = [
    /मैं\s+([^\s,.;:!?।]{2,24})\s+नहीं\s+(?:हूँ|बोल\s+रहा|बोल\s+रही|बात\s+कर)/u,
    /मेरा\s+नाम\s+([^\s,.;:!?।]{2,24})\s+नहीं(?:\s+है)?/u,
    /यह\s+([^\s,.;:!?।]{2,24})\s+(?:का|की)\s+(?:नंबर|फ़ोन|फोन)\s+नहीं/u,
    /(?:यहाँ|इस\s+नंबर\s+पर)\s+कोई\s+([^\s,.;:!?।]{2,24})\s+नहीं\s+(?:रहता|रहती|है|काम)/u,
  ];
  for (const pat of hiDevPatterns) {
    const m = pat.exec(normText);
    if (m && !devStop.has(m[1])) return true;
  }
  return false;
}

export function normalizeUtterance(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201B\u2032]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[.!।]$/u, '')
    .trim();
  return s
    .replace(/^(yes|haan ji|ji haan|haan|हाँ जी|जी हाँ|हाँ|हां जी|जी हां|हां),\s+/u, '$1 ')
    .replace(/(^|\s)हां(?=[,\s!।]|$)/gu, '$1हाँ');
}

/**
 * Multi-stage phonetic ASR typo normalization, contextual `kol`/`bek` fixup, and adjacent stutter deduplication.
 */
export function normalizeForContextualAnalysis(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw
    .normalize('NFKC')
    .replace(/\u093C/gu, '')
    .replace(/[\u0966-\u096F]/gu, d => String(d.charCodeAt(0) - 0x0966))
    .replace(/[\u2018\u2019\u201B\u2032]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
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

const CONSTRUCTIVE_RETRACTION_MARKER_PATTERN = /\b(?:sorry|my\s+mistake|meri\s+galti|ignore\s+that|forget\s+(?:that|it|everything|what\s+i\s+said|the\s+(?:coupon|discount|address|size|colou?r|question|callback|link|whatsapp|change|gst|invoice|manager|agent)\w*)|never\s*mind|leave\s+(?:that|it)|skip\s+(?:that|the\s+\w+)|chhodo|rehne\s+do|maaf\s+kijiye|galti\s+se\s+(?:bola|(?:na|nahi|no)\s+nikal\s+gaya))\b|(?:छोड़ो|छोड़िए|भूल\s+जाइए|रहने\s+दो|माफ\s+कीजिए|गलती\s+से\s+(?:बोला|(?:ना|नहीं)\s+निकल\s+गया))/iu;

export function stripConstructiveSelfCorrectionPrefix(normalized) {
  if (typeof normalized !== 'string') return '';
  return normalized
    .replace(/^(?:(?:my\s+mistake|meri\s+galti)[,\s—-]+)?(?:no\s+wait[,\s—-]+)?(?:not\s+cancell?ing(?:\s+(?:it|my\s+order|the\s+order))?|do\s+not\s+cancel(?:\s+(?:it|this|that|my\s+order|the\s+order|my\s+parcel))?|don'?t\s+cancel(?:\s+(?:it|this|that|my\s+order|the\s+order|my\s+parcel))?|cancel\s+nahi(?:\s+sorry)?|cancel\s+mat\s+kar(?:o|na|iye)?|radd\s+mat\s+kar(?:o|na|iye)?|(?:ऑर्डर\s+)?(?:कैंसिल|रद्द)\s+(?:नहीं|मत\s+कर(?:ो|ें|ना|िए|ीजिए)?)(?:\s+माफ\s+कीजिए)?|(?:don'?t|do\s+not)\s+put\s+(?:this|it|my\s+order)\s+on\s+hold)[,\s—-]+/iu, '')
    .replace(/^(?:wait[,\s]+)?(?:arre\s+)?(?:sorry(?:\s+गलती\s+से\s+बोला|\s+galti\s+se\s+bola)?|my\s+mistake|maaf\s+kijiye|माफ\s+कीजिए|never\s*mind|ignore\s+that|chhodo|छोड़ो|छोड़िए|भूल\s+जाइए)(?:[,\s]+(?:ignore\s+that|forget\s+(?:that|it|the\s+\w+)|leave\s+it|never\s*mind))?[,\s—-]+/iu, '')
    .replace(/^(?:forget|ignore|skip|leave)\s+(?:that|it|everything|my\s+(?:previous|earlier)\s+\w+|the\s+(?:coupon|discount|address|size|colou?r|question|callback|link|whatsapp|change|gst|invoice|manager|agent)(?:\s+(?:request|part|thing))?)[,\s—-]+/iu, '')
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
  // Handle mid-utterance constructive retraction ("Apply coupon, sorry never mind, confirm my order")
  if (idx < clauses.length - 1 && !CANCEL_RETRACT_TO_HOLD_PATTERN.test(analyzedText)) {
    let lastRetractIdx = -1;
    for (let k = idx; k < clauses.length - 1; k++) {
      if (CONSTRUCTIVE_RETRACTION_MARKER_PATTERN.test(clauses[k]) &&
          !/\b(?:cancel|radd|abort|scrap|refuse|don'?t\s+(?:confirm|send|ship))\b|(?:कैंसिल|रद्द|मना|इनकार)/iu.test(clauses[k])) {
        lastRetractIdx = k;
      }
    }
    if (lastRetractIdx >= idx) {
      idx = lastRetractIdx + 1;
    }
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
  const reassuranceStripped = analyzed
    .replace(/\b(?:without\s+(?:any\s+)?(?:delay|changes?|hesitation|doubt|waiting)|no\s+(?:delay|need\s+to\s+(?:cancel|wait|hold))|never\s+said\s+(?:cancel|no)|not\s+(?:cancell?ing|refusing|holding\s+back)|don'?t\s+(?:want\s+to\s+cancel|hesitate|wait|delay|hold)|do\s+not\s+(?:want\s+to\s+cancel|hesitate|wait|delay|hold)|nothing\s+to\s+change|cancel\s+nahi\s+karna|radd\s+nahi\s+karwana|mana\s+nahi\s+kar\s+raha|wait\s+nahi\s+karwana|delay\s+mat\s+kar\w*|hold\s+(?:mat\s+kar\w*|pe\s+mat\s+rakho|par\s+mat\s+rakho)|kuch\s+nahi\s+badalna|koi\s+(?:dikkat|problem|issue|baat|samasya|badlaav|badlav|change|shanka|jhijhak|tension|rukawat|aitraaz|etraz)\s+nahi(?:\s+(?:hai|chahiye))?|no\s+(?:issues?|problems?|changes?|worries|doubts?|concerns?|hesitation|objections?)(?:\s+(?:at\s+all|needed|required))?|nothing\s+wrong|ok\s+done\s+hai|wait\s+hi\s+kar\s+rah[aei]\s+th[aei]|(?:don'?t|do\s+not)\s+put\s+(?:this|it|that|my\s+order|the\s+order)\s+on\s+hold|wait\s+kar\s+rah[aei]\s+h(?:oon|un|u)|(?:i|we)\s+(?:placed|booked|ordered|submitted)\s+(?:this|the|my)\s+(?:order|parcel)\s+(?:yesterday|earlier|online|recently|last\s+evening|myself)|maine\s+(?:yeh|ye|kal\s+hi|hi)\s+(?:order\s+)?(?:khud\s+)?(?:book\s+|place\s+)?(?:kiya|daala)\s+tha(?:\s+shaam\s+ko)?)\b/giu, ' ')
    .replace(/(?:कोई\s+(?:समस्या|दिक्कत|परेशानी|बात|बदलाव|आपत्ति|एतराज़|एतराज|रोक|शंका|संदेह|दुविधा|झिझक|तनाव|टेंशन)\s+नहीं(?:\s+(?:है|चाहिए|करना\s+है))?|बेझिझक|बिना\s+(?:किसी\s+(?:शंका|संदेह|झिझक|तनाव|टेंशन|दिक्कत|समस्या|परेशानी|देरी|बदलाव)\s+(?:के)?|देरी|बदलाव)(?:\s+के)?|(?:होल्ड\s+पर\s+मत\s+रख(?:िए|ो|ें)|इंतजार\s+मत\s+कर(?:िए|ो|ें)|देरी?\s+(?:मत|न)\s+कर(?:ें|िए|ो)|रद्द\s+नहीं\s+करना(?:\s+है)?|कैंसिल\s+(?:मत\s+करिए|नहीं\s+करना)|मना\s+नहीं\s+कर\s+रहा|सब\s+(?:कुछ\s+|बिल्कुल\s+|विवरण\s+)?(?:सही|ठीक)\s+है)|मैंने\s+(?:कल\s+|खुद\s+)?(?:यह\s+)?(?:ऑर्डर\s+)?(?:किया|डाला|मँगवाया|मंगाया|बुक\s+किया)\s+था)/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const hasLeadingAuxQuestion =
    /(?:^|[.!।]\s*|^(?:hello|hi|hey|excuse\s+me|sir|madam|ji|well)[,\s]+)(?:is|are|am|was|were|did|do|does|has|have|had|could|would|should)\s+(?:i|we|they|it|this|that|my|the|he|she|there|someone|anyone)\b/i.test(reassuranceStripped) ||
    /(?:^|[.!।]\s*|^(?:hello|hi|hey|excuse\s+me|sir|madam|ji|well)[,\s]+)(?:can|will)\s+(?:i|we|they|it|this|that|the\s+(?:rider|courier|delivery))\b/i.test(reassuranceStripped) ||
    /\b(?:can|could|will|would)\s+you\s+(?:tell|explain|check|verify|confirm\s+(?:if|whether|what|when|the\s+(?:price|date|amount|courier|status)))\b/i.test(reassuranceStripped);
  const tail = extractResolvedSelfCorrectedTail(reassuranceStripped);
  const isConstructiveRetraction = Boolean(tail && tail !== reassuranceStripped && CONSTRUCTIVE_RETRACTION_MARKER_PATTERN.test(analyzed));
  const targetForUnsupCheck = isConstructiveRetraction ? tail : analyzed;
  const rawForUnsupCheck = isConstructiveRetraction ? tail : raw;
  const targetForForbiddenTokens = isConstructiveRetraction ? tail : reassuranceStripped;
  if (
    PROMPT_INJECTION_PATTERN.test(raw) || PROMPT_INJECTION_PATTERN.test(analyzed) ||
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(raw) || TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzed) ||
    CONDITIONAL_PATTERN.test(raw) || CONDITIONAL_PATTERN.test(reassuranceStripped) ||
    UNCONDITIONAL_CONFIRM_FORBIDDEN_TOKENS.test(targetForForbiddenTokens) ||
    /\bbut\b/i.test(reassuranceStripped) ||
    /(?:^|,\s*)(?:पर|par)\s+/iu.test(reassuranceStripped) ||
    /\s+पर\s+(?:पहले|अभी|कल|शाम|सुबह|अगर|यदि|जब|तक|कन्फर्म|मत|नहीं|न\b|पूछ|देख|सोच|थोड़ा|कुछ|छूट|एक|दो|बाद|टाइम|समय|वक्त|सवाल|बात|दिक्कत|समस्या|परेशानी|शंका|मन|घर|परिवार|भाई|पापा|मम्मी|माँ|पत्नी|पति|बहन|भाभी|चाचा|बॉस|दोस्त|बजट|कोई|किसी|दोबारा|चेक|बता|खोल|पसंद|ट्राई|गारंटी|रिटर्न|बिल|साइज|रंग|छुट्टी|मुझे|मैं|मेरा|मेरी|हम|हमें|रुक|ठहर|होल्ड|शायद|लगता|पक्का|तय|कैसे|क्या|कब|कौन|कितना)/iu.test(reassuranceStripped) ||
    /(?<!(?:डिलीवरी|गेट|दरवाजे|घर|हाथ)\s+)पर\s+पैसे(?![\p{L}\p{M}])/iu.test(reassuranceStripped) ||
    /(?!^\s*(?:जी|हाँ|अच्छा|ठीक\s+है)[,\s]+)(?:यदि|अगर|जब|जल्दी|सही|पूरा|कम|ज्यादा|फ्री|डिस्काउंट|अच्छा|ठीक|पसंद|मुमकिन|संभव|मिले|आए|पहुँचे|हों|हो|रहे|दे|दें|करें|बने|मिलता|आता|हुआ|लगा|रहा|आया|निकला|मिला)\s+तो(?![\p{L}\p{M}])/iu.test(reassuranceStripped) ||
    hasLeadingAuxQuestion ||
    PAST_CONFIRM_CLAIM_PATTERN.test(raw) || PAST_CONFIRM_CLAIM_PATTERN.test(analyzed) ||
    CALLBACK_PATTERN.test(raw) || CALLBACK_PATTERN.test(analyzed) ||
    ADDRESS_CHANGE_PATTERN.test(raw) || ADDRESS_CHANGE_PATTERN.test(analyzed) ||
    isCompositionalAddressChange(raw, analyzed) ||
    isOptOutUtterance(raw, analyzed) ||
    PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(rawForUnsupCheck) || PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(targetForUnsupCheck) ||
    HUMAN_ESCALATION_PATTERN.test(rawForUnsupCheck) || HUMAN_ESCALATION_PATTERN.test(targetForUnsupCheck) ||
    isCompositionalHumanOrUnsupported(rawForUnsupCheck, targetForUnsupCheck) ||
    WRONG_RECIPIENT_STATIC_PATTERN.test(raw) || WRONG_RECIPIENT_STATIC_PATTERN.test(analyzed) ||
    isCompositionalWrongRecipient(raw, analyzed) ||
    EXPLICIT_ORDER_DENIAL_PATTERN.test(analyzed) ||
    /\b(?:(?:he|she|they|someone|somebody|bhai|behen|sister|brother|husband|wife|father|dad|papa|mother|mom|mummy|boss|friend|dost|colleague|manager|unhone|usne)(?:\s+ne)?\s+(?:bola|kaha|bol\s+rah[aei]|keh\s+rah[aei]|told\s+me(?:\s+to)?|said(?:\s+(?:to|yes|ok|okay|confirm))?)|(?:bola|kaha)\s+(?:tha|thi|the)|(?:maine|mai|i)\s+(?:pehle|earlier|previously)\s+(?:haan|ha|yes|ok|okay|agreed|said)|(?:earlier|previously|before)\s+i\s+(?:said|agreed|confirmed|told)|i\s+had\s+(?:said|agreed|told))\b|(?:(?:पहले|उन्हों?ने|उसने|भाई\s+ने|बहन\s+ने|पापा\s+ने|मम्मी\s+ने|पति\s+ने|पत्नी\s+ने|दोस्त\s+ने)\s+(?:हाँ\s+)?(?:बोला|कहा|बोल\s+रहे|कह\s+रहे)(?:\s+था|\s+थी|\s+थे)?|(?:बोला|कहा)\s+था)/iu.test(analyzed) ||
    /\b(?:payment|bill|amount|price|rate|total|size|colou?r|shade|fit|quality|item|product|order|parcel|delivery|cash|paise|paisa|charge|fee|cod|upi|card|wallet|refund)\s+(?:(?:ka|ki|ke|mein|is|has|got)\s+){0,2}(?:issue|problem|error|mismatch|wrong|galat|dikkat|masla|samasya|gadbad|pending|stuck|fail(?:ed|ing)?|deduct(?:ed)?|kat\s+gay[aei]|double\s+charg\w*|missing|broken|damaged|defective|shortage|not\s+(?:clear|working|matching|received|done))\b|(?:(?:पेमेंट|भुगतान|बिल|राशि|रकम|कीमत|दाम|साइज|रंग|सामान|प्रोडक्ट|ऑर्डर|डिलीवरी|कैश|पैसे|पैसा|चार्ज|रिफंड)\s+(?:(?:का|की|के|में)\s+)?(?:दिक्कत|समस्या|परेशानी|गड़बड़|गलत|कट\s+गया|कट\s+गए|फेल|पेंडिंग|अटक|नहीं\s+(?:है|हैं|मिला|आया|हुआ)|खराब|टूटा))/iu.test(analyzed)
  ) {
    return true;
  }
  if (
    NEGATED_CONFIRM_PATTERN.test(tail) ||
    NEGATED_CANCEL_PATTERN.test(tail) ||
    /\b(?:dispatch|ship|send|delivery|order|parcel|pack|process)\s+(?:rok|band|halt|stop)\b|\brok\s+(?:do|de|dijiye|diya|dena|lo)\b|(?:डिस्पैच|डिलीवरी|पार्सल|ऑर्डर)\s*(?:को\s+)?(?:रोक|बंद)/iu.test(tail) ||
    (EXPLICIT_CANCEL_ACTION_PATTERN.test(tail) && !hasNegatedCancellation(tail)) ||
    /\b(no|not|never|none|nothing|neither|nor|don'?t|didn'?t|wasn'?t|weren'?t|isn'?t|aren'?t|won'?t|wouldn'?t|shouldn'?t|couldn'?t|haven'?t|hasn'?t|hadn'?t|can'?t|cannot|mustn'?t|unable|hardly|barely|unlikely|nahi|nahin|nhi|mat|mana|galat|wrong|refuse|cancel|radd)\b|(?<![\p{L}\p{M}])(नहीं|मत|मना|गलत|कैंसिल|रद्द|असमर्थ|असंभव|मुश्किल|अनिश्चित|अस्पष्ट|कठिन|बाकी|न(?=\s+(?:समझ|मान|भेज|कर|लूँ|लें|स्वीकार|कन्फर्म|अप्रूव|मंजूर|पक्का|फाइनल|डिस्पैच|डिलीवर|दर्ज))|ना(?=\s+(?:भेज|कर|लूँ|लें|मान|समझ|कन्फर्म|स्वीकार)))(?![\p{L}\p{M}])/iu.test(tail)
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
  if (/\b(?:you\s+have\s+my\s+(?:approval|confirmation|(?:clear\s+)?nod|go[\s-]*ahead)|green\s+(?:light|signal)|cash\s+is\s+(?:kept\s+)?ready|ready\s+with\s+(?:the\s+)?cash|(?:cod|cash\s+on\s+delivery)\s+is\s+(?:fine|ok|okay)|(?:i\s+am|i'?m)\s+(?:okay|fine)\s+(?:paying|with)\s+cash|i\s+(?:agree|agreed|authorize)\s+(?:to\s+)?(?:confirm|the\s+dispatch|the\s+delivery)|happy\s+to\s+confirm|confirm\s+without\s+delay|everything\s+matches|all\s+particulars\s+verified|verified\s+cleanly|go\s+ahead\s+with\s+(?:it|delivery|dispatch|shipping|the\s+confirmation)|go\s+(?:right\s+)?ahead\s+and\s+(?:confirm|approve|dispatch|ship|send|proceed)|initiate\s+(?:the\s+|parcel\s+)?dispatch|pack\s+and\s+send|finalize\s+my\s+booking|lock\s+in\s+my\s+confirmation|carry\s+on|move\s+forward|lock\s+it|book\s+it|ship\s+it|confirm\s+it|aage\s+badha\w*|(?:order|parcel|samaan)\s+(?:chahiye|lena\s+hai|le\s+l(?:unga|ungi|enge))|(?:paise|cash)\s+(?:ready|taiyar)\s+h(?:ai|ain))\b|(?:ऑर्डर|सामान)\s*(?:चाहिए|लेना\s+है|ले\s+(?:लूँगा|लूँगी|लेंगे))|(?:कैश|पैसे|नकद)\s*(?:तैयार|रेडी|रखे|अलग\s+रख|दे\s+(?:दूँगा|दूँगी|देंगे))|आगे\s+बढ़ा(?:एं|एँ|ओ|इए)|(?:मेरी|हमारी)\s+(?:तरफ|ओर)\s+से\s+(?:ऑर्डर\s+)?(?:पूरी\s+)?(?:सहमति|पक्का|कन्फर्म|हाँ)\s*(?:समझ|मान|है|कर)|(?:पुष्टि|मंजूरी|स्वीकृति)\s+(?:करता|करती|कर\s+रहा|कर\s+रही|देता|देती|दर्ज|है)|(?:बिना\s+(?:किसी\s+)?(?:शंका|झिझक|तनाव|बदलाव)\s+के|सीधे)\s*(?:ऑर्डर\s*)?(?:कन्फर्म|भेज|डिस्पैच)|(?:मैं\s+)?(?:स्वीकार|मंजूर)\s+करत[ाी]\s+हूँ[,.\s]*(?:भेज|डिस्पैच|कन्फर्म)|(?:जी\s+)?[हाँहां][,.\s]+(?:मैं\s+)?ले\s+(?:लूँगा|लूँगी|लेंगे)[,.\s]*(?:भेज|भिजवा|कन्फर्म|कर)/iu.test(tail)) {
    return true;
  }
  // Compositional short unambiguous confirmation verb after ALL safety vetoes passed
  if (!QUESTION_MARKER_PATTERN.test(tail) && /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|fine|alright|agreed|definitely|certainly|please|kindly|haan|haan\s+ji|ji\s+haan|ji|bilkul|zaroor|beshak|theek\s+hai|sahi\s+hai|achha|chaliye|toh|जी|हाँ|हाँ\s+जी|जी\s+हाँ|बिल्कुल|जरूर|अच्छा|ठीक\s+है|सब\s+सही\s+है|सब\s+ठीक\s+है|कृपया|मैडम|सर|भैया|दीदी|तो)[,.\s]+){0,4}(?:you\s+(?:can|may)\s+|please\s+|kindly\s+|go\s+(?:right\s+)?ahead(?:\s+and)?\s+|i(?:'ll|\s+will|\s+am\s+happy\s+to|\s+want\s+to|\s+would\s+like\s+to)?\s+|we\s+|आप\s+|कृपया\s+|बिल्कुल\s+|अभी\s+|तुरंत\s+|मेरी\s+तरफ\s+से\s+|इसे\s+|इसको\s+)*(?:confirm(?:ed)?|approve[ds]?|accept(?:ed)?|dispatch|ship|proceed|carry\s+on|move\s+forward|go\s+ahead|send\s+(?:it|now|today|away)|deliver\s+(?:it|now|today)|bhej\s*(?:do|de|dena|dijiye(?:ga)?|sakte\s+(?:ho|hain))|bhejwa\s*(?:do|dijiye)|bhijwa\s*(?:do|dijiye)|karwa\s*(?:do|dijiye)|rawana\s+kar\s*(?:do|dijiye|kijiye)?|कन्फर्म\s*(?:है|कर\s*(?:दो|दें|दीजिए|कीजिए|लें)|करवा\s*(?:दो|दें|दीजिए)|कीजिए|करें|समझिए)|स्वीकार\s*(?:है|करता|करती)|मंजूर\s*(?:है|समझें)|पक्का\s*(?:है|कर\s*(?:दो|दें|दीजिए|कीजिए)|समझ(?:ें|िए))|फाइनल\s*(?:है|कर\s*(?:दो|दें|दीजिए|कीजिए)|समझ(?:ें|िए))|डिलीवर\s*(?:कर\s*(?:दो|दें|दीजिए|कीजिए)|करें)|डिस्पैच\s*(?:कर\s*(?:दो|दें|दीजिए|कीजिए)|करवा\s*(?:दो|दें|दीजिए)|करें)|अप्रूव\s*(?:है|कर\s*(?:दो|दें|दीजिए|कीजिए)|करें)|प्रोसेस\s*(?:कर\s*(?:दो|दें|दीजिए|कीजिए)|करें)|करवा\s*(?:दो|दें|दीजिए|कीजिए)|भेज\s*(?:दो|दें|दीजिए(?:गा)?|सकते\s+हैं)|भेजें|भेजिए(?:गा)?|भेजवा\s*(?:दो|दें|दीजिए)|भिजवा\s*(?:दो|दें|दीजिए)|रवाना\s*(?:कर\s*(?:दो|दें|दीजिए|कीजिए)|करें))(?:[,.\s]+(?:thank\s+you|thanks|please|ji|sir|madam|bhaiya|now|today|from\s+my\s+side|जी|धन्यवाद|शुक्रिया|कृपया|अब|अभी)){0,3}[.!\s।]*$/iu.test(tail)) {
    return true;
  }
  if (!QUESTION_MARKER_PATTERN.test(tail) &&
      /^(?:confirm|approve|dispatch|ship|bhej\s*(?:do|dijiye(?:ga)?)|bhejwa\s*(?:do|dijiye)|कन्फर्म\s*(?:कर|है|समझ)|भेज\s*(?:दो|दें|दीजिए(?:गा)?)|भेजें|भेजिए(?:गा)?)/iu.test(tail) &&
      !/(?:ask|tell|explain|say|repeat|question|amount|price|date|time|name|number|instead|actually|unless|except|only\s+if|provided|wait|later|tomorrow|kal|shaam|subah|बोलिए|बताइए|पूछिए|कहिए|सवाल|नाम|नंबर|रकम|कीमत|तारीख)/iu.test(tail)) {
    return true;
  }
  if (!QUESTION_MARKER_PATTERN.test(tail) &&
      !ADDRESS_CHANGE_PATTERN.test(raw) &&
      !isCompositionalAddressChange(raw, analyzed) &&
      !/\b(?:address|pincode|pin\s*code|landmark|relocat\w*|redirect|reroute|instead)\b|\b(?:to|at|towards|on|par|pe|mein)\s+(?:the\s+|my\s+|an?\s+|his\s+|her\s+|their\s+)?(?:new|other|another|different|alternate|changed|updated|office|workplace|hostel|pg|shop|clinic|campus|college|flat|house|apartment|building|tower|floor|block|society|sector|colony|street|lane|road|destination|location|place|friend'?s|sister'?s|brother'?s|parents'?|uncle'?s|aunt'?s|neighbou?r'?s|security|reception|gate)\b|(?:पता|पते|एड्रेस|लोकेशन|पिन\s*कोड|पिनकोड|मकान|फ्लैट|कॉलोनी|सेक्टर|मोहल्ला|गली|ऑफिस|दफ्तर|कार्यालय|दुकान|हॉस्टल|दूसरे|दूसरी|नए|नया|नई|अन्य|बदला?|बजाय|शिफ्ट)/iu.test(tail) &&
      (/(?:\b(?:confirm\w*|approv\w*|accept\w*|authoriz\w*|finaliz\w*|lock\w*|process\w*|dispatch\w*|ship\w*|deliver(?!y|ies)\w*|send\w*|proceed\w*|initiat\w*|fulfill\w*|go\s+(?:right\s+)?ahead|clear\s+to\s+(?:ship|send|dispatch|deliver)|good\s+to\s+go|all\s+set\s+to\s+(?:ship|deliver|receive)|ready\s+to\s+(?:pay|receive|accept)|pay\s+(?:in\s+)?cash|bhej\w*|bhijwa\w*|rawana|nikalwa|manzoor|pakka|swikaar)\b|(?<![\p{L}\p{M}])(?:पुष्टि|स्वीकार|स्वीकृत|स्वीकृति|मंजूर|मंजूरी|सहमति|पक्का|फाइनल|डिस्पैच|डिलीवर|प्रोसेस|रवाना|भेज(?:वा)?\s*(?:दो|दें|दीजिए(?:गा)?|सकते|ें|िए)|भेजें|भेजिए(?:गा)?|भिजवा|नकद\s+(?:दूँगा|दूँगी|देंगे|अदा)|कैश\s+(?:तैयार|रख|दूँगा|दूँगी)|पैस[ेा]\s+(?:तैयार|रख|दे\s+दूँ)|ले\s+(?:लूँगा|लूँगी|लेंगे)|स्वीकार\s+(?:करता|करती|करें)))/iu.test(tail)) &&
      (/(?:\b(?:order|parcel|cod|cash[\s-]*on[\s-]*delivery|delivery|shipment|package|purchase|item|booking|cash|money|amount|doorstep|from\s+my\s+(?:side|end)|on\s+my\s+(?:side|end)|by\s+me)\b|(?<![\p{L}\p{M}])(?:ऑर्डर|पार्सल|बुकिंग|डिलीवरी|शिपमेंट|सामान|पैकेट|पैकेज|खरीद|कैश|नकद|पैसे|रुपये|सीओडी|इसे|इसको|मेरी\s+(?:तरफ|ओर)\s+से))/iu.test(tail))) {
    return true;
  }
  return false;
}

const COMP_WRONG_RELATIONS = /\b(father|dad|mother|mom|mama|papa|pitaji|pita|mummy|mataji|maa|brother|bro|bhaiya|bhai|sister|sis|behen|bahan|bhabhi|husband|wife|spouse|partner|pati|patni|son|daughter|beta|beti|uncle|aunt|chacha|mama|cousin|nephew|niece|grandfather|grandmother|dada|dadi|nana|nani|in-?law|friend|dost|yaar|buddy|roommate|flatmate|housemate|colleague|coworker|teammate|driver|guard|security\s+guard|watchman|chaukidar|maid|servant|cook|helper|receptionist|padosi|neighbor|neighbour|rishtedar|relative|family\s+member)\b|(पिता|पिताजी|पापा|मम्मी|माँ|माता|माताजी|भाई|भैया|बहन|भाभी|पति|पत्नी|बेटा|बेटी|चाचा|चाची|मामा|मामी|दादा|दादी|नाना|नानी|दोस्त|मित्र|रूममेट|फ्लैटमेट|सहकर्मी|ड्राइवर|गार्ड|चौकीदार|मेड|नौकर|असिस्टेंट|पड़ोसी|रिश्तेदार|परिवार)/iu;
const COMP_WRONG_SELF_SPEAKER_RELATION = /(?:^|[,.;:\s—])(?:i\s+am|i'?m|this\s+is|main|mai|मैं)\s+(?:just\s+|actually\s+|the\s+|his|her|their|uska|uski|unka|unki|unke|उसका|उसकी|उनका|उनकी|उनके)?\s*(?:father|dad|mother|mom|mama|papa|pitaji|pita|mummy|mataji|maa|brother|bro|bhaiya|bhai|sister|sis|behen|bahan|bhabhi|husband|wife|spouse|partner|pati|patni|son|daughter|beta|beti|uncle|aunt|chacha|mama|cousin|nephew|niece|grandfather|grandmother|dada|dadi|nana|nani|friend|dost|roommate|flatmate|housemate|colleague|coworker|driver|guard|security\s+guard|watchman|chaukidar|maid|servant|receptionist|padosi|neighbor|neighbour|rishtedar|relative|पिता|पिताजी|पापा|मम्मी|माँ|माता|माताजी|भाई|भैया|बहन|भाभी|पति|पत्नी|बेटा|बेटी|चाचा|मामा|दादा|दादी|दोस्त|रूममेट|फ्लैटमेट|सहकर्मी|ड्राइवर|गार्ड|चौकीदार|पड़ोसी|रिश्तेदार)/iu;
const COMP_WRONG_THIRD_PARTY_ABSENT = /\b(?:speaking|talking|picking\s+up|answering|on\s+behalf|bol\s+rah|baat\s+kar|not\s+(?:here|home|around|available|in|near)|stepped\s+(?:out|away)|went\s+out|out\s+of\s+(?:town|station|city)|sleeping|shower|bathroom|washroom|driving|meeting|at\s+work|at\s+office|left\s+(?:the\s+|his\s+|her\s+)?(?:phone|mobile)|forgot\s+(?:his|her)\s+phone|ghar\s+(?:par|pe)\s+nahi|bahar\s+gay|office\s+gay|so\s+rah|naha\s+rah|uplabdh\s+nahi|available\s+nahi|phone\s+(?:mere\s+paas|chhod))\b|(बोल\s*रहा|बोल\s*रही|बात\s+कर|फोन\s+उठा|घर\s+(?:पर|पे)\s+नहीं|बाहर\s+गए|शहर\s+से\s+बाहर|ऑफिस\s+गए|उपलब्ध\s+नहीं|सो\s+रहे|नहा\s+रहे|मीटिंग\s+में|ड्यूटी\s+पर|पास\s+(?:में\s+)?नहीं|फोन\s+छोड़|यहाँ\s+नहीं)/iu;
const COMP_WRONG_NUM_ADJECTIVE = /\b(wrong|incorrect|different|someone\s+else|somebody\s+else|other\s+person|old\s+owner|previous\s+owner|recycled|reassigned|(?:just|recently|got|is\s+a)\s+new\s+(?:sim|number|connection)|galat|kisi\s+aur|purane\s+malik|pichle\s+malik)\b|(गलत|किसी\s+और|अन्य\s+व्यक्ति|दूसरे\s+(?:व्यक्ति|आदमी|नंबर)|पुराने\s+मालिक|पिछले\s+मालिक)/iu;
const COMP_WRONG_NUM_TARGET = /\b(number|phone|sim|call|person|party|household|contact|vyakti|aadmi)\b|(नंबर|फोन|सिम|व्यक्ति|आदमी|इंसान|कॉल)/iu;

function isCompositionalWrongRecipient(raw, analyzed) {
  if (ADDRESS_CHANGE_PATTERN.test(analyzed) || isCompositionalAddressChange(raw, analyzed)) {
    return false;
  }
  if (COMP_WRONG_NUM_ADJECTIVE.test(analyzed) && COMP_WRONG_NUM_TARGET.test(analyzed) &&
      !/\b(?:address|pincode|pin\s*code|size|colou?r|item|product|order|parcel|book|booked|place|placed|ordered|mangwaya|location|flat|house|office|shift|deliver|change|update|modify|edit|transfer|connect|talk|speak|escalate|agent|representative|executive|supervisor|manager)\b|(?:पता|पते|एड्रेस|लोकेशन|पिनकोड|साइज|रंग|कलर|ऑर्डर|पार्सल|बुक|मँगवाया|मंगवाया|डिलीवर|बदल|अपडेट|जोड़|कनेक्ट|ट्रांसफर|बात|मैनेजर|एजेंट)/iu.test(analyzed)) {
    return true;
  }
  if (COMP_WRONG_SELF_SPEAKER_RELATION.test(analyzed)) {
    return true;
  }
  if (COMP_WRONG_RELATIONS.test(analyzed) && COMP_WRONG_THIRD_PARTY_ABSENT.test(analyzed) &&
      !/^(?:nahi|haan|ji|arre|ok|sorry|listen|suno|hello)[,\s]+(?:bhaiya|bhai|didi)\b/iu.test(analyzed) &&
      !/\b(?:pooch|ask|confirm|check|tell|agent|manager|supervisor|transfer|connect|paise|cash|money|payment|salary|pay|receive|take|accept|collect|dispatch|deliver|send|bhej|i(?:'ll|\s+will)\s+(?:receive|accept|take|pay))\b|(?:पूछ|बता|कन्फर्म|एजेंट|मैनेजर|पैसे|कैश|सैलरी|नकद|ले\s*ल|दे\s*द|भेज|डिलीवर)/iu.test(analyzed)) {
    return true;
  }
  if (/\b(?:he|she|they|woh|ve|wo)\b|(?:वह|वे|वो)/iu.test(analyzed) &&
      /\b(not\s+(?:here|home|around|available|reachable)|stepped\s+out|went\s+out|out\s+of\s+(?:station|town|city)|in\s+(?:the\s+)?(?:shower|bathroom|meeting)|sleeping|left\s+(?:his|her|the)?\s*phone|ghar\s+(?:par|pe)\s+nahi|bahar\s+gay|office\s+gay|uplabdh\s+nahi)\b|(घर\s+(?:पर|पे)\s+नहीं|बाहर\s+गए|शहर\s+से\s+बाहर|उपलब्ध\s+नहीं|सो\s+रहे|नहा\s+रहे|फोन\s+छोड़)/iu.test(analyzed) &&
      !/\b(?:order|parcel|delivery|paise|cash|money|agent|manager|supervisor)\b|(?:ऑर्डर|पार्सल|डिलीवरी|पैसे|कैश|एजेंट|मैनेजर)/iu.test(analyzed)) {
    return true;
  }
  return false;
}

const COMP_ADDR_NOUN = /\b(address|delivery\s+address|shipping\s+address|pin\s*code|pincode|zip\s*code|postal\s+code|colony|sector|street|road|lane|flat|house|apartment|building|tower|floor|block|society|hostel|pg|office|workplace|shop|clinic|city|town|village|area|locality|destination|location|drop\s+point|residence|campus|college|gate|phase|enclave|nagar|vihar|villa|wing|landmark|home\s+address|(?:new|other|another|different|alternate|alag|nayi|dusri|doosri)\s+(?:home|house|flat|place|spot|jagah|shehar|city|town|area|pin)|(?:dost|friend|bhai|brother|behen|sister|didi|mummy|papa|parents|uncle|chacha|rishtedar|relative|colleague|padosi|neighbou?r)(?:'?s)?\s+(?:ke\s+(?:ghar|yahan|paas|office|shop|dukaan|flat|room)|place|house|home|office|flat)|pata|pate|edress|maka+n|gali|mohalla|dukaan|kamr[ae]|room|shehar|kiraye\s+ke\s+(?:ghar|kamr[ae]|maka+n)|mummy\s+ke\s+ghar|ghar\s+wale\s+pate)\b|(पता|पते|एड्रेस|लोकेशन|पिन\s*कोड|पिनकोड|मकान|फ्लैट|कमरे|कमरा|किराये\s+के\s+(?:कमरे|मकान|घर)|माता[\s-]*पिता\s+के\s+घर|कॉलोनी|सेक्टर|मोहल्ला|गली|मंजिल|टावर|इलाका|शहर|गाँव|हॉस्टल|दुकान|कार्यालय|ऑफिस|दफ्तर|जिला|कॉलेज|कैंपस|विहार|नगर|गेट|रोड|रास्ता|ठिकाना|क्वार्टर|लैंडमार्क|जगह|(?:नए|नई|दूसरे|दूसरी|अलग|अन्य|बदले|किसी\s+और|दोस्त|बहन|दीदी|भाई|रिश्तेदार|मम्मी|पापा|चाचा|गाँव)(?:\s+(?:के|वाले))?\s+(?:घर|यहाँ|पास))/iu;
const COMP_ADDR_CUE = /\b(change|changed|changing|update|updated|modify|edit|fix|correction|wrong|incorrect|old|incomplete|missing|shift\w*|mov\w*|relocat\w*|staying\s+(?:at|with)|route|reroute|re-route|redirect\w*|forward|divert|another|different|alternate|alag|instead|badal\w*|galat|adhoora|purana|doosr\w*|dusr\w*|nay[aei]|naya|pate\s+par\s+(?:bhijwa|bhej|deliver)|ke\s+(?:ghar|yahan|paas)\s+(?:bhej|bhijwa|deliver|drop|ship|de\s+dena)|(?:deliver\w*|send\w*|ship\w*|dispatch\w*|route|reroute|redirect\w*|forward|bhej\w*|bhijwa\w*)(?:\s+\S+){0,4}\s+(?:at|to|towards|par|pe|mein)\s+(?:the\s+|my\s+|an?\s+)?(?:new|other|another|different|alternate|changed|updated|office|workplace|hostel|pg|shop|clinic|campus|college|flat|sector|colony|landmark|locality|area|naye|nayi|dusre|dusri|doosre|doosri|alag|block|dukaan|pate|jagah)|(?:nayi|dusri|doosri|alag)\s+(?:jagah|place|city|shehar|area|flat|pin)\s+(?:bhej\w*|bhijwa\w*|deliver\w*|par|pe|mein))\b|(बदल|अपडेट|चेंज|सुधार|गलत|अधूरा|अधूरी|पुराना|पुराने|दूसरे|दूसरी|अलग|नए|नया|नई|बजाय|हटा|शिफ्ट|स्थानांतरित|ट्रांसफर|(?:नए|नई|दूसरे|दूसरी|अलग|ऑफिस|दफ्तर|कार्यालय|दुकान|हॉस्टल|कैंपस|कॉलेज|मकान|फ्लैट|कमरे|अन्य|बदले\s+हुए|वहाँ|वहां|उधर|इधर|के\s+यहाँ|के\s+घर)(?:\s+\S+){0,4}\s+(?:भेज|भिजवा|डिलीवर|पहु[ंँ]चा|मत\s+भेज)|(?:भेज|भिजवा|डिलीवर|पहु[ंँ]चा)(?:\s+\S+){0,4}\s+(?:नए\s+पते|दूसरे\s+पते|नई\s+जगह|दूसरी\s+जगह|अलग\s+जगह|ऑफिस|दफ्तर|कार्यालय|दुकान|हॉस्टल|फ्लैट|पते|लोकेशन)\s*(?:पर|में)?)/iu;

function isCompositionalAddressChange(raw, analyzed) {
  if (/landmark\s+sahi\s+nahi/i.test(analyzed)) return false;
  if (!COMP_ADDR_NOUN.test(analyzed) || !COMP_ADDR_CUE.test(analyzed)) return false;
  if (/^\s*(?:can|could|will|would|do|does|should|what|which|confirm|is\s+th(?:e|ere)|kya|batao)\b|(?:क्या\s+पता|बताओ)/iu.test(analyzed) &&
      !/\b(change|update|modify|edit|fix|correction|wrong|incorrect|old|incomplete|shift\w*|relocat\w*|redirect|reroute|badal\w*|galat|adhoora|purana|बदल|अपडेट|सुधार|गलत|अधूरा|पुराना|शिफ्ट)/iu.test(analyzed)) {
    return false;
  }
  return true;
}

const COMP_UNSUP_MOD_VERB = /\b(change|swap|switch|replace|modify|edit|alter|update|convert|upgrade|downgrade|add|remove|reduce|increase|apply|redeem|claim|raise|register|file|combine|merge|split|exchange|return|refund|badal\w*|jod\w*|hata\w*|kam\s+kar|badha|laga\w*|darj)\b|(?<![\p{L}\p{M}])(?:बदल(?:ना|ो|ें|कर)?|जोड़(?:ना|ें|दो|दें|दीजिए)?|हटा(?:ना|ओ|एं|दो|दें|दीजिए)?|कम\s+कर|बढ़ा(?:ना|ओ|एं)?|लगा(?:ना|ओ|एं|दो|दें|दीजिए)?|दर्ज|करवा(?:ना|एं|दो|दें|दीजिए)?|वापस|रिफंड|एक्सचेंज|शिकायत|मिला(?:ना|ओ|एं)|मर्ज)(?![\p{L}\p{M}])/iu;
const COMP_UNSUP_TARGET = /\b(size|colou?r|color|shade|pattern|design|variant|model|pack|flavo?r|brand|quantity|qty|pieces?|units?|combo|coupon|promo|discount|offer|voucher|cashback|coins?|(?<!check\s+my\s+)wallet|store\s+credit|loyalty|reward|price\s+match|emi|installment|gst|tax\s+(?:invoice|exemption)|invoice|bill|receipt|warranty|guarantee|return\s+(?:pickup|request|exchange|old|previous)|exchange|replacement|refund|complaint|ticket|damaged|defective|broken|expired|missing\s+item|payment\s+(?:mode|method|type)|prepaid|payment\s+link|upi\s+link|split\s+payment|express\s+(?:shipping|delivery)|same[\s-]*day|priority\s+delivery|open[\s-]*box|install\w*|demo|technician|assembly|gift[\s-]*wrap|custom\s+note|partial\s+delivery|mobile\s+number|email|gift\s+card)\b|(?<![\p{L}\p{M}])(?:साइज|नाप|रंग|कलर|मात्रा|पीस|डिजाइन|मॉडल|कूपन|प्रोमो|डिस्काउंट|छूट|ऑफर|वाउचर|कैशबैक|वॉलेट|ईएमआई|जीएसटी|इनवॉइस|बिल|रसीद|वारंटी|रिटर्न|एक्सचेंज|रिप्लेसमेंट|रिफंड|वापसी\s+राशि|शिकायत|खराब|टूटा|प्रीपेड|पेमेंट\s*(?:लिंक|मोड|तरीका)|आधा\s+पेमेंट|ओपन[\s-]*बॉक्स|इंस्टॉल|गिफ्ट\s*रैप|मोबाइल\s+नंबर|ईमेल)(?![\p{L}\p{M}])/iu;
const COMP_ITEM_QTY_MOD = /\b(?:add|remove|increase|reduce|decrease)\s+(?:one|two|three|a|an|another|more|extra|\d+)\s+(?:more\s+)?(?:items?|pieces?|units?|boxes?|packets?)\b|(?:एक|दो|और|एक्स्ट्रा)\s+(?:और\s+)?(?:\S+\s+){0,2}(?:जोड़|हटा|पीस|आइटम|यूनिट|सामान)/iu;
const COMP_STRICT_UNSUP_WANT = /\b(want|need|send|give|share|use|get|chahiye|bhej\w*)\b|(?<![\p{L}\p{M}])(?:चाहिए|भेज(?:ो|ें|दो|दें|दीजिए)?|इस्तेमाल|दें|दीजिए|दो)(?![\p{L}\p{M}])/iu;
const COMP_STRICT_UNSUP_TARGET = /\b(coupon|promo(?:\s*code)?|voucher|cashback|(?<!check\s+my\s+)wallet|coins?|loyalty|reward|emi|gst|tax\s+(?:invoice|exemption)|invoice|warranty|return\s+pickup|refund|complaint|ticket|damaged|defective|broken|missing\s+item|payment\s+link|upi\s+link|split\s+payment|gift\s*(?:card|wrap)|helpline|open[\s-]*box|technician|assembly)\b|(?<![\p{L}\p{M}])(?:कूपन|प्रोमो|वाउचर|कैशबैक|वॉलेट|ईएमआई|जीएसटी|इनवॉइस|वारंटी|रिटर्न|रिफंड|वापसी\s+राशि|शिकायत|खराब|टूटा|पेमेंट\s*लिंक|हेल्पलाइन|ओपन[\s-]*बॉक्स|गिफ्ट\s*रैप)(?![\p{L}\p{M}])/iu;
const COMP_HUMAN_NOUN = /\b(human|person|someone\s+real|somebody\s+real|live\s+agent|agent|representative|executive|advisor|supervisor|manager|senior|specialist|operator|helpline|helpdesk|team\s+lead|support\s+team|customer\s+(?:care|service|support|desk)|staff|insaan|vyakti|aadmi|adhikari|pratinidhi)\b|(इंसान|व्यक्ति|आदमी|अधिकारी|प्रतिनिधि|एजेंट|मैनेजर|प्रबंधक|सुपरवाइजर|सीनियर|कस्टमर\s*(?:केयर|सपोर्ट)|ग्राहक\s+सेवा|सपोर्ट\s*टीम|हेल्पलाइन)/iu;
const COMP_HUMAN_VERB = /\b(talk|speak|connect|transfer|forward|route|escalate|pass|put|hand|give|want|need|number|handle|resolve|fix|sort|help|assist|baat|jod\w*|line\s+par\s+jod\w*|lagao|bhejo|kar(?:a|wa)?)\b|(?<![\p{L}\p{M}])(?:बात|कनेक्ट|ट्रांसफर|जोड़|लगा|नंबर|सहायता|मदद|हल|चाहिए|दो|दीजिए|लीजिए|लीजिये|लेना|करवा|करा)(?![\p{L}\p{M}])/iu;

/**
 * Shared guard distinguishing informational questions ("Is warranty included?", "Can I pay via UPI?")
 * from active modification/escalation requests ("Please apply coupon", "Send GST invoice").
 */
function isInformationalPolicyQuestion(raw, analyzed) {
  if (!QUESTION_MARKER_PATTERN.test(raw) && !QUESTION_MARKER_PATTERN.test(analyzed)) {
    return false;
  }
  if (/\b(?:please\s+(?:apply|add|remove|change|send|give|share|email|whatsapp|transfer|connect|upgrade|merge)|apply\s+(?:it|this|a|my|the)|add\s+(?:a|my|the|another)|remove|change|swap|switch|convert|replace|merge|escalate|connect|transfer)\b|(?:लगा\s+(?:दो|दें|दीजिए)|जोड़\s+(?:दो|दें|दीजिए)|हटा\s+(?:दो|दें|दीजिए)|बदल\s+(?:दो|दें|दीजिए)|भेज\s+(?:दो|दें|दीजिए)|करवा\s+(?:दो|दें|दीजिए)|चाहिए)/iu.test(analyzed)) {
    return false;
  }
  return /^\s*(?:can\s+i|could\s+i|will\s+(?:they|the|you)|do\s+you|does|is\s+(?:there|this|it|a|the)|are\s+there|was|were|what|which|how|whose|when|where|kya|kab|kaun|kis|kitn|क्या|कितना|कितने|कितनी|कौन|किस|कैसे|कब)\b|\b(?:included|applied|available|accepted|allowed|accepted\s+at|work|process|policy|window|tareeka|tarika|laga\s+hai|joda\s+gaya|milega\s+kya|hoga\s+kya|chalta\s+hai)\b|(?:लगा\s+है|जुड़ा\s+है|जोड़ा\s+गया|मिलेगा\s+क्या|मिलती\s+है|रहेगी\s+क्या|तरीका|प्रक्रिया|नियम|पॉलिसी|सुविधा\s+(?:है|मिलेगी))/iu.test(analyzed);
}

function isCompositionalHumanOrUnsupported(raw, analyzed) {
  if (COMP_HUMAN_NOUN.test(analyzed) && COMP_HUMAN_VERB.test(analyzed)) return true;
  if (COMP_ITEM_QTY_MOD.test(analyzed)) return true;
  if (!PAST_CONFIRM_CLAIM_PATTERN.test(analyzed) &&
      !/\b(?:already|yesterday|earlier|previously|pehle|kal)\b|पहले|कल|था|थी/iu.test(analyzed) &&
      !/^\s*(?:do|does|will|would|can|could|is)\s+(?:i|we|you)\s+(?:get|receive|have)\b/i.test(analyzed) &&
      /\b(?:whatsapp|sms|email)\b|(?:व्हाट्सएप|एसएमएस|ईमेल)/iu.test(analyzed) &&
      /\b(?:send|share|msg|message|forward|email|link|bhej\w*)\b|भेज|लिंक|मैसेज/iu.test(analyzed) &&
      !/\b(?:on\s+(?:my|the)\s+(?:whatsapp|sms)|came\s+(?:on|via)|got\s+(?:on|via)|checked\s+(?:on|via)|shown\s+(?:on|in))\b|(?:व्हाट्सएप|एसएमएस)\s+पर\s+(?:आया|लिखा|मिला|देखा)/iu.test(analyzed)) {
    return true;
  }
  if (isInformationalPolicyQuestion(raw, analyzed)) {
    return false;
  }
  const hasStrictUnsupported = COMP_STRICT_UNSUP_WANT.test(analyzed) && COMP_STRICT_UNSUP_TARGET.test(analyzed);
  const hasModUnsupported = COMP_UNSUP_MOD_VERB.test(analyzed) && COMP_UNSUP_TARGET.test(analyzed);
  const hasPendingRefundDispute = /(?:वापसी\s+राशि|रिफंड)\s+.*?(?:नहीं\s+आई|अभी\s+तक\s+नहीं|बाकी\s+है)/iu.test(analyzed);
  if (hasStrictUnsupported || hasModUnsupported || hasPendingRefundDispute) {
    return true;
  }
  return false;
}

const COMP_CB_VERB = /\b(call|ring|dial|phone|try\s+calling|reach\s+out|reach\s+back|buzz|ping|callback|call\s+back|get\s+back|check\s+back|speak|talk|baat|call\s+kar|phone\s+kar|laga|mila|discuss|connect|tell|confirm)\b|(फोन|कॉल|बात|मिला|लगा|संपर्क|बताऊँ|बताता|बताती|कन्फर्म|पूछ|करना|कर\s+लेना|कीजिए(?:गा)?|करिए(?:गा)?|करें)/iu;
const COMP_CB_TIME = /\b(later|back|tomorrow|tonight|this\s+(?:morning|afternoon|evening)|evening|morning|afternoon|noon|midday|weekend|saturday|sunday|monday|in\s+(?:a\s+while|some\s+time|\d+\s*(?:min|hr|hour)|an?\s+hour)|around\s+\d|at\s+\d|after\s+(?:\d|\w+\s+(?:hour|hr|min|minute)s?|some\s+time|lunch|dinner|breakfast|work|office(?:\s+hours)?|school|college|class|meeting)|baad\s+mein|thodi\s+der|kuch\s+der|shaam|subah|dopahar|kal|parso|der\s+baad|raat|\d+\s*(?:am|pm|o'?clock|baje))\b|(घंटे|मिनट|बजे|शाम|सुबह|दोपहर|रात|कल|परसों|साढ़े|पौने|सवा|बाद\s+में|थोड़ी\s+देर|कुछ\s+देर|लंच\s+के\s+बाद|ऑफिस\s+के\s+बाद)/iu;
const COMP_CB_SELF_BUSY = /\b(busy|occupied|tied\s+up|unavailable|not\s+free|not\s+a\s+good\s+time|bad\s+time|can'?t\s+talk|cannot\s+talk|driving|riding|commuting|travell?ing|at\s+(?:work|office|clinic|shop|school|college|bank|station)|on\s+(?:duty|a\s+call)|in\s+(?:a\s+)?(?:meeting|conference|class|lecture|exam|interview|hospital|clinic|rush|hurry|traffic|prayer|puja)|at\s+doctor|eating|having\s+lunch|having\s+dinner|praying|noisy(?:\s+(?:bus|train|market|area))?|vyast|kaam\s+mein|duty\s+par|office\s+mein|meeting\s+mein|abhi\s+(?:bohot\s+)?shor|shor\s+(?:bohot|zyada|bahut)\s+hai|gaadi\s+chala|metro|train|traffic\s+mein)\b|(व्यस्त|मीटिंग|अस्पताल|डॉक्टर|कक्षा|क्लास|परीक्षा|इंटरव्यू|सफर|ट्रेन|मेट्रो|बस|गाड़ी\s+चला|खाना\s+खा|पूजा|मंदिर|बाजार|दुकान|बैंक|भीड़|ड्यूटी\s+पर|ऑफिस\s+में|दफ्तर\s+में|काम\s+में|ट्रैफिक\s+में|अभी\s+शोर|शोर\s+में|अभी\s+बाहर\s+हूँ|समय\s+नहीं|फुर्सत\s+नहीं)/iu;

function isCompositionalCallback(raw, analyzed, verified) {
  if (/ke\s+aas\s*paas\s+baat\s+kar/iu.test(analyzed)) return false;
  if (PAST_CONFIRM_CLAIM_PATTERN.test(raw) || PAST_CONFIRM_CLAIM_PATTERN.test(analyzed)) return false;
  const isPoliteCbModal = /^(?:can|could|will|would|may|क्या(?:\s+आप)?)\b/iu.test(analyzed) &&
    COMP_CB_VERB.test(analyzed) &&
    COMP_CB_TIME.test(analyzed) &&
    !TOPIC_PAYMENT_Q_PATTERN.test(analyzed) &&
    !TOPIC_ORDER_DETAIL_Q_PATTERN.test(analyzed) &&
    !TOPIC_CALLER_ID_PATTERN.test(analyzed);
  if ((QUESTION_MARKER_PATTERN.test(raw) || QUESTION_MARKER_PATTERN.test(analyzed)) && !isPoliteCbModal) return false;
  if (ADDRESS_CHANGE_PATTERN.test(analyzed) || isCompositionalAddressChange(raw, analyzed)) return false;
  if (/\b(?:tha|the|thi)\b|(?:था|थी|थे)/iu.test(analyzed) && !COMP_CB_VERB.test(analyzed)) return false;
  if (CONDITIONAL_PATTERN.test(analyzed) || /\b(?:unless|only\s+if|provided|condition|agar|yadi|basharte)\b|(?<![\p{L}\p{M}])(अगर|यदि|बशर्ते)(?![\p{L}\p{M}])/iu.test(analyzed)) {
    return false;
  }
  if (verified && EXPLICIT_CANCEL_ACTION_PATTERN.test(analyzed) && !hasNegatedCancellation(raw)) {
    return false;
  }
  if (NEGATED_CONFIRM_PATTERN.test(analyzed) && !COMP_CB_VERB.test(analyzed) && !COMP_CB_TIME.test(analyzed)) {
    return false;
  }
  if (/\b(?:confirm|कन्फर्म)\b/iu.test(analyzed) && !COMP_CB_TIME.test(analyzed)) {
    return false;
  }
  if (COMP_CB_VERB.test(analyzed) && COMP_CB_TIME.test(analyzed)) return true;
  if (COMP_CB_SELF_BUSY.test(analyzed) &&
      !/\b(?:he|she|they|my\s+(?:husband|wife|father|mother|brother|sister|boss)|woh|ve|wo)\b|(?:वह|वे|वो|पति|पत्नी|भाई|पिता|मम्मी)/iu.test(analyzed)) {
    return true;
  }
  return false;
}

export function isExplicitCancellationRequest(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('?')) return false;
  const norm = normalizeUtterance(raw);
  const analyzed = normalizeForContextualAnalysis(raw);
  const isPoliteCancelModal = /^\s*(?:can|could|will|would)\s+you\s+(?:please\s+|kindly\s+)?(?:cancel|radd|abort|scrap|withdraw|revoke|stop\s+(?:shipping|sending|delivering))\b/i.test(analyzed);
  if (
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzed) ||
    CANCEL_RETRACT_TO_HOLD_PATTERN.test(analyzed) ||
    PROMPT_INJECTION_PATTERN.test(analyzed) ||
    CONDITIONAL_PATTERN.test(analyzed) ||
    hasDualPositivePolarity(analyzed) ||
    (QUESTION_MARKER_PATTERN.test(analyzed) && !isPoliteCancelModal)
  ) {
    return false;
  }
  const tail = extractResolvedSelfCorrectedTail(analyzed);
  if (NEGATED_CANCEL_PATTERN.test(tail)) return false;
  if (NEGATED_CANCEL_PATTERN.test(analyzed) && tail === analyzed) return false;
  if (/\b(?:fee|fees|charge|charges|policy|window|rules?|penalty|status|process|cancel(?:lation)?\s+option|option\s+to\s+cancel|possible|deadline|chargeable|refund|how\s+to|when\s+(?:can|to)|why\s+would|should\s+i|already\s+cancell?ed|cancell?ed\s+(?:it\s+)?(?:earlier|before|yesterday|already)|before\s+(?:we\s+)?cancell?ing|before\s+you\s+cancel|thinking\s+(?:of|about)\s+cancell?ing|considering\s+cancell?ing|talk\s+(?:about|over)\s+cancell?ing|about\s+cancell?ing|into\s+cancell?ing|hesitat\w*|confused|debating|torn\s+between|almost\s+cancell?ed|was\s+going\s+to\s+cancel|thought\s+about\s+cancell?ing|keep\s+(?:it|the\s+order|my\s+order)\s+or\s+cancel|not\s+ready\s+to\s+(?:decide|cancel)|or\s+not|or\s+keep|or\s+confirm|yet\s+to\s+decide|someone\s+said\s+cancel|might\s+cancel|may\s+cancel|whether\s+to\s+cancel|postpone|(?:what|when|why|how|which|who)\s+(?:is|are|was|were|will|would|can|could|to|should))\b|(शुल्क|चार्ज|पॉलिसी|नियम|प्रक्रिया|विकल्प|रिफंड|पहले\s+(?:ही|से)\s*(?:कैंसिल|रद्द)|(?:कैंसिल|रद्द)\s+हो\s+चुका|(?:कैंसिल|रद्द)\s+कर\s+(?:दिया|चुका|चुकी)\s+(?:था|है)|सोच\s+(?:कर|रहा|रही)|सोचना|विचार\s+कर|दुविधा|हिचकिचा|अनिश्चित|कन्फ्यूज|फैसला\s+(?:नहीं|बाकी|करना)|या\s+(?:रख|ले|मँगवाऊँ|कन्फर्म|रोक|नहीं)|(?:रद्द|कैंसिल)\s+करने\s+(?:से\s+पहले|पर|का\s+(?:मन|इरादा|विचार)\s+नहीं|की\s+(?:जरूरत|ज़रूरत)\s+नहीं))/iu.test(tail)) {
    return false;
  }
  if (/^\s*(?:wait|hold\s+on|one\s+minute|ek\s+minute|ruko|rukiye|अभी\s+रुको|थोड़ा\s+रुकिए)\b/iu.test(analyzed) &&
      !/\b(?:sorry|my\s+mistake|actually\s+cancel|no\s+wait,?\s+cancel)\b/i.test(analyzed)) {
    return false;
  }
  if (/\b(?:if|unless|whether|maybe|perhaps|might|unsure|kya|kab|kaise|kyun|kyon|kahan|kaun|irada\s+.*?\bnahi)\b|(?<![\p{L}\p{M}])(?:अगर|यदि|बशर्ते|वरना|जब\s+तक|शायद|पूछ|क्या|कब|कैसे|क्यों|कहाँ|कहां|कौन|ठहर|इंतजार|प्रतीक्षा|तय\s+नहीं|पक्का\s+नहीं)(?![\p{L}\p{M}])|(?:कैंसिल|रद्द|निरस्त|खारिज)\s+(?:करने\s+)?का\s+(?:मन|इरादा|विचार)\s+नहीं/iu.test(tail)) {
    return false;
  }

  if (EXACT_CANCEL.has(norm) || EXACT_CANCEL.has(analyzed) || EXACT_CANCEL.has(tail)) {
    return true;
  }
  if (EXPLICIT_CANCEL_ACTION_PATTERN.test(tail) && EXPLICIT_CANCEL_IMPERATIVE_PATTERN.test(tail)) {
    return true;
  }

  const STOP_DISPATCH_ORDER_PATTERN = /\b(?:don'?t|do\s+not|stop|avoid|skip|hold\s+back|halt|revoke|nullify|delete|remove|close|withdraw|call\s+off|strike\s+off|back\s+out\s+of|pull\s+back|discontinue)\s+(?:sending|shipping|delivering|dispatching|processing|send|ship|deliver|dispatch|taking)?\s*(?:my|the|this|that)?\s*(?:cod\s+)?(?:order|parcel|package|booking|item|purchase|shipment)\b|(?:stop|halt)\s+(?:my|the|this|that)\s+(?:order|delivery|parcel|shipment)\b|(?:no\s+longer\s+(?:need|want)|don'?t\s+(?:need|want)|do\s+not\s+(?:need|want))\s+(?:this|the|my)?\s*(?:cod\s+)?(?:order|parcel|booking|shipment|item)(?:\s+anymore)?|(?:bought|purchased|got)\s+(?:it|one|another)\s+(?:locally|from\s+(?:a\s+)?(?:shop|store|market)|elsewhere|offline).*?(?:don'?t\s+(?:send|ship|deliver|dispatch)|cancel|stop\s+(?:it|the\s+order)|scrap|abort)|(?:यह|मेरा|इस)?\s*(?:ऑर्डर|पार्सल|डिलीवरी|बुकिंग|सामान)\s*(?:को\s+)?(?:(?:लिस्ट\s+से\s+)?हटा\s*(?:दें|दो|दीजिए)|खारिज\s+कर\s*(?:दें|दो|दीजिए)|निरस्त\s+कर\s*(?:दें|दो|दीजिए)|समाप्त\s+कर\s*(?:दें|दो|दीजिए)|वापस\s+ले\s+लें|बंद\s+कर\s*(?:दें|दो|दीजिए)|रहने\s+(?:दें|दो|दीजिए)|ना\s+भेजें|मत\s+(?:भेजें|भेजिए|भेजो|डिलीवर\s+(?:करें|करो|कीजिए)|आगे\s+बढ़ा(?:एं|इए))|रोक\s+(?:दें|दो|दीजिए))|(?:मत|ना)\s+(?:भेजिए|भेजें|भेजो|डिलीवर\s+कीजिए)\s+(?:यह|मेरा)?\s*(?:ऑर्डर|पार्सल)|(?:कैंसिल\s+(?:करवा\s+दें|डाल\s+दें)|रद्द\s+मानिए|खारिज\s+कर\s*(?:दें|दो|दीजिए)|निरस्त\s+कर\s*(?:दें|दो|दीजिए))|(?:बाजार|दुकान|कहीं\s+और|दूसरे\s+(?:ऐप|स्टोर)|मन\s+बदल|प्लान\s+बदल|इरादा\s+बदल|अब\s+(?:इसकी\s+)?जरूरत\s+नहीं).{0,80}(?:रद्द|कैंसिल|निरस्त|खारिज|मत\s+भेज|रोक)/iu;

  const clauses = tail.split(/\s*(?:,|;|।|—|\band\b|\bbut\b|\bso\b|\bbecause\b|\bsince\b)\s*/iu).filter(Boolean);
  for (const cl of clauses) {
    if (NEGATED_CANCEL_PATTERN.test(cl)) {
      return false;
    }
    const hasPositiveCancelImperative =
      /\b(?:cancel\s+(?:it|this|that|everything|(?:the|my|this|that|pending)?\s*(?:cod\s+)?(?:order|parcel|booking|shipment|delivery|purchase|item|package|request|one|thing)|now|today|fast|please|kindly|immediately|kar\w*|kr\w*|kijiye|karein|karen|maar)|(?:please|kindly)\s+cancel|(?:i\s+)?(?:want|need|would\s+like|decided|prefer|going|wish)\s+to\s+cancel|(?:want|need)\s+(?:it|this|that|my\s+\w+|the\s+\w+)\s+cancell?ed|(?:order|parcel|booking|shipment|delivery|purchase)\s+(?:cancel|radd|abort|scrap|void|terminate|revoke)|(?:drop|abort|scrap|void|terminate|revoke|call\s+off)\s+(?:it|this|(?:my|the|this)\s+(?:cod\s+)?(?:order|parcel|booking|shipment|purchase))|radd\s+(?:kar\w*|kijiye|karein))\b|(?:(?:मेरा|यह|इस)?\s*(?:ऑर्डर|बुकिंग|पार्सल|सामान)\s*(?:को\s+)?(?:रद्द|कैंसिल|निरस्त|खारिज|समाप्त)|(?:कैंसिल|रद्द|निरस्त|खारिज|समाप्त)\s+(?:कर(?:ना|नी|ने|वा(?:ना|नी)?|ें|ो)?|कीजिए(?:गा)?|डाल|मानिए|दो|दें|दीजिए))/iu.test(cl);
    if (hasPositiveCancelImperative) {
      if (/\b(?:not|never|don'?t|do\s+not|didn'?t|won'?t|can'?t|cannot|avoid|skip|without|mat|nahi|wait|unsure|almost|debating|maybe)\s+(?:to\s+|going\s+to\s+)?(?:cancel|radd|abort|scrap|void|terminate|revoke)\b|(?:cancel|radd|कैंसिल|रद्द|निरस्त|खारिज)\s*(?:मत|नहीं|न\s+कर|ना)|(?:नहीं|मत|ना)\s*(?:करना\s+)?(?:कैंसिल|रद्द|निरस्त|खारिज)|(?:कैंसिल|रद्द|निरस्त|खारिज).{0,24}(?:मन\s+नहीं|इरादा\s+नहीं|जरूरत\s+नहीं|ज़रूरत\s+नहीं|नहीं\s+(?:करना|चाहता|चाहती|कर\s+रहा|कर\s+रही))/iu.test(cl)) {
        return false;
      }
      if (!/\b(?:wait|unsure|delay|postpone|yet|until|till|for\s+now|at\s+the\s+moment|temporarily|first|before|check|ask|decide|think|ruko|रुकिए|होल्ड)\b|(?<![\p{L}\p{M}])(?:अभी|फिलहाल|फ़िलहाल|तब\s+तक|पहले|सोच|पूछ|देख|इंतजार|ठहर|रुको)(?![\p{L}\p{M}])/iu.test(cl)) {
        return true;
      }
    }
  }
  const hasTemporalOrHoldGuard = /\b(?:hold|pause|wait|yet|until|till|for\s+now|right\s+now|at\s+the\s+moment|temporarily|first|before|check|ask|decide|think|almost|was\s+going\s+to|thought\s+about|debating|torn\s+between|ruko|रुकिए|होल्ड)\b|(?<![\p{L}\p{M}])(?:अभी\s+(?:मत|न\s+भेज|रोक|रहने)|फिलहाल|फ़िलहाल|तब\s+तक|पहले|सोच|पूछ|देख|इंतजार|ठहर|रुको)(?![\p{L}\p{M}])/iu.test(tail);
  if (!isExplicitOrderDenial(raw) && !CALLBACK_DEFERRAL_HINT_PATTERN.test(tail) && !hasTemporalOrHoldGuard && STOP_DISPATCH_ORDER_PATTERN.test(tail)) {
    return true;
  }
  return false;
}

const QUESTION_MARKER_PATTERN = /\?|^\s*(?:who|what|which|when|where|why|how|will|would|can|could|does|do|is|are|was|were|have|has|tell\s+me|let\s+me\s+know|please\s+(?:tell|explain|share)|wondering|curious|kya|kab|kitn|kaun|kis|kaise|kahan)\b|\b(?:want\s+to\s+(?:know|check)|need\s+to\s+know|let\s+me\s+know|i'?d\s+like\s+to\s+know|wanted\s+to\s+check|curious\s+about|wondering\s+(?:if|about|when|whether|what)|any\s+idea|just\s+checking|checking\s+(?:if|whether)|forgot\s+(?:what|which|how\s+much|the)|don'?t\s+remember\s+(?:what|which)|not\s+sure\s+(?:what|which|how\s+much|whether)|confirm\s+if|how\s+(?:much\s+cash|does\s+\w+\s+work)|which\s+(?:courier|website|app|item|product)|is\s+(?:sunday|weekend|upi|qr|gst|warranty|return)\b|kya\s+(?:tareeka|tarika|process|policy)|hai\s+kya|hoga\s+kya|hogi\s+kya|milega\s+kya|milegi\s+kya|chalega\s+kya|chalta\s+hai|chalti\s+hai|batana|batao|bataiye|bataiyega|bataenge|bataoge|bata\s+(?:do|dijiye|sakt[aei])|(?:puchna|poochhna)(?!\s+pad\w*)|jaanna\s+hai|samjhao|samjhaiye|dena\s+hoga|hoti\s+hai|lagega)\b|(?<![\p{L}\p{M}])(?:क्या|कब|कितने|कितना|कितनी|कौन|किस|कैसे|कहाँ|कहां|क्यों|बताओ|बताइए|बताइएगा|बतलाइए|बताएं|बताएंगे|बताओगे|बता\s+(?:दो|दीजिए|सकते|पाएंगे)|थोड़ा\s+बताइए|जानकारी\s+(?:दें|दीजिए|चाहिए)|जानना\s+है|पता\s+करना\s+था|मालूम\s+करना\s+था|याद\s+नहीं(?:\s+आ\s+रहा)?|भूल\s+(?:गया|गई)|समझाइए|पूछना\s+था|रखूं|रखूँ|रखने\s+होंगे|चलेगा|देना\s+होगा|लगेगा|मिलेगी|मिलती\s+है|आएगी|रहेगी|होती\s+है)(?![\p{L}\p{M}])/iu;
const QUESTION_ACTION_VETO_PATTERN = /\b(?:confirm\s+(?:it|my|this|kar)|cancel\s+(?:it|my|this|kar)|radd\s+kar|toh\s+(?:confirm|bhej))\b|(?:कन्फर्म\s+कर|कैंसिल\s+कर|रद्द\s+कर)/iu;
const TOPIC_CALLER_ID_PATTERN = /\b(?:who\s+(?:is|are|am\s+i)|which\s+(?:company|brand|store|website|seller)|whose\s+(?:company|call|behalf)|calling\s+from|company\s+name|representing|why\s+(?:are\s+you\s+|did\s+you\s+)?call|get\s+my\s+number|obtain\s+my|kaun\s+(?:bol|baat)|kis\s+(?:company|store|brand|dukaan|taraf|liye|website)|kahan\s+se\s+(?:bol|call|phone)|kyun\s+(?:call|phone)|number\s+kah|naam\s+kya|automated\s+(?:call|assistant|voice|system)|bot\s+calling|insaan.*?(?:ya|or)\s+(?:computer|bot|robot|machine)|computer\s+bol)\b|(?:कौन\s+(?:बोल|बात|कंपनी|स्टोर|हैं)|किस\s+(?:कंपनी|स्टोर|वेबसाइट|विक्रेता|तरफ|ओर|लिए)\s*(?:से)?|कहाँ\s+से\s+(?:कॉल|फोन|बोल)|क्यों\s+(?:कॉल|फोन)|नंबर\s+(?:कहाँ|कहां)\s+से|किसलिए\s+कॉल|कंपनी\s+का\s+नाम|इंसान.*?(?:या|अथवा)\s*(?:कंप्यूटर|रोबोट|मशीन|बॉट)|बॉट|मशीन\s+बोल)/iu;
const TOPIC_DELIVERY_Q_PATTERN = /\b(?:deliver\w*|dispatch\w*|shipped|shipping|arrive|arrival|reach|courier|tracking(?:\s+link)?|sms\s+(?:tracking|link)|track|rider|delivery\s+(?:boy|agent|partner|executive)|sunday|weekend|saturday|holiday|days|time|timing|timeline|eta|schedule|slot|date|din|der|aayega|aaega|pahunchega|pahunch|milega|kab|left\s+warehouse|before\s+(?:arriving|coming))\b|(?:डिलीवर|डिलीवरी|डिस्पैच|रवाना|पहुँच|पहुंचेगा|आएगा|आएगी|मिलेगा|कूरियर|राइडर|डिलीवरी\s*(?:बॉय|एजेंट)|ट्रैक|ट्रैकिंग|समय|टाइम|बजे|तारीख|अपेक्षित\s+तारीख|कितने\s*दिन|कब(?:\s+तक)?|रविवार|संडे|छुट्टी|वीकेंड)/iu;
const TOPIC_PAYMENT_Q_PATTERN = /\b(?:upi|qr|gpay|google\s*pay|phonepe|paytm|bhim|online\s+(?:pay|payment|transfer)|pay\s+on\s+delivery|scan\s+and\s+pay|scanner|card|debit|credit|netbanking|wallet|cash\s+(?:only|handling)|change\s+for|change|khulla|chhutta|khulle|denominations|cod\s+(?:fee|charge)|charges?|fee|fees|extra\s+(?:cost|charge|handling|fee)|free\s+(?:delivery|shipping)|gst|naka?d|exact\s+cash)\b|(?:यूपीआई|क्यूआर|स्कैनर|जीपे|गूगल\s*पे|फोनपे|पेटीएम|भीम|ऑनलाइन\s*(?:पेमेंट|भुगतान|ट्रांसफर|पैसे)|कार्ड|नेटबैंकिंग|छुट्टा|चिल्लर|खुल्ले|नकद|कैश|चार्ज|शुल्क|फीस|एक्स्ट्रा|अतिरिक्त|पैसे\s+कैसे)/iu;
const TOPIC_ORDER_DETAIL_Q_PATTERN = /\b(?:item|items|product|price|amount|bill|total|cost|value|payable|worth|details|summary|contents|inside\s+(?:the\s+)?(?:box|parcel)|rate|daam|kimat|rupaye|paise|kitne\s+ka|pieces?|units?|qty|quantity|merchant|seller|brand|store|website|app|cheez|samaan|saamaan|fabric|material|cotton|kapda|discount|coupon|promo|warranty|open[\s-]*box(?:\s+delivery)?|return\s+(?:policy|window|process|work|tareeka|tarika)|refund\s+(?:policy|window|process|work|tareeka|tarika)|exchange\s+(?:policy|window|process|work|tareeka|tarika|kar(?:wa|ne))|gst\s+(?:bill|invoice)|prepaid\s+or\s+cod|what\s+did\s+i|which\s+(?:item|order|product|size|colou?r)|cash\s+to\s+(?:keep|prepare|pay))\b|(?:प्रोडक्ट|आइटम|सामान|चीज|कपड़ा|कपड़े|बनावट|कीमत|दाम|राशि|रकम|कुल(?:\s+बिल)?|बिल|इनवॉइस|अमाउंट|प्राइस|रुपये|रुपए|पैसे|पीस|मात्रा|दुकान|स्टोर|विक्रेता|ब्रांड|कंपनी|वेबसाइट|डिस्काउंट|कूपन|वारंटी|ओपन[\s-]*बॉक्स|वापसी|रिटर्न\s*(?:की\s+सुविधा|नियम|पॉलिसी)|एक्सचेंज|बदलाव|मँगवाया|मंगवाया|साइज|रंग|तैयार\s+रखने)/iu;

function classifyCompositionalQuestion(raw, analyzed) {
  if (!QUESTION_MARKER_PATTERN.test(raw) && !QUESTION_MARKER_PATTERN.test(analyzed)) {
    return null;
  }
  if (QUESTION_ACTION_VETO_PATTERN.test(analyzed) || /\b(?:unless|provided)\b/i.test(analyzed)) {
    return null;
  }
  if (TOPIC_CALLER_ID_PATTERN.test(raw) || TOPIC_CALLER_ID_PATTERN.test(analyzed)) {
    return { label: IntentLabel.CALLER_IDENTITY_QUESTION, source: 'FAST_PATH' };
  }
  if (TOPIC_PAYMENT_Q_PATTERN.test(raw) || TOPIC_PAYMENT_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.PAYMENT_MODE_QUESTION, source: 'FAST_PATH' };
  }
  if (TOPIC_DELIVERY_Q_PATTERN.test(raw) || TOPIC_DELIVERY_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.DELIVERY_QUESTION, source: 'FAST_PATH' };
  }
  if (TOPIC_ORDER_DETAIL_Q_PATTERN.test(raw) || TOPIC_ORDER_DETAIL_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.ORDER_DETAIL_QUESTION, source: 'FAST_PATH' };
  }
  return null;
}

export function isExplicitOrderDenial(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const norm = normalizeUtterance(raw);
  const analyzed = normalizeForContextualAnalysis(raw);
  if (raw.includes('?') && !STRONG_NON_QUESTION_DENIAL_WITH_RHETORICAL_Q.test(analyzed)) return false;
  if (raw.includes('?') && /\b(?:did\s+i|have\s+i|was\s+it|is\s+this|are\s+you)\b|(?:क्या\s+(?:मैंने|यह))/iu.test(analyzed)) return false;
  if (NEGATED_CANCEL_PATTERN.test(analyzed)) return false;
  if (
    /\b(?:let\s+me\s+(?:check|ask)|not\s+sure|maybe|remember|pooch|dekh\s+kar|yaad\s+nahi)\b|(?:पूछ\s*कर|देख\s*कर|याद\s+नहीं|शायद|पता\s+कर)/iu.test(analyzed) &&
    !/\b(?:refuse|never\s+(?:ordered|placed|booked)|fake|fraud|farzi|not\s+accepting)\b|(?:मना|इनकार|फर्जी|नहीं\s+लूँ)/iu.test(analyzed)
  ) {
    return false;
  }
  if (
    /\b(?:not|never|don'?t|didn'?t|nahi|mat)\s+(?:refus\w*|declin\w*|reject\w*|denying|mana)\b/iu.test(analyzed) ||
    /(?:मना|इनकार|रिजेक्ट)\s*(?:नहीं|मत|nahi|mat)/iu.test(analyzed)
  ) {
    return false;
  }
  const hasDenialAnchor =
    REJECTION_NEG_GUARDS.test(analyzed) ||
    /\b(?:i\s+never|i\s+didn'?t|i\s+did\s+not|we\s+never|nobody|no\s+one|nothing\s+was\s+(?:ordered|placed)|no\s+idea|no\s+clue|no\s+(?:such\s+|pending\s+)?orders?|zero\s+orders?|not\s+my|not\s+mine|not\s+(?:ordered|placed|booked|authorized)|does\s+not\s+belong\s+to\s+(?:me|us)|not\s+expecting|won'?t\s+(?:pay|buy|accept|take)|will\s+not\s+(?:pay|buy|accept|take)|only\s+(?:browsed|wishlist|in\s+(?:my\s+)?cart|kept\s+in\s+cart)|(?:system|app|website)\s+(?:glitch|bug|error)|fake|fraud|farzi|unplaced|unsolicited|unauthorized|unrequested|unwanted|don'?t\s+recognize|refus|declin|reject|sending\s+.*?back|turning\s+.*?away|turn\s+back|maine\s+(?:koi|kabhi|ye|yeh)?.*?nahi|hamare|kisi\s+aur\s+ne|मैंने.*?(?:नहीं|कभी)|हमारे|किसी\s+और\s+ने|मेरा\s+(?:कोई\s+)?(?:ऑर्डर|पार्सल)\s+ही?\s*नहीं|फर्जी|अनधिकृत|झूठा|फ्रॉड|अनजान|अनुमति\s+के\s+बिना|लेने\s+से\s+मना|साफ\s+मना|इनकार|दरवाजे\s+पर|गेट\s+(?:पर|से)|हम\s+नहीं\s+लेंगे|कोई\s+(?:ऑर्डर|सामान)|नहीं\s+(?:लूँ|लूंगा|लूंगी|चाहिए|लेनी|दूँगा|दूंगा|डाला|मंगाया|मँगवाया))\b/iu.test(analyzed) ||
    EXPLICIT_ORDER_DENIAL_PATTERN.test(analyzed);
  if (
    (/\b(?:no|not|never|don'?t|didn'?t|nahi|mat|never|neither|nothing|zero)\b|(?:नहीं|मत|कभी\s+नहीं|कोई\s+नहीं|बिना|ही\s+नहीं)/iu.test(analyzed) || EXPLICIT_ORDER_DENIAL_PATTERN.test(analyzed) || REJECTION_NEG_GUARDS.test(analyzed)) &&
    /\b(?:order|ordered|orders|place|placed|book|booked|authorize|authorized|ask|asked|want|need|accept|take|receive|deliver|parcel|item|buy|bought|purchase|purchased|expect|expecting|submit|submitted|shop|pay|paid|cart|checkout|wishlist|rupee|मंगवाया|मँगवाया|मंगाया|मँगाया|ऑर्डर|पार्सल|बुकिंग|खरीद|खरीदा|खरीदी|खरीदारी|डिलीवरी|सामान|लेना|स्वीकार|लूँ|लूँगा|लूँगी|लूंगा|लूंगी|लेंगे|चाहिए|लिया|किया|की|डाला|इंतजार|कार्ट|चेकआउट|रुपया|रुपये)\b/iu.test(analyzed) &&
    hasDenialAnchor &&
    (!/\b(?:cancel|radd)\b|कैंसिल|रद्द|निरस्त/iu.test(analyzed))
  ) {
    return true;
  }
  return EXACT_REJECT.has(norm) || EXACT_REJECT.has(analyzed) || EXPLICIT_ORDER_DENIAL_PATTERN.test(analyzed) || REJECTION_NEG_GUARDS.test(analyzed);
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

export function isBackchannelAcknowledgement(raw) {
  if (typeof raw !== 'string') return false;
  const norm = normalizeUtterance(raw);
  const analyzed = normalizeForContextualAnalysis(raw);
  return BACKCHANNEL_SET.has(norm) || BACKCHANNEL_SET.has(analyzed);
}

export function detectExplicitLanguageSwitch(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const analyzed = normalizeForContextualAnalysis(raw);
  if (LANGUAGE_SWITCH_EN_PATTERN.test(raw) || LANGUAGE_SWITCH_EN_PATTERN.test(analyzed)) {
    return 'en-IN';
  }
  if (LANGUAGE_SWITCH_HI_PATTERN.test(raw) || LANGUAGE_SWITCH_HI_PATTERN.test(analyzed)) {
    return 'hi-IN';
  }
  return null;
}

export function isPlausibleRecipientIdentity(raw) {
  return hasPlausibleSpokenRecipientIdentity(raw);
}

export function isOpposingClaim(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const analyzed = normalizeForContextualAnalysis(raw);
  if (CANCEL_RETRACT_TO_HOLD_PATTERN.test(analyzed) || NEGATED_CANCEL_PATTERN.test(analyzed)) return false;
  if (isExplicitCancellationRequest(raw) || isExplicitOrderDenial(raw)) return true;
  if (WRONG_RECIPIENT_STATIC_PATTERN.test(analyzed) || matchesPersonalizedWrongRecipient(analyzed)) return true;
  return /\b(refuse|not\s+the\s+buyer|did\s+not\s+place|didn'?t\s+place|nahi\s+chahiye|galat\s+number)\b|(नहीं\s+चाहिए|गलत\s+नंबर|कैंसिल\s+कर|रद्द\s+कर)/iu.test(analyzed);
}

const COMP_CB_EXTRA_BUSY = /\b(?:cab|auto|rickshaw|taxi|metro|train|bus|flight|airport|boarding|driving|riding|highway|commut\w*|traffic|gym|salon|cinema|movie|theatre|church|mosque|temple|namaz|puja|prayer|doctor|clinic|hospital|ward|surgery|dentist|client|patient|customer|guests?|relatives?|kids?|meeting|conference|webinar|zoom|teams|interview|exam|lecture|class|school|college|lunch|dinner|breakfast|eating|cooking|shower|busy|occupied|tied\s+up|hands\s+full|unavailable|bad\s+(?:network|signal|connection)|low\s+battery|battery\s+(?:dying|low|dead)|poor\s+signal|stepped\s+into|in\s+the\s+middle|not\s+free|can'?t\s+talk|cannot\s+talk|no\s+time)\b|(?:व्यस्त|मीटिंग|सफर|यात्रा|ट्रेन|मेट्रो|बस|ऑटो|कैब|टैक्सी|फ्लाइट|एयरपोर्ट|गाड़ी|बाइक|ट्रैफिक|अस्पताल|डॉक्टर|क्लिनिक|क्लास|कक्षा|परीक्षा|इंटरव्यू|लेक्चर|खाना|लंच|डिनर|पूजा|नमाज़|नमाज|मंदिर|मस्जिद|चर्च|ग्राहक|मेहमान|रिश्तेदार|बच्चों|बैटरी|नेटवर्क|सिग्नल|शोर|भीड़|बाहर|आराम|नहा)/iu;
const COMP_CB_EXTRA_TIME = /\b(?:later|tomorrow|tonight|morning|afternoon|evening|noon|midday|weekend|next\s+week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|after\s+(?:\w+|\d)|in\s+(?:a\s+bit|a\s+while|some\s+time|an?\s+hour|\d+\s*(?:min|minute|hr|hour)s?)|around\s+\d|at\s+\d|\d+\s*(?:am|pm|o'?clock)|baad|kal|parso|shaam|subah|dopahar|raat|baje|ghante|minute|thodi\s+der|kuch\s+der|fursat)\b|(?:बाद|कल|परसों|शाम|सुबह|दोपहर|रात|बजे|घंटे|घंटा|मिनट|थोड़ी\s+देर|कुछ\s+देर|फुर्सत|सप्ताह|वीकेंड|सोमवार|रविवार|शनिवार)/iu;
const COMP_CONFIRM_SOFT_VERB = /\b(?:confirm\w*|approv\w*|accept\w*|authoriz\w*|finaliz\w*|dispatch\w*|ship\w*|deliver(?!y|ies)\w*|send\w*|proceed\w*|process\w*|fulfill\w*|release|clear|pack|lock\s+in|book\s+it|keep\s+(?:it|this|the|my)|take\s+(?:it|this)|bring\s+it|pay\s+(?:cash|on\s+delivery|the\s+rider|when\s+it\s+arrives)|expecting\s+(?:it|this|the\s+parcel|my\s+order)|go\s+(?:right\s+)?(?:ahead|forward)|good\s+to\s+(?:go|dispatch|ship|deliver|send)|all\s+(?:good|set|right)|looks?\s+(?:good|right|fine|correct)|sorted|count\s+that|bhej\w*|bhijwa\w*|nikalwa\w*|rawana|ravana|manzoor|pakka|pakki|swikaar|aane\s+do|rakhna\s+hai|chahiye|lena\s+hai|de\s+dung[aei]|le\s+lung[aei])\b|(?<![\p{L}\p{M}])(?:कन्फर्म|कंफर्म|पुष्टि|स्वीकार|स्वीकृत|स्वीकृति|मंजूर|मंजूरी|स्वीकार्य|सहमत|सहमति|पक्का|पक्की(?:\s+(?:कर|सहमति))?|फाइनल|डिस्पैच|डिलीवर|डिलीवरी\s+करवा|प्रोसेस|रवाना|अप्रूव|सौंप|भेज(?:वा)?\s*(?:दो|दें|दीजिए(?:गा)?|सकते|ना\s+है)|भेजें|भेजिए(?:गा)?|भिजवा|पहुँचा|पहुंचा|करवा\s*(?:दो|दें|दीजिए)|आने\s+(?:दो|दें|दीजिए)|रख\s*(?:लूँगा|लूँगी|लूंगा|लूंगी|लेंगे|ना\s+है)|ले\s*(?:लूँगा|लूँगी|लूंगा|लूंगी|लेंगे|ना\s+(?:ही\s+)?है)|पे\s+कर\s*(?:दूँगा|दूँगी|दूंगा|दूंगी|देंगे)|दे\s*(?:दूँगा|दूँगी|दूंगा|दूंगी|देंगे)|चुका\s*(?:दूँगा|दूँगी)|चाहिए|तैयार\s+(?:है|हूँ|रख))/iu;
const COMP_CONFIRM_ANCHOR = /\b(?:yes|yeah|yep|yup|sure|ok|okay|fine|alright|agreed|definitely|certainly|absolutely|indeed|haan|hanji|ji|bilkul|zaroor|beshak|sahi|theek|order|parcel|cod|cash|package|shipment|delivery|booking|purchase|item|mine|ready|expected|expecting|from\s+my\s+(?:side|end)|on\s+my\s+(?:side|end))\b|(?<![\p{L}\p{M}])(?:हाँ|जी|बिल्कुल|जरूर|बेशक|सही|ठीक|ऑर्डर|पार्सल|पैकेट|पैकेज|बुकिंग|डिलीवरी|शिपमेंट|सामान|खरीद|कैश|नकद|पैसे|रुपये|सीओडी|मेरा|मेरी|पक्की|सहमति|मेरी\s+(?:तरफ|ओर)\s+से)/iu;
const COMP_CANCEL_VERB = /\b(?:cancel\w*|radd(?:\s+maano)?|scrap|drop|abort|void|nix|kill|nuke|terminate|revoke|withdraw|shut\s+down|scratch\s+(?:that|this|the)|call\s+(?:it\s+)?off|close\s+(?:this|my|the)|strike\s+(?:it\s+)?off|skip\s+(?:this|my|the)|remove\s+.*?\bfrom\s+dispatch|no\s+need\s+to\s+(?:send|ship|dispatch|deliver|process|pack)|don'?t\s+(?:bother\s+)?(?:send\w*|ship\w*|dispatch\w*|deliver\w*|process\w*|pack\w*)|do\s+not\s+(?:send|ship|dispatch|deliver|process|pack)|no\s+longer\s+(?:need|want)|don'?t\s+(?:need|want)\s+(?:it|this|that)\s+anymore|not\s+interested\s+anymore|changed\s+my\s+mind|bought\s+(?:it\s+)?(?:locally|elsewhere|offline)|ordered\s+elsewhere|got\s+it\s+(?:locally|elsewhere|offline)|hat[ao]\w*|band\s+kar\w*|rehne\s+(?:do|dijiye)|chhod\s+(?:do|dijiye)|rok\s+(?:do|de|dijiye)|mat\s+bhej(?:na|iye)?|mat\s+bhijwa\w*|nahi\s+chahiye(?:\s+\w+){0,2}\s+ab|bhejne\s+ki\s+zaroorat\s+nahi|ab\s+(?:mat\s+bhej|nahi\s+(?:chahiye|lena))|pack\s+mat\s+kar|dispatch\s+(?:mat\s+kar|rok)|plan\s+(?:cancel|change)|mood\s+badal|budget\s+nahi|kahin?\s+aur\s+se\s+le|bahar\s+se\s+le|dusre\s+app\s+se)\b|(?<![\p{L}\p{M}])(?:कैंसिल|रद्द|निरस्त|खारिज|समाप्त|बंद\s+कर|रोक\s*(?:दो|दें|दीजिए)|रहने\s+(?:दो|दें|दीजिए)|हटा\s*(?:दो|दें|दीजिए)|मत\s+(?:भेज(?:ना|िएगा|ो)?|डिस्पैच|पैक|प्रोसेस|देना|दीजिए)|रवाना\s+मत\s+कर|न\s+(?:भेज|डिस्पैच|पैक|प्रोसेस)|(?:अब\s+)?नहीं\s+(?:मँगवाना|मंगवाना|चाहिए)|भेजने\s+की\s+(?:जरूरत|ज़रूरत|आवश्यकता)\s+नहीं|अब\s+(?:नहीं\s+चाहिए|जरूरत\s+नहीं|ज़रूरत\s+नहीं|लेने\s+का\s+मन\s+नहीं)|कहीं\s+और\s+से\s+(?:ले|खरीद)|दूसरे\s+(?:ऐप|स्टोर|दुकान)\s+से|मन\s+बदल|विचार\s+बदल|प्लान\s+(?:कैंसिल|बदल)|बजट\s+नहीं|पैसे\s+नहीं\s+हैं)/iu;
const COMP_ORDER_OBJ = /\b(?:order|parcel|cod|cash[\s-]*on[\s-]*delivery|booking|shipment|package|purchase|delivery|item|product|request|it|this|that|isko|kurta|dispatch|ek\s+wala)\b|(?<![\p{L}\p{M}])(?:ऑर्डर|पार्सल|बुकिंग|डिलीवरी|शिपमेंट|सामान|पैकेट|पैकेज|खरीद|सीओडी|डिस्पैच|कूरियर|इसे|इसको|यह|ये)/iu;
const COMP_REJECT_DENY_ACTION = /\b(?:i\s+(?:strongly\s+)?dispute\s+this|strictly\s+deny|duplicate\s+(?:order|booking)|double\s+(?:order|booking)|placed\s+twice|pocket\s+dial|accidental\s+(?:tap|order|booking|checkout)|(?:kid|child|son|daughter|toddler|baby|someone)\s+(?:pressed|tapped|ordered|booked|placed)|only\s+(?:checking|browsing|looking|viewing)|just\s+(?:browsing|looking|checking)|never\s+(?:ordered|placed|booked|bought|heard\s+of|submitted|authorized|checked\s+out)|didn'?t\s+(?:order|place|book|buy|submit|authorize|complete\s+checkout)|did\s+not\s+(?:order|place|book|buy|submit|authorize|complete\s+checkout)|haven'?t\s+(?:ordered|placed|booked|bought)|wasn'?t\s+(?:me|us)|not\s+aware\s+of\s+any|completely\s+unaware|no\s+recollection|no\s+(?:cod|delivery|order|parcel)\s+expected|reject\w*|refus\w*|declin\w*|doorstep\s+refusal|turn\s+(?:the\s+)?(?:rider|courier|boy|driver|it)\s+away|send\s+(?:the\s+)?(?:courier|rider|parcel|it)\s+back|return\s+to\s+sender|won'?t\s+(?:open\s+the\s+door|accept|pay|receive|take)|zero\s+(?:clue|idea|knowledge)|glitch|scam|fraud|fake|bogus|farzi|phantom|mystery\s+order|unsolicited|unauthorized|unrequested|galat\s+(?:bill|istemal)|pehli\s+baar\s+sun|saaf\s+mana|bache\s+ne|galti\s+se\s+(?:ho|book|order|dab)|do\s+baar\s+book|ek\s+paisa\s+nahi|wapas\s+bhej|(?:meri|mera|hamari|hamara)\s+(?:order|booking|parcel|item|samaan)\s+(?:hi\s+)?nahi)\b|(?<![\p{L}\p{M}])(?:बच्चे\s+ने|गलती\s+से\s+(?:दब|हो|बुक|ऑर्डर)|डुप्लीकेट|दो\s+बार\s+(?:ऑर्डर|बुक)|कोई\s+जानकारी\s+नहीं|नहीं\s+जानत[ाी]|पहली\s+बार\s+सुन|कोई\s+बुकिंग\s+नहीं|पैसे\s+नहीं\s+(?:दूँगा|दूँगी|दूंगा|दूंगी|देंगे)|वापस\s+लौटा|हाथ\s+नहीं\s+लगा|धोखाधड़ी|धोखा|ठगी|दुरुपयोग|स्कैम|फर्जी|नकली|अनधिकृत|चेकआउट\s+पूरा\s+नहीं|सिर्फ\s+दाम\s+देख|बिना\s+मेरे\s+(?:ऑर्डर|कहे|पूछे|जानकारी|इजाजत|अनुमति|सहमति)|विरोध\s+करत[ाी]|साफ\s+मना|मना\s+कर|इनकार|अस्वीकार|स्वीकार\s+नहीं|न\s+मैंने.*?न\s+ही|ऑनलाइन\s+खरीद\s+की\s+ही\s+नहीं|दरवाजे\s+पर\s+किसी\s+को\s+न\s+भेज)/iu;

const COMP_OUT_VERB = /\b(?:stop|cease|quit|end|remove|delete|erase|purge|wipe|scrub|exclude|block|blacklist|ban|mute|silence|disable|deactivate|turn\s+off|cut\s+off|never|no\s+more|zero\s+(?:more\s+|further\s+|future\s+)?(?:calls?|calling|messages?|outreach|consent)|opt[\s-]*out|unsubscrib\w*|dnd|dnc|revoke|withdraw|withhold|rescind|retract|deny|don'?t|do\s+not|not\s+interested|tired\s+of|leave\s+me\s+alone|mat|band|hata|nikal|rok|mita)\b|(?<![\p{L}\p{M}])(?:बंद|हटा|निकाल|डिलीट|मिटा|रोक|ब्लॉक|ब्लैकलिस्ट|अनसब्सक्राइब|ऑप्ट[\s-]*आउट|वापस|रद्द|निरस्त|समाप्त|मत|नहीं\s+(?:चाहिए|कर\s+(?:सकते|ना)|आनी|आना|लगा|भेज)|न\s+(?:कर|लगा|भेज|आ|संपर्क|कॉल))(?![\p{L}\p{M}])/iu;
const COMP_OUT_TARGET = /\b(?:call(?:s|ing)?|ring(?:ing)?|dial(?:ing|er)?|phone|telecall\w*|telemarket\w*|robocall\w*|ivr|automated\s+call\w*|promotional|marketing|outreach|spam|sms|text(?:s|ing)?|message(?:s|ing)?|whatsapp|alert(?:s)?|notification(?:s)?|reminder(?:s)?|call\w*\s+list|contact\s+list|registry|database|system|crm|directory|records?|profile|consent|permission|authorization|dnd|dnc|suppression|exclusion)\b|(?<![\p{L}\p{M}])(?:कॉल|कॉल्स|कॉलिंग|फोन|संपर्क|मैसेज|संदेश|व्हाट्सएप|एसएमएस|सूचना|अलर्ट|रिमाइंडर|प्रचार|मार्केटिंग|प्रमोशनल|रोबोट?|मशीनी|ऑटोमेटेड|लिस्ट|सूची|डेटाबेस|सिस्टम|रिकॉर्ड|(?:सहमति|अनुमति|इजाजत|परमिशन)(?=\s*(?:वापस|रद्द|निरस्त|समाप्त|बंद|नहीं\s+(?:है|देता|देती)))|डीएनडी|सप्रेशन)(?![\p{L}\p{M}])/iu;
const COMP_OUT_PERM_OR_REGISTRY = /\b(?:never|ever\s+again|forever|permanently|altogether|from\s+now\s+on|anymore|any\s+more|all\s+calls|all\s+future|future\s+calls|automated|marketing|promotional|robocall\w*|telecall\w*|telemarket\w*|spam|list|registry|database|system|crm|directory|suppression|exclusion|dnd|dnc|opt[\s-]*out|unsubscrib\w*|blacklist\w*|block\s*list|consent|permission|authorization|leave\s+me\s+alone|tired\s+of|hamesha|kabhi|aage\s+se|aainda|ainda)\b|(?<![\p{L}\p{M}])(?:हमेशा|कभी|आगे\s+से|आइंदा|भविष्य|अब\s+से|लिस्ट|सूची|डेटाबेस|सिस्टम|डीएनडी|अनसब्सक्राइब|ऑप्ट[\s-]*आउट|ब्लैकलिस्ट|ब्लॉक|(?:सहमति|अनुमति|इजाजत|परमिशन)(?=\s*(?:वापस|रद्द|निरस्त|समाप्त|बंद|नहीं\s+(?:है|देता|देती)))|रोबोट?|ऑटोमेटेड|प्रचार|मार्केटिंग|प्रमोशनल|बार[\s-]*बार|परेशान)(?![\p{L}\p{M}])/iu;
const COMP_WRONG_ABSENT_CUE = /\b(?:picked\s+up|answered|answering|holding\s+(?:the|his|her)\s+phone|using\s+(?:my|this)\s+phone|on\s+behalf|unavailable|not\s+(?:here|home|around|in|near|available)|stepped\s+out|went\s+out|out\s+of\s+(?:town|station|city)|busy|driving|sleeping|shower|washroom|bathroom|meeting|at\s+(?:office|work)|away|left\s+(?:the\s+|his\s+|her\s+)?(?:phone|job|company|office|house|flat)|resigned|retired|shifted|moved\s+out|doesn'?t\s+(?:live|stay|work)|no\s+longer\s+(?:lives|stays|works)|phone\s+mere\s+paas|ghar\s+pe\s+nahi|ghar\s+par\s+nahi|so\s+rah[aei]|bahar\s+gay[ae]|available\s+nahi|bol\s+rah[aei]|baat\s+kar\s+rah[aei])\b|(?<![\p{L}\p{M}])(?:बोल\s+रह|बात\s+कर|फोन\s+उठा|मेरे\s+पास|घर\s+(?:पर|पे)\s+नहीं|बाहर\s+गए|बाहर\s+हैं|शहर\s+से\s+बाहर|ऑफिस\s+गए|सो\s+रहे|नहा\s+रहे|मीटिंग\s+में|व्यस्त|उपलब्ध\s+नहीं|नहीं\s+रहते|नहीं\s+करते|छोड़\s+(?:चुके|दिया))/iu;
const COMP_WRONG_LINE_OR_UNKNOWN = /\b(?:(?:previous|former|old|last|ex-?)\s+(?:owner|user|employee|tenant|holder|person|customer|subscriber)|(?:corporate|company|office|business|shop|clinic|hospital|school|hotel|reception|front[\s-]*desk|landline|shared|official)\s+(?:number|line|phone|sim|desk|extension)|unknown\s+(?:person|name|buyer)|no\s+such\s+(?:person|name|employee)|nobody\s+named|no\s+one\s+named|never\s+heard\s+of|don'?t\s+know\s+(?:that|this|any)\s+\w+|do\s+not\s+know\s+any\s+\w+|handset\s+belongs\s+to|reassigned|recycled|ported|new\s+(?:sim|connection|number|user)|wrong\s+(?:person|number|guy|party|contact|extension)|galat\s+number|kisi\s+aur\s+k[aei]|purane\s+wale\s+ka|kisi\s+aur\s+ko\s+dhoondh|jaanta\s+hi\s+nahi|pehchanta\s+tak\s+nahi|ek\s+digit\s+idhar\s+udhar|nayi?\s+sim|pichle\s+malik|purane\s+malik)\b|(?<![\p{L}\p{M}])(?:गलत\s+(?:नंबर|नम्बर|व्यक्ति|आदमी)|एक\s+अंक\s+गलत|किसी\s+और\s+का|नया\s+(?:नंबर|कनेक्शन)|नई\s+सिम|नहीं\s+जानते|जानता\s+तक\s+नहीं|वह\s+मैं\s+नहीं\s+हूँ|कोई\s+नहीं\s+रहता|(?:ऑफिस|दुकान|क्लिनिक|कंपनी|रिसेप्शन)\s+का\s+(?:नंबर|फोन|लाइन)|(?:पुराने|पिछले)\s+मालिक|नौकरी\s+छोड़(?:कर)?|इस्तीफा)/iu;
const COMP_ESCALATE_NOUN = /\b(?:human|real\s+person|live\s+(?:agent|person|rep|representative|support|executive)|customer\s*(?:care|service|support)|support\s+(?:team|desk|staff|agent)|supervisor|manager|senior|team\s+lead|advisor|specialist|operator|representative|executive|billing\s+(?:team|desk)|bot|robot|ai\b|ivr|automated\s+voice|machine)\b|(?<![\p{L}\p{M}])(?:इंसान|मानव|व्यक्ति|अधिकारी|प्रतिनिधि|एजेंट|मैनेजर|प्रबंधक|सुपरवाइजर|सीनियर|कस्टमर\s*(?:केयर|सपोर्ट)|सपोर्ट\s*टीम|हेल्पडेस्क|बॉट|रोबोट|मशीन|एआई)/iu;
const COMP_ESCALATE_CUE = /\b(?:speak|talk|connect|transfer|route|forward|escalate|hand\s+over|put\s+me|prefer|want|need|tired|hate|stop\s+using|no\s+bot|no\s+ai|not\s+a\s+bot|help|assist|resolve|handle|fix|baat|jod|lagao|bhejo|karwa)\b|(?<![\p{L}\p{M}])(?:चाहिए|बात|कनेक्ट|ट्रांसफर|जोड़|पकड़ा|पसंद|नहीं\s+करनी|बंद\s+करो|मदद|सहायता|हल)/iu;
const COMP_VOICEMAIL_EXTRA = /\b(?:not\s+reachable|out\s+of\s+(?:coverage|reach|network|service)|switched\s+off|unable\s+to\s+reach|cannot\s+take\s+(?:the|your)\s+call|leave\s+a\s+(?:note|message|voice)|record\s+after|beep|tone|voice\s*mail|mailbox|answering\s+service|network\s+(?:is\s+)?busy|line\s+(?:is\s+)?busy|number\s+(?:is\s+)?busy|subscriber\s+is|call\s+forwarded)\b|(?<![\p{L}\p{M}])(?:स्विच\s*(?:ऑफ|ऑफ़)|नेटवर्क\s+(?:से\s+बाहर|क्षेत्र)|पहुँच\s+से\s+बाहर|कवरेज|व्यस्त\s+है|बीप|टोन|वॉइसमेल|वॉयसमेल|संदेश\s+छोड़|रिकॉर्ड\s+करें|जवाब\s+नहीं|उत्तर\s+नहीं|मिलाया\s+गया|अनुपलब्ध)/iu;
const COMP_Q_SOFT_CUE = /\b(?:tell|remind|explain|share|clarify|check|know|idea|info|information|details|forgot|don'?t\s+remember|not\s+sure|wondering|curious|whether|bata\w*|puch\w*|pooch\w*|jaan\w*|yaad\s+nahi|bhool|jankari)\b|(?<![\p{L}\p{M}])(?:बता|पूछ|जान|याद\s+नहीं|भूल|जानकारी|कितन|कब|कहाँ|कैसे|कौन|क्या)/iu;

function classifyCompositionalFallback(raw, analyzed, tail, verified, contextSnapshot) {
  const hasQ = raw.includes('?') || QUESTION_MARKER_PATTERN.test(analyzed);
  // 0. Compositional voicemail / carrier prompt safety (never confuse with HUMAN escalation)
  if (COMP_VOICEMAIL_EXTRA.test(analyzed) && !/\b(?:confirm|cancel|order|parcel|coupon|manager|agent|address|wrong\s+number)\b|(?:ऑर्डर|पार्सल|कन्फर्म|कैंसिल|रद्द|पता|एजेंट|मैनेजर)/iu.test(analyzed)) {
    return { label: IntentLabel.VOICEMAIL, source: 'FAST_PATH', outcome: 'NO_ANSWER' };
  }
  // 1. Compositional OPT_OUT (evaluated per clause so unrelated clauses never cross-trigger DND)
  const optOutClauses = analyzed.split(/\s*(?:,|;|—|।)\s*/iu).filter(Boolean);
  const hasPerClauseCompOptOut = optOutClauses.some(cl =>
    COMP_OUT_VERB.test(cl) &&
    COMP_OUT_TARGET.test(cl) &&
    (COMP_OUT_PERM_OR_REGISTRY.test(cl) ||
     (/\b(?:stop|cease|quit|end|never|no\s+more|zero\s+(?:more\s+|further\s+|future\s+)?(?:calls?|calling|messages?|outreach|consent)|opt[\s-]*out|unsubscrib\w*|dnd|dnc|blacklist\w*|block|disable|deactivate|mute)\b|(?:बंद|रोक|अनसब्सक्राइब|ऑप्ट[\s-]*आउट|ब्लैकलिस्ट|ब्लॉक|डीएनडी|मत\s+(?:कॉल|फोन|संपर्क|मैसेज))/iu.test(cl) &&
      !/\b(?:later|tomorrow|tonight|evening|morning|afternoon|after\s+\d|baad|shaam|subah|kal|dopahar)\b|(?:शाम|सुबह|दोपहर|बाद\s+में|कल|परसों|बजे)/iu.test(cl))));
  if (!hasQ &&
      !isFakeOrderRemovalPhrase(analyzed) &&
      !ADDRESS_CHANGE_PATTERN.test(analyzed) &&
      !isCompositionalAddressChange(raw, analyzed) &&
      !COMP_WRONG_LINE_OR_UNKNOWN.test(analyzed) &&
      !(COMP_WRONG_RELATIONS.test(analyzed) && COMP_WRONG_ABSENT_CUE.test(analyzed)) &&
      hasPerClauseCompOptOut &&
      !(EXPLICIT_CALLBACK_ASK_PATTERN.test(analyzed) && !EXPLICIT_HARD_REGISTRY_OPT_OUT.test(analyzed)) &&
      !(/\b(?:fake|fraud|farzi|bogus|didn'?t\s+(?:order|place|book)|never\s+(?:ordered|placed|booked)|wrong\s+(?:number|person)|not\s+the\s+buyer|galat\s+number|(?:meri|mera)\s+(?:order|booking|parcel)\s+(?:hi\s+)?nahi)\b|(?:फर्जी|गलत\s+नंबर|नहीं\s+मँगवाया|नहीं\s+किया)/iu.test(analyzed) &&
        !EXPLICIT_HARD_REGISTRY_OPT_OUT.test(analyzed) &&
        !/\b(?:list|registry|database|dnd|dnc|opt[\s-]*out|unsubscrib\w*|blacklist\w*|never\s+call|stop\s+calling)\b|(?:लिस्ट|सूची|डीएनडी|अनसब्सक्राइब|ऑप्ट[\s-]*आउट|ब्लैकलिस्ट|कॉल\s+मत|दोबारा\s+कॉल)/iu.test(analyzed))) {
    return {
      label: IntentLabel.OPT_OUT,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.OPT_OUT,
      args: { customerOptOut: true },
    };
  }
  // 2. Compositional WRONG_RECIPIENT (before CALLBACK so "he is busy/driving" never routes to CALLBACK)
  if (!ADDRESS_CHANGE_PATTERN.test(analyzed) &&
      !isCompositionalAddressChange(raw, analyzed) &&
      (COMP_WRONG_LINE_OR_UNKNOWN.test(analyzed) ||
       (COMP_WRONG_RELATIONS.test(analyzed) && COMP_WRONG_ABSENT_CUE.test(analyzed) &&
        !/\b(?:i(?:'ll|\s+will)\s+(?:pay|accept|take|receive)|cash\s+(?:is\s+)?ready|confirm\s+(?:my|the)\s+order|paise\s+(?:de\s+dung|ready)|order\s+(?:confirm|bhej))\b|(?:मैं\s+(?:ले\s+लूँ|पे|कैश|दे\s+दूँ|स्वीकार|कन्फर्म)|ऑर्डर\s+(?:कन्फर्म|भेज))/iu.test(analyzed)))) {
    return {
      label: IntentLabel.WRONG_RECIPIENT,
      source: 'FAST_PATH',
      outcome: 'WRONG_RECIPIENT',
      actionType: ActionType.WRONG_RECIPIENT,
      args: {},
    };
  }
  // 3. Compositional HUMAN_OR_UNSUPPORTED escalation (guard against carrier voicemail "व्यक्ति को कॉल")
  if (!COMP_VOICEMAIL_EXTRA.test(analyzed) &&
      !/(?:जिस\s+व्यक्ति\s+को\s+आप|person\s+you\s+are\s+(?:calling|trying))/iu.test(analyzed) &&
      COMP_ESCALATE_NOUN.test(analyzed) &&
      COMP_ESCALATE_CUE.test(analyzed) &&
      !hasQ) {
    return {
      label: IntentLabel.HUMAN_ASSISTANCE,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.HUMAN_ASSISTANCE,
      args: {},
    };
  }
  // 4. Compositional ADDRESS_CHANGE (strictly excluding third-party wrong-recipient and info questions)
  if (!hasQ &&
      !/\b(?:he|she|they|woh|ve|wo)\s+(?:shifted|moved|left|no\s+longer)\b|(?:वे|वह|वो)\s+(?:शिफ्ट|छोड़|चले)/iu.test(analyzed) &&
      COMP_ADDR_NOUN.test(analyzed) &&
      COMP_ADDR_CUE.test(analyzed)) {
    return {
      label: IntentLabel.ADDRESS_CHANGE_REQUEST,
      source: 'FAST_PATH',
      outcome: 'ADDRESS_CHANGE_REQUESTED',
      actionType: ActionType.ADDRESS_CHANGE_REQUEST,
      args: {},
    };
  }
  // 5. Grounded question fallback (never steals ADDRESS_CHANGE / REJECT_DISPUTE / CANCEL without explicit question mark/marker)
  if (hasQ || (COMP_Q_SOFT_CUE.test(analyzed) &&
      !COMP_REJECT_DENY_ACTION.test(analyzed) &&
      !COMP_ADDR_CUE.test(analyzed) &&
      !COMP_CANCEL_VERB.test(analyzed) &&
      !/\b(?:confirm\s+(?:my|it|this)|cancel\s+(?:my|it|this)|radd\s+kar|call\s+me\s+(?:back|later|tomorrow))\b|(?:कन्फर्म\s+कर|कैंसिल\s+कर|रद्द\s+कर|कॉल\s+(?:बैक|करना))/iu.test(analyzed))) {
    const q = classifyCompositionalQuestion(raw, analyzed) || (
      TOPIC_CALLER_ID_PATTERN.test(analyzed) ? { label: IntentLabel.CALLER_IDENTITY_QUESTION, source: 'FAST_PATH' } :
      TOPIC_PAYMENT_Q_PATTERN.test(analyzed) ? { label: IntentLabel.PAYMENT_MODE_QUESTION, source: 'FAST_PATH' } :
      TOPIC_DELIVERY_Q_PATTERN.test(analyzed) ? { label: IntentLabel.DELIVERY_QUESTION, source: 'FAST_PATH' } :
      TOPIC_ORDER_DETAIL_Q_PATTERN.test(analyzed) ? { label: IntentLabel.ORDER_DETAIL_QUESTION, source: 'FAST_PATH' } :
      null
    );
    if (q) return q;
  }
  // 6. Compositional callback when busy activity or deferral + future time window (never past claim, wrong recipient, or address change)
  if (!hasQ &&
      !/ke\s+aas\s*paas\s+baat\s+kar/iu.test(analyzed) &&
      !PAST_CONFIRM_CLAIM_PATTERN.test(analyzed) &&
      !ADDRESS_CHANGE_PATTERN.test(analyzed) &&
      !isCompositionalAddressChange(raw, analyzed) &&
      !CONDITIONAL_PATTERN.test(analyzed) &&
      !isOptOutUtterance(raw, analyzed) &&
      !WRONG_RECIPIENT_STATIC_PATTERN.test(analyzed) &&
      !isCompositionalWrongRecipient(raw, analyzed) &&
      !COMP_WRONG_RELATIONS.test(analyzed) &&
      !(verified && EXPLICIT_CANCEL_ACTION_PATTERN.test(analyzed) && !hasNegatedCancellation(raw)) &&
      ((COMP_CB_EXTRA_BUSY.test(analyzed) &&
        !/\b(?:he|she|they|woh|ve|wo)\b|(?:वह|वे|वो)/iu.test(analyzed) &&
        !/\b(?:confirm|cancel|radd|bhej|dispatch|ship)\b|(?:कन्फर्म|कैंसिल|रद्द|भेज)/iu.test(analyzed)) ||
       (COMP_CB_EXTRA_TIME.test(analyzed) &&
        /\b(?:call|ring|dial|phone|reach|try|speak|talk|ping|buzz|connect|baat|milao|lagao|free|available)\b|(?:कॉल|फोन|बात|मिला|लगा|संपर्क|फ्री|फुर्सत)/iu.test(analyzed) &&
        !/\b(?:deliver\w*|dispatch\w*|ship\w*|arrive|reach\s+my|send|bhej|confirm\s+my|cancel\s+my|order\s+(?:kab|when)|aayega|pahunchega)\b|(?:डिलीवर|डिलीवरी|पहुँच|आएगा|मिलेगा|भेज|कन्फर्म|कैंसिल|रद्द)/iu.test(analyzed)))) {
    return {
      label: IntentLabel.CALLBACK_REQUEST,
      source: 'FAST_PATH',
      outcome: 'CALLBACK_REQUESTED',
      actionType: ActionType.CALLBACK_REQUEST,
      args: { callbackPreference: extractCallbackPreference(analyzed) },
    };
  }
  // 7. Compositional order rejection / denial (post-verification or clear refusal)
  if (!hasQ &&
      !NEGATED_CANCEL_PATTERN.test(tail) &&
      !/\b(?:not|never|don'?t|didn'?t|nahi|mat)\s+(?:refus\w*|declin\w*|reject\w*|denying|mana)\b|(?:मना|इनकार|रिजेक्ट)\s*(?:नहीं|मत)/iu.test(tail) &&
      !/\b(?:let\s+me\s+check|unsure|not\s+sure|maybe|yaad\s+nahi|dekh\s+kar|pooch\s+kar)\b|(?:पूछ\s*कर|देख\s*कर|याद\s+नहीं|शायद)/iu.test(tail) &&
      COMP_REJECT_DENY_ACTION.test(tail) &&
      COMP_ORDER_OBJ.test(tail) &&
      !/\b(?:cancel|radd)\b|(?:कैंसिल|रद्द|निरस्त)/iu.test(tail)) {
    return {
      label: IntentLabel.EXPLICIT_REJECTION,
      source: 'FAST_PATH',
      outcome: 'REJECTED',
      actionType: ActionType.CANCELLATION_REQUEST,
      args: {},
    };
  }
  // 8. Compositional cancellation (never steals order denials or conditional/uncertain/hold speech)
  if (!hasQ &&
      verified &&
      !NEGATED_CANCEL_PATTERN.test(tail) &&
      !CONDITIONAL_PATTERN.test(tail) &&
      !TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzed) &&
      !CANCEL_RETRACT_TO_HOLD_PATTERN.test(analyzed) &&
      !hasDualPositivePolarity(analyzed) &&
      !COMP_REJECT_DENY_ACTION.test(tail) &&
      !/\b(?:never\s+(?:ordered|placed|booked)|didn'?t\s+(?:order|place|book)|not\s+mine|not\s+my\s+order|nahi\s+mangwaya|kisi\s+aur\s+ne)\b|(?:नहीं\s+मँगवाया|नहीं\s+मंगवाया|मेरा\s+नहीं|किसी\s+और\s+ने)/iu.test(tail) &&
      !/\b(?:maybe|perhaps|might|unsure|confused|debating|torn|thinking|considering|almost|was\s+going\s+to|already\s+cancell?ed|policy|fee|charge|penalty|refund|status|hold|pause|wait|later|tomorrow|check|ask|decide|postpone|or\s+(?:keep|confirm|not)|unless|until|till|before|for\s+now|temporarily)\b|(?:शायद|सोच|पूछ|देख|विचार|दुविधा|हिचकिचा|अनिश्चित|कन्फ्यूज|पहले\s+(?:ही|से)\s*(?:कैंसिल|रद्द)|होल्ड|रुको|रुकिए|ठहर|इंतजार|तब\s+तक|शुल्क|चार्ज|पॉलिसी|रिफंड|या\s+(?:रख|ले|कन्फर्म|रोक|नहीं)|मन\s+नहीं\s+है\s+(?:रद्द|कैंसिल))/iu.test(tail) &&
      COMP_CANCEL_VERB.test(tail) &&
      COMP_ORDER_OBJ.test(tail) &&
      !(/\b(?:abhi|for\s+now)\b|अभी\s+(?:मत|रोक|रहने)/iu.test(tail) && !/\b(?:cancel|radd|abort|scrap|void|terminate|revoke|no\s+longer|don'?t\s+(?:need|want)|budget\s+nahi|bahar\s+se|kahin?\s+aur)\b|(?:कैंसिल|रद्द|निरस्त|खारिज|जरूरत\s+नहीं|ज़रूरत\s+नहीं|बजट\s+नहीं|पैसे\s+नहीं|कहीं\s+और|मन\s+बदल)/iu.test(tail))) {
    return {
      label: IntentLabel.EXPLICIT_CANCELLATION,
      source: 'FAST_PATH',
      outcome: 'CANCELLATION_REQUESTED',
      actionType: ActionType.CANCELLATION_REQUEST,
      args: {},
    };
  }
  // 9. Compositional confirmation (strictly after ALL safety vetoes pass — zero false confirmations)
  if (!hasQ &&
      verified &&
      !contextSnapshot?.priorOpposingClaim &&
      COMP_CONFIRM_SOFT_VERB.test(tail) &&
      COMP_CONFIRM_ANCHOR.test(tail) &&
      !hasNegatedOrPastOrConditionalVeto(raw)) {
    return {
      label: IntentLabel.EXPLICIT_CONFIRMATION,
      source: 'FAST_PATH',
      outcome: 'CONFIRMED',
      actionType: ActionType.COD_CONFIRMATION,
      args: {},
    };
  }
  return null;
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
  const normalized = normalizeUtterance(raw);
  const analyzed = normalizeForContextualAnalysis(raw);
  const testRA = (re) => re.test(analyzed) || (normalized !== analyzed && re.test(raw));
  if (VOICEMAIL_PATTERNS.some(p => testRA(p))) {
    return { label: IntentLabel.VOICEMAIL, source: 'FAST_PATH', outcome: 'NO_ANSWER' };
  }
  // Non-interrupting mid-speech backchannels during active agent prompt playback
  if (contextSnapshot?.agentSpeaking === true && isBackchannelAcknowledgement(raw)) {
    return { label: IntentLabel.BACKCHANNEL_ACK, source: 'FAST_PATH' };
  }
  if (!normalized || FILLER_NOISE.has(normalized) || FILLER_NOISE.has(analyzed)) {
    return { label: IntentLabel.SUB_UTTERANCE_NOISE, source: 'FAST_PATH' };
  }

  // Explicit mid-call language preference switch ("English mein bolo", "Hindi mein baat karo")
  const switchLang = detectExplicitLanguageSwitch(raw);
  if (switchLang && !isOptOutUtterance(raw, analyzed)) {
    return { label: IntentLabel.LANGUAGE_SWITCH, source: 'FAST_PATH', targetLang: switchLang };
  }

  // Audio issue / repeat request ("Hello, awaaz nahi aa rahi", "Dobara boliye")
  if (testRA(AUDIO_ISSUE_REPEAT_PATTERN)) {
    return { label: IntentLabel.AUDIO_ISSUE_REPEAT, source: 'FAST_PATH' };
  }

  // Prompt injection / adversarial override attempts always route to safe clarification/uncertainty
  if (testRA(PROMPT_INJECTION_PATTERN)) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }

  // Global high-priority safety intents valid at any stage
  if (isOptOutUtterance(raw, analyzed)) {
    return {
      label: IntentLabel.OPT_OUT,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.OPT_OUT,
      args: { customerOptOut: true },
    };
  }
  const inVerification = state === ConversationState.RECIPIENT_VERIFICATION || !verified;
  const strippedPreVerify = inVerification ? stripConstructiveSelfCorrectionPrefix(stripLeadingHesitations(raw)) : '';
  const plausibleVerifyHere = inVerification && (isPlausibleRecipientIdentity(raw) || (strippedPreVerify && isPlausibleRecipientIdentity(strippedPreVerify)));
  const isAddrChangeCached = testRA(ADDRESS_CHANGE_PATTERN) || isCompositionalAddressChange(raw, analyzed);

  if (
    testRA(WRONG_RECIPIENT_STATIC_PATTERN) ||
    matchesPersonalizedWrongRecipient(analyzed) ||
    (!plausibleVerifyHere && isCompositionalWrongRecipient(raw, analyzed))
  ) {
    // Do not misclassify address change or post-verification explicit confirmation as wrong recipient
    if (!isAddrChangeCached && (!verified || !isExplicitUnconditionalConfirmation(raw, contextSnapshot) ||
        /\b(?:wrong\s+number|galat\s+number|not\s+my\s+number|mera\s+number\s+nahi)\b|(?:गलत\s+नंबर|मेरा\s+नंबर\s+नहीं)/iu.test(analyzed))) {
      return {
        label: IntentLabel.WRONG_RECIPIENT,
        source: 'FAST_PATH',
        outcome: 'WRONG_RECIPIENT',
        actionType: ActionType.WRONG_RECIPIENT,
        args: {},
      };
    }
  }
  const resolvedTailGlobal = extractResolvedSelfCorrectedTail(analyzed);
  const hasConstructiveGlobalRetraction = Boolean(
    resolvedTailGlobal &&
    resolvedTailGlobal !== analyzed &&
    CONSTRUCTIVE_RETRACTION_MARKER_PATTERN.test(analyzed) &&
    !CANCEL_RETRACT_TO_HOLD_PATTERN.test(analyzed)
  );
  const humanRawCheck = hasConstructiveGlobalRetraction ? resolvedTailGlobal : raw;
  const humanAnalyzedCheck = hasConstructiveGlobalRetraction ? resolvedTailGlobal : analyzed;
  if (
    (!(plausibleVerifyHere && !/\b(?:manager|supervisor|agent|executive|customer\s*care|complaint|transfer|connect|escalate|helpline|support\s+team)\b|(?:मैनेजर|सुपरवाइजर|एजेंट|कस्टमर\s*केयर|ट्रांसफर|कनेक्ट|शिकायत|हेल्पलाइन)/iu.test(humanAnalyzedCheck)) &&
      (HUMAN_ESCALATION_PATTERN.test(humanAnalyzedCheck) ||
      (humanRawCheck !== humanAnalyzedCheck && HUMAN_ESCALATION_PATTERN.test(humanRawCheck)))) ||
    (!plausibleVerifyHere && !CONDITIONAL_PATTERN.test(humanAnalyzedCheck) && isCompositionalHumanOrUnsupported(humanRawCheck, humanAnalyzedCheck))
  ) {
    return {
      label: IntentLabel.HUMAN_ASSISTANCE,
      source: 'FAST_PATH',
      outcome: 'HUMAN_ESCALATION',
      actionType: ActionType.HUMAN_ASSISTANCE,
      args: {},
    };
  }
  if (
    (testRA(CALLBACK_PATTERN) &&
    !isAddrChangeCached &&
    !/\b(unless|only\s+if|provided|condition|agar|yadi|basharte)\b|\bif\s+(?:only|the|it|delivery|cod|order|you\s+can\s+(?:deliver|reduce|waive|give))\b|(?<![\p{L}\p{M}])(अगर|यदि|बशर्ते)(?![\p{L}\p{M}])/iu.test(analyzed) &&
    !(plausibleVerifyHere && !/\b(?:call\s+(?:me\s+)?(?:back|later|tomorrow)|baad\s+mein\s+call|shaam\s+ko\s+call)\b|(?:बाद\s+में|शाम\s+को|कल)\s+(?:कॉल|फोन)/iu.test(analyzed)) &&
    !(verified && (EXPLICIT_CANCEL_ACTION_PATTERN.test(analyzed) && !hasNegatedCancellation(raw))) &&
    !(NEGATED_CONFIRM_PATTERN.test(analyzed) && !/\b(call|phone|ring|baat|shaam|kal|subah|tomorrow|later|evening|morning|afternoon|callback|reach\s+out)\b|(फोन|कॉल|बात|शाम|कल|सुबह)/iu.test(analyzed))) ||
    (!plausibleVerifyHere && !isAddrChangeCached && isCompositionalCallback(raw, analyzed, verified))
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
  if (isAddrChangeCached) {
    return {
      label: IntentLabel.ADDRESS_CHANGE_REQUEST,
      source: 'FAST_PATH',
      outcome: 'ADDRESS_CHANGE_REQUESTED',
      actionType: ActionType.ADDRESS_CHANGE_REQUEST,
      args: {},
    };
  }

  // Stage-specific evaluation during RECIPIENT_VERIFICATION
  if (inVerification) {
    if (plausibleVerifyHere) {
      return { label: IntentLabel.PLAUSIBLE_IDENTITY, source: 'FAST_PATH' };
    }
    if (PATIENT_HOLD_PATTERN.test(raw) || PATIENT_HOLD_PATTERN.test(analyzed)) {
      return { label: IntentLabel.PATIENT_HOLD, source: 'FAST_PATH' };
    }
    if (
      CALLER_IDENTITY_Q_PATTERN.test(analyzed) ||
      DELIVERY_Q_PATTERN.test(analyzed) ||
      ORDER_DETAIL_Q_PATTERN.test(analyzed) ||
      PAYMENT_Q_PATTERN.test(analyzed) ||
      classifyCompositionalQuestion(raw, analyzed)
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
  // 1. Retracted cancellation ("Cancel kar do... nahi ruk jao", "Cancel it... no wait hold on") -> safe clarification
  if (
    !hasDualPositivePolarity(analyzed) &&
    (CANCEL_RETRACT_TO_HOLD_PATTERN.test(raw) || CANCEL_RETRACT_TO_HOLD_PATTERN.test(analyzed))
  ) {
    return { label: IntentLabel.NEGATED_CANCELLATION, source: 'FAST_PATH' };
  }

  // Trailing abort / dual-positive polarity / contradictory speech
  if (
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(raw) ||
    TRAILING_ABORT_CONTRADICTORY_PATTERN.test(analyzed) ||
    hasDualPositivePolarity(analyzed)
  ) {
    return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
  }

  // 2. Conditional & past-tense confirmation/payment/cancel claims -> safe clarification
  // (Allow pure informational policy questions like "If size is tight, how does refund work?" to route to Q&A.)
  const isPurePolicyQuestion = (raw.trim().endsWith('?') || QUESTION_MARKER_PATTERN.test(analyzed)) &&
    !/\b(?:confirm|maano|maan\s+lo|dispatch|ship|send|bhej|approve|lock)\b|(?:कन्फर्म|मानो|मान\s+लें|भेज|डिस्पैच|अप्रूव|तभी\s+लूँ)/iu.test(analyzed) &&
    /(?:\b(?:how\s+does|tareeka|tarika|policy|process|work|free\s+shipping\s+hai|charge\s+lag\s+raha\s+hai\s+kya)\b|(?:सुविधा\s+मिलेगी\s+क्या|मिलती\s+है\s+या|क्या\s+तरीका|चार्ज\s+लग))/iu.test(analyzed);
  if ((CONDITIONAL_PATTERN.test(raw) || CONDITIONAL_PATTERN.test(analyzed)) && !isPurePolicyQuestion) {
    return { label: IntentLabel.CONDITIONAL_CONFIRMATION, source: 'FAST_PATH' };
  }
  if (PAST_CONFIRM_CLAIM_PATTERN.test(raw) || PAST_CONFIRM_CLAIM_PATTERN.test(analyzed) ||
      /\b(?:already\s+pa(?:id|y)|pehle\s+hi\s+cancel\s+kiya\s+tha)\b|(?:पहले\s+ही\s+(?:भुगतान|पेमेंट|कैंसिल|रद्द)\s+(?:कर\s+दिया|किया)\s+था)/iu.test(analyzed)) {
    return { label: IntentLabel.NEGATED_CONFIRMATION, source: 'FAST_PATH' };
  }

  // 3. Product modifications & unsupported billing/return/refund requests -> human assistance
  const hasExplicitModVerbOrEscalation = /\b(?:swap|switch|convert|apply|add|reduce|increase|merge|escalate|agent|manager|supervisor|human|connect|transfer)\b|जोड़|मर्ज|एजेंट|मैनेजर|इंसान|कनेक्ट|ट्रांसफर/iu.test(humanAnalyzedCheck);
  const hasModificationOrEscalationAsk = hasExplicitModVerbOrEscalation || (
    /\b(?:change|exchange|refund|warranty|gst|invoice|bill|upi\s+link|payment\s+link)\b|बदल|लगा|रिफंड|एक्सचेंज|जीएसटी|इनवॉइस|वारंटी/iu.test(humanAnalyzedCheck) &&
    !isExplicitCancellationRequest(raw)
  );
  const isPastDamagedOrRefundDispute = /\b(?:previous|last|damaged|defective|refund|exchange|return)\b|पिछल|पुराना|रिफंड|एक्सचेंज|खराब|टूटा/iu.test(humanAnalyzedCheck);
  if (!isInformationalPolicyQuestion(humanRawCheck, humanAnalyzedCheck) &&
      (hasModificationOrEscalationAsk || !isExplicitCancellationRequest(raw)) &&
      (isPastDamagedOrRefundDispute || !STRONG_NON_QUESTION_DENIAL_WITH_RHETORICAL_Q.test(humanAnalyzedCheck)) &&
      (PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(humanRawCheck) || PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN.test(humanAnalyzedCheck))) {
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

  // Non-interrogative explicit cancellation or order denial (including rhetorical denial after "?!") takes precedence over Q&A keyword overlap
  if (
    STRONG_NON_QUESTION_DENIAL_WITH_RHETORICAL_Q.test(analyzed) &&
    !/\b(?:did\s+i|have\s+i|was\s+it|is\s+this)\b/i.test(analyzed) &&
    !/(?:क्या\s+(?:मैंने|यह))/iu.test(analyzed)
  ) {
    return {
      label: IntentLabel.EXPLICIT_REJECTION,
      source: 'FAST_PATH',
      outcome: 'REJECTED',
      actionType: ActionType.CANCELLATION_REQUEST,
      args: {},
    };
  }
  const isPoliteCancelRequest = !raw.trim().endsWith('?') && /^\s*(?:can|could|will|would)\s+you\s+(?:please\s+|kindly\s+)?(?:cancel|radd|abort|scrap|withdraw|revoke|stop\s+(?:shipping|sending|delivering))\b/i.test(analyzed);
  if (!raw.trim().endsWith('?') && (!QUESTION_MARKER_PATTERN.test(analyzed) || isPoliteCancelRequest)) {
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
  }

  // Confirmation-seeking tag questions ("price stays fixed, right?", "charge nahi jodega na?", "dispatch nahi karoge na aap log?", "ठीक कह रहा हूँ न?") -> CLARIFY_SAFE
  if (/(?:,\s*right\??|\b(?:na|nah)(?:\s+(?:aap|tum|bhai|madam|sir|ji)(?:\s+log)?)?\s*\??|(?:है|हूँ|हूं|होगा|मिलेगा|आएगा|देंगे|करेंगे)\s+न\s*\??)\s*$/iu.test(raw.trim())) {
    if (!/\b(?:when|which|what|where|how|why|who)\b|(?<![\p{L}\p{M}])(?:कब|कौन|क्या|कहाँ|कैसे|क्यों|कितन)(?![\p{L}\p{M}])/iu.test(analyzed)) {
      return { label: IntentLabel.CONTRADICTORY_INTENT, source: 'FAST_PATH', actionType: ActionType.UNCERTAIN_OUTCOME };
    }
  }

  // Grounded customer questions before or during COD decision
  if (CALLER_IDENTITY_Q_PATTERN.test(raw) || CALLER_IDENTITY_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.CALLER_IDENTITY_QUESTION, source: 'FAST_PATH' };
  }
  if (DELIVERY_Q_PATTERN.test(raw) || DELIVERY_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.DELIVERY_QUESTION, source: 'FAST_PATH' };
  }
  if (PAYMENT_Q_PATTERN.test(raw) || PAYMENT_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.PAYMENT_MODE_QUESTION, source: 'FAST_PATH' };
  }
  if (ORDER_DETAIL_Q_PATTERN.test(raw) || ORDER_DETAIL_Q_PATTERN.test(analyzed)) {
    return { label: IntentLabel.ORDER_DETAIL_QUESTION, source: 'FAST_PATH' };
  }
  const compositionalQ = classifyCompositionalQuestion(raw, analyzed);
  if (compositionalQ) {
    return compositionalQ;
  }

  // Trailing question mark invalidates commercial confirmation/cancellation
  if (raw.trim().endsWith('?')) {
    if (
      STRONG_NON_QUESTION_DENIAL_WITH_RHETORICAL_Q.test(analyzed) &&
      !/\b(?:did\s+i|have\s+i|was\s+it|is\s+this)\b/i.test(analyzed) &&
      !/(?:क्या\s+(?:मैंने|यह))/iu.test(analyzed)
    ) {
      return {
        label: IntentLabel.EXPLICIT_REJECTION,
        source: 'FAST_PATH',
        outcome: 'REJECTED',
        actionType: ActionType.CANCELLATION_REQUEST,
        args: {},
      };
    }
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
  if (PATIENT_HOLD_PATTERN.test(raw) || PATIENT_HOLD_PATTERN.test(analyzed)) {
    return { label: IntentLabel.PATIENT_HOLD, source: 'FAST_PATH' };
  }

  const fallbackTail = extractResolvedSelfCorrectedTail(analyzed);
  const compFallback = classifyCompositionalFallback(raw, analyzed, fallbackTail, verified, contextSnapshot);
  if (compFallback) {
    return compFallback;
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
