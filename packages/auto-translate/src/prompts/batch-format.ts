import type { BatchFormatType } from "../types/config.ts";
import {
  BATCH_SEPARATOR,
  BATCH_SEPARATOR_LINE_PATTERN,
  NUMBERED_BATCH_RULES,
  SEPARATED_BATCH_RULES,
} from "./defaults.ts";

export interface BatchFormat {
  readonly type: BatchFormatType;
  readonly prompt: string;
  join(texts: readonly string[]): string;
  parse(reply: string): string[];
}

export function parseSeparatedBatchResult(result: string): string[] {
  const trimmed = result.trim();
  if (!trimmed) return [];
  return trimmed.split(BATCH_SEPARATOR_LINE_PATTERN).map((segment) => segment.trim());
}

export const SEPARATED_BATCH_FORMAT: BatchFormat = {
  type: "separator",
  prompt: SEPARATED_BATCH_RULES,
  join: (texts) => texts.join(`\n\n${BATCH_SEPARATOR}\n\n`),
  parse: parseSeparatedBatchResult,
};

const MARKER_LINE_PATTERN = /^[ \t]*\[(\d+)\][ \t]*$/m;
const INLINE_MARKER_PATTERN = /^[ \t]*\[(\d+)\][ \t]?/m;

/**
 * Parse numbered batch output (`[1]\n...` or `[1] ...`).
 * Mirrors Read Frog's numbered parser:
 * - First line selects whether standalone `[n]` lines or inline `[n] text` lines split segments.
 * - Out-of-order numbers or stray preamble text return [] so BatchQueue retries / falls back.
 * - A reply with no markers returns [reply] so a single-item batch succeeds cleanly.
 */
export function parseNumberedBatchResult(result: string): string[] {
  const reply = result.trim();
  if (!reply) return [];

  const firstLine = reply.split(/\r?\n/, 1)[0] ?? "";
  const pattern = MARKER_LINE_PATTERN.test(firstLine) ? MARKER_LINE_PATTERN : INLINE_MARKER_PATTERN;
  const parts = reply.split(pattern);

  if (parts.length === 1) return [parts[0]!];
  if ((parts[0] ?? "").trim() !== "") return [];

  const segments: string[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    if (Number(parts[i]) !== segments.length + 1) return [];
    const lines = (parts[i + 1] ?? "")
      .split(/\r?\n/)
      .filter((line) => line.trim() !== BATCH_SEPARATOR);
    segments.push(lines.join("\n").trim());
  }
  return segments;
}

export const NUMBERED_BATCH_FORMAT: BatchFormat = {
  type: "numbered",
  prompt: NUMBERED_BATCH_RULES,
  join: (texts) => texts.map((text, index) => `[${index + 1}]\n${text}`).join("\n"),
  parse: parseNumberedBatchResult,
};

export function getBatchFormat(type: BatchFormatType): BatchFormat {
  return type === "separator" ? SEPARATED_BATCH_FORMAT : NUMBERED_BATCH_FORMAT;
}
