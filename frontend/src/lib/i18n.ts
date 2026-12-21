/* ========================================================================
   i18n (Frontend Design Specification §17).

   All visible game strings live in translation files with English as the
   source of truth and fallback. Long-form informational dialogs (rules,
   fairness explainers, operator console) stay in English by design.
   ======================================================================== */

export type Locale = "en" | "hi" | "te";

export const LOCALES: Record<Locale, string> = {
  en: "English",
  hi: "हिन्दी",
  te: "తెలుగు",
};

// Translation keys (flat, dot-notation paths)
export type TranslationKey = 
  | "header.rules"
  | "header.fairness"
  | "header.admin"
  | "header.download"
  | "header.download_apk"
  | "header.sound"
  | "header.language"
  | "header.connected"
  | "header.disconnected"
  | "status.WAITING"
  | "status.BETTING"
  | "status.FLYING"
  | "status.CRASHED"
  | "status.SETTLING"
  | "canvas.placeBets"
  | "canvas.flying"
  | "canvas.flewAway"
  | "canvas.waiting"
  | "history.empty"
  | "bet.tab.bet"
  | "bet.tab.auto"
  | "bet.place"
  | "bet.cancel"
  | "bet.cashout"
  | "bet.nextRound"
  | "bet.waiting"
  | "bet.disconnected"
  | "bet.autoCashoutAt"
  | "bet.stakeAria"
  | "bet.autoTargetAria"
  | "bet.stakeRange"
  | "bet.insufficient"
  | "feed.all"
  | "feed.mine"
  | "feed.top"
  | "feed.bets"
  | "feed.staked"
  | "feed.emptyAll"
  | "feed.emptyMine"
  | "feed.emptyTop"
  | "feed.panel"
  | "feed.bet"
  | "chat.title"
  | "chat.hello"
  | "chat.placeholder"
  | "chat.send"
  | "app.reconnecting"
  | "toast.cashedOut"
  | "toast.autoStopped"
  | "bet.autoCashoutInvalid"
  | "bet.autoBet"
  | "bet.autoRounds"
  | "bet.balanceBelow"
  | "bet.singleWinAbove"
  | "bet.lossLimit"
  | "bet.startAuto"
  | "bet.stopAuto"
  | "bet.autoActive"
  | "bet.autoRoundsInvalid"
  | "bet.autoRuleInvalid"
  | "bet.autoAlreadyActive";

/** Backwards-compatible alias used by the translation hook. */
export type MessageKey = TranslationKey;

const en: Record<TranslationKey, string> = {
  "header.rules": "Rules",
  "header.fairness": "Fairness",
  "header.admin": "Admin",
  "header.download": "Download",
  "header.download_apk": "Download APK",
  "header.sound": "Sound",
  "header.language": "Language",
  "header.connected": "Connected",
  "header.disconnected": "Disconnected",

  "status.WAITING": "WAITING",
  "status.BETTING": "PLACE YOUR BETS",
  "status.FLYING": "FLYING",
  "status.CRASHED": "FLEW AWAY",
  "status.SETTLING": "SETTLING",

  "canvas.placeBets": "Place your bets",
  "canvas.flying": "Flying…",
  "canvas.flewAway": "FLEW AWAY!",
  "canvas.waiting": "Waiting for next round",

  "history.empty": "No rounds yet",

  "bet.tab.bet": "Bet",
  "bet.tab.auto": "Auto",
  "bet.place": "BET {amount}",
  "bet.cancel": "CANCEL",
  "bet.cashout": "CASH OUT {amount}",
  "bet.nextRound": "BET NEXT ROUND",
  "bet.waiting": "WAITING…",
  "bet.disconnected": "DISCONNECTED",
  "bet.autoCashoutAt": "Auto cash out at",
  "bet.stakeAria": "Panel {panel} stake",
  "bet.autoTargetAria": "Panel {panel} auto cash-out target",
  "bet.stakeRange": "Stake must be {min} – {max}",
  "bet.insufficient": "Insufficient balance",

  "feed.all": "All bets",
  "feed.mine": "My bets",
  "feed.top": "Top",
  "feed.bets": "{count} bets",
  "feed.staked": "Staked {amount}",
  "feed.emptyAll": "No bets yet this round",
  "feed.emptyMine": "You have no bets this round",
  "feed.emptyTop": "No wins yet",
  "feed.panel": "Panel #{panel}",
  "feed.bet": "bet",

  "chat.title": "Chat",
  "chat.hello": "Say hello to the room…",
  "chat.placeholder": "Type a message…",
  "chat.send": "Send",

  "app.reconnecting": "RECONNECTING…",

  "toast.cashedOut": "Cashed out at {mult}x → {payout}",
  "toast.autoStopped": "Auto-bet stopped (panel {panel}): {reason}",
  "bet.autoCashoutInvalid": "Auto cash-out must be above 1.00x",
  "bet.autoBet": "Auto bet",
  "bet.autoRounds": "Rounds",
  "bet.balanceBelow": "Stop if balance below",
  "bet.singleWinAbove": "Stop after single win above",
  "bet.lossLimit": "Total loss limit",
  "bet.startAuto": "START AUTO",
  "bet.stopAuto": "STOP AUTO",
  "bet.autoActive": "Auto play active on panel {panel}",
  "bet.autoRoundsInvalid": "Rounds must be a whole number above 0",
  "bet.autoRuleInvalid": "Stop-rule amounts must be positive numbers",
  "bet.autoAlreadyActive": "Auto play is already active on this panel",
};

