import type * as React from "react";
import type { DiscordMessage } from "../types/bd-api.d.ts";
import type { DisplayMode } from "../types/config.ts";

export interface RenderedTranslationEntry {
  raw: string;
  stripped: string;
  text: string;
  channelId: string;
  providerName: string;
  parsed: {
    text: React.ReactNode;
    raw: React.ReactNode;
  } | null;
}

export interface TranslatedMessageHost {
  subscribeMessage(messageId: string, callback: () => void): () => void;
  getMessageVersion(messageId: string): number;
  watchMessageElement(node: Element, msg: DiscordMessage): void;
  unwatchMessageElement(node: Element, messageId: string): void;
  getRenderedTranslation(msg: DiscordMessage): RenderedTranslationEntry | undefined;
  isShowingOriginal(messageId: string): boolean;
  isMessagePending(messageId: string): boolean;
  getMessageError(msg: DiscordMessage): string | undefined;
  retryMessage(msg: DiscordMessage): void;
  isChineseLocale(): boolean;
  renderTranslationNode(
    entry: RenderedTranslationEntry,
    original: React.ReactNode,
    extras: React.ReactNode[],
    displayMode: DisplayMode,
    compact?: boolean,
  ): React.ReactNode;
  getDisplayMode(): DisplayMode;
}

export interface TranslatedMessageProps {
  msg: DiscordMessage;
  original: React.ReactNode;
  extras: React.ReactNode[];
  compact?: boolean;
  host: TranslatedMessageHost;
}

export function TranslatedMessage({
  msg,
  original,
  extras,
  compact = false,
  host,
}: TranslatedMessageProps): React.ReactElement {
  const { React } = BdApi;
  const id = msg.id;
  const ref = React.useRef<HTMLSpanElement | null>(null);

  const subscribe = React.useCallback(
    (cb: () => void) => host.subscribeMessage(id, cb),
    [host, id],
  );
  React.useSyncExternalStore(subscribe, () => host.getMessageVersion(id));

  React.useEffect(() => {
    const node = ref.current?.parentElement ?? ref.current?.closest('[id^="chat-messages-"]');
    if (!node) return;
    host.watchMessageElement(node, msg);
    return () => host.unwatchMessageElement(node, id);
  }, [host, id, msg]);

  const entry = host.getRenderedTranslation(msg);
  const showingOriginal = host.isShowingOriginal(id);
  const ready = !showingOriginal && entry !== undefined && entry.raw === (msg.content ?? "");
  const isPending = host.isMessagePending(id);
  const error = isPending ? undefined : host.getMessageError(msg);
  const isZh = host.isChineseLocale();

  const content = ready
    ? host.renderTranslationNode(entry, original, extras, host.getDisplayMode(), compact)
    : [original, ...extras];

  return (
    <span ref={ref} style={{ display: "contents" }}>
      {content}
      {isPending && compact && (
        <span
          className="lat-spinner lat-spinner-compact"
          title={isZh ? "正在翻译..." : "Translating..."}
          aria-hidden="true"
        />
      )}
      {isPending && !compact && (
        <span className="lat-loading" title={isZh ? "正在翻译..." : "Translating..."}>
          <span className="lat-spinner" aria-hidden="true" />
          <span>{isZh ? "翻译中..." : "Translating..."}</span>
        </span>
      )}
      {error && !compact && (
        <span className="lat-error" title={error}>
          <span className="lat-error-text">
            {isZh ? `翻译失败: ${error}` : `Translation failed: ${error}`}
          </span>
          <button
            type="button"
            className="lat-retry-btn"
            onClick={(e) => {
              e.stopPropagation();
              host.retryMessage(msg);
            }}
          >
            {isZh ? "重试" : "Retry"}
          </button>
        </span>
      )}
    </span>
  );
}
