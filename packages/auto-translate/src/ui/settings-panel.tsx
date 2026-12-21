import type * as React from "react";
import type { TranslationCacheStats } from "../cache/translation-cache.ts";
import { PROMPT_VARIABLES } from "../prompts/defaults.ts";
import { listAllPrompts } from "../prompts/template.ts";
import { fetchProviderModels, testProviderConnection } from "../providers/client.ts";
import type { DiscordGuild } from "../types/bd-api.d.ts";
import type {
  AuthHeaderMode,
  BatchFormatType,
  CustomPromptConfig,
  DisplayMode,
  PluginSettings,
  ProviderApiType,
  ProviderConfig,
} from "../types/config.ts";
import {
  createDefaultProvider,
  DEFAULT_BASE_URLS,
  DEFAULT_MODELS,
  INPUT_TARGET_LANGUAGES,
  TARGET_LANGUAGES,
} from "../types/config.ts";
import { isGuildAutoTranslateEnabled, setGuildRule } from "../utils/rules.ts";

export interface SettingsPanelHost {
  getSettings(): PluginSettings;
  updateSettings(updater: (prev: PluginSettings) => PluginSettings): void;
  getGuildList(): DiscordGuild[];
  getGuildIconComponent(): React.ComponentType<{
    guildId: string;
    guildName: string;
    guildIcon?: string | null;
    iconSize?: number;
    className?: string;
  }> | null;
  getCacheStats(): TranslationCacheStats;
  getPersistentCacheCount(): Promise<number>;
  clearLocalCache(): Promise<void>;
  translateBatchPreview(
    segments: string[],
  ): Promise<Array<{ translated: string; noTranslation: boolean; fromCache: boolean }>>;
  onPanelClosed(): void;
}

type SettingsTab = "general" | "providers" | "prompts" | "batch-cache";

const API_LABELS: Record<ProviderApiType, string> = {
  "openai-chat": "OpenAI Chat Completions (/v1/chat/completions)",
  "openai-responses": "OpenAI Responses API (/v1/responses)",
  anthropic: "Anthropic Messages API (/v1/messages)",
};

const API_SHORT_LABELS: Record<ProviderApiType, string> = {
  "openai-chat": "OpenAI Chat",
  "openai-responses": "OpenAI Responses",
  anthropic: "Anthropic",
};

