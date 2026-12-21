# LLMAutoTranslate (BetterDiscord Plugin)

A BetterDiscord plugin powered by LLMs for automatic Discord message translation, built with **TypeScript + Oxc (`tsdown` / Rolldown + `oxlint` + `oxfmt`)**.

Inspired by [Snusene/AutoTranslate](https://github.com/Snusene/BetterDiscordPlugins/blob/841c629f47935d68651827bd1772bb7530880f19/AutoTranslate/AutoTranslate.plugin.js), [pi-agent-extensions](https://github.com/5aaee9/pi-agent-extensions), and [Read Frog](https://github.com/mengxi-ream/read-frog).

## Features

- **Multiple LLM Providers & 3 Native Protocols**:
  - **OpenAI Chat Completions** (`/v1/chat/completions`) — works with OpenAI, DeepSeek, OpenRouter, Ollama, and any OpenAI-compatible relay.
  - **OpenAI Responses API** (`/v1/responses`) — native support for `instructions`, `input`, `max_output_tokens`, `output_text`, and `output[].content`.
  - **Anthropic Messages API** (`/v1/messages`) — native `x-api-key` + `anthropic-version` headers (with optional `Authorization: Bearer` override for relays).
  - Manage multiple named providers, switch active provider anytime, add custom headers, discover models (`/v1/models`), and run built-in connection tests.
- **Custom Prompts**:
  - Built-in presets (_Default Chat Translator_, _Precision Rewrite_) plus unlimited custom System & User prompts.
  - Template variables: `{{targetLanguage}}`, `{{input}}`, `{{channelName}}`, `{{guildName}}`, `{{authorName}}`.
- **Multi-Segment Batch Translation**:
  - Aggregates visible messages and/or multi-paragraph messages into a single LLM request using numbered (`[1]\n...`) or separator (`%%`) batch formats.
  - Validates output segment count, retries with exponential backoff on mismatch, and automatically falls back to individual translation on persistent mismatch or token-limit truncation (`finish_reason: "length"` / `max_output_tokens` / `max_tokens`).
  - Includes a built-in **Multi-Segment Batch Scratchpad** in Settings to test multi-paragraph batching and cache hits directly.
- **Two-Tier Local Cache**:
  - **L1 In-Memory LRU**: synchronous lookup so virtualized Discord scrolling restores translations instantaneously with zero flicker.
  - **L2 Persistent Storage**: IndexedDB (with automatic `BdApi.Data` fallback), configurable TTL & entry cap, SHA-256 keyed by `(text, provider, api, model, targetLanguage, promptFingerprint)`.
  - Caches `{{NO_TRANSLATION_NEEDED}}` verdicts so messages already in your target language never trigger duplicate requests.
- **Discord-Native UX**:
  - Display modes: **Replace (Right-Click to Show Original)** (default), **Bilingual (Original + Translation Below)**, and **Replace (Hover to Show Original)**.
  - Preserves Discord mentions, custom emojis, URLs, timestamps, spoilers, and code blocks via placeholder masking.
  - Right-click any message (or open the `...` message menu) → **Show Original / Show Translation** (`显示原文 / 显示译文`) and **Re-translate (LLM)** (`重新翻译 (LLM)`).
  - Auto-translation is **off by default** for servers and DMs (right-click message translation is always allowed).
  - Right-click any **server**, **channel**, **category**, or **thread** to set **Auto-Translate** / **Never Translate** (channel & thread rules always take precedence over server rules).
  - **Triple-Space Input Translation**: quickly press `Space` 3 times in Discord's chat input box to translate your draft in-place into your configured input target language before sending.

## Build & Install

From the repository root:

```bash
pnpm install
pnpm --filter @indexyz/bd-auto-translate build
```

Copy the generated single-file plugin bundle:

```text
packages/auto-translate/dist/LLMAutoTranslate.plugin.js
```

into your BetterDiscord `plugins` folder (on Windows: `%APPDATA%\BetterDiscord\plugins\`), enable **LLMAutoTranslate** in BetterDiscord settings, and configure your provider in the plugin's Settings panel.

## Development

```bash
pnpm --filter @indexyz/bd-auto-translate typecheck
pnpm --filter @indexyz/bd-auto-translate build
pnpm --filter @indexyz/bd-auto-translate test
pnpm --filter @indexyz/bd-auto-translate check
```
