import 'dotenv/config';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  Behavior,
  GoogleGenAI,
  InteractionStatus,
  Modality,
  ThinkingLevel,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import {
  ARABIC_DIALECTS,
  LANGUAGES_CATALOG,
  getVoicePreset,
} from './src/shared/catalog.ts';
import { shouldTriggerWebSearch } from './src/shared/commands.ts';
import { createMetaTagStripper } from './src/shared/streamingMeta.ts';
import type {
  AnimationState,
  ArabicDialectId,
  EmotionState,
  LanguageId,
  NetworkTier,
  SearchSource,
  VoiceId,
} from './src/shared/types.ts';

const PORT = Number(process.env.PORT || 3000);
const GEMINI_API_KEY = (
  process.env.GEMINI_API_KEY ||
  process.env.GOOGLE_API_KEY ||
  process.env.API_KEY ||
  ''
).trim();

const MISSING_KEY_PAYLOAD = {
  error:
    'مفتاح Gemini API غير مضاف في أسرار بيئة التشغيل (GEMINI_API_KEY). أضف GEMINI_API_KEY في لوحة Settings > Secrets ثم أعد تشغيل الخادم.',
  code: 'MISSING_GEMINI_API_KEY',
  envVar: 'GEMINI_API_KEY',
};

let aiClient: GoogleGenAI | null = null;
let betaAiClient: GoogleGenAI | null = null;

function requireAi(): GoogleGenAI {
  if (!GEMINI_API_KEY) {
    throw new Error('MISSING_GEMINI_API_KEY');
  }
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey: GEMINI_API_KEY,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return aiClient;
}

function requireBetaAi(): GoogleGenAI {
  if (!GEMINI_API_KEY) {
    throw new Error('MISSING_GEMINI_API_KEY');
  }
  if (!betaAiClient) {
    betaAiClient = new GoogleGenAI({
      apiKey: GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return betaAiClient;
}

const VALID_ANIMATIONS = new Set<AnimationState>([
  'idle',
  'walking',
  'running',
  'sitting',
  'standing',
  'dancing',
  'waving',
  'laughing',
  'thinking',
  'listening',
  'talking',
  'searching',
  'sleeping',
  'happy',
  'sad',
  'surprised',
  'error',
]);

const VALID_EMOTIONS = new Set<EmotionState>([
  'neutral',
  'happy',
  'laughing',
  'thinking',
  'listening',
  'talking',
  'searching',
  'sleeping',
  'sad',
  'surprised',
  'error',
]);

// --- Security: Per-IP Sliding-Window Rate Limiter ---
const rateBucket = new Map<string, { count: number; resetAt: number }>();

// --- Fast-Failover Circuit Breaker for High-Demand Upstream Spikes ---
let hydrogenCoolUntil = 0;

function rateLimitApi(req: Request, res: Response, next: NextFunction) {
  if (req.path === '/api/health') {
    next();
    return;
  }
  const ip = req.ip || req.socket.remoteAddress || 'local';
  const now = Date.now();
  const entry = rateBucket.get(ip);
  if (!entry || now > entry.resetAt) {
    rateBucket.set(ip, { count: 1, resetAt: now + 60_000 });
    next();
    return;
  }
  if (entry.count >= 120) {
    const retrySec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retrySec));
    res.status(429).json({
      error: 'تم تجاوز معدل الطلبات المسموح مؤقتاً. انتظر بضع ثوانٍ ثم أعد المحاولة.',
    });
    return;
  }
  entry.count += 1;
  next();
}

// Periodically prune expired rate-limit entries to keep memory flat
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateBucket.entries()) {
    if (now > entry.resetAt) rateBucket.delete(ip);
  }
}, 120_000).unref();

// --- Security: SSRF-Safe Public Webpage Reader ---
function isPrivateOrLocalIp(ip: string): boolean {
  const cleaned = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(cleaned)) {
    const lower = cleaned.toLowerCase();
    return (
      lower === '::1' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd')
    );
  }
  return true;
}

