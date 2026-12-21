import type * as React from "react";

export interface PluginMeta {
  id: string;
  name: string;
  author: string;
  description: string;
  version: string;
  filename?: string;
}

export interface DiscordUser {
  id: string;
  username?: string;
  globalName?: string | null;
  bot?: boolean;
}

export interface DiscordMessageReference {
  message_id?: string;
  channel_id?: string;
  guild_id?: string;
}

export interface DiscordPollMedia {
  text?: string | null;
  emoji?: {
    id?: string | null;
    name?: string | null;
    animated?: boolean;
  } | null;
}

export interface DiscordPollAnswer {
  answer_id?: number;
  answerId?: number;
  poll_media?: DiscordPollMedia | null;
  pollMedia?: DiscordPollMedia | null;
}

export interface DiscordPoll {
  question?: DiscordPollMedia | null;
  answers?: DiscordPollAnswer[] | null;
  allow_multiselect?: boolean;
  allowMultiselect?: boolean;
}

export interface DiscordMessage {
  id: string;
  type?: number;
  content?: string;
  channel_id: string;
  author?: DiscordUser;
  webhookId?: string | null;
  applicationId?: string | null;
  messageReference?: DiscordMessageReference | null;
  message_reference?: DiscordMessageReference | null;
  referenced_message?: DiscordMessage | null;
  referencedMessage?: DiscordMessage | null;
  poll?: DiscordPoll | null;
}

export interface DiscordChannel {
  id: string;
  name?: string;
  type?: number;
  guild_id?: string;
  parent_id?: string | null;
  isPrivate?: () => boolean;
  isThread?: () => boolean;
}

export interface DiscordGuild {
  id: string;
  name: string;
  icon?: string | null;
}

export interface DiscordParser {
  parse(
    content: string,
    inline?: boolean,
    opts?: { channelId?: string; guildId?: string },
  ): React.ReactNode;
  parseInlineReply?(
    content: string,
    inline?: boolean,
    opts?: { channelId?: string; guildId?: string },
  ): React.ReactNode;
}

export interface BdNetFetchOptions extends RequestInit {
  timeout?: number;
}

export interface BdDropdownOption<T extends string = string> {
  label: string;
  value: T;
}

export interface BdComponents {
  ErrorBoundary: React.ComponentType<{
    name?: string;
    fallback?: React.ReactNode;
    children?: React.ReactNode;
  }>;
  SettingItem: React.ComponentType<{
    id?: string;
    name?: React.ReactNode;
    note?: React.ReactNode;
    inline?: boolean;
    children?: React.ReactNode;
  }>;
  DropdownInput: React.ComponentType<{
    value: string;
    options: readonly BdDropdownOption[];
    onChange: (value: string) => void;
    disabled?: boolean;
  }>;
  SwitchInput: React.ComponentType<{
    value: boolean;
    onChange: (value: boolean) => void;
    disabled?: boolean;
  }>;
  TextInput?: React.ComponentType<{
    value: string;
    placeholder?: string;
    onChange: (value: string) => void;
    disabled?: boolean;
  }>;
  Button?: React.ComponentType<{
    onClick?: () => void;
    disabled?: boolean;
    look?: string;
    color?: string;
    size?: string;
    className?: string;
    children?: React.ReactNode;
  }>;
}

export interface BdContextMenuItem {
  id?: string;
  label?: string;
  type?: "separator" | "text" | "toggle" | "submenu" | "group";
  action?: () => void;
  disabled?: boolean;
  items?: BdContextMenuItem[];
}

export interface BdInstance {
  Data: {
    load<T = unknown>(key: string): T | undefined;
    save(key: string, value: unknown): void;
    delete(key: string): void;
  };
  DOM: {
    addStyle(css: string): void;
    removeStyle(): void;
  };
  Patcher: {
    after<T extends Record<string, unknown>, K extends keyof T>(
      target: T,
      method: K,
      callback: (thisObject: unknown, args: unknown[], returnValue: unknown) => unknown,
    ): () => void;
    unpatchAll(): void;
  };
  Logger: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
    debug(...args: unknown[]): void;
  };
}

export interface BdApiStatic {
  new (pluginName: string): BdInstance;
  React: typeof React;
  ReactDOM?: {
    createPortal?(
      children: React.ReactNode,
      container: Element,
      key?: string | null,
    ): React.ReactPortal;
  };
  Net: {
    fetch(url: string, options?: BdNetFetchOptions): Promise<Response>;
  };
  Webpack: {
    Filters: {
      byKeys(...keys: string[]): (mod: unknown) => boolean;
    };
    Stores: {
      LocaleStore: {
        locale: string;
        addChangeListener(cb: () => void): void;
        removeChangeListener(cb: () => void): void;
      };
      UserStore: {
        getCurrentUser(): DiscordUser | undefined;
      };
      ChannelStore: {
        getChannel(channelId: string): DiscordChannel | undefined;
      };
      GuildStore: {
        getGuild(guildId: string): DiscordGuild | undefined;
        getGuilds(): Record<string, DiscordGuild>;
      };
      SortedGuildStore: {
        getFlattenedGuildIds(): string[];
      };
      MessageStore: {
        getMessage(channelId: string, messageId: string): DiscordMessage | undefined;
      };
      ReferencedMessageStore?: {
        getMessageByReference?(
          ref: DiscordMessageReference,
        ): { state?: number; message?: DiscordMessage | null } | undefined;
        getMessage?(
          channelId: string,
          messageId: string,
        ): { state?: number; message?: DiscordMessage | null } | undefined;
      };
      SelectedChannelStore: {
        getChannelId(): string | undefined;
      };
      DraftStore?: {
        getDraft?(channelId: string, type?: number): string;
      };
    };
    getModule<T = unknown>(
      filter: (mod: unknown) => boolean,
      options?: { searchExports?: boolean },
    ): T | undefined;
    waitForModule<T = unknown>(
      filter: (mod: unknown) => boolean,
      options?: { signal?: AbortSignal; searchExports?: boolean },
    ): Promise<T | undefined>;
  };
  Components: BdComponents;
  Hooks: {
    useForceUpdate(): [number, () => void];
  };
  UI: {
    showToast(
      content: string,
      options?: { type?: "info" | "success" | "warning" | "error"; timeout?: number },
    ): void;
    showConfirmationModal(
      title: string,
      content: React.ReactNode,
      options?: {
        confirmText?: string;
        cancelText?: string;
        danger?: boolean;
        onConfirm?: () => void;
        onCancel?: () => void;
      },
    ): void;
  };
  Plugins: {
    disable(name: string): void;
  };
  ContextMenu?: {
    Group?: React.ComponentType<{ children?: React.ReactNode }>;
    patch(
      navId: string,
      callback: (
        tree: { props?: { navId?: string; children?: unknown } },
        props: Record<string, unknown>,
      ) => void,
    ): () => void;
    unpatch(
      navId: string,
      callback: (
        tree: { props?: { navId?: string; children?: unknown } },
        props: Record<string, unknown>,
      ) => void,
    ): void;
    buildItem(item: BdContextMenuItem): React.ReactElement;
    buildMenuChildren?(items: readonly BdContextMenuItem[]): React.ReactElement[];
  };
}

declare global {
  const BdApi: BdApiStatic;
}
