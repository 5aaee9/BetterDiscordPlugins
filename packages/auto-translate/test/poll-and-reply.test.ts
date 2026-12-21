import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MemoryPersistentCacheBackend,
  TwoTierTranslationCache,
} from "../src/cache/translation-cache.ts";
import { NUMBERED_BATCH_FORMAT } from "../src/prompts/batch-format.ts";
import {
  formatReplyContextLine,
  REPLY_CONTEXT_RULE,
  stripEchoedReplyContextLine,
} from "../src/prompts/defaults.ts";
import { TranslationService } from "../src/translator.ts";
import type { PluginSettings } from "../src/types/config.ts";
import { createDefaultProvider, createDefaultSettings } from "../src/types/config.ts";
import {
  extractMessageContentParts,
  hasMessageReference,
  isReplyPreviewElement,
} from "../src/utils/message-content.ts";
import type { SavedPollTextNode } from "../src/utils/poll.ts";
import {
  applyPollDomTranslations,
  extractPoll,
  formatPollForReplyContext,
  restorePollDomTranslations,
} from "../src/utils/poll.ts";

describe("Poll extraction and DOM replacement", () => {
  it("extracts question and answers from both camelCase and snake_case poll objects", () => {
    const snake = extractPoll({
      question: { text: "Should we relax code quality standards?" },
      answers: [
        { answer_id: 1, poll_media: { text: "Yes, with caveats" } },
        { answer_id: 2, poll_media: { text: "No, keep quality high" } },
      ],
    });
    expect(snake).not.toBeNull();
    expect(snake!.question).toBe("Should we relax code quality standards?");
    expect(snake!.answers).toEqual([
      { id: 1, text: "Yes, with caveats" },
      { id: 2, text: "No, keep quality high" },
    ]);
    expect(snake!.segments).toEqual([
      "Should we relax code quality standards?",
      "Yes, with caveats",
      "No, keep quality high",
    ]);

    const camel = extractPoll({
      question: { text: "Pick one" },
      answers: [{ answerId: 5, pollMedia: { text: "Option A" } }],
    });
    expect(camel!.answers).toEqual([{ id: 5, text: "Option A" }]);
    expect(formatPollForReplyContext({ question: { text: "Pick one" }, answers: [] })).toBe(
      "Poll: Pick one",
    );
    expect(extractPoll(null)).toBeNull();
  });

  it("replaces poll text nodes in-place, skips excludeRoot, and restores originals cleanly", () => {
    const qNode = { nodeValue: "Should we ship today?" } as unknown as Text;
    const a1Node = { nodeValue: "  Yes!  " } as unknown as Text;
    const a2Node = { nodeValue: "Not yet" } as unknown as Text;
    const badgeNode = { nodeValue: "Should we ship today?" } as unknown as Text;

    const allNodes: Text[] = [qNode, a1Node, a2Node, badgeNode];
    const excludeRoot = {
      contains: (node: Node) => node === badgeNode,
    } as unknown as Element;

    const container = {
      ownerDocument: {
        createTreeWalker: () => {
          let index = -1;
          return {
            nextNode: () => {
              index++;
              return index < allNodes.length ? allNodes[index]! : null;
            },
          };
        },
      },
    } as unknown as Element;

    const replacements = new Map([
      ["Should we ship today?", "我们今天发布吗？"],
      ["Yes!", "是的！"],
      ["Not yet", "先等等"],
    ]);
    const saved = new Map<Text, SavedPollTextNode>();

    const matched = applyPollDomTranslations(container, excludeRoot, replacements, saved);
    expect(matched).toBe(3);
    expect(qNode.nodeValue).toBe("我们今天发布吗？");
    expect(a1Node.nodeValue).toBe("  是的！  ");
    expect(a2Node.nodeValue).toBe("先等等");
    expect(badgeNode.nodeValue).toBe("Should we ship today?");

    // Re-applying after Discord resets one text node re-applies cleanly.
    qNode.nodeValue = "Should we ship today?";
    expect(applyPollDomTranslations(container, excludeRoot, replacements, saved)).toBe(3);
    expect(qNode.nodeValue).toBe("我们今天发布吗？");

    // Restoring brings back exact original strings including edge whitespace.
    restorePollDomTranslations(saved);
    expect(qNode.nodeValue).toBe("Should we ship today?");
    expect(a1Node.nodeValue).toBe("  Yes!  ");
    expect(a2Node.nodeValue).toBe("Not yet");
    expect(saved.size).toBe(0);
  });
});

