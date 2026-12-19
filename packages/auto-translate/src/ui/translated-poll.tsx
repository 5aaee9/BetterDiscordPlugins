import type * as React from "react";
import type { DiscordMessage } from "../types/bd-api.d.ts";
import type { DisplayMode } from "../types/config.ts";
import type { SavedPollTextNode } from "../utils/poll.ts";
import {
  applyPollDomTranslations,
  extractPoll,
  restorePollDomTranslations,
} from "../utils/poll.ts";

export interface RenderedPollEntry {
  fingerprint: string;
  question: string;
  translatedQuestion: string;
  answers: Array<{ id: number; original: string; translated: string }>;
  channelId: string;
  providerName: string;
}

export interface TranslatedPollHost {
  subscribeMessage(messageId: string, callback: () => void): () => void;
  getMessageVersion(messageId: string): number;
  watchPollElement(node: Element, msg: DiscordMessage): void;
  unwatchPollElement(node: Element, messageId: string): void;
  getRenderedPoll(msg: DiscordMessage): RenderedPollEntry | undefined;
  isShowingOriginal(messageId: string): boolean;
  isMessagePending(messageId: string): boolean;
  getPollError(msg: DiscordMessage): string | undefined;
  retryPoll(msg: DiscordMessage): void;
  getDisplayMode(): DisplayMode;
  isChineseLocale(): boolean;
}

export function TranslatedPoll({
  msg,
  host,
}: {
  msg: DiscordMessage;
  host: TranslatedPollHost;
}): React.ReactElement | null {
  const { React } = BdApi;
  const id = msg.id;
  const ref = React.useRef<HTMLDivElement | null>(null);
  const savedNodesRef = React.useRef<Map<Text, SavedPollTextNode>>(new Map());
  const [inPlaceApplied, setInPlaceApplied] = React.useState(false);

  const subscribe = React.useCallback(
    (cb: () => void) => host.subscribeMessage(id, cb),
    [host, id],
  );
  React.useSyncExternalStore(subscribe, () => host.getMessageVersion(id));

  React.useEffect(() => {
    const node = ref.current?.parentElement ?? ref.current?.closest('[id^="chat-messages-"]');
    if (!node) return;
    host.watchPollElement(node, msg);
    return () => host.unwatchPollElement(node, id);
  }, [host, id, msg]);

  const extracted = extractPoll(msg.poll);
  const entry = host.getRenderedPoll(msg);
  const showingOriginal = host.isShowingOriginal(id);
  const displayMode = host.getDisplayMode();
  const ready =
    !showingOriginal &&
    entry !== undefined &&
    extracted !== null &&
    entry.fingerprint === extracted.fingerprint;

  React.useEffect(() => {
    const container = ref.current?.parentElement;
    if (!ready || !entry || displayMode === "bilingual" || !container) {
      restorePollDomTranslations(savedNodesRef.current);
      setInPlaceApplied(false);
      return;
    }

    const replacements = new Map<string, string>();
    if (entry.question && entry.translatedQuestion && entry.translatedQuestion !== entry.question) {
      replacements.set(entry.question, entry.translatedQuestion);
    }
    for (const ans of entry.answers) {
      if (ans.original && ans.translated && ans.translated !== ans.original) {
        replacements.set(ans.original, ans.translated);
      }
    }

    let applying = false;
    const syncDom = () => {
      if (applying || !ref.current?.parentElement) return;
      applying = true;
      try {
        const matched = applyPollDomTranslations(
          ref.current.parentElement,
          ref.current,
          replacements,
          savedNodesRef.current,
        );
        setInPlaceApplied(matched > 0);
      } finally {
        applying = false;
      }
    };

    syncDom();

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        syncDom();
      });
      observer.observe(container, { childList: true, subtree: true, characterData: true });
    }

    return () => {
      observer?.disconnect();
      restorePollDomTranslations(savedNodesRef.current);
    };
  }, [displayMode, entry, ready]);

  const isPending = host.isMessagePending(id);
  const error = isPending ? undefined : host.getPollError(msg);
  const isZh = host.isChineseLocale();

  const showCard = ready && entry !== undefined && (displayMode === "bilingual" || !inPlaceApplied);
  const showInlineBadge = ready && entry !== undefined && !showCard;

  return (
    <div ref={ref} className="lat-poll-root">
      {isPending && (
        <span className="lat-loading" title={isZh ? "正在翻译投票..." : "Translating poll..."}>
          <span className="lat-spinner" aria-hidden="true" />
          <span>{isZh ? "投票翻译中..." : "Translating poll..."}</span>
        </span>
      )}
      {error && (
        <span className="lat-error" title={error}>
          <span className="lat-error-text">
            {isZh ? `投票翻译失败: ${error}` : `Poll translation failed: ${error}`}
          </span>
          <button
            type="button"
            className="lat-retry-btn"
            onClick={(e) => {
              e.stopPropagation();
              host.retryPoll(msg);
            }}
          >
            {isZh ? "重试" : "Retry"}
          </button>
        </span>
      )}
      {showInlineBadge && (
        <span className="lat-poll-badge">
          {isZh ? `已翻译 (${entry.providerName})` : `Translated (${entry.providerName})`}
        </span>
      )}
      {showCard && (
        <div className="lat-bilingual-trans lat-poll-card">
          {entry.translatedQuestion && (
            <div className="lat-poll-card-q">{entry.translatedQuestion}</div>
          )}
          {entry.answers.length > 0 && (
            <ul className="lat-poll-card-answers">
              {entry.answers.map((ans) => (
                <li key={ans.id}>{ans.translated || ans.original}</li>
              ))}
            </ul>
          )}
          <div className="lat-poll-badge">({entry.providerName})</div>
        </div>
      )}
    </div>
  );
}
