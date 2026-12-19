import type { BdInstance } from "../types/bd-api.d.ts";
import type { CacheSettings, ProviderApiType } from "../types/config.ts";
import { sha256Hex } from "../utils/hash.ts";

export interface CachedTranslationEntry {
  key: string;
  text: string;
  noTranslation: boolean;
  createdAt: number;
  lastAccessedAt: number;
}

export interface TranslationCacheKeyParams {
  text: string;
  providerId: string;
  api: ProviderApiType;
  model: string;
  targetLanguage: string;
  promptFingerprint: string;
  replyContext?: string;
}

export function buildTranslationCacheKey(params: TranslationCacheKeyParams): string {
  const parts = [
    "tx-v1",
    params.text,
    params.providerId,
    params.api,
    params.model,
    params.targetLanguage,
    params.promptFingerprint,
  ];
  if (params.replyContext) {
    parts.push("reply", params.replyContext);
  }
  return sha256Hex(...parts);
}

export interface PersistentCacheBackend {
  get(key: string): Promise<CachedTranslationEntry | undefined>;
  set(entry: CachedTranslationEntry): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  count(): Promise<number>;
  prune(maxEntries: number, minCreatedAt: number): Promise<void>;
  close?(): void;
}

const IDB_NAME = "LLMAutoTranslateCache";
const IDB_VERSION = 1;
const IDB_STORE = "translations";

export class IndexedDbCacheBackend implements PersistentCacheBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly dbName: string;

  constructor(dbName = IDB_NAME) {
    this.dbName = dbName;
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is not available"));
        return;
      }
      const req = indexedDB.open(this.dbName, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: "key" });
          store.createIndex("lastAccessedAt", "lastAccessedAt", { unique: false });
          store.createIndex("createdAt", "createdAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
    });
    return this.dbPromise;
  }

  async get(key: string): Promise<CachedTranslationEntry | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result as CachedTranslationEntry | undefined);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB get failed"));
    });
  }

  async set(entry: CachedTranslationEntry): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB put failed"));
    });
  }

  async delete(key: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB delete failed"));
    });
  }

  async clear(): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB clear failed"));
    });
  }

  async count(): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB count failed"));
    });
  }

  async prune(maxEntries: number, minCreatedAt: number): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);

      if (minCreatedAt > 0) {
        const createdIndex = store.index("createdAt");
        const range = IDBKeyRange.upperBound(minCreatedAt, true);
        const cursorReq = createdIndex.openCursor(range);
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          }
        };
      }

      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - maxEntries;
        if (excess <= 0) return;
        let removed = 0;
        const accessIndex = store.index("lastAccessedAt");
        const cursorReq = accessIndex.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor && removed < excess) {
            cursor.delete();
            removed++;
            cursor.continue();
          }
        };
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB prune failed"));
    });
  }

  close(): void {
    const promise = this.dbPromise;
    this.dbPromise = null;
    if (promise) {
      void promise.then((db) => db.close()).catch(() => undefined);
    }
  }
}

interface SerializedBdCache {
  version: 1;
  entries: CachedTranslationEntry[];
}

export class BdDataCacheBackend implements PersistentCacheBackend {
  private readonly store = new Map<string, CachedTranslationEntry>();
  private readonly dataApi: BdInstance["Data"];
  private readonly storageKey: string;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private loaded = false;

  constructor(dataApi: BdInstance["Data"], storageKey = "translationCache") {
    this.dataApi = dataApi;
    this.storageKey = storageKey;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const saved = this.dataApi.load<SerializedBdCache>(this.storageKey);
    if (saved && Array.isArray(saved.entries)) {
      for (const entry of saved.entries) {
        if (entry && typeof entry.key === "string" && typeof entry.text === "string") {
          this.store.set(entry.key, entry);
        }
      }
    }
  }

  private schedulePersist(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushNow();
    }, 300);
  }

  flushNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const payload: SerializedBdCache = {
      version: 1,
      entries: [...this.store.values()],
    };
    this.dataApi.save(this.storageKey, payload);
  }

  async get(key: string): Promise<CachedTranslationEntry | undefined> {
    this.ensureLoaded();
    return this.store.get(key);
  }

  async set(entry: CachedTranslationEntry): Promise<void> {
    this.ensureLoaded();
    this.store.delete(entry.key);
    this.store.set(entry.key, entry);
    this.schedulePersist();
  }

  async delete(key: string): Promise<void> {
    this.ensureLoaded();
    if (this.store.delete(key)) {
      this.schedulePersist();
    }
  }

  async clear(): Promise<void> {
    this.loaded = true;
    this.store.clear();
    this.flushNow();
  }

  async count(): Promise<number> {
    this.ensureLoaded();
    return this.store.size;
  }

  async prune(maxEntries: number, minCreatedAt: number): Promise<void> {
    this.ensureLoaded();
    let changed = false;
    if (minCreatedAt > 0) {
      for (const [key, entry] of this.store) {
        if (entry.createdAt < minCreatedAt) {
          this.store.delete(key);
          changed = true;
        }
      }
    }
    if (this.store.size > maxEntries) {
      const sorted = [...this.store.values()].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      const excess = this.store.size - maxEntries;
      for (let i = 0; i < excess; i++) {
        this.store.delete(sorted[i]!.key);
        changed = true;
      }
    }
    if (changed) this.schedulePersist();
  }

  close(): void {
    if (this.saveTimer) {
      this.flushNow();
    }
  }
}

export class MemoryPersistentCacheBackend implements PersistentCacheBackend {
  private readonly store = new Map<string, CachedTranslationEntry>();

