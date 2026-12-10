import type { AnimationState, EmotionState } from './types';

const META_MARKER = '[ROBO_META:';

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

export interface ParsedRoboMeta {
  animation: AnimationState;
  emotion: EmotionState;
  detectedLanguage?: string;
  detectedDialect?: string;
}

/**
 * Incrementally strips a trailing `[ROBO_META:{...}]` tag from a text stream
 * without flashing partial bracket fragments in the UI.
 */
export function createMetaTagStripper() {
  let pending = '';
  let insideMeta = false;
  let metaBuffer = '';

  const push = (delta: string): string => {
    if (!delta) return '';
    if (insideMeta) {
      metaBuffer += delta;
      return '';
    }

    pending += delta;
    const markerIdx = pending.indexOf(META_MARKER);
    if (markerIdx !== -1) {
      const safeOut = pending.slice(0, markerIdx);
      metaBuffer = pending.slice(markerIdx);
      pending = '';
      insideMeta = true;
      return safeOut;
    }

    // Hold back any trailing prefix that could be the start of `[ROBO_META:`
    let holdLen = 0;
    const maxCheck = Math.min(pending.length, META_MARKER.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (META_MARKER.startsWith(pending.slice(pending.length - len))) {
        holdLen = len;
        break;
      }
    }

    if (holdLen > 0) {
      const safeOut = pending.slice(0, pending.length - holdLen);
      pending = pending.slice(pending.length - holdLen);
      return safeOut;
    }

    const safeOut = pending;
    pending = '';
    return safeOut;
  };

  const finish = (): { remainder: string; meta: ParsedRoboMeta } => {
    const remainder = insideMeta ? '' : pending;
    pending = '';

    let animation: AnimationState = 'talking';
    let emotion: EmotionState = 'happy';
    let detectedLanguage: string | undefined;
    let detectedDialect: string | undefined;

    const match = metaBuffer.match(/\[ROBO_META:(\{[\s\S]*?\})\]/);
    if (match) {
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
        // Fallback to defaults if metadata JSON was incomplete
      }
    }

    return {
      remainder,
      meta: { animation, emotion, detectedLanguage, detectedDialect },
    };
  };

  return { push, finish };
}

/**
 * Extracts natural, speakable phrases from streaming LLM output so TTS can start
 * speaking immediately on the first valid sentence while remaining text streams.
 */
export function extractSpeakablePhrase(
  buffer: string,
  isFinal: boolean
): { phrase: string | null; rest: string } {
  const normalized = buffer;
  if (!normalized.trim()) {
    return { phrase: null, rest: isFinal ? '' : normalized };
  }

  if (isFinal) {
    return { phrase: normalized.trim(), rest: '' };
  }

  // Look for natural sentence/clause boundary once we have enough words for natural prosody
  const minClauseLen = 24;
  const maxChunkLen = 130;
  const boundaryRegex = /[.!?؟\n]|،\s/g;
  let match: RegExpExecArray | null;
  while ((match = boundaryRegex.exec(normalized)) !== null) {
    const endIdx = match.index + match[0].length;
    if (endIdx >= minClauseLen) {
      return {
        phrase: normalized.slice(0, endIdx).trim(),
        rest: normalized.slice(endIdx).replace(/^\s+/, ''),
      };
    }
  }

  // If sentence runs long without punctuation, split cleanly on a space boundary
  if (normalized.length >= maxChunkLen) {
    const splitAt = normalized.lastIndexOf(' ', maxChunkLen);
    if (splitAt >= 40) {
      return {
        phrase: normalized.slice(0, splitAt).trim(),
        rest: normalized.slice(splitAt + 1),
      };
    }
  }

  return { phrase: null, rest: normalized };
}
