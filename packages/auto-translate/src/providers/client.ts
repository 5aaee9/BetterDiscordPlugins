import type { ProviderConfig } from "../types/config.ts";
import { resolveEndpointUrl, resolveModelsUrl } from "../utils/url.ts";
import {
  OutputLengthLimitError,
  ProviderConfigError,
  ProviderHttpError,
  RateLimitError,
} from "./errors.ts";

export type FetchLike = (
  url: string,
  init?: RequestInit & { timeout?: number },
) => Promise<Response>;

export interface LlmRequest {
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}

export interface LlmResponse {
  text: string;
  model?: string;
}

const ANTHROPIC_VERSION = "2023-06-01";
const RATE_LIMIT_STATUSES = new Set([429, 503, 529]);

function getDefaultFetch(): FetchLike {
  if (typeof BdApi !== "undefined" && BdApi?.Net?.fetch) {
    return (url, init) => BdApi.Net.fetch(url, init);
  }
  return (url, init) => fetch(url, init);
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

function buildAuthHeaders(provider: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  for (const [key, value] of Object.entries(provider.headers)) {
    const trimmed = key.trim();
    if (trimmed) headers[trimmed] = value;
  }

  const apiKey = provider.apiKey.trim();
  const mode =
    provider.authHeader === "auto"
      ? provider.api === "anthropic"
        ? "x-api-key"
        : "authorization"
      : provider.authHeader;

  if (apiKey) {
    if (mode === "x-api-key") {
      if (!hasHeaderCaseInsensitive(headers, "x-api-key")) {
        headers["x-api-key"] = apiKey;
      }
    } else if (!hasHeaderCaseInsensitive(headers, "authorization")) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
  }

  if (provider.api === "anthropic" && !hasHeaderCaseInsensitive(headers, "anthropic-version")) {
    headers["anthropic-version"] = ANTHROPIC_VERSION;
  }

  return headers;
}

function parseRetryAfterSeconds(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return numeric;
  }

  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const deltaSeconds = Math.ceil((dateMs - Date.now()) / 1000);
    return deltaSeconds > 0 ? deltaSeconds : 0;
  }

  return null;
}

function extractApiErrorMessage(bodyText: string, status: number): string {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const err = parsed.error;
    if (typeof err === "string" && err.trim()) return `HTTP ${status}: ${err.trim()}`;
    if (err && typeof err === "object") {
      const msg = (err as Record<string, unknown>).message;
      if (typeof msg === "string" && msg.trim()) return `HTTP ${status}: ${msg.trim()}`;
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return `HTTP ${status}: ${parsed.message.trim()}`;
    }
  } catch {
    // Ignore non-JSON error payloads.
  }
  const snippet = bodyText.trim().slice(0, 200);
  return snippet ? `HTTP ${status}: ${snippet}` : `HTTP ${status}`;
}

function composeSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

function buildRequestBody(provider: ProviderConfig, request: LlmRequest): Record<string, unknown> {
  const model = provider.model.trim();
  if (!model) {
    throw new ProviderConfigError(`Provider "${provider.name}" has no model configured.`);
  }

  switch (provider.api) {
    case "openai-chat": {
      const messages: Array<{ role: "system" | "user"; content: string }> = [];
      if (request.systemPrompt.trim()) {
        messages.push({ role: "system", content: request.systemPrompt });
      }
      messages.push({ role: "user", content: request.userPrompt });

      const body: Record<string, unknown> = {
        model,
        messages,
      };
      if (provider.temperature !== undefined) body.temperature = provider.temperature;
      if (provider.maxTokens !== undefined) body.max_tokens = provider.maxTokens;
      return body;
    }

    case "openai-responses": {
      const body: Record<string, unknown> = {
        model,
        input: request.userPrompt,
      };
      if (request.systemPrompt.trim()) {
        body.instructions = request.systemPrompt;
      }
      if (provider.temperature !== undefined) body.temperature = provider.temperature;
      if (provider.maxTokens !== undefined) body.max_output_tokens = provider.maxTokens;
      return body;
    }

    case "anthropic": {
      const body: Record<string, unknown> = {
        model,
        max_tokens: provider.maxTokens ?? 4096,
        messages: [{ role: "user", content: request.userPrompt }],
      };
      if (request.systemPrompt.trim()) {
        body.system = request.systemPrompt;
      }
      if (provider.temperature !== undefined) body.temperature = provider.temperature;
      return body;
    }
  }
}

function parseOpenAIChatResponse(data: unknown): LlmResponse {
  if (!data || typeof data !== "object") {
    throw new Error("OpenAI Chat response is not a JSON object.");
  }
  const record = data as Record<string, unknown>;
  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error("OpenAI Chat response contains no choices.");
  }
  const first = choices[0] as Record<string, unknown> | undefined;
  if (first?.finish_reason === "length") {
    throw new OutputLengthLimitError("OpenAI Chat output hit max_tokens limit.");
  }
  const message = first?.message as Record<string, unknown> | undefined;
  const content = message?.content;

  let text = "";
  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const partRecord = part as Record<string, unknown>;
          if (typeof partRecord.text === "string") return partRecord.text;
        }
        return "";
      })
      .join("");
  }

  return {
    text: text.trim(),
    model: typeof record.model === "string" ? record.model : undefined,
  };
}

