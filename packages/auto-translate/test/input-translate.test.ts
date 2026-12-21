import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MemoryPersistentCacheBackend,
  TwoTierTranslationCache,
} from "../src/cache/translation-cache.ts";
import { TranslationService } from "../src/translator.ts";
import type { PluginSettings } from "../src/types/config.ts";
import {
  createDefaultProvider,
  createDefaultSettings,
  normalizeSettings,
} from "../src/types/config.ts";
import type { DiscordComponentDispatch } from "../src/utils/input-translate.ts";
import {
  clearChatEditorText,
  readChatEditorText,
  removeTrailingTriggerSpaces,
  replaceChatEditorText,
  stripTriggerSpaces,
  TripleSpaceDetector,
} from "../src/utils/input-translate.ts";

describe("TripleSpaceDetector", () => {
  const editorA = {} as EventTarget;
  const editorB = {} as EventTarget;

  it("triggers on three quick Space presses and resets immediately afterward", () => {
    const detector = new TripleSpaceDetector({ maxIntervalMs: 500 });

    expect(detector.recordKeyDown({ key: " ", code: "Space" }, editorA, 1000)).toBe(false);
    expect(detector.recordKeyDown({ key: " ", code: "Space" }, editorA, 1200)).toBe(false);
    expect(detector.recordKeyDown({ key: " ", code: "Space" }, editorA, 1450)).toBe(true);

    // 4th press starts a fresh sequence and must not immediately trigger again.
    expect(detector.recordKeyDown({ key: " ", code: "Space" }, editorA, 1550)).toBe(false);
  });

  it("does not trigger when spaces are too slow, interrupted, repeated, modified, or IME composing", () => {
    const detector = new TripleSpaceDetector({ maxIntervalMs: 500 });

    // Too slow between 2nd and 3rd press
    expect(detector.recordKeyDown({ key: " " }, editorA, 1000)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorA, 1200)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorA, 1800)).toBe(false);

    // Interrupted by regular character
    detector.reset();
    expect(detector.recordKeyDown({ key: " " }, editorA, 2000)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorA, 2100)).toBe(false);
    expect(detector.recordKeyDown({ key: "a" }, editorA, 2150)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorA, 2200)).toBe(false);

    // Holding Space (repeat: true)
    detector.reset();
    expect(detector.recordKeyDown({ key: " " }, editorA, 3000)).toBe(false);
    expect(detector.recordKeyDown({ key: " ", repeat: true }, editorA, 3050)).toBe(false);
    expect(detector.recordKeyDown({ key: " ", repeat: true }, editorA, 3100)).toBe(false);

    // IME composition (Chinese/Japanese Pinyin confirmation)
    detector.reset();
    expect(detector.recordKeyDown({ key: " ", isComposing: true }, editorA, 4000)).toBe(false);
    expect(detector.recordKeyDown({ key: " ", keyCode: 229 }, editorA, 4100)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorA, 4200)).toBe(false);

    // Switching target editor resets count
    detector.reset();
    expect(detector.recordKeyDown({ key: " " }, editorA, 5000)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorA, 5100)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorB, 5200)).toBe(false);

    // Modifier key + Space resets count
    detector.reset();
    expect(detector.recordKeyDown({ key: " " }, editorA, 6000)).toBe(false);
    expect(detector.recordKeyDown({ key: " " }, editorA, 6100)).toBe(false);
    expect(detector.recordKeyDown({ key: " ", shiftKey: true }, editorA, 6200)).toBe(false);
  });
});