describe("Reply context formatting and end-to-end translation", () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";
  const seenRequests: Array<{ system: string; user: string }> = [];

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        messages: Array<{ role: string; content: string }>;
      };
      const system = payload.messages.find((m) => m.role === "system")?.content ?? "";
      const user = payload.messages.find((m) => m.role === "user")?.content ?? "";
      seenRequests.push({ system, user });

      const bodyStart = user.indexOf("\n\n");
      const rawInput = bodyStart >= 0 ? user.slice(bodyStart + 2) : user;
      const segments = NUMBERED_BATCH_FORMAT.parse(rawInput);

      const translateOne = (seg: string): string => {
        if (seg.includes("going to be testing out Helium now")) {
          // Intentionally echo the reply header to verify defensive stripping.
          return '[Replying to marcos!: "going to be testing out Helium now"]\n我正在试 Helium 模型。';
        }
        if (seg.includes("Did you eat lunch?")) {
          return "吃了！";
        }
        if (seg.includes("Are you coming tonight?")) {
          return "我来！";
        }
        if (seg.includes("relax some code quality")) {
          return "大家觉得我们要不要放宽一点代码质量标准？";
        }
        if (seg.includes("Yes! but with some caveats")) {
          return "可以！不过有一些前提条件可以讨论";
        }
        if (seg.includes("nah lets keep quality high")) {
          return "不了，保持高质量吧";
        }
        return `译:${seg}`;
      };

      const reply =
        segments.length > 1
          ? NUMBERED_BATCH_FORMAT.join(segments.map(translateOne))
          : translateOne(rawInput);

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: reply } }],
        }),
      );
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  function makeService() {
    const provider = createDefaultProvider("openai-chat", {
      id: "reply-test",
      name: "Reply Test LLM",
      baseUrl,
      apiKey: "k",
      model: "gpt-4o-mini",
    });
    const settings: PluginSettings = {
      ...createDefaultSettings(),
      activeProviderId: provider.id,
      providers: [provider],
      batch: {
        enabled: true,
        format: "numbered",
        maxItemsPerBatch: 10,
        maxCharactersPerBatch: 3000,
        batchDelayMs: 20,
        maxRetries: 1,
        concurrency: 2,
      },
    };
    const cache = new TwoTierTranslationCache(settings.cache, new MemoryPersistentCacheBackend());
    const service = new TranslationService({
      getSettings: () => settings,
      getTargetLanguage: () => ({ code: "zh-CN", name: "Simplified Chinese" }),
      cache,
    });
    return { service, cache };
  }

  it("formats and strips echoed reply context headers cleanly", () => {
    const line = formatReplyContextLine("marcos!", "going to be testing\nout Helium now");
    expect(line).toBe('[Replying to marcos!: "going to be testing out Helium now"]');
    expect(stripEchoedReplyContextLine(`${line}\n我正在测试 Helium`)).toBe("我正在测试 Helium");
  });

  it("includes reply context in prompts, strips echoed headers, and isolates cache by reply context", async () => {
    seenRequests.length = 0;
    const { service } = makeService();

    const res = await service.translateText("Im trying helium rn", {
      context: {
        authorName: "sammydaboi12",
        replyAuthor: "marcos!",
        replyContent: "going to be testing out Helium now",
      },
    });

    expect(res.translated).toBe("我正在试 Helium 模型。");
    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]!.system).toContain(REPLY_CONTEXT_RULE);
    expect(seenRequests[0]!.user).toContain(
      '[Replying to marcos!: "going to be testing out Helium now"]\nIm trying helium rn',
    );

    // Same short text replying to two different messages produces context-specific translations & cache keys.
    const r1 = await service.translateText("Yes!", {
      context: { replyAuthor: "Alice", replyContent: "Did you eat lunch?" },
    });
    const r2 = await service.translateText("Yes!", {
      context: { replyAuthor: "Bob", replyContent: "Are you coming tonight?" },
    });
    expect(r1.translated).toBe("吃了！");
    expect(r2.translated).toBe("我来！");

    const countBeforeCacheCheck = seenRequests.length;
    const r1Cached = await service.translateText("Yes!", {
      context: { replyAuthor: "Alice", replyContent: "Did you eat lunch?" },
    });
    expect(r1Cached.fromCache).toBe(true);
    expect(r1Cached.translated).toBe("吃了！");
    expect(seenRequests.length).toBe(countBeforeCacheCheck);

    service.destroy();
  });

  it("batches all poll segments (question + answers) into a single LLM request", async () => {
    seenRequests.length = 0;
    const { service } = makeService();

    const extracted = extractPoll({
      question: { text: "chat should we relax some code quality standards?" },
      answers: [
        { answer_id: 1, poll_media: { text: "Yes! but with some caveats" } },
        { answer_id: 2, poll_media: { text: "nah lets keep quality high" } },
      ],
    })!;

    const outcomes = await service.translateSegments(extracted.segments);
    expect(seenRequests).toHaveLength(1);
    expect(outcomes.map((o) => o.translated)).toEqual([
      "大家觉得我们要不要放宽一点代码质量标准？",
      "可以！不过有一些前提条件可以讨论",
      "不了，保持高质量吧",
    ]);

    service.destroy();
  });
});

