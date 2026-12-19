import type { DiscordChannel } from "../types/bd-api.d.ts";
import type { PluginSettings, TranslationRule } from "../types/config.ts";

// Discord channel types for threads (NewsThread = 10, PublicThread = 11, PrivateThread = 12).
const THREAD_CHANNEL_TYPES = new Set([10, 11, 12]);

export function isThreadChannel(channel: DiscordChannel | null | undefined): boolean {
  if (!channel) return false;
  if (typeof channel.isThread === "function") return Boolean(channel.isThread());
  return typeof channel.type === "number" && THREAD_CHANNEL_TYPES.has(channel.type);
}

export function isGuildAutoTranslateEnabled(
  guildId: string,
  settings: Pick<PluginSettings, "defaultAutoTranslate" | "guildRules">,
): boolean {
  const rule = settings.guildRules[guildId];
  if (rule === "allow") return true;
  if (rule === "deny") return false;
  return settings.defaultAutoTranslate;
}

export type ChannelLookup = (channelId: string) => DiscordChannel | undefined;

/**
 * Resolve whether auto-translation is enabled for a channel or thread.
 *
 * Precedence (most specific wins):
 * 1. Channel / thread's own explicit rule (`channelRules[channel.id]`)
 * 2. Ancestor channel/category explicit rule (`channel.parent_id` chain, up to depth 3)
 * 3. Direct message setting (`translateDms`) for private channels
 * 4. Server explicit rule (`guildRules[channel.guild_id]`)
 * 5. Global default (`defaultAutoTranslate`, off by default)
 */
export function isChannelAutoTranslateEnabled(
  channel: DiscordChannel | null | undefined,
  settings: Pick<
    PluginSettings,
    "defaultAutoTranslate" | "translateDms" | "guildRules" | "channelRules"
  >,
  getChannel?: ChannelLookup,
): boolean {
  if (!channel) return false;

  const ownRule = settings.channelRules[channel.id];
  if (ownRule === "allow") return true;
  if (ownRule === "deny") return false;

  // Walk parent_id chain (e.g. thread -> parent channel -> category).
  let parentId = channel.parent_id ?? undefined;
  let hops = 0;
  const visited = new Set<string>([channel.id]);
  while (parentId && hops < 3 && !visited.has(parentId)) {
    visited.add(parentId);
    const parentRule = settings.channelRules[parentId];
    if (parentRule === "allow") return true;
    if (parentRule === "deny") return false;
    parentId = getChannel?.(parentId)?.parent_id ?? undefined;
    hops++;
  }

  if (channel.isPrivate?.()) {
    return settings.translateDms;
  }

  if (channel.guild_id) {
    return isGuildAutoTranslateEnabled(channel.guild_id, settings);
  }

  return settings.defaultAutoTranslate;
}

export function setGuildRule(
  rules: Record<string, TranslationRule>,
  guildId: string,
  rule: TranslationRule | undefined,
): Record<string, TranslationRule> {
  const next = { ...rules };
  if (rule === undefined) {
    delete next[guildId];
  } else {
    next[guildId] = rule;
  }
  return next;
}

export function setChannelRule(
  rules: Record<string, TranslationRule>,
  channelId: string,
  rule: TranslationRule | undefined,
): Record<string, TranslationRule> {
  const next = { ...rules };
  if (rule === undefined) {
    delete next[channelId];
  } else {
    next[channelId] = rule;
  }
  return next;
}