const hi: Record<TranslationKey, string> = {
  "header.rules": "नियम",
  "header.fairness": "निष्पक्षता",
  "header.admin": "एडमिन",
  "header.download": "डाउनलोड",
  "header.download_apk": "डाउनलोड एपीके",
  "header.sound": "ध्वनि",
  "header.language": "भाषा",
  "header.connected": "जुड़ा हुआ",
  "header.disconnected": "डिस्कनेक्ट",

  "status.WAITING": "प्रतीक्षा",
  "status.BETTING": "अपनी बाज़ी लगाएं",
  "status.FLYING": "उड़ान में",
  "status.CRASHED": "उड़ गया",
  "status.SETTLING": "निपटान",

  "canvas.placeBets": "अपनी बाज़ी लगाएं",
  "canvas.flying": "उड़ान में…",
  "canvas.flewAway": "उड़ गया!",
  "canvas.waiting": "अगले राउंड की प्रतीक्षा",

  "history.empty": "अभी कोई राउंड नहीं",

  "bet.tab.bet": "बाज़ी",
  "bet.tab.auto": "ऑटो",
  "bet.place": "बाज़ी {amount}",
  "bet.cancel": "रद्द करें",
  "bet.cashout": "नकद निकालें {amount}",
  "bet.nextRound": "अगले राउंड में बाज़ी",
  "bet.waiting": "प्रतीक्षा…",
  "bet.disconnected": "डिस्कनेक्ट",
  "bet.autoCashoutAt": "ऑटो कैश आउट",
  "bet.stakeAria": "पैनल {panel} बाज़ी राशि",
  "bet.autoTargetAria": "पैनल {panel} ऑटो कैश आउट लक्ष्य",
  "bet.stakeRange": "बाज़ी {min} – {max} के बीच होनी चाहिए",
  "bet.insufficient": "अपर्याप्त शेष राशि",

  "feed.all": "सभी बाज़ियाँ",
  "feed.mine": "मेरी बाज़ियाँ",
  "feed.top": "टॉप",
  "feed.bets": "{count} बाज़ियाँ",
  "feed.staked": "बाज़ी राशि {amount}",
  "feed.emptyAll": "इस राउंड में अभी कोई बाज़ी नहीं",
  "feed.emptyMine": "इस राउंड में आपकी कोई बाज़ी नहीं",
  "feed.emptyTop": "अभी कोई जीत नहीं",
  "feed.panel": "पैनल #{panel}",
  "feed.bet": "बाज़ी",

  "chat.title": "चैट",
  "chat.hello": "कमरे को नमस्ते कहें…",
  "chat.placeholder": "संदेश लिखें…",
  "chat.send": "भेजें",

  "app.reconnecting": "फिर से जुड़ रहे हैं…",

  "toast.cashedOut": "{mult}x पर नकद निकाला → {payout}",
  "toast.autoStopped": "ऑटो-बाज़ी रुकी (पैनल {panel}): {reason}",
  "bet.autoCashoutInvalid": "ऑटो कैश आउट 1.00x से अधिक होना चाहिए",
  "bet.autoBet": "ऑटो बाज़ी",
  "bet.autoRounds": "राउंड",
  "bet.balanceBelow": "शेष राशि इससे कम होने पर रोकें",
  "bet.singleWinAbove": "एक जीत इससे अधिक होने पर रोकें",
  "bet.lossLimit": "कुल नुकसान सीमा",
  "bet.startAuto": "ऑटो शुरू करें",
  "bet.stopAuto": "ऑटो रोकें",
  "bet.autoActive": "पैनल {panel} पर ऑटो प्ले सक्रिय है",
  "bet.autoRoundsInvalid": "राउंड 0 से अधिक पूर्ण संख्या होने चाहिए",
  "bet.autoRuleInvalid": "स्टॉप-नियम राशि धनात्मक संख्या होनी चाहिए",
  "bet.autoAlreadyActive": "इस पैनल पर ऑटो प्ले पहले से सक्रिय है",
};

