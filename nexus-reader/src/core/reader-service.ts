import {
  type AnnotationColor,
  type BookAnnotation,
  type BookCategory,
  type BookFormat,
  type BookMeta,
  type BookProgress,
  type BookShelfEntry,
  DEFAULT_READER_SETTINGS,
  READER_NAMESPACE,
  READER_SCHEMA_VERSION,
  type ReaderSettings,
  type ReaderSnapshot,
  annotationStorageKey,
  bookIdFromPath,
  bookTitleFromPath,
  categoryStorageKey,
  createUuid,
  detectBookFormat,
  isBookAnnotation,
  isBookCategory,
  isBookMeta,
  isBookProgress,
  metaStorageKey,
  nextTimestamp,
  progressStorageKey
} from "../models/reader";

export interface LocalReaderStore {
  load(): Promise<ReaderSnapshot | null>;
  save(snapshot: ReaderSnapshot): Promise<void>;
}

export interface NexusSDKLike {
  auth?: { isAuthenticated?: () => boolean };
  sync?: { getConnectionState?: () => string };
  storage: {
    get<T = unknown>(namespace: string, key: string): Promise<T | null>;
    set<T = unknown>(namespace: string, key: string, value: T): Promise<void>;
    list(namespace: string): Promise<Array<{ key: string; value: unknown }>>;
  };
  fileCache?: {
    register?: (fn: (path: string) => boolean) => () => void;
    list(): Promise<Array<{ path: string; size: number; deferred: boolean }>>;
    download(path: string): Promise<void>;
    release?: (paths: string[]) => Promise<string[]>;
  };
  events?: {
    on(event: string, listener: (payload: { namespace?: string; key?: string }) => void): () => void;
  };
}

export interface VaultBookFile {
  path: string;
  size: number;
  mtime: number;
}

export type ReaderSyncStatus = "synced" | "connecting" | "local";

export class ReaderService {
  settings: ReaderSettings = { ...DEFAULT_READER_SETTINGS };
  private categoryMap = new Map<string, BookCategory>();
  private metaMap = new Map<string, BookMeta>();
  private progressMap = new Map<string, BookProgress>();
  private annotationMap = new Map<string, BookAnnotation>();
  private dataListeners = new Set<() => void>();
  private statusListeners = new Set<() => void>();
  private sdk: NexusSDKLike | null = null;
  private unsubSdk: (() => void) | null = null;
  private unsubSyncComplete: (() => void) | null = null;
  private unsubCache: (() => void) | null = null;
  private unsubDefer: (() => void) | null = null;
  private syncStatus: ReaderSyncStatus = "local";
  private syncing = false;
  private pendingSync = false;

  constructor(
    private readonly localStore: LocalReaderStore,
    private readonly getSdk: () => NexusSDKLike | null = () =>
      typeof window !== "undefined"
        ? ((window as unknown as { __NEXUS_SDK__?: NexusSDKLike }).__NEXUS_SDK__ ?? null)
        : null
  ) {}

  async init(): Promise<void> {
    const saved = await this.localStore.load();
    if (saved) {
      this.settings = { ...DEFAULT_READER_SETTINGS, ...(saved.settings ?? {}) };
      for (const c of Object.values(saved.categories ?? {})) {
        if (isBookCategory(c)) this.categoryMap.set(c.id, c);
      }
      for (const m of Object.values(saved.metas ?? {})) {
        if (isBookMeta(m)) this.metaMap.set(m.id, m);
      }
      for (const p of Object.values(saved.progress ?? {})) {
        if (isBookProgress(p)) this.progressMap.set(p.id, p);
      }
      for (const a of Object.values(saved.annotations ?? {})) {
        if (isBookAnnotation(a)) this.annotationMap.set(a.id, a);
      }
    }
    this.tryAttachSdk();
    if (this.sdk) {
      await this.syncFromSdk(true);
    }
  }

  destroy(): void {
    this.unsubSdk?.();
    this.unsubSdk = null;
    this.unsubSyncComplete?.();
    this.unsubSyncComplete = null;
    this.unsubCache?.();
    this.unsubCache = null;
    this.unsubDefer?.();
    this.unsubDefer = null;
    this.dataListeners.clear();
    this.statusListeners.clear();
  }

  subscribe(cb: () => void): () => void {
    this.dataListeners.add(cb);
    return () => this.dataListeners.delete(cb);
  }

