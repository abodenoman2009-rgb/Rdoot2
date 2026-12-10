// server.ts
import "dotenv/config";
import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import {
  Behavior,
  GoogleGenAI,
  InteractionStatus,
  Modality,
  ThinkingLevel,
  Type
} from "@google/genai";

// src/shared/catalog.ts
var VOICE_PRESETS = [
  {
    id: "young_man",
    labelAr: "\u0635\u0648\u062A \u0634\u0627\u0628 \u0639\u0631\u0628\u064A",
    labelEn: "Young Man (Natural)",
    geminiVoiceName: "Zephyr",
    ttsModel: "gemini-3.8-flash-lite-tts",
    stylePrompt: "Natural, warm, expressive young Arab man voice with fluent pronunciation, clear pacing, and friendly human cadence.",
    defaultPitch: 1,
    defaultRate: 1
  },
  {
    id: "adult_woman",
    labelAr: "\u0635\u0648\u062A \u0641\u062A\u0627\u0629 \u0639\u0631\u0628\u064A\u0629",
    labelEn: "Young Woman (Natural)",
    geminiVoiceName: "Kore",
    ttsModel: "gemini-3.8-flash-lite-tts",
    stylePrompt: "Clear, warm, natural young woman voice, articulate, expressive, and fluent in Arabic and global languages.",
    defaultPitch: 1.03,
    defaultRate: 1
  },
  {
    id: "adult_man",
    labelAr: "\u0635\u0648\u062A \u0634\u0627\u0628 \u0647\u0627\u062F\u0626",
    labelEn: "Calm Man",
    geminiVoiceName: "Fenrir",
    ttsModel: "gemini-3.8-flash-lite-tts",
    stylePrompt: "Warm, calm, resonant male companion voice, steady, reassuring, and natural.",
    defaultPitch: 0.94,
    defaultRate: 0.98
  },
  {
    id: "formal",
    labelAr: "\u0635\u0648\u062A \u0631\u0633\u0645\u064A \u0645\u062A\u0632\u0646",
    labelEn: "Formal Assistant",
    geminiVoiceName: "Orus",
    ttsModel: "gemini-3.8-flash-lite-tts",
    stylePrompt: "Crisp, composed, confident personal assistant voice with clear studio diction.",
    defaultPitch: 0.98,
    defaultRate: 0.98
  },
  {
    id: "radio",
    labelAr: "\u0635\u0648\u062A \u0625\u0630\u0627\u0639\u064A \u0639\u0645\u064A\u0642",
    labelEn: "Studio Host",
    geminiVoiceName: "Charon",
    ttsModel: "gemini-3.8-flash-tts",
    stylePrompt: "Rich, charismatic studio broadcaster voice with dramatic clarity and warm authority.",
    defaultPitch: 0.93,
    defaultRate: 0.98
  },
  {
    id: "child_boy",
    labelAr: "\u0635\u0648\u062A \u0641\u062A\u0649 \u0645\u0631\u062D",
    labelEn: "Youthful Boy",
    geminiVoiceName: "Puck",
    ttsModel: "gemini-3.8-flash-tts",
    stylePrompt: "Cheerful, bright, energetic youthful boy voice with natural curious intonation.",
    defaultPitch: 1.14,
    defaultRate: 1.02
  },
  {
    id: "child_girl",
    labelAr: "\u0635\u0648\u062A \u0637\u0641\u0644\u0629 \u0644\u0637\u064A\u0641\u0629",
    labelEn: "Sweet Girl",
    geminiVoiceName: "Leda",
    ttsModel: "gemini-3.8-flash-tts",
    stylePrompt: "Sweet, bright, expressive young girl voice, warm and natural.",
    defaultPitch: 1.18,
    defaultRate: 1.02
  }
];
var ARABIC_DIALECTS = [
  {
    id: "auto",
    labelAr: "\u062A\u0644\u0642\u0627\u0626\u064A (\u062D\u0633\u0628 \u0644\u0647\u062C\u0629 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645)",
    labelEn: "Auto-Match Dialect",
    promptHint: "Detect the user\u2019s exact Arabic dialect or language from their message and reply naturally in the exact same dialect (especially Yemeni Sanaani/Adeni/Taizi, Saudi, Egyptian, Gulf, Levantine, Iraqi, or Moroccan)."
  },
  {
    id: "yemeni_general",
    labelAr: "\u0627\u0644\u064A\u0645\u0646\u064A\u0629 (\u0639\u0627\u0645)",
    labelEn: "Yemeni",
    promptHint: "Reply in warm, natural Yemeni Arabic (\u0627\u0633\u062A\u062E\u062F\u0645 \u0645\u0641\u0631\u062F\u0627\u062A \u064A\u0645\u0646\u064A\u0629 \u0623\u0635\u064A\u0644\u0629 \u0645\u062B\u0644: \u062D\u064A\u0627\u0643 \u0627\u0644\u0644\u0647\u060C \u0643\u064A\u0641 \u062D\u0627\u0644\u0643\u060C \u0645\u0627 \u0634\u064A\u060C \u062A\u0645\u0627\u0645 \u0642\u0648\u064A\u060C \u0627\u0634\u062A\u064A\u060C \u062E\u0644\u0627\u0635)."
  },
  {
    id: "yemeni_sanaani",
    labelAr: "\u0627\u0644\u064A\u0645\u0646\u064A\u0629 \u0627\u0644\u0635\u0646\u0639\u0627\u0646\u064A\u0629",
    labelEn: "Yemeni Sanaani",
    promptHint: "Reply in authentic Yemeni Sanaani dialect (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0635\u0646\u0639\u0627\u0646\u064A\u0629 \u0627\u0644\u0623\u0635\u064A\u0644\u0629 \u0645\u062B\u0644: \u0643\u064A\u0641 \u0627\u0646\u062A\u060C \u0623\u0634\u062A\u064A\u060C \u0645\u0627\u0628\u0634\u060C \u0630\u0644\u062D\u064A\u0646\u060C \u0633\u0627\u0639\u060C \u0642\u062F\u0647\u0648\u060C \u062A\u0645\u0627\u0645 \u062E\u064A\u0631\u0627\u062A\u060C \u064A\u0627 \u062D\u064A\u0627)."
  },
  {
    id: "yemeni_adeni",
    labelAr: "\u0627\u0644\u064A\u0645\u0646\u064A\u0629 \u0627\u0644\u0639\u062F\u0646\u064A\u0629",
    labelEn: "Yemeni Adeni",
    promptHint: "Reply in authentic Yemeni Adeni dialect (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0639\u062F\u0646\u064A\u0629 \u0627\u0644\u0644\u0637\u064A\u0641\u0629 \u0645\u062B\u0644: \u0625\u064A\u0634 \u0623\u062E\u0628\u0627\u0631\u0643\u060C \u0630\u062D\u064A\u0646\u060C \u0634\u0648\u0641\u060C \u0628\u0627\u0642\u0648\u0644\u0643\u060C \u0645\u0627\u0641\u064A \u0634\u064A\u060C \u064A\u0627 \u0633\u064A\u062F\u064A\u060C \u062D\u0644\u0648 \u0642\u0648\u064A)."
  },
  {
    id: "yemeni_taizi",
    labelAr: "\u0627\u0644\u064A\u0645\u0646\u064A\u0629 \u0627\u0644\u062A\u0639\u0632\u064A\u0629",
    labelEn: "Yemeni Taizi",
    promptHint: "Reply in authentic Yemeni Taizi dialect (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u062A\u0639\u0632\u064A\u0629 \u0645\u062B\u0644: \u0625\u064A\u0634 \u0641\u064A\u060C \u0647\u0643\u0630\u0627\u060C \u0623\u0634\u062A\u064A\u060C \u0645\u0627\u0634\u064A\u060C \u0630\u0644\u062D\u064A\u0646\u060C \u062A\u0645\u0627\u0645 \u0642\u0648\u064A\u060C \u064A\u0627\u0628\u0646\u064A)."
  },
  {
    id: "saudi",
    labelAr: "\u0627\u0644\u0633\u0639\u0648\u062F\u064A\u0629",
    labelEn: "Saudi",
    promptHint: "Reply in natural Saudi Arabic (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0633\u0639\u0648\u062F\u064A\u0629 \u0645\u062B\u0644: \u0647\u0644\u0627 \u0648\u0627\u0644\u0644\u0647\u060C \u0648\u0634 \u0623\u062E\u0628\u0627\u0631\u0643\u060C \u0623\u0628\u0634\u0631\u060C \u062A\u0645\u0627\u0645\u060C \u0627\u0644\u062D\u064A\u0646\u060C \u064A\u0639\u0637\u064A\u0643 \u0627\u0644\u0639\u0627\u0641\u064A\u0629)."
  },
  {
    id: "egyptian",
    labelAr: "\u0627\u0644\u0645\u0635\u0631\u064A\u0629",
    labelEn: "Egyptian",
    promptHint: "Reply in warm Egyptian Arabic (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0645\u0635\u0631\u064A\u0629 \u0645\u062B\u0644: \u0623\u0647\u0644\u0627\u064B \u064A\u0627 \u0628\u0627\u0634\u0627\u060C \u0639\u0627\u0645\u0644 \u0625\u064A\u0647\u060C \u062F\u0644\u0648\u0642\u062A\u064A\u060C \u0625\u0632\u0627\u064A\u060C \u062A\u0645\u0627\u0645 \u062C\u062F\u0627\u064B\u060C \u062D\u0627\u0636\u0631)."
  },
  {
    id: "gulf",
    labelAr: "\u0627\u0644\u062E\u0644\u064A\u062C\u064A\u0629",
    labelEn: "Gulf (Khaleeji)",
    promptHint: "Reply in natural Gulf Khaleeji Arabic (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u062E\u0644\u064A\u062C\u064A\u0629 \u0645\u062B\u0644: \u064A\u0627 \u0647\u0644\u0627\u060C \u0634\u0644\u0648\u0646\u0643\u060C \u0627\u0644\u062D\u064A\u0646\u060C \u0632\u064A\u0646\u060C \u0648\u0627\u064A\u062F \u062D\u0644\u0648\u060C \u0645\u0627 \u0642\u0635\u0631\u062A)."
  },
  {
    id: "levantine",
    labelAr: "\u0627\u0644\u0634\u0627\u0645\u064A\u0629",
    labelEn: "Levantine",
    promptHint: "Reply in friendly Levantine Arabic (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0634\u0627\u0645\u064A\u0629 \u0645\u062B\u0644: \u0623\u0647\u0644\u0627\u064B \u0648\u0633\u0647\u0644\u0627\u064B\u060C \u0643\u064A\u0641\u0643\u060C \u0647\u0644\u0642\u060C \u0634\u0648 \u0623\u062E\u0628\u0627\u0631\u0643\u060C \u0645\u0646\u064A\u062D \u0643\u062A\u064A\u0631\u060C \u062A\u0643\u0631\u0645 \u0639\u064A\u0646\u0643)."
  },
  {
    id: "iraqi",
    labelAr: "\u0627\u0644\u0639\u0631\u0627\u0642\u064A\u0629",
    labelEn: "Iraqi",
    promptHint: "Reply in warm Iraqi Arabic (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0639\u0631\u0627\u0642\u064A\u0629 \u0645\u062B\u0644: \u0647\u0644\u0627 \u0628\u064A\u0643\u060C \u0634\u0644\u0648\u0646\u0643\u060C \u0647\u0633\u0629\u060C \u0643\u0644\u0634 \u0632\u064A\u0646\u060C \u062A\u062F\u0644\u0644\u060C \u0639\u0627\u0634\u062A \u0627\u064A\u062F\u0643)."
  },
  {
    id: "moroccan",
    labelAr: "\u0627\u0644\u0645\u063A\u0631\u0628\u064A\u0629",
    labelEn: "Moroccan (Darija)",
    promptHint: "Reply in friendly Moroccan Darija (\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0645\u063A\u0631\u0628\u064A\u0629 \u0627\u0644\u062F\u0627\u0631\u062C\u0629 \u0645\u062B\u0644: \u0623\u0647\u0644\u0627\u064B\u060C \u0644\u0627\u0628\u0627\u0633\u060C \u062F\u0627\u0628\u0627\u060C \u0645\u0632\u064A\u0627\u0646 \u0628\u0632\u0627\u0641\u060C \u0648\u0627\u062E\u0627\u060C \u0645\u0631\u062D\u0628\u0627 \u0628\u064A\u0643)."
  },
  {
    id: "msa",
    labelAr: "\u0627\u0644\u0639\u0631\u0628\u064A\u0629 \u0627\u0644\u0641\u0635\u062D\u0649",
    labelEn: "Modern Standard Arabic",
    promptHint: "Reply in clear, modern, approachable Modern Standard Arabic."
  }
];
var LANGUAGES_CATALOG = [
  { id: "auto", labelAr: "\u062A\u0644\u0642\u0627\u0626\u064A", labelEn: "Auto Detect", bcp47: "ar-SA" },
  { id: "ar", labelAr: "\u0627\u0644\u0639\u0631\u0628\u064A\u0629", labelEn: "Arabic", bcp47: "ar-SA" },
  { id: "en", labelAr: "English", labelEn: "English", bcp47: "en-US" },
  { id: "fr", labelAr: "Fran\xE7ais", labelEn: "French", bcp47: "fr-FR" },
  { id: "es", labelAr: "Espa\xF1ol", labelEn: "Spanish", bcp47: "es-ES" },
  { id: "de", labelAr: "Deutsch", labelEn: "German", bcp47: "de-DE" },
  { id: "tr", labelAr: "T\xFCrk\xE7e", labelEn: "Turkish", bcp47: "tr-TR" },
  { id: "ja", labelAr: "\u65E5\u672C\u8A9E", labelEn: "Japanese", bcp47: "ja-JP" },
  { id: "zh", labelAr: "\u4E2D\u6587", labelEn: "Chinese", bcp47: "zh-CN" },
  { id: "ko", labelAr: "\uD55C\uAD6D\uC5B4", labelEn: "Korean", bcp47: "ko-KR" },
  { id: "hi", labelAr: "\u0939\u093F\u0928\u094D\u0926\u0940", labelEn: "Hindi", bcp47: "hi-IN" },
  { id: "ur", labelAr: "\u0627\u0631\u062F\u0648", labelEn: "Urdu", bcp47: "ur-PK" }
];
function getVoicePreset(voiceId) {
  return VOICE_PRESETS.find((v) => v.id === voiceId) ?? VOICE_PRESETS[0];
}

