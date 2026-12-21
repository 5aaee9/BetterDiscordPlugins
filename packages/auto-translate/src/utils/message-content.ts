import type * as React from "react";
import type { DiscordMessage } from "../types/bd-api.d.ts";

export interface ExtractedMessageContentParts {
  orig: React.ReactNode;
  extras: React.ReactNode[];
}

function getElementClassName(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const props = (node as { props?: Record<string, unknown> }).props;
  return typeof props?.className === "string" ? props.className : "";
}

function hasParsedProp(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const props = (node as { props?: Record<string, unknown> }).props;
  return Boolean(props && "parsed" in props);
}

function isEditedOrIconElement(node: unknown, editedClassName?: string): boolean {
  const cls = getElementClassName(node);
  if (!cls) return false;
  if (editedClassName && cls.includes(editedClassName)) return true;
  if (/\bedited\b|edited_/i.test(cls)) return true;
  if (/leadingIcon|Icon_/i.test(cls)) return true;
  return false;
}

export function isReplyPreviewElement(propsClassName?: string, retClassName?: string): boolean {
  return Boolean(
    propsClassName?.includes("repliedTextContent") || retClassName?.includes("repliedTextContent"),
  );
}

/**
 * Extract the primary message text node (`orig`) and sibling nodes (`extras`, such as
 * the "(edited)" indicator) from Discord's `MessageContent` return element children.
 *
 * Handles:
 * - Standard Discord message arrays `[parsedArray, editedSpan]`
 * - Late-2026 Discord wrapper elements carrying a `parsed` prop
 * - Reply preview elements (`repliedTextContent`) where Discord passes a string,
 *   a plain `<span>`, or a single non-array child
 */
export function extractMessageContentParts(
  children: unknown,
  propContent: unknown,
  isReplyPreview: boolean,
  editedClassName?: string,
): ExtractedMessageContentParts | null {
  if (Array.isArray(children)) {
    const kids = children as React.ReactNode[];

    // 1. Exact match against the `content` prop passed into MessageContent.
    let idx =
      propContent !== undefined && propContent !== null
        ? kids.indexOf(propContent as React.ReactNode)
        : -1;

    // 2. Classic parsed content array.
    if (idx < 0) {
      idx = kids.findIndex((c) => Array.isArray(c));
    }

    // 3. Discord (late Nov 2026+) wrapper element carrying a `parsed` prop.
    if (idx < 0) {
      idx = kids.findIndex((c) => hasParsedProp(c));
    }

    // 4. Reply previews often render a plain string or a single <span> without `parsed`.
    if (idx < 0 && isReplyPreview) {
      idx = kids.findIndex(
        (c) =>
          c !== null &&
          c !== undefined &&
          typeof c !== "boolean" &&
          !isEditedOrIconElement(c, editedClassName),
      );
    }

    if (idx < 0) return null;

    return {
      orig: kids[idx],
      extras: kids.filter((_, j) => j !== idx),
    };
  }

  // Single non-array child (common when JSX emits `jsx()` for reply previews without `edited`).
  if (children !== null && children !== undefined && typeof children !== "boolean") {
    if (isReplyPreview || hasParsedProp(children)) {
      return {
        orig: children as React.ReactNode,
        extras: [],
      };
    }
  }

  return null;
}

export function hasMessageReference(msg: DiscordMessage): boolean {
  return Boolean(
    msg.referenced_message ||
    msg.referencedMessage ||
    msg.messageReference?.message_id ||
    msg.message_reference?.message_id,
  );
}