describe("Input text extraction, replacement, and settings", () => {
  it("strips only trailing trigger spaces and serializes Slate fiber nodes with mentions/emojis", () => {
    expect(stripTriggerSpaces("第一行\n你好世界  ")).toBe("第一行\n你好世界");
    expect(stripTriggerSpaces("   ")).toBe("");

    const fakeSlateEl = {
      innerText: "",
      textContent: "",
      __reactFiber$test: {
        memoizedProps: {
          editor: {
            children: [
              {
                type: "line",
                children: [
                  { text: "你好 " },
                  { type: "userMention", userId: "12345", children: [{ text: "" }] },
                  { text: " " },
                  {
                    type: "customEmoji",
                    emoji: { emojiId: "999", name: "wave", animated: false },
                    children: [{ text: "" }],
                  },
                  { text: "  " },
                ],
              },
              {
                type: "line",
                children: [{ text: "第二行  " }],
              },
            ],
            apply: () => undefined,
            insertText: () => undefined,
          },
        },
        return: null,
      },
    } as unknown as HTMLElement;

    // Prefers live Slate text over a stale DraftStore value.
    expect(stripTriggerSpaces(readChatEditorText(fakeSlateEl, "stale draft"))).toBe(
      "你好 <@12345> <:wave:999>  \n第二行",
    );
  });

  it("replaces main composer text via ComponentDispatch CLEAR_TEXT + INSERT_TEXT across async commits and repeated runs", async () => {
    let boxText = "你好世界  ";
    const editorEl = {
      focus: vi.fn<() => void>(),
      get innerText() {
        return boxText;
      },
      get textContent() {
        return boxText;
      },
    } as unknown as HTMLElement;

    const dispatchSpy = vi.fn<(event: string, payload?: Record<string, unknown>) => void>(
      (event, payload) => {
        if (event === "CLEAR_TEXT") {
          setTimeout(() => {
            boxText = "";
          }, 0);
        } else if (event === "INSERT_TEXT" && typeof payload?.rawText === "string") {
          const text = payload.rawText;
          setTimeout(() => {
            boxText += text;
          }, 0);
        }
      },
    );

    const dispatch: DiscordComponentDispatch = {
      hasSubscribers: (event) => event === "CLEAR_TEXT" || event === "INSERT_TEXT",
      dispatchToLastSubscribed: dispatchSpy,
    };

    const ok1 = await replaceChatEditorText(editorEl, "Hello world", {
      componentDispatch: dispatch,
      isMainComposer: true,
    });
    expect(ok1).toBe(true);
    expect(boxText).toBe("Hello world");
    expect(dispatchSpy).toHaveBeenNthCalledWith(1, "CLEAR_TEXT");
    expect(dispatchSpy).toHaveBeenNthCalledWith(2, "INSERT_TEXT", {
      rawText: "Hello world",
      plainText: "Hello world",
    });

    // Second consecutive replacement must also succeed cleanly without clearing the draft.
    boxText = "Hello world 明天见  ";
    const ok2 = await replaceChatEditorText(editorEl, "Hello world, see you tomorrow", {
      componentDispatch: dispatch,
      isMainComposer: true,
    });
    expect(ok2).toBe(true);
    expect(boxText).toBe("Hello world, see you tomorrow");
  });

  it("removes only trailing trigger spaces without wiping existing text on noTranslation", async () => {
    let boxText = "Hello world  ";
    const editorEl = {
      focus: vi.fn<() => void>(),
      ownerDocument: {
        execCommand: (cmd: string) => {
          if (cmd === "delete" && boxText.length > 0) {
            boxText = boxText.slice(0, -1);
            return true;
          }
          return false;
        },
      },
      get innerText() {
        return boxText;
      },
      get textContent() {
        return boxText;
      },
    } as unknown as HTMLElement;

    await removeTrailingTriggerSpaces(editorEl, 2);
    expect(boxText).toBe("Hello world");
  });

  it("clears editor immediately and skips redundant CLEAR_TEXT when writing back into an already-cleared box", async () => {
    let boxText = "你好世界  ";
    const editorEl = {
      focus: vi.fn<() => void>(),
      get innerText() {
        return boxText;
      },
      get textContent() {
        return boxText;
      },
    } as unknown as HTMLElement;

    const events: string[] = [];
    const dispatch: DiscordComponentDispatch = {
      hasSubscribers: (event) => event === "CLEAR_TEXT" || event === "INSERT_TEXT",
      dispatchToLastSubscribed: (event, payload) => {
        events.push(event);
        if (event === "CLEAR_TEXT") {
          setTimeout(() => {
            boxText = "";
          }, 0);
        } else if (event === "INSERT_TEXT" && typeof payload?.rawText === "string") {
          const text = payload.rawText;
          setTimeout(() => {
            boxText += text;
          }, 0);
        }
      },
    };

    const cleared = await clearChatEditorText(editorEl, {
      componentDispatch: dispatch,
      isMainComposer: true,
    });
    expect(cleared).toBe(true);
    expect(boxText).toBe("");

    const inserted = await replaceChatEditorText(editorEl, "Hello world", {
      componentDispatch: dispatch,
      isMainComposer: true,
    });
    expect(inserted).toBe(true);
    expect(boxText).toBe("Hello world");
    expect(events).toEqual(["CLEAR_TEXT", "INSERT_TEXT"]);
  });

  it("normalizes inputTranslateEnabled and inputTargetLanguage settings with sensible defaults", () => {
    const fresh = normalizeSettings(undefined);
    expect(fresh.inputTranslateEnabled).toBe(true);
    expect(fresh.inputTargetLanguage).toBe("en");

    const custom = normalizeSettings({
      version: 3,
      inputTranslateEnabled: false,
      inputTargetLanguage: "ja",
    });
    expect(custom.inputTranslateEnabled).toBe(false);
    expect(custom.inputTargetLanguage).toBe("ja");
  });
});

describe("TranslationService targetLanguage override for input translation", () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";
  const seenSystems: string[] = [];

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
      seenSystems.push(system);

      const translated = system.includes("Japanese")
        ? "こんにちは世界"
        : system.includes("English")
          ? "Hello world"
          : "你好世界";

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: translated } }],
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

  it("translates with an explicit targetLanguage override and isolates cache keys per target language", async () => {
    const provider = createDefaultProvider("openai-chat", {
      id: "input-test",
      name: "Input Test LLM",
      baseUrl,
      apiKey: "k",
      model: "gpt-4o-mini",
    });
    const settings: PluginSettings = {
      ...createDefaultSettings(),
      activeProviderId: provider.id,
      providers: [provider],
    };
    const cache = new TwoTierTranslationCache(settings.cache, new MemoryPersistentCacheBackend());
    const service = new TranslationService({
      getSettings: () => settings,
      getTargetLanguage: () => ({ code: "zh-CN", name: "Simplified Chinese" }),
      cache,
    });

    const toEn = await service.translateText("你好世界", {
      targetLanguage: { code: "en", name: "English" },
    });
    const toJa = await service.translateText("你好世界", {
      targetLanguage: { code: "ja", name: "Japanese" },
    });
    const toEnCached = await service.translateText("你好世界", {
      targetLanguage: { code: "en", name: "English" },
    });

    expect(toEn.translated).toBe("Hello world");
    expect(toJa.translated).toBe("こんにちは世界");
    expect(toEnCached.fromCache).toBe(true);
    expect(toEnCached.translated).toBe("Hello world");
    expect(seenSystems).toHaveLength(2);
    expect(seenSystems[0]).toContain("English");
    expect(seenSystems[1]).toContain("Japanese");

    service.destroy();
  });
});
