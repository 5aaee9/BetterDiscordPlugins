import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { formatTranslationError, isCancellationError } from "../src/plugin.ts";
import { callLlmProvider } from "../src/providers/client.ts";
import { ProviderHttpError } from "../src/providers/errors.ts";
import { BatchQueueCancelledError } from "../src/queue/batch-queue.ts";
import type { DiscordMessage } from "../src/types/bd-api.d.ts";
import { createDefaultProvider } from "../src/types/config.ts";
import type { TranslatedMessageHost } from "../src/ui/translated-message.tsx";
import { TranslatedMessage } from "../src/ui/translated-message.tsx";

interface MockEl {
  type: unknown;
  props: Record<string, unknown>;
  children: unknown[];
}

function flattenElements(node: unknown): MockEl[] {
  if (!node) return [];
  if (Array.isArray(node)) return node.flatMap(flattenElements);
  if (typeof node === "object" && "type" in node) {
    const el = node as MockEl;
    return [el, ...flattenElements(el.children)];
  }
  return [];
}

function collectText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (node && typeof node === "object" && "children" in node) {
    return collectText((node as MockEl).children);
  }
  return "";
}

describe("Translation error formatting and cancellation detection", () => {
  it("normalizes whitespace and truncates excessively long errors", () => {
    expect(formatTranslationError(new Error("HTTP 401:\n  Invalid   API key\n"))).toBe(
      "HTTP 401: Invalid API key",
    );
    expect(formatTranslationError("")).toBe("Unknown error");
    const longMsg = "x".repeat(250);
    const formatted = formatTranslationError(new Error(longMsg));
    expect(formatted.length).toBe(180);
    expect(formatted.endsWith("…")).toBe(true);
  });

  it("distinguishes cancellations from real request failures and timeouts", () => {
    expect(isCancellationError(new BatchQueueCancelledError())).toBe(true);
    expect(isCancellationError(new Error("Translation aborted"))).toBe(true);
    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";
    expect(isCancellationError(abortErr)).toBe(true);

    expect(isCancellationError(new Error("Request timed out after 30000ms"))).toBe(false);
    expect(isCancellationError(new ProviderHttpError(500, "HTTP 500: Internal Server Error"))).toBe(
      false,
    );
  });
});

describe("TranslatedMessage loading and retry UI", () => {
  const prevBdApi = (globalThis as Record<string, unknown>).BdApi;

  beforeAll(() => {
    (globalThis as Record<string, unknown>).BdApi = {
      React: {
        createElement: (
          type: unknown,
          props: Record<string, unknown> | null,
          ...children: unknown[]
        ): MockEl => ({
          type,
          props: props ?? {},
          children,
        }),
        useRef: <T>(initial: T) => ({ current: initial }),
        useCallback: <T>(fn: T) => fn,
        useState: <T>(initial: T) => [initial, () => undefined],
        useSyncExternalStore: (_sub: unknown, getSnapshot: () => number) => getSnapshot(),
        useEffect: () => undefined,
      },
    };
  });

  afterAll(() => {
    if (prevBdApi === undefined) {
      delete (globalThis as Record<string, unknown>).BdApi;
    } else {
      (globalThis as Record<string, unknown>).BdApi = prevBdApi;
    }
  });

  const sampleMsg: DiscordMessage = {
    id: "msg-1",
    channel_id: "chan-1",
    content: "Hello world",
  };

  function makeHost(overrides: Partial<TranslatedMessageHost> = {}): TranslatedMessageHost {
    return {
      subscribeMessage: () => () => undefined,
      getMessageVersion: () => 0,
      watchMessageElement: () => undefined,
      unwatchMessageElement: () => undefined,
      getRenderedTranslation: () => undefined,
      isShowingOriginal: () => false,
      isMessagePending: () => false,
      getMessageError: () => undefined,
      retryMessage: () => undefined,
      isChineseLocale: () => true,
      resolveReferencedMessage: () => undefined,
      renderInlineReplyContent: (entry) => entry.text,
      renderTranslationNode: (entry) => entry.text,
      getDisplayMode: () => "replace",
      ...overrides,
    };
  }

  it("renders a loading spinner next to pending messages", () => {
    const host = makeHost({ isMessagePending: () => true });
    const tree = TranslatedMessage({
      msg: sampleMsg,
      original: "Hello world",
      extras: [],
      host,
    });

    const elements = flattenElements(tree);
    expect(elements.some((el) => el.props.className === "lat-loading")).toBe(true);
    expect(elements.some((el) => el.props.className === "lat-spinner")).toBe(true);
    expect(elements.some((el) => el.props.className === "lat-error")).toBe(false);
    expect(collectText(tree)).toContain("翻译中...");
  });

  it("renders failure reason and working retry button when translation fails", () => {
    const retrySpy = vi.fn<(msg: DiscordMessage) => void>();
    const host = makeHost({
      getMessageError: () => "HTTP 401: Invalid API key",
      retryMessage: retrySpy,
    });
    const tree = TranslatedMessage({
      msg: sampleMsg,
      original: "Hello world",
      extras: [],
      host,
    });

    const elements = flattenElements(tree);
    const errorEl = elements.find((el) => el.props.className === "lat-error");
    const retryBtn = elements.find((el) => el.props.className === "lat-retry-btn");
    expect(errorEl).toBeTruthy();
    expect(retryBtn).toBeTruthy();
    expect(collectText(errorEl)).toContain("HTTP 401: Invalid API key");
    expect(collectText(retryBtn)).toBe("重试");

    const stopPropagation = vi.fn<() => void>();
    (retryBtn!.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(retrySpy).toHaveBeenCalledWith(sampleMsg);
  });
});

describe("Timeout error propagation", () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";

  beforeAll(async () => {
    server = createServer((_req, res) => {
      // Intentionally stall longer than timeoutMs, then clean up on close.
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end("{}");
        }
      }, 5_000);
      res.on("close", () => clearTimeout(timer));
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

  it("surfaces a non-cancellation timeout error when provider stalls", async () => {
    const provider = createDefaultProvider("openai-chat", {
      baseUrl,
      apiKey: "test",
      model: "gpt-4o-mini",
      timeoutMs: 120,
    });

    let caught: unknown;
    try {
      await callLlmProvider(provider, { systemPrompt: "", userPrompt: "Hello" });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/timed out after 120ms/i);
    expect(isCancellationError(caught)).toBe(false);
  });
});
