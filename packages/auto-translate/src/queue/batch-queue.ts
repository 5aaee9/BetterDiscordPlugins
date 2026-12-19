import { isOutputLengthLimitError, isRateLimitError } from "../providers/errors.ts";

export class BatchCountMismatchError extends Error {
  readonly expected: number;
  readonly got: number;

  constructor(expected: number, got: number) {
    super(`Batch result count mismatch: expected ${expected}, got ${got}`);
    this.name = "BatchCountMismatchError";
    this.expected = expected;
    this.got = got;
  }
}

export class BatchQueueCancelledError extends Error {
  constructor(message = "Batch queue was cleared or destroyed") {
    super(message);
    this.name = "BatchQueueCancelledError";
  }
}

interface BatchTask<T, R> {
  data: T;
  resolve: (value: R) => void;
  reject: (error: Error) => void;
  flushed: boolean;
}

interface PendingBatch<T, R> {
  tasks: BatchTask<T, R>[];
  totalCharacters: number;
  createdAt: number;
}

interface ReadyBatch<T, R> {
  batchKey: string;
  tasks: BatchTask<T, R>[];
}

export interface BatchQueueOptions<T, R> {
  maxItemsPerBatch: number;
  maxCharactersPerBatch: number;
  batchDelayMs: number;
  maxRetries?: number;
  concurrency?: number;
  enableFallbackToIndividual?: boolean;
  getBatchKey: (data: T) => string;
  getCharacters: (data: T) => number;
  getDedupKey?: (data: T) => string | undefined;
  executeBatch: (items: T[]) => Promise<R[]>;
  executeIndividual?: (item: T) => Promise<R>;
  onError?: (
    error: Error,
    context: { batchKey: string; retryCount: number; isFallback: boolean },
  ) => void;
  onRateLimit?: (waitMs: number) => void;
}

const BASE_BACKOFF_MS = 800;
const MAX_BACKOFF_MS = 8_000;
const MAX_RATE_LIMIT_WAIT_MS = 120_000;

export class BatchQueue<T, R> {
  private pendingBatches = new Map<string, PendingBatch<T, R>>();
  private readyQueue: ReadyBatch<T, R>[] = [];
  private inFlightDedup = new Map<string, { promise: Promise<R>; task: BatchTask<T, R> }>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCount = 0;
  private paused = false;
  private backoffSeconds = 0;
  private destroyed = false;

  private maxItemsPerBatch: number;
  private maxCharactersPerBatch: number;
  private batchDelayMs: number;
  private maxRetries: number;
  private concurrency: number;
  private enableFallbackToIndividual: boolean;
  private readonly getBatchKey: (data: T) => string;
  private readonly getCharacters: (data: T) => number;
  private readonly getDedupKey?: (data: T) => string | undefined;
  private readonly executeBatch: (items: T[]) => Promise<R[]>;
  private readonly executeIndividual?: (item: T) => Promise<R>;
  private readonly onError?: (
    error: Error,
    context: { batchKey: string; retryCount: number; isFallback: boolean },
  ) => void;
  private readonly onRateLimit?: (waitMs: number) => void;

  constructor(options: BatchQueueOptions<T, R>) {
    this.maxItemsPerBatch = Math.max(1, options.maxItemsPerBatch);
    this.maxCharactersPerBatch = Math.max(1, options.maxCharactersPerBatch);
    this.batchDelayMs = Math.max(0, options.batchDelayMs);
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.concurrency = Math.max(1, options.concurrency ?? 3);
    this.enableFallbackToIndividual = options.enableFallbackToIndividual ?? true;
    this.getBatchKey = options.getBatchKey;
    this.getCharacters = options.getCharacters;
    this.getDedupKey = options.getDedupKey;
    this.executeBatch = options.executeBatch;
    this.executeIndividual = options.executeIndividual;
    this.onError = options.onError;
    this.onRateLimit = options.onRateLimit;
  }