  subscribeStatus(cb: () => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  getSyncStatus(): ReaderSyncStatus {
    return this.syncStatus;
  }

  private emitData(): void {
    for (const cb of this.dataListeners) cb();
  }

  private setSyncStatus(next: ReaderSyncStatus): void {
    if (this.syncStatus === next) return;
    this.syncStatus = next;
    for (const cb of this.statusListeners) cb();
  }

  tryAttachSdk(): boolean {
    const found = this.getSdk();
    if (!found) {
      this.setSyncStatus("local");
      return false;
    }
    if (found === this.sdk) {
      this.refreshStatus();
      return true;
    }
    this.unsubSdk?.();
    this.unsubSyncComplete?.();
    this.unsubCache?.();
    this.unsubDefer?.();
    this.sdk = found;
    this.refreshStatus();
    if (found.fileCache?.register) {
      this.unsubDefer = found.fileCache.register((path: string) => {
        if (!detectBookFormat(path)) return false;
        const folderPrefix = this.settings.booksFolder.replace(/^\/+|\/+$/g, "");
        return !folderPrefix || path.startsWith(`${folderPrefix}/`);
      });
    }
    if (found.events) {
      this.unsubSdk = found.events.on("storage:changed", (payload) => {
        if (payload?.namespace === READER_NAMESPACE) {
          void this.handleStorageChanged(payload.key);
        }
      });
      this.unsubSyncComplete = found.events.on("sync:complete", () => {
        void this.syncFromSdk(true);
      });
      this.unsubCache = found.events.on("cache:changed", () => {
        this.emitData();
      });
    }
    return true;
  }

  private async handleStorageChanged(key?: string): Promise<void> {
    if (!this.sdk) return;
    if (key && key.includes(".conflict-")) return;
    if (key && key.startsWith("prog-")) {
      try {
        const val = await this.sdk.storage.get(READER_NAMESPACE, key);
        if (isBookProgress(val)) {
          const local = this.progressMap.get(val.id);
          if (!local || val.updatedAt > local.updatedAt) {
            this.progressMap.set(val.id, val);
            this.emitData();
            await this.persistLocal();
          }
          return;
        }
      } catch {
        // Fall back to full sync below
      }
    }
    await this.syncFromSdk(true);
  }

  private refreshStatus(): void {
    if (!this.sdk) {
      this.setSyncStatus("local");
      return;
    }
    const conn = this.sdk.sync?.getConnectionState?.();
    if (conn === "connected") this.setSyncStatus("synced");
    else if (conn === "connecting" || conn === "reconnecting") this.setSyncStatus("connecting");
    else this.setSyncStatus(this.sdk.auth?.isAuthenticated?.() ? "synced" : "local");
  }

  private async persistLocal(): Promise<void> {
    await this.localStore.save({
      schemaVersion: READER_SCHEMA_VERSION,
      settings: this.settings,
      categories: Object.fromEntries(this.categoryMap.entries()),
      metas: Object.fromEntries(this.metaMap.entries()),
      progress: Object.fromEntries(this.progressMap.entries()),
      annotations: Object.fromEntries(this.annotationMap.entries())
    });
  }

  async updateSettings(patch: Partial<ReaderSettings>): Promise<void> {
    this.settings = { ...this.settings, ...patch };
    await this.persistLocal();
    this.emitData();
  }

  private async pushToSdk(key: string, value: BookCategory | BookMeta | BookProgress | BookAnnotation): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return;
    try {
      await this.sdk.storage.set(READER_NAMESPACE, key, value);
      this.refreshStatus();
    } catch (err) {
      console.warn("[Nexus Reader] SDK push failed:", err);
    }
  }

  async syncFromSdk(silent = false): Promise<void> {
    if (this.syncing) {
      this.pendingSync = true;
      return;
    }
    if (!this.tryAttachSdk() || !this.sdk) return;
    this.syncing = true;
    this.pendingSync = false;
    if (!silent) this.refreshStatus();
    try {
      const remote = await this.sdk.storage.list(READER_NAMESPACE);
      const remoteCatIds = new Set<string>();
      const remoteMetaIds = new Set<string>();
      const remoteProgIds = new Set<string>();
      const remoteNoteIds = new Set<string>();
      let changed = false;

      for (const entry of remote) {
        if (entry.key.includes(".conflict-")) continue;
        if (entry.key.startsWith("cat-") && isBookCategory(entry.value)) {
          remoteCatIds.add(entry.value.id);
          const local = this.categoryMap.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.categoryMap.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(READER_NAMESPACE, categoryStorageKey(local.id), local);
          }
        } else if (entry.key.startsWith("meta-") && isBookMeta(entry.value)) {
          remoteMetaIds.add(entry.value.id);
          const local = this.metaMap.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.metaMap.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(READER_NAMESPACE, metaStorageKey(local.id), local);
          }
        } else if (entry.key.startsWith("prog-") && isBookProgress(entry.value)) {
          remoteProgIds.add(entry.value.id);
          const local = this.progressMap.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.progressMap.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(READER_NAMESPACE, progressStorageKey(local.id), local);
          }
        } else if (entry.key.startsWith("note-") && isBookAnnotation(entry.value)) {
          remoteNoteIds.add(entry.value.id);
          const local = this.annotationMap.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.annotationMap.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(READER_NAMESPACE, annotationStorageKey(local.id), local);
          }
        }
      }

      for (const c of this.categoryMap.values()) {
        if (!remoteCatIds.has(c.id)) {
          await this.sdk.storage.set(READER_NAMESPACE, categoryStorageKey(c.id), c);
        }
      }
      for (const m of this.metaMap.values()) {
        if (!remoteMetaIds.has(m.id)) {
          await this.sdk.storage.set(READER_NAMESPACE, metaStorageKey(m.id), m);
        }
      }

      for (const p of this.progressMap.values()) {
        if (!remoteProgIds.has(p.id)) {
          await this.sdk.storage.set(READER_NAMESPACE, progressStorageKey(p.id), p);
        }
      }
      for (const a of this.annotationMap.values()) {
        if (!remoteNoteIds.has(a.id)) {
          await this.sdk.storage.set(READER_NAMESPACE, annotationStorageKey(a.id), a);
        }
      }

      if (changed) {
        await this.persistLocal();
        this.emitData();
      }
      this.refreshStatus();
    } catch (err) {
      console.warn("[Nexus Reader] syncFromSdk failed:", err);
    } finally {
      this.syncing = false;
      if (this.pendingSync) {
        this.pendingSync = false;
        void this.syncFromSdk(true);
      }
    }
  }

  async ensureBookDownloaded(bookPath: string): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (this.sdk?.fileCache?.download) {
      await this.sdk.fileCache.download(bookPath);
    }
  }

  async releaseLocalBook(bookPath: string): Promise<boolean> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk?.fileCache?.release) return false;
    const released = await this.sdk.fileCache.release([bookPath]);
    if (released.length > 0) {
      this.emitData();
      return true;
    }
    return false;
  }

  // --- Progress ---

  getProgress(bookPath: string): BookProgress | null {
    return this.progressMap.get(bookIdFromPath(bookPath)) ?? null;
  }

  async saveProgress(input: {
    bookPath: string;
    title?: string;
    format: BookFormat;
    locationIndex: number;
    totalUnits: number;
    scrollRatio?: number;
  }): Promise<BookProgress> {
    const id = bookIdFromPath(input.bookPath);
    const existing = this.progressMap.get(id);
    const total = Math.max(1, input.totalUnits);
    const clampedIndex = Math.max(0, Math.min(input.locationIndex, input.format === "pdf" ? total : total - 1));
    const ratio = Math.max(0, Math.min(1, input.scrollRatio ?? 0));
    const rawPercent =
      input.format === "pdf"
        ? Math.round((clampedIndex / total) * 100)
        : Math.round(((clampedIndex + Math.max(ratio, 0.05)) / total) * 100);
    const percent = Math.max(0, Math.min(100, rawPercent));
    const now = nextTimestamp(existing?.updatedAt);

    const record: BookProgress = {
      id,
      bookPath: input.bookPath,
      title: input.title || existing?.title || bookTitleFromPath(input.bookPath),
      format: input.format,
      locationIndex: clampedIndex,
      totalUnits: total,
      scrollRatio: ratio,
      percent,
      lastReadAt: now,
      updatedAt: now
    };
    this.progressMap.set(id, record);
    await this.persistLocal();
    this.emitData();
    await this.pushToSdk(progressStorageKey(id), record);
    return record;
  }

  // --- Bookmarks & Annotations ---

  listAnnotations(bookPath: string): BookAnnotation[] {
    const bookId = bookIdFromPath(bookPath);
    return Array.from(this.annotationMap.values())
      .filter((a) => a.deletedAt === null && a.bookId === bookId)
      .sort((a, b) => a.locationIndex - b.locationIndex || b.createdAt - a.createdAt);
  }

  async addAnnotation(input: {
    bookPath: string;
    locatorLabel: string;
    locationIndex: number;
    quote: string;
    comment: string;
    color?: AnnotationColor;
  }): Promise<BookAnnotation> {
    const now = nextTimestamp();
    const record: BookAnnotation = {
      id: createUuid(),
      bookId: bookIdFromPath(input.bookPath),
      bookPath: input.bookPath,
      locatorLabel: input.locatorLabel,
      locationIndex: input.locationIndex,
      quote: input.quote.trim(),
      comment: input.comment.trim(),
      color: input.color ?? "amber",
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    };
    this.annotationMap.set(record.id, record);
    await this.persistLocal();
    this.emitData();
    await this.pushToSdk(annotationStorageKey(record.id), record);
    return record;
  }

  async deleteAnnotation(id: string): Promise<void> {
    const existing = this.annotationMap.get(id);
    if (!existing || existing.deletedAt !== null) return;
    const now = nextTimestamp(existing.updatedAt);
    const deleted: BookAnnotation = { ...existing, deletedAt: now, updatedAt: now };
    this.annotationMap.set(id, deleted);
    await this.persistLocal();
    this.emitData();
    await this.pushToSdk(annotationStorageKey(id), deleted);
  }

  // --- Categories & Book Metadata ---

  getActiveCategories(): BookCategory[] {
    return Array.from(this.categoryMap.values())
      .filter((c) => c.deletedAt === null)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt);
  }

  getBookMeta(bookPath: string): BookMeta | null {
    return this.metaMap.get(bookIdFromPath(bookPath)) ?? null;
  }

  getHiddenChapterHrefs(bookPath: string): string[] {
    const raw = this.getBookMeta(bookPath)?.hiddenChapterHrefs;
    return Array.isArray(raw) ? raw.filter((h): h is string => typeof h === "string") : [];
  }

  async toggleChapterHidden(bookPath: string, chapterHref: string): Promise<string[]> {
    const id = bookIdFromPath(bookPath);
    const existing = this.metaMap.get(id);
    const current = new Set(this.getHiddenChapterHrefs(bookPath));
    if (current.has(chapterHref)) {
      current.delete(chapterHref);
    } else {
      current.add(chapterHref);
    }
    const nextHidden = Array.from(current);
    const updated: BookMeta = {
      id,
      bookPath,
      title: existing?.title ?? bookTitleFromPath(bookPath),
      coverPath: existing?.coverPath ?? "",
      categoryId: existing?.categoryId ?? "",
      hiddenChapterHrefs: nextHidden,
      updatedAt: nextTimestamp(existing?.updatedAt)
    };
    this.metaMap.set(id, updated);
    await this.persistLocal();
    this.emitData();
    await this.pushToSdk(metaStorageKey(id), updated);
    return nextHidden;
  }

  // --- Bookshelf Assembly ---

  async buildShelf(localFiles: VaultBookFile[]): Promise<BookShelfEntry[]> {
    const folderPrefix = this.settings.booksFolder.replace(/^\/+|\/+$/g, "");
    const allowPath = (p: string) => {
      if (p.startsWith(".obsidian/") || p.startsWith(".trash/")) return false;
      if (this.settings.scanEntireVault) return true;
      return !folderPrefix || p.startsWith(`${folderPrefix}/`);
    };

    const catById = new Map(this.getActiveCategories().map((c) => [c.id, c]));
    const byPath = new Map<string, BookShelfEntry>();

    const makeEntry = (path: string, format: BookFormat, size: number, mtime: number, cloudOnly: boolean): BookShelfEntry => {
      const id = bookIdFromPath(path);
      const progress = this.progressMap.get(id) ?? null;
      const meta = this.metaMap.get(id) ?? null;
      const cat = meta?.categoryId ? catById.get(meta.categoryId) ?? null : null;
      return {
        id,
        path,
        title: (meta?.title || "").trim() || progress?.title || bookTitleFromPath(path),
        format,
        size,
        mtime,
        cloudOnly,
        coverPath: (meta?.coverPath || "").trim(),
        categoryId: cat?.id ?? "",
        categoryName: cat?.name ?? "",
        progress,
        annotationCount: this.listAnnotations(path).length
      };
    };

    for (const f of localFiles) {
      const format = detectBookFormat(f.path);
      if (!format || !allowPath(f.path)) continue;
      byPath.set(f.path, makeEntry(f.path, format, f.size, f.mtime, false));
    }

    // Merge deferred cloud-only books from Nexus Sync fileCache so they show up on mobile bookshelf
    if (this.sdk?.fileCache?.list) {
      try {
        const cached = await this.sdk.fileCache.list();
        for (const c of cached) {
          if (!c.deferred || byPath.has(c.path)) continue;
          const format = detectBookFormat(c.path);
          if (!format || !allowPath(c.path)) continue;
          byPath.set(c.path, makeEntry(c.path, format, c.size, 0, true));
        }
      } catch {
        // Ignore cache list errors
      }
    }

    return Array.from(byPath.values()).sort((a, b) => {
      const aTime = a.progress?.lastReadAt ?? 0;
      const bTime = b.progress?.lastReadAt ?? 0;
      if (aTime !== bTime) return bTime - aTime;
      return b.mtime - a.mtime || a.title.localeCompare(b.title);
    });
  }
}
