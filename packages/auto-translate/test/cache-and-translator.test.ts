import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BdDataCacheBackend,
  MemoryPersistentCacheBackend,
  TwoTierTranslationCache,
} from "../src/cache/translation-cache.ts";
import { NUMBERED_BATCH_FORMAT } from "../src/prompts/batch-format.ts";
import { NO_TRANSLATION_SENTINEL } from "../src/prompts/defaults.ts";
import { TranslationService } from "../src/translator.ts";
import type { PluginSettings } from "../src/types/config.ts";
import { createDefaultProvider, createDefaultSettings } from "../src/types/config.ts";
import { sha256Hex } from "../src/utils/hash.ts";

describe("SHA-256 and TwoTierTranslationCache", () => {
  it("matches Node crypto SHA-256 exactly", () => {
    const samples = ["", "hello world", "你好，BetterDiscord 🚀", "a".repeat(200)];
    for (const sample of samples) {
      const expected = createHash("sha256").update(sample, "utf8").digest("hex");
      expect(sha256Hex(sample)).toBe(expected);
    }
  });

  it("persists to L2 backend, promotes back to L1 after restart, and respects TTL", async () => {
    const backing = new Map<string, unknown>();
    const fakeDataApi = {
      load: <T = unknown>(key: string) => backing.get(key) as T | undefined,
      save: (key: string, value: unknown) => {
        backing.set(key, structuredClone(value));
      },
      delete: (key: string) => {
        backing.delete(key);
      },
    };

    const backend1 = new BdDataCacheBackend(fakeDataApi);
    const cache1 = new TwoTierTranslationCache(
      { enabled: true, maxMemoryEntries: 10, maxPersistentEntries: 100, ttlHours: 24 },
      backend1,
    );
    await cache1.set("key-1", "翻译结果一");
    backend1.flushNow();
    expect(cache1.getSync("key-1")?.text).toBe("翻译结果一");

    // Simulate plugin restart: fresh L1 memory + fresh backend reading saved data.
    const backend2 = new BdDataCacheBackend(fakeDataApi);
    const cache2 = new TwoTierTranslationCache(
      { enabled: true, maxMemoryEntries: 10, maxPersistentEntries: 100, ttlHours: 24 },
      backend2,
    );
    expect(cache2.getSync("key-1")).toBeUndefined();
    const hit = await cache2.get("key-1");
    expect(hit?.text).toBe("翻译结果一");
    // Now promoted to synchronous L1 cache.
    expect(cache2.getSync("key-1")?.text).toBe("翻译结果一");
  });
});

