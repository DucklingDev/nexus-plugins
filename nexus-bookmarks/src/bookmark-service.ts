import {
  type BookmarkRecord,
  type FolderRecord,
  type LocalBookmarkStoreData,
  SCHEMA_VERSION,
  SYSTEM_FOLDERS,
  SYSTEM_FOLDER_IDS,
  type SortMode,
  type SyncStatusMode,
  createEmptyStoreData,
  generateId,
  isSystemFolderId
} from "./models";
import type { NexusSyncAdapter } from "./nexus-adapter";
import { extractDomainLabel, getCanonicalKeyFromString, validateBookmarkUrl } from "./url";

export interface LocalPersistence {
  load(): Promise<LocalBookmarkStoreData | null>;
  save(data: LocalBookmarkStoreData): Promise<void>;
}

export interface AddBookmarkInput {
  url: string;
  title?: string;
  faviconUrl?: string;
  folderId?: string;
}

export interface UpdateBookmarkInput {
  url?: string;
  title?: string;
  faviconUrl?: string;
  folderId?: string;
}

export interface ListBookmarksQuery {
  folderId: string;
  search?: string;
  sort?: SortMode;
}

const BOOKMARK_KEY_PREFIX = "bm_";
const FOLDER_KEY_PREFIX = "fl_";

