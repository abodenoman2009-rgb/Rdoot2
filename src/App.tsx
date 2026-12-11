import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Keyboard,
  MessageSquare,
  Mic,
  MicOff,
  Play,
  Plus,
  Search,
  Send,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import {
  ANIMATION_CATALOG,
  ARABIC_DIALECTS,
  getVoicePreset,
} from './shared/catalog';
import {
  parseDialectSwitchCommand,
  parseMovementCommand,
  shouldTriggerWebSearch,
} from './shared/commands';
import { buildAdaptiveContextPayload } from './shared/contextMemory';
import { extractSpeakablePhrase } from './shared/streamingMeta';
import type {
  AnimationState,
  ChatMessage,
  ConversationSummary,
  EmotionState,
  RobotStateMode,
  SearchSource,
  UserSettings,
  VoiceId,
} from './shared/types';
import {
  auth,
  formatAuthError,
  logOut,
  refreshSignedInUser,
  resendVerificationEmail,
  resetUserPassword,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
  updateAuthDisplayName,
  type User,
} from './lib/firebase';
import {
  clearAllConversationsRemote,
  createLocalBackupSnapshot,
  deleteConversationRemote,
  ensureUserProfile,
  fetchConversationMessages,
  fetchConversationsPage,
  loadLocalCache,
  loadLocalSettings,
  migrateLocalDataToCloud,
  persistConversationExchange,
  saveLocalCache,
  saveLocalSettings,
  updateUserDisplayNameRemote,
  updateUserSettingsRemote,
} from './lib/memoryStore';
import { RobotStage } from './three/RobotStage';
import { useAudioEngine, type SpeechStreamController } from './hooks/useAudioEngine';
import { useNetworkAdaptive } from './hooks/useOnlineStatus';
import type { DrawerTab } from './components/ControlDrawer';

const ControlDrawer = lazy(() =>
  import('./components/ControlDrawer').then((m) => ({ default: m.ControlDrawer }))
);

function makeId(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function safeReadJson<T>(res: Response): Promise<T> {
  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('application/json')) {
    const snippet = (await res.text().catch(() => '')).trim();
    if (snippet.startsWith('<')) {
      throw new Error('استجابة غير متوقعة من الخادم (HTML بدلاً من JSON). تأكد من تشغيل الخادم بشكل صحيح.');
    }
    throw new Error('تعذر قراءة استجابة الخادم بصيغة JSON.');
  }
  return (await res.json()) as T;
}

const MODE_LABELS: Record<RobotStateMode, string> = {
  idle: 'متصل وجاهز للحوار',
  listening: 'يستمع إليك الآن',
  thinking: 'يفكر ويحلل السؤال',
  searching: 'يبحث في الإنترنت الآن',
  talking: 'يتحدث معك الآن',
  error: 'تعذر إكمال الطلب',
  offline: 'وضع عدم الاتصال',
};

interface PendingImage {
  dataUrl: string;
  base64: string;
  mimeType: string;
  name: string;
}