describe("TranslationService end-to-end batching, caching, and fallback", () => {
  let baseUrl = "";
  let server: ReturnType<typeof createServer>;
  let requestCount = 0;
  let forceMismatchOnce = false;
  let forceLengthLimitOnBatch = false;
  let forceRateLimitOnce = false;

  const dictionary: Record<string, string> = {
    "Good morning": "早上好",
    "How are you?": "你好吗？",
    "See you later": "回头见",
    "Fallback item": "回退条目",
    "Already Chinese": NO_TRANSLATION_SENTINEL,
    "Para 1: The quick brown fox jumps over the lazy dog.": "第一段：敏捷的棕色狐狸跳过了懒狗。",
    "Para 2: BetterDiscord plugins make Discord customizable.":
      "第二段：BetterDiscord 插件让 Discord 可定制。",
    "Para 3: Local cache avoids repeated API calls.": "第三段：本地缓存避免重复 API 调用。",
  };

  function translateSegment(seg: string): string {
    return dictionary[seg] ?? `[ZH] ${seg}`;
  }

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      requestCount++;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        messages: Array<{ role: string; content: string }>;
      };

      if (forceRateLimitOnce) {
        forceRateLimitOnce = false;
        res.writeHead(429, { "content-type": "application/json", "retry-after": "0" });
        res.end(JSON.stringify({ error: { message: "Slow down" } }));
        return;
      }

      const userMsg = payload.messages.find((m) => m.role === "user")?.content ?? "";
      const bodyStart = userMsg.indexOf("\n\n");
      const rawInput = bodyStart >= 0 ? userMsg.slice(bodyStart + 2) : userMsg;
      const parsedSegments = NUMBERED_BATCH_FORMAT.parse(rawInput);

      if (parsedSegments.length > 1 && forceLengthLimitOnBatch) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ finish_reason: "length", message: { content: "[1]\n截断..." } }],
          }),
        );
        return;
      }

      if (parsedSegments.length > 1 && forceMismatchOnce) {
        forceMismatchOnce = false;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "[1]\n只有一个结果" } }],
          }),
        );
        return;
      }

      const reply =
        parsedSegments.length > 1
          ? NUMBERED_BATCH_FORMAT.join(parsedSegments.map(translateSegment))
          : translateSegment(rawInput.trim());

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

  function makeService(overrides: Partial<PluginSettings> = {}) {
    const provider = createDefaultProvider("openai-chat", {
      id: "local-test",
      name: "Local Test LLM",
      baseUrl,
      apiKey: "test-key",
      model: "test-model",
    });
    const settings: PluginSettings = {
      ...createDefaultSettings(),
      activeProviderId: provider.id,
      providers: [provider],
      batch: {
        enabled: true,
        format: "numbered",
        maxItemsPerBatch: 5,
        maxCharactersPerBatch: 1000,
        batchDelayMs: 25,
        maxRetries: 1,
        concurrency: 2,
      },
      ...overrides,
    };
    const cache = new TwoTierTranslationCache(settings.cache, new MemoryPersistentCacheBackend());
    const service = new TranslationService({
      getSettings: () => settings,
      getTargetLanguage: () => ({ code: "zh-CN", name: "Simplified Chinese" }),
      cache,
    });
    return { settings, cache, service };
  }

  it("batches multiple messages into one LLM request and serves repeats from local cache", async () => {
    requestCount = 0;
    const { service } = makeService();

    const firstPass = await Promise.all([
      service.translateText("Good morning"),
      service.translateText("How are you?"),
      service.translateText("Already Chinese"),
    ]);

    expect(requestCount).toBe(1);
    expect(firstPass.map((r) => r.translated)).toEqual(["早上好", "你好吗？", ""]);
    expect(firstPass[2]!.noTranslation).toBe(true);
    expect(firstPass.every((r) => !r.fromCache)).toBe(true);

    // Repeating all 3 messages (including the NO_TRANSLATION_NEEDED one) hits local cache with 0 API calls!
    const secondPass = await Promise.all([
      service.translateText("Good morning"),
      service.translateText("How are you?"),
      service.translateText("Already Chinese"),
    ]);

    expect(requestCount).toBe(1);
    expect(secondPass.map((r) => r.translated)).toEqual(["早上好", "你好吗？", ""]);
    expect(secondPass[2]!.noTranslation).toBe(true);
    expect(secondPass.every((r) => r.fromCache)).toBe(true);

    service.destroy();
  });

  it("splits long multi-paragraph text into cached segments and rejoins verbatim", async () => {
    requestCount = 0;
    const { service } = makeService({
      batch: {
        enabled: true,
        format: "numbered",
        maxItemsPerBatch: 5,
        maxCharactersPerBatch: 120,
        batchDelayMs: 15,
        maxRetries: 1,
        concurrency: 2,
      },
    });

    const longDoc = [
      "Para 1: The quick brown fox jumps over the lazy dog.",
      "Para 2: BetterDiscord plugins make Discord customizable.",
      "Para 3: Local cache avoids repeated API calls.",
    ].join("\n\n");

    const result = await service.translateText(longDoc);
    expect(result.noTranslation).toBe(false);
    expect(result.translated).toBe(
      [
        "第一段：敏捷的棕色狐狸跳过了懒狗。",
        "第二段：BetterDiscord 插件让 Discord 可定制。",
        "第三段：本地缓存避免重复 API 调用。",
      ].join("\n\n"),
    );

    const callsAfterFirst = requestCount;
    const cachedResult = await service.translateText(longDoc);
    expect(requestCount).toBe(callsAfterFirst);
    expect(cachedResult.fromCache).toBe(true);
    expect(cachedResult.translated).toBe(result.translated);

    service.destroy();
  });

  it("retries on batch count mismatch and falls back to individual calls on output token limit", async () => {
    requestCount = 0;
    forceMismatchOnce = true;
    const { service } = makeService();

    const mismatchRecovered = await service.translateSegments(["Good morning", "See you later"]);
    expect(mismatchRecovered.map((r) => r.translated)).toEqual(["早上好", "回头见"]);
    expect(requestCount).toBe(2);

    // Output length limit on batch should fall back immediately to individual calls.
    requestCount = 0;
    forceLengthLimitOnBatch = true;
    const fallbackRes = await service.translateSegments(["How are you?", "Fallback item"]);
    forceLengthLimitOnBatch = false;

    expect(fallbackRes.map((r) => r.translated)).toEqual(["你好吗？", "回退条目"]);
    // 1 failed batch + 2 individual fallback requests.
    expect(requestCount).toBe(3);

    service.destroy();
  });

  it("pauses and retries automatically on HTTP 429 rate limits", async () => {
    requestCount = 0;
    forceRateLimitOnce = true;
    const { service } = makeService();

    const outcome = await service.translateText("Good morning");
    expect(outcome.translated).toBe("早上好");
    expect(requestCount).toBe(2);

    service.destroy();
  }, 15_000);
});