  updateConfig(config: {
    maxItemsPerBatch?: number;
    maxCharactersPerBatch?: number;
    batchDelayMs?: number;
    maxRetries?: number;
    concurrency?: number;
  }): void {
    if (config.maxItemsPerBatch !== undefined) {
      this.maxItemsPerBatch = Math.max(1, config.maxItemsPerBatch);
    }
    if (config.maxCharactersPerBatch !== undefined) {
      this.maxCharactersPerBatch = Math.max(1, config.maxCharactersPerBatch);
    }
    if (config.batchDelayMs !== undefined) {
      this.batchDelayMs = Math.max(0, config.batchDelayMs);
    }
    if (config.maxRetries !== undefined) {
      this.maxRetries = Math.max(0, config.maxRetries);
    }
    if (config.concurrency !== undefined) {
      this.concurrency = Math.max(1, config.concurrency);
    }
  }

  enqueue(data: T): Promise<R> {
    if (this.destroyed) {
      return Promise.reject(new BatchQueueCancelledError());
    }

    const dedupKey = this.getDedupKey?.(data);
    if (dedupKey) {
      const existing = this.inFlightDedup.get(dedupKey);
      if (existing) {
        return existing.promise;
      }
    }

    let resolve!: (value: R) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<R>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    const task: BatchTask<T, R> = {
      data,
      resolve,
      reject,
      flushed: false,
    };

    if (dedupKey) {
      this.inFlightDedup.set(dedupKey, { promise, task });
      const release = () => {
        if (this.inFlightDedup.get(dedupKey)?.promise === promise) {
          this.inFlightDedup.delete(dedupKey);
        }
      };
      promise.then(release, release);
    }

    const batchKey = this.getBatchKey(data);
    this.addTaskToBatch(task, batchKey);
    this.scheduleFlush();
    return promise;
  }

  clear(): void {
    const cancelError = new BatchQueueCancelledError();
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pauseTimer) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    this.paused = false;
    this.backoffSeconds = 0;

    for (const batch of this.pendingBatches.values()) {
      for (const task of batch.tasks) task.reject(cancelError);
    }
    this.pendingBatches.clear();

