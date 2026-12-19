import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callLlmProvider,
  fetchProviderModels,
  testProviderConnection,
} from "../src/providers/client.ts";
import {
  OutputLengthLimitError,
  ProviderHttpError,
  RateLimitError,
} from "../src/providers/errors.ts";
import { createDefaultProvider } from "../src/types/config.ts";
import { resolveEndpointUrl, resolveModelsUrl } from "../src/utils/url.ts";

interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

describe("URL resolution", () => {
  it("normalizes base URLs for OpenAI Chat, OpenAI Responses, and Anthropic", () => {
    expect(resolveEndpointUrl("https://api.openai.com", "openai-chat")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    expect(resolveEndpointUrl("https://api.openai.com/v1/", "openai-chat")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    expect(
      resolveEndpointUrl("https://relay.example.com/proxy/v1/chat/completions", "openai-chat"),
    ).toBe("https://relay.example.com/proxy/v1/chat/completions");
    expect(resolveEndpointUrl("https://api.openai.com", "openai-responses")).toBe(
      "https://api.openai.com/v1/responses",
    );
    expect(resolveEndpointUrl("https://api.anthropic.com", "anthropic")).toBe(
      "https://api.anthropic.com/v1/messages",
    );
    expect(resolveEndpointUrl("https://api.anthropic.com/v1", "anthropic")).toBe(
      "https://api.anthropic.com/v1/messages",
    );
    expect(resolveModelsUrl("https://api.anthropic.com/v1/messages")).toBe(
      "https://api.anthropic.com/v1/models",
    );
  });
});

describe("LLM Provider HTTP protocol adapters", () => {
  const captured: CapturedRequest[] = [];
  let baseUrl = "";
  let server: ReturnType<typeof createServer>;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsedBody: unknown = undefined;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody) as unknown;
        } catch {
          parsedBody = rawBody;
        }
      }

      const url = req.url ?? "/";
      captured.push({
        method: req.method ?? "GET",
        url,
        headers: req.headers,
        body: parsedBody,
      });

      const bodyRec = (parsedBody && typeof parsedBody === "object" ? parsedBody : {}) as Record<
        string,
        unknown
      >;

      if (url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "gpt-4o-mini" }, { id: "claude-haiku-4-5" }, { id: "gpt-4.1-mini" }],
          }),
        );
        return;
      }

      if (bodyRec.model === "trigger-429") {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "3" });
        res.end(JSON.stringify({ error: { message: "Rate limit reached" } }));
        return;
      }

      if (bodyRec.model === "trigger-401") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
        return;
      }

      if (url === "/v1/chat/completions") {
        if (bodyRec.model === "trigger-length") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              model: "trigger-length",
              choices: [{ finish_reason: "length", message: { content: "partial..." } }],
            }),
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: bodyRec.model,
            choices: [{ finish_reason: "stop", message: { content: "你好世界" } }],
          }),
        );
        return;
      }

      if (url === "/v1/responses") {
        if (bodyRec.model === "trigger-incomplete") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              status: "incomplete",
              incomplete_details: { reason: "max_output_tokens" },
              output: [],
            }),
          );
          return;
        }
        if (bodyRec.model === "output-array-only") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              status: "completed",
              model: "output-array-only",
              output: [
                {
                  type: "message",
                  content: [
                    { type: "output_text", text: "你好" },
                    { type: "output_text", text: "，响应接口" },
                  ],
                },
              ],
            }),
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: "completed",
            model: bodyRec.model,
            output_text: "来自 Responses API 的翻译",
          }),
        );
        return;
      }

      if (url === "/v1/messages") {
        if (bodyRec.model === "trigger-max-tokens") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              stop_reason: "max_tokens",
              content: [{ type: "text", text: "cut off" }],
            }),
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: bodyRec.model,
            stop_reason: "end_turn",
            content: [{ type: "text", text: "来自 Anthropic 的翻译" }],
          }),
        );
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Unhandled route ${url}` } }));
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

  it("calls OpenAI Chat Completions with Bearer auth and custom headers", async () => {
    const provider = createDefaultProvider("openai-chat", {
      baseUrl,
      apiKey: "sk-chat-test",
      model: "gpt-4o-mini",
      headers: { "X-Custom-Header": "discord-test" },
    });

    const result = await callLlmProvider(provider, {
      systemPrompt: "You are a translator.",
      userPrompt: "Hello world",
    });

    expect(result.text).toBe("你好世界");
    const last = captured.at(-1)!;
    expect(last.url).toBe("/v1/chat/completions");
    expect(last.headers.authorization).toBe("Bearer sk-chat-test");
    expect(last.headers["x-custom-header"]).toBe("discord-test");
    expect(last.body).toMatchObject({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "You are a translator." },
        { role: "user", content: "Hello world" },
      ],
    });
  });

  it("calls OpenAI Responses API and parses both output_text and output[].content", async () => {
    const provider = createDefaultProvider("openai-responses", {
      baseUrl: `${baseUrl}/v1`,
      apiKey: "sk-resp-test",
      model: "gpt-4.1-mini",
      maxTokens: 1024,
    });

    const res1 = await callLlmProvider(provider, {
      systemPrompt: "System instructions",
      userPrompt: "Translate me",
    });
    expect(res1.text).toBe("来自 Responses API 的翻译");

    const req1 = captured.at(-1)!;
    expect(req1.url).toBe("/v1/responses");
    expect(req1.headers.authorization).toBe("Bearer sk-resp-test");
    expect(req1.body).toMatchObject({
      model: "gpt-4.1-mini",
      instructions: "System instructions",
      input: "Translate me",
      max_output_tokens: 1024,
    });

    const res2 = await callLlmProvider(
      { ...provider, model: "output-array-only" },
      { systemPrompt: "", userPrompt: "Hello" },
    );
    expect(res2.text).toBe("你好，响应接口");
  });

  it("calls Anthropic Messages API with x-api-key and anthropic-version headers", async () => {
    const provider = createDefaultProvider("anthropic", {
      baseUrl,
      apiKey: "sk-ant-test",
      model: "claude-haiku-4-5",
      maxTokens: 2048,
    });

    const res = await callLlmProvider(provider, {
      systemPrompt: "Anthropic system prompt",
      userPrompt: "Hello Claude",
    });

    expect(res.text).toBe("来自 Anthropic 的翻译");
    const last = captured.at(-1)!;
    expect(last.url).toBe("/v1/messages");
    expect(last.headers["x-api-key"]).toBe("sk-ant-test");
    expect(last.headers["anthropic-version"]).toBe("2023-06-01");
    expect(last.body).toMatchObject({
      model: "claude-haiku-4-5",
      system: "Anthropic system prompt",
      max_tokens: 2048,
      messages: [{ role: "user", content: "Hello Claude" }],
    });

    // Supports relays requiring Authorization: Bearer for Anthropic protocol.
    await callLlmProvider(
      { ...provider, authHeader: "authorization" },
      { systemPrompt: "", userPrompt: "Hi" },
    );
    const relayReq = captured.at(-1)!;
    expect(relayReq.headers.authorization).toBe("Bearer sk-ant-test");
    expect(relayReq.headers["x-api-key"]).toBeUndefined();
  });

  it("classifies rate limits, auth failures, and output length truncations", async () => {
    const chat = createDefaultProvider("openai-chat", { baseUrl, apiKey: "k" });
    await expect(
      callLlmProvider({ ...chat, model: "trigger-429" }, { systemPrompt: "", userPrompt: "hi" }),
    ).rejects.toMatchObject({
      name: RateLimitError.name,
      status: 429,
      retryAfterSeconds: 3,
    });

    await expect(
      callLlmProvider({ ...chat, model: "trigger-401" }, { systemPrompt: "", userPrompt: "hi" }),
    ).rejects.toBeInstanceOf(ProviderHttpError);

    await expect(
      callLlmProvider({ ...chat, model: "trigger-length" }, { systemPrompt: "", userPrompt: "hi" }),
    ).rejects.toBeInstanceOf(OutputLengthLimitError);

    const resp = createDefaultProvider("openai-responses", {
      baseUrl,
      apiKey: "k",
      model: "trigger-incomplete",
    });
    await expect(
      callLlmProvider(resp, { systemPrompt: "", userPrompt: "hi" }),
    ).rejects.toBeInstanceOf(OutputLengthLimitError);

    const ant = createDefaultProvider("anthropic", {
      baseUrl,
      apiKey: "k",
      model: "trigger-max-tokens",
    });
    await expect(
      callLlmProvider(ant, { systemPrompt: "", userPrompt: "hi" }),
    ).rejects.toBeInstanceOf(OutputLengthLimitError);
  });

  it("tests provider connectivity and discovers models via /v1/models", async () => {
    const provider = createDefaultProvider("openai-chat", {
      baseUrl,
      apiKey: "sk-test",
      model: "gpt-4o-mini",
    });

    const probe = await testProviderConnection(provider);
    expect(probe.ok).toBe(true);
    expect(probe.reply).toBe("你好世界");

    const models = await fetchProviderModels(provider);
    expect(models).toEqual(["claude-haiku-4-5", "gpt-4.1-mini", "gpt-4o-mini"]);
  });
});
