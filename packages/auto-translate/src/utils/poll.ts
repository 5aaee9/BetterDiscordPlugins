import type { DiscordPoll } from "../types/bd-api.d.ts";

export interface ExtractedPollAnswer {
  id: number;
  text: string;
}

export interface ExtractedPoll {
  question: string;
  answers: ExtractedPollAnswer[];
  segments: string[];
  fingerprint: string;
}

export interface SavedPollTextNode {
  key: string;
  original: string;
  translated: string;
}

export function extractPoll(poll: DiscordPoll | null | undefined): ExtractedPoll | null {
  if (!poll || typeof poll !== "object") return null;

  const question = typeof poll.question?.text === "string" ? poll.question.text.trim() : "";
  const answers: ExtractedPollAnswer[] = [];
  const rawAnswers = Array.isArray(poll.answers) ? poll.answers : [];

  for (let i = 0; i < rawAnswers.length; i++) {
    const item = rawAnswers[i];
    if (!item || typeof item !== "object") continue;
    const media = item.pollMedia ?? item.poll_media;
    const text = typeof media?.text === "string" ? media.text.trim() : "";
    if (!text) continue;
    const id = item.answerId ?? item.answer_id ?? i + 1;
    answers.push({ id, text });
  }

  if (!question && answers.length === 0) return null;

  const segments: string[] = [];
  if (question) segments.push(question);
  for (const ans of answers) segments.push(ans.text);

  const fingerprint = `poll:${question}\u0000${answers.map((a) => `${a.id}:${a.text}`).join("\u0000")}`;
  return { question, answers, segments, fingerprint };
}

export function formatPollForReplyContext(poll: DiscordPoll | null | undefined): string {
  const extracted = extractPoll(poll);
  if (!extracted) return "";
  if (extracted.question) return `Poll: ${extracted.question}`;
  return `Poll: ${extracted.answers.map((a) => a.text).join(" / ")}`;
}

function preserveEdgeWhitespace(rawValue: string, trimmed: string, replacement: string): string {
  const start = rawValue.indexOf(trimmed);
  if (start < 0) return replacement;
  const leading = rawValue.slice(0, start);
  const trailing = rawValue.slice(start + trimmed.length);
  return `${leading}${replacement}${trailing}`;
}

/**
 * Replace matching question/answer text nodes inside a poll container in-place,
 * recording original text values so they can be restored cleanly at any time.
 * Returns the number of distinct poll segments successfully replaced in the DOM.
 */
export function applyPollDomTranslations(
  container: Element,
  excludeRoot: Element | null,
  replacements: ReadonlyMap<string, string>,
  savedOriginals: Map<Text, SavedPollTextNode>,
): number {
  if (replacements.size === 0) return 0;

  const matchedKeys = new Set<string>();
  const doc = container.ownerDocument;
  if (!doc?.createTreeWalker) return 0;

  const walker = doc.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */);
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (excludeRoot && excludeRoot.contains(textNode)) {
      current = walker.nextNode();
      continue;
    }

    const existingRecord = savedOriginals.get(textNode);
    if (existingRecord) {
      const desired = replacements.get(existingRecord.key);
      if (desired) {
        const fullTranslated = preserveEdgeWhitespace(
          existingRecord.original,
          existingRecord.key,
          desired,
        );
        if (textNode.nodeValue !== fullTranslated) {
          textNode.nodeValue = fullTranslated;
        }
        existingRecord.translated = fullTranslated;
        matchedKeys.add(existingRecord.key);
      }
      current = walker.nextNode();
      continue;
    }

    const rawValue = textNode.nodeValue ?? "";
    const trimmed = rawValue.trim();
    if (trimmed) {
      const translated = replacements.get(trimmed);
      if (translated) {
        const fullTranslated = preserveEdgeWhitespace(rawValue, trimmed, translated);
        savedOriginals.set(textNode, {
          key: trimmed,
          original: rawValue,
          translated: fullTranslated,
        });
        textNode.nodeValue = fullTranslated;
        matchedKeys.add(trimmed);
      }
    }

    current = walker.nextNode();
  }

  return matchedKeys.size;
}

export function restorePollDomTranslations(savedOriginals: Map<Text, SavedPollTextNode>): void {
  for (const [textNode, record] of savedOriginals) {
    if (textNode.nodeValue === record.translated) {
      textNode.nodeValue = record.original;
    }
  }
  savedOriginals.clear();
}