  async get(key: string): Promise<CachedTranslationEntry | undefined> {
    return this.store.get(key);
  }

  async set(entry: CachedTranslationEntry): Promise<void> {
    this.store.delete(entry.key);
    this.store.set(entry.key, entry);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async clear(): Promise<void> {
    this.store.clear();
  }

  async count(): Promise<number> {
    return this.store.size;
  }

  async prune(maxEntries: number, minCreatedAt: number): Promise<void> {
    if (minCreatedAt > 0) {
      for (const [key, entry] of this.store) {
        if (entry.createdAt < minCreatedAt) this.store.delete(key);
      }
    }
    if (this.store.size > maxEntries) {
      const sorted = [...this.store.values()].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      const excess = this.store.size - maxEntries;
      for (let i = 0; i < excess; i++) {
        this.store.delete(sorted[i]!.key);
      }
    }
  }
}

export interface TranslationCacheStats {
  memoryEntries: number;
  hits: number;
  misses: number;
}

export class TwoTierTranslationCache {
  private readonly memory = new Map<string, CachedTranslationEntry>();
  private backend: PersistentCacheBackend;
  private fallbackBackend: PersistentCacheBackend | null;
  private settings: CacheSettings;
  private writeCounter = 0;
  private hits = 0;
  private misses = 0;

  constructor(
    settings: CacheSettings,
    backend: PersistentCacheBackend,
    fallbackBackend: PersistentCacheBackend | null = null,
  ) {
    this.settings = { ...settings };
    this.backend = backend;
    this.fallbackBackend = fallbackBackend;
  }

  updateSettings(settings: CacheSettings): void {
    this.settings = { ...settings };
    this.evictMemoryOverflow();
  }

  private isExpired(entry: CachedTranslationEntry, now = Date.now()): boolean {
    if (this.settings.ttlHours <= 0) return false;
    return now - entry.createdAt > this.settings.ttlHours * 3_600_000;
  }

  private touchMemory(entry: CachedTranslationEntry): void {
    this.memory.delete(entry.key);
    this.memory.set(entry.key, entry);
    this.evictMemoryOverflow();
  }

  private evictMemoryOverflow(): void {
    const cap = Math.max(1, this.settings.maxMemoryEntries);
    while (this.memory.size > cap) {
      const oldest = this.memory.keys().next().value;
      if (oldest === undefined) break;
      this.memory.delete(oldest);
    }
  }

  private async runBackend<T>(op: (backend: PersistentCacheBackend) => Promise<T>): Promise<T> {
    try {
      return await op(this.backend);
    } catch (error) {
      if (this.fallbackBackend && this.fallbackBackend !== this.backend) {
        this.backend.close?.();
        this.backend = this.fallbackBackend;
        this.fallbackBackend = null;
        return await op(this.backend);
      }
      throw error;
    }
  }

  getSync(key: string): CachedTranslationEntry | undefined {
    if (!this.settings.enabled) return undefined;
    const hit = this.memory.get(key);
    if (!hit) return undefined;
    if (this.isExpired(hit)) {
      this.memory.delete(key);
      void this.runBackend((b) => b.delete(key)).catch(() => undefined);
      return undefined;
    }
    hit.lastAccessedAt = Date.now();
    this.touchMemory(hit);
    this.hits++;
    return hit;
  }

  async get(key: string): Promise<CachedTranslationEntry | undefined> {
    if (!this.settings.enabled) return undefined;

    const memHit = this.getSync(key);
    if (memHit) return memHit;

    try {
      const diskHit = await this.runBackend((b) => b.get(key));
      if (!diskHit) {
        this.misses++;
        return undefined;
      }
      if (this.isExpired(diskHit)) {
        await this.runBackend((b) => b.delete(key)).catch(() => undefined);
        this.misses++;
        return undefined;
      }
      const updated: CachedTranslationEntry = {
        ...diskHit,
        lastAccessedAt: Date.now(),
      };
      this.touchMemory(updated);
      this.hits++;
      return updated;
    } catch {
      this.misses++;
      return undefined;
    }
  }

  async set(key: string, text: string, noTranslation = false): Promise<void> {
    if (!this.settings.enabled) return;
    if (!noTranslation && !text.trim()) return;

    const now = Date.now();
    const entry: CachedTranslationEntry = {
      key,
      text,
      noTranslation,
      createdAt: now,
      lastAccessedAt: now,
    };

    this.touchMemory(entry);

    try {
      await this.runBackend((b) => b.set(entry));
      this.writeCounter++;
      if (this.writeCounter % 25 === 0) {
        const minCreatedAt =
          this.settings.ttlHours > 0 ? now - this.settings.ttlHours * 3_600_000 : 0;
        await this.runBackend((b) =>
          b.prune(this.settings.maxPersistentEntries, minCreatedAt),
        ).catch(() => undefined);
      }
    } catch {
      // Persistent failure should never break live translation rendering.
    }
  }

  async clear(): Promise<void> {
    this.memory.clear();
    this.hits = 0;
    this.misses = 0;
    try {
      await this.runBackend((b) => b.clear());
    } catch {
      // Ignore storage clear errors.
    }
  }

  getStats(): TranslationCacheStats {
    return {
      memoryEntries: this.memory.size,
      hits: this.hits,
      misses: this.misses,
    };
  }

  async getPersistentCount(): Promise<number> {
    try {
      return await this.runBackend((b) => b.count());
    } catch {
      return 0;
    }
  }

  close(): void {
    this.memory.clear();
    this.backend.close?.();
  }
}