async function fetchPublicPageSummary(rawUrl: string): Promise<{
  ok: boolean;
  url: string;
  title?: string;
  excerpt?: string;
  error?: string;
}> {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, url: rawUrl, error: 'Only HTTP/HTTPS public URLs are allowed.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      (net.isIP(host) && isPrivateOrLocalIp(host))
    ) {
      return { ok: false, url: rawUrl, error: 'Private or local addresses are blocked.' };
    }

    const resolved = await dns.lookup(host, { all: true }).catch(() => []);
    if (resolved.length === 0 || resolved.some((r) => isPrivateOrLocalIp(r.address))) {
      return { ok: false, url: rawUrl, error: 'Host resolves to a restricted network address.' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const resp = await fetch(parsed.toString(), {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'RoboBabyAI-WebReader/1.0 (+public-read)',
        Accept: 'text/html, text/plain;q=0.9',
      },
    }).finally(() => clearTimeout(timer));

    if (!resp.ok) {
      return {
        ok: false,
        url: parsed.toString(),
        error: `Page returned HTTP ${resp.status} (access restricted or unavailable).`,
      };
    }

    const ctype = resp.headers.get('content-type') || '';
    if (!/(text\/html|text\/plain|application\/xhtml)/i.test(ctype)) {
      return { ok: false, url: parsed.toString(), error: 'Unsupported non-text content type.' };
    }

    const rawHtml = (await resp.text()).slice(0, 120_000);
    const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 160) : parsed.hostname;
    const textOnly = rawHtml
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2600);

    if (!textOnly) {
      return { ok: false, url: parsed.toString(), error: 'No readable public text extracted.' };
    }
    return { ok: true, url: parsed.toString(), title, excerpt: textOnly };
  } catch (err) {
    return {
      ok: false,
      url: rawUrl,
      error: err instanceof Error ? err.message : 'Unable to reach public page.',
    };
  }
}

const fetchPublicPageTool: FunctionDeclaration = {
  name: 'fetchPublicPage',
  description:
    'Read publicly accessible text content from a specific http/https URL when a user asks to inspect, summarize, or compare a public web page.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      url: {
        type: Type.STRING,
        description: 'The full public http:// or https:// URL to fetch.',
      },
    },
    required: ['url'],
  },
};

function safeLogError(label: string, error: unknown) {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  // Redact any accidental API key pattern or active key before logging
  let sanitized = raw.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]');
  if (GEMINI_API_KEY) {
    sanitized = sanitized.split(GEMINI_API_KEY).join('[REDACTED_KEY]');
  }
  console.error(label, sanitized.slice(0, 400));
}

function buildSystemInstruction(
  language: LanguageId,
  dialect: ArabicDialectId,
  autoDetectLang: boolean,
  usedSearch: boolean,
  hasImage: boolean,
  contextSummary = '',
  networkTier: NetworkTier = 'fast'
): string {
  const dialectInfo =
    ARABIC_DIALECTS.find((d) => d.id === dialect) ?? ARABIC_DIALECTS[0];
  const langInfo =
    LANGUAGES_CATALOG.find((l) => l.id === language) ?? LANGUAGES_CATALOG[0];

  const langDirective =
    autoDetectLang || language === 'auto'
      ? 'Automatically detect the user’s language and reply in that exact language.'
      : `Reply in ${langInfo.labelEn} (${langInfo.labelAr}).`;

  const dialectDirective =
    language === 'en' || language === 'fr' || language === 'es' || language === 'de'
      ? ''
      : `Arabic Dialect Rule: ${dialectInfo.promptHint} If the user speaks a specific Yemeni sub-dialect (Sanaani / Adeni / Taizi), Saudi, Egyptian, Gulf, Levantine, Iraqi, or Moroccan dialect, mirror their exact dialect naturally and respectfully.`;

  const searchDirective = usedSearch
    ? 'Live Web Search Grounding IS ACTIVE for this request. Summarize real search findings clearly and concisely, compare key facts when helpful, explicitly distinguish confirmed facts from uncertain claims, and NEVER claim to have opened a blocked/private page or invent URLs.'
    : 'No live web search was invoked for this turn; answer directly from your knowledge and never claim you browsed a live webpage if you did not.';

  const imageDirective = hasImage
    ? 'The user attached an image. Analyze the visual details accurately, describe what matters, and answer their question directly based on what is actually visible in the image.'
    : '';

  const memoryDirective = contextSummary
    ? `Earlier session context summary (for continuity): ${contextSummary}`
    : '';

  const brevityDirective =
    networkTier === 'slow'
      ? 'Network is currently slow: keep your spoken-friendly response ultra-concise, direct, and crisp (2-4 short sentences).'
      : 'Keep responses crisp, natural, spoken-friendly, and insightful — lead immediately with the direct answer so voice playback starts naturally without filler.';

  return [
    'You are the intelligent 3D AI Companion in Robo Baby AI — a warm, sharp, charismatic, and genuinely helpful personal companion living on screen.',
    'Style & Intelligence Rules:',
    '- Answer directly and insightfully with varied, natural phrasing (NEVER repeat generic canned greetings on every turn).',
    '- Remember full conversation context, explain science/tech/coding clearly, help with writing/translation/brainstorming, and keep spoken-friendly clarity.',
    brevityDirective,
    langDirective,
    dialectDirective,
    searchDirective,
    imageDirective,
    memoryDirective,
    'At the very end of your response, on a new line, output strictly one metadata tag in this exact format so the 3D companion animates and expresses his face accurately:',
    '[ROBO_META:{"animation":"talking","emotion":"happy","detectedLanguage":"ar","detectedDialect":"auto"}]',
    'Allowed animations: idle, walking, running, sitting, standing, dancing, waving, laughing, thinking, listening, talking, searching, sleeping, happy, sad, surprised, error.',
    'Allowed emotions: neutral, happy, laughing, thinking, listening, talking, searching, sleeping, sad, surprised, error.',
  ]
    .filter(Boolean)
    .join('\n');
}