const te: Record<TranslationKey, string> = {
  "header.rules": "నియమాలు",
  "header.fairness": "న్యాయత్వం",
  "header.admin": "అడ్మిన్",
  "header.download": "డౌన్‌లోడ్",
  "header.download_apk": "APK డౌన్‌లోడ్",
  "header.sound": "ధ్వని",
  "header.language": "భాష",
  "header.connected": "కనెక్ట్ అయింది",
  "header.disconnected": "డిస్‌కనెక్ట్ అయింది",
  "bet.autoCashoutAt": "ఆటో క్యాష్ అవుట్ సమయం",
  "bet.stakeAria": "ప్యానెల్ {panel} పందెం",
  "bet.autoTargetAria": "ప్యానెల్ {panel} ఆటో క్యాష్ అవుట్ లక్ష్యం",
  "bet.stakeRange": "పందెం {min} – {max} మధ్య ఉండాలి",
  "bet.insufficient": "సరిపోని బ్యాలెన్స్",

  "status.WAITING": "వేచి ఉంది",
  "status.BETTING": "మీ పందెం వేయండి",
  "status.FLYING": "ఎగురుతోంది",
  "status.CRASHED": "ఎగిరిపోయింది",
  "status.SETTLING": "పరిష్కారం",

  "canvas.placeBets": "మీ పందెం వేయండి",
  "canvas.flying": "ఎగురుతోంది…",
  "canvas.flewAway": "ఎగిరిపోయింది!",
  "canvas.waiting": "తదుపరి రౌండ్ కోసం వేచి ఉంది",

  "history.empty": "ఇంకా రౌండ్‌లు లేవు",

  "bet.tab.bet": "పందెం",
  "bet.tab.auto": "ఆటో",
  "bet.place": "పందెం {amount}",
  "bet.cancel": "రద్దు చేయి",
  "bet.cashout": "క్యాష్ అవుట్ {amount}",
  "bet.nextRound": "తదుపరి రౌండ్‌లో పందెం",
  "bet.waiting": "వేచి ఉంది…",
  "bet.disconnected": "డిస్‌కనెక్ట్ అయింది",

  "feed.all": "అన్ని పందెాలు",
  "feed.mine": "నా పందెాలు",
  "feed.top": "టాప్",
  "feed.bets": "{count} పందెాలు",
  "feed.staked": "పందెం {amount}",
  "feed.emptyAll": "ఈ రౌండ్‌లో ఇంకా పందెాలు లేవు",
  "feed.emptyMine": "ఈ రౌండ్‌లో మీ పందెాలు లేవు",
  "feed.emptyTop": "ఇంకా గెలుపులు లేవు",
  "feed.panel": "ప్యానెల్ #{panel}",
  "feed.bet": "పందెం",

  "chat.title": "చాట్",
  "chat.hello": "గదికి హాయ్ చెప్పండి…",
  "chat.placeholder": "సందేశం టైప్ చేయండి…",
  "chat.send": "పంపు",

  "app.reconnecting": "మళ్లీ కనెక్ట్ అవుతోంది…",

  "toast.cashedOut": "{mult}x వద్ద క్యాష్ అవుట్ → {payout}",
  "toast.autoStopped": "ఆటో-పందెం ఆగింది (ప్యానెల్ {panel}): {reason}",
  "bet.autoCashoutInvalid": "ఆటో క్యాష్ అవుట్ 1.00x కంటే ఎక్కువ ఉండాలి",
  "bet.autoBet": "ఆటో పందెం",
  "bet.autoRounds": "రౌండ్లు",
  "bet.balanceBelow": "బ్యాలెన్స్ దీని కంటే తక్కువైతే ఆపండి",
  "bet.singleWinAbove": "ఒక గెలుపు దీని కంటే ఎక్కువైతే ఆపండి",
  "bet.lossLimit": "మొత్తం నష్ట పరిమితి",
  "bet.startAuto": "ఆటో ప్రారంభించు",
  "bet.stopAuto": "ఆటో ఆపు",
  "bet.autoActive": "ప్యానెల్ {panel}లో ఆటో ప్లే క్రియాశీలంగా ఉంది",
  "bet.autoRoundsInvalid": "రౌండ్లు 0 కంటే ఎక్కువ పూర్ణ సంఖ్యలు ఉండాలి",
  "bet.autoRuleInvalid": "ఆపు-నియమాల మొత్తాలు సానుకూల సంఖ్యలు ఉండాలి",
  "bet.autoAlreadyActive": "ఈ ప్యానెల్‌లో ఆటో ప్లే ఇప్పటికే క్రియాశీలంగా ఉంది",
};

const messages: Record<Locale, Record<TranslationKey, string>> = { en, hi, te };

export function translate(
  locale: Locale,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const template = messages[locale]?.[key] ?? messages.en[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    vars[name] !== undefined ? String(vars[name]) : `{${name}}`,
  );
}

/** BCP-47 locale for Intl formatting. */
export function intlLocale(locale: Locale): string {
  switch (locale) {
    case "hi": return "hi-IN";
    case "te": return "te-IN";
    default: return "en-IN";
  }
}

/** Check if a value is a valid locale. */
export function isLocale(value: string | null | undefined): value is Locale {
  return value === "en" || value === "hi" || value === "te";
}