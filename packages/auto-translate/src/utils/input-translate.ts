export interface KeyDownLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export interface DiscordComponentDispatch {
  dispatchToLastSubscribed?: (event: string, payload?: Record<string, unknown>) => void;
  dispatch?: (event: string, payload?: Record<string, unknown>) => void;
  subscribe?: (...args: unknown[]) => unknown;
  hasSubscribers?: (event: string) => boolean;
  emitter?: {
    _events?: Record<string, unknown>;
  };
}

interface SlatePoint {
  path: number[];
  offset: number;
}

interface SlateNode {
  type?: string;
  text?: string;
  rawText?: string;
  userId?: string;
  channelId?: string;
  roleId?: string;
  emoji?: { emojiId?: string; id?: string; name?: string; animated?: boolean; surrogate?: string };
  children?: SlateNode[];
}

interface SlateEditorLike {
  children: SlateNode[];
  selection?: { anchor: SlatePoint; focus: SlatePoint } | null;
  apply: (op: Record<string, unknown>) => void;
  insertText: (text: string) => void;
  deleteFragment?: () => void;
  deleteBackward?: (unit?: string) => void;
  insertBreak?: () => void;
}

const DEFAULT_TRIPLE_SPACE_INTERVAL_MS = 500;
const DEFAULT_REQUIRED_PRESSES = 3;

export class TripleSpaceDetector {
  private readonly maxIntervalMs: number;
  private readonly requiredPresses: number;
  private count = 0;
  private lastTimestamp = 0;
  private lastTarget: EventTarget | null = null;

  constructor(options: { maxIntervalMs?: number; requiredPresses?: number } = {}) {
    this.maxIntervalMs = options.maxIntervalMs ?? DEFAULT_TRIPLE_SPACE_INTERVAL_MS;
    this.requiredPresses = options.requiredPresses ?? DEFAULT_REQUIRED_PRESSES;
  }

  reset(): void {
    this.count = 0;
    this.lastTimestamp = 0;
    this.lastTarget = null;
  }

  recordKeyDown(event: KeyDownLike, target: EventTarget | null, now = Date.now()): boolean {
    // Never count IME composition commits (e.g., Chinese/Japanese Space to pick candidate).
    if (event.isComposing || event.keyCode === 229) {
      this.reset();
      return false;
    }

    const isSpace = event.key === " " || event.code === "Space";
    const hasModifier = Boolean(event.ctrlKey || event.altKey || event.metaKey || event.shiftKey);

    if (!isSpace || hasModifier || event.repeat) {
      this.reset();
      return false;
    }

    if (target !== this.lastTarget || now - this.lastTimestamp > this.maxIntervalMs) {
      this.count = 1;
    } else {
      this.count += 1;
    }

    this.lastTarget = target;
    this.lastTimestamp = now;

    if (this.count >= this.requiredPresses) {
      this.reset();
      return true;
    }

    return false;
  }
}

export function stripTriggerSpaces(text: string): string {
  return text.replace(/ +$/, "");
}

export function findChatEditorElement(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== "object") return null;
  const el = target as Partial<HTMLElement>;
  if (typeof el.closest !== "function") return null;

  const slateEl = el.closest('[data-slate-editor="true"][role="textbox"]');
  if (!slateEl) return null;

  // Exclude Discord search inputs.
  if (slateEl.closest('[class*="searchBar"]')) return null;

  return slateEl as HTMLElement;
}

export function isMainChannelComposer(editorEl: HTMLElement): boolean {
  if (editorEl.closest('[id^="chat-messages-"]')) return false;
  if (editorEl.closest('[class*="threadSidebar"], [class*="chatLayerWrapper"]')) return false;
  return Boolean(editorEl.closest('[class*="channelTextArea"], [class*="form_"]'));
}

function isSlateEditor(value: unknown): value is SlateEditorLike {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    Array.isArray(v.children) && typeof v.apply === "function" && typeof v.insertText === "function"
  );
}