describe("Reply preview MessageContent extraction", () => {
  it("detects repliedTextContent on either props.className or returned element className", () => {
    expect(isReplyPreviewElement("repliedTextContent_c19a55", undefined)).toBe(true);
    expect(isReplyPreviewElement(undefined, "markup_f8f345 repliedTextContent_c19a55")).toBe(true);
    expect(isReplyPreviewElement("messageContent_c19a55", "markup_f8f345")).toBe(false);
  });

  it("extracts reply preview content across string, span, single-child, and icon-prefixed shapes", () => {
    const editedSpan = { type: "span", props: { className: "edited_abc" } };
    const leadingIcon = { type: "svg", props: { className: "repliedTextContentLeadingIcon_abc" } };
    const plainSpan = {
      type: "span",
      props: { children: "What comes once 100% is reached?" },
    };
    const parsedEl = { type: "span", props: { parsed: ["Hello"] } };

    // 1. Standard array child + edited span
    expect(
      extractMessageContentParts([["Hello"], editedSpan], undefined, false, "edited_abc"),
    ).toEqual({
      orig: ["Hello"],
      extras: [editedSpan],
    });

    // 2. Late-2026 element with `parsed` prop
    expect(
      extractMessageContentParts([parsedEl, editedSpan], undefined, false, "edited_abc"),
    ).toEqual({
      orig: parsedEl,
      extras: [editedSpan],
    });

    // 3. Reply preview with plain string in children array
    expect(
      extractMessageContentParts(
        ["What comes once 100% is reached?", null],
        "What comes once 100% is reached?",
        true,
      ),
    ).toEqual({
      orig: "What comes once 100% is reached?",
      extras: [null],
    });

    // 4. Reply preview with leading icon + plain span without `parsed` prop
    expect(
      extractMessageContentParts(
        [leadingIcon, plainSpan, editedSpan],
        undefined,
        true,
        "edited_abc",
      ),
    ).toEqual({
      orig: plainSpan,
      extras: [leadingIcon, editedSpan],
    });

    // 5. Reply preview with single non-array child (string or element)
    expect(extractMessageContentParts(plainSpan, undefined, true)).toEqual({
      orig: plainSpan,
      extras: [],
    });
    expect(extractMessageContentParts("Inline reply text", undefined, true)).toEqual({
      orig: "Inline reply text",
      extras: [],
    });

    // Non-reply plain string without parsed prop should not be falsely matched
    expect(extractMessageContentParts("Just text", undefined, false)).toBeNull();
  });

  it("detects message references across camelCase and snake_case Discord payloads", () => {
    expect(hasMessageReference({ id: "1", channel_id: "c1" })).toBe(false);
    expect(
      hasMessageReference({
        id: "1",
        channel_id: "c1",
        messageReference: { message_id: "0", channel_id: "c1" },
      }),
    ).toBe(true);
    expect(
      hasMessageReference({
        id: "1",
        channel_id: "c1",
        referenced_message: { id: "0", channel_id: "c1", content: "hi" },
      }),
    ).toBe(true);
  });
});
