import type { TwoTierTranslationCache } from "./cache/translation-cache.ts";
import { buildTranslationCacheKey } from "./cache/translation-cache.ts";
import { getBatchFormat } from "./prompts/batch-format.ts";
import {
  formatReplyContextLine,
  isNoTranslationSentinel,
  NO_TRANSLATION_SENTINEL,
  stripEchoedReplyContextLine,
} from "./prompts/defaults.ts";
import type { PromptRenderContext } from "./prompts/template.ts";
import {
  getPromptCacheFingerprint,
  renderTranslationPrompt,
  resolvePromptTemplate,
} from "./prompts/template.ts";
import type { FetchLike } from "./providers/client.ts";
import { callLlmProvider } from "./providers/client.ts";
import { ProviderConfigError } from "./providers/errors.ts";
import { BatchQueue, BatchQueueCancelledError } from "./queue/batch-queue.ts";
import type { PluginSettings, ProviderConfig } from "./types/config.ts";
import {
  maskText,
  rejoinParagraphs,
  shouldSkipTranslationResult,
  splitParagraphs,
  unmaskText,
} from "./utils/text-filter.ts";

export interface TranslationOutcome {
  translated: string;
  noTranslation: boolean;
  fromCache: boolean;
  providerName: string;
  model: string;
}

interface QueuedSegmentTask {
  raw: string;
  cacheKey: string;
  batchKey: string;
  provider: ProviderConfig;
  targetLanguageCode: string;
  targetLanguageName: string;
  promptFingerprint: string;
  context?: PromptRenderContext;
}

export interface TranslationServiceOptions {
  getSettings: () => PluginSettings;
  getTargetLanguage: () => { code: string; name: string };
  cache: TwoTierTranslationCache;
  fetchFn?: FetchLike;
  onError?: (error: Error, context: string) => void;
  onRateLimit?: (waitMs: number) => void;
}

export class TranslationService {
  private readonly getSettings: () => PluginSettings;
  private readonly getTargetLanguage: () => { code: string; name: string };
  private readonly cache: TwoTierTranslationCache;
  private readonly fetchFn?: FetchLike;
  private readonly onError?: (error: Error, context: string) => void;
  private readonly controllers = new Set<AbortController>();
  private queue: BatchQueue<QueuedSegmentTask, TranslationOutcome>;

  constructor(options: TranslationServiceOptions) {
    this.getSettings = options.getSettings;
    this.getTargetLanguage = options.getTargetLanguage;
    this.cache = options.cache;
    this.fetchFn = options.fetchFn;
    this.onError = options.onError;
    this.queue = this.createQueue(options.onRateLimit);
  }

  private createQueue(
    onRateLimit?: (waitMs: number) => void,
  ): BatchQueue<QueuedSegmentTask, TranslationOutcome> {
    const { batch } = this.getSettings();
    return new BatchQueue<QueuedSegmentTask, TranslationOutcome>({
      maxItemsPerBatch: batch.enabled ? batch.maxItemsPerBatch : 1,
      maxCharactersPerBatch: batch.maxCharactersPerBatch,
      batchDelayMs: batch.enabled ? batch.batchDelayMs : 0,
      maxRetries: batch.maxRetries,
      concurrency: batch.concurrency,
      enableFallbackToIndividual: true,
      getBatchKey: (task) => task.batchKey,
      getCharacters: (task) => task.raw.length,
      getDedupKey: (task) => task.cacheKey,
      executeBatch: (items) => this.executeSegmentBatch(items),
      executeIndividual: async (item) => {
        const results = await this.executeSegmentBatch([item]);
        return results[0]!;
      },
      onError: (error, ctx) => {
        this.onError?.(
          error,
          `batch=${ctx.batchKey} retry=${ctx.retryCount} fallback=${ctx.isFallback}`,
        );
      },
      onRateLimit,
    });
  }

  syncQueueConfig(): void {
    const { batch } = this.getSettings();
    this.queue.updateConfig({
      maxItemsPerBatch: batch.enabled ? batch.maxItemsPerBatch : 1,
      maxCharactersPerBatch: batch.maxCharactersPerBatch,
      batchDelayMs: batch.enabled ? batch.batchDelayMs : 0,
      maxRetries: batch.maxRetries,
      concurrency: batch.concurrency,
    });
  }

  getActiveProvider(): ProviderConfig | null {
    const settings = this.getSettings();
    const active = settings.providers.find((p) => p.id === settings.activeProviderId);
    if (active && active.enabled) return active;
    return settings.providers.find((p) => p.enabled) ?? null;
  }