function findSlateEditorFromFiber(editorEl: HTMLElement): SlateEditorLike | null {
  const rec = editorEl as unknown as Record<string, unknown>;
  const fiberKey = Object.keys(rec).find(
    (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
  );
  if (!fiberKey) return null;

  let fiber = rec[fiberKey] as
    | {
        memoizedProps?: Record<string, unknown>;
        stateNode?: Record<string, unknown>;
        return?: unknown;
      }
    | null
    | undefined;

  let steps = 0;
  while (fiber && steps < 40) {
    const props = fiber.memoizedProps;
    if (props) {
      if (isSlateEditor(props.editor)) return props.editor;
      const val = props.value as Record<string, unknown> | undefined;
      if (val && isSlateEditor(val.editor)) return val.editor;
    }
    const stateNode = fiber.stateNode;
    if (stateNode && isSlateEditor(stateNode.editor)) {
      return stateNode.editor;
    }
    fiber = fiber.return as typeof fiber;
    steps++;
  }

  return null;
}

function serializeSlateNode(node: SlateNode): string {
  if (typeof node.rawText === "string") return node.rawText;
  if (typeof node.text === "string") return node.text;
  if (node.type === "userMention" && node.userId) return `<@${node.userId}>`;
  if (node.type === "channelMention" && node.channelId) return `<#${node.channelId}>`;
  if (node.type === "roleMention" && node.roleId) return `<@&${node.roleId}>`;
  if (node.type === "customEmoji" && node.emoji) {
    const id = node.emoji.emojiId ?? node.emoji.id;
    const name = node.emoji.name ?? "emoji";
    if (id) return `<${node.emoji.animated ? "a" : ""}:${name}:${id}>`;
  }
  if (node.type === "emoji" && node.emoji?.surrogate) return node.emoji.surrogate;
  if (Array.isArray(node.children)) {
    return node.children.map(serializeSlateNode).join("");
  }
  return "";
}

/**
 * Read the live text of a Discord Slate chat editor.
 * Prefers the live Slate fiber tree and DOM text over Discord's debounced DraftStore
 * so rapid back-to-back edits or translations never read stale drafts.
 */
export function readChatEditorText(editorEl: HTMLElement, draftFallback?: string | null): string {
  const slateEditor = findSlateEditorFromFiber(editorEl);
  if (slateEditor && Array.isArray(slateEditor.children)) {
    const serialized = slateEditor.children
      .map(serializeSlateNode)
      .join("\n")
      .replace(/\uFEFF/g, "");
    if (serialized) return serialized;
  }

  const domText = (editorEl.innerText || editorEl.textContent || "").replace(/\uFEFF/g, "");
  if (domText) return domText;

  if (typeof draftFallback === "string" && draftFallback.trim()) {
    return draftFallback.replace(/\uFEFF/g, "");
  }

  return "";
}

function selectAllInElement(editorEl: HTMLElement): void {
  editorEl.focus();
  const doc = editorEl.ownerDocument;
  const win = doc?.defaultView;
  if (win && doc) {
    const selection = win.getSelection();
    if (selection) {
      const range = doc.createRange();
      range.selectNodeContents(editorEl);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
}

function waitForEditorCommit(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function findFirstLeafPath(nodes: readonly SlateNode[], prefix: number[] = []): SlatePoint | null {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (typeof node.text === "string") {
      return { path: [...prefix, i], offset: 0 };
    }
    if (Array.isArray(node.children)) {
      const found = findFirstLeafPath(node.children, [...prefix, i]);
      if (found) return found;
    }
  }
  return null;
}

function findLastLeafPath(nodes: readonly SlateNode[], prefix: number[] = []): SlatePoint | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (typeof node.text === "string") {
      return { path: [...prefix, i], offset: node.text.length };
    }
    if (Array.isArray(node.children)) {
      const found = findLastLeafPath(node.children, [...prefix, i]);
      if (found) return found;
    }
  }
  return null;
}

function normalizedCompare(text: string): string {
  return text
    .replace(/\uFEFF/g, "")
    .replace(/\r\n/g, "\n")
    .trim();
}

const DISCORD_TOKEN_RE = /<a?:[a-zA-Z0-9_]+:\d+>|<@!?&?\d+>|<#\d+>/;

function isReplacementApplied(
  editorEl: HTMLElement,
  nextText: string,
  targetNorm: string,
  beforeNorm: string,
): boolean {
  const current = normalizedCompare(readChatEditorText(editorEl));
  if (current === targetNorm) return true;
  // If Discord converted raw mention/emoji syntax into rendered pills and Slate fiber
  // was unavailable, accept non-empty updated content rather than overwriting it again.
  if (DISCORD_TOKEN_RE.test(nextText) && current.length > 0 && current !== beforeNorm) {
    return true;
  }
  return false;
}

/**
 * Clear all text in a Discord Slate chat editor and wait for React/Slate to commit.
 */
export async function clearChatEditorText(
  editorEl: HTMLElement,
  options: {
    componentDispatch?: DiscordComponentDispatch | null;
    isMainComposer: boolean;
  },
): Promise<boolean> {
  const { componentDispatch, isMainComposer } = options;
  if (normalizedCompare(readChatEditorText(editorEl)).length === 0) {
    return true;
  }

  editorEl.focus();

  // Strategy 1: Discord native ComponentDispatch CLEAR_TEXT for the main composer.
  if (
    isMainComposer &&
    componentDispatch?.dispatchToLastSubscribed &&
    componentDispatch.hasSubscribers?.("CLEAR_TEXT")
  ) {
    try {
      componentDispatch.dispatchToLastSubscribed("CLEAR_TEXT");
      await waitForEditorCommit();
      if (normalizedCompare(readChatEditorText(editorEl)).length === 0) {
        return true;
      }
    } catch {
      // Fall through to DOM delete.
    }
  }

  // Strategy 2: Select all inside editorEl + native delete command.
  try {
    selectAllInElement(editorEl);
    const doc = editorEl.ownerDocument;
    if (doc && typeof doc.execCommand === "function") {
      doc.execCommand("delete", false);
      await waitForEditorCommit();
      if (normalizedCompare(readChatEditorText(editorEl)).length === 0) {
        return true;
      }
    }
  } catch {
    // Fall through to Slate fiber delete.
  }

  // Strategy 3: Direct Slate editor deletion via React Fiber.
  const slateEditor = findSlateEditorFromFiber(editorEl);
  if (slateEditor) {
    try {
      const start = findFirstLeafPath(slateEditor.children);
      const end = findLastLeafPath(slateEditor.children);
      if (start && end) {
        slateEditor.apply({
          type: "set_selection",
          properties: slateEditor.selection ?? null,
          newProperties: { anchor: start, focus: end },
        });
        slateEditor.deleteFragment?.();
        await waitForEditorCommit();
        if (normalizedCompare(readChatEditorText(editorEl)).length === 0) {
          return true;
        }
      }
    } catch {
      return false;
    }
  }

  return normalizedCompare(readChatEditorText(editorEl)).length === 0;
}

/**
 * Safely remove trailing spaces inserted by the triple-space trigger without clearing
 * or rewriting the rest of the draft (used when input is already in the target language).
 */
export async function removeTrailingTriggerSpaces(
  editorEl: HTMLElement,
  maxSpaces = 2,
): Promise<void> {
  editorEl.focus();
  const slateEditor = findSlateEditorFromFiber(editorEl);
  const doc = editorEl.ownerDocument;
  const baseTrimmed = normalizedCompare(readChatEditorText(editorEl));
  if (!baseTrimmed) return;

  for (let i = 0; i < maxSpaces; i++) {
    const current = readChatEditorText(editorEl);
    if (!current.endsWith(" ")) break;

    if (slateEditor?.deleteBackward) {
      try {
        slateEditor.deleteBackward("character");
      } catch {
        break;
      }
    } else if (doc && typeof doc.execCommand === "function") {
      try {
        doc.execCommand("delete", false);
      } catch {
        break;
      }
    } else {
      break;
    }

    await waitForEditorCommit();
    if (normalizedCompare(readChatEditorText(editorEl)) !== baseTrimmed) {
      break;
    }
  }
}

export async function replaceChatEditorText(
  editorEl: HTMLElement,
  nextText: string,
  options: {
    componentDispatch?: DiscordComponentDispatch | null;
    isMainComposer: boolean;
  },
): Promise<boolean> {
  const targetNorm = normalizedCompare(nextText);
  const beforeNorm = normalizedCompare(readChatEditorText(editorEl));
  const { componentDispatch, isMainComposer } = options;

  editorEl.focus();

  // Strategy 1: Discord's native ComponentDispatch CLEAR_TEXT + INSERT_TEXT for the main composer.
  // Wait for React/Slate to commit between CLEAR_TEXT and INSERT_TEXT so INSERT_TEXT does not
  // race with CLEAR_TEXT or run against a nulled selection.
  if (
    isMainComposer &&
    componentDispatch?.dispatchToLastSubscribed &&
    componentDispatch.hasSubscribers?.("INSERT_TEXT") &&
    (beforeNorm.length === 0 || componentDispatch.hasSubscribers?.("CLEAR_TEXT"))
  ) {
    try {
      if (beforeNorm.length > 0) {
        componentDispatch.dispatchToLastSubscribed("CLEAR_TEXT");
        await waitForEditorCommit();
      }
      selectAllInElement(editorEl);
      componentDispatch.dispatchToLastSubscribed("INSERT_TEXT", {
        rawText: nextText,
        plainText: nextText,
      });
      await waitForEditorCommit();
      if (isReplacementApplied(editorEl, nextText, targetNorm, beforeNorm)) {
        return true;
      }
    } catch {
      // Fall through to selection-based strategies.
    }
  }

  // Strategy 2: Select all inside editorEl + Chromium native execCommand("insertText"), which triggers Slate's
  // beforeinput handler and works in main composer, threads, DMs, and inline message edit boxes.
  try {
    selectAllInElement(editorEl);
    const doc = editorEl.ownerDocument;
    if (doc && typeof doc.execCommand === "function") {
      doc.execCommand("insertText", false, nextText);
      await waitForEditorCommit();
      if (isReplacementApplied(editorEl, nextText, targetNorm, beforeNorm)) {
        return true;
      }
    }
  } catch {
    // Fall through to ComponentDispatch INSERT_TEXT / direct Slate fallback.
  }

  // Strategy 3: Select all + ComponentDispatch INSERT_TEXT (when CLEAR_TEXT was unavailable).
  if (
    isMainComposer &&
    componentDispatch?.dispatchToLastSubscribed &&
    componentDispatch.hasSubscribers?.("INSERT_TEXT")
  ) {
    try {
      selectAllInElement(editorEl);
      componentDispatch.dispatchToLastSubscribed("INSERT_TEXT", {
        rawText: nextText,
        plainText: nextText,
      });
      await waitForEditorCommit();
      if (isReplacementApplied(editorEl, nextText, targetNorm, beforeNorm)) {
        return true;
      }
    } catch {
      // Fall through to direct Slate editor mutation.
    }
  }

  // Strategy 4: Direct Slate editor API via React Fiber.
  const slateEditor = findSlateEditorFromFiber(editorEl);
  if (slateEditor) {
    try {
      const start = findFirstLeafPath(slateEditor.children);
      const end = findLastLeafPath(slateEditor.children);
      const hasExistingText = normalizedCompare(readChatEditorText(editorEl)).length > 0;
      if (start && end && hasExistingText) {
        slateEditor.apply({
          type: "set_selection",
          properties: slateEditor.selection ?? null,
          newProperties: { anchor: start, focus: end },
        });
        slateEditor.deleteFragment?.();
        await waitForEditorCommit();
      } else if (start) {
        slateEditor.apply({
          type: "set_selection",
          properties: slateEditor.selection ?? null,
          newProperties: { anchor: start, focus: start },
        });
      }
      const lines = nextText.replace(/\r\n/g, "\n").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (i > 0) slateEditor.insertBreak?.();
        if (lines[i]) slateEditor.insertText(lines[i]!);
      }
      await waitForEditorCommit();
      return isReplacementApplied(editorEl, nextText, targetNorm, beforeNorm);
    } catch {
      return false;
    }
  }

  return false;
}
