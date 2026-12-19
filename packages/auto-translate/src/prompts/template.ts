import type { BatchFormatType, CustomPromptConfig } from "../types/config.ts";
import { sha256Hex } from "../utils/hash.ts";
import { getBatchFormat } from "./batch-format.ts";
import {
  BUILT_IN_PROMPTS,
  DEFAULT_PROMPT_ID,
  DEFAULT_SENTINEL_RULE,
  REPLY_CONTEXT_RULE,
} from "./defaults.ts";

export interface PromptTemplate {
  id: string;
  name: string;
  systemPrompt: string;
  userPrompt: string;
  builtIn: boolean;
}

export interface PromptRenderContext {
  channelName?: string;
  guildName?: string;
  authorName?: string;
  replyAuthor?: string;
  replyContent?: string;
}

export interface RenderedPrompt {
  systemPrompt: string;
  userPrompt: string;
}

export function listAllPrompts(customPrompts: readonly CustomPromptConfig[]): PromptTemplate[] {
  return [
    ...BUILT_IN_PROMPTS,
    ...customPrompts.map((p) => ({
      ...p,
      builtIn: false,
    })),
  ];
}

export function resolvePromptTemplate(
  activePromptId: string,
  customPrompts: readonly CustomPromptConfig[],
): PromptTemplate {
  const builtIn = BUILT_IN_PROMPTS.find((p) => p.id === activePromptId);
  if (builtIn) return builtIn;

  const custom = customPrompts.find((p) => p.id === activePromptId);
  if (custom) return { ...custom, builtIn: false };

  return BUILT_IN_PROMPTS.find((p) => p.id === DEFAULT_PROMPT_ID) ?? BUILT_IN_PROMPTS[0]!;
}

function replaceVariables(
  template: string,
  replacements: ReadonlyArray<readonly [string, string]>,
): string {
  let result = template;
  for (const [token, value] of replacements) {
    result = result.replaceAll(token, value);
  }
  return result;
}

export function getPromptCacheFingerprint(
  template: PromptTemplate,
  targetLanguageName: string,
): string {
  return sha256Hex(
    "prompt-v1",
    template.id,
    template.systemPrompt,
    template.userPrompt,
    targetLanguageName,
  );
}

export function renderTranslationPrompt(params: {
  template: PromptTemplate;
  targetLanguageName: string;
  input: string;
  isBatch: boolean;
  batchFormat?: BatchFormatType;
  includeSentinelRule?: boolean;
  includeReplyContextRule?: boolean;
  context?: PromptRenderContext;
}): RenderedPrompt {
  const {
    template,
    targetLanguageName,
    input,
    isBatch,
    batchFormat = "numbered",
    includeSentinelRule = true,
    includeReplyContextRule = false,
    context,
  } = params;

  const systemParts: string[] = [];
  if (template.systemPrompt.trim()) {
    systemParts.push(template.systemPrompt.trim());
  }
  if (isBatch) {
    systemParts.push(getBatchFormat(batchFormat).prompt);
  }
  if (includeReplyContextRule) {
    systemParts.push(REPLY_CONTEXT_RULE);
  }
  if (includeSentinelRule) {
    systemParts.push(DEFAULT_SENTINEL_RULE);
  }

  const contextPairs: Array<readonly [string, string]> = [
    ["{{targetLanguage}}", targetLanguageName],
    ["{{channelName}}", context?.channelName?.trim() || "Unknown channel"],
    ["{{guildName}}", context?.guildName?.trim() || "Direct Message"],
    ["{{authorName}}", context?.authorName?.trim() || "Unknown user"],
    ["{{replyAuthor}}", context?.replyAuthor?.trim() || ""],
    ["{{replyContent}}", context?.replyContent?.trim() || ""],
  ];

  // Substitute non-input variables first, then {{input}} last so user message text
  // containing "{{targetLanguage}}" cannot hijack other placeholders.
  const systemWithContext = replaceVariables(systemParts.join("\n\n"), contextPairs);
  const systemPrompt = systemWithContext.replaceAll("{{input}}", input);

  const rawUserTemplate = template.userPrompt.trim() || "{{input}}";
  const ensuredUserTemplate = rawUserTemplate.includes("{{input}}")
    ? rawUserTemplate
    : `${rawUserTemplate}\n\n{{input}}`;

  const userWithContext = replaceVariables(ensuredUserTemplate, contextPairs);
  const userPrompt = userWithContext.replaceAll("{{input}}", input);

  return { systemPrompt, userPrompt };
}
