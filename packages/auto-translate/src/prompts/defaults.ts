export const BATCH_SEPARATOR = "%%";
export const BATCH_SEPARATOR_LINE_PATTERN = /\r?\n[ \t]*%%[ \t]*\r?\n/;

export const NO_TRANSLATION_SENTINEL = "{{NO_TRANSLATION_NEEDED}}";

export function isNoTranslationSentinel(text: string): boolean {
  return text.trim() === NO_TRANSLATION_SENTINEL;
}

export const PROMPT_VARIABLES = [
  { token: "{{targetLanguage}}", description: "Target language name (e.g. Simplified Chinese)" },
  { token: "{{input}}", description: "Text or batched segments to translate" },
  { token: "{{channelName}}", description: "Discord channel name (when available)" },
  { token: "{{guildName}}", description: "Discord server name (when available)" },
  { token: "{{authorName}}", description: "Author display name (when available)" },
  { token: "{{replyAuthor}}", description: "Author of the replied-to message (when replying)" },
  {
    token: "{{replyContent}}",
    description: "Quoted content of the replied-to message (when replying)",
  },
] as const;

export interface BuiltInPromptDefinition {
  id: string;
  name: string;
  builtIn: true;
  systemPrompt: string;
  userPrompt: string;
}

export const DEFAULT_CHAT_SYSTEM_PROMPT = `You are a professional {{targetLanguage}} native translator specializing in Discord chat messages.

## Translation Rules
1. Output only the translated content, without explanations, commentary, or labels such as "Translation:".
2. Keep the tone, register, and natural conversational style of the original message.
3. Preserve all Discord markdown formatting (bold, italic, underline, strikethrough, quotes, lists) and line breaks.
4. Preserve placeholder tokens like [ZZZATMK0], [ZZZATMK1], etc. verbatim without translating, renumbering, removing, or altering them.
5. Keep code, proper nouns, usernames, and brand names untranslated when appropriate.`;

export const DEFAULT_CHAT_USER_PROMPT = `Translate to {{targetLanguage}}:

{{input}}`;

export const PRECISION_REWRITE_SYSTEM_PROMPT = `You are an elite {{targetLanguage}} native translator and rewriting specialist.

## Core Strategies
1. Prioritize meaning over literal word-for-word translation so the result reads naturally in {{targetLanguage}}.
2. Preserve technical terminology accurately, keeping established terms or untranslatable identifiers intact.
3. Strictly preserve all placeholder tokens like [ZZZATMK0], Discord markdown formatting, lists, and paragraph structure.
4. Output ONLY the final translation without explanations, prefaces, or reasoning.`;

export const PRECISION_REWRITE_USER_PROMPT = `Translate into fluent, idiomatic {{targetLanguage}}:

{{input}}`;

export const DEFAULT_SENTINEL_RULE = `## Already-in-Target-Language Rule
If a segment is already written in {{targetLanguage}} (ignoring preserved placeholder tokens like [ZZZATMK0], brand names, handles, numbers, or code), output ONLY ${NO_TRANSLATION_SENTINEL} for that segment. Any foreign-language phrase or sentence must be translated.`;

export const REPLY_CONTEXT_RULE = `## Reply Context Rule
If a segment begins with a line formatted as [Replying to <author>: "<quoted message>"], use that quoted message ONLY as context to resolve references, pronouns, domain terms, and tone.
Do NOT translate, repeat, or include the [Replying to ...] line in your output. Output ONLY the translation of the message below it.`;

const ECHOED_REPLY_CONTEXT_RE = /^\s*\[Replying to [^\]\n]*\]\s*\r?\n+/i;

export function formatReplyContextLine(
  replyAuthor: string | undefined,
  replyContent: string,
): string {
  const author = (replyAuthor ?? "").replace(/[\r\n\]]+/g, " ").trim() || "someone";
  const cleaned = replyContent.replace(/\s+/g, " ").replace(/\]/g, ")").trim().slice(0, 240);
  return `[Replying to ${author}: "${cleaned}"]`;
}

export function stripEchoedReplyContextLine(text: string): string {
  return text.replace(ECHOED_REPLY_CONTEXT_RE, "").trim();
}

export const NUMBERED_BATCH_RULES = `## Multi-segment Batch Rules
The input contains multiple independent segments. Each segment starts with a line holding only its number in brackets: [1], [2], [3], etc., followed by that segment's text on the next lines.
Output the translations in the exact same order and format: a line holding only the same number in brackets, followed by that segment's translation on the next lines.
Keep internal line breaks inside each segment. Do not merge, skip, reorder, or split segments, and output nothing else.

### Example Input:
[1]
Good morning everyone!
[2]
Check line one
and line two.
[3]
See you tonight.

### Example Output:
[1]
Translation of segment 1
[2]
Translation of segment 2 line one
and line two.
[3]
Translation of segment 3`;

export const SEPARATED_BATCH_RULES = `## Multi-segment Batch Rules
1. If the input contains standalone lines holding only ${BATCH_SEPARATOR}, use a standalone ${BATCH_SEPARATOR} line between the corresponding translated segments in your output.
2. Output the exact same number of segments in the exact same order.
3. Treat ${BATCH_SEPARATOR} as a separator ONLY when it appears on its own line. Never add extra ${BATCH_SEPARATOR} lines if the input is a single segment.

### Example Input:
Segment A

${BATCH_SEPARATOR}

Segment B

### Example Output:
Translation A

${BATCH_SEPARATOR}

Translation B`;

export const BUILT_IN_PROMPTS: readonly BuiltInPromptDefinition[] = [
  {
    id: "default",
    name: "Default Chat Translator",
    builtIn: true,
    systemPrompt: DEFAULT_CHAT_SYSTEM_PROMPT,
    userPrompt: DEFAULT_CHAT_USER_PROMPT,
  },
  {
    id: "precision-rewrite",
    name: "Precision Rewrite",
    builtIn: true,
    systemPrompt: PRECISION_REWRITE_SYSTEM_PROMPT,
    userPrompt: PRECISION_REWRITE_USER_PROMPT,
  },
];

export const DEFAULT_PROMPT_ID = "default";
