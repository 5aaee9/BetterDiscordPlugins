import type { DiscordMessage } from "../types/bd-api.d.ts";

const TRANSLATABLE_MESSAGE_TYPES = new Set([0, 19, 20, 21, 23]);

const ASCII_RE = /^[\x20-\x7E]+$/;
const SKIP_SLANG_RE =
  /^(wdym|wym|wyd|wyll|wyp|omw|otw|omfg|uwu|owo|idgaf|dgaf|idek|ime|istg|iykyk|hmu|ama|til|kys|sus|soz|urw|ynk|zoomer|gigachad|nepo|eta|vid|hru|ezpz|lmaoo|lmaooo|sussy|sumthn|ggez|lul|lulw|imk|iono|icymi|og|smol|ngmi|copium|hopium|mald|wojak|omegalul|monkaw|kekw|rekt|fanum|wonk|bussin|sadge|baes|imba|defo|presh|yote|yike|finna|wat|probly|okies|okayy|ahaha|yaas|mwah|kbai|kbye|wildin|simpin|grindin|daammn|ymd|brainrot|lol|lmao|rofl|smh|ngl|tbh|btw|fyi|pog|bruh|gg|wp|ok|okay|ty|thx|np|brb|afk|idk)[!?.,]*$/i;
const CONSONANT_SMASH_RE = /^[bcdfghjklmnpqrstvwxz]{2,6}[!?.,]*$/i;
const HEX_HASH_RE = /^[A-Fa-f0-9]{12,}$/;
const RULE_RE = /^[\s\-=*_~`>|[\]()]+$/;
const DICE_RE = /^\d+d\d+(\s*[,+\-=].*)?$/i;
const CJK_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

// Preserve URLs, emails, IPv4s, phone numbers, code blocks, inline code, spoilers,
// custom emojis, mentions, channel links, timestamps, and slash command mentions.
export const NOISE_RE =
  /https?:\/\/\S+|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+|\b\d{1,3}(?:\.\d{1,3}){3}\b|\+\d[\d\s().-]{6,}\d|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*|```[\s\S]*?```|`[^`]+`|\|\||<a?:[a-zA-Z0-9_]+:\d+>|<@!?&?\d+>|<#\d+>|<t:-?\d+(?::[tTdDfFR])?>|<\/[^\s>][^>]*:\d+>|<[^>\n]*>/g;

const MARK_L = "[ZZZATMK";
const MARK_R = "]";
const MARK_RE = /[[【［]?\s*Z+ATMK(\d+)\s*[\]】］]?/gi;

export interface MaskedText {
  masked: string;
  tokens: string[];
  offset: number;
}

export function maskText(text: string, offset = 0): MaskedText {
  const tokens: string[] = [];
  const masked = text.replace(NOISE_RE, (match) => {
    const index = tokens.push(match) - 1 + offset;
    return `${MARK_L}${index}${MARK_R}`;
  });
  return { masked, tokens, offset };
}

export function unmaskText(text: string, tokens: readonly string[], offset = 0): string {
  if (tokens.length === 0) return text;
  return text.replace(MARK_RE, (fullMatch, rawIndex: string) => {
    const idx = Number(rawIndex) - offset;
    return idx >= 0 && idx < tokens.length ? tokens[idx]! : fullMatch;
  });
}

export function stripNonTranslatable(text: string): string {
  return text.replace(NOISE_RE, "").trim();
}

export function hasCjkScript(text: string): boolean {
  return CJK_RE.test(text);
}

export function isJunkText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (SKIP_SLANG_RE.test(trimmed) || CONSONANT_SMASH_RE.test(trimmed)) return true;

  const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < 2) {
    if (/(.)\1{3,}/.test(trimmed)) return true;
    if (ASCII_RE.test(trimmed) && trimmed.replace(/(.)\1+/g, "$1").length < 3) return true;
  }

  const letters = trimmed.match(/\p{L}/gu);
  if (!letters || (letters.length < 2 && !CJK_RE.test(trimmed))) return true;
  if (HEX_HASH_RE.test(trimmed) || RULE_RE.test(trimmed) || DICE_RE.test(trimmed)) return true;
  if (trimmed.length >= 8 && letters.length / trimmed.length < 0.4) return true;
  return words.length >= 3 && words.every((w) => w === words[0]);
}

export function shouldSkipTranslationResult(raw: string, translated: string): boolean {
  const normalizedRaw = raw.trim();
  const normalizedTranslated = translated.trim();
  if (!normalizedTranslated) return true;
  if (normalizedRaw.toLowerCase() === normalizedTranslated.toLowerCase()) return true;

  const rawLower = normalizedRaw.toLowerCase();
  const rawWords = rawLower.match(/\p{L}+/gu);
  if (!rawWords?.length) return false;

  const transLower = normalizedTranslated.toLowerCase();
  const transWords = new Set(transLower.match(/\p{L}+/gu) ?? []);
  const rawSet = new Set(rawWords);

  if (rawWords.every((w) => (w.length >= 3 ? transLower.includes(w) : transWords.has(w)))) {
    return true;
  }
  if ([...transWords].every((w) => (w.length >= 3 ? rawLower.includes(w) : rawSet.has(w)))) {
    return true;
  }

  const removed = [...rawSet].filter((w) => !transWords.has(w));
  return (
    removed.length > 0 && removed.every((w) => SKIP_SLANG_RE.test(w) || CONSONANT_SMASH_RE.test(w))
  );
}

export function isTranslatableMessageType(msg: DiscordMessage): boolean {
  return TRANSLATABLE_MESSAGE_TYPES.has(msg.type ?? 0);
}

export function isUnwantedMessage(
  msg: DiscordMessage,
  currentUserId: string | undefined,
  options: { translateBots: boolean; translateOwnMessages: boolean },
): boolean {
  if (!isTranslatableMessageType(msg)) return true;
  if (!options.translateOwnMessages && currentUserId && msg.author?.id === currentUserId) {
    return true;
  }
  if (msg.author?.bot && !options.translateBots) return true;
  if (msg.webhookId && !msg.applicationId) return true;
  return false;
}

/**
 * Split multi-paragraph text into non-empty paragraph segments while keeping
 * track of their original blank-line separators so they can be rejoined verbatim.
 */
export interface ParagraphSplitResult {
  segments: string[];
  separators: string[];
}

export function splitParagraphs(text: string): ParagraphSplitResult {
  const parts = text.split(/(\r?\n[ \t]*\r?\n+)/);
  const segments: string[] = [];
  const separators: string[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (i % 2 === 0) {
      segments.push(part);
    } else {
      separators.push(part);
    }
  }
  return { segments, separators };
}

export function rejoinParagraphs(
  segments: readonly string[],
  separators: readonly string[],
): string {
  let out = "";
  for (let i = 0; i < segments.length; i++) {
    out += segments[i] ?? "";
    if (i < separators.length) {
      out += separators[i] ?? "\n\n";
    }
  }
  return out;
}