export class BookmarkService {
  private data: LocalBookmarkStoreData = createEmptyStoreData();
  private readonly listeners = new Set<() => void>();
  private readonly statusListeners = new Set<() => void>();
  private syncing = false;
  private unsubscribeNexus: (() => void) | null = null;
  private sdkPollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly local: LocalPersistence,
    private readonly nexus: NexusSyncAdapter
  ) {}

  async init(): Promise<void> {
    const loaded = await this.local.load();
    if (loaded && typeof loaded === "object") {
      this.data = {
        schemaVersion: loaded.schemaVersion ?? SCHEMA_VERSION,
        bookmarks: loaded.bookmarks ?? {},
        folders: loaded.folders ?? {},
        dirtyKeys: Array.isArray(loaded.dirtyKeys) ? loaded.dirtyKeys : []
      };
    } else {
      this.data = createEmptyStoreData();
    }

    if (this.nexus.isAvailable()) {
      this.attachNexusSubscription();
      await this.syncWithNexus();
    } else {
      // Wait for nexus-sync if it loads after nexus-bookmarks (alphabetical plugin load order)
      this.startWaitingForNexusSDK();
    }
  }

  private attachNexusSubscription(): void {
    if (this.unsubscribeNexus) return;
    this.unsubscribeNexus = this.nexus.subscribeStorageChanges(() => {
      void this.syncFromNexus();
    });
  }

  private startWaitingForNexusSDK(): void {
    if (this.sdkPollTimer !== null) return;
    let attempts = 0;
    this.sdkPollTimer = setInterval(() => {
      attempts++;
      if (this.nexus.isAvailable()) {
        if (this.sdkPollTimer !== null) {
          clearInterval(this.sdkPollTimer);
          this.sdkPollTimer = null;
        }
        this.attachNexusSubscription();
        void this.syncWithNexus();
        return;
      }
      if (attempts >= 15 && this.sdkPollTimer !== null) {
        clearInterval(this.sdkPollTimer);
        this.sdkPollTimer = null;
      }
    }, 1000);
  }

  destroy(): void {
    if (this.sdkPollTimer !== null) {
      clearInterval(this.sdkPollTimer);
      this.sdkPollTimer = null;
    }
    this.unsubscribeNexus?.();
    this.unsubscribeNexus = null;
    this.listeners.clear();
    this.statusListeners.clear();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
    this.emitStatusChange();
  }

  private emitStatusChange(): void {
    for (const listener of this.statusListeners) {
      listener();
    }
  }

  getSyncStatus(): SyncStatusMode {
    if (!this.nexus.isAvailable()) {
      return "local-only";
    }
    if (this.data.dirtyKeys.length > 0 || !this.nexus.isConnected()) {
      return "syncing";
    }
    return "synced";
  }

  // --- Folder Management (Strictly 1-level) ---

  private getEffectiveFolder(id: string): FolderRecord | null {
    const stored = this.data.folders[id];
    if (stored) {
      return stored.deletedAt === null ? stored : null;
    }
    const seed = SYSTEM_FOLDERS.find((f) => f.id === id);
    return seed ? { ...seed, isSystem: false } : null;
  }

  listFolders(): FolderRecord[] {
    const seeds: FolderRecord[] = [];
    for (const seed of SYSTEM_FOLDERS) {
      const effective = this.getEffectiveFolder(seed.id);
      if (effective) {
        seeds.push({ ...effective, isSystem: false });
      }
    }
    const seedIds = new Set(SYSTEM_FOLDERS.map((f) => f.id));
    const custom = Object.values(this.data.folders)
      .filter((f) => f.deletedAt === null && !isSystemFolderId(f.id) && !seedIds.has(f.id))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((f) => ({ ...f, isSystem: false }));
    return [...seeds, ...custom];
  }

  getFolderName(folderId: string): string {
    if (folderId === SYSTEM_FOLDER_IDS.ALL) return "全部书签";
    const found = this.listFolders().find((f) => f.id === folderId);
    return found ? found.name : "未分类";
  }

  async createFolder(rawName: string): Promise<FolderRecord> {
    const name = rawName.trim();
    if (!name) {
      throw new Error("文件夹名称不能为空");
    }
    const duplicate = this.listFolders().find(
      (f) => f.name.toLowerCase() === name.toLowerCase()
    );
    if (duplicate) {
      throw new Error(`文件夹「${name}」已存在`);
    }

    const now = Date.now();
    const folder: FolderRecord = {
      id: generateId(),
      name,
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    };

    this.data.folders[folder.id] = folder;
    const key = `${FOLDER_KEY_PREFIX}${folder.id}`;
    this.markDirty(key);
    await this.persistAndPush([key]);
    return folder;
  }

  async renameFolder(folderId: string, rawNewName: string): Promise<FolderRecord> {
    if (isSystemFolderId(folderId)) {
      throw new Error("「全部书签」不能重命名");
    }
    const folder = this.getEffectiveFolder(folderId);
    if (!folder) {
      throw new Error("文件夹不存在");
    }

    const name = rawNewName.trim();
    if (!name) {
      throw new Error("文件夹名称不能为空");
    }
    const duplicate = this.listFolders().find(
      (f) => f.id !== folderId && f.name.toLowerCase() === name.toLowerCase()
    );
    if (duplicate) {
      throw new Error(`文件夹「${name}」已存在`);
    }

    const now = this.nextTimestamp(folder.updatedAt);
    const updated: FolderRecord = {
      ...folder,
      name,
      isSystem: false,
      updatedAt: now
    };
    this.data.folders[folderId] = updated;
    const key = `${FOLDER_KEY_PREFIX}${folderId}`;
    this.markDirty(key);
    await this.persistAndPush([key]);
    return updated;
  }

  async deleteFolder(folderId: string): Promise<number> {
    if (isSystemFolderId(folderId)) {
      throw new Error("「全部书签」不能删除");
    }
    const folder = this.getEffectiveFolder(folderId);
    if (!folder) {
      return 0;
    }

    const remainingFolders = this.listFolders().filter((f) => f.id !== folderId);
    const fallbackFolder =
      remainingFolders.find((f) => f.id === SYSTEM_FOLDER_IDS.OTHER_BOOKMARKS) ??
      remainingFolders[0] ??
      null;
    const fallbackFolderId = fallbackFolder ? fallbackFolder.id : "";

    const now = this.nextTimestamp(folder.updatedAt);
    const changedKeys: string[] = [];

    // Move all bookmarks in this folder to fallback folder (or uncategorized under 全部书签)
    let movedCount = 0;
    for (const bm of Object.values(this.data.bookmarks)) {
      if (bm.deletedAt === null && bm.folderId === folderId) {
        this.data.bookmarks[bm.id] = {
          ...bm,
          folderId: fallbackFolderId,
          updatedAt: this.nextTimestamp(bm.updatedAt)
        };
        const bmKey = `${BOOKMARK_KEY_PREFIX}${bm.id}`;
        this.markDirty(bmKey);
        changedKeys.push(bmKey);
        movedCount++;
      }
    }

    this.data.folders[folderId] = {
      ...folder,
      isSystem: false,
      deletedAt: now,
      updatedAt: now
    };
    const flKey = `${FOLDER_KEY_PREFIX}${folderId}`;
    this.markDirty(flKey);
    changedKeys.push(flKey);

    await this.persistAndPush(changedKeys);
    return movedCount;
  }

  // --- Bookmark Management ---

  findDuplicateByUrl(rawUrl: string, excludeId?: string): BookmarkRecord | null {
    const parsed = validateBookmarkUrl(rawUrl);
    if (!parsed.ok) return null;
    for (const bm of Object.values(this.data.bookmarks)) {
      if (bm.deletedAt !== null) continue;
      if (excludeId && bm.id === excludeId) continue;
      if (getCanonicalKeyFromString(bm.url) === parsed.canonicalKey) {
        return bm;
      }
    }
    return null;
  }

  async addBookmark(input: AddBookmarkInput): Promise<BookmarkRecord> {
    const parsed = validateBookmarkUrl(input.url);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }

    const dup = this.findDuplicateByUrl(parsed.url);
    if (dup) {
      throw new Error(`该网址已收藏在「${this.getFolderName(dup.folderId)}」中（${dup.title}）`);
    }

    const folderId = this.resolveValidFolderId(input.folderId);
    const now = Date.now();
    const record: BookmarkRecord = {
      id: generateId(),
      url: parsed.url,
      title: input.title?.trim() || parsed.hostname,
      faviconUrl: input.faviconUrl?.trim() || `${parsed.origin}/favicon.ico`,
      folderId,
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    };

    this.data.bookmarks[record.id] = record;
    const key = `${BOOKMARK_KEY_PREFIX}${record.id}`;
    this.markDirty(key);
    await this.persistAndPush([key]);
    return record;
  }

  async updateBookmark(id: string, patch: UpdateBookmarkInput): Promise<BookmarkRecord> {
    const existing = this.data.bookmarks[id];
    if (!existing || existing.deletedAt !== null) {
      throw new Error("书签不存在");
    }

    let nextUrl = existing.url;
    let nextFavicon = patch.faviconUrl !== undefined ? patch.faviconUrl.trim() : existing.faviconUrl;
    if (patch.url !== undefined) {
      const parsed = validateBookmarkUrl(patch.url);
      if (!parsed.ok) {
        throw new Error(parsed.error);
      }
      const dup = this.findDuplicateByUrl(parsed.url, id);
      if (dup) {
        throw new Error(`该网址已存在于书签「${dup.title}」`);
      }
      nextUrl = parsed.url;
      if (patch.faviconUrl === undefined) {
        nextFavicon = `${parsed.origin}/favicon.ico`;
      }
    }

    const nextFolderId =
      patch.folderId !== undefined ? this.resolveValidFolderId(patch.folderId) : existing.folderId;

    const updated: BookmarkRecord = {
      ...existing,
      url: nextUrl,
      title: patch.title !== undefined ? patch.title.trim() || extractDomainLabel(nextUrl) : existing.title,
      faviconUrl: nextFavicon,
      folderId: nextFolderId,
      updatedAt: this.nextTimestamp(existing.updatedAt)
    };

    this.data.bookmarks[id] = updated;
    const key = `${BOOKMARK_KEY_PREFIX}${id}`;
    this.markDirty(key);
    await this.persistAndPush([key]);
    return updated;
  }

  async moveBookmark(id: string, targetFolderId: string): Promise<BookmarkRecord> {
    return this.updateBookmark(id, { folderId: targetFolderId });
  }

  async deleteBookmark(id: string): Promise<void> {
    const existing = this.data.bookmarks[id];
    if (!existing || existing.deletedAt !== null) return;

    const now = this.nextTimestamp(existing.updatedAt);
    this.data.bookmarks[id] = {
      ...existing,
      deletedAt: now,
      updatedAt: now
    };
    const key = `${BOOKMARK_KEY_PREFIX}${id}`;
    this.markDirty(key);
    await this.persistAndPush([key]);
  }

  listBookmarks(query: ListBookmarksQuery): BookmarkRecord[] {
    const search = (query.search ?? "").trim().toLowerCase();
    const sort = query.sort ?? "newest";

    const results = Object.values(this.data.bookmarks).filter((bm) => {
      if (bm.deletedAt !== null) return false;
      if (query.folderId !== SYSTEM_FOLDER_IDS.ALL && bm.folderId !== query.folderId) {
        return false;
      }
      if (search) {
        const domain = extractDomainLabel(bm.url).toLowerCase();
        return (
          bm.title.toLowerCase().includes(search) ||
          bm.url.toLowerCase().includes(search) ||
          domain.includes(search)
        );
      }
      return true;
    });

    if (sort === "title") {
      results.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    } else {
      results.sort((a, b) => b.createdAt - a.createdAt);
    }
    return results;
  }

  countBookmarksInFolder(folderId: string): number {
    let count = 0;
    for (const bm of Object.values(this.data.bookmarks)) {
      if (bm.deletedAt !== null) continue;
      if (folderId === SYSTEM_FOLDER_IDS.ALL || bm.folderId === folderId) {
        count++;
      }
    }
    return count;
  }

  // --- Cross-Device Record-Level Sync via Nexus SDK ---

  async syncWithNexus(forceRemotePull = false, silent = false): Promise<void> {
    if (!this.nexus.isAvailable() || this.syncing) return;
    this.attachNexusSubscription();
    this.syncing = true;
    if (!silent) {
      this.emitStatusChange();
    }
    let dataChanged = false;
    try {
      if (forceRemotePull && this.nexus.triggerRemoteSync) {
        try {
          await this.nexus.triggerRemoteSync();
        } catch {
          // Best-effort remote pull
        }
      }
      dataChanged = await this.pullAndMergeFromNexus();
      await this.flushDirtyRecords();
    } finally {
      this.syncing = false;
      if (dataChanged) {
        this.emitChange();
      } else if (!silent) {
        this.emitStatusChange();
      }
    }
  }

  async syncFromNexus(): Promise<void> {
    if (!this.nexus.isAvailable() || this.syncing) return;
    this.syncing = true;
    let changed = false;
    try {
      changed = await this.pullAndMergeFromNexus();
      if (changed) {
        await this.local.save(this.data);
      }
    } finally {
      this.syncing = false;
      if (changed) {
        this.emitChange();
      }
    }
  }

  private async pullAndMergeFromNexus(): Promise<boolean> {
    const remoteItems = await this.nexus.listRecords();
    let changed = false;

    for (const item of remoteItems) {
      if (item.key.startsWith(BOOKMARK_KEY_PREFIX)) {
        const remote = item.value as BookmarkRecord;
        if (!remote?.id) continue;
        const local = this.data.bookmarks[remote.id];
        if (!local || remote.updatedAt > local.updatedAt) {
          this.data.bookmarks[remote.id] = remote;
          this.unmarkDirty(item.key);
          changed = true;
        } else if (local.updatedAt > remote.updatedAt) {
          this.markDirty(item.key);
        }
      } else if (item.key.startsWith(FOLDER_KEY_PREFIX)) {
        const remote = item.value as FolderRecord;
        if (!remote?.id || isSystemFolderId(remote.id)) continue;
        const local = this.data.folders[remote.id];
        if (!local || remote.updatedAt > local.updatedAt) {
          this.data.folders[remote.id] = remote;
          this.unmarkDirty(item.key);
          changed = true;
        } else if (local.updatedAt > remote.updatedAt) {
          this.markDirty(item.key);
        }
      }
    }

    // Ensure any local records not yet present on remote are queued for upload
    const remoteKeys = new Set(remoteItems.map((i) => i.key));
    for (const id of Object.keys(this.data.bookmarks)) {
      const k = `${BOOKMARK_KEY_PREFIX}${id}`;
      if (!remoteKeys.has(k)) this.markDirty(k);
    }
    for (const id of Object.keys(this.data.folders)) {
      if (isSystemFolderId(id)) continue;
      const k = `${FOLDER_KEY_PREFIX}${id}`;
      if (!remoteKeys.has(k)) this.markDirty(k);
    }

    if (changed) {
      await this.local.save(this.data);
    }
    return changed;
  }

  private async flushDirtyRecords(): Promise<void> {
    if (!this.nexus.isAvailable() || this.data.dirtyKeys.length === 0) return;

    const pending = [...this.data.dirtyKeys];
    let flushedAny = false;
    for (const key of pending) {
      const record = this.getRecordBySyncKey(key);
      if (!record) {
        this.unmarkDirty(key);
        flushedAny = true;
        continue;
      }
      try {
        await this.nexus.putRecord(key, record);
        this.unmarkDirty(key);
        flushedAny = true;
      } catch {
        // Offline or SDK busy: keep in dirtyKeys for retry when online
      }
    }
    if (flushedAny) {
      await this.local.save(this.data);
    }
  }

  private async persistAndPush(keys: string[]): Promise<void> {
    await this.local.save(this.data);
    this.emitChange();

    if (!this.nexus.isAvailable()) return;
    let pushedAny = false;
    for (const key of keys) {
      const record = this.getRecordBySyncKey(key);
      if (!record) continue;
      try {
        await this.nexus.putRecord(key, record);
        this.unmarkDirty(key);
        pushedAny = true;
      } catch {
        // Stay in dirtyKeys for automatic retry
      }
    }
    if (pushedAny) {
      await this.local.save(this.data);
      this.emitStatusChange();
    }
  }

  private getRecordBySyncKey(key: string): BookmarkRecord | FolderRecord | null {
    if (key.startsWith(BOOKMARK_KEY_PREFIX)) {
      return this.data.bookmarks[key.slice(BOOKMARK_KEY_PREFIX.length)] ?? null;
    }
    if (key.startsWith(FOLDER_KEY_PREFIX)) {
      return this.data.folders[key.slice(FOLDER_KEY_PREFIX.length)] ?? null;
    }
    return null;
  }

  private resolveValidFolderId(folderId?: string): string {
    const activeFolders = this.listFolders();
    if (folderId && folderId !== SYSTEM_FOLDER_IDS.ALL) {
      if (activeFolders.some((f) => f.id === folderId)) {
        return folderId;
      }
    }
    return activeFolders[0]?.id ?? "";
  }

  private nextTimestamp(previous?: number): number {
    return Math.max(Date.now(), (previous ?? 0) + 1);
  }

  private markDirty(key: string): void {
    if (!this.data.dirtyKeys.includes(key)) {
      this.data.dirtyKeys.push(key);
    }
  }

  private unmarkDirty(key: string): void {
    const idx = this.data.dirtyKeys.indexOf(key);
    if (idx >= 0) {
      this.data.dirtyKeys.splice(idx, 1);
    }
  }
}