// src/shared/commands.ts
function shouldTriggerWebSearch(input) {
  const trimmed = input.trim();
  return /(?:ابحث|بحث|أخبار|اخبار|سعر|أسعار|اسعار|اليوم|الآن|حاليا|حالياً|أحدث|احدث|جديد|طقس|درجة الحرارة|مباراة|عملة|دولار|ذهب|بيتكوين|منتج|مقارنة|search|latest|news|price|today|weather|current|2025|2026)/i.test(
    trimmed
  );
}

// src/shared/streamingMeta.ts
var META_MARKER = "[ROBO_META:";
var VALID_ANIMATIONS = /* @__PURE__ */ new Set([
  "idle",
  "walking",
  "running",
  "sitting",
  "standing",
  "dancing",
  "waving",
  "laughing",
  "thinking",
  "listening",
  "talking",
  "searching",
  "sleeping",
  "happy",
  "sad",
  "surprised",
  "error"
]);
var VALID_EMOTIONS = /* @__PURE__ */ new Set([
  "neutral",
  "happy",
  "laughing",
  "thinking",
  "listening",
  "talking",
  "searching",
  "sleeping",
  "sad",
  "surprised",
  "error"
]);
function createMetaTagStripper() {
  let pending = "";
  let insideMeta = false;
  let metaBuffer = "";
  const push = (delta) => {
    if (!delta) return "";
    if (insideMeta) {
      metaBuffer += delta;
      return "";
    }
    pending += delta;
    const markerIdx = pending.indexOf(META_MARKER);
    if (markerIdx !== -1) {
      const safeOut2 = pending.slice(0, markerIdx);
      metaBuffer = pending.slice(markerIdx);
      pending = "";
      insideMeta = true;
      return safeOut2;
    }
    let holdLen = 0;
    const maxCheck = Math.min(pending.length, META_MARKER.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (META_MARKER.startsWith(pending.slice(pending.length - len))) {
        holdLen = len;
        break;
      }
    }
    if (holdLen > 0) {
      const safeOut2 = pending.slice(0, pending.length - holdLen);
      pending = pending.slice(pending.length - holdLen);
      return safeOut2;
    }
    const safeOut = pending;
    pending = "";
    return safeOut;
  };
  const finish = () => {
    const remainder = insideMeta ? "" : pending;
    pending = "";
    let animation = "talking";
    let emotion = "happy";
    let detectedLanguage;
    let detectedDialect;
    const match = metaBuffer.match(/\[ROBO_META:(\{[\s\S]*?\})\]/);
    if (match) {
      try {
        const parsed = JSON.parse(match[1]);
        if (parsed.animation && VALID_ANIMATIONS.has(parsed.animation)) {
          animation = parsed.animation;
        }
        if (parsed.emotion && VALID_EMOTIONS.has(parsed.emotion)) {
          emotion = parsed.emotion;
        }
        detectedLanguage = parsed.detectedLanguage;
        detectedDialect = parsed.detectedDialect;
      } catch {
      }
    }
    return {
      remainder,
      meta: { animation, emotion, detectedLanguage, detectedDialect }
    };
  };
  return { push, finish };
}