    for (const ready of this.readyQueue) {
      for (const task of ready.tasks) task.reject(cancelError);
    }
    this.readyQueue = [];
    this.inFlightDedup.clear();
  }

  destroy(): void {
    this.destroyed = true;
    this.clear();
  }

  private addTaskToBatch(task: BatchTask<T, R>, batchKey: string): void {
    const chars = Math.max(0, this.getCharacters(task.data));
    const existing = this.pendingBatches.get(batchKey);

    if (existing) {
      if (
        existing.tasks.length < this.maxItemsPerBatch &&
        existing.totalCharacters + chars <= this.maxCharactersPerBatch
      ) {
        existing.tasks.push(task);
        existing.totalCharacters += chars;
        return;
      }
      this.flushPendingBatch(batchKey);
    }

    this.pendingBatches.set(batchKey, {
      tasks: [task],
      totalCharacters: chars,
      createdAt: Date.now(),
    });
  }

  private isBatchFull(batch: PendingBatch<T, R>): boolean {
    return (
      batch.tasks.length >= this.maxItemsPerBatch ||
      batch.totalCharacters >= this.maxCharactersPerBatch
    );
  }

  private scheduleFlush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const now = Date.now();
    const toFlush: string[] = [];
    let nextWaitMs = Infinity;

    for (const [batchKey, batch] of this.pendingBatches.entries()) {
      if (this.isBatchFull(batch)) {
        toFlush.push(batchKey);
        continue;
      }
      const age = now - batch.createdAt;
      if (age >= this.batchDelayMs) {
        toFlush.push(batchKey);
      } else {
        nextWaitMs = Math.min(nextWaitMs, this.batchDelayMs - age);
      }
    }

    for (const batchKey of toFlush) {
      this.flushPendingBatch(batchKey);
    }

    if (this.pendingBatches.size > 0 && Number.isFinite(nextWaitMs)) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.scheduleFlush();
      }, nextWaitMs);
    }
  }

  private flushPendingBatch(batchKey: string): void {
    const batch = this.pendingBatches.get(batchKey);
    if (!batch) return;
    this.pendingBatches.delete(batchKey);

    for (const task of batch.tasks) {
      task.flushed = true;
    }

    this.readyQueue.push({ batchKey, tasks: batch.tasks });
    this.pump();
  }

  private pump(): void {
    while (!this.destroyed && !this.paused && this.activeCount < this.concurrency) {
      const next = this.readyQueue.shift();
      if (!next) break;
      this.activeCount++;
      void this.runReadyBatch(next).finally(() => {
        this.activeCount--;
        this.pump();
      });
    }
  }

  private async runReadyBatch(ready: ReadyBatch<T, R>): Promise<void> {
    await this.executeWithRetry(ready.tasks, ready.batchKey, 0);
  }

  private async executeWithRetry(
    tasks: BatchTask<T, R>[],
    batchKey: string,
    retryCount: number,
  ): Promise<void> {
    if (this.destroyed) {
      const err = new BatchQueueCancelledError();
      for (const task of tasks) task.reject(err);
      return;
    }

    try {
      const results = await this.executeBatch(tasks.map((t) => t.data));
      if (!Array.isArray(results)) {
        throw new Error("Batch execution returned a non-array result.");
      }
      if (results.length !== tasks.length) {
        throw new BatchCountMismatchError(tasks.length, results.length);
      }
      this.backoffSeconds = 0;
      for (let i = 0; i < tasks.length; i++) {
        tasks[i]!.resolve(results[i]!);
      }
    } catch (caught) {
      const error = caught instanceof Error ? caught : new Error(String(caught));

      if (this.destroyed) {
        const cancelError = new BatchQueueCancelledError();
        for (const task of tasks) task.reject(cancelError);
        return;
      }

      if (isRateLimitError(error)) {
        this.onError?.(error, { batchKey, retryCount, isFallback: false });
        this.readyQueue.unshift({ batchKey, tasks });
        this.tripRateLimitPause(error.retryAfterSeconds);
        return;
      }

      this.onError?.(error, { batchKey, retryCount, isFallback: false });

      if (retryCount < this.maxRetries && error instanceof BatchCountMismatchError) {
        const delayMs = Math.min(BASE_BACKOFF_MS * 2 ** retryCount, MAX_BACKOFF_MS);
        await sleep(delayMs);
        await this.executeWithRetry(tasks, batchKey, retryCount + 1);
        return;
      }

      const canFallback =
        this.enableFallbackToIndividual &&
        this.executeIndividual !== undefined &&
        tasks.length > 1 &&
        (error instanceof BatchCountMismatchError || isOutputLengthLimitError(error));

      if (canFallback) {
        await this.executeFallbackIndividual(tasks, batchKey);
        return;
      }

      for (const task of tasks) {
        task.reject(error);
      }
    }
  }

  private async executeFallbackIndividual(
    tasks: BatchTask<T, R>[],
    batchKey: string,
  ): Promise<void> {
    await Promise.allSettled(
      tasks.map(async (task) => {
        try {
          if (!this.executeIndividual) {
            throw new Error("executeIndividual is not configured.");
          }
          const result = await this.executeIndividual(task.data);
          task.resolve(result);
        } catch (caught) {
          const error = caught instanceof Error ? caught : new Error(String(caught));
          this.onError?.(error, { batchKey, retryCount: this.maxRetries, isFallback: true });
          task.reject(error);
        }
      }),
    );
  }

  private tripRateLimitPause(retryAfterSeconds: number | null): void {
    if (this.paused || this.destroyed) return;
    this.paused = true;

    const baseSeconds =
      retryAfterSeconds !== null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? Math.min(retryAfterSeconds, 120)
        : Math.min((this.backoffSeconds || 2) * 2, 60);
    this.backoffSeconds = baseSeconds;

    const waitMs = Math.min(
      Math.round((baseSeconds + Math.random()) * 1000),
      MAX_RATE_LIMIT_WAIT_MS,
    );
    this.onRateLimit?.(waitMs);

    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      this.paused = false;
      this.pump();
    }, waitMs);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
