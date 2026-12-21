import type * as React from "react";
import type { DiscordMessage } from "../types/bd-api.d.ts";
import type { DisplayMode } from "../types/config.ts";
import { hasMessageReference } from "../utils/message-content.ts";

export interface RenderedTranslationEntry {
  raw: string;
  stripped: string;
  text: string;
  channelId: string;
  providerName: string;
  parsed: {
    text: React.ReactNode;
    raw: React.ReactNode;
    inline?: React.ReactNode;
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
  resolveReferencedMessage(msg: DiscordMessage): DiscordMessage | undefined;
  renderInlineReplyContent(entry: RenderedTranslationEntry): React.ReactNode;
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

interface ReplyPortalTarget {
  replyEl: Element;
  portalHost: HTMLSpanElement;
  observeNode: Element;
}

function findReplyContentElement(msgItem: Element): Element | null {
  const byClass = msgItem.querySelectorAll('[class*="repliedTextContent"]');
  for (const el of byClass) {
    if (!el.closest('[data-lat-reply-portal-host="1"]')) return el;
  }
  const byId = msgItem.querySelectorAll('[class*="repliedMessage"] [id^="message-content-"]');
  for (const el of byId) {
    if (!el.closest('[data-lat-reply-portal-host="1"]')) return el;
  }
  return null;
}

/**
 * Fallback bridge for reply previews when Discord renders `repliedTextContent`
 * outside `MessageContent` (so our React-level patch did not wrap it).
 *
 * If `patchMessageContent` already wrapped the reply preview (`[data-lat-managed="1"]`
 * exists inside `replyEl`), this bridge stays completely inert.
 */
function ReplyPreviewBridge({
  msg,
  anchorRef,
  host,
}: {
  msg: DiscordMessage;
  anchorRef: React.RefObject<HTMLSpanElement | null>;
  host: TranslatedMessageHost;
}): React.ReactElement | null {
  const { React } = BdApi;
  const [target, setTarget] = React.useState<ReplyPortalTarget | null>(null);
  const [, setDomRevision] = React.useState(0);
  const targetRef = React.useRef<ReplyPortalTarget | null>(null);

  const refMsg = host.resolveReferencedMessage(msg);
  const refId = refMsg?.id ?? "";

  const subscribeRef = React.useCallback(
    (cb: () => void) => (refId ? host.subscribeMessage(refId, cb) : () => undefined),
    [host, refId],
  );
  React.useSyncExternalStore(subscribeRef, () => (refId ? host.getMessageVersion(refId) : 0));

  React.useEffect(() => {
    const anchor = anchorRef.current;
    const msgItem = anchor?.closest('[id^="chat-messages-"]');
    if (!msgItem) return;

    const teardown = () => {
      const prev = targetRef.current;
      if (!prev) return;
      prev.replyEl.removeAttribute("data-lat-reply-hidden");
      prev.portalHost.remove();
      targetRef.current = null;
      setTarget(null);
    };

    const syncDom = () => {
      const replyEl = findReplyContentElement(msgItem);
      if (!replyEl || replyEl.querySelector('[data-lat-managed="1"]')) {
        teardown();
        return;
      }
      if (targetRef.current && targetRef.current.replyEl === replyEl) {
        if (!targetRef.current.portalHost.isConnected) {
          replyEl.insertAdjacentElement("afterend", targetRef.current.portalHost);
        }
        return;
      }
      teardown();
      const doc = replyEl.ownerDocument;
      const portalHost = doc.createElement("span");
      portalHost.className = "lat-reply-portal-host";
      portalHost.setAttribute("data-lat-reply-portal-host", "1");
      replyEl.insertAdjacentElement("afterend", portalHost);
      const next: ReplyPortalTarget = {
        replyEl,
        portalHost,
        observeNode: replyEl.parentElement ?? replyEl,
      };
      targetRef.current = next;
      setTarget(next);
    };

    syncDom();

    if (typeof MutationObserver === "undefined") {
      return teardown;
    }

    const mo = new MutationObserver(() => {
      syncDom();
      if (!host.resolveReferencedMessage(msg)) return;
      setDomRevision((n) => n + 1);
    });
    mo.observe(msgItem, { childList: true, subtree: true });

    return () => {
      mo.disconnect();
      teardown();
    };
  }, [anchorRef, host, msg]);

  React.useEffect(() => {
    if (!target || !refMsg || !refMsg.content?.trim()) return;
    host.watchMessageElement(target.observeNode, refMsg);
    return () => host.unwatchMessageElement(target.observeNode, refMsg.id);
  }, [host, refMsg, target]);

  const entry = refMsg ? host.getRenderedTranslation(refMsg) : undefined;
  const showingOriginal = refId ? host.isShowingOriginal(refId) : false;
  const ready = Boolean(
    target && refMsg && !showingOriginal && entry && entry.raw === (refMsg.content ?? ""),
  );
  const isPending = Boolean(target && refId && host.isMessagePending(refId));
  const isZh = host.isChineseLocale();
  const createPortal =
    typeof BdApi.ReactDOM?.createPortal === "function" ? BdApi.ReactDOM.createPortal : null;

  React.useEffect(() => {
    if (!target) return;
    if (ready && entry) {
      target.replyEl.setAttribute("data-lat-reply-hidden", "1");
      if (!createPortal) {
        const fallbackDiv = target.portalHost.ownerDocument.createElement("div");
        fallbackDiv.className = target.replyEl.className;
        fallbackDiv.setAttribute("data-lat-managed", "1");
        fallbackDiv.textContent = entry.text.replace(/\s*\n+\s*/g, " ");
        target.portalHost.replaceChildren(fallbackDiv);
      }
    } else {
      target.replyEl.removeAttribute("data-lat-reply-hidden");
      if (!createPortal) {
        target.portalHost.replaceChildren();
      }
    }
    return () => {
      target.replyEl.removeAttribute("data-lat-reply-hidden");
    };
  }, [createPortal, entry, ready, target]);

  if (!target || !createPortal) return null;

  if (ready && entry) {
    return createPortal(
      <div className={target.replyEl.className} data-lat-managed="1">
        {host.renderInlineReplyContent(entry)}
      </div>,
      target.portalHost,
    );
  }

  if (isPending) {
    return createPortal(
      <span
        className="lat-spinner lat-spinner-compact"
        title={isZh ? "正在翻译..." : "Translating..."}
        aria-hidden="true"
      />,
      target.portalHost,
    );
  }

  return null;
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
    <span ref={ref} data-lat-managed="1" style={{ display: "contents" }}>
      {content}
      {!compact && hasMessageReference(msg) && (
        <ReplyPreviewBridge msg={msg} anchorRef={ref} host={host} />
      )}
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
