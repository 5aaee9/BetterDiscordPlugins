export const PROVIDER_API_TYPES = ["openai-chat", "openai-responses", "anthropic"] as const;

export type ProviderApiType = (typeof PROVIDER_API_TYPES)[number];

export type AuthHeaderMode = "auto" | "authorization" | "x-api-key";

export type DisplayMode = "replace" | "bilingual" | "replace-hover";

export type BatchFormatType = "numbered" | "separator";

export type TranslationRule = "allow" | "deny";

export interface ProviderConfig {
  id: string;
  name: string;
  api: ProviderApiType;
  baseUrl: string;
  apiKey: string;
  model: string;
  authHeader: AuthHeaderMode;
  headers: Record<string, string>;
  temperature?: number;
  maxTokens?: number;
  timeoutMs: number;
  enabled: boolean;
}

export interface CustomPromptConfig {
  id: string;
  name: string;
  systemPrompt: string;
  userPrompt: string;
}

export interface BatchSettings {
  enabled: boolean;
  format: BatchFormatType;
  maxItemsPerBatch: number;
  maxCharactersPerBatch: number;
  batchDelayMs: number;
  maxRetries: number;
  concurrency: number;
}

export interface CacheSettings {
  enabled: boolean;
  maxMemoryEntries: number;
  maxPersistentEntries: number;
  ttlHours: number;
}

export interface PluginSettings {
  version: 3;
  activeProviderId: string;
  providers: ProviderConfig[];
  activePromptId: string;
  customPrompts: CustomPromptConfig[];
  targetLanguage: string;
  inputTranslateEnabled: boolean;
  inputTargetLanguage: string;
  displayMode: DisplayMode;
  defaultAutoTranslate: boolean;
  translateDms: boolean;
  translateBots: boolean;
  translateOwnMessages: boolean;
  guildRules: Record<string, TranslationRule>;
  channelRules: Record<string, TranslationRule>;
  batch: BatchSettings;
  cache: CacheSettings;
  seenPrivacyNotice: boolean;
}

export const DEFAULT_BASE_URLS: Record<ProviderApiType, string> = {
  "openai-chat": "https://api.openai.com/v1",
  "openai-responses": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
};

export const DEFAULT_MODELS: Record<ProviderApiType, string> = {
  "openai-chat": "gpt-4o-mini",
  "openai-responses": "gpt-4.1-mini",
  anthropic: "claude-haiku-4-5",
};

export const TARGET_LANGUAGES = [
  { code: "_discord", label: "Follow Discord Language" },
  { code: "_system", label: "Follow System Language" },
  { code: "zh-CN", label: "Simplified Chinese (简体中文)" },
  { code: "zh-TW", label: "Traditional Chinese (繁體中文)" },
  { code: "en", label: "English" },
  { code: "ja", label: "Japanese (日本語)" },
  { code: "ko", label: "Korean (한국어)" },
  { code: "es", label: "Spanish (Español)" },
  { code: "fr", label: "French (Français)" },
  { code: "de", label: "German (Deutsch)" },
  { code: "ru", label: "Russian (Русский)" },
  { code: "pt", label: "Portuguese (Português)" },
  { code: "it", label: "Italian (Italiano)" },
  { code: "vi", label: "Vietnamese (Tiếng Việt)" },
  { code: "th", label: "Thai (ไทย)" },
  { code: "ar", label: "Arabic (العربية)" },
] as const;

export const INPUT_TARGET_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "zh-CN", label: "Simplified Chinese (简体中文)" },
  { code: "zh-TW", label: "Traditional Chinese (繁體中文)" },
  { code: "ja", label: "Japanese (日本語)" },
  { code: "ko", label: "Korean (한국어)" },
  { code: "es", label: "Spanish (Español)" },
  { code: "fr", label: "French (Français)" },
  { code: "de", label: "German (Deutsch)" },
  { code: "ru", label: "Russian (Русский)" },
  { code: "pt", label: "Portuguese (Português)" },
  { code: "it", label: "Italian (Italiano)" },
  { code: "vi", label: "Vietnamese (Tiếng Việt)" },
  { code: "th", label: "Thai (ไทย)" },
  { code: "ar", label: "Arabic (العربية)" },
  { code: "_same", label: "Follow Message Target Language" },
  { code: "_discord", label: "Follow Discord Language" },
  { code: "_system", label: "Follow System Language" },
] as const;

export const DEFAULT_BATCH_SETTINGS: BatchSettings = {
  enabled: true,
  format: "numbered",
  maxItemsPerBatch: 12,
  maxCharactersPerBatch: 3000,
  batchDelayMs: 120,
  maxRetries: 2,
  concurrency: 3,
};

