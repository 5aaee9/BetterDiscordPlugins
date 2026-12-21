import type * as React from "react";
import {
  BdDataCacheBackend,
  IndexedDbCacheBackend,
  TwoTierTranslationCache,
} from "./cache/translation-cache.ts";
import { formatReplyContextLine } from "./prompts/defaults.ts";
import type { PromptRenderContext } from "./prompts/template.ts";
import { BatchQueueCancelledError } from "./queue/batch-queue.ts";
import { TranslationService } from "./translator.ts";
import type {
  BdContextMenuItem,
  DiscordChannel,
  DiscordGuild,
  DiscordMessage,
  DiscordParser,
  PluginMeta,
} from "./types/bd-api.d.ts";
import type { DisplayMode, PluginSettings } from "./types/config.ts";
import { normalizeSettings } from "./types/config.ts";
import { SettingsPanel } from "./ui/settings-panel.tsx";
import type { SettingsPanelHost } from "./ui/settings-panel.tsx";
import { PLUGIN_CSS } from "./ui/styles.ts";
import type { RenderedTranslationEntry, TranslatedMessageHost } from "./ui/translated-message.tsx";
import { TranslatedMessage } from "./ui/translated-message.tsx";
import type { RenderedPollEntry, TranslatedPollHost } from "./ui/translated-poll.tsx";
import { TranslatedPoll } from "./ui/translated-poll.tsx";
import {
  buildContextMenuGroup,
  insertMessageContextMenuGroup,
  insertScopeContextMenuGroup,
} from "./utils/context-menu.ts";
import type { DiscordComponentDispatch } from "./utils/input-translate.ts";
import {
  clearChatEditorText,
  findChatEditorElement,
  isMainChannelComposer,
  readChatEditorText,
  removeTrailingTriggerSpaces,
  replaceChatEditorText,
  stripTriggerSpaces,
  TripleSpaceDetector,
} from "./utils/input-translate.ts";
import { extractMessageContentParts, isReplyPreviewElement } from "./utils/message-content.ts";
import type { ExtractedPoll } from "./utils/poll.ts";
import { extractPoll, formatPollForReplyContext } from "./utils/poll.ts";
import {
  isChannelAutoTranslateEnabled,
  isGuildAutoTranslateEnabled,
  isThreadChannel,
  setChannelRule,
  setGuildRule,
} from "./utils/rules.ts";
import {
  hasCjkScript,
  isJunkText,
  isTranslatableMessageType,
  isUnwantedMessage,
  stripNonTranslatable,
} from "./utils/text-filter.ts";

const MAX_RENDER_CACHE = 1000;
const MAX_SKIP_CACHE = 1000;
const MAX_FAIL_CACHE = 500;
const LOCAL_HOST_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i;

export function formatTranslationError(caught: unknown): string {
  const raw = caught instanceof Error ? caught.message : String(caught ?? "");
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "Unknown error";
  return collapsed.length > 180 ? `${collapsed.slice(0, 179)}…` : collapsed;
}

export function isCancellationError(caught: unknown): boolean {
  if (caught instanceof BatchQueueCancelledError) return true;
  if (caught instanceof Error) {
    if (caught.name === "AbortError" && !caught.message.toLowerCase().includes("timed out")) {
      return true;
    }
    if (caught.message === "Translation aborted") return true;
  }
  return false;
}

function capMap<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function getSystemLocale(): string {
  return typeof navigator !== "undefined" && navigator.language ? navigator.language : "en";
}

function languageDisplayName(code: string): string {
  const normalized = code.trim();
  const explicit: Record<string, string> = {
    "zh-CN": "Simplified Chinese",
    "zh-Hans": "Simplified Chinese",
    "zh-TW": "Traditional Chinese",
    "zh-Hant": "Traditional Chinese",
  };
  if (explicit[normalized]) return explicit[normalized]!;
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(normalized) ?? normalized;
  } catch {
    return normalized;
  }
}

interface SubRecord {
  v: number;
  cbs: Set<() => void>;
}

interface MessageContentModule {
  type: (props: Record<string, unknown>) => unknown;
  compare?: unknown;
}

interface MessageAccessoriesModule {
  prototype: {
    renderSuppressConfirmModal?: unknown;
    render: (...args: unknown[]) => unknown;
  };
}

interface ObservedTarget {
  msg: DiscordMessage;
  kind: "message" | "poll";
}

type GuildIconComponent = React.ComponentType<{
  guildId: string;
  guildName: string;
  guildIcon?: string | null;
  iconSize?: number;
  className?: string;
}>;