function extractMetaAndCleanReply(rawText: string): {
  reply: string;
  animation: AnimationState;
  emotion: EmotionState;
  detectedLanguage?: string;
  detectedDialect?: string;
} {
  const match = rawText.match(/\[ROBO_META:(\{[\s\S]*?\})\]\s*$/);
  let reply = rawText;
  let animation: AnimationState = 'talking';
  let emotion: EmotionState = 'happy';
  let detectedLanguage: string | undefined;
  let detectedDialect: string | undefined;

  if (match) {
    reply = rawText.slice(0, match.index).trim();
    try {
      const parsed = JSON.parse(match[1]) as {
        animation?: string;
        emotion?: string;
        detectedLanguage?: string;
        detectedDialect?: string;
      };
      if (parsed.animation && VALID_ANIMATIONS.has(parsed.animation as AnimationState)) {
        animation = parsed.animation as AnimationState;
      }
      if (parsed.emotion && VALID_EMOTIONS.has(parsed.emotion as EmotionState)) {
        emotion = parsed.emotion as EmotionState;
      }
      detectedLanguage = parsed.detectedLanguage;
      detectedDialect = parsed.detectedDialect;
    } catch {
      // Fallback to defaults if JSON tag was malformed
    }
  }

  return { reply: reply.trim(), animation, emotion, detectedLanguage, detectedDialect };
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  let code = 500;
  let innerMsg = raw;

  try {
    const parsed = JSON.parse(raw) as { error?: { code?: number; message?: string } };
    if (parsed?.error?.code) code = parsed.error.code;
    if (parsed?.error?.message) innerMsg = parsed.error.message;
  } catch {
    const match = raw.match(/\b(400|403|404|429|503)\b/);
    if (match) code = Number(match[1]);
  }

  if (code === 429 || /RESOURCE_EXHAUSTED|quota/i.test(innerMsg)) {
    return {
      status: 429,
      message:
        'تم الوصول إلى الحد المؤقت لطلبات الذكاء الاصطناعي (Quota). يمكنك المحاولة بعد قليل أو استخدام مفتاح حساب مدفوع من إعدادات Secrets.',
    };
  }
  if (code === 503 || /UNAVAILABLE|high demand/i.test(innerMsg)) {
    return {
      status: 503,
      message: 'الخدمة تشهد ضغطاً مؤقتاً الآن. يرجى إعادة المحاولة خلال ثوانٍ.',
    };
  }
  if (code === 403 || code === 400 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(innerMsg)) {
    return {
      status: code,
      message: 'تعذر التحقق من مفتاح الخدمة في إعدادات الخادم (Settings > Secrets).',
    };
  }

  return {
    status: code >= 400 && code < 600 ? code : 500,
    message: 'تعذر إتمام الطلب حالياً. حاول مرة أخرى.',
  };
}

function isRetryableUpstreamError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return /\b(429|503)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|high demand/i.test(raw);
}

