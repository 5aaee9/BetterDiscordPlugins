import type { ProviderApiType } from "../types/config.ts";
import { ProviderConfigError } from "../providers/errors.ts";

const TRAILING_SLASHES_RE = /\/+$/;
const CONTROL_CHAR_RE = /\p{Cc}/u;

export interface NormalizedBaseUrls {
  v1BaseUrl: string;
  rootBaseUrl: string;
  pathname: string;
  origin: string;
}

export function normalizeBaseUrl(rawUrl: string): NormalizedBaseUrls {
  const configured = rawUrl.trim();
  if (!configured || CONTROL_CHAR_RE.test(rawUrl)) {
    throw new ProviderConfigError("Base URL must be a valid HTTP(S) URL.");
  }

  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new ProviderConfigError(`Invalid Base URL: ${configured}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ProviderConfigError("Base URL must use http:// or https://.");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ProviderConfigError("Base URL must not include credentials, query, or fragment.");
  }

  const pathname = parsed.pathname.replace(TRAILING_SLASHES_RE, "");
  const hasV1Suffix = pathname.endsWith("/v1");
  const rootPath = hasV1Suffix ? pathname.slice(0, -3).replace(TRAILING_SLASHES_RE, "") : pathname;

  return {
    origin: parsed.origin,
    pathname,
    v1BaseUrl: `${parsed.origin}${hasV1Suffix ? pathname : `${pathname}/v1`}`,
    rootBaseUrl: `${parsed.origin}${rootPath}`,
  };
}

export function resolveEndpointUrl(rawBaseUrl: string, api: ProviderApiType): string {
  const { origin, pathname, v1BaseUrl } = normalizeBaseUrl(rawBaseUrl);

  switch (api) {
    case "openai-chat": {
      if (pathname.endsWith("/chat/completions")) {
        return `${origin}${pathname}`;
      }
      return `${v1BaseUrl}/chat/completions`;
    }
    case "openai-responses": {
      if (pathname.endsWith("/responses")) {
        return `${origin}${pathname}`;
      }
      return `${v1BaseUrl}/responses`;
    }
    case "anthropic": {
      if (pathname.endsWith("/messages")) {
        return `${origin}${pathname}`;
      }
      return `${v1BaseUrl}/messages`;
    }
  }
}

export function resolveModelsUrl(rawBaseUrl: string): string {
  const { origin, pathname, v1BaseUrl } = normalizeBaseUrl(rawBaseUrl);
  if (pathname.endsWith("/models")) {
    return `${origin}${pathname}`;
  }
  // Strip explicit endpoint suffixes if the user pasted a full endpoint URL.
  const stripped = pathname.replace(/\/(chat\/completions|responses|messages)$/, "");
  if (stripped !== pathname) {
    const hasV1 = stripped.endsWith("/v1");
    return `${origin}${hasV1 ? stripped : `${stripped}/v1`}/models`;
  }
  return `${v1BaseUrl}/models`;
}