function formatHeadersText(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function parseHeadersText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

function isKnownDefaultBaseUrl(url: string): boolean {
  return Object.values(DEFAULT_BASE_URLS).includes(url.trim());
}

function isKnownDefaultModel(model: string): boolean {
  return Object.values(DEFAULT_MODELS).includes(model.trim());
}

function Dropdown({
  value,
  options,
  onChange,
}: {
  value: string;
  options: readonly { label: string; value: string }[];
  onChange: (value: string) => void;
}): React.ReactElement {
  const DropdownInput = BdApi?.Components?.DropdownInput;
  if (DropdownInput) {
    return <DropdownInput value={value} options={options} onChange={onChange} />;
  }
  return (
    <select className="lat-select" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

export function SettingsPanel({ host }: { host: SettingsPanelHost }): React.ReactElement {
  const { React } = BdApi;
  const [tab, setTab] = React.useState<SettingsTab>("general");
  const [settings, setSettings] = React.useState<PluginSettings>(() => host.getSettings());
  const [editingProviderId, setEditingProviderId] = React.useState<string | null>(
    () => host.getSettings().activeProviderId,
  );
  const [showApiKey, setShowApiKey] = React.useState(false);
  const [headersDraft, setHeadersDraft] = React.useState<string>("");
  const [testState, setTestState] = React.useState<{
    loading: boolean;
    ok?: boolean;
    message?: string;
  }>({ loading: false });
  const [modelsState, setModelsState] = React.useState<{
    loading: boolean;
    models: string[];
    error?: string;
  }>({ loading: false, models: [] });

  const [serversOpen, setServersOpen] = React.useState(false);
  const [persistentCount, setPersistentCount] = React.useState<number>(0);
  const [cacheStats, setCacheStats] = React.useState<TranslationCacheStats>(() =>
    host.getCacheStats(),
  );

  const [batchInput, setBatchInput] = React.useState(
    "Hello everyone, welcome to the server!\n\nThis plugin supports multi-segment batch translation.\n\nRepeated segments will be served directly from the local cache.",
  );
  const [batchTestState, setBatchTestState] = React.useState<{
    loading: boolean;
    results?: Array<{
      input: string;
      translated: string;
      noTranslation: boolean;
      fromCache: boolean;
    }>;
    error?: string;
  }>({ loading: false });

  const commit = React.useCallback(
    (updater: (prev: PluginSettings) => PluginSettings) => {
      host.updateSettings(updater);
      setSettings(host.getSettings());
    },
    [host],
  );

  React.useEffect(() => {
    return () => {
      host.onPanelClosed();
    };
  }, [host]);

  const editingProvider = React.useMemo(
    () => settings.providers.find((p) => p.id === editingProviderId) ?? null,
    [settings.providers, editingProviderId],
  );

  React.useEffect(() => {
    if (editingProvider) {
      setHeadersDraft(formatHeadersText(editingProvider.headers));
      setTestState({ loading: false });
      setModelsState({ loading: false, models: [] });
    }
  }, [editingProvider?.id]);

  const refreshCacheInfo = React.useCallback(() => {
    setCacheStats(host.getCacheStats());
    void host
      .getPersistentCacheCount()
      .then(setPersistentCount)
      .catch(() => undefined);
  }, [host]);

  React.useEffect(() => {
    if (tab === "batch-cache") {
      refreshCacheInfo();
    }
  }, [tab, refreshCacheInfo]);

  const updateProvider = React.useCallback(
    (providerId: string, patch: Partial<ProviderConfig>) => {
      commit((prev) => ({
        ...prev,
        providers: prev.providers.map((p) => (p.id === providerId ? { ...p, ...patch } : p)),
      }));
    },
    [commit],
  );

  const addProvider = React.useCallback(
    (api: ProviderApiType) => {
      const created = createDefaultProvider(api);
      commit((prev) => ({
        ...prev,
        providers: [...prev.providers, created],
        activeProviderId: prev.activeProviderId || created.id,
      }));
      setEditingProviderId(created.id);
    },
    [commit],
  );

  const duplicateProvider = React.useCallback(
    (source: ProviderConfig) => {
      const copy = createDefaultProvider(source.api, {
        ...source,
        id: undefined,
        name: `${source.name} (Copy)`,
        headers: { ...source.headers },
      });
      commit((prev) => ({
        ...prev,
        providers: [...prev.providers, copy],
      }));
      setEditingProviderId(copy.id);
    },
    [commit],
  );

  const deleteProvider = React.useCallback(
    (providerId: string) => {
      commit((prev) => {
        if (prev.providers.length <= 1) return prev;
        const remaining = prev.providers.filter((p) => p.id !== providerId);
        const nextActive =
          prev.activeProviderId === providerId ? remaining[0]!.id : prev.activeProviderId;
        return {
          ...prev,
          providers: remaining,
          activeProviderId: nextActive,
        };
      });
      if (editingProviderId === providerId) {
        const next = host.getSettings().providers[0];
        setEditingProviderId(next?.id ?? null);
      }
    },
    [commit, editingProviderId, host],
  );

  const runConnectionTest = React.useCallback(async (provider: ProviderConfig) => {
    setTestState({ loading: true });
    try {
      const res = await testProviderConnection(provider);
      setTestState({
        loading: false,
        ok: true,
        message: `OK (${res.latencyMs}ms): "${res.reply}"`,
      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setTestState({ loading: false, ok: false, message });
    }
  }, []);

  const runFetchModels = React.useCallback(async (provider: ProviderConfig) => {
    setModelsState({ loading: true, models: [] });
    try {
      const models = await fetchProviderModels(provider);
      setModelsState({
        loading: false,
        models,
        error: models.length === 0 ? "Endpoint returned an empty model list." : undefined,
      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setModelsState({ loading: false, models: [], error: message });
    }
  }, []);

  const allPrompts = React.useMemo(
    () => listAllPrompts(settings.customPrompts),
    [settings.customPrompts],
  );
  const selectedPrompt = allPrompts.find((p) => p.id === settings.activePromptId) ?? allPrompts[0]!;

  const createCustomPrompt = React.useCallback(
    (seed?: { name: string; systemPrompt: string; userPrompt: string }) => {
      const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const entry: CustomPromptConfig = {
        id,
        name: seed?.name ?? `Custom Prompt ${settings.customPrompts.length + 1}`,
        systemPrompt: seed?.systemPrompt ?? selectedPrompt.systemPrompt,
        userPrompt: seed?.userPrompt ?? selectedPrompt.userPrompt,
      };
      commit((prev) => ({
        ...prev,
        customPrompts: [...prev.customPrompts, entry],
        activePromptId: id,
      }));
    },
    [commit, selectedPrompt, settings.customPrompts.length],
  );

  const updateCustomPrompt = React.useCallback(
    (id: string, patch: Partial<CustomPromptConfig>) => {
      commit((prev) => ({
        ...prev,
        customPrompts: prev.customPrompts.map((p) => (p.id === id ? { ...p, ...patch } : p)),
      }));
    },
    [commit],
  );

  const deleteCustomPrompt = React.useCallback(
    (id: string) => {
      commit((prev) => ({
        ...prev,
        customPrompts: prev.customPrompts.filter((p) => p.id !== id),
        activePromptId: prev.activePromptId === id ? "default" : prev.activePromptId,
      }));
    },
    [commit],
  );

  const runBatchPreview = React.useCallback(async () => {
    const segments = batchInput
      .split(/\r?\n[ \t]*\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) {
      setBatchTestState({ loading: false, error: "Enter at least one paragraph to translate." });
      return;
    }
    setBatchTestState({ loading: true });
    try {
      const results = await host.translateBatchPreview(segments);
      setBatchTestState({
        loading: false,
        results: segments.map((input, idx) => ({
          input,
          translated: results[idx]?.translated ?? "",
          noTranslation: results[idx]?.noTranslation ?? false,
          fromCache: results[idx]?.fromCache ?? false,
        })),
      });
      refreshCacheInfo();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setBatchTestState({ loading: false, error: message });
    }
  }, [batchInput, host, refreshCacheInfo]);

  const GuildIcon = host.getGuildIconComponent();
  const guilds = host.getGuildList();
  const enabledGuildCount = guilds.filter((g) =>
    isGuildAutoTranslateEnabled(g.id, settings),
  ).length;
  const channelOverrideCount = Object.keys(settings.channelRules).length;

  return (
    <div className="lat-panel">
      <div className="lat-tabs">
        {(
          [
            ["general", "General"],
            ["providers", `Providers (${settings.providers.length})`],
            ["prompts", "Prompts"],
            ["batch-cache", "Batch & Cache"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="lat-tab"
            data-active={tab === id ? "true" : "false"}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "general" && (
        <div className="lat-card">
          <div className="lat-section-title">Translation Behavior</div>

          <div className="lat-grid-2">
            <div className="lat-field">
              <label className="lat-label">Target Language</label>
              <Dropdown
                value={settings.targetLanguage}
                options={TARGET_LANGUAGES.map((lang) => ({
                  label: lang.label,
                  value: lang.code,
                }))}
                onChange={(value) => commit((prev) => ({ ...prev, targetLanguage: value }))}
              />
            </div>

            <div className="lat-field">
              <label className="lat-label">Display Mode</label>
              <Dropdown
                value={settings.displayMode}
                options={[
                  { label: "Replace (Right-Click to Show Original)", value: "replace" },
                  { label: "Bilingual (Original + Translation Below)", value: "bilingual" },
                  { label: "Replace (Hover to Show Original)", value: "replace-hover" },
                ]}
                onChange={(value) =>
                  commit((prev) => ({
                    ...prev,
                    displayMode: value as DisplayMode,
                  }))
                }
              />
            </div>
          </div>

          <BdApi.Components.SettingItem
            name="Auto-Translate Servers by Default"
            note="Off by default. Right-click any server, channel, or thread to enable/disable auto-translation; right-clicking a message to translate manually is always allowed."
            inline
          >
            <BdApi.Components.SwitchInput
              value={settings.defaultAutoTranslate}
              onChange={(v) => commit((prev) => ({ ...prev, defaultAutoTranslate: v }))}
            />
          </BdApi.Components.SettingItem>

          <BdApi.Components.SettingItem name="Translate Direct Messages (DMs)" inline>
            <BdApi.Components.SwitchInput
              value={settings.translateDms}
              onChange={(v) => commit((prev) => ({ ...prev, translateDms: v }))}
            />
          </BdApi.Components.SettingItem>

          <BdApi.Components.SettingItem name="Translate Bot Messages" inline>
            <BdApi.Components.SwitchInput
              value={settings.translateBots}
              onChange={(v) => commit((prev) => ({ ...prev, translateBots: v }))}
            />
          </BdApi.Components.SettingItem>

          <BdApi.Components.SettingItem name="Translate My Own Messages" inline>
            <BdApi.Components.SwitchInput
              value={settings.translateOwnMessages}
              onChange={(v) => commit((prev) => ({ ...prev, translateOwnMessages: v }))}
            />
          </BdApi.Components.SettingItem>

          <div className="lat-card" style={{ marginTop: 4 }}>
            <div className="lat-section-title">Input Box Translation (Triple Space)</div>
            <BdApi.Components.SettingItem
              name="Translate Input on Triple Space"
              note="Quickly press Space 3 times in Discord's chat input box to translate your draft in-place before sending."
              inline
            >
              <BdApi.Components.SwitchInput
                value={settings.inputTranslateEnabled}
                onChange={(v) => commit((prev) => ({ ...prev, inputTranslateEnabled: v }))}
              />
            </BdApi.Components.SettingItem>

            <div className="lat-field">
              <label className="lat-label">Input Target Language</label>
              <Dropdown
                value={settings.inputTargetLanguage}
                options={INPUT_TARGET_LANGUAGES.map((lang) => ({
                  label: lang.label,
                  value: lang.code,
                }))}
                onChange={(value) => commit((prev) => ({ ...prev, inputTargetLanguage: value }))}
              />
            </div>
          </div>

          <div className="lat-card" style={{ marginTop: 4 }}>
            <div
              className="lat-card-head"
              style={{ cursor: "pointer" }}
              onClick={() => setServersOpen((open) => !open)}
            >
              <span className="lat-section-title">
                Server Auto-Translate ({enabledGuildCount}/{guilds.length} Enabled
                {channelOverrideCount > 0
                  ? ` · ${channelOverrideCount} Channel/Thread Overrides`
                  : ""}
                )
              </span>
              <span className="lat-hint">{serversOpen ? "▼ Hide" : "▶ Expand"}</span>
            </div>
            {serversOpen && (
              <>
                {channelOverrideCount > 0 && (
                  <div className="lat-row" style={{ justifyContent: "space-between" }}>
                    <span className="lat-hint">
                      Channel &amp; thread rules always take priority over server rules.
                    </span>
                    <button
                      type="button"
                      className="lat-btn"
                      onClick={() => commit((prev) => ({ ...prev, channelRules: {} }))}
                    >
                      Clear Channel/Thread Overrides ({channelOverrideCount})
                    </button>
                  </div>
                )}
                <div className="lat-srv-list">
                  {guilds.map((guild) => {
                    const enabled = isGuildAutoTranslateEnabled(guild.id, settings);
                    return (
                      <div key={guild.id} className="lat-srv">
                        {GuildIcon && (
                          <GuildIcon
                            guildId={guild.id}
                            guildName={guild.name}
                            guildIcon={guild.icon}
                            iconSize={28}
                          />
                        )}
                        <span className="lat-srv-name">{guild.name}</span>
                        <BdApi.Components.SwitchInput
                          value={enabled}
                          onChange={(nextEnabled) =>
                            commit((prev) => ({
                              ...prev,
                              guildRules: setGuildRule(
                                prev.guildRules,
                                guild.id,
                                nextEnabled ? "allow" : "deny",
                              ),
                            }))
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === "providers" && (
        <>
          <div className="lat-card">
            <div className="lat-card-head">
              <span className="lat-section-title">Configured LLM Providers</span>
              <div className="lat-row">
                <button
                  type="button"
                  className="lat-btn lat-btn-primary"
                  onClick={() => addProvider("openai-chat")}
                >
                  + OpenAI Chat
                </button>
                <button
                  type="button"
                  className="lat-btn"
                  onClick={() => addProvider("openai-responses")}
                >
                  + OpenAI Responses
                </button>
                <button type="button" className="lat-btn" onClick={() => addProvider("anthropic")}>
                  + Anthropic
                </button>
              </div>
            </div>

            {settings.providers.map((provider) => {
              const isActive = provider.id === settings.activeProviderId;
              const isEditing = provider.id === editingProviderId;
              return (
                <div
                  key={provider.id}
                  className="lat-provider-item"
                  data-active={isActive ? "true" : "false"}
                >
                  <div className="lat-provider-meta">
                    <div className="lat-provider-name">
                      <span>{provider.name}</span>
                      <span className="lat-pill-tag">{API_SHORT_LABELS[provider.api]}</span>
                      {isActive && <span className="lat-pill-tag lat-pill-active">Active</span>}
                      {!provider.enabled && <span className="lat-pill-tag">Disabled</span>}
                    </div>
                    <div className="lat-provider-sub">
                      {provider.model} · {provider.baseUrl}
                    </div>
                  </div>
                  <div className="lat-row">
                    {!isActive && (
                      <button
                        type="button"
                        className="lat-btn"
                        disabled={!provider.enabled}
                        onClick={() =>
                          commit((prev) => ({ ...prev, activeProviderId: provider.id }))
                        }
                      >
                        Use
                      </button>
                    )}
                    <button
                      type="button"
                      className="lat-btn"
                      onClick={() => setEditingProviderId(isEditing ? null : provider.id)}
                    >
                      {isEditing ? "Close" : "Edit"}
                    </button>
                    <button
                      type="button"
                      className="lat-btn"
                      onClick={() => duplicateProvider(provider)}
                    >
                      Duplicate
                    </button>
                    <button
                      type="button"
                      className="lat-btn lat-btn-danger"
                      disabled={settings.providers.length <= 1}
                      onClick={() => deleteProvider(provider.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {editingProvider && (
            <div className="lat-card">
              <div className="lat-card-head">
                <span className="lat-section-title">Edit Provider: {editingProvider.name}</span>
                <div className="lat-row">
                  <span className="lat-hint">Enabled</span>
                  <BdApi.Components.SwitchInput
                    value={editingProvider.enabled}
                    onChange={(v) => updateProvider(editingProvider.id, { enabled: v })}
                  />
                </div>
              </div>

              <div className="lat-grid-2">
                <div className="lat-field">
                  <label className="lat-label">Display Name</label>
                  <input
                    className="lat-input"
                    value={editingProvider.name}
                    onChange={(e) => updateProvider(editingProvider.id, { name: e.target.value })}
                  />
                </div>
                <div className="lat-field">
                  <label className="lat-label">API Protocol</label>
                  <Dropdown
                    value={editingProvider.api}
                    options={(Object.keys(API_LABELS) as ProviderApiType[]).map((apiKey) => ({
                      label: API_LABELS[apiKey],
                      value: apiKey,
                    }))}
                    onChange={(value) => {
                      const nextApi = value as ProviderApiType;
                      const patch: Partial<ProviderConfig> = { api: nextApi };
                      if (isKnownDefaultBaseUrl(editingProvider.baseUrl)) {
                        patch.baseUrl = DEFAULT_BASE_URLS[nextApi];
                      }
                      if (isKnownDefaultModel(editingProvider.model)) {
                        patch.model = DEFAULT_MODELS[nextApi];
                      }
                      updateProvider(editingProvider.id, patch);
                    }}
                  />
                </div>
              </div>

              <div className="lat-field">
                <label className="lat-label">Base URL</label>
                <input
                  className="lat-input"
                  placeholder={DEFAULT_BASE_URLS[editingProvider.api]}
                  value={editingProvider.baseUrl}
                  onChange={(e) => updateProvider(editingProvider.id, { baseUrl: e.target.value })}
                />
                <span className="lat-hint">
                  Auto-appends /v1/chat/completions, /v1/responses, or /v1/messages unless a full
                  endpoint path is given.
                </span>
              </div>

              <div className="lat-grid-2">
                <div className="lat-field">
                  <label className="lat-label">API Key</label>
                  <div className="lat-row" style={{ flexWrap: "nowrap" }}>
                    <input
                      className="lat-input"
                      type={showApiKey ? "text" : "password"}
                      placeholder="sk-..."
                      value={editingProvider.apiKey}
                      onChange={(e) =>
                        updateProvider(editingProvider.id, { apiKey: e.target.value })
                      }
                    />
                    <button
                      type="button"
                      className="lat-btn"
                      onClick={() => setShowApiKey((s) => !s)}
                    >
                      {showApiKey ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>

                <div className="lat-field">
                  <label className="lat-label">Auth Header</label>
                  <Dropdown
                    value={editingProvider.authHeader}
                    options={[
                      {
                        label: "Auto (Bearer for OpenAI, x-api-key for Anthropic)",
                        value: "auto",
                      },
                      { label: "Authorization: Bearer", value: "authorization" },
                      { label: "x-api-key", value: "x-api-key" },
                    ]}
                    onChange={(value) =>
                      updateProvider(editingProvider.id, {
                        authHeader: value as AuthHeaderMode,
                      })
                    }
                  />
                </div>
              </div>

              <div className="lat-field">
                <label className="lat-label">Model ID</label>
                <div className="lat-row" style={{ flexWrap: "nowrap" }}>
                  <input
                    className="lat-input"
                    placeholder={DEFAULT_MODELS[editingProvider.api]}
                    value={editingProvider.model}
                    onChange={(e) => updateProvider(editingProvider.id, { model: e.target.value })}
                  />
                  <button
                    type="button"
                    className="lat-btn"
                    disabled={modelsState.loading}
                    onClick={() => void runFetchModels(editingProvider)}
                  >
                    {modelsState.loading ? "Fetching..." : "Fetch Models"}
                  </button>
                </div>
                {modelsState.models.length > 0 && (
                  <Dropdown
                    key={modelsState.models.join(",")}
                    value={editingProvider.model}
                    options={[
                      { label: "-- Select a discovered model --", value: "" },
                      ...modelsState.models.map((m) => ({ label: m, value: m })),
                    ]}
                    onChange={(value) => {
                      if (value) updateProvider(editingProvider.id, { model: value });
                    }}
                  />
                )}
                {modelsState.error && <span className="lat-status-err">{modelsState.error}</span>}
              </div>

              <div className="lat-grid-3">
                <div className="lat-field">
                  <label className="lat-label">Temperature (0–2)</label>
                  <input
                    className="lat-input"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={editingProvider.temperature ?? 0.2}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      updateProvider(editingProvider.id, {
                        temperature: Number.isFinite(num) ? num : undefined,
                      });
                    }}
                  />
                </div>
                <div className="lat-field">
                  <label className="lat-label">Max Tokens</label>
                  <input
                    className="lat-input"
                    type="number"
                    min={64}
                    max={128000}
                    step={64}
                    value={editingProvider.maxTokens ?? 4096}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      updateProvider(editingProvider.id, {
                        maxTokens: Number.isFinite(num) && num > 0 ? Math.round(num) : 4096,
                      });
                    }}
                  />
                </div>
                <div className="lat-field">
                  <label className="lat-label">Timeout (ms)</label>
                  <input
                    className="lat-input"
                    type="number"
                    min={3000}
                    max={180000}
                    step={1000}
                    value={editingProvider.timeoutMs}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      updateProvider(editingProvider.id, {
                        timeoutMs: Number.isFinite(num) && num >= 3000 ? Math.round(num) : 30000,
                      });
                    }}
                  />
                </div>
              </div>

              <div className="lat-field">
                <label className="lat-label">Custom Headers (Key: Value per line)</label>
                <textarea
                  className="lat-textarea"
                  style={{ minHeight: 60 }}
                  placeholder={"HTTP-Referer: https://discord.com\nX-Title: BetterDiscord"}
                  value={headersDraft}
                  onChange={(e) => {
                    setHeadersDraft(e.target.value);
                    updateProvider(editingProvider.id, {
                      headers: parseHeadersText(e.target.value),
                    });
                  }}
                />
              </div>

              <div className="lat-row">
                <button
                  type="button"
                  className="lat-btn lat-btn-primary"
                  disabled={testState.loading}
                  onClick={() => void runConnectionTest(editingProvider)}
                >
                  {testState.loading ? "Testing..." : "Test Connection"}
                </button>
                {testState.message && (
                  <span className={testState.ok ? "lat-status-ok" : "lat-status-err"}>
                    {testState.message}
                  </span>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {tab === "prompts" && (
        <div className="lat-card">
          <div className="lat-card-head">
            <span className="lat-section-title">Translation Prompts</span>
            <div className="lat-row">
              <button
                type="button"
                className="lat-btn lat-btn-primary"
                onClick={() => createCustomPrompt()}
              >
                + New Custom Prompt
              </button>
              <button
                type="button"
                className="lat-btn"
                onClick={() =>
                  createCustomPrompt({
                    name: `${selectedPrompt.name} (Custom)`,
                    systemPrompt: selectedPrompt.systemPrompt,
                    userPrompt: selectedPrompt.userPrompt,
                  })
                }
              >
                Clone Current
              </button>
              {!selectedPrompt.builtIn && (
                <button
                  type="button"
                  className="lat-btn lat-btn-danger"
                  onClick={() => deleteCustomPrompt(selectedPrompt.id)}
                >
                  Delete
                </button>
              )}
            </div>
          </div>

          <div className="lat-field">
            <label className="lat-label">Active Prompt</label>
            <Dropdown
              key={allPrompts.map((p) => `${p.id}:${p.name}`).join(",")}
              value={selectedPrompt.id}
              options={allPrompts.map((p) => ({
                label: `${p.name}${p.builtIn ? " (Built-in)" : ""}`,
                value: p.id,
              }))}
              onChange={(value) => commit((prev) => ({ ...prev, activePromptId: value }))}
            />
          </div>

          {!selectedPrompt.builtIn && (
            <div className="lat-field">
              <label className="lat-label">Prompt Name</label>
              <input
                className="lat-input"
                value={selectedPrompt.name}
                onChange={(e) => updateCustomPrompt(selectedPrompt.id, { name: e.target.value })}
              />
            </div>
          )}

          <div className="lat-field">
            <label className="lat-label">
              Available Variables (click to insert into User Prompt)
            </label>
            <div className="lat-row">
              {PROMPT_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  className="lat-chip"
                  title={v.description}
                  disabled={selectedPrompt.builtIn}
                  onClick={() =>
                    updateCustomPrompt(selectedPrompt.id, {
                      userPrompt: `${selectedPrompt.userPrompt}${selectedPrompt.userPrompt.endsWith("\n") ? "" : " "}${v.token}`,
                    })
                  }
                >
                  {v.token}
                </button>
              ))}
            </div>
          </div>

          <div className="lat-field">
            <label className="lat-label">
              System Prompt{" "}
              {selectedPrompt.builtIn ? "(Read-only — click Clone Current to edit)" : ""}
            </label>
            <textarea
              className="lat-textarea"
              style={{ minHeight: 140 }}
              readOnly={selectedPrompt.builtIn}
              value={selectedPrompt.systemPrompt}
              onChange={(e) =>
                updateCustomPrompt(selectedPrompt.id, { systemPrompt: e.target.value })
              }
            />
          </div>

          <div className="lat-field">
            <label className="lat-label">User Prompt</label>
            <textarea
              className="lat-textarea"
              style={{ minHeight: 88 }}
              readOnly={selectedPrompt.builtIn}
              value={selectedPrompt.userPrompt}
              onChange={(e) =>
                updateCustomPrompt(selectedPrompt.id, { userPrompt: e.target.value })
              }
            />
            <span className="lat-hint">
              Batch separator rules and already-in-target-language detection are automatically
              appended to the system prompt when needed. Changing a prompt automatically rotates
              cache keys.
            </span>
          </div>
        </div>
      )}

      {tab === "batch-cache" && (
        <>
          <div className="lat-card">
            <div className="lat-section-title">Multi-Segment Batch Translation</div>
            <BdApi.Components.SettingItem
              name="Enable Multi-Segment Batching"
              note="Combine multiple visible messages or paragraphs into a single LLM request."
              inline
            >
              <BdApi.Components.SwitchInput
                value={settings.batch.enabled}
                onChange={(v) =>
                  commit((prev) => ({ ...prev, batch: { ...prev.batch, enabled: v } }))
                }
              />
            </BdApi.Components.SettingItem>

            <div className="lat-grid-3">
              <div className="lat-field">
                <label className="lat-label">Batch Format</label>
                <Dropdown
                  value={settings.batch.format}
                  options={[
                    { label: "Numbered ([1], [2], ...)", value: "numbered" },
                    { label: "Separator (%%)", value: "separator" },
                  ]}
                  onChange={(value) =>
                    commit((prev) => ({
                      ...prev,
                      batch: { ...prev.batch, format: value as BatchFormatType },
                    }))
                  }
                />
              </div>
              <div className="lat-field">
                <label className="lat-label">Max Segments / Batch</label>
                <input
                  className="lat-input"
                  type="number"
                  min={1}
                  max={50}
                  value={settings.batch.maxItemsPerBatch}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      batch: {
                        ...prev.batch,
                        maxItemsPerBatch: Math.max(1, Math.min(50, Number(e.target.value) || 1)),
                      },
                    }))
                  }
                />
              </div>
              <div className="lat-field">
                <label className="lat-label">Max Chars / Batch</label>
                <input
                  className="lat-input"
                  type="number"
                  min={200}
                  max={50000}
                  step={200}
                  value={settings.batch.maxCharactersPerBatch}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      batch: {
                        ...prev.batch,
                        maxCharactersPerBatch: Math.max(
                          200,
                          Math.min(50000, Number(e.target.value) || 3000),
                        ),
                      },
                    }))
                  }
                />
              </div>
            </div>

            <div className="lat-grid-3">
              <div className="lat-field">
                <label className="lat-label">Batch Window (ms)</label>
                <input
                  className="lat-input"
                  type="number"
                  min={10}
                  max={5000}
                  step={20}
                  value={settings.batch.batchDelayMs}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      batch: {
                        ...prev.batch,
                        batchDelayMs: Math.max(10, Math.min(5000, Number(e.target.value) || 120)),
                      },
                    }))
                  }
                />
              </div>
              <div className="lat-field">
                <label className="lat-label">Mismatch Retries</label>
                <input
                  className="lat-input"
                  type="number"
                  min={0}
                  max={5}
                  value={settings.batch.maxRetries}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      batch: {
                        ...prev.batch,
                        maxRetries: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                      },
                    }))
                  }
                />
              </div>
              <div className="lat-field">
                <label className="lat-label">Concurrency</label>
                <input
                  className="lat-input"
                  type="number"
                  min={1}
                  max={10}
                  value={settings.batch.concurrency}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      batch: {
                        ...prev.batch,
                        concurrency: Math.max(1, Math.min(10, Number(e.target.value) || 1)),
                      },
                    }))
                  }
                />
              </div>
            </div>
          </div>

          <div className="lat-card">
            <div className="lat-card-head">
              <span className="lat-section-title">Local Translation Cache</span>
              <button
                type="button"
                className="lat-btn lat-btn-danger"
                onClick={() => {
                  void host.clearLocalCache().then(() => {
                    refreshCacheInfo();
                    BdApi.UI.showToast("Local translation cache cleared.", { type: "success" });
                  });
                }}
              >
                Clear Local Cache
              </button>
            </div>

            <BdApi.Components.SettingItem
              name="Enable Local Cache"
              note="Persist translations locally (IndexedDB + in-memory LRU) to avoid duplicate LLM API calls."
              inline
            >
              <BdApi.Components.SwitchInput
                value={settings.cache.enabled}
                onChange={(v) =>
                  commit((prev) => ({ ...prev, cache: { ...prev.cache, enabled: v } }))
                }
              />
            </BdApi.Components.SettingItem>

            <div className="lat-stats">
              <div className="lat-stat">
                <span className="lat-stat-val">{cacheStats.memoryEntries}</span>
                <span className="lat-stat-lbl">Memory LRU</span>
              </div>
              <div className="lat-stat">
                <span className="lat-stat-val">{persistentCount}</span>
                <span className="lat-stat-lbl">Persisted</span>
              </div>
              <div className="lat-stat">
                <span className="lat-stat-val">{cacheStats.hits}</span>
                <span className="lat-stat-lbl">Session Hits</span>
              </div>
              <div className="lat-stat">
                <span className="lat-stat-val">{cacheStats.misses}</span>
                <span className="lat-stat-lbl">Session Misses</span>
              </div>
            </div>

            <div className="lat-grid-3">
              <div className="lat-field">
                <label className="lat-label">Memory Cap</label>
                <input
                  className="lat-input"
                  type="number"
                  min={50}
                  max={20000}
                  step={100}
                  value={settings.cache.maxMemoryEntries}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      cache: {
                        ...prev.cache,
                        maxMemoryEntries: Math.max(
                          50,
                          Math.min(20000, Number(e.target.value) || 1000),
                        ),
                      },
                    }))
                  }
                />
              </div>
              <div className="lat-field">
                <label className="lat-label">Persistent Cap</label>
                <input
                  className="lat-input"
                  type="number"
                  min={100}
                  max={100000}
                  step={500}
                  value={settings.cache.maxPersistentEntries}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      cache: {
                        ...prev.cache,
                        maxPersistentEntries: Math.max(
                          100,
                          Math.min(100000, Number(e.target.value) || 5000),
                        ),
                      },
                    }))
                  }
                />
              </div>
              <div className="lat-field">
                <label className="lat-label">TTL (Hours, 0 = Never)</label>
                <input
                  className="lat-input"
                  type="number"
                  min={0}
                  max={8760}
                  step={24}
                  value={settings.cache.ttlHours}
                  onChange={(e) =>
                    commit((prev) => ({
                      ...prev,
                      cache: {
                        ...prev.cache,
                        ttlHours: Math.max(0, Math.min(8760, Number(e.target.value) || 0)),
                      },
                    }))
                  }
                />
              </div>
            </div>
          </div>

          <div className="lat-card">
            <div className="lat-section-title">Multi-Segment Batch Scratchpad</div>
            <span className="lat-hint">
              Separate paragraphs with a blank line to translate multiple segments in one batched
              request and inspect cache hits.
            </span>
            <textarea
              className="lat-textarea"
              value={batchInput}
              onChange={(e) => setBatchInput(e.target.value)}
            />
            <div className="lat-row">
              <button
                type="button"
                className="lat-btn lat-btn-primary"
                disabled={batchTestState.loading}
                onClick={() => void runBatchPreview()}
              >
                {batchTestState.loading ? "Translating..." : "Translate All Segments"}
              </button>
              {batchTestState.error && (
                <span className="lat-status-err">{batchTestState.error}</span>
              )}
            </div>
            {batchTestState.results && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {batchTestState.results.map((item, idx) => (
                  <div key={idx} className="lat-provider-item">
                    <div className="lat-provider-meta">
                      <div className="lat-provider-sub">
                        #{idx + 1}: {item.input}
                      </div>
                      <div style={{ fontSize: 13 }}>
                        {item.noTranslation ? "(Already in target language)" : item.translated}
                      </div>
                    </div>
                    <span className="lat-pill-tag">{item.fromCache ? "Cache" : "LLM"}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