function extractGroundingSources(
  groundingChunks: Array<{ web?: { uri?: string; title?: string } }> | undefined
): SearchSource[] {
  const seenUrls = new Set<string>();
  const sources: SearchSource[] = [];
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

function writeSseEvent(res: Response, event: string, data: unknown) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function isAllowedOrigin(originHeader: string | undefined, headers: http.IncomingHttpHeaders): boolean {
  if (!originHeader) return true;
  try {
    const parsedOrigin = new URL(originHeader);
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
      return false;
    }
    const originHost = parsedOrigin.host.toLowerCase();
    const requestHosts = [
      String(headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase(),
      String(headers.host || '').trim().toLowerCase(),
    ].filter(Boolean);

    if (requestHosts.includes(originHost)) return true;

    const appUrl = process.env.APP_URL;
    if (appUrl) {
      try {
        if (new URL(appUrl).host.toLowerCase() === originHost) return true;
      } catch {
        // Ignore malformed APP_URL
      }
    }

    if (
      parsedOrigin.hostname === 'localhost' ||
      parsedOrigin.hostname === '127.0.0.1'
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=()');
    next();
  });

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowedOrigin(origin, req.headers)) {
        res.status(403).json({ error: 'مصدر الطلب غير مصرح به.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use(express.json({ limit: '16mb' }));
  app.use('/api', rateLimitApi);

  app.get('/api/health', (_req, res) => {
    const databaseConfigured = Boolean(
      firebaseConfig?.projectId &&
        firebaseConfig.projectId !== 'remixed-project-id' &&
        firebaseConfig?.firestoreDatabaseId
    );
    res.json({
      ok: true,
      hasApiKey: Boolean(GEMINI_API_KEY),
      envVar: 'GEMINI_API_KEY',
      status: GEMINI_API_KEY ? 'ready' : 'missing_api_key',
      databaseProvider: 'firestore',
      databaseConfigured,
      firestoreDatabaseId: databaseConfigured ? firebaseConfig.firestoreDatabaseId : null,
    });
  });

  // 1A. Ultra-Fast Streaming AI Chat (SSE) + Multimodal Image + Google Search + URL Context
  app.post('/api/chat/stream', async (req, res) => {
    let clientClosed = false;
    const clientAbort = new AbortController();

    res.on('close', () => {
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
        message = '',
        history = [],
        contextSummary = '',
        language = 'auto',
        dialect = 'auto',
        autoDetectLang = true,
        forceSearch = false,
        networkTier = 'fast',
        image,
      } = req.body as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; text: string }>;
        contextSummary?: string;
        language?: LanguageId;
        dialect?: ArabicDialectId;
        autoDetectLang?: boolean;
        forceSearch?: boolean;
        networkTier?: NetworkTier;
        image?: { data?: string; mimeType?: string } | null;
      };

      const trimmedMessage = typeof message === 'string' ? message.trim().slice(0, 8000) : '';
      const hasValidImage = Boolean(
        image &&
          typeof image.data === 'string' &&
          image.data.length > 0 &&
          image.data.length < 12_000_000 &&
          typeof image.mimeType === 'string' &&
          /^image\/(png|jpeg|jpg|webp|gif)$/i.test(image.mimeType)
      );

      if (!trimmedMessage && !hasValidImage) {
        res.status(400).json({ error: 'Message text or image is required.' });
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
        typeof contextSummary === 'string' ? contextSummary.slice(0, 600) : '',
        networkTier
      );

      const userParts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];
      if (hasValidImage && image?.data && image.mimeType) {
        userParts.push({
          inlineData: {
            mimeType: image.mimeType,
            data: image.data,
          },
        });
      }
      userParts.push({
        text: trimmedMessage || 'حلل هذه الصورة واشرح محتواها بوضوح.',
      });

      const safeHistory = Array.isArray(history)
        ? history.slice(-12).map((item) => ({
            role: item.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: String(item.text ?? '').slice(0, 1500) }],
          }))
        : [];

      const contents = [...safeHistory, { role: 'user', parts: userParts }];

      const tools = useSearch
        ? hasUrls
          ? [{ googleSearch: {} }, { urlContext: {} }]
          : [{ googleSearch: {} }]
        : undefined;

      // Prepare SSE headers immediately so client doesn't wait
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const skipHydrogen = Date.now() < hydrogenCoolUntil;
      const primaryModel =
        networkTier === 'slow' || skipHydrogen ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';
      const fallbackModel =
        primaryModel === 'gemini-4-hydrogen' ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';

      const runStream = async (modelName: string, firstChunkTimeoutMs?: number) => {
        const isGemini4 = modelName.startsWith('gemini-4');
        const attemptAbort = new AbortController();
        const forwardAbort = () => attemptAbort.abort();
        clientAbort.signal.addEventListener('abort', forwardAbort, { once: true });

        let receivedFirst = false;
        let firstTimeoutId: ReturnType<typeof setTimeout> | null = null;
        if (firstChunkTimeoutMs && firstChunkTimeoutMs > 0) {
          firstTimeoutId = setTimeout(() => {
            if (!receivedFirst) {
              attemptAbort.abort(new Error('503 Upstream first-chunk timeout'));
            }
          }, firstChunkTimeoutMs);
        }

        try {
          const stream = await requireAi().models.generateContentStream({
            model: modelName,
            contents,
            config: {
              abortSignal: attemptAbort.signal,
              systemInstruction,
              ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
              ...(tools ? { tools } : {}),
            },
          });

          const stripper = createMetaTagStripper();
          const collectedSources: SearchSource[] = [];
          const seenUrls = new Set<string>();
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
            const delta = chunk.text ?? '';
            if (delta) {
              const visible = stripper.push(delta);
              if (visible) {
                emittedAny = true;
                writeSseEvent(res, 'chunk', { delta: visible });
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
              writeSseEvent(res, 'chunk', { delta: finished.remainder });
            }
            writeSseEvent(res, 'done', {
              animation: finished.meta.animation,
              emotion: finished.meta.emotion,
              detectedLanguage: finished.meta.detectedLanguage,
              detectedDialect: finished.meta.detectedDialect,
              sources: collectedSources.slice(0, 8),
              usedSearch: useSearch || collectedSources.length > 0,
              modelUsed: modelName,
              emittedAny,
            });
          }
        } finally {
          if (firstTimeoutId) clearTimeout(firstTimeoutId);
          clientAbort.signal.removeEventListener('abort', forwardAbort);
        }
      };

      try {
        await runStream(primaryModel, primaryModel === 'gemini-4-hydrogen' ? 5000 : undefined);
      } catch (primaryErr) {
        if (clientClosed) return;
        if (primaryModel === 'gemini-4-hydrogen') {
          hydrogenCoolUntil = Date.now() + 90_000;
        }
        const isTimeoutAbort =
          primaryErr instanceof Error &&
          (primaryErr.name === 'AbortError' || /503|timeout/i.test(primaryErr.message));
        if (!isRetryableUpstreamError(primaryErr) && !isTimeoutAbort) {
          throw primaryErr;
        }
        await runStream(fallbackModel);
      }

      if (!clientClosed && !res.writableEnded) {
        res.end();
      }
    } catch (error) {
      safeLogError('Chat Stream API error:', error);
      const formatted = formatGeminiError(error);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message });
      } else if (!res.writableEnded) {
        writeSseEvent(res, 'error', { status: formatted.status, error: formatted.message });
        res.end();
      }
    }
  });

  // 1B. Standard Non-Streaming Chat Endpoint (Preserved for compatibility + URL/Function Calling)
  app.post('/api/chat', async (req, res) => {
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }

      const {
        message = '',
        history = [],
        contextSummary = '',
        language = 'auto',
        dialect = 'auto',
        autoDetectLang = true,
        forceSearch = false,
        networkTier = 'fast',
        image,
      } = req.body as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; text: string }>;
        contextSummary?: string;
        language?: LanguageId;
        dialect?: ArabicDialectId;
        autoDetectLang?: boolean;
        forceSearch?: boolean;
        networkTier?: NetworkTier;
        image?: { data?: string; mimeType?: string } | null;
      };

      const trimmedMessage = typeof message === 'string' ? message.trim().slice(0, 8000) : '';
      const hasValidImage = Boolean(
        image &&
          typeof image.data === 'string' &&
          image.data.length > 0 &&
          image.data.length < 12_000_000 &&
          typeof image.mimeType === 'string' &&
          /^image\/(png|jpeg|jpg|webp|gif)$/i.test(image.mimeType)
      );

      if (!trimmedMessage && !hasValidImage) {
        res.status(400).json({ error: 'Message text or image is required.' });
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
        typeof contextSummary === 'string' ? contextSummary.slice(0, 600) : '',
        networkTier
      );

      const userParts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];
      if (hasValidImage && image?.data && image.mimeType) {
        userParts.push({
          inlineData: {
            mimeType: image.mimeType,
            data: image.data,
          },
        });
      }
      userParts.push({
        text: trimmedMessage || 'حلل هذه الصورة واشرح محتواها بوضوح.',
      });

      const contents = [
        ...(Array.isArray(history) ? history.slice(-12) : []).map((item) => ({
          role: item.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(item.text ?? '').slice(0, 1500) }],
        })),
        { role: 'user', parts: userParts },
      ];

      const tools = useSearch
        ? hasUrls
          ? [{ googleSearch: {} }, { urlContext: {} }, { functionDeclarations: [fetchPublicPageTool] }]
          : [{ googleSearch: {} }]
        : undefined;
      const toolConfig =
        useSearch && hasUrls ? { includeServerSideToolInvocations: true } : undefined;

      let response;
      try {
        response = await requireAi().models.generateContent({
          model: networkTier === 'slow' ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen',
          contents,
          config: {
            systemInstruction,
            ...(networkTier !== 'slow' ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
            ...(tools ? { tools } : {}),
            ...(toolConfig ? { toolConfig } : {}),
          },
        });

        // Handle optional fetchPublicPage function call safely
        const pageCall = response.functionCalls?.find((c) => c.name === 'fetchPublicPage');
        if (pageCall && response.candidates?.[0]?.content) {
          const targetUrl = String((pageCall.args as { url?: string })?.url ?? '');
          const fetched = await fetchPublicPageSummary(targetUrl);
          response = await requireAi().models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: [
              ...contents,
              response.candidates[0].content,
              {
                role: 'user',
                parts: [
                  {
                    functionResponse: {
                      id: pageCall.id,
                      name: pageCall.name,
                      response: fetched,
                    },
                  },
                ],
              },
            ],
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              ...(tools ? { tools } : {}),
              ...(toolConfig ? { toolConfig } : {}),
            },
          });
        }
      } catch (primaryErr) {
        if (!isRetryableUpstreamError(primaryErr)) {
          throw primaryErr;
        }
        await new Promise((r) => setTimeout(r, 400));
        response = await requireAi().models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents,
          config: {
            systemInstruction,
            ...(useSearch ? { tools: [{ googleSearch: {} }] } : {}),
          },
        });
      }

      const rawText = response.text ?? '';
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
        usedSearch: useSearch || sources.length > 0,
      });
    } catch (error) {
      safeLogError('Chat API error:', error);
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 2A. Ultra-Low-Latency Streaming Text-to-Speech (24kHz Raw PCM Chunks via SSE)
  app.post('/api/tts/stream', async (req, res) => {
    let clientClosed = false;
    const clientAbort = new AbortController();

    res.on('close', () => {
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
        voiceId = 'young_man',
        emotion = 'neutral',
      } = (req.body ?? {}) as {
        text?: string;
        voiceId?: VoiceId;
        emotion?: EmotionState;
      };

      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Text is required for speech generation.' });
        return;
      }

      const preset = getVoicePreset(voiceId);
      const isFemaleVoice = preset.id === 'adult_woman' || preset.id === 'child_girl';
      const fallbackVoiceName = isFemaleVoice ? 'Kore' : 'Zephyr';
      const cleanText = text.replace(/\[ROBO_META:[\s\S]*?\]/g, '').trim().slice(0, 900);
      const emotionStyle =
        emotion === 'laughing' || emotion === 'happy'
          ? ' Joyful, warm, smiling tone.'
          : emotion === 'sad'
            ? ' Gentle, soft, empathetic tone.'
            : emotion === 'surprised'
              ? ' Excited, amazed tone.'
              : '';

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const runTtsStream = async (
        modelName: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts',
        voiceName: string
      ) => {
        const stream = await requireBetaAi().models.generateContentStream({
          model: modelName,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: `${preset.stylePrompt}${emotionStyle}`,
                  },
                },
              ],
            },
          ],
          config: {
            abortSignal: clientAbort.signal,
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            },
          },
        });

        let chunkCount = 0;
        for await (const chunk of stream) {
          if (clientClosed) break;
          const pcmBase64 = chunk.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (pcmBase64) {
            chunkCount += 1;
            writeSseEvent(res, 'audio', { pcmBase64 });
          }
        }
        return chunkCount;
      };

      const alternateModel: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts' =
        preset.ttsModel === 'gemini-3.8-flash-lite-tts'
          ? 'gemini-3.8-flash-tts'
          : 'gemini-3.8-flash-lite-tts';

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
            emitted = await runTtsStream('gemini-3.8-flash-lite-tts', fallbackVoiceName);
          } else {
            throw secondaryErr ?? primaryErr;
          }
        }
      }

      if (!clientClosed && !res.writableEnded) {
        if (emitted === 0) {
          writeSseEvent(res, 'error', { status: 502, error: 'TTS model returned no audio chunks.' });
        } else {
          writeSseEvent(res, 'done', { chunks: emitted, sampleRate: 24000 });
        }
        res.end();
      }
    } catch (error) {
      safeLogError('TTS Stream API error:', error);
      const formatted = formatGeminiError(error);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message });
      } else if (!res.writableEnded) {
        writeSseEvent(res, 'error', { status: formatted.status, error: formatted.message });
        res.end();
      }
    }
  });

  // 2B. Unary WAV Gemini 3.8 Text-to-Speech (Preserved with smart model fallback)
  app.post('/api/tts', async (req, res) => {
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }

      const {
        text,
        voiceId = 'young_man',
        emotion = 'neutral',
      } = (req.body ?? {}) as {
        text?: string;
        voiceId?: VoiceId;
        emotion?: EmotionState;
      };

      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Text is required for speech generation.' });
        return;
      }

      const preset = getVoicePreset(voiceId);
      const isFemaleVoice = preset.id === 'adult_woman' || preset.id === 'child_girl';
      const fallbackVoiceName = isFemaleVoice ? 'Kore' : 'Zephyr';
      const cleanText = text.replace(/\[ROBO_META:[\s\S]*?\]/g, '').trim().slice(0, 1200);
      const emotionStyle =
        emotion === 'laughing' || emotion === 'happy'
          ? ' Joyful, warm, smiling tone.'
          : emotion === 'sad'
            ? ' Gentle, soft, empathetic tone.'
            : emotion === 'surprised'
              ? ' Excited, amazed tone.'
              : '';

      const callTts = (
        modelName: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts',
        voiceName: string
      ) =>
        requireBetaAi().models.generateContent({
          model: modelName,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: `${preset.stylePrompt}${emotionStyle}`,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            },
          },
        });

      const alternateModel: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts' =
        preset.ttsModel === 'gemini-3.8-flash-lite-tts'
          ? 'gemini-3.8-flash-tts'
          : 'gemini-3.8-flash-lite-tts';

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
            response = await callTts('gemini-3.8-flash-lite-tts', fallbackVoiceName);
          } else {
            throw secondaryErr ?? primaryErr;
          }
        }
      }

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

      if (!base64Audio) {
        res.status(502).json({ error: 'TTS model returned no audio data.' });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
        voiceName: usedVoiceName,
      });
    } catch (error) {
      safeLogError('TTS API error:', error);
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 3. Speech-to-Text Transcription (Multilingual & Arabic Dialects via v1beta)
  app.post('/api/transcribe', async (req, res) => {
    try {
      if (!GEMINI_API_KEY) {
        res.status(503).json(MISSING_KEY_PAYLOAD);
        return;
      }

      const { audioBase64, mimeType = 'audio/webm', languageHint = 'auto' } = (req.body ?? {}) as {
        audioBase64?: string;
        mimeType?: string;
        languageHint?: string;
      };

      if (!audioBase64 || typeof audioBase64 !== 'string' || audioBase64.length > 16_000_000) {
        res.status(400).json({ error: 'Valid audioBase64 payload is required.' });
        return;
      }

      const safeMimeType =
        typeof mimeType === 'string' && mimeType.trim()
          ? mimeType.split(';')[0].trim().toLowerCase()
          : 'audio/webm';

      if (!/^audio\/[a-z0-9.+-]+$/i.test(safeMimeType)) {
        res.status(400).json({ error: 'Valid audio mimeType is required.' });
        return;
      }

      const prompt =
        languageHint && languageHint !== 'auto'
          ? `Transcribe this spoken audio accurately in its original language/dialect (hint: ${languageHint}). Return ONLY the spoken transcript text without extra commentary.`
          : 'Transcribe this spoken audio accurately in its exact spoken language and dialect (including Arabic dialects such as Yemeni, Saudi, Egyptian, Gulf, Levantine, Iraqi, Moroccan, or English/other languages). Return ONLY the transcript text.';

      const contents = {
        parts: [
          { inlineData: { mimeType: safeMimeType, data: audioBase64 } },
          { text: prompt },
        ],
      };

      let response;
      try {
        response = await requireBetaAi().models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents,
        });
      } catch (primaryErr) {
        const raw = primaryErr instanceof Error ? primaryErr.message : String(primaryErr ?? '');
        if (!isRetryableUpstreamError(primaryErr) && !/\b(400|404)\b/.test(raw)) {
          throw primaryErr;
        }
        await new Promise((r) => setTimeout(r, 300));
        response = await requireAi().models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents,
        });
      }

      res.json({ transcript: (response.text ?? '').trim() });
    } catch (error) {
      safeLogError('Transcribe API error:', error);
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Ensure unknown /api/* routes always return JSON (never HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'مسار API غير موجود.' });
  });

  // Ensure JSON parse/middleware errors on /api/* always return JSON (never HTML)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api') || err instanceof SyntaxError) {
      const status =
        typeof (err as { status?: number })?.status === 'number'
          ? (err as { status: number }).status
          : 400;
      res.status(status).json({
        error:
          err instanceof SyntaxError
            ? 'صيغة JSON غير صالحة في الطلب.'
            : 'حدث خطأ أثناء معالجة طلب API.',
      });
      return;
    }
    next(err);
  });

  const server = http.createServer(app);

  // 4. Real-Time Bidirectional Gemini 4 Live API WebSocket Bridge (/api/live)
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url ?? '/', `http://${request.headers.host || 'localhost'}`).pathname;
    if (pathname === '/api/live') {
      if (!isAllowedOrigin(request.headers.origin, request.headers)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', async (clientWs: WebSocket, req) => {
    if (!GEMINI_API_KEY) {
      clientWs.send(JSON.stringify(MISSING_KEY_PAYLOAD));
      clientWs.close();
      return;
    }

    const reqUrl = new URL(req.url ?? '/api/live', `http://${req.headers.host}`);
    const voiceId = (reqUrl.searchParams.get('voiceId') || 'young_man') as VoiceId;
    const dialect = (reqUrl.searchParams.get('dialect') || 'auto') as ArabicDialectId;
    const language = (reqUrl.searchParams.get('language') || 'auto') as LanguageId;
    const preset = getVoicePreset(voiceId);

    const buildLiveSystemInstruction = (lang: LanguageId, dial: ArabicDialectId) => {
      const dInfo = ARABIC_DIALECTS.find((d) => d.id === dial) ?? ARABIC_DIALECTS[0];
      return [
        'You are the intelligent 3D AI Companion in Robo Baby AI — natural, warm, sharp, and expressive.',
        `Language preference: ${lang}. Arabic Dialect preference: ${dInfo.promptHint}`,
        'Speak naturally with realistic human warmth and concise clarity. Switch languages seamlessly whenever the user switches.',
        'Use Google Search when asked about current events, news, weather, prices, or live facts.',
        'Call triggerRobotAnimation when the user asks you to move, dance, wave, sit, stand, sleep, laugh, or when expressing clear emotion.',
      ].join('\n');
    };

    const triggerAnimationTool: FunctionDeclaration = {
      name: 'triggerRobotAnimation',
      description: 'Trigger a 3D movement or facial expression on the companion character.',
      behavior: Behavior.NON_BLOCKING,
      parameters: {
        type: Type.OBJECT,
        properties: {
          animation: {
            type: Type.STRING,
            description:
              'One of: idle, walking, running, sitting, standing, dancing, waving, laughing, thinking, listening, talking, searching, sleeping, happy, sad, surprised, error',
          },
          emotion: {
            type: Type.STRING,
            description:
              'One of: neutral, happy, laughing, thinking, listening, talking, searching, sleeping, sad, surprised, error',
          },
        },
        required: ['animation', 'emotion'],
      },
    };

    const pingInterval = setInterval(() => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.ping();
      }
    }, 25_000);

    let session: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    try {
      session = await requireBetaAi().live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: preset.geminiVoiceName },
            },
          },
          tools: [
            { googleSearch: {} },
            { functionDeclarations: [triggerAnimationTool] },
          ],
          systemInstruction: buildLiveSystemInstruction(language, dialect),
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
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
              clientWs.send(JSON.stringify({ interactionStatus: 'in_progress' }));
            } else if (content?.interactionStatus === InteractionStatus.IDLE) {
              clientWs.send(JSON.stringify({ interactionStatus: 'idle' }));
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
              if (call.name === 'triggerRobotAnimation') {
                const args = (call.args ?? {}) as {
                  animation?: string;
                  emotion?: string;
                };
                clientWs.send(
                  JSON.stringify({
                    animation: args.animation,
                    emotion: args.emotion,
                  })
                );
                session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: call.id,
                      name: call.name,
                      response: { ok: true },
                    },
                  ],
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
                  code: formatted.status,
                })
              );
            }
          },
        },
      });

      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ ready: true }));
      }
    } catch (err) {
      safeLogError('Live API connection error:', err);
      const formatted = formatGeminiError(err);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            error: formatted.message,
            code: formatted.status,
          })
        );
        clientWs.close();
      }
      clearInterval(pingInterval);
      return;
    }

    clientWs.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          audio?: string;
          text?: string;
          updateContext?: { language?: LanguageId; dialect?: ArabicDialectId };
        };
        if (msg.audio && session) {
          session.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.text && session) {
          session.sendRealtimeInput({ text: msg.text });
        } else if (msg.updateContext && session) {
          session.sendContextUpdate({
            systemInstruction: buildLiveSystemInstruction(
              msg.updateContext.language ?? language,
              msg.updateContext.dialect ?? dialect
            ),
          });
        }
      } catch (e) {
        safeLogError('Invalid Live WS message:', e);
      }
    });

    clientWs.on('close', () => {
      clearInterval(pingInterval);
      try {
        session?.close();
      } catch {
        // Ignore close errors
      }
    });
  });

  // Mount Vite middlewares in development, or serve static dist/ in production
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('offline.html')
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: {
          server,
          path: '/vite-ws',
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Robo Baby AI server listening on http://0.0.0.0:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  safeLogError('Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  safeLogError('Uncaught server exception:', err);
});

startServer();
