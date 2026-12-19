import type * as React from "react";
import { describe, expect, it } from "vitest";
import type { DiscordChannel } from "../src/types/bd-api.d.ts";
import { normalizeSettings } from "../src/types/config.ts";
import {
  findMenuChildrenArray,
  insertMessageContextMenuGroup,
  insertScopeContextMenuGroup,
} from "../src/utils/context-menu.ts";
import {
  isChannelAutoTranslateEnabled,
  isGuildAutoTranslateEnabled,
  isThreadChannel,
  setChannelRule,
  setGuildRule,
} from "../src/utils/rules.ts";

function makeElement(
  id: string | undefined,
  children?: unknown,
  extra: Record<string, unknown> = {},
): React.ReactElement {
  return {
    type: "div",
    key: id ?? null,
    props: {
      ...(id ? { id } : {}),
      ...extra,
      ...(children !== undefined ? { children } : {}),
    },
  } as unknown as React.ReactElement;
}

describe("Message context menu insertion", () => {
  it("inserts our group right before the report group in a direct Menu tree", () => {
    const copyGroup = makeElement(undefined, [makeElement("copy-text"), makeElement("tts")]);
    const reportGroup = makeElement(undefined, [makeElement("report")]);
    const devGroup = makeElement(undefined, [makeElement("devmode-copy-id")]);
    const tree = makeElement(undefined, [copyGroup, reportGroup, devGroup], { navId: "message" });

    const ourGroup = makeElement(undefined, [
      makeElement("lat-toggle-original"),
      makeElement("lat-retranslate-message"),
    ]);

    expect(insertMessageContextMenuGroup(tree, [ourGroup])).toBe(true);
    const children = findMenuChildrenArray(tree)!;
    expect(children).toEqual([copyGroup, ourGroup, reportGroup, devGroup]);

    // Calling again is a no-op (prevents duplicates on re-render).
    expect(insertMessageContextMenuGroup(tree, [ourGroup])).toBe(false);
    expect(children).toHaveLength(4);
  });

  it("handles wrapper elements around <Menu navId='message'> (BetterDiscord patchRecursive shape)", () => {
    const actionsGroup = makeElement(undefined, [makeElement("copy-link"), makeElement("tts")]);
    const reportGroup = makeElement(undefined, [makeElement("report")]);
    const innerMenu = makeElement(undefined, [actionsGroup, reportGroup], { navId: "message" });
    const wrappedTree = makeElement(undefined, innerMenu);

    const ourGroup = makeElement(undefined, [makeElement("lat-toggle-original")]);
    expect(insertMessageContextMenuGroup(wrappedTree, [ourGroup])).toBe(true);
    expect(findMenuChildrenArray(wrappedTree)).toEqual([actionsGroup, ourGroup, reportGroup]);
  });

  it("handles nested group arrays and falls back to appending when no anchor exists", () => {
    const replyGroup = makeElement(undefined, [makeElement("reply")]);
    const devGroup = makeElement(undefined, [makeElement("devmode-copy-id")]);
    const nested = [replyGroup, devGroup];
    const tree = makeElement(undefined, [nested], { navId: "message" });

    const ourGroup = makeElement(undefined, [makeElement("lat-retranslate-message")]);
    expect(insertMessageContextMenuGroup(tree, [ourGroup])).toBe(true);
    expect(nested).toEqual([replyGroup, ourGroup, devGroup]);

    const simpleTree = makeElement(undefined, [replyGroup], { navId: "message-actions" });
    expect(insertMessageContextMenuGroup(simpleTree, [ourGroup])).toBe(true);
    expect(findMenuChildrenArray(simpleTree)).toEqual([replyGroup, ourGroup]);
  });

  it("inserts server and channel/thread scope groups before destructive or Copy ID anchors", () => {
    const muteGroup = makeElement(undefined, [makeElement("mute-guild")]);
    const leaveGroup = makeElement(undefined, [makeElement("leave-guild")]);
    const guildTree = makeElement(undefined, [muteGroup, leaveGroup], { navId: "guild-context" });
    const guildItems = makeElement(undefined, [
      makeElement("lat-guild-allow"),
      makeElement("lat-guild-deny"),
    ]);

    expect(insertScopeContextMenuGroup(guildTree, [guildItems])).toBe(true);
    expect(findMenuChildrenArray(guildTree)).toEqual([muteGroup, guildItems, leaveGroup]);
    expect(insertScopeContextMenuGroup(guildTree, [guildItems])).toBe(false);

    const editGroup = makeElement(undefined, [makeElement("edit-thread")]);
    const deleteGroup = makeElement(undefined, [makeElement("delete-thread")]);
    const threadTree = makeElement(undefined, [editGroup, deleteGroup], {
      navId: "thread-context",
    });
    const threadItems = makeElement(undefined, [makeElement("lat-channel-allow")]);
    expect(insertScopeContextMenuGroup(threadTree, [threadItems])).toBe(true);
    expect(findMenuChildrenArray(threadTree)).toEqual([editGroup, threadItems, deleteGroup]);
  });
});

