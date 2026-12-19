import { describe, expect, it } from "vitest";
import { NUMBERED_BATCH_FORMAT, SEPARATED_BATCH_FORMAT } from "../src/prompts/batch-format.ts";
import { NO_TRANSLATION_SENTINEL } from "../src/prompts/defaults.ts";
import {
  getPromptCacheFingerprint,
  renderTranslationPrompt,
  resolvePromptTemplate,
} from "../src/prompts/template.ts";
import {
  isJunkText,
  maskText,
  rejoinParagraphs,
  shouldSkipTranslationResult,
  splitParagraphs,
  unmaskText,
} from "../src/utils/text-filter.ts";

describe("Batch formatting and parsing", () => {
  it("joins and parses numbered multi-line segments cleanly", () => {
    const input = ["Hello world", "Line one\nLine two", "Goodbye!"];
    const joined = NUMBERED_BATCH_FORMAT.join(input);
    expect(joined).toBe("[1]\nHello world\n[2]\nLine one\nLine two\n[3]\nGoodbye!");

    const parsed = NUMBERED_BATCH_FORMAT.parse("[1]\n你好世界\n[2]\n第一行\n第二行\n[3]\n再见！");
    expect(parsed).toEqual(["你好世界", "第一行\n第二行", "再见！"]);
  });

  it("parses inline numbered format and rejects out-of-order or preamble replies", () => {
    expect(NUMBERED_BATCH_FORMAT.parse("[1] 你好\n[2] 世界")).toEqual(["你好", "世界"]);
    expect(NUMBERED_BATCH_FORMAT.parse("[1]\n你好\n[3]\n跳号了")).toEqual([]);
    expect(NUMBERED_BATCH_FORMAT.parse("Here are the translations:\n[1]\n你好")).toEqual([]);
    expect(NUMBERED_BATCH_FORMAT.parse("Single reply with no marker")).toEqual([
      "Single reply with no marker",
    ]);
  });

  it("joins and parses %% separated batches", () => {
    const joined = SEPARATED_BATCH_FORMAT.join(["First", "Second", "Third"]);
    expect(joined).toBe("First\n\n%%\n\nSecond\n\n%%\n\nThird");
    expect(SEPARATED_BATCH_FORMAT.parse("第一段\n\n%%\n\n第二段\n%%\n第三段")).toEqual([
      "第一段",
      "第二段",
      "第三段",
    ]);
  });
});

describe("Custom prompt rendering", () => {
  it("renders custom prompt variables without letting input hijack other tokens", () => {
    const custom = resolvePromptTemplate("my-prompt", [
      {
        id: "my-prompt",
        name: "My Anime Prompt",
        systemPrompt: "Translate into {{targetLanguage}} for #{{channelName}} in {{guildName}}.",
        userPrompt: "Author {{authorName}} said:\n{{input}}",
      },
    ]);

    const rendered = renderTranslationPrompt({
      template: custom,
      targetLanguageName: "Simplified Chinese",
      input: "Literal token {{targetLanguage}} in user message",
      isBatch: true,
      batchFormat: "numbered",
      context: { channelName: "general", guildName: "Dev Server", authorName: "Alice" },
    });

    expect(rendered.systemPrompt).toContain(
      "Translate into Simplified Chinese for #general in Dev Server.",
    );
    expect(rendered.systemPrompt).toContain("## Multi-segment Batch Rules");
    expect(rendered.systemPrompt).toContain(NO_TRANSLATION_SENTINEL);
    expect(rendered.userPrompt).toBe(
      "Author Alice said:\nLiteral token {{targetLanguage}} in user message",
    );
  });

  it("appends input if a custom user prompt forgets {{input}} and changes fingerprint on edit", () => {
    const p1 = resolvePromptTemplate("p1", [
      {
        id: "p1",
        name: "P1",
        systemPrompt: "System A",
        userPrompt: "Translate to {{targetLanguage}}:",
      },
    ]);
    const p2 = resolvePromptTemplate("p1", [
      {
        id: "p1",
        name: "P1",
        systemPrompt: "System B",
        userPrompt: "Translate to {{targetLanguage}}:",
      },
    ]);

    const rendered = renderTranslationPrompt({
      template: p1,
      targetLanguageName: "Japanese",
      input: "Hello there",
      isBatch: false,
    });
    expect(rendered.userPrompt).toBe("Translate to Japanese:\n\nHello there");
    expect(getPromptCacheFingerprint(p1, "Japanese")).not.toBe(
      getPromptCacheFingerprint(p2, "Japanese"),
    );
  });
});

describe("Discord text masking and filtering", () => {
  it("masks and unmasks Discord tokens, code blocks, URLs, and handles fullwidth brackets", () => {
    const raw = "Hey <@12345> check `npm run build` at https://example.com/docs <:wave:999>!";
    const masked = maskText(raw, 10);
    expect(masked.tokens).toEqual([
      "<@12345>",
      "`npm run build`",
      "https://example.com/docs",
      "<:wave:999>",
    ]);
    expect(masked.masked).toBe("Hey [ZZZATMK10] check [ZZZATMK11] at [ZZZATMK12] [ZZZATMK13]!");

    const llmOutput = "嘿 【ZZZATMK10】 请查看 [ZZZATMK11] 在 [ZZZATMK12] ［ZZZATMK13］！";
    expect(unmaskText(llmOutput, masked.tokens, masked.offset)).toBe(
      "嘿 <@12345> 请查看 `npm run build` 在 https://example.com/docs <:wave:999>！",
    );
  });

  it("filters junk messages and preserves paragraph structure when splitting/rejoining", () => {
    expect(isJunkText("lmao")).toBe(true);
    expect(isJunkText("aaaaaaa")).toBe(true);
    expect(isJunkText("2d20+5")).toBe(true);
    expect(isJunkText("Good morning everyone!")).toBe(false);
    expect(isJunkText("こんにちは")).toBe(false);

    expect(shouldSkipTranslationResult("Hello world", "hello world")).toBe(true);
    expect(shouldSkipTranslationResult("Hello world", "你好世界")).toBe(false);

    const doc = "Paragraph one.\n\nParagraph two.\n\n\nParagraph three.";
    const split = splitParagraphs(doc);
    expect(split.segments).toEqual(["Paragraph one.", "Paragraph two.", "Paragraph three."]);
    expect(rejoinParagraphs(["第一段。", "第二段。", "第三段。"], split.separators)).toBe(
      "第一段。\n\n第二段。\n\n\n第三段。",
    );
  });
});