function parseOpenAIResponsesResponse(data: unknown): LlmResponse {
  if (!data || typeof data !== "object") {
    throw new Error("OpenAI Responses payload is not a JSON object.");
  }
  const record = data as Record<string, unknown>;
  const incompleteDetails = record.incomplete_details as Record<string, unknown> | undefined;
  if (record.status === "incomplete" && incompleteDetails?.reason === "max_output_tokens") {
    throw new OutputLengthLimitError("OpenAI Responses output hit max_output_tokens limit.");
  }

  if (typeof record.output_text === "string" && record.output_text.trim()) {
    return {
      text: record.output_text.trim(),
      model: typeof record.model === "string" ? record.model : undefined,
    };
  }

  const output = record.output;
  if (!Array.isArray(output)) {
    throw new Error("OpenAI Responses payload has neither output_text nor output array.");
  }

  const chunks: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const itemRecord = item as Record<string, unknown>;
    if (typeof itemRecord.text === "string") {
      chunks.push(itemRecord.text);
    }
    const content = itemRecord.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const partRecord = part as Record<string, unknown>;
      if (
        (partRecord.type === "output_text" || partRecord.type === "text") &&
        typeof partRecord.text === "string"
      ) {
        chunks.push(partRecord.text);
      }
    }
  }

  return {
    text: chunks.join("").trim(),
    model: typeof record.model === "string" ? record.model : undefined,
  };
}

function parseAnthropicResponse(data: unknown): LlmResponse {
  if (!data || typeof data !== "object") {
    throw new Error("Anthropic response is not a JSON object.");
  }
  const record = data as Record<string, unknown>;
  if (record.stop_reason === "max_tokens") {
    throw new OutputLengthLimitError("Anthropic response hit max_tokens limit.");
  }

  const content = record.content;
  if (!Array.isArray(content)) {
    throw new Error("Anthropic response contains no content blocks.");
  }

  const text = content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const blockRecord = block as Record<string, unknown>;
      if (blockRecord.type === "text" && typeof blockRecord.text === "string") {
        return blockRecord.text;
      }
      return "";
    })
    .join("");

  return {
    text: text.trim(),
    model: typeof record.model === "string" ? record.model : undefined,
  };
}

export async function callLlmProvider(
  provider: ProviderConfig,
  request: LlmRequest,
  fetchFn: FetchLike = getDefaultFetch(),
): Promise<LlmResponse> {
  if (!provider.enabled) {
    throw new ProviderConfigError(`Provider "${provider.name}" is disabled.`);
  }

  const url = resolveEndpointUrl(provider.baseUrl, provider.api);
  const headers = buildAuthHeaders(provider);
  const body = buildRequestBody(provider, request);
  const { signal, didTimeout, cleanup } = composeSignal(request.signal, provider.timeoutMs);

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
      timeout: provider.timeoutMs,
    });

    const rawText = await response.text();
    if (!response.ok) {
      const errorMessage = extractApiErrorMessage(rawText, response.status);
      if (RATE_LIMIT_STATUSES.has(response.status)) {
        const retryAfter = parseRetryAfterSeconds(response.headers.get("retry-after"));
        throw new RateLimitError(response.status, errorMessage, retryAfter, rawText);
      }
      throw new ProviderHttpError(response.status, errorMessage, rawText);
    }

    let data: unknown;
    try {
      data = JSON.parse(rawText) as unknown;
    } catch {
      throw new Error(`Invalid JSON response from ${provider.name}: ${rawText.slice(0, 160)}`);
    }

    switch (provider.api) {
      case "openai-chat":
        return parseOpenAIChatResponse(data);
      case "openai-responses":
        return parseOpenAIResponsesResponse(data);
      case "anthropic":
        return parseAnthropicResponse(data);
    }
  } catch (caught) {
    if (didTimeout()) {
      throw new Error(`Request timed out after ${provider.timeoutMs}ms`);
    }
    if (request.signal?.aborted && request.signal.reason instanceof Error) {
      throw request.signal.reason;
    }
    throw caught;
  } finally {
    cleanup();
  }
}

export async function testProviderConnection(
  provider: ProviderConfig,
  fetchFn: FetchLike = getDefaultFetch(),
  signal?: AbortSignal,
): Promise<{ ok: true; latencyMs: number; reply: string }> {
  const startedAt = Date.now();
  const result = await callLlmProvider(
    { ...provider, enabled: true, maxTokens: Math.min(provider.maxTokens ?? 64, 128) },
    {
      systemPrompt: "You are a translation assistant. Output only the translated text.",
      userPrompt: "Translate to English: こんにちは",
      signal,
    },
    fetchFn,
  );
  return {
    ok: true,
    latencyMs: Date.now() - startedAt,
    reply: result.text,
  };
}

export async function fetchProviderModels(
  provider: ProviderConfig,
  fetchFn: FetchLike = getDefaultFetch(),
  signal?: AbortSignal,
): Promise<string[]> {
  const url = resolveModelsUrl(provider.baseUrl);
  const headers = buildAuthHeaders(provider);
  delete headers["Content-Type"];

  const { signal: combinedSignal, cleanup } = composeSignal(
    signal,
    Math.min(provider.timeoutMs, 15_000),
  );

  try {
    const response = await fetchFn(url, {
      method: "GET",
      headers,
      signal: combinedSignal,
      timeout: Math.min(provider.timeoutMs, 15_000),
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new ProviderHttpError(
        response.status,
        extractApiErrorMessage(rawText, response.status),
        rawText,
      );
    }

    const parsed = JSON.parse(rawText) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as Record<string, unknown>).data)
        ? ((parsed as Record<string, unknown>).data as unknown[])
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as Record<string, unknown>).models)
          ? ((parsed as Record<string, unknown>).models as unknown[])
          : [];

    const ids = new Set<string>();
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        ids.add(item.trim());
      } else if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        const id = record.id ?? record.name;
        if (typeof id === "string" && id.trim()) {
          ids.add(id.trim());
        }
      }
    }

    return [...ids].sort((a, b) => a.localeCompare(b));
  } finally {
    cleanup();
  }
}