describe("Settings migration and auto-translate scope precedence", () => {
  it("defaults to no auto-translate, right-click replace mode, and migrates legacy settings", () => {
    const fresh = normalizeSettings(undefined);
    expect(fresh.version).toBe(3);
    expect(fresh.displayMode).toBe("replace");
    expect(fresh.defaultAutoTranslate).toBe(false);
    expect(fresh.guildRules).toEqual({});
    expect(fresh.channelRules).toEqual({});

    const migratedV1 = normalizeSettings({
      version: 1,
      displayMode: "replace-hover",
      disabledGuildIds: ["g-muted"],
    });
    expect(migratedV1.version).toBe(3);
    expect(migratedV1.displayMode).toBe("replace");
    expect(migratedV1.defaultAutoTranslate).toBe(false);
    expect(migratedV1.guildRules).toEqual({ "g-muted": "deny" });

    const explicitV2Hover = normalizeSettings({ version: 2, displayMode: "replace-hover" });
    expect(explicitV2Hover.displayMode).toBe("replace-hover");

    const bilingual = normalizeSettings({ version: 1, displayMode: "bilingual" });
    expect(bilingual.displayMode).toBe("bilingual");
  });

  it("enforces thread > parent channel > server > global default precedence", () => {
    const guildId = "guild-1";
    const category: DiscordChannel = { id: "cat-1", guild_id: guildId, type: 4 };
    const textChannel: DiscordChannel = {
      id: "chan-1",
      guild_id: guildId,
      parent_id: category.id,
      type: 0,
    };
    const thread: DiscordChannel = {
      id: "thread-1",
      guild_id: guildId,
      parent_id: textChannel.id,
      type: 11,
    };
    const dmChannel: DiscordChannel = {
      id: "dm-1",
      type: 1,
      isPrivate: () => true,
    };
    const channels = new Map<string, DiscordChannel>([
      [category.id, category],
      [textChannel.id, textChannel],
      [thread.id, thread],
      [dmChannel.id, dmChannel],
    ]);
    const lookup = (id: string) => channels.get(id);

    expect(isThreadChannel(thread)).toBe(true);
    expect(isThreadChannel(textChannel)).toBe(false);

    // 1. Default off: nothing auto-translates.
    let settings = normalizeSettings(undefined);
    expect(isGuildAutoTranslateEnabled(guildId, settings)).toBe(false);
    expect(isChannelAutoTranslateEnabled(textChannel, settings, lookup)).toBe(false);
    expect(isChannelAutoTranslateEnabled(thread, settings, lookup)).toBe(false);
    expect(isChannelAutoTranslateEnabled(dmChannel, settings, lookup)).toBe(false);

    // 2. Deny whole server, but allow a specific thread -> thread STILL translates!
    settings = {
      ...settings,
      guildRules: setGuildRule(settings.guildRules, guildId, "deny"),
      channelRules: setChannelRule(settings.channelRules, thread.id, "allow"),
    };
    expect(isGuildAutoTranslateEnabled(guildId, settings)).toBe(false);
    expect(isChannelAutoTranslateEnabled(textChannel, settings, lookup)).toBe(false);
    expect(isChannelAutoTranslateEnabled(thread, settings, lookup)).toBe(true);

    // 3. Allow whole server, but deny a specific thread -> channel translates, thread does NOT.
    settings = {
      ...settings,
      guildRules: setGuildRule(settings.guildRules, guildId, "allow"),
      channelRules: setChannelRule(settings.channelRules, thread.id, "deny"),
    };
    expect(isChannelAutoTranslateEnabled(textChannel, settings, lookup)).toBe(true);
    expect(isChannelAutoTranslateEnabled(thread, settings, lookup)).toBe(false);

    // 4. Clearing thread override falls back to parent channel / server rule.
    settings = {
      ...settings,
      channelRules: setChannelRule(settings.channelRules, thread.id, undefined),
    };
    expect(isChannelAutoTranslateEnabled(thread, settings, lookup)).toBe(true);

    // 5. Parent channel override overrides server rule and propagates to child threads.
    settings = {
      ...settings,
      guildRules: setGuildRule(settings.guildRules, guildId, "deny"),
      channelRules: setChannelRule(settings.channelRules, textChannel.id, "allow"),
    };
    expect(isChannelAutoTranslateEnabled(textChannel, settings, lookup)).toBe(true);
    expect(isChannelAutoTranslateEnabled(thread, settings, lookup)).toBe(true);

    // 6. Explicit thread deny overrides parent channel allow.
    settings = {
      ...settings,
      channelRules: setChannelRule(settings.channelRules, thread.id, "deny"),
    };
    expect(isChannelAutoTranslateEnabled(textChannel, settings, lookup)).toBe(true);
    expect(isChannelAutoTranslateEnabled(thread, settings, lookup)).toBe(false);
  });
});