export class LLMAutoTranslate
  implements TranslatedMessageHost, TranslatedPollHost, SettingsPanelHost
{
  private readonly meta: PluginMeta;
  private readonly api: InstanceType<typeof BdApi>;
  private settings: PluginSettings;
  private cache: TwoTierTranslationCache;
  private translator: TranslationService;

  private readonly rendered = new Map<string, RenderedTranslationEntry>();
  private readonly renderedPolls = new Map<string, RenderedPollEntry>();
  private readonly skipped = new Map<
    string,
    { raw: string; stripped: string; channelId: string }
  >();
  private readonly failed = new Map<string, { raw: string; error: string; channelId: string }>();
  private readonly pending = new Set<string>();
  private readonly subs = new Map<string, SubRecord>();
  private readonly showingOriginal = new Set<string>();
  private readonly manuallyTranslated = new Set<string>();

  private active = false;
  private waitController: AbortController | null = null;
  private observer: IntersectionObserver | null = null;
  private observed = new WeakMap<Element, Map<string, ObservedTarget>>();
  private intersectingNodes = new WeakSet<Element>();
  private visibleNodes = new Map<string, Set<Element>>();
  private unpatchContextMenus: Array<() => void> = [];
  private lastErrorToastAt = 0;

  private LocaleStore: typeof BdApi.Webpack.Stores.LocaleStore | null = null;
  private UserStore: typeof BdApi.Webpack.Stores.UserStore | null = null;
  private ChannelStore: typeof BdApi.Webpack.Stores.ChannelStore | null = null;
  private GuildStore: typeof BdApi.Webpack.Stores.GuildStore | null = null;
  private SortedGuildStore: typeof BdApi.Webpack.Stores.SortedGuildStore | null = null;
  private MessageStore: typeof BdApi.Webpack.Stores.MessageStore | null = null;
  private ReferencedMessageStore: typeof BdApi.Webpack.Stores.ReferencedMessageStore | null = null;
  private SelectedChannelStore: typeof BdApi.Webpack.Stores.SelectedChannelStore | null = null;
  private DraftStore: typeof BdApi.Webpack.Stores.DraftStore | null = null;
  private componentDispatch: DiscordComponentDispatch | null = null;
  private readonly tripleSpaceDetector = new TripleSpaceDetector();
  private activeInputTranslation: {
    editorEl: HTMLElement;
    originalText: string;
    isMain: boolean;
    cancelled: boolean;
  } | null = null;
  private activeInputStatusEl: HTMLDivElement | null = null;
  private activeInputContainerEl: HTMLElement | null = null;

  private myId: string | undefined;
  private parser: DiscordParser | null = null;
  private editedClassName = "";
  private guildIconComponent: GuildIconComponent | null = null;
  private modules: {
    MessageContent: MessageContentModule;
    MessageAccessories: MessageAccessoriesModule | null;
    Parser: DiscordParser;
  } | null = null;
  private targetLanguage = { code: "en", name: "English" };

  constructor(meta: PluginMeta) {
    this.meta = meta;
    this.api = new BdApi(meta.name);
    const rawSaved = this.api.Data.load<Record<string, unknown>>("settings");
    this.settings = normalizeSettings(rawSaved);
    if (rawSaved && rawSaved.version !== this.settings.version) {
      this.api.Data.save("settings", this.settings);
    }
    this.cache = this.createCache();
    this.translator = this.createTranslator();
  }

  private createCache(): TwoTierTranslationCache {
    const bdFallback = new BdDataCacheBackend(this.api.Data);
    const primary = typeof indexedDB !== "undefined" ? new IndexedDbCacheBackend() : bdFallback;
    return new TwoTierTranslationCache(
      this.settings.cache,
      primary,
      primary === bdFallback ? null : bdFallback,
    );
  }

  private createTranslator(): TranslationService {
    return new TranslationService({
      getSettings: () => this.settings,
      getTargetLanguage: () => this.targetLanguage,
      cache: this.cache,
      onError: (error, ctx) => {
        if (!this.active) return;
        this.api.Logger.error(`[${ctx}]`, error);
        const now = Date.now();
        if (now - this.lastErrorToastAt > 15_000) {
          this.lastErrorToastAt = now;
          BdApi.UI.showToast(`LLMAutoTranslate: ${error.message}`, { type: "error" });
        }
      },
      onRateLimit: (waitMs) => {
        if (!this.active) return;
        this.api.Logger.warn(
          `Rate limited; pausing translation queue for ${Math.ceil(waitMs / 1000)}s`,
        );
      },
    });
  }

  private readonly onLocaleChange = (): void => {
    if (this.settings.targetLanguage !== "_discord") return;
    const next = this.resolveTargetLanguage();
    if (next.code === this.targetLanguage.code) return;
    this.targetLanguage = next;
    this.resetViewState();
    this.refreshVisibleMessages();
  };

  start(): void {
    this.LocaleStore = BdApi.Webpack.Stores.LocaleStore;
    this.UserStore = BdApi.Webpack.Stores.UserStore;
    this.ChannelStore = BdApi.Webpack.Stores.ChannelStore;
    this.GuildStore = BdApi.Webpack.Stores.GuildStore;
    this.SortedGuildStore = BdApi.Webpack.Stores.SortedGuildStore;
    this.MessageStore = BdApi.Webpack.Stores.MessageStore;
    this.ReferencedMessageStore = BdApi.Webpack.Stores.ReferencedMessageStore ?? null;
    this.SelectedChannelStore = BdApi.Webpack.Stores.SelectedChannelStore;
    this.DraftStore = BdApi.Webpack.Stores.DraftStore ?? null;
    this.componentDispatch = this.findComponentDispatch();

    this.myId = this.UserStore.getCurrentUser()?.id;
    this.targetLanguage = this.resolveTargetLanguage();
    this.active = true;
    this.visibleNodes = new Map();
    this.observed = new WeakMap();
    this.intersectingNodes = new WeakSet();

    this.cache = this.createCache();
    this.translator = this.createTranslator();

    if (typeof IntersectionObserver !== "undefined") {
      this.observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            this.intersectingNodes.add(entry.target);
          } else {
            this.intersectingNodes.delete(entry.target);
          }
          const targets = this.observed.get(entry.target);
          if (!targets) continue;
          for (const [key, target] of targets) {
            if (entry.isIntersecting) {
              let nodes = this.visibleNodes.get(key);
              if (!nodes) {
                nodes = new Set();
                this.visibleNodes.set(key, nodes);
              }
              nodes.add(entry.target);
              if (target.kind === "poll") {
                this.considerPoll(target.msg);
              } else {
                this.considerMessage(target.msg);
              }
            } else {
              const nodes = this.visibleNodes.get(key);
              if (nodes) {
                nodes.delete(entry.target);
                if (nodes.size === 0) this.visibleNodes.delete(key);
              }
            }
          }
        }
      });
    }

    this.api.DOM.addStyle(PLUGIN_CSS);

    this.waitController = new AbortController();
    void BdApi.Webpack.waitForModule<MessageContentModule>(
      (e) => {
        const candidate = e as
          | { type?: { toString?: () => string }; compare?: unknown }
          | undefined;
        const source = candidate?.type?.toString?.();
        return Boolean(
          source?.includes("SEND_FAILED") && source.includes("contentRef") && candidate?.compare,
        );
      },
      { signal: this.waitController.signal },
    ).then((MessageContent) => {
      if (!this.active || !MessageContent) return;
      const W = BdApi.Webpack;
      const Parser = W.getModule<DiscordParser>(W.Filters.byKeys("parse", "parseTopic"));
      const styles = W.getModule<{ edited?: string; messageContent?: string; contents?: string }>(
        (m) => {
          const rec = m as Record<string, unknown> | undefined;
          return Boolean(rec?.edited && rec?.messageContent && rec?.contents);
        },
      );
      if (!Parser || !styles) {
        this.api.Logger.error("Discord Parser or message styles module not found.");
        return;
      }

      this.editedClassName = styles.edited ?? "";
      this.guildIconComponent =
        W.getModule<GuildIconComponent>(
          (m) => {
            if (typeof m !== "function") return false;
            const s = m.toString();
            return s.includes("getGuildIconURL") && s.includes("acronym");
          },
          { searchExports: true },
        ) ?? null;

      const MessageAccessories =
        W.getModule<MessageAccessoriesModule>(
          (m) =>
            typeof m === "function" &&
            Boolean((m as MessageAccessoriesModule).prototype?.renderSuppressConfirmModal) &&
            Boolean((m as MessageAccessoriesModule).prototype?.render),
          { searchExports: true },
        ) ?? null;

      this.modules = { MessageContent, MessageAccessories, Parser };
      this.patchContextMenu();

      if (this.settings.seenPrivacyNotice) {
        this.patchMessageRendering();
      } else {
        this.showPrivacyNotice();
      }
    });

    this.LocaleStore.addChangeListener(this.onLocaleChange);
    if (typeof document !== "undefined") {
      document.addEventListener("keydown", this.onDocumentKeyDown, true);
      document.addEventListener("compositionstart", this.onCompositionReset, true);
      document.addEventListener("compositionend", this.onCompositionReset, true);
    }
  }

  stop(): void {
    this.active = false;
    this.waitController?.abort();
    this.waitController = null;

    if (typeof document !== "undefined") {
      document.removeEventListener("keydown", this.onDocumentKeyDown, true);
      document.removeEventListener("compositionstart", this.onCompositionReset, true);
      document.removeEventListener("compositionend", this.onCompositionReset, true);
    }
    this.tripleSpaceDetector.reset();
    this.activeInputTranslation = null;
    this.clearInputStatusIndicator();

    this.translator.destroy();
    this.cache.close();

    this.observer?.disconnect();
    this.observer = null;
    this.visibleNodes.clear();

    this.LocaleStore?.removeChangeListener(this.onLocaleChange);
    for (const unpatch of this.unpatchContextMenus) unpatch();
    this.unpatchContextMenus = [];

    this.api.Patcher.unpatchAll();
    this.api.DOM.removeStyle();
    this.resetViewState();
    this.subs.clear();
  }

  private resetViewState(): void {
    this.translator.abortAll();
    this.rendered.clear();
    this.renderedPolls.clear();
    this.skipped.clear();
    this.failed.clear();
    this.pending.clear();
    this.showingOriginal.clear();
    this.manuallyTranslated.clear();
  }

  private resolveLanguageSpec(configured: string): { code: string; name: string } {
    let code: string;
    if (configured === "_system") {
      code = getSystemLocale();
    } else if (!configured || configured === "_discord") {
      code = this.LocaleStore?.locale || getSystemLocale();
    } else {
      code = configured;
    }
    return { code, name: languageDisplayName(code) };
  }

  private resolveTargetLanguage(): { code: string; name: string } {
    return this.resolveLanguageSpec(this.settings.targetLanguage);
  }

  private resolveInputTargetLanguage(): { code: string; name: string } {
    const configured = this.settings.inputTargetLanguage;
    if (!configured || configured === "_same") {
      return this.resolveTargetLanguage();
    }
    return this.resolveLanguageSpec(configured);
  }

  private readonly onCompositionReset = (): void => {
    this.tripleSpaceDetector.reset();
  };

  private readonly onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (!this.active || !this.settings.inputTranslateEnabled) return;

    const editorEl = findChatEditorElement(event.target);
    if (!editorEl) {
      this.tripleSpaceDetector.reset();
      return;
    }

    // While an input translation is in flight: Escape cancels and restores original text;
    // typing new content hides the inline translating indicator immediately.
    if (this.activeInputTranslation && this.activeInputTranslation.editorEl === editorEl) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const pending = this.activeInputTranslation;
        pending.cancelled = true;
        this.clearInputStatusIndicator();
        void replaceChatEditorText(editorEl, pending.originalText, {
          componentDispatch: this.findComponentDispatch(),
          isMainComposer: pending.isMain,
        });
        return;
      }
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        this.clearInputStatusIndicator();
      }
    }

    if (!this.tripleSpaceDetector.recordKeyDown(event, editorEl)) {
      return;
    }

    const isMain = isMainChannelComposer(editorEl);
    const channelId = this.SelectedChannelStore?.getChannelId();
    const draft = isMain && channelId ? this.DraftStore?.getDraft?.(channelId, 0) : undefined;
    const rawBeforeStrip = readChatEditorText(editorEl, draft);
    const textToTranslate = stripTriggerSpaces(rawBeforeStrip);

    // Ignore empty input or Discord slash commands.
    if (!textToTranslate.trim() || textToTranslate.trimStart().startsWith("/")) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    void this.translateChatInput(editorEl, textToTranslate, isMain, channelId);
  };

  private findComponentDispatch(): DiscordComponentDispatch | null {
    if (this.componentDispatch) return this.componentDispatch;
    const found =
      BdApi.Webpack.getModule<DiscordComponentDispatch>(
        (m) => {
          if (!m || typeof m !== "object") return false;
          const d = m as DiscordComponentDispatch;
          return (
            typeof d.dispatchToLastSubscribed === "function" &&
            typeof d.subscribe === "function" &&
            (Boolean(d.hasSubscribers?.("INSERT_TEXT")) || Boolean(d.emitter?._events?.INSERT_TEXT))
          );
        },
        { searchExports: true },
      ) ?? null;
    this.componentDispatch = found;
    return found;
  }

  private showInputStatusIndicator(
    editorEl: HTMLElement,
    labelText: string,
    previewText: string,
  ): void {
    this.clearInputStatusIndicator();
    const doc = editorEl.ownerDocument;
    if (!doc) return;
    const container =
      (editorEl.closest(
        '[class*="textArea"], [class*="scrollableContainer"], [class*="channelTextArea"]',
      ) as HTMLElement | null) ?? editorEl.parentElement;
    if (!container) return;

    const computed = doc.defaultView?.getComputedStyle(container);
    if (computed && computed.position === "static") {
      container.style.position = "relative";
    }
    container.setAttribute("data-lat-input-translating", "1");
    this.activeInputContainerEl = container;

    const el = doc.createElement("div");
    el.className = "lat-input-status";
    const spinner = doc.createElement("span");
    spinner.className = "lat-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const label = doc.createElement("span");
    label.className = "lat-input-status-label";
    label.textContent = labelText;
    el.append(spinner, label);

    const compactPreview = previewText.replace(/\s+/g, " ").trim();
    if (compactPreview) {
      const preview = doc.createElement("span");
      preview.className = "lat-input-status-preview";
      preview.textContent = `「${compactPreview.length > 48 ? `${compactPreview.slice(0, 48)}…` : compactPreview}」`;
      el.append(preview);
    }

    container.appendChild(el);
    this.activeInputStatusEl = el;
  }

  private clearInputStatusIndicator(): void {
    this.activeInputStatusEl?.remove();
    this.activeInputStatusEl = null;
    this.activeInputContainerEl?.removeAttribute("data-lat-input-translating");
    this.activeInputContainerEl = null;
  }

  private async translateChatInput(
    editorEl: HTMLElement,
    textToTranslate: string,
    isMain: boolean,
    channelId: string | undefined,
  ): Promise<void> {
    const isZh = this.isChineseLocale();
    if (this.activeInputTranslation) return;

    if (!this.isProviderReadyForAutoTranslate()) {
      BdApi.UI.showToast(
        isZh
          ? "请先在 LLMAutoTranslate 设置中配置已启用的模型 Provider 和 API Key。"
          : "Please configure an enabled LLM provider and API key in LLMAutoTranslate settings.",
        { type: "warning" },
      );
      return;
    }

    const targetLang = this.resolveInputTargetLanguage();
    const channel = channelId ? this.ChannelStore?.getChannel(channelId) : undefined;
    const guild = channel?.guild_id ? this.GuildStore?.getGuild(channel.guild_id) : undefined;
    const currentUser = this.UserStore?.getCurrentUser();

    const session = {
      editorEl,
      originalText: textToTranslate,
      isMain,
      cancelled: false,
    };
    this.activeInputTranslation = session;

    this.showInputStatusIndicator(
      editorEl,
      isZh ? `正在翻译为 ${targetLang.name}...` : `Translating to ${targetLang.name}...`,
      textToTranslate,
    );

    // Immediately clear the input box so the user gets instant visual feedback that
    // translation has started (and so the editor is already cleanly empty when the result returns).
    const cleared = await clearChatEditorText(editorEl, {
      componentDispatch: this.findComponentDispatch(),
      isMainComposer: isMain,
    });

    const canWriteBack = (): boolean => {
      if (!this.active || session.cancelled || !editorEl.isConnected) return false;
      // Read live editor state only (never fall back to debounced DraftStore when checking emptiness).
      const current = stripTriggerSpaces(readChatEditorText(editorEl)).trim();
      return cleared ? current === "" : current === textToTranslate.trim();
    };

    try {
      const outcome = await this.translator.translateText(textToTranslate, {
        targetLanguage: targetLang,
        context: {
          channelName: channel?.name,
          guildName: guild?.name,
          authorName: currentUser?.globalName ?? currentUser?.username,
        },
      });

      if (!canWriteBack()) return;
      this.clearInputStatusIndicator();

      if (outcome.noTranslation || !outcome.translated.trim()) {
        if (cleared) {
          await replaceChatEditorText(editorEl, textToTranslate, {
            componentDispatch: this.findComponentDispatch(),
            isMainComposer: isMain,
          });
        } else {
          await removeTrailingTriggerSpaces(editorEl, 2);
        }
        BdApi.UI.showToast(
          isZh ? "输入内容已是目标语言" : `Input is already in ${targetLang.name}`,
          { type: "info" },
        );
        return;
      }

      const replaced = await replaceChatEditorText(editorEl, outcome.translated, {
        componentDispatch: this.findComponentDispatch(),
        isMainComposer: isMain,
      });
      if (!replaced) {
        BdApi.UI.showToast(
          isZh
            ? "译文已生成，但未能写入输入框，请重试"
            : "Translation succeeded, but could not update the input box.",
          { type: "warning" },
        );
      }
    } catch (caught) {
      if (!this.active || session.cancelled || isCancellationError(caught)) return;
      this.clearInputStatusIndicator();
      // Restore the user's original draft if we cleared it and they haven't typed anything new.
      if (cleared && canWriteBack()) {
        await replaceChatEditorText(editorEl, textToTranslate, {
          componentDispatch: this.findComponentDispatch(),
          isMainComposer: isMain,
        });
      }
      const msg = formatTranslationError(caught);
      BdApi.UI.showToast(isZh ? `输入翻译失败: ${msg}` : `Input translation failed: ${msg}`, {
        type: "error",
      });
    } finally {
      if (this.activeInputTranslation === session) {
        this.activeInputTranslation = null;
        this.clearInputStatusIndicator();
      }
    }
  }

  private isProviderReadyForAutoTranslate(): boolean {
    const provider = this.translator.getActiveProvider();
    if (!provider || !provider.enabled || !provider.model.trim() || !provider.baseUrl.trim()) {
      return false;
    }
    if (provider.apiKey.trim()) return true;
    // Allow keyless local LLM endpoints (Ollama, LM Studio, vLLM, etc.).
    return LOCAL_HOST_RE.test(provider.baseUrl.trim());
  }

  private showPrivacyNotice(): void {
    if (!this.active || this.settings.seenPrivacyNotice) return;
    const { React } = BdApi;
    BdApi.UI.showConfirmationModal(
      this.meta.name,
      React.createElement(
        "div",
        { style: { lineHeight: 1.5 } },
        React.createElement(
          "p",
          { style: { marginBottom: 10 } },
          "LLMAutoTranslate sends visible messages in enabled servers, channels, or threads to your configured LLM provider API for translation, and caches results locally to prevent duplicate requests.",
        ),
        React.createElement(
          "p",
          null,
          React.createElement(
            "b",
            null,
            "Auto-translation is disabled by default for all servers and DMs.",
          ),
          " Right-click any server, channel, or thread to enable auto-translation, or right-click any message to translate on demand.",
        ),
      ),
      {
        confirmText: "I understand",
        cancelText: "Disable",
        onConfirm: () => {
          this.updateSettings((prev) => ({ ...prev, seenPrivacyNotice: true }));
          if (this.active) this.patchMessageRendering();
        },
        onCancel: () => {
          BdApi.Plugins.disable(this.meta.name);
        },
      },
    );
  }

  private patchMessageRendering(): void {
    this.patchMessageContent();
    this.patchMessageAccessories();
  }

  private patchMessageContent(): void {
    if (!this.modules) return;
    const { MessageContent, Parser } = this.modules;
    this.parser = Parser;

    this.api.Patcher.after(
      MessageContent as unknown as Record<string, unknown>,
      "type",
      (_thisObj, args, ret) => {
        const props = args[0] as
          | { message?: DiscordMessage; content?: unknown; className?: string }
          | undefined;
        const msg = props?.message;
        if (!msg?.id) return;
        const retEl = ret as
          | { props?: { children?: unknown; className?: string } }
          | null
          | undefined;
        if (!retEl?.props) return;
        if (!isTranslatableMessageType(msg)) return;

        const isReplyPreview = isReplyPreviewElement(props?.className, retEl.props.className);
        const extracted = extractMessageContentParts(
          retEl.props.children,
          props?.content,
          isReplyPreview,
          this.editedClassName,
        );
        if (!extracted) return;
        const { orig, extras } = extracted;

        retEl.props.children = [
          BdApi.React.createElement(
            BdApi.Components.ErrorBoundary,
            { name: this.meta.name, fallback: orig },
            BdApi.React.createElement(TranslatedMessage, {
              key: "lat-content",
              msg,
              original: orig,
              extras,
              compact: isReplyPreview,
              host: this,
            }),
          ),
        ];
      },
    );
  }

  private patchMessageAccessories(): void {
    const MessageAccessories = this.modules?.MessageAccessories;
    if (!MessageAccessories) return;

    this.api.Patcher.after(
      MessageAccessories.prototype as unknown as Record<string, unknown>,
      "render",
      (thisObj, _args, ret) => {
        const props = (thisObj as { props?: { message?: DiscordMessage } } | undefined)?.props;
        const msg = props?.message;
        if (!msg?.id || !extractPoll(msg.poll)) return;
        if (!isTranslatableMessageType(msg)) return;

        const retEl = ret as { props?: { children?: unknown } } | null | undefined;
        if (!retEl?.props) return;

        const pollNode = BdApi.React.createElement(
          BdApi.Components.ErrorBoundary,
          { key: "lat-poll-boundary", name: this.meta.name, fallback: null },
          BdApi.React.createElement(TranslatedPoll, {
            key: "lat-poll",
            msg,
            host: this,
          }),
        );

        if (Array.isArray(retEl.props.children)) {
          retEl.props.children.push(pollNode);
        } else if (retEl.props.children !== undefined && retEl.props.children !== null) {
          retEl.props.children = [retEl.props.children, pollNode];
        } else {
          retEl.props.children = [pollNode];
        }
      },
    );
  }

  private patchContextMenu(): void {
    const cm = BdApi.ContextMenu;
    if (!cm?.patch || !cm?.buildItem) return;

    const handler = (
      tree: { props?: { navId?: string; children?: unknown } },
      props: Record<string, unknown>,
    ) => {
      const msg = props?.message as DiscordMessage | undefined;
      if (!msg?.id) return;
      const hasText = Boolean(msg.content?.trim());
      const hasPoll = Boolean(extractPoll(msg.poll));
      if (!hasText && !hasPoll) return;

      const isZh = this.isChineseLocale();
      const hasTranslation = Boolean(
        (hasText && this.getRenderedTranslation(msg)) || (hasPoll && this.getRenderedPoll(msg)),
      );
      const showingOrig = this.showingOriginal.has(msg.id);

      const items: BdContextMenuItem[] = [];
      if (hasTranslation) {
        items.push({
          id: "lat-toggle-original",
          label: showingOrig
            ? isZh
              ? "显示译文"
              : "Show Translation"
            : isZh
              ? "显示原文"
              : "Show Original",
          action: () => {
            this.toggleShowOriginal(msg.id);
          },
        });
      }

      items.push({
        id: "lat-retranslate-message",
        label: hasTranslation
          ? isZh
            ? "重新翻译 (LLM)"
            : "Re-translate (LLM)"
          : isZh
            ? "翻译此消息 (LLM)"
            : "Translate Message (LLM)",
        action: () => {
          this.translateMessageOnDemand(msg, hasTranslation);
        },
      });

      const group = buildContextMenuGroup(items);
      insertMessageContextMenuGroup(tree, group);
    };

    const guildHandler = (
      tree: { props?: { navId?: string; children?: unknown } },
      props: Record<string, unknown>,
    ) => {
      const guild = props?.guild as DiscordGuild | undefined;
      if (!guild?.id) return;

      const isZh = this.isChineseLocale();
      const effective = isGuildAutoTranslateEnabled(guild.id, this.settings);
      const items: BdContextMenuItem[] = [];

      if (!effective) {
        items.push({
          id: "lat-guild-allow",
          label: isZh ? "自动翻译该服务器" : "Auto-Translate This Server",
          action: () => {
            this.updateSettings((prev) => ({
              ...prev,
              guildRules: setGuildRule(prev.guildRules, guild.id, "allow"),
            }));
            BdApi.UI.showToast(
              isZh ? `已开启自动翻译：${guild.name}` : `Auto-translate enabled for ${guild.name}`,
              { type: "success" },
            );
          },
        });
      } else {
        items.push({
          id: "lat-guild-deny",
          label: isZh ? "永不翻译该服务器" : "Never Translate This Server",
          action: () => {
            this.updateSettings((prev) => ({
              ...prev,
              guildRules: setGuildRule(prev.guildRules, guild.id, "deny"),
            }));
            BdApi.UI.showToast(
              isZh ? `已设为永不翻译：${guild.name}` : `Never translate set for ${guild.name}`,
              { type: "info" },
            );
          },
        });
      }

      const group = buildContextMenuGroup(items);
      insertScopeContextMenuGroup(tree, group);
    };

    const channelHandler = (
      tree: { props?: { navId?: string; children?: unknown } },
      props: Record<string, unknown>,
    ) => {
      const rawChannel = props?.channel as DiscordChannel | undefined;
      if (!rawChannel?.id) return;
      const channel = this.ChannelStore?.getChannel(rawChannel.id) ?? rawChannel;

      const isZh = this.isChineseLocale();
      const isThread = isThreadChannel(channel);
      const isCategory = channel.type === 4;
      const scopeZh = isThread ? "子区" : isCategory ? "分类" : "频道";
      const scopeEn = isThread ? "Thread" : isCategory ? "Category" : "Channel";
      const displayName = channel.name ? `#${channel.name}` : scopeZh;

      const ownRule = this.settings.channelRules[channel.id];
      const effective = this.isChannelAllowed(channel);
      const items: BdContextMenuItem[] = [];

      if (!effective) {
        items.push({
          id: "lat-channel-allow",
          label: isZh ? `自动翻译该${scopeZh}` : `Auto-Translate This ${scopeEn}`,
          action: () => {
            this.updateSettings((prev) => ({
              ...prev,
              channelRules: setChannelRule(prev.channelRules, channel.id, "allow"),
            }));
            BdApi.UI.showToast(
              isZh
                ? `已开启自动翻译：${displayName}`
                : `Auto-translate enabled for ${channel.name ?? scopeEn}`,
              { type: "success" },
            );
          },
        });
      } else {
        items.push({
          id: "lat-channel-deny",
          label: isZh ? `永不翻译该${scopeZh}` : `Never Translate This ${scopeEn}`,
          action: () => {
            this.updateSettings((prev) => ({
              ...prev,
              channelRules: setChannelRule(prev.channelRules, channel.id, "deny"),
            }));
            BdApi.UI.showToast(
              isZh
                ? `已设为永不翻译：${displayName}`
                : `Never translate set for ${channel.name ?? scopeEn}`,
              { type: "info" },
            );
          },
        });
      }

      if (ownRule !== undefined) {
        items.push({
          id: "lat-channel-reset",
          label: isZh
            ? `恢复默认（跟随${isThread ? "上级" : "服务器"}设置）`
            : `Follow ${isThread ? "Parent" : "Server"} Setting`,
          action: () => {
            this.updateSettings((prev) => ({
              ...prev,
              channelRules: setChannelRule(prev.channelRules, channel.id, undefined),
            }));
            BdApi.UI.showToast(
              isZh
                ? `已恢复继承上级设置：${displayName}`
                : `Cleared override for ${channel.name ?? scopeEn}`,
              { type: "info" },
            );
          },
        });
      }

      const group = buildContextMenuGroup(items);
      insertScopeContextMenuGroup(tree, group);
    };

    try {
      this.unpatchContextMenus.push(cm.patch("message", handler));
      this.unpatchContextMenus.push(cm.patch("message-actions", handler));
      this.unpatchContextMenus.push(cm.patch("guild-context", guildHandler));
      this.unpatchContextMenus.push(cm.patch("guild-header-popout", guildHandler));
      this.unpatchContextMenus.push(cm.patch("channel-context", channelHandler));
      this.unpatchContextMenus.push(cm.patch("thread-context", channelHandler));
    } catch (error) {
      this.api.Logger.warn("Failed to patch message context menu:", error);
    }
  }

  private isChannelAllowed(channel: DiscordChannel | undefined): boolean {
    return isChannelAutoTranslateEnabled(channel, this.settings, (id) =>
      this.ChannelStore?.getChannel(id),
    );
  }

  private isMessageAutoAllowed(msg: DiscordMessage): boolean {
    if (
      isUnwantedMessage(msg, this.myId, {
        translateBots: this.settings.translateBots,
        translateOwnMessages: this.settings.translateOwnMessages,
      })
    ) {
      return false;
    }
    return this.isChannelAllowed(this.ChannelStore?.getChannel(msg.channel_id));
  }

  private shouldSkipMessage(msg: DiscordMessage, stripped: string): boolean {
    const channel = this.ChannelStore?.getChannel(msg.channel_id);
    if (!this.isChannelAllowed(channel)) return true;
    const text = msg.content?.trim() ?? "";
    const hasCjk = Boolean(text) && hasCjkScript(text);
    if (!hasCjk && (text.length < 2 || stripped.length < 2)) return true;
    return isJunkText(stripped);
  }

  resolveReferencedMessage(msg: DiscordMessage): DiscordMessage | undefined {
    const ref = msg.messageReference ?? msg.message_reference;
    const refChannelId = ref?.channel_id ?? msg.channel_id;

    const normalize = (
      candidate: DiscordMessage | null | undefined,
    ): DiscordMessage | undefined => {
      if (!candidate?.id) return undefined;
      if (candidate.channel_id) return candidate;
      return { ...candidate, channel_id: refChannelId };
    };

    const direct = msg.referenced_message ?? msg.referencedMessage;
    if (direct?.id) return normalize(direct);

    if (!ref?.message_id) return undefined;

    const fromStore = this.MessageStore?.getMessage(refChannelId, ref.message_id);
    if (fromStore) return normalize(fromStore);

    const byRef = this.ReferencedMessageStore?.getMessageByReference?.(ref);
    if (byRef?.message) return normalize(byRef.message);

    const byId = this.ReferencedMessageStore?.getMessage?.(refChannelId, ref.message_id);
    return normalize(byId?.message);
  }

  private buildMessageContext(msg: DiscordMessage): PromptRenderContext {
    const channel = this.ChannelStore?.getChannel(msg.channel_id);
    const guild = channel?.guild_id ? this.GuildStore?.getGuild(channel.guild_id) : undefined;
    const refMsg = this.resolveReferencedMessage(msg);
    const replyContent = refMsg
      ? refMsg.content?.trim() || formatPollForReplyContext(refMsg.poll)
      : "";
    return {
      channelName: channel?.name,
      guildName: guild?.name,
      authorName: msg.author?.globalName ?? msg.author?.username,
      replyAuthor: replyContent
        ? (refMsg?.author?.globalName ?? refMsg?.author?.username)
        : undefined,
      replyContent: replyContent || undefined,
    };
  }

  private getReplyContextKey(msg: DiscordMessage): string | undefined {
    const ctx = this.buildMessageContext(msg);
    return ctx.replyContent?.trim()
      ? formatReplyContextLine(ctx.replyAuthor, ctx.replyContent)
      : undefined;
  }

  private isTargetVisible(key: string): boolean {
    return (this.visibleNodes.get(key)?.size ?? 0) > 0;
  }

  private considerMessage(msg: DiscordMessage): void {
    if (!this.active || !this.isTargetVisible(`msg:${msg.id}`)) return;
    if (!this.isProviderReadyForAutoTranslate()) return;
    if (!this.isMessageAutoAllowed(msg)) return;

    const id = msg.id;
    const raw = msg.content ?? "";
    const channelId = msg.channel_id;

    const existing = this.rendered.get(id);
    if (existing && existing.raw === raw) return;

    const skipEntry = this.skipped.get(id);
    if (skipEntry && skipEntry.raw === raw) return;

    const failEntry = this.failed.get(id);
    if (failEntry && failEntry.raw === raw) return;
    if (failEntry) this.failed.delete(id);

    if (this.pending.has(id)) return;

    const stripped = stripNonTranslatable(raw);

    if (existing) {
      if (stripped === existing.stripped) {
        existing.raw = raw;
        existing.parsed = null;
        this.notifyMessage(id);
        return;
      }
      this.rendered.delete(id);
    }

    if (skipEntry) {
      if (stripped === skipEntry.stripped) {
        skipEntry.raw = raw;
        return;
      }
      this.skipped.delete(id);
    }

    if (this.shouldSkipMessage(msg, stripped)) {
      capMap(this.skipped, id, { raw, stripped, channelId }, MAX_SKIP_CACHE);
      return;
    }

    // Check synchronous L1 cache first to avoid async churn.
    const syncHit = this.translator.getCachedSync(raw, this.getReplyContextKey(msg));
    if (syncHit) {
      if (syncHit.noTranslation) {
        capMap(this.skipped, id, { raw, stripped, channelId }, MAX_SKIP_CACHE);
      } else {
        capMap(
          this.rendered,
          id,
          {
            raw,
            stripped,
            text: syncHit.translated,
            channelId,
            providerName: syncHit.providerName,
            parsed: null,
          },
          MAX_RENDER_CACHE,
        );
        this.notifyMessage(id);
      }
      return;
    }

    this.dispatchMessageTranslation(msg, raw, stripped, false);
  }

  private considerPoll(msg: DiscordMessage): void {
    if (!this.active || !this.isTargetVisible(`poll:${msg.id}`)) return;
    if (!this.isProviderReadyForAutoTranslate()) return;
    if (!this.isMessageAutoAllowed(msg)) return;

    const extracted = extractPoll(msg.poll);
    if (!extracted) return;

    const id = msg.id;
    const existing = this.renderedPolls.get(id);
    if (existing && existing.fingerprint === extracted.fingerprint) return;

    const skipEntry = this.skipped.get(id);
    if (skipEntry && skipEntry.raw === extracted.fingerprint) return;

    const failEntry = this.failed.get(id);
    if (failEntry && failEntry.raw === extracted.fingerprint) return;
    if (failEntry) this.failed.delete(id);

    if (this.pending.has(id)) return;

    // Check if every poll segment is already in synchronous L1 cache.
    const replyContextKey = this.getReplyContextKey(msg);
    const syncHits = extracted.segments.map((seg) =>
      this.translator.getCachedSync(seg, replyContextKey),
    );
    if (syncHits.every((hit) => hit !== undefined)) {
      const resolvedHits = syncHits.filter((h): h is NonNullable<typeof h> => h !== undefined);
      const entry = this.buildRenderedPollEntry(msg.channel_id, extracted, resolvedHits);
      if (!entry) {
        capMap(
          this.skipped,
          id,
          {
            raw: extracted.fingerprint,
            stripped: extracted.fingerprint,
            channelId: msg.channel_id,
          },
          MAX_SKIP_CACHE,
        );
      } else {
        capMap(this.renderedPolls, id, entry, MAX_RENDER_CACHE);
        this.notifyMessage(id);
      }
      return;
    }

    this.dispatchPollTranslation(msg, extracted, false);
  }

  private buildRenderedPollEntry(
    channelId: string,
    extracted: ExtractedPoll,
    outcomes: ReadonlyArray<{ translated: string; noTranslation: boolean; providerName: string }>,
  ): RenderedPollEntry | null {
    if (outcomes.every((o) => o.noTranslation || !o.translated)) {
      return null;
    }
    let offset = 0;
    let translatedQuestion = extracted.question;
    if (extracted.question) {
      const qOutcome = outcomes[0];
      if (qOutcome && !qOutcome.noTranslation && qOutcome.translated) {
        translatedQuestion = qOutcome.translated;
      }
      offset = 1;
    }
    const answers = extracted.answers.map((ans, idx) => {
      const out = outcomes[offset + idx];
      return {
        id: ans.id,
        original: ans.text,
        translated: out && !out.noTranslation && out.translated ? out.translated : ans.text,
      };
    });
    const providerName = outcomes[0]?.providerName ?? "";
    return {
      fingerprint: extracted.fingerprint,
      question: extracted.question,
      translatedQuestion,
      answers,
      channelId,
      providerName,
    };
  }

  private dispatchPollTranslation(
    msg: DiscordMessage,
    extracted: ExtractedPoll,
    forceRetranslate: boolean,
  ): void {
    const id = msg.id;
    const channelId = msg.channel_id;
    this.failed.delete(id);
    this.pending.add(id);
    this.notifyMessage(id);

    void this.translator
      .translateSegments(extracted.segments, {
        context: this.buildMessageContext(msg),
        forceRetranslate,
      })
      .then((outcomes) => {
        this.pending.delete(id);
        if (!this.active) return;
        const entry = this.buildRenderedPollEntry(channelId, extracted, outcomes);
        if (!entry) {
          capMap(
            this.skipped,
            id,
            { raw: extracted.fingerprint, stripped: extracted.fingerprint, channelId },
            MAX_SKIP_CACHE,
          );
          this.notifyMessage(id);
          return;
        }
        capMap(this.renderedPolls, id, entry, MAX_RENDER_CACHE);
        this.notifyMessage(id);
      })
      .catch((caught: unknown) => {
        this.pending.delete(id);
        if (!this.active) return;
        if (!isCancellationError(caught)) {
          capMap(
            this.failed,
            id,
            { raw: extracted.fingerprint, error: formatTranslationError(caught), channelId },
            MAX_FAIL_CACHE,
          );
        }
        this.notifyMessage(id);
      });
  }

  private translateMessageOnDemand(msg: DiscordMessage, forceRetranslate: boolean): void {
    const raw = msg.content ?? "";
    const extractedPoll = extractPoll(msg.poll);
    if (!raw.trim() && !extractedPoll) return;
    if (!this.isProviderReadyForAutoTranslate()) {
      BdApi.UI.showToast(
        this.isChineseLocale()
          ? "请先在 LLMAutoTranslate 设置中配置已启用的模型 Provider 和 API Key。"
          : "Please configure an enabled LLM provider and API key in LLMAutoTranslate settings.",
        { type: "warning" },
      );
      return;
    }
    this.manuallyTranslated.add(msg.id);
    this.showingOriginal.delete(msg.id);
    this.rendered.delete(msg.id);
    this.renderedPolls.delete(msg.id);
    this.skipped.delete(msg.id);
    this.failed.delete(msg.id);
    if (raw.trim()) {
      const stripped = stripNonTranslatable(raw);
      this.dispatchMessageTranslation(msg, raw, stripped, forceRetranslate);
    }
    if (extractedPoll) {
      this.dispatchPollTranslation(msg, extractedPoll, forceRetranslate);
    }

    // Also translate the referenced reply preview if it is not yet rendered.
    const refMsg = this.resolveReferencedMessage(msg);
    const refRaw = refMsg?.content ?? "";
    if (
      refMsg?.id &&
      refRaw.trim() &&
      !this.getRenderedTranslation(refMsg) &&
      !this.pending.has(refMsg.id)
    ) {
      this.manuallyTranslated.add(refMsg.id);
      this.showingOriginal.delete(refMsg.id);
      this.skipped.delete(refMsg.id);
      this.failed.delete(refMsg.id);
      this.dispatchMessageTranslation(refMsg, refRaw, stripNonTranslatable(refRaw), false);
    }
  }

  retryMessage(msg: DiscordMessage): void {
    const raw = msg.content ?? "";
    const stripped = stripNonTranslatable(raw);
    if (!raw.trim()) return;
    this.showingOriginal.delete(msg.id);
    this.failed.delete(msg.id);
    this.skipped.delete(msg.id);
    this.dispatchMessageTranslation(msg, raw, stripped, false);
  }

  retryPoll(msg: DiscordMessage): void {
    const extracted = extractPoll(msg.poll);
    if (!extracted) return;
    this.showingOriginal.delete(msg.id);
    this.failed.delete(msg.id);
    this.skipped.delete(msg.id);
    this.renderedPolls.delete(msg.id);
    this.dispatchPollTranslation(msg, extracted, false);
  }

  private toggleShowOriginal(messageId: string): void {
    if (this.showingOriginal.has(messageId)) {
      this.showingOriginal.delete(messageId);
    } else {
      this.showingOriginal.add(messageId);
    }
    this.notifyMessage(messageId);
  }

  private dispatchMessageTranslation(
    msg: DiscordMessage,
    raw: string,
    stripped: string,
    forceRetranslate: boolean,
  ): void {
    const id = msg.id;
    const channelId = msg.channel_id;
    this.failed.delete(id);
    this.pending.add(id);
    this.notifyMessage(id);

    void this.translator
      .translateText(raw, {
        context: this.buildMessageContext(msg),
        forceRetranslate,
      })
      .then((outcome) => {
        this.pending.delete(id);
        if (!this.active) return;
        if (outcome.noTranslation || !outcome.translated) {
          capMap(this.skipped, id, { raw, stripped, channelId }, MAX_SKIP_CACHE);
          this.notifyMessage(id);
          return;
        }
        capMap(
          this.rendered,
          id,
          {
            raw,
            stripped,
            text: outcome.translated,
            channelId,
            providerName: outcome.providerName,
            parsed: null,
          },
          MAX_RENDER_CACHE,
        );
        this.notifyMessage(id);
      })
      .catch((caught: unknown) => {
        this.pending.delete(id);
        if (!this.active) return;
        if (!isCancellationError(caught)) {
          capMap(
            this.failed,
            id,
            { raw, error: formatTranslationError(caught), channelId },
            MAX_FAIL_CACHE,
          );
        }
        this.notifyMessage(id);
      });
  }

  // --- TranslatedMessageHost ---

  subscribeMessage(messageId: string, callback: () => void): () => void {
    let sub = this.subs.get(messageId);
    if (!sub) {
      sub = { v: 0, cbs: new Set() };
      this.subs.set(messageId, sub);
    }
    sub.cbs.add(callback);
    return () => {
      sub.cbs.delete(callback);
      if (sub.cbs.size === 0) this.subs.delete(messageId);
    };
  }

  getMessageVersion(messageId: string): number {
    return this.subs.get(messageId)?.v ?? 0;
  }

  private notifyMessage(messageId: string): void {
    const sub = this.subs.get(messageId);
    if (!sub) return;
    sub.v++;
    for (const cb of sub.cbs) cb();
  }

  private addObservedTarget(node: Element, key: string, target: ObservedTarget): void {
    if (!this.observer) return;
    let map = this.observed.get(node);
    const isNewNode = !map;
    if (!map) {
      map = new Map();
      this.observed.set(node, map);
    }
    map.set(key, target);
    if (isNewNode) {
      this.observer.observe(node);
    } else if (this.intersectingNodes.has(node)) {
      let nodes = this.visibleNodes.get(key);
      if (!nodes) {
        nodes = new Set();
        this.visibleNodes.set(key, nodes);
      }
      nodes.add(node);
      if (target.kind === "poll") {
        this.considerPoll(target.msg);
      } else {
        this.considerMessage(target.msg);
      }
    }
  }

  private removeObservedTarget(node: Element, key: string): void {
    if (!this.observer) return;
    const nodes = this.visibleNodes.get(key);
    if (nodes) {
      nodes.delete(node);
      if (nodes.size === 0) this.visibleNodes.delete(key);
    }
    const map = this.observed.get(node);
    if (!map) return;
    map.delete(key);
    if (map.size === 0) {
      this.observed.delete(node);
      this.intersectingNodes.delete(node);
      this.observer.unobserve(node);
    }
  }

  watchMessageElement(node: Element, msg: DiscordMessage): void {
    this.addObservedTarget(node, `msg:${msg.id}`, { msg, kind: "message" });
  }

  unwatchMessageElement(node: Element, messageId: string): void {
    this.removeObservedTarget(node, `msg:${messageId}`);
  }

  watchPollElement(node: Element, msg: DiscordMessage): void {
    this.addObservedTarget(node, `poll:${msg.id}`, { msg, kind: "poll" });
  }

  unwatchPollElement(node: Element, messageId: string): void {
    this.removeObservedTarget(node, `poll:${messageId}`);
  }

  getRenderedTranslation(msg: DiscordMessage): RenderedTranslationEntry | undefined {
    const existing = this.rendered.get(msg.id);
    if (existing && existing.raw === (msg.content ?? "")) {
      return existing;
    }

    // Instant recovery from L1 memory cache when Discord remounts virtualized messages.
    const raw = msg.content ?? "";
    if (raw && (this.manuallyTranslated.has(msg.id) || this.isMessageAutoAllowed(msg))) {
      const syncHit = this.translator.getCachedSync(raw, this.getReplyContextKey(msg));
      if (syncHit && !syncHit.noTranslation && syncHit.translated) {
        const entry: RenderedTranslationEntry = {
          raw,
          stripped: stripNonTranslatable(raw),
          text: syncHit.translated,
          channelId: msg.channel_id,
          providerName: syncHit.providerName,
          parsed: null,
        };
        capMap(this.rendered, msg.id, entry, MAX_RENDER_CACHE);
        return entry;
      }
    }

    return existing;
  }

  getRenderedPoll(msg: DiscordMessage): RenderedPollEntry | undefined {
    const extracted = extractPoll(msg.poll);
    if (!extracted) return undefined;
    const existing = this.renderedPolls.get(msg.id);
    if (existing && existing.fingerprint === extracted.fingerprint) {
      return existing;
    }
    if (this.manuallyTranslated.has(msg.id) || this.isMessageAutoAllowed(msg)) {
      const replyContextKey = this.getReplyContextKey(msg);
      const syncHits = extracted.segments.map((seg) =>
        this.translator.getCachedSync(seg, replyContextKey),
      );
      if (syncHits.every((hit) => hit !== undefined)) {
        const resolvedHits = syncHits.filter((h): h is NonNullable<typeof h> => h !== undefined);
        const built = this.buildRenderedPollEntry(msg.channel_id, extracted, resolvedHits);
        if (built) {
          capMap(this.renderedPolls, msg.id, built, MAX_RENDER_CACHE);
          return built;
        }
      }
    }
    return existing;
  }

  getDisplayMode(): DisplayMode {
    return this.settings.displayMode;
  }

  isShowingOriginal(messageId: string): boolean {
    return this.showingOriginal.has(messageId);
  }

  isMessagePending(messageId: string): boolean {
    return this.pending.has(messageId);
  }

  getMessageError(msg: DiscordMessage): string | undefined {
    const entry = this.failed.get(msg.id);
    if (!entry || entry.raw !== (msg.content ?? "")) return undefined;
    return entry.error;
  }

  getPollError(msg: DiscordMessage): string | undefined {
    const extracted = extractPoll(msg.poll);
    if (!extracted) return undefined;
    const entry = this.failed.get(msg.id);
    if (!entry || entry.raw !== extracted.fingerprint) return undefined;
    return entry.error;
  }

  isChineseLocale(): boolean {
    return (this.LocaleStore?.locale ?? getSystemLocale()).toLowerCase().startsWith("zh");
  }

  renderInlineReplyContent(entry: RenderedTranslationEntry): React.ReactNode {
    const singleLine = entry.text.replace(/\s*\n+\s*/g, " ");
    if (!entry.parsed?.inline && this.parser) {
      const opts = {
        channelId: entry.channelId,
        guildId: this.ChannelStore?.getChannel(entry.channelId)?.guild_id,
      };
      const inline =
        this.parser.parseInlineReply?.(singleLine, true, opts) ??
        this.parser.parse(singleLine, true, opts);
      entry.parsed = {
        text: entry.parsed?.text ?? this.parser.parse(entry.text, true, opts),
        raw: entry.parsed?.raw ?? this.parser.parse(entry.raw, true, opts),
        inline,
      };
    }
    return entry.parsed?.inline ?? singleLine;
  }

  renderTranslationNode(
    entry: RenderedTranslationEntry,
    original: React.ReactNode,
    extras: React.ReactNode[],
    displayMode: DisplayMode,
    compact = false,
  ): React.ReactNode {
    const { React } = BdApi;

    if (!entry.parsed && this.parser) {
      const opts = {
        channelId: entry.channelId,
        guildId: this.ChannelStore?.getChannel(entry.channelId)?.guild_id,
      };
      entry.parsed = {
        text: this.parser.parse(entry.text, true, opts),
        raw: this.parser.parse(entry.raw, true, opts),
      };
    }

    const parsedText = entry.parsed?.text ?? entry.text;
    const parsedRaw = entry.parsed?.raw ?? original;

    const badge = (label: string) =>
      React.createElement(
        "span",
        {
          className: this.editedClassName || "lat-badge",
          style: { color: "var(--chat-text-muted, var(--text-muted))" },
        },
        ` (${label})`,
      );

    const cloneExtras = (prefix: string) =>
      extras.map((el, i) =>
        React.isValidElement(el)
          ? React.cloneElement(el, { key: `lat-${prefix}-${el.key ?? i}` })
          : el,
      );

    if (compact) {
      return React.createElement(
        "span",
        null,
        this.renderInlineReplyContent(entry),
        ...cloneExtras("c"),
      );
    }

    if (displayMode === "bilingual") {
      return React.createElement(
        "span",
        { className: "lat-bilingual" },
        React.createElement("span", null, original, ...cloneExtras("o")),
        React.createElement(
          "span",
          { className: "lat-bilingual-trans" },
          parsedText,
          badge(entry.providerName),
        ),
      );
    }

    if (displayMode === "replace-hover") {
      return React.createElement(
        "span",
        { className: "lat-outer" },
        React.createElement(
          "span",
          { className: "lat-trans" },
          parsedText,
          badge(entry.providerName),
          ...cloneExtras("t"),
        ),
        React.createElement(
          "span",
          { className: "lat-orig" },
          parsedRaw,
          badge("original"),
          ...cloneExtras("o"),
        ),
      );
    }

    // Default: "replace" — no hover swap; original text is toggled via the message context menu.
    return React.createElement(
      "span",
      null,
      parsedText,
      badge(entry.providerName),
      ...cloneExtras("t"),
    );
  }

  // --- SettingsPanelHost ---

  getSettings(): PluginSettings {
    return this.settings;
  }

  updateSettings(updater: (prev: PluginSettings) => PluginSettings): void {
    const prev = this.settings;
    const next = normalizeSettings(updater(prev));
    this.settings = next;
    this.api.Data.save("settings", next);

    this.targetLanguage = this.resolveTargetLanguage();
    this.cache.updateSettings(next.cache);
    this.translator.syncQueueConfig();

    const translationIdentityChanged =
      prev.activeProviderId !== next.activeProviderId ||
      prev.activePromptId !== next.activePromptId ||
      prev.targetLanguage !== next.targetLanguage ||
      JSON.stringify(prev.providers) !== JSON.stringify(next.providers) ||
      JSON.stringify(prev.customPrompts) !== JSON.stringify(next.customPrompts);

    if (translationIdentityChanged) {
      this.resetViewState();
    } else if (
      prev.defaultAutoTranslate !== next.defaultAutoTranslate ||
      prev.translateDms !== next.translateDms ||
      prev.translateBots !== next.translateBots ||
      prev.translateOwnMessages !== next.translateOwnMessages ||
      JSON.stringify(prev.guildRules) !== JSON.stringify(next.guildRules) ||
      JSON.stringify(prev.channelRules) !== JSON.stringify(next.channelRules)
    ) {
      this.pruneDisallowedRendered();
      this.refreshVisibleMessages();
    }
  }

  private pruneDisallowedRendered(): void {
    const changedIds = new Set<string>();
    for (const [id, entry] of this.rendered) {
      if (this.manuallyTranslated.has(id)) continue;
      const channel = this.ChannelStore?.getChannel(entry.channelId);
      if (!this.isChannelAllowed(channel)) {
        this.rendered.delete(id);
        changedIds.add(id);
      }
    }
    for (const [id, entry] of this.renderedPolls) {
      if (this.manuallyTranslated.has(id)) continue;
      const channel = this.ChannelStore?.getChannel(entry.channelId);
      if (!this.isChannelAllowed(channel)) {
        this.renderedPolls.delete(id);
        changedIds.add(id);
      }
    }
    for (const [id, entry] of this.skipped) {
      const channel = this.ChannelStore?.getChannel(entry.channelId);
      if (this.isChannelAllowed(channel)) {
        this.skipped.delete(id);
      }
    }
    for (const [id, entry] of this.failed) {
      if (this.manuallyTranslated.has(id)) continue;
      const channel = this.ChannelStore?.getChannel(entry.channelId);
      if (!this.isChannelAllowed(channel)) {
        this.failed.delete(id);
        changedIds.add(id);
      }
    }
    for (const id of changedIds) {
      this.notifyMessage(id);
    }
  }

  private findObservedMessage(messageId: string): DiscordMessage | undefined {
    const nodes = this.visibleNodes.get(`msg:${messageId}`);
    if (!nodes) return undefined;
    for (const node of nodes) {
      const target = this.observed.get(node)?.get(`msg:${messageId}`);
      if (target) return target.msg;
    }
    return undefined;
  }

  private refreshVisibleMessages(): void {
    const channelId = this.SelectedChannelStore?.getChannelId();
    if (!channelId) return;
    for (const id of this.subs.keys()) {
      const msg =
        this.MessageStore?.getMessage(channelId, id) ??
        this.ReferencedMessageStore?.getMessage?.(channelId, id)?.message ??
        this.findObservedMessage(id);
      if (msg) {
        if (msg.content?.trim()) this.considerMessage(msg);
        if (extractPoll(msg.poll)) this.considerPoll(msg);
      }
      this.notifyMessage(id);
    }
  }

  getGuildList(): DiscordGuild[] {
    if (!this.GuildStore || !this.SortedGuildStore) return [];
    const guilds = this.GuildStore.getGuilds();
    const order = this.SortedGuildStore.getFlattenedGuildIds();
    return order.map((id) => guilds[id]).filter((g): g is DiscordGuild => Boolean(g));
  }

  getGuildIconComponent(): GuildIconComponent | null {
    return this.guildIconComponent;
  }

  getCacheStats() {
    return this.cache.getStats();
  }

  getPersistentCacheCount(): Promise<number> {
    return this.cache.getPersistentCount();
  }

  async clearLocalCache(): Promise<void> {
    await this.cache.clear();
    this.resetViewState();
    this.refreshVisibleMessages();
  }

  async translateBatchPreview(
    segments: string[],
  ): Promise<Array<{ translated: string; noTranslation: boolean; fromCache: boolean }>> {
    const outcomes = await this.translator.translateSegments(segments);
    return outcomes.map((o) => ({
      translated: o.translated,
      noTranslation: o.noTranslation,
      fromCache: o.fromCache,
    }));
  }

  onPanelClosed(): void {
    this.refreshVisibleMessages();
  }

  getSettingsPanel(): React.ReactElement {
    return BdApi.React.createElement(SettingsPanel, { host: this });
  }
}