export default function App() {
  const { isOnline, networkTier, reportLatencySample } = useNetworkAdaptive();
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [saveMemory, setSaveMemory] = useState(true);

  const [settings, setSettings] = useState<UserSettings>(() => loadLocalSettings());
  const [volume, setVolume] = useState(1);
  const [animation, setAnimation] = useState<AnimationState>('idle');
  const [emotion, setEmotion] = useState<EmotionState>('neutral');
  const [robotMode, setRobotMode] = useState<RobotStateMode>('idle');
  const [moveTarget, setMoveTarget] = useState<{ x: number; z: number } | null>(null);

  const [activeConvId, setActiveConvId] = useState<string>(() => makeId('conv'));
  const [conversations, setConversations] = useState<ConversationSummary[]>(
    () => loadLocalCache().conversations
  );
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const [isLoadingMoreConversations, setIsLoadingMoreConversations] = useState(false);
  const convCursorRef = useRef<QueryDocumentSnapshot | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [drawerTab, setDrawerTab] = useState<DrawerTab>(null);
  const [showTranscript, setShowTranscript] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [webSearchMode, setWebSearchMode] = useState(false);
  const [exportGLBFn, setExportGLBFn] = useState<(() => Promise<void>) | null>(null);

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const inFlightRef = useRef(false);
  const activeChatAbortRef = useRef<AbortController | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const activeConvIdRef = useRef(activeConvId);
  activeConvIdRef.current = activeConvId;
  const livePendingUserMsgRef = useRef<ChatMessage | null>(null);

  const syncVerifiedUserCloudState = useCallback(async (verifiedUser: User) => {
    const profile = await ensureUserProfile(verifiedUser);
    setSettings(profile.settings);
    saveLocalSettings(profile.settings);
    setSaveMemory(profile.saveMemory);

    await migrateLocalDataToCloud(verifiedUser.uid).catch((err) =>
      console.warn('Local migration notice:', err)
    );

    const page = await fetchConversationsPage(verifiedUser.uid, 25, null);
    convCursorRef.current = page.lastDoc;
    setHasMoreConversations(page.hasMore);
    setConversations(page.items);
  }, []);

  // Firebase Auth subscription & remote profile/history sync
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        convCursorRef.current = null;
        setHasMoreConversations(false);
        setConversations(loadLocalCache().conversations);
        return;
      }
      if (!nextUser.emailVerified) {
        return;
      }

      try {
        await syncVerifiedUserCloudState(nextUser);
      } catch (err) {
        console.error('Failed to load user profile:', err);
      }
    });
    return unsub;
  }, [syncVerifiedUserCloudState]);

  // Scroll conversation side panel when messages update
  useEffect(() => {
    if (showTranscript) {
      transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, showTranscript]);

  // Cache local settings
  useEffect(() => {
    saveLocalSettings(settings);
  }, [settings]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<UserSettings>) => {
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        saveLocalSettings(next);
        if (user && user.emailVerified) {
          updateUserSettingsRemote(user.uid, next).catch((err) =>
            console.error('Settings sync failed:', err)
          );
        }
        return next;
      });
    },
    [user]
  );

  const handleExportReady = useCallback((fn: () => Promise<void>) => {
    setExportGLBFn(() => fn);
  }, []);

  const persistTurnIfAllowed = useCallback(
    async (userMsg: ChatMessage, botMsg: ChatMessage, priorMsgs?: ChatMessage[]) => {
      const convId = activeConvIdRef.current;
      const prevMsgs = priorMsgs ?? messagesRef.current;
      const isNew = prevMsgs.length === 0;
      const title =
        prevMsgs.find((m) => m.role === 'user')?.text.slice(0, 60) ||
        userMsg.text.slice(0, 60);

      if (saveMemory) {
        const nextConvs = [
          {
            id: convId,
            title,
            dialect: settingsRef.current.dialect,
            language: settingsRef.current.language,
            messageCount: prevMsgs.length + 2,
            lastMessagePreview: botMsg.text.slice(0, 120),
            updatedAt: Date.now(),
          },
          ...conversations.filter((c) => c.id !== convId),
        ];
        setConversations(nextConvs);
        const cache = loadLocalCache();
        cache.messagesByConv[convId] = [...prevMsgs, userMsg, botMsg];
        saveLocalCache(nextConvs, cache.messagesByConv);
      }

      if (user && user.emailVerified && saveMemory) {
        try {
          await persistConversationExchange({
            uid: user.uid,
            conversationId: convId,
            isNewConversation: isNew,
            title,
            dialect: settingsRef.current.dialect,
            language: settingsRef.current.language,
            previousCount: prevMsgs.length,
            userMessage: userMsg,
            assistantMessage: botMsg,
          });
        } catch (err) {
          console.error('Failed to persist conversation to Firestore:', err);
        }
      }
    },
    [conversations, saveMemory, user]
  );

  const handleLiveUserTranscript = useCallback(
    (text: string, isFinal?: boolean) => {
      if (!isFinal) return;
      const clean = text.trim();
      if (!clean) return;
      const userMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'user',
        text: clean,
        animation: 'listening',
        emotion: 'listening',
        sources: [],
        timestamp: Date.now(),
      };
      livePendingUserMsgRef.current = userMsg;
      setMessages((prev) => [...prev, userMsg]);
    },
    []
  );

  const handleLiveModelTranscript = useCallback(
    (text: string, isFinal?: boolean, sources?: SearchSource[]) => {
      if (!isFinal) return;
      const clean = text.trim();
      if (!clean) return;
      const safeSources = (sources ?? []).filter((s) => isSafeHttpUrl(s.url));
      const botMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'assistant',
        text: clean,
        animation,
        emotion,
        sources: safeSources,
        usedSearch: safeSources.length > 0,
        timestamp: Date.now(),
      };
      const pendingUser = livePendingUserMsgRef.current;
      livePendingUserMsgRef.current = null;
      const priorMsgs = pendingUser
        ? messagesRef.current.filter((m) => m.id !== pendingUser.id)
        : messagesRef.current;
      setMessages((prev) => [...prev, botMsg]);
      if (pendingUser) {
        void persistTurnIfAllowed(pendingUser, botMsg, priorMsgs);
      }
    },
    [animation, emotion, persistTurnIfAllowed]
  );

  const handleLiveAnimation = useCallback(
    (nextAnim: AnimationState, nextEmotion: EmotionState) => {
      setAnimation(nextAnim);
      setEmotion(nextEmotion);
    },
    []
  );

  const processInputRef = useRef<
    (text: string, forceSearch?: boolean, fromVoice?: boolean) => Promise<void>
  >(async () => {});

  const audioEngine = useAudioEngine({
    settings,
    volume,
    networkTier,
    onUserTranscript: async (transcript) => {
      await processInputRef.current(transcript, false, true);
    },
    onLiveUserTranscript: handleLiveUserTranscript,
    onLiveModelTranscript: handleLiveModelTranscript,
    onLiveAnimation: handleLiveAnimation,
    onError: (msg) => {
      setErrorBanner(msg);
      setAnimation('error');
      setEmotion('error');
      setRobotMode('error');
    },
  });

  // Push language/dialect updates to active Gemini Live session mid-call
  useEffect(() => {
    if (audioEngine.isLiveConnected) {
      audioEngine.updateLiveContext(settings.language, settings.dialect);
    }
  }, [audioEngine.isLiveConnected, audioEngine.updateLiveContext, settings.dialect, settings.language]);

  const cancelAllProcessing = useCallback(() => {
    activeChatAbortRef.current?.abort();
    activeChatAbortRef.current = null;
    inFlightRef.current = false;
    setIsSending(false);
    setErrorBanner(null);
    audioEngine.stopSpeaking();
    audioEngine.stopRecording();
    audioEngine.abortTranscription();
    if (audioEngine.isLiveConnected || audioEngine.isLiveConnecting) {
      audioEngine.stopLiveSession();
    }
  }, [audioEngine]);

  // Sync visual state with audio engine status
  useEffect(() => {
    if (audioEngine.isRecording || audioEngine.isLiveConnected) {
      setRobotMode('listening');
      if (animation === 'idle' || animation === 'sleeping' || animation === 'error') {
        setAnimation('listening');
        setEmotion('listening');
      }
    } else if (audioEngine.isSpeaking) {
      setRobotMode('talking');
    } else if (!isSending && !audioEngine.isTranscribing) {
      if (robotMode !== 'error') {
        setRobotMode('idle');
      }
    }
  }, [
    animation,
    audioEngine.isLiveConnected,
    audioEngine.isRecording,
    audioEngine.isSpeaking,
    audioEngine.isTranscribing,
    isSending,
    robotMode,
  ]);

  const handleTriggerAnimation = useCallback((anim: AnimationState) => {
    setAnimation(anim);
    if (anim === 'walking') {
      setMoveTarget({ x: 0.75, z: 0.65 });
    } else if (anim === 'running') {
      setMoveTarget({ x: -0.85, z: 0.75 });
    } else if (anim === 'sitting' || anim === 'standing' || anim === 'sleeping') {
      setMoveTarget({ x: 0, z: 0 });
    } else {
      setMoveTarget(null);
    }

    if (anim === 'happy' || anim === 'dancing' || anim === 'waving') {
      setEmotion('happy');
    } else if (anim === 'laughing') {
      setEmotion('laughing');
    } else if (anim === 'sad') {
      setEmotion('sad');
    } else if (anim === 'surprised') {
      setEmotion('surprised');
    } else if (anim === 'thinking') {
      setEmotion('thinking');
    } else if (anim === 'searching') {
      setEmotion('searching');
    } else if (anim === 'error') {
      setEmotion('error');
    } else if (anim === 'sleeping') {
      setEmotion('sleeping');
    } else if (anim === 'listening') {
      setEmotion('listening');
    } else {
      setEmotion('neutral');
    }
  }, []);

  const handleReplayMessage = useCallback(
    async (msg: ChatMessage) => {
      audioEngine.primeAudio();
      if (audioEngine.isSpeaking && audioEngine.speakingMessageId === msg.id) {
        audioEngine.stopSpeaking();
        setAnimation('idle');
        setEmotion('happy');
        return;
      }
      setAnimation('talking');
      setEmotion(msg.emotion || 'happy');
      setRobotMode('talking');
      await audioEngine.speakText(msg.text, undefined, msg.emotion, msg.id, true);
      setAnimation('idle');
      setEmotion('happy');
      setRobotMode('idle');
    },
    [audioEngine]
  );

  const handleImageFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        setErrorBanner('يرجى اختيار ملف صورة صالح (PNG, JPG, WebP).');
        return;
      }
      if (file.size > 8 * 1024 * 1024) {
        setErrorBanner('حجم الصورة كبير جداً. يرجى اختيار صورة أقل من 8 ميجابايت.');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        if (commaIdx > -1) {
          setPendingImage({
            dataUrl: result,
            base64: result.slice(commaIdx + 1),
            mimeType: file.type,
            name: file.name,
          });
          setErrorBanner(null);
        }
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    },
    []
  );

  const processUserMessage = useCallback(
    async (rawInput: string, forceSearch = false, fromVoice = false) => {
      const text = rawInput.trim();
      const attachedImage = pendingImage;
      if ((!text && !attachedImage) || inFlightRef.current) return;

      inFlightRef.current = true;
      audioEngine.primeAudio();
      setErrorBanner(null);
      audioEngine.stopSpeaking();

      const displayPrompt = text || 'حلل هذه الصورة واشرح محتواها.';
      const userMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'user',
        text: displayPrompt,
        animation: 'listening',
        emotion: 'listening',
        sources: [],
        timestamp: Date.now(),
        imagePreviewUrl: attachedImage?.dataUrl,
      };

      const priorMessages = messagesRef.current;
      const botMsgId = makeId('msg');
      const streamCtrl = activeChatAbortRef.current;
      streamCtrl?.abort();
      const chatAbort = new AbortController();
      activeChatAbortRef.current = chatAbort;

      const timeoutMs =
        networkTier === 'slow' ? 45_000 : networkTier === 'medium' ? 30_000 : 22_000;
      let timedOut = false;
      const timeoutId = window.setTimeout(() => {
        timedOut = true;
        chatAbort.abort();
      }, timeoutMs);

      setMessages((prev) => [...prev, userMsg]);
      setInputText('');
      setPendingImage(null);

      const speechSessionHolder: { current: SpeechStreamController | null } = {
        current: null,
      };

      try {
        // 1. Check immediate 3D movement command (never confused with normal questions)
        if (!attachedImage && text) {
          const moveCmd = parseMovementCommand(text);
          if (moveCmd.isCommand && moveCmd.animation) {
            handleTriggerAnimation(moveCmd.animation);
            if (moveCmd.moveTarget) {
              setMoveTarget(moveCmd.moveTarget);
            }
            const isEnglish = /^[a-zA-Z0-9\s!?.,']+$/.test(text);
            const replyText = isEnglish ? moveCmd.replyEn! : moveCmd.replyAr!;
            const botMsg: ChatMessage = {
              id: botMsgId,
              role: 'assistant',
              text: replyText,
              animation: moveCmd.animation,
              emotion: moveCmd.emotion ?? 'happy',
              sources: [],
              timestamp: Date.now(),
            };
            setMessages((prev) => [...prev, botMsg]);
            await persistTurnIfAllowed(userMsg, botMsg, priorMessages);
            await audioEngine.speakText(replyText, undefined, botMsg.emotion, botMsg.id);
            if (fromVoice && settingsRef.current.continuousMode) {
              audioEngine.startRecording();
            }
            return;
          }
        }

        // 2. Check voice/text dialect switching command
        const switchedDialect = text ? parseDialectSwitchCommand(text) : null;
        if (switchedDialect) {
          handleUpdateSettings({ dialect: switchedDialect });
        }

        if (!isOnline) {
          setAnimation('error');
          setEmotion('error');
          setRobotMode('offline');
          setErrorBanner(
            'أنت غير متصل بالإنترنت حالياً. المحادثة الذكية والبحث المباشر يحتاجان إلى اتصال بالإنترنت، بينما يمكنك استعراض سجل المحادثات المحفوظ محلياً.'
          );
          return;
        }

        const willSearch = forceSearch || (text ? shouldTriggerWebSearch(text) : false);
        setIsSending(true);
        setRobotMode(willSearch ? 'searching' : 'thinking');
        setAnimation(willSearch ? 'searching' : 'thinking');
        setEmotion(willSearch ? 'searching' : 'thinking');

        const { history, contextSummary } = buildAdaptiveContextPayload(
          priorMessages,
          networkTier
        );
        const requestBody = JSON.stringify({
          message: displayPrompt,
          history,
          contextSummary,
          language: settingsRef.current.language,
          dialect: switchedDialect ?? settingsRef.current.dialect,
          autoDetectLang: settingsRef.current.autoDetectLang,
          forceSearch,
          networkTier,
          image: attachedImage
            ? { data: attachedImage.base64, mimeType: attachedImage.mimeType }
            : null,
        });

        const startedAt = performance.now();
        let firstTextMs: number | undefined;
        let firstAudioMs: number | undefined;
        let accumulatedText = '';
        let phraseBuffer = '';
        let streamedAdded = false;
        let finalAnim: AnimationState = 'talking';
        let finalEmotion: EmotionState = 'happy';
        let finalSources: SearchSource[] = [];
        let finalUsedSearch = willSearch;

        const upsertStreamingBot = (nextText: string, streaming: boolean) => {
          const msgObj: ChatMessage = {
            id: botMsgId,
            role: 'assistant',
            text: nextText,
            animation: finalAnim,
            emotion: finalEmotion,
            sources: finalSources,
            usedSearch: finalUsedSearch,
            timestamp: Date.now(),
            streaming,
          };
          setMessages((prev) => {
            if (!streamedAdded) {
              streamedAdded = true;
              return [...prev, msgObj];
            }
            return prev.map((m) => (m.id === botMsgId ? msgObj : m));
          });
        };

        const runStreamingChat = async (): Promise<void> => {
          const res = await fetch('/api/chat/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: chatAbort.signal,
            body: requestBody,
          });

          const ctype = res.headers.get('content-type') || '';
          if (!res.ok) {
            const errData = ctype.includes('application/json')
              ? await safeReadJson<{ error?: string }>(res).catch(() => ({ error: undefined }))
              : { error: undefined };
            throw new Error(
              errData.error ||
                (res.status === 503
                  ? 'الخدمة غير متاحة مؤقتاً أو مفتاح Gemini غير مضاف.'
                  : 'تعذر الحصول على رد من الذكاء الاصطناعي.')
            );
          }

          if (!ctype.includes('text/event-stream') || !res.body) {
            throw new Error('STREAM_UNAVAILABLE');
          }

          speechSessionHolder.current = audioEngine.beginSpeechStreamSession(
            'happy',
            botMsgId,
            () => {
              if (firstAudioMs === undefined) {
                firstAudioMs = Math.round(performance.now() - startedAt);
              }
            }
          );

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let sseBuf = '';

          const handleBlock = (block: string) => {
            let eventName = 'message';
            let dataLine = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (!dataLine) return;
            const payload = JSON.parse(dataLine) as {
              delta?: string;
              animation?: AnimationState;
              emotion?: EmotionState;
              sources?: SearchSource[];
              usedSearch?: boolean;
              error?: string;
            };

            if (eventName === 'error') {
              throw new Error(payload.error || 'تعذر إكمال البث المباشر للرد.');
            }
            if (eventName === 'chunk' && payload.delta) {
              if (firstTextMs === undefined) {
                firstTextMs = Math.round(performance.now() - startedAt);
                reportLatencySample(firstTextMs);
                setRobotMode('talking');
                setAnimation('talking');
                setEmotion('happy');
              }
              accumulatedText += payload.delta;
              phraseBuffer += payload.delta;
              upsertStreamingBot(accumulatedText, true);

              const { phrase, rest } = extractSpeakablePhrase(phraseBuffer, false);
              if (phrase) {
                phraseBuffer = rest;
                speechSessionHolder.current?.enqueuePhrase(phrase);
              }
            }
            if (eventName === 'done') {
              finalAnim = payload.animation || 'talking';
              finalEmotion = payload.emotion || 'happy';
              finalSources = payload.sources ?? [];
              finalUsedSearch = Boolean(payload.usedSearch);
            }
          };

          while (true) {
            if (chatAbort.signal.aborted) {
              reader.cancel().catch(() => {});
              throw new DOMException('Aborted', 'AbortError');
            }
            const { value, done } = await reader.read();
            if (done) break;
            sseBuf += decoder.decode(value, { stream: true });
            let sepIdx: number;
            while ((sepIdx = sseBuf.indexOf('\n\n')) !== -1) {
              const block = sseBuf.slice(0, sepIdx).trim();
              sseBuf = sseBuf.slice(sepIdx + 2);
              if (block) handleBlock(block);
            }
          }
          if (sseBuf.trim()) {
            handleBlock(sseBuf.trim());
          }
        };

        try {
          await runStreamingChat();
        } catch (streamErr) {
          if (
            (streamErr as Error).name === 'AbortError' ||
            accumulatedText.trim().length > 0
          ) {
            throw streamErr;
          }
          speechSessionHolder.current?.abort();
          speechSessionHolder.current = null;

          // Fallback / retry once on non-streaming /api/chat endpoint
          const fallbackRes = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: chatAbort.signal,
            body: requestBody,
          });
          const data = await safeReadJson<{
            reply?: string;
            animation?: AnimationState;
            emotion?: EmotionState;
            sources?: SearchSource[];
            usedSearch?: boolean;
            error?: string;
          }>(fallbackRes);

          if (!fallbackRes.ok) {
            throw new Error(data.error || 'تعذر الحصول على رد من الذكاء الاصطناعي.');
          }
          accumulatedText = data.reply || 'أهلاً بك!';
          finalAnim = data.animation || 'talking';
          finalEmotion = data.emotion || 'happy';
          finalSources = data.sources ?? [];
          finalUsedSearch = Boolean(data.usedSearch);
          firstTextMs = Math.round(performance.now() - startedAt);
          reportLatencySample(firstTextMs);
          setAnimation(finalAnim);
          setEmotion(finalEmotion);
          setRobotMode('talking');
          upsertStreamingBot(accumulatedText, false);
          await audioEngine.speakText(accumulatedText, undefined, finalEmotion, botMsgId);
        }

        const replyText = accumulatedText.trim() || 'أهلاً بك!';
        setAnimation(finalAnim);
        setEmotion(finalEmotion);
        setRobotMode('talking');

        const botMsg: ChatMessage = {
          id: botMsgId,
          role: 'assistant',
          text: replyText,
          animation: finalAnim,
          emotion: finalEmotion,
          sources: finalSources,
          usedSearch: finalUsedSearch,
          timestamp: Date.now(),
          streaming: false,
          latency: {
            firstTextMs,
            firstAudioMs,
            totalMs: Math.round(performance.now() - startedAt),
          },
        };

        if (streamedAdded) {
          setMessages((prev) => prev.map((m) => (m.id === botMsgId ? botMsg : m)));
        } else {
          setMessages((prev) => [...prev, botMsg]);
        }

        if (speechSessionHolder.current) {
          const { phrase } = extractSpeakablePhrase(phraseBuffer, true);
          if (phrase) {
            speechSessionHolder.current.enqueuePhrase(phrase);
          }
          await Promise.all([
            persistTurnIfAllowed(userMsg, botMsg, priorMessages),
            speechSessionHolder.current.finish(),
          ]);
        } else {
          await persistTurnIfAllowed(userMsg, botMsg, priorMessages);
        }

        if (finalAnim === 'talking' || finalAnim === 'searching') {
          setAnimation('idle');
          setEmotion('happy');
        }
        setRobotMode(isOnline ? 'idle' : 'offline');

        if (fromVoice && settingsRef.current.continuousMode) {
          audioEngine.startRecording();
        }
      } catch (err) {
        speechSessionHolder.current?.abort();
        if ((err as Error).name === 'AbortError' && !timedOut) {
          setRobotMode(isOnline ? 'idle' : 'offline');
          return;
        }
        setAnimation('error');
        setEmotion('error');
        setRobotMode('error');
        setErrorBanner(
          timedOut
            ? 'انتهت مهلة الطلب بسبب بطء أو انقطاع الاتصال. حاول مرة أخرى.'
            : err instanceof Error
              ? err.message
              : 'حدث خطأ أثناء الاتصال بالمساعد.'
        );
      } finally {
        window.clearTimeout(timeoutId);
        if (activeChatAbortRef.current === chatAbort) {
          activeChatAbortRef.current = null;
        }
        setIsSending(false);
        inFlightRef.current = false;
      }
    },
    [
      audioEngine,
      handleTriggerAnimation,
      handleUpdateSettings,
      isOnline,
      networkTier,
      pendingImage,
      persistTurnIfAllowed,
      reportLatencySample,
    ]
  );

  processInputRef.current = processUserMessage;

  const handlePreviewVoice = useCallback(
    async (voiceId: VoiceId) => {
      audioEngine.primeAudio();
      const preset = getVoicePreset(voiceId);
      setAnimation('talking');
      setEmotion('happy');
      setRobotMode('talking');
      await audioEngine.speakText(
        `مرحباً، أنا رفيقك الذكي ثلاثي الأبعاد، وهذا هو ${preset.labelAr}.`,
        voiceId,
        'happy',
        undefined,
        true
      );
      setAnimation('idle');
      setEmotion('happy');
      setRobotMode('idle');
    },
    [audioEngine]
  );

  const handleSelectConversation = useCallback(
    async (convId: string) => {
      cancelAllProcessing();
      setActiveConvId(convId);
      if (user && user.emailVerified && isOnline) {
        try {
          const loaded = await fetchConversationMessages(user.uid, convId);
          setMessages(loaded);
          setShowTranscript(true);
          setDrawerTab(null);
          return;
        } catch (err) {
          console.error('Failed loading conversation:', err);
        }
      }
      const cached = loadLocalCache().messagesByConv[convId] ?? [];
      setMessages(cached);
      setShowTranscript(true);
      setDrawerTab(null);
    },
    [cancelAllProcessing, isOnline, user]
  );

  const handleNewConversation = useCallback(() => {
    cancelAllProcessing();
    setActiveConvId(makeId('conv'));
    setMessages([]);
    setPendingImage(null);
    setAnimation('waving');
    setEmotion('happy');
    setRobotMode(isOnline ? 'idle' : 'offline');
    setDrawerTab(null);
  }, [cancelAllProcessing, isOnline]);

  const handleDeleteConversation = useCallback(
    async (convId: string) => {
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      const cache = loadLocalCache();
      delete cache.messagesByConv[convId];
      saveLocalCache(
        cache.conversations.filter((c) => c.id !== convId),
        cache.messagesByConv
      );
      if (activeConvId === convId) {
        setActiveConvId(makeId('conv'));
        setMessages([]);
      }
      if (user && user.emailVerified) {
        await deleteConversationRemote(user.uid, convId);
      }
    },
    [activeConvId, user]
  );

  const handleClearAllMemory = useCallback(async () => {
    createLocalBackupSnapshot();
    setConversations([]);
    setMessages([]);
    setActiveConvId(makeId('conv'));
    saveLocalCache([], {});
    convCursorRef.current = null;
    setHasMoreConversations(false);
    if (user && user.emailVerified) {
      await clearAllConversationsRemote(user.uid);
    }
  }, [user]);

  const handleToggleSaveMemory = useCallback(
    async (next: boolean) => {
      setSaveMemory(next);
      if (user && user.emailVerified) {
        await updateUserSettingsRemote(user.uid, settings, next);
      }
    },
    [settings, user]
  );

  const handleLoadMoreConversations = useCallback(async () => {
    if (!user || !user.emailVerified || !convCursorRef.current || isLoadingMoreConversations) {
      return;
    }
    setIsLoadingMoreConversations(true);
    try {
      const page = await fetchConversationsPage(user.uid, 25, convCursorRef.current);
      convCursorRef.current = page.lastDoc;
      setHasMoreConversations(page.hasMore);
      setConversations((prev) => {
        const existing = new Set(prev.map((c) => c.id));
        const merged = [...prev, ...page.items.filter((c) => !existing.has(c.id))];
        return merged.sort((a, b) => b.updatedAt - a.updatedAt);
      });
    } catch (err) {
      console.error('Failed to load older conversations:', err);
    } finally {
      setIsLoadingMoreConversations(false);
    }
  }, [isLoadingMoreConversations, user]);

  const handleExportBackup = useCallback(() => {
    const snapshot = createLocalBackupSnapshot();
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `robo-baby-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const lastAssistantMessage = [...messages]
    .reverse()
    .find((m) => m.role === 'assistant');

  const currentVoiceLabel = getVoicePreset(settings.voiceId).labelAr;
  const currentDialectLabel =
    ARABIC_DIALECTS.find((d) => d.id === settings.dialect)?.labelAr ?? 'تلقائي';
  const currentAnimLabel =
    ANIMATION_CATALOG.find((a) => a.id === animation)?.labelAr ?? animation;

  const showInitialGreeting =
    messages.length === 0 &&
    !isSending &&
    !audioEngine.isRecording &&
    !audioEngine.isLiveConnected &&
    !audioEngine.isTranscribing &&
    robotMode === 'idle';

  return (
    <div
      className="relative w-screen h-screen overflow-hidden bg-[#16191d] text-white select-none"
      data-robot-mode={robotMode}
      data-robot-animation={animation}
    >
      {/* Full-Viewport 3D Character & Golden-Hour Airfield Stage */}
      <div className="absolute inset-0 z-0">
        <RobotStage
          animation={animation}
          emotion={emotion}
          robotMode={robotMode}
          appearance={{
            outfit: settings.outfit,
            primaryColor: settings.primaryColor,
            accentColor: settings.accentColor,
            eyeColor: settings.eyeColor,
          }}
          ecoMode={settings.ecoMode}
          moveTarget={moveTarget}
          analyserNode={audioEngine.analyserNode}
          isSpeaking={audioEngine.isSpeaking}
          onExportReady={handleExportReady}
        />
      </div>

      {/* Measured Contrast Scrim Behind Lower Text & Controls */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-10 h-[56vh] bg-gradient-to-t from-black/82 via-black/40 to-transparent"
      />

      {/* Offline / Error Status Notice (Top-Center Only When Active) */}
      {(!isOnline || errorBanner) && (
        <div className="fixed top-4 inset-x-0 z-30 mx-auto max-w-md px-4">
          <div
            role="status"
            className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl border border-amber-500/40 bg-[#1a1508]/95 text-amber-200 text-xs shadow-xl"
          >
            <div className="flex items-center gap-2 min-w-0">
              {!isOnline && <WifiOff className="w-4 h-4 shrink-0" />}
              <span className="line-clamp-2 leading-relaxed">
                {!isOnline
                  ? 'وضع عدم الاتصال: المحادثة الذكية والبحث المباشر يحتاجان للإنترنت، بينما سجل المحادثات المحفوظ متاح.'
                  : errorBanner}
              </span>
            </div>
            {errorBanner && (
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  if (robotMode === 'error') {
                    setRobotMode('idle');
                    setAnimation('idle');
                    setEmotion('neutral');
                  }
                }}
                className="text-amber-300 hover:text-white font-bold shrink-0"
              >
                إغلاق
              </button>
            )}
          </div>
        </div>
      )}

      {/* Conversation History Drawer (Opens on "المحادثة") */}
      {showTranscript && (
        <aside
          aria-label="سجل المحادثة الحالية"
          className="fixed z-30 top-4 left-3 right-3 max-h-[48vh] lg:right-auto lg:left-5 lg:top-5 lg:bottom-6 lg:max-h-none lg:w-[370px] flex flex-col rounded-3xl border border-white/15 bg-[#12161d]/94 shadow-2xl overflow-hidden select-text"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-[#1688f7]" />
              <span className="text-xs font-bold text-white">المحادثة والردود الصوتية</span>
            </div>
            <button
              type="button"
              onClick={() => setShowTranscript(false)}
              className="text-xs text-slate-300 hover:text-white px-2 py-1 rounded-lg hover:bg-white/10"
            >
              إخفاء
            </button>
          </div>
          <div className="flex-1 overflow-y-auto robo-scroll p-3.5 space-y-2.5">
            {messages.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-8">
                اسألني أي سؤال صوتياً أو كتابياً، أو أرفق صورة لتحليلها.
              </p>
            ) : (
              messages.map((msg) => {
                const isPlayingThis =
                  audioEngine.isSpeaking && audioEngine.speakingMessageId === msg.id;
                return (
                  <div
                    key={msg.id}
                    className={`p-3 rounded-2xl text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-[#1688f7]/20 border border-[#1688f7]/35 text-white mr-5'
                        : 'bg-white/8 border border-white/10 text-slate-100 ml-4'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="font-semibold text-[11px] text-slate-300">
                        {msg.role === 'user' ? 'أنت' : 'الرفيق الذكي'}
                      </span>
                      {msg.role === 'assistant' && (
                        <button
                          type="button"
                          onClick={() => handleReplayMessage(msg)}
                          aria-label={
                            isPlayingThis
                              ? 'إيقاف صوت هذه الإجابة'
                              : 'تشغيل صوت هذه الإجابة'
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                            isPlayingThis
                              ? 'bg-amber-400 text-slate-950'
                              : 'bg-[#1688f7]/25 text-sky-200 hover:bg-[#1688f7]/40'
                          }`}
                        >
                          {isPlayingThis ? (
                            <>
                              <Square className="w-2.5 h-2.5" />
                              <span>إيقاف</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-2.5 h-2.5" />
                              <span>استماع</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    {msg.imagePreviewUrl && (
                      <img
                        src={msg.imagePreviewUrl}
                        alt="الصورة المرفقة"
                        className="mb-2 max-h-36 rounded-xl border border-white/15 object-cover"
                      />
                    )}

                    <p className="whitespace-pre-wrap">{msg.text}</p>

                    {msg.sources &&
                      msg.sources.some((src) => isSafeHttpUrl(src.url)) && (
                      <div className="mt-2.5 pt-2 border-t border-white/10 space-y-1">
                        <div className="flex items-center gap-1 text-[11px] font-semibold text-sky-300">
                          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                          <span>مصادر مؤكدة من الويب:</span>
                        </div>
                        {msg.sources
                          .filter((src) => isSafeHttpUrl(src.url))
                          .map((src) => (
                            <a
                              key={src.url}
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center gap-1 text-[11px] text-sky-300 hover:underline truncate"
                            >
                              <ExternalLink className="w-3 h-3 shrink-0" />
                              <span className="truncate">{src.title}</span>
                            </a>
                          ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
            <div ref={transcriptEndRef} />
          </div>
        </aside>
      )}

      {/* Centered Reference UI Overlay Stack */}
      <main className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center px-4 pb-5 sm:pb-6">
        {/* Centered Greeting / Live Companion Text */}
        <div className="pointer-events-auto w-full max-w-[440px] text-center mb-5 select-text">
          {showInitialGreeting ? (
            <>
              <h1 className="text-[27px] sm:text-[32px] font-bold text-white tracking-tight leading-snug drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">
                مرحباً يا صديقي!
              </h1>
              <p className="mt-1 text-sm sm:text-base font-medium text-white/92 drop-shadow-[0_1px_8px_rgba(0,0,0,0.9)]">
                أنا هنا، ماذا تريد أن نفعل اليوم؟
              </p>
            </>
          ) : isSending || audioEngine.isRecording || audioEngine.isLiveConnected || audioEngine.isTranscribing ? (
            <>
              <h1 className="text-xl sm:text-2xl font-bold text-white leading-snug drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">
                {audioEngine.isTranscribing
                  ? 'جاري فهم كلامك...'
                  : audioEngine.isLiveConnected
                    ? 'محادثة صوتية مباشرة'
                    : MODE_LABELS[robotMode]}
              </h1>
              <p className="mt-1 text-xs sm:text-sm font-medium text-white/85 drop-shadow-[0_1px_8px_rgba(0,0,0,0.9)]">
                {currentAnimLabel} · {currentVoiceLabel}
              </p>
            </>
          ) : lastAssistantMessage ? (
            <div className="space-y-1.5">
              <p className="text-sm sm:text-base font-semibold text-white line-clamp-2 leading-relaxed drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)]">
                {lastAssistantMessage.text}
              </p>
              <div className="flex items-center justify-center gap-3 text-xs text-white/85 drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)]">
                <button
                  type="button"
                  onClick={() => handleReplayMessage(lastAssistantMessage)}
                  className="inline-flex items-center gap-1 hover:text-white font-semibold"
                >
                  <Play className="w-3 h-3" />
                  <span>إعادة الصوت</span>
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setShowTranscript(true)}
                  className="hover:text-white font-semibold"
                >
                  عرض التفاصيل
                </button>
              </div>
            </div>
          ) : (
            <p className="text-base font-semibold text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">
              {MODE_LABELS[robotMode]} · {currentAnimLabel}
            </p>
          )}
        </div>

        {/* Three Primary Circular Controls (Speaker | Bright Blue Mic | Keyboard) */}
        <div
          dir="ltr"
          className="pointer-events-auto flex items-center justify-center gap-6 mb-5"
        >
          {/* Left Circle: Speaker Mute/Unmute */}
          <button
            type="button"
            onClick={audioEngine.toggleMute}
            aria-label={audioEngine.isMuted ? 'تفعيل الصوت التلقائي' : 'كتم الصوت التلقائي'}
            title={audioEngine.isMuted ? 'تفعيل الصوت' : 'كتم الصوت'}
            className={`w-12 h-12 rounded-full flex items-center justify-center shadow-lg transition-transform active:scale-95 ${
              audioEngine.isMuted
                ? 'bg-amber-500 text-slate-950'
                : 'bg-[#252d38]/88 hover:bg-[#323c4a] text-white'
            }`}
          >
            {audioEngine.isMuted ? (
              <VolumeX className="w-5 h-5" />
            ) : (
              <Volume2 className="w-5 h-5" />
            )}
          </button>

          {/* Center Large Blue Circle: Main Voice Mic / Interrupt */}
          <button
            type="button"
            onClick={() => {
              audioEngine.primeAudio();
              if (audioEngine.isSpeaking) {
                audioEngine.stopSpeaking();
              } else {
                audioEngine.startRecording();
              }
            }}
            disabled={audioEngine.isTranscribing}
            aria-label={
              audioEngine.isSpeaking
                ? 'إيقاف الصوت'
                : audioEngine.isRecording
                  ? 'إيقاف التسجيل'
                  : 'تحدث بالميكروفون'
            }
            className={`w-[66px] h-[66px] rounded-full flex items-center justify-center shadow-xl transition-transform active:scale-95 ${
              audioEngine.isSpeaking
                ? 'bg-amber-400 text-slate-950'
                : audioEngine.isRecording
                  ? 'bg-emerald-500 text-slate-950'
                  : 'bg-[#1688f7] hover:bg-[#2a96ff] text-white'
            }`}
          >
            {audioEngine.isSpeaking ? (
              <Square className="w-6 h-6" />
            ) : (
              <Mic className="w-7 h-7" />
            )}
          </button>

          {/* Right Circle: Keyboard / Focus Text Input */}
          <button
            type="button"
            onClick={() => {
              setDockCollapsed(false);
              window.setTimeout(() => textInputRef.current?.focus(), 40);
            }}
            aria-label="الكتابة بلوحة المفاتيح"
            title="الكتابة بلوحة المفاتيح"
            className="w-12 h-12 rounded-full bg-[#252d38]/88 hover:bg-[#323c4a] text-white flex items-center justify-center shadow-lg transition-transform active:scale-95"
          >
            <Keyboard className="w-5 h-5" />
          </button>
        </div>

        {/* Secondary Row: Conversation (Right in RTL) | Down Arrow | Settings (Left in RTL) */}
        <div className="pointer-events-auto w-full max-w-[420px] flex items-center justify-between px-5 mb-3.5">
          <button
            type="button"
            onClick={() => setShowTranscript((v) => !v)}
            aria-label="عرض سجل المحادثة الحالية"
            className="min-h-[40px] px-2 text-sm font-semibold text-white/95 hover:text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)] transition-colors whitespace-nowrap"
          >
            المحادثة
          </button>

          <button
            type="button"
            onClick={() => setDockCollapsed((v) => !v)}
            aria-label={dockCollapsed ? 'إظهار شريط الإدخال' : 'إخفاء شريط الإدخال'}
            className="w-9 h-9 rounded-full bg-[#1a1f26]/88 hover:bg-[#2a313c] text-white flex items-center justify-center shadow-md transition-transform active:scale-95"
          >
            {dockCollapsed ? (
              <ArrowUp className="w-4 h-4" />
            ) : (
              <ArrowDown className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setDrawerTab('appearance')}
            aria-label="إعدادات الشخصية والأداء"
            className="min-h-[40px] px-2 text-sm font-semibold text-white/95 hover:text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)] transition-colors whitespace-nowrap"
          >
            الإعدادات
          </button>
        </div>

        {/* Bottom Floating Dark Pill Input Bar */}
        {!dockCollapsed && (
          <div className="pointer-events-auto relative w-full max-w-[430px]">
            {/* + Quick Actions Popover */}
            {showPlusMenu && (
              <div
                role="menu"
                aria-label="خيارات إضافية"
                className="absolute bottom-16 right-0 w-56 rounded-2xl border border-white/15 bg-[#151921]/96 p-1.5 shadow-2xl space-y-1 z-30"
              >
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusMenu(false);
                    fileInputRef.current?.click();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-100 hover:bg-white/10 text-right"
                >
                  <ImagePlus className="w-4 h-4 text-[#1688f7]" />
                  <span>إرفاق صورة للتحليل</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWebSearchMode((v) => !v);
                    setShowPlusMenu(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold text-slate-100 hover:bg-white/10 text-right"
                >
                  <span className="flex items-center gap-2.5">
                    <Search className="w-4 h-4 text-sky-400" />
                    <span>بحث مباشر في الإنترنت</span>
                  </span>
                  {webSearchMode && (
                    <span className="text-[11px] text-emerald-400 font-bold">مفعّل</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusMenu(false);
                    setDrawerTab('animations');
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-100 hover:bg-white/10 text-right"
                >
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  <span>الحركات ({ANIMATION_CATALOG.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusMenu(false);
                    setDrawerTab('voices');
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-100 hover:bg-white/10 text-right"
                >
                  <Volume2 className="w-4 h-4 text-emerald-400" />
                  <span>الأصوات واللهجات ({currentDialectLabel})</span>
                </button>
              </div>
            )}

            {/* Attached Image Preview Strip */}
            {pendingImage && (
              <div className="mb-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-2xl bg-[#151921]/95 border border-white/15">
                <div className="flex items-center gap-2 min-w-0">
                  <img
                    src={pendingImage.dataUrl}
                    alt="معاينة الصورة"
                    className="w-9 h-9 rounded-lg object-cover border border-white/15"
                  />
                  <span className="text-xs text-slate-200 truncate">{pendingImage.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingImage(null)}
                  aria-label="إزالة الصورة المرفقة"
                  className="p-1 text-slate-400 hover:text-rose-300"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Hidden File Input for Image Analysis */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleImageFileSelect}
              className="hidden"
              aria-label="اختيار صورة للتحليل"
            />

            {/* Main Dark Pill Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                processUserMessage(inputText, webSearchMode, false);
              }}
              className="flex items-center gap-1.5 rounded-full bg-[#14171d]/92 border border-white/12 px-2.5 py-1.5 shadow-2xl"
            >
              {/* Rightmost Plus (+) Button */}
              <button
                type="button"
                onClick={() => setShowPlusMenu((v) => !v)}
                aria-label="إرفاق صورة أو خيارات إضافية"
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors shrink-0 ${
                  showPlusMenu || webSearchMode
                    ? 'bg-[#1688f7]/25 text-[#4da6ff]'
                    : 'text-white/90 hover:bg-white/10'
                }`}
              >
                <Plus className="w-5 h-5" />
              </button>

              {/* Text Input */}
              <input
                ref={textInputRef}
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={
                  webSearchMode ? 'ابحث في الإنترنت واسألني...' : 'اسألني أي شيء...'
                }
                aria-label="اكتب رسالة أو سؤالاً للرفيق الذكي"
                className="flex-1 min-w-0 bg-transparent px-2 py-2 text-sm text-white placeholder:text-slate-400 focus:outline-none text-right"
              />

              {/* Live Mic Mute Toggle (Shown during active Live stream) */}
              {audioEngine.isLiveConnected && (
                <button
                  type="button"
                  onClick={() => audioEngine.setMicMuted(!audioEngine.micMuted)}
                  aria-label={audioEngine.micMuted ? 'إلغاء كتم الميكروفون' : 'كتم الميكروفون'}
                  className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                    audioEngine.micMuted
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-white hover:bg-white/10'
                  }`}
                >
                  {audioEngine.micMuted ? (
                    <MicOff className="w-4 h-4" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>
              )}

              {/* Dictation Mic Icon Inside Bar */}
              <button
                type="button"
                onClick={() => {
                  audioEngine.primeAudio();
                  audioEngine.startRecording();
                }}
                disabled={audioEngine.isTranscribing}
                aria-label="الإدخال الصوتي السريع"
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors shrink-0 ${
                  audioEngine.isRecording
                    ? 'text-emerald-400 bg-emerald-500/15'
                    : 'text-white/90 hover:bg-white/10'
                }`}
              >
                <Mic className="w-[18px] h-[18px]" />
              </button>

              {/* Leftmost Blue Action Button: Stop Speech | Send Message | Live Voice Mode */}
              {audioEngine.isSpeaking ? (
                <button
                  type="button"
                  onClick={audioEngine.stopSpeaking}
                  aria-label="مقاطعة وإيقاف الصوت"
                  className="w-10 h-10 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center hover:bg-amber-300 transition-colors shrink-0"
                >
                  <Square className="w-4 h-4" />
                </button>
              ) : inputText.trim() || pendingImage ? (
                <button
                  type="submit"
                  disabled={isSending}
                  aria-label="إرسال"
                  className="w-10 h-10 rounded-full bg-[#1688f7] text-white flex items-center justify-center hover:bg-[#2a96ff] disabled:opacity-50 transition-colors shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    audioEngine.primeAudio();
                    audioEngine.startLiveSession();
                  }}
                  disabled={audioEngine.isLiveConnecting}
                  aria-label={
                    audioEngine.isLiveConnected
                      ? 'إنهاء البث الصوتي المباشر'
                      : 'بدء محادثة صوتية مباشرة Live'
                  }
                  title="محادثة صوتية مباشرة Live"
                  className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors shrink-0 ${
                    audioEngine.isLiveConnected
                      ? 'bg-rose-500 text-white'
                      : 'bg-[#1688f7] hover:bg-[#2a96ff] text-white'
                  }`}
                >
                  <AudioLines className="w-5 h-5" />
                </button>
              )}
            </form>
          </div>
        )}
      </main>

      {/* Settings / Controls Drawer (Lazy-loaded on open) */}
      {drawerTab !== null && (
        <Suspense fallback={null}>
          <ControlDrawer
            activeTab={drawerTab}
            onClose={() => setDrawerTab(null)}
            onTabChange={setDrawerTab}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            volume={volume}
            onUpdateVolume={setVolume}
            networkTier={networkTier}
            currentAnimation={animation}
            onTriggerAnimation={handleTriggerAnimation}
            onPreviewVoice={handlePreviewVoice}
            onExportGLB={exportGLBFn}
            user={user}
            saveMemory={saveMemory}
            onToggleSaveMemory={handleToggleSaveMemory}
            onSignIn={() =>
              signInWithGoogle().catch((e) => setErrorBanner(formatAuthError(e)))
            }
            onSignInEmail={async (email, password) => {
              try {
                await signInWithEmail(email, password);
              } catch (err) {
                throw new Error(formatAuthError(err));
              }
            }}
            onSignUpEmail={async (email, password, displayName) => {
              try {
                await signUpWithEmail(email, password, displayName);
              } catch (err) {
                throw new Error(formatAuthError(err));
              }
            }}
            onResetPassword={async (email) => {
              try {
                await resetUserPassword(email);
              } catch (err) {
                throw new Error(formatAuthError(err));
              }
            }}
            onResendVerification={async () => {
              try {
                await resendVerificationEmail();
              } catch (err) {
                throw new Error(formatAuthError(err));
              }
            }}
            onRefreshVerification={async () => {
              const refreshed = await refreshSignedInUser();
              if (refreshed) {
                setUser({ ...refreshed });
                if (refreshed.emailVerified) {
                  await syncVerifiedUserCloudState(refreshed);
                }
              }
            }}
            onUpdateDisplayName={async (displayName) => {
              if (!user || !user.emailVerified) return;
              await updateAuthDisplayName(displayName);
              await updateUserDisplayNameRemote(user.uid, displayName);
              const refreshed = await refreshSignedInUser();
              if (refreshed) {
                setUser({ ...refreshed });
              }
            }}
            onExportBackup={handleExportBackup}
            hasMoreConversations={hasMoreConversations}
            isLoadingMoreConversations={isLoadingMoreConversations}
            onLoadMoreConversations={handleLoadMoreConversations}
            onSignOut={() => logOut().catch((e) => setErrorBanner(formatAuthError(e)))}
            conversations={conversations}
            activeConvId={activeConvId}
            onSelectConversation={handleSelectConversation}
            onNewConversation={handleNewConversation}
            onDeleteConversation={handleDeleteConversation}
            onClearAllMemory={handleClearAllMemory}
            messages={messages}
          />
        </Suspense>
      )}
    </div>
  );
}