export const DEFAULT_CACHE_SETTINGS: CacheSettings = {
  enabled: true,
  maxMemoryEntries: 1000,
  maxPersistentEntries: 5000,
  ttlHours: 24 * 14,
};

export function createDefaultProvider(
  api: ProviderApiType = "openai-chat",
  overrides: Partial<ProviderConfig> = {},
): ProviderConfig {
  const id =
    overrides.id ?? `provider-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const defaultNames: Record<ProviderApiType, string> = {
    "openai-chat": "OpenAI Chat",
    "openai-responses": "OpenAI Responses",
    anthropic: "Anthropic Claude",
  };
  return {
    id,
    name: overrides.name ?? defaultNames[api],
    api,
    baseUrl: overrides.baseUrl ?? DEFAULT_BASE_URLS[api],
    apiKey: overrides.apiKey ?? "",
    model: overrides.model ?? DEFAULT_MODELS[api],
    authHeader: overrides.authHeader ?? "auto",
    headers: overrides.headers ?? {},
    temperature: overrides.temperature ?? 0.2,
    maxTokens: overrides.maxTokens ?? 4096,
    timeoutMs: overrides.timeoutMs ?? 30_000,
    enabled: overrides.enabled ?? true,
  };
}

export function createDefaultSettings(): PluginSettings {
  const defaultProvider = createDefaultProvider("openai-chat", {
    id: "default-openai-chat",
    name: "OpenAI (Chat Completions)",
  });
  return {
    version: 3,
    activeProviderId: defaultProvider.id,
    providers: [defaultProvider],
    activePromptId: "default",
    customPrompts: [],
    targetLanguage: "_discord",
    inputTranslateEnabled: true,
    inputTargetLanguage: "en",
    displayMode: "replace",
    defaultAutoTranslate: false,
    translateDms: false,
    translateBots: false,
    translateOwnMessages: false,
    guildRules: {},
    channelRules: {},
    batch: { ...DEFAULT_BATCH_SETTINGS },
    cache: { ...DEFAULT_CACHE_SETTINGS },
    seenPrivacyNotice: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function sanitizeProvider(raw: unknown): ProviderConfig | null {
  if (!isRecord(raw)) return null;
  const api: ProviderApiType =
    typeof raw.api === "string" && (PROVIDER_API_TYPES as readonly string[]).includes(raw.api)
      ? (raw.api as ProviderApiType)
      : "openai-chat";
  const authHeader: AuthHeaderMode =
    raw.authHeader === "authorization" || raw.authHeader === "x-api-key" ? raw.authHeader : "auto";
  const headers: Record<string, string> = {};
  if (isRecord(raw.headers)) {
    for (const [k, v] of Object.entries(raw.headers)) {
      if (typeof v === "string" && k.trim()) headers[k.trim()] = v;
    }
  }
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : undefined;
  const base = createDefaultProvider(api, { id });
  return {
    ...base,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : base.name,
    baseUrl:
      typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? raw.baseUrl.trim() : base.baseUrl,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : base.model,
    authHeader,
    headers,
    temperature:
      typeof raw.temperature === "number" && Number.isFinite(raw.temperature)
        ? sanitizeNumber(raw.temperature, 0.2, 0, 2)
        : undefined,
    maxTokens:
      typeof raw.maxTokens === "number" && Number.isFinite(raw.maxTokens)
        ? Math.round(sanitizeNumber(raw.maxTokens, 4096, 64, 128_000))
        : 4096,
    timeoutMs: Math.round(sanitizeNumber(raw.timeoutMs, 30_000, 3_000, 180_000)),
    enabled: raw.enabled !== false,
  };
}

function sanitizeCustomPrompt(raw: unknown): CustomPromptConfig | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || !raw.id.trim()) return null;
  return {
    id: raw.id.trim(),
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Custom Prompt",
    systemPrompt: typeof raw.systemPrompt === "string" ? raw.systemPrompt : "",
    userPrompt: typeof raw.userPrompt === "string" ? raw.userPrompt : "{{input}}",
  };
}

function sanitizeRulesMap(raw: unknown): Record<string, TranslationRule> {
  const result: Record<string, TranslationRule> = {};
  if (!isRecord(raw)) return result;
  for (const [id, value] of Object.entries(raw)) {
    const key = id.trim();
    if (!key) continue;
    if (value === "allow" || value === "deny") {
      result[key] = value;
    }
  }
  return result;
}

export function normalizeSettings(saved: unknown): PluginSettings {
  const defaults = createDefaultSettings();
  if (!isRecord(saved)) return defaults;

  const providers = Array.isArray(saved.providers)
    ? saved.providers.map(sanitizeProvider).filter((p): p is ProviderConfig => p !== null)
    : defaults.providers;
  const finalProviders = providers.length > 0 ? providers : defaults.providers;

  const activeProviderId =
    typeof saved.activeProviderId === "string" &&
    finalProviders.some((p) => p.id === saved.activeProviderId)
      ? saved.activeProviderId
      : finalProviders[0]!.id;

  const customPrompts = Array.isArray(saved.customPrompts)
    ? saved.customPrompts
        .map(sanitizeCustomPrompt)
        .filter((p): p is CustomPromptConfig => p !== null)
    : [];

  const savedVersion = typeof saved.version === "number" ? saved.version : 1;
  let displayMode: DisplayMode;
  if (saved.displayMode === "bilingual") {
    displayMode = "bilingual";
  } else if (saved.displayMode === "replace" || saved.displayMode === "translation-only") {
    displayMode = "replace";
  } else if (saved.displayMode === "replace-hover") {
    // Migrate v1 default ("replace-hover") to v2 default ("replace", right-click toggle).
    displayMode = savedVersion >= 2 ? "replace-hover" : "replace";
  } else {
    displayMode = defaults.displayMode;
  }

  const batchRaw = isRecord(saved.batch) ? saved.batch : {};
  const batch: BatchSettings = {
    enabled: batchRaw.enabled !== false,
    format: batchRaw.format === "separator" ? "separator" : "numbered",
    maxItemsPerBatch: Math.round(
      sanitizeNumber(batchRaw.maxItemsPerBatch, DEFAULT_BATCH_SETTINGS.maxItemsPerBatch, 1, 50),
    ),
    maxCharactersPerBatch: Math.round(
      sanitizeNumber(
        batchRaw.maxCharactersPerBatch,
        DEFAULT_BATCH_SETTINGS.maxCharactersPerBatch,
        200,
        50_000,
      ),
    ),
    batchDelayMs: Math.round(
      sanitizeNumber(batchRaw.batchDelayMs, DEFAULT_BATCH_SETTINGS.batchDelayMs, 10, 5000),
    ),
    maxRetries: Math.round(
      sanitizeNumber(batchRaw.maxRetries, DEFAULT_BATCH_SETTINGS.maxRetries, 0, 5),
    ),
    concurrency: Math.round(
      sanitizeNumber(batchRaw.concurrency, DEFAULT_BATCH_SETTINGS.concurrency, 1, 10),
    ),
  };

  const cacheRaw = isRecord(saved.cache) ? saved.cache : {};
  const cache: CacheSettings = {
    enabled: cacheRaw.enabled !== false,
    maxMemoryEntries: Math.round(
      sanitizeNumber(
        cacheRaw.maxMemoryEntries,
        DEFAULT_CACHE_SETTINGS.maxMemoryEntries,
        50,
        20_000,
      ),
    ),
    maxPersistentEntries: Math.round(
      sanitizeNumber(
        cacheRaw.maxPersistentEntries,
        DEFAULT_CACHE_SETTINGS.maxPersistentEntries,
        100,
        100_000,
      ),
    ),
    ttlHours: sanitizeNumber(cacheRaw.ttlHours, DEFAULT_CACHE_SETTINGS.ttlHours, 0, 24 * 365),
  };

  const guildRules = sanitizeRulesMap(saved.guildRules);
  const channelRules = sanitizeRulesMap(saved.channelRules);

  // Migrate legacy v1/v2 disabledGuildIds into explicit deny guild rules.
  if (Array.isArray(saved.disabledGuildIds)) {
    for (const id of saved.disabledGuildIds) {
      if (typeof id === "string" && id.trim() && !(id in guildRules)) {
        guildRules[id.trim()] = "deny";
      }
    }
  }

  const defaultAutoTranslate =
    savedVersion >= 3 ? Boolean(saved.defaultAutoTranslate) : defaults.defaultAutoTranslate;

  return {
    version: 3,
    activeProviderId,
    providers: finalProviders,
    activePromptId:
      typeof saved.activePromptId === "string" && saved.activePromptId.trim()
        ? saved.activePromptId.trim()
        : defaults.activePromptId,
    customPrompts,
    targetLanguage:
      typeof saved.targetLanguage === "string" && saved.targetLanguage.trim()
        ? saved.targetLanguage.trim()
        : defaults.targetLanguage,
    inputTranslateEnabled: saved.inputTranslateEnabled !== false,
    inputTargetLanguage:
      typeof saved.inputTargetLanguage === "string" && saved.inputTargetLanguage.trim()
        ? saved.inputTargetLanguage.trim()
        : defaults.inputTargetLanguage,
    displayMode,
    defaultAutoTranslate,
    translateDms: Boolean(saved.translateDms),
    translateBots: Boolean(saved.translateBots),
    translateOwnMessages: Boolean(saved.translateOwnMessages),
    guildRules,
    channelRules,
    batch,
    cache,
    seenPrivacyNotice: Boolean(saved.seenPrivacyNotice),
  };
}