  computeCacheKey(raw: string, replyContext?: string): string | null {
    const provider = this.getActiveProvider();
    if (!provider) return null;
    const settings = this.getSettings();
    const target = this.getTargetLanguage();
    const template = resolvePromptTemplate(settings.activePromptId, settings.customPrompts);
    const promptFingerprint = getPromptCacheFingerprint(template, target.name);
    return buildTranslationCacheKey({
      text: raw,
      providerId: provider.id,
      api: provider.api,
      model: provider.model,
      targetLanguage: target.code,
      promptFingerprint,
      replyContext: replyContext?.trim() || undefined,
    });
  }

  getCachedSync(raw: string, replyContext?: string): TranslationOutcome | undefined {
    const provider = this.getActiveProvider();
    if (!provider) return undefined;
    const key = this.computeCacheKey(raw, replyContext);
    if (!key) return undefined;
    const hit = this.cache.getSync(key);
    if (!hit) return undefined;
    return {
      translated: hit.noTranslation ? "" : hit.text,
      noTranslation: hit.noTranslation,
      fromCache: true,
      providerName: provider.name,
      model: provider.model,
    };
  }

  async translateText(
    raw: string,
    options: {
      context?: PromptRenderContext;
      forceRetranslate?: boolean;
      targetLanguage?: { code: string; name: string };
    } = {},
  ): Promise<TranslationOutcome> {
    const settings = this.getSettings();
    const provider = this.getActiveProvider();
    if (!provider) {
      throw new ProviderConfigError(
        "No enabled LLM provider is configured. Open LLMAutoTranslate settings to add one.",
      );
    }

    // If a single long message contains multiple paragraphs exceeding one batch budget,
    // split by paragraphs and translate them as segments through the batch pipeline.
    if (raw.length > settings.batch.maxCharactersPerBatch) {
      const split = splitParagraphs(raw);
      const nonEmptyIndices: number[] = [];
      const nonEmptyTexts: string[] = [];
      split.segments.forEach((seg, idx) => {
        if (seg.trim()) {
          nonEmptyIndices.push(idx);
          nonEmptyTexts.push(seg);
        }
      });

      if (nonEmptyTexts.length > 1) {
        const segmentOutcomes = await this.translateSegments(nonEmptyTexts, options);
        const allNoTranslation = segmentOutcomes.every((o) => o.noTranslation);
        const allFromCache = segmentOutcomes.every((o) => o.fromCache);

        if (allNoTranslation) {
          return {
            translated: "",
            noTranslation: true,
            fromCache: allFromCache,
            providerName: provider.name,
            model: provider.model,
          };
        }

        const merged = [...split.segments];
        nonEmptyIndices.forEach((origIdx, i) => {
          const outcome = segmentOutcomes[i]!;
          merged[origIdx] = outcome.noTranslation ? split.segments[origIdx]! : outcome.translated;
        });

        return {
          translated: rejoinParagraphs(merged, split.separators),
          noTranslation: false,
          fromCache: allFromCache,
          providerName: provider.name,
          model: provider.model,
        };
      }
    }

    const [outcome] = await this.translateSegments([raw], options);
    return outcome!;
  }

  /**
   * Translate multiple independent text segments (e.g. multiple messages or multiple
   * paragraphs of a document) in a batched pipeline with per-segment local caching.
   */
  async translateSegments(
    segments: readonly string[],
    options: {
      context?: PromptRenderContext;
      forceRetranslate?: boolean;
      targetLanguage?: { code: string; name: string };
    } = {},
  ): Promise<TranslationOutcome[]> {
    if (segments.length === 0) return [];

    const settings = this.getSettings();
    const provider = this.getActiveProvider();
    if (!provider) {
      throw new ProviderConfigError(
        "No enabled LLM provider is configured. Open LLMAutoTranslate settings to add one.",
      );
    }

    const target = options.targetLanguage ?? this.getTargetLanguage();
    const template = resolvePromptTemplate(settings.activePromptId, settings.customPrompts);
    const promptFingerprint = getPromptCacheFingerprint(template, target.name);
    const batchKey = `${provider.id}:${provider.model}:${target.code}:${promptFingerprint}:${settings.batch.format}`;
    const replyContextStr = options.context?.replyContent?.trim()
      ? formatReplyContextLine(options.context.replyAuthor, options.context.replyContent)
      : undefined;

    if (options.forceRetranslate) {
      const tasks: QueuedSegmentTask[] = segments.map((raw) => ({
        raw,
        cacheKey: buildTranslationCacheKey({
          text: raw,
          providerId: provider.id,
          api: provider.api,
          model: provider.model,
          targetLanguage: target.code,
          promptFingerprint,
          replyContext: replyContextStr,
        }),
        batchKey,
        provider,
        targetLanguageCode: target.code,
        targetLanguageName: target.name,
        promptFingerprint,
        context: options.context,
      }));
      const results = await this.executeSegmentBatch(tasks);
      if (results.length === tasks.length) {
        return results;
      }
      // Fallback to individual translation if a forced multi-segment batch mismatched.
      return Promise.all(
        tasks.map(async (task) => {
          const single = await this.executeSegmentBatch([task]);
          return single[0]!;
        }),
      );
    }

    return Promise.all(
      segments.map(async (raw): Promise<TranslationOutcome> => {
        const cacheKey = buildTranslationCacheKey({
          text: raw,
          providerId: provider.id,
          api: provider.api,
          model: provider.model,
          targetLanguage: target.code,
          promptFingerprint,
          replyContext: replyContextStr,
        });

        const cached = await this.cache.get(cacheKey);
        if (cached) {
          return {
            translated: cached.noTranslation ? "" : cached.text,
            noTranslation: cached.noTranslation,
            fromCache: true,
            providerName: provider.name,
            model: provider.model,
          };
        }

        const task: QueuedSegmentTask = {
          raw,
          cacheKey,
          batchKey,
          provider,
          targetLanguageCode: target.code,
          targetLanguageName: target.name,
          promptFingerprint,
          context: options.context,
        };

        return this.queue.enqueue(task);
      }),
    );
  }