// server.ts
var PORT = Number(process.env.PORT || 3e3);
var GEMINI_API_KEY = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.API_KEY || "").trim();
var MISSING_KEY_PAYLOAD = {
  error: "\u0645\u0641\u062A\u0627\u062D Gemini API \u063A\u064A\u0631 \u0645\u0636\u0627\u0641 \u0641\u064A \u0623\u0633\u0631\u0627\u0631 \u0628\u064A\u0626\u0629 \u0627\u0644\u062A\u0634\u063A\u064A\u0644 (GEMINI_API_KEY). \u0623\u0636\u0641 GEMINI_API_KEY \u0641\u064A \u0644\u0648\u062D\u0629 Settings > Secrets \u062B\u0645 \u0623\u0639\u062F \u062A\u0634\u063A\u064A\u0644 \u0627\u0644\u062E\u0627\u062F\u0645.",
  code: "MISSING_GEMINI_API_KEY",
  envVar: "GEMINI_API_KEY"
};
var ai = new GoogleGenAI({
  apiKey: GEMINI_API_KEY,
  httpOptions: {
    headers: { "User-Agent": "aistudio-build" }
  }
});
var ttsAi = new GoogleGenAI({
  apiKey: GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: { "User-Agent": "aistudio-build" }
  }
});
var transcribeAi = new GoogleGenAI({
  apiKey: GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: { "User-Agent": "aistudio-build" }
  }
});
var liveAi = new GoogleGenAI({
  apiKey: GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: { "User-Agent": "aistudio-build" }
  }
});
var VALID_ANIMATIONS2 = /* @__PURE__ */ new Set([
  "idle",
  "walking",
  "running",
  "sitting",
  "standing",
  "dancing",
  "waving",
  "laughing",
  "thinking",
  "listening",
  "talking",
  "searching",
  "sleeping",
  "happy",
  "sad",
  "surprised",
  "error"
]);
var VALID_EMOTIONS2 = /* @__PURE__ */ new Set([
  "neutral",
  "happy",
  "laughing",
  "thinking",
  "listening",
  "talking",
  "searching",
  "sleeping",
  "sad",
  "surprised",
  "error"
]);
var rateBucket = /* @__PURE__ */ new Map();
var hydrogenCoolUntil = 0;
function rateLimitApi(req, res, next) {
  if (req.path === "/api/health") {
    next();
    return;
  }
  const ip = req.ip || req.socket.remoteAddress || "local";
  const now = Date.now();
  const entry = rateBucket.get(ip);
  if (!entry || now > entry.resetAt) {
    rateBucket.set(ip, { count: 1, resetAt: now + 6e4 });
    next();
    return;
  }
  if (entry.count >= 120) {
    const retrySec = Math.max(1, Math.ceil((entry.resetAt - now) / 1e3));
    res.setHeader("Retry-After", String(retrySec));
    res.status(429).json({
      error: "\u062A\u0645 \u062A\u062C\u0627\u0648\u0632 \u0645\u0639\u062F\u0644 \u0627\u0644\u0637\u0644\u0628\u0627\u062A \u0627\u0644\u0645\u0633\u0645\u0648\u062D \u0645\u0624\u0642\u062A\u0627\u064B. \u0627\u0646\u062A\u0638\u0631 \u0628\u0636\u0639 \u062B\u0648\u0627\u0646\u064D \u062B\u0645 \u0623\u0639\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629."
    });
    return;
  }
  entry.count += 1;
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateBucket.entries()) {
    if (now > entry.resetAt) rateBucket.delete(ip);
  }
}, 12e4).unref();
function isPrivateOrLocalIp(ip) {
  const cleaned = ip.replace(/^::ffff:/i, "");
  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split(".").map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(cleaned)) {
    const lower = cleaned.toLowerCase();
    return lower === "::1" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd");
  }
  return true;
}
async function fetchPublicPageSummary(rawUrl) {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, url: rawUrl, error: "Only HTTP/HTTPS public URLs are allowed." };
    }
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || net.isIP(host) && isPrivateOrLocalIp(host)) {
      return { ok: false, url: rawUrl, error: "Private or local addresses are blocked." };
    }
    const resolved = await dns.lookup(host, { all: true }).catch(() => []);
    if (resolved.length === 0 || resolved.some((r) => isPrivateOrLocalIp(r.address))) {
      return { ok: false, url: rawUrl, error: "Host resolves to a restricted network address." };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const resp = await fetch(parsed.toString(), {
      method: "GET",
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "RoboBabyAI-WebReader/1.0 (+public-read)",
        Accept: "text/html, text/plain;q=0.9"
      }
    }).finally(() => clearTimeout(timer));
    if (!resp.ok) {
      return {
        ok: false,
        url: parsed.toString(),
        error: `Page returned HTTP ${resp.status} (access restricted or unavailable).`
      };
    }
    const ctype = resp.headers.get("content-type") || "";
    if (!/(text\/html|text\/plain|application\/xhtml)/i.test(ctype)) {
      return { ok: false, url: parsed.toString(), error: "Unsupported non-text content type." };
    }
    const rawHtml = (await resp.text()).slice(0, 12e4);
    const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 160) : parsed.hostname;
    const textOnly = rawHtml.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim().slice(0, 2600);
    if (!textOnly) {
      return { ok: false, url: parsed.toString(), error: "No readable public text extracted." };
    }
    return { ok: true, url: parsed.toString(), title, excerpt: textOnly };
  } catch (err) {
    return {
      ok: false,
      url: rawUrl,
      error: err instanceof Error ? err.message : "Unable to reach public page."
    };
  }
}
var fetchPublicPageTool = {
  name: "fetchPublicPage",
  description: "Read publicly accessible text content from a specific http/https URL when a user asks to inspect, summarize, or compare a public web page.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      url: {
        type: Type.STRING,
        description: "The full public http:// or https:// URL to fetch."
      }
    },
    required: ["url"]
  }
};
function safeLogError(label, error) {
  const raw = error instanceof Error ? error.message : String(error ?? "Unknown error");
  let sanitized = raw.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]");
  if (GEMINI_API_KEY) {
    sanitized = sanitized.split(GEMINI_API_KEY).join("[REDACTED_KEY]");
  }
  console.error(label, sanitized.slice(0, 400));
}
function buildSystemInstruction(language, dialect, autoDetectLang, usedSearch, hasImage, contextSummary = "", networkTier = "fast") {
  const dialectInfo = ARABIC_DIALECTS.find((d) => d.id === dialect) ?? ARABIC_DIALECTS[0];
  const langInfo = LANGUAGES_CATALOG.find((l) => l.id === language) ?? LANGUAGES_CATALOG[0];
  const langDirective = autoDetectLang || language === "auto" ? "Automatically detect the user\u2019s language and reply in that exact language." : `Reply in ${langInfo.labelEn} (${langInfo.labelAr}).`;
  const dialectDirective = language === "en" || language === "fr" || language === "es" || language === "de" ? "" : `Arabic Dialect Rule: ${dialectInfo.promptHint} If the user speaks a specific Yemeni sub-dialect (Sanaani / Adeni / Taizi), Saudi, Egyptian, Gulf, Levantine, Iraqi, or Moroccan dialect, mirror their exact dialect naturally and respectfully.`;
  const searchDirective = usedSearch ? "Live Web Search Grounding IS ACTIVE for this request. Summarize real search findings clearly and concisely, compare key facts when helpful, explicitly distinguish confirmed facts from uncertain claims, and NEVER claim to have opened a blocked/private page or invent URLs." : "No live web search was invoked for this turn; answer directly from your knowledge and never claim you browsed a live webpage if you did not.";
  const imageDirective = hasImage ? "The user attached an image. Analyze the visual details accurately, describe what matters, and answer their question directly based on what is actually visible in the image." : "";
  const memoryDirective = contextSummary ? `Earlier session context summary (for continuity): ${contextSummary}` : "";
  const brevityDirective = networkTier === "slow" ? "Network is currently slow: keep your spoken-friendly response ultra-concise, direct, and crisp (2-4 short sentences)." : "Keep responses crisp, natural, spoken-friendly, and insightful \u2014 lead immediately with the direct answer so voice playback starts naturally without filler.";
  return [
    "You are the intelligent 3D AI Companion in Robo Baby AI \u2014 a warm, sharp, charismatic, and genuinely helpful personal companion living on screen.",
    "Style & Intelligence Rules:",
    "- Answer directly and insightfully with varied, natural phrasing (NEVER repeat generic canned greetings on every turn).",
    "- Remember full conversation context, explain science/tech/coding clearly, help with writing/translation/brainstorming, and keep spoken-friendly clarity.",
    brevityDirective,
    langDirective,
    dialectDirective,
    searchDirective,
    imageDirective,
    memoryDirective,
    "At the very end of your response, on a new line, output strictly one metadata tag in this exact format so the 3D companion animates and expresses his face accurately:",
    '[ROBO_META:{"animation":"talking","emotion":"happy","detectedLanguage":"ar","detectedDialect":"auto"}]',
    "Allowed animations: idle, walking, running, sitting, standing, dancing, waving, laughing, thinking, listening, talking, searching, sleeping, happy, sad, surprised, error.",
    "Allowed emotions: neutral, happy, laughing, thinking, listening, talking, searching, sleeping, sad, surprised, error."
  ].filter(Boolean).join("\n");
}
function extractMetaAndCleanReply(rawText) {
  const match = rawText.match(/\[ROBO_META:(\{[\s\S]*?\})\]\s*$/);
  let reply = rawText;
  let animation = "talking";
  let emotion = "happy";
  let detectedLanguage;
  let detectedDialect;
  if (match) {
    reply = rawText.slice(0, match.index).trim();
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed.animation && VALID_ANIMATIONS2.has(parsed.animation)) {
        animation = parsed.animation;
      }
      if (parsed.emotion && VALID_EMOTIONS2.has(parsed.emotion)) {
        emotion = parsed.emotion;
      }
      detectedLanguage = parsed.detectedLanguage;
      detectedDialect = parsed.detectedDialect;
    } catch {
    }
  }
  return { reply: reply.trim(), animation, emotion, detectedLanguage, detectedDialect };
}
function formatGeminiError(error) {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  let code = 500;
  let innerMsg = raw;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.code) code = parsed.error.code;
    if (parsed?.error?.message) innerMsg = parsed.error.message;
  } catch {
    const match = raw.match(/\b(400|403|404|429|503)\b/);
    if (match) code = Number(match[1]);
  }
  if (code === 429 || /RESOURCE_EXHAUSTED|quota/i.test(innerMsg)) {
    return {
      status: 429,
      message: "\u062A\u0645 \u0627\u0644\u0648\u0635\u0648\u0644 \u0625\u0644\u0649 \u0627\u0644\u062D\u062F \u0627\u0644\u0645\u0624\u0642\u062A \u0644\u0637\u0644\u0628\u0627\u062A \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A (Quota). \u064A\u0645\u0643\u0646\u0643 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0628\u0639\u062F \u0642\u0644\u064A\u0644 \u0623\u0648 \u0627\u0633\u062A\u062E\u062F\u0627\u0645 \u0645\u0641\u062A\u0627\u062D \u062D\u0633\u0627\u0628 \u0645\u062F\u0641\u0648\u0639 \u0645\u0646 \u0625\u0639\u062F\u0627\u062F\u0627\u062A Secrets."
    };
  }
  if (code === 503 || /UNAVAILABLE|high demand/i.test(innerMsg)) {
    return {
      status: 503,
      message: "\u0627\u0644\u062E\u062F\u0645\u0629 \u062A\u0634\u0647\u062F \u0636\u063A\u0637\u0627\u064B \u0645\u0624\u0642\u062A\u0627\u064B \u0627\u0644\u0622\u0646. \u064A\u0631\u062C\u0649 \u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u062E\u0644\u0627\u0644 \u062B\u0648\u0627\u0646\u064D."
    };
  }
  if (code === 403 || code === 400 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(innerMsg)) {
    return {
      status: code,
      message: "\u062A\u0639\u0630\u0631 \u0627\u0644\u062A\u062D\u0642\u0642 \u0645\u0646 \u0645\u0641\u062A\u0627\u062D \u0627\u0644\u062E\u062F\u0645\u0629 \u0641\u064A \u0625\u0639\u062F\u0627\u062F\u0627\u062A \u0627\u0644\u062E\u0627\u062F\u0645 (Settings > Secrets)."
    };
  }
  return {
    status: code >= 400 && code < 600 ? code : 500,
    message: "\u062A\u0639\u0630\u0631 \u0625\u062A\u0645\u0627\u0645 \u0627\u0644\u0637\u0644\u0628 \u062D\u0627\u0644\u064A\u0627\u064B. \u062D\u0627\u0648\u0644 \u0645\u0631\u0629 \u0623\u062E\u0631\u0649."
  };
}
function isRetryableUpstreamError(error) {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /\b(429|503)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|high demand/i.test(raw);
}
function extractGroundingSources(groundingChunks) {
  const seenUrls = /* @__PURE__ */ new Set();
  const sources = [];
  for (const chunk of groundingChunks ?? []) {
    const uri = chunk.web?.uri;
    const title = chunk.web?.title || uri;
    if (uri && /^https?:\/\//i.test(uri) && !seenUrls.has(uri)) {
      seenUrls.add(uri);
      sources.push({ title: title ?? uri, url: uri });
    }
  }
  return sources.slice(0, 8);
}
function writeSseEvent(res, event, data) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
}
async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "16mb" }));
  app.use("/api", rateLimitApi);
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(GEMINI_API_KEY),
      envVar: "GEMINI_API_KEY",
      status: GEMINI_API_KEY ? "ready" : "missing_api_key"
    });
  });
  app.post("/api/chat/stream", async (req, res) => {
    let clientClosed = false;
    const clientAbort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        clientAbort.abort();
      }
    });
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }
      const {
        message = "",
        history = [],
        contextSummary = "",
        language = "auto",
        dialect = "auto",
        autoDetectLang = true,
        forceSearch = false,
        networkTier = "fast",
        image
      } = req.body;
      const trimmedMessage = typeof message === "string" ? message.trim().slice(0, 8e3) : "";
      const hasValidImage = Boolean(
        image && typeof image.data === "string" && image.data.length > 0 && image.data.length < 12e6 && typeof image.mimeType === "string" && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(image.mimeType)
      );
      if (!trimmedMessage && !hasValidImage) {
        res.status(400).json({ error: "Message text or image is required." });
        return;
      }
      const hasUrls = /https?:\/\/[^\s]+/i.test(trimmedMessage);
      const useSearch = Boolean(forceSearch) || hasUrls || shouldTriggerWebSearch(trimmedMessage);
      const systemInstruction = buildSystemInstruction(
        language,
        dialect,
        autoDetectLang,
        useSearch,
        hasValidImage,
        typeof contextSummary === "string" ? contextSummary.slice(0, 600) : "",
        networkTier
      );
      const userParts = [];
      if (hasValidImage && image?.data && image.mimeType) {
        userParts.push({
          inlineData: {
            mimeType: image.mimeType,
            data: image.data
          }
        });
      }
      userParts.push({
        text: trimmedMessage || "\u062D\u0644\u0644 \u0647\u0630\u0647 \u0627\u0644\u0635\u0648\u0631\u0629 \u0648\u0627\u0634\u0631\u062D \u0645\u062D\u062A\u0648\u0627\u0647\u0627 \u0628\u0648\u0636\u0648\u062D."
      });
      const safeHistory = Array.isArray(history) ? history.slice(-12).map((item) => ({
        role: item.role === "assistant" ? "model" : "user",
        parts: [{ text: String(item.text ?? "").slice(0, 1500) }]
      })) : [];
      const contents = [...safeHistory, { role: "user", parts: userParts }];
      const tools = useSearch ? hasUrls ? [{ googleSearch: {} }, { urlContext: {} }] : [{ googleSearch: {} }] : void 0;
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      const skipHydrogen = Date.now() < hydrogenCoolUntil;
      const primaryModel = networkTier === "slow" || skipHydrogen ? "gemini-3.5-flash-lite" : "gemini-4-hydrogen";
      const fallbackModel = primaryModel === "gemini-4-hydrogen" ? "gemini-3.5-flash-lite" : "gemini-4-hydrogen";
      const runStream = async (modelName, firstChunkTimeoutMs) => {
        const isGemini4 = modelName.startsWith("gemini-4");
        const attemptAbort = new AbortController();
        const forwardAbort = () => attemptAbort.abort();
        clientAbort.signal.addEventListener("abort", forwardAbort, { once: true });
        let receivedFirst = false;
        let firstTimeoutId = null;
        if (firstChunkTimeoutMs && firstChunkTimeoutMs > 0) {
          firstTimeoutId = setTimeout(() => {
            if (!receivedFirst) {
              attemptAbort.abort(new Error("503 Upstream first-chunk timeout"));
            }
          }, firstChunkTimeoutMs);
        }
        try {
          const stream = await ai.models.generateContentStream({
            model: modelName,
            contents,
            config: {
              abortSignal: attemptAbort.signal,
              systemInstruction,
              ...isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {},
              ...tools ? { tools } : {}
            }
          });
          const stripper = createMetaTagStripper();
          const collectedSources = [];
          const seenUrls = /* @__PURE__ */ new Set();
          let emittedAny = false;
          for await (const chunk of stream) {
            if (!receivedFirst) {
              receivedFirst = true;
              if (firstTimeoutId) {
                clearTimeout(firstTimeoutId);
                firstTimeoutId = null;
              }
            }
            if (clientClosed) break;
            const delta = chunk.text ?? "";
            if (delta) {
              const visible = stripper.push(delta);
              if (visible) {
                emittedAny = true;
                writeSseEvent(res, "chunk", { delta: visible });
              }
            }
            const chunkSources = extractGroundingSources(
              chunk.candidates?.[0]?.groundingMetadata?.groundingChunks
            );
            for (const s of chunkSources) {
              if (!seenUrls.has(s.url)) {
                seenUrls.add(s.url);
                collectedSources.push(s);
              }
            }
          }
          if (!clientClosed) {
            const finished = stripper.finish();
            if (finished.remainder) {
              emittedAny = true;
              writeSseEvent(res, "chunk", { delta: finished.remainder });
            }
            writeSseEvent(res, "done", {
              animation: finished.meta.animation,
              emotion: finished.meta.emotion,
              detectedLanguage: finished.meta.detectedLanguage,
              detectedDialect: finished.meta.detectedDialect,
              sources: collectedSources.slice(0, 8),
              usedSearch: useSearch || collectedSources.length > 0,
              modelUsed: modelName,
              emittedAny
            });
          }
        } finally {
          if (firstTimeoutId) clearTimeout(firstTimeoutId);
          clientAbort.signal.removeEventListener("abort", forwardAbort);
        }
      };
      try {
        await runStream(primaryModel, primaryModel === "gemini-4-hydrogen" ? 5e3 : void 0);
      } catch (primaryErr) {
        if (clientClosed) return;
        if (primaryModel === "gemini-4-hydrogen") {
          hydrogenCoolUntil = Date.now() + 9e4;
        }
        const isTimeoutAbort = primaryErr instanceof Error && (primaryErr.name === "AbortError" || /503|timeout/i.test(primaryErr.message));
        if (!isRetryableUpstreamError(primaryErr) && !isTimeoutAbort) {
          throw primaryErr;
        }
        await runStream(fallbackModel);
      }
      if (!clientClosed && !res.writableEnded) {
        res.end();
      }
    } catch (error) {
      safeLogError("Chat Stream API error:", error);
      const formatted = formatGeminiError(error);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message });
      } else if (!res.writableEnded) {
        writeSseEvent(res, "error", { status: formatted.status, error: formatted.message });
        res.end();
      }
    }
  });
  app.post("/api/chat", async (req, res) => {
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }
      const {
        message = "",
        history = [],
        contextSummary = "",
        language = "auto",
        dialect = "auto",
        autoDetectLang = true,
        forceSearch = false,
        networkTier = "fast",
        image
      } = req.body;
      const trimmedMessage = typeof message === "string" ? message.trim().slice(0, 8e3) : "";
      const hasValidImage = Boolean(
        image && typeof image.data === "string" && image.data.length > 0 && image.data.length < 12e6 && typeof image.mimeType === "string" && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(image.mimeType)
      );
      if (!trimmedMessage && !hasValidImage) {
        res.status(400).json({ error: "Message text or image is required." });
        return;
      }
      const hasUrls = /https?:\/\/[^\s]+/i.test(trimmedMessage);
      const useSearch = Boolean(forceSearch) || hasUrls || shouldTriggerWebSearch(trimmedMessage);
      const systemInstruction = buildSystemInstruction(
        language,
        dialect,
        autoDetectLang,
        useSearch,
        hasValidImage,
        typeof contextSummary === "string" ? contextSummary.slice(0, 600) : "",
        networkTier
      );
      const userParts = [];
      if (hasValidImage && image?.data && image.mimeType) {
        userParts.push({
          inlineData: {
            mimeType: image.mimeType,
            data: image.data
          }
        });
      }
      userParts.push({
        text: trimmedMessage || "\u062D\u0644\u0644 \u0647\u0630\u0647 \u0627\u0644\u0635\u0648\u0631\u0629 \u0648\u0627\u0634\u0631\u062D \u0645\u062D\u062A\u0648\u0627\u0647\u0627 \u0628\u0648\u0636\u0648\u062D."
      });
      const contents = [
        ...(Array.isArray(history) ? history.slice(-12) : []).map((item) => ({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: String(item.text ?? "").slice(0, 1500) }]
        })),
        { role: "user", parts: userParts }
      ];
      const tools = useSearch ? hasUrls ? [{ googleSearch: {} }, { urlContext: {} }, { functionDeclarations: [fetchPublicPageTool] }] : [{ googleSearch: {} }] : void 0;
      const toolConfig = useSearch && hasUrls ? { includeServerSideToolInvocations: true } : void 0;
      let response;
      try {
        response = await ai.models.generateContent({
          model: networkTier === "slow" ? "gemini-3.5-flash-lite" : "gemini-4-hydrogen",
          contents,
          config: {
            systemInstruction,
            ...networkTier !== "slow" ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {},
            ...tools ? { tools } : {},
            ...toolConfig ? { toolConfig } : {}
          }
        });
        const pageCall = response.functionCalls?.find((c) => c.name === "fetchPublicPage");
        if (pageCall && response.candidates?.[0]?.content) {
          const targetUrl = String(pageCall.args?.url ?? "");
          const fetched = await fetchPublicPageSummary(targetUrl);
          response = await ai.models.generateContent({
            model: "gemini-4-hydrogen",
            contents: [
              ...contents,
              response.candidates[0].content,
              {
                role: "user",
                parts: [
                  {
                    functionResponse: {
                      id: pageCall.id,
                      name: pageCall.name,
                      response: fetched
                    }
                  }
                ]
              }
            ],
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              ...tools ? { tools } : {},
              ...toolConfig ? { toolConfig } : {}
            }
          });
        }
      } catch (primaryErr) {
        if (!isRetryableUpstreamError(primaryErr)) {
          throw primaryErr;
        }
        await new Promise((r) => setTimeout(r, 400));
        response = await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents,
          config: {
            systemInstruction,
            ...useSearch ? { tools: [{ googleSearch: {} }] } : {}
          }
        });
      }
      const rawText = response.text ?? "";
      const parsed = extractMetaAndCleanReply(rawText);
      const sources = extractGroundingSources(
        response.candidates?.[0]?.groundingMetadata?.groundingChunks
      );
      res.json({
        reply: parsed.reply,
        animation: parsed.animation,
        emotion: parsed.emotion,
        detectedLanguage: parsed.detectedLanguage,
        detectedDialect: parsed.detectedDialect,
        sources,
        usedSearch: useSearch || sources.length > 0
      });
    } catch (error) {
      safeLogError("Chat API error:", error);
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });
  app.post("/api/tts/stream", async (req, res) => {
    let clientClosed = false;
    const clientAbort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        clientAbort.abort();
      }
    });
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }
      const {
        text,
        voiceId = "young_man",
        emotion = "neutral"
      } = req.body ?? {};
      if (!text || typeof text !== "string" || !text.trim()) {
        res.status(400).json({ error: "Text is required for speech generation." });
        return;
      }
      const preset = getVoicePreset(voiceId);
      const isFemaleVoice = preset.id === "adult_woman" || preset.id === "child_girl";
      const fallbackVoiceName = isFemaleVoice ? "Kore" : "Zephyr";
      const cleanText = text.replace(/\[ROBO_META:[\s\S]*?\]/g, "").trim().slice(0, 900);
      const emotionStyle = emotion === "laughing" || emotion === "happy" ? " Joyful, warm, smiling tone." : emotion === "sad" ? " Gentle, soft, empathetic tone." : emotion === "surprised" ? " Excited, amazed tone." : "";
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      const runTtsStream = async (modelName, voiceName) => {
        const stream = await ttsAi.models.generateContentStream({
          model: modelName,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: `${preset.stylePrompt}${emotionStyle}`
                  }
                }
              ]
            }
          ],
          config: {
            abortSignal: clientAbort.signal,
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName
                }
              }
            }
          }
        });
        let chunkCount = 0;
        for await (const chunk of stream) {
          if (clientClosed) break;
          const pcmBase64 = chunk.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (pcmBase64) {
            chunkCount += 1;
            writeSseEvent(res, "audio", { pcmBase64 });
          }
        }
        return chunkCount;
      };
      const alternateModel = preset.ttsModel === "gemini-3.8-flash-lite-tts" ? "gemini-3.8-flash-tts" : "gemini-3.8-flash-lite-tts";
      let emitted = 0;
      try {
        emitted = await runTtsStream(preset.ttsModel, preset.geminiVoiceName);
      } catch (primaryErr) {
        if (clientClosed) return;
        await new Promise((r) => setTimeout(r, 200));
        try {
          emitted = await runTtsStream(alternateModel, preset.geminiVoiceName);
        } catch (secondaryErr) {
          if (clientClosed) return;
          if (preset.geminiVoiceName !== fallbackVoiceName) {
            emitted = await runTtsStream("gemini-3.8-flash-lite-tts", fallbackVoiceName);
          } else {
            throw secondaryErr ?? primaryErr;
          }
        }
      }
      if (!clientClosed && !res.writableEnded) {
        if (emitted === 0) {
          writeSseEvent(res, "error", { status: 502, error: "TTS model returned no audio chunks." });
        } else {
          writeSseEvent(res, "done", { chunks: emitted, sampleRate: 24e3 });
        }
        res.end();
      }
    } catch (error) {
      safeLogError("TTS Stream API error:", error);
      const formatted = formatGeminiError(error);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message });
      } else if (!res.writableEnded) {
        writeSseEvent(res, "error", { status: formatted.status, error: formatted.message });
        res.end();
      }
    }
  });
  app.post("/api/tts", async (req, res) => {
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }
      const {
        text,
        voiceId = "young_man",
        emotion = "neutral"
      } = req.body ?? {};
      if (!text || typeof text !== "string" || !text.trim()) {
        res.status(400).json({ error: "Text is required for speech generation." });
        return;
      }
      const preset = getVoicePreset(voiceId);
      const isFemaleVoice = preset.id === "adult_woman" || preset.id === "child_girl";
      const fallbackVoiceName = isFemaleVoice ? "Kore" : "Zephyr";
      const cleanText = text.replace(/\[ROBO_META:[\s\S]*?\]/g, "").trim().slice(0, 1200);
      const emotionStyle = emotion === "laughing" || emotion === "happy" ? " Joyful, warm, smiling tone." : emotion === "sad" ? " Gentle, soft, empathetic tone." : emotion === "surprised" ? " Excited, amazed tone." : "";
      const callTts = (modelName, voiceName) => ttsAi.models.generateContent({
        model: modelName,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: `${preset.stylePrompt}${emotionStyle}`
                }
              }
            ]
          }
        ],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName
              }
            }
          }
        }
      });
      const alternateModel = preset.ttsModel === "gemini-3.8-flash-lite-tts" ? "gemini-3.8-flash-tts" : "gemini-3.8-flash-lite-tts";
      let response;
      let usedVoiceName = preset.geminiVoiceName;
      try {
        response = await callTts(preset.ttsModel, preset.geminiVoiceName);
      } catch (primaryErr) {
        await new Promise((r) => setTimeout(r, 200));
        try {
          response = await callTts(alternateModel, preset.geminiVoiceName);
        } catch (secondaryErr) {
          if (preset.geminiVoiceName !== fallbackVoiceName) {
            usedVoiceName = fallbackVoiceName;
            response = await callTts("gemini-3.8-flash-lite-tts", fallbackVoiceName);
          } else {
            throw secondaryErr ?? primaryErr;
          }
        }
      }
      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({ error: "TTS model returned no audio data." });
        return;
      }
      res.json({
        audioBase64: base64Audio,
        mimeType: "audio/wav",
        voiceName: usedVoiceName
      });
    } catch (error) {
      safeLogError("TTS API error:", error);
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });
  app.post("/api/transcribe", async (req, res) => {
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }
      const { audioBase64, mimeType = "audio/webm", languageHint = "auto" } = req.body ?? {};
      if (!audioBase64 || typeof audioBase64 !== "string" || audioBase64.length > 16e6) {
        res.status(400).json({ error: "Valid audioBase64 payload is required." });
        return;
      }
      const safeMimeType = typeof mimeType === "string" && mimeType.trim() ? mimeType.split(";")[0].trim().toLowerCase() : "audio/webm";
      if (!/^audio\/[a-z0-9.+-]+$/i.test(safeMimeType)) {
        res.status(400).json({ error: "Valid audio mimeType is required." });
        return;
      }
      const prompt = languageHint && languageHint !== "auto" ? `Transcribe this spoken audio accurately in its original language/dialect (hint: ${languageHint}). Return ONLY the spoken transcript text without extra commentary.` : "Transcribe this spoken audio accurately in its exact spoken language and dialect (including Arabic dialects such as Yemeni, Saudi, Egyptian, Gulf, Levantine, Iraqi, Moroccan, or English/other languages). Return ONLY the transcript text.";
      const contents = {
        parts: [
          { inlineData: { mimeType: safeMimeType, data: audioBase64 } },
          { text: prompt }
        ]
      };
      let response;
      try {
        response = await transcribeAi.models.generateContent({
          model: "gemini-3.5-transcribe",
          contents
        });
      } catch (primaryErr) {
        const raw = primaryErr instanceof Error ? primaryErr.message : String(primaryErr ?? "");
        if (!isRetryableUpstreamError(primaryErr) && !/\b(400|404)\b/.test(raw)) {
          throw primaryErr;
        }
        await new Promise((r) => setTimeout(r, 300));
        response = await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents
        });
      }
      res.json({ transcript: (response.text ?? "").trim() });
    } catch (error) {
      safeLogError("Transcribe API error:", error);
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "\u0645\u0633\u0627\u0631 API \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F." });
  });
  app.use((err, req, res, next) => {
    if (req.path.startsWith("/api") || err instanceof SyntaxError) {
      const status = typeof err?.status === "number" ? err.status : 400;
      res.status(status).json({
        error: err instanceof SyntaxError ? "\u0635\u064A\u063A\u0629 JSON \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629 \u0641\u064A \u0627\u0644\u0637\u0644\u0628." : "\u062D\u062F\u062B \u062E\u0637\u0623 \u0623\u062B\u0646\u0627\u0621 \u0645\u0639\u0627\u0644\u062C\u0629 \u0637\u0644\u0628 API."
      });
      return;
    }
    next(err);
  });
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    const pathname = new URL(request.url ?? "/", `http://${request.headers.host}`).pathname;
    if (pathname === "/api/live") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    }
  });
  wss.on("connection", async (clientWs, req) => {
    if (!GEMINI_API_KEY) {
      clientWs.send(JSON.stringify(MISSING_KEY_PAYLOAD));
      clientWs.close();
      return;
    }
    const reqUrl = new URL(req.url ?? "/api/live", `http://${req.headers.host}`);
    const voiceId = reqUrl.searchParams.get("voiceId") || "young_man";
    const dialect = reqUrl.searchParams.get("dialect") || "auto";
    const language = reqUrl.searchParams.get("language") || "auto";
    const preset = getVoicePreset(voiceId);
    const buildLiveSystemInstruction = (lang, dial) => {
      const dInfo = ARABIC_DIALECTS.find((d) => d.id === dial) ?? ARABIC_DIALECTS[0];
      return [
        "You are the intelligent 3D AI Companion in Robo Baby AI \u2014 natural, warm, sharp, and expressive.",
        `Language preference: ${lang}. Arabic Dialect preference: ${dInfo.promptHint}`,
        "Speak naturally with realistic human warmth and concise clarity. Switch languages seamlessly whenever the user switches.",
        "Use Google Search when asked about current events, news, weather, prices, or live facts.",
        "Call triggerRobotAnimation when the user asks you to move, dance, wave, sit, stand, sleep, laugh, or when expressing clear emotion."
      ].join("\n");
    };
    const triggerAnimationTool = {
      name: "triggerRobotAnimation",
      description: "Trigger a 3D movement or facial expression on the companion character.",
      behavior: Behavior.NON_BLOCKING,
      parameters: {
        type: Type.OBJECT,
        properties: {
          animation: {
            type: Type.STRING,
            description: "One of: idle, walking, running, sitting, standing, dancing, waving, laughing, thinking, listening, talking, searching, sleeping, happy, sad, surprised, error"
          },
          emotion: {
            type: Type.STRING,
            description: "One of: neutral, happy, laughing, thinking, listening, talking, searching, sleeping, sad, surprised, error"
          }
        },
        required: ["animation", "emotion"]
      }
    };
    const pingInterval = setInterval(() => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.ping();
      }
    }, 25e3);
    let session = null;
    try {
      session = await liveAi.live.connect({
        model: "gemini-4-live",
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: preset.geminiVoiceName }
            }
          },
          tools: [
            { googleSearch: {} },
            { functionDeclarations: [triggerAnimationTool] }
          ],
          systemInstruction: buildLiveSystemInstruction(language, dialect)
        },
        callbacks: {
          onmessage: (message) => {
            if (clientWs.readyState !== WebSocket.OPEN) return;
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ inputTranscript: content.inputTranscription.text })
              );
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ outputTranscript: content.outputTranscription.text })
              );
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interactionStatus === InteractionStatus.IN_PROGRESS) {
              clientWs.send(JSON.stringify({ interactionStatus: "in_progress" }));
            } else if (content?.interactionStatus === InteractionStatus.IDLE) {
              clientWs.send(JSON.stringify({ interactionStatus: "idle" }));
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
            if (content?.turnComplete) {
              clientWs.send(JSON.stringify({ turnComplete: true }));
            }
            const sources = extractGroundingSources(content?.groundingMetadata?.groundingChunks);
            if (sources.length > 0) {
              clientWs.send(JSON.stringify({ sources }));
            }
            for (const call of message.toolCall?.functionCalls ?? []) {
              if (call.name === "triggerRobotAnimation") {
                const args = call.args ?? {};
                clientWs.send(
                  JSON.stringify({
                    animation: args.animation,
                    emotion: args.emotion
                  })
                );
                session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: call.id,
                      name: call.name,
                      response: { ok: true }
                    }
                  ]
                });
              }
            }
          },
          onerror: (err) => {
            if (clientWs.readyState === WebSocket.OPEN) {
              const formatted = formatGeminiError(err);
              clientWs.send(
                JSON.stringify({
                  error: formatted.message,
                  code: formatted.status
                })
              );
            }
          }
        }
      });
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ ready: true }));
      }
    } catch (err) {
      safeLogError("Live API connection error:", err);
      const formatted = formatGeminiError(err);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            error: formatted.message,
            code: formatted.status
          })
        );
        clientWs.close();
      }
      clearInterval(pingInterval);
      return;
    }
    clientWs.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.audio && session) {
          session.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" }
          });
        } else if (msg.text && session) {
          session.sendRealtimeInput({ text: msg.text });
        } else if (msg.updateContext && session) {
          session.sendContextUpdate({
            systemInstruction: buildLiveSystemInstruction(
              msg.updateContext.language ?? language,
              msg.updateContext.dialect ?? dialect
            )
          });
        }
      } catch (e) {
        safeLogError("Invalid Live WS message:", e);
      }
    });
    clientWs.on("close", () => {
      clearInterval(pingInterval);
      try {
        session?.close();
      } catch {
      }
    });
  });
  if (process.env.NODE_ENV === "production") {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: {
          server,
          path: "/vite-ws"
        }
      },
      appType: "spa"
    });
    app.use(vite.middlewares);
  }
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Robo Baby AI server listening on http://0.0.0.0:${PORT}`);
  });
}
startServer();
