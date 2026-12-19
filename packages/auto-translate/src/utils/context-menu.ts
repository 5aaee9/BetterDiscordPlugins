import type * as React from "react";
import type { BdContextMenuItem } from "../types/bd-api.d.ts";

interface ReactLikeElement {
  props?: {
    id?: string;
    navId?: string;
    children?: unknown;
  };
}

function treeContainsId(node: unknown, targetIds: ReadonlySet<string>): boolean {
  if (!node) return false;
  if (Array.isArray(node)) {
    return node.some((child) => treeContainsId(child, targetIds));
  }
  if (typeof node === "object") {
    const el = node as ReactLikeElement;
    if (typeof el.props?.id === "string" && targetIds.has(el.props.id)) {
      return true;
    }
    if (el.props?.children !== undefined) {
      return treeContainsId(el.props.children, targetIds);
    }
  }
  return false;
}

/**
 * BetterDiscord's MenuPatcher may pass either the `<Menu navId="...">` element itself
 * or a wrapper element whose `props.children` is `<Menu navId="...">`.
 * Locate the Menu element's mutable children array in either shape.
 */
export function findMenuChildrenArray(tree: unknown, depth = 0): unknown[] | null {
  if (!tree || typeof tree !== "object" || depth > 4) return null;
  const el = tree as ReactLikeElement;
  const props = el.props;
  if (!props) return null;

  if (typeof props.navId === "string") {
    if (Array.isArray(props.children)) return props.children;
    if (props.children !== undefined && props.children !== null) {
      props.children = [props.children];
      return props.children as unknown[];
    }
    props.children = [];
    return props.children as unknown[];
  }

  if (props.children && typeof props.children === "object" && !Array.isArray(props.children)) {
    const nested = findMenuChildrenArray(props.children, depth + 1);
    if (nested) return nested;
  }

  if (Array.isArray(props.children)) {
    for (const child of props.children) {
      if (child && typeof child === "object") {
        const childEl = child as ReactLikeElement;
        if (typeof childEl.props?.navId === "string") {
          return findMenuChildrenArray(childEl, depth + 1);
        }
      }
    }
    return props.children;
  }

  return null;
}

const MESSAGE_ANCHOR_IDS = new Set(["report", "devmode-copy-id"]);
const MESSAGE_OWN_IDS = new Set(["lat-toggle-original", "lat-retranslate-message"]);

const SCOPE_ANCHOR_IDS = new Set([
  "devmode-copy-id",
  "leave-guild",
  "delete-channel",
  "delete-thread",
]);
const SCOPE_OWN_IDS = new Set([
  "lat-guild-allow",
  "lat-guild-deny",
  "lat-guild-reset",
  "lat-channel-allow",
  "lat-channel-deny",
  "lat-channel-reset",
]);

function spliceBeforeAnchor(
  list: unknown[],
  groupElements: readonly React.ReactElement[],
  anchorIds: ReadonlySet<string>,
): boolean {
  for (let i = 0; i < list.length; i++) {
    const child = list[i];
    if (Array.isArray(child)) {
      if (spliceBeforeAnchor(child, groupElements, anchorIds)) return true;
      continue;
    }
    if (treeContainsId(child, anchorIds)) {
      list.splice(i, 0, ...groupElements);
      return true;
    }
  }
  return false;
}

export function insertContextMenuGroup(
  tree: unknown,
  groupElements: readonly React.ReactElement[],
  options: { anchorIds: ReadonlySet<string>; ownIds: ReadonlySet<string> },
): boolean {
  if (groupElements.length === 0) return false;
  const children = findMenuChildrenArray(tree);
  if (!children) return false;
  if (treeContainsId(children, options.ownIds)) return false;

  if (!spliceBeforeAnchor(children, groupElements, options.anchorIds)) {
    children.push(...groupElements);
  }
  return true;
}

/**
 * Insert a MenuGroup into Discord's message context menu right before the
 * Report / Copy Message ID group (or at the end if neither anchor exists).
 */
export function insertMessageContextMenuGroup(
  tree: unknown,
  groupElements: readonly React.ReactElement[],
): boolean {
  return insertContextMenuGroup(tree, groupElements, {
    anchorIds: MESSAGE_ANCHOR_IDS,
    ownIds: MESSAGE_OWN_IDS,
  });
}

/**
 * Insert a MenuGroup into Discord's server / channel / thread context menu right
 * before destructive or Copy ID groups (or at the end if none exist).
 */
export function insertScopeContextMenuGroup(
  tree: unknown,
  groupElements: readonly React.ReactElement[],
): boolean {
  return insertContextMenuGroup(tree, groupElements, {
    anchorIds: SCOPE_ANCHOR_IDS,
    ownIds: SCOPE_OWN_IDS,
  });
}

export function buildContextMenuGroup(items: BdContextMenuItem[]): React.ReactElement[] {
  const cm = BdApi.ContextMenu;
  if (!cm || items.length === 0) return [];
  if (cm.Group && typeof cm.buildItem === "function") {
    const builtItems = items.map((item) => cm.buildItem(item));
    return [BdApi.React.createElement(cm.Group, { key: "lat-menu-group" }, ...builtItems)];
  }
  if (typeof cm.buildMenuChildren === "function") {
    return cm.buildMenuChildren([{ type: "group", items }]);
  }
  return items.map((item) => cm.buildItem(item));
}