  private async executeSegmentBatch(items: QueuedSegmentTask[]): Promise<TranslationOutcome[]> {
    const first = items[0]!;
    const settings = this.getSettings();
    const template = resolvePromptTemplate(settings.activePromptId, settings.customPrompts);
    const isBatch = items.length > 1;
    const format = getBatchFormat(settings.batch.format);

    let offset = 0;
    let hasAnyReplyContext = false;
    const maskedItems = items.map((item) => {
      const masked = maskText(item.raw, offset);
      offset += masked.tokens.length;
      const replyContent = item.context?.replyContent?.trim();
      if (replyContent) {
        hasAnyReplyContext = true;
        const prefix = formatReplyContextLine(item.context?.replyAuthor, replyContent);
        return { ...masked, segmentInput: `${prefix}\n${masked.masked}`, hasReplyContext: true };
      }
      return { ...masked, segmentInput: masked.masked, hasReplyContext: false };
    });

    const joinedInput = isBatch
      ? format.join(maskedItems.map((m) => m.segmentInput))
      : maskedItems[0]!.segmentInput;

    const rendered = renderTranslationPrompt({
      template,
      targetLanguageName: first.targetLanguageName,
      input: joinedInput,
      isBatch,
      batchFormat: settings.batch.format,
      includeSentinelRule: true,
      includeReplyContextRule: hasAnyReplyContext,
      context: items.length === 1 ? first.context : undefined,
    });

    const controller = new AbortController();
    this.controllers.add(controller);

    let replyText: string;
    try {
      const response = await callLlmProvider(
        first.provider,
        {
          systemPrompt: rendered.systemPrompt,
          userPrompt: rendered.userPrompt,
          signal: controller.signal,
        },
        this.fetchFn,
      );
      replyText = response.text;
    } finally {
      this.controllers.delete(controller);
    }

    const rawSegments = isBatch ? format.parse(replyText) : [replyText.trim()];
    if (rawSegments.length !== items.length) {
      // Let BatchQueue treat this as a count mismatch so it retries or falls back individually.
      return rawSegments.map((text) => ({
        translated: text,
        noTranslation: false,
        fromCache: false,
        providerName: first.provider.name,
        model: first.provider.model,
      }));
    }

    const outcomes: TranslationOutcome[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const maskedInfo = maskedItems[i]!;
      const rawTranslated = maskedInfo.hasReplyContext
        ? stripEchoedReplyContextLine(rawSegments[i] ?? "")
        : (rawSegments[i] ?? "");

      if (isNoTranslationSentinel(rawTranslated)) {
        await this.cache.set(item.cacheKey, NO_TRANSLATION_SENTINEL, true);
        outcomes.push({
          translated: "",
          noTranslation: true,
          fromCache: false,
          providerName: item.provider.name,
          model: item.provider.model,
        });
        continue;
      }

      const unmasked = unmaskText(rawTranslated, maskedInfo.tokens, maskedInfo.offset).trim();
      if (!unmasked || shouldSkipTranslationResult(item.raw, unmasked)) {
        await this.cache.set(item.cacheKey, NO_TRANSLATION_SENTINEL, true);
        outcomes.push({
          translated: "",
          noTranslation: true,
          fromCache: false,
          providerName: item.provider.name,
          model: item.provider.model,
        });
        continue;
      }

      await this.cache.set(item.cacheKey, unmasked, false);
      outcomes.push({
        translated: unmasked,
        noTranslation: false,
        fromCache: false,
        providerName: item.provider.name,
        model: item.provider.model,
      });
    }

    return outcomes;
  }

  abortAll(): void {
    for (const controller of this.controllers) {
      controller.abort(new BatchQueueCancelledError("Translation aborted"));
    }
    this.controllers.clear();
    this.queue.clear();
  }

  destroy(): void {
    this.abortAll();
    this.queue.destroy();
  }
}
