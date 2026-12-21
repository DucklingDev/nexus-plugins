import {
  DEFAULT_SORT_SETTINGS,
  type FolderOrderRecord,
  SORT_NAMESPACE,
  SORT_SCHEMA_VERSION,
  type SortSettings,
  type SortSnapshot,
  applyCustomOrder,
  baseNameOf,
  folderOrderId,
  isFolderOrderRecord,
  nextTimestamp,
  normalizeFolderPath,
  orderStorageKey,
  parentPathOf,
  reorderNameList
} from "../models/sort";

export interface LocalSortStore {
  load(): Promise<SortSnapshot | null>;
  save(snapshot: SortSnapshot): Promise<void>;
}

export interface NexusSDKLike {
  auth?: { isAuthenticated?: () => boolean };
  sync?: { getConnectionState?: () => string };
  storage: {
    get<T = unknown>(namespace: string, key: string): Promise<T | null>;
    set<T = unknown>(namespace: string, key: string, value: T): Promise<void>;
    list(namespace: string): Promise<Array<{ key: string; value: unknown }>>;
  };
  events?: {
    on(event: string, listener: (payload: { namespace?: string; key?: string }) => void): () => void;
  };
}

export type SortSyncStatus = "synced" | "connecting" | "local";

export class SortService {
  settings: SortSettings = { ...DEFAULT_SORT_SETTINGS };
  private orderMap = new Map<string, FolderOrderRecord>();
  private dataListeners = new Set<() => void>();
  private statusListeners = new Set<() => void>();

  private sdk: NexusSDKLike | null = null;
  private unsubStorage: (() => void) | null = null;
  private unsubSyncComplete: (() => void) | null = null;
  private syncStatus: SortSyncStatus = "local";
  private syncing = false;
  private pendingSync = false;

  constructor(
    private readonly localStore: LocalSortStore,
    private readonly getSdk: () => NexusSDKLike | null = () =>
      typeof window !== "undefined"
        ? ((window as unknown as { __NEXUS_SDK__?: NexusSDKLike }).__NEXUS_SDK__ ?? null)
        : null
  ) {}

  async init(): Promise<void> {
    const saved = await this.localStore.load();
    if (saved) {
      if (saved.settings) {
        this.settings = { ...DEFAULT_SORT_SETTINGS, ...saved.settings };
      }
      for (const rec of Object.values(saved.orders ?? {})) {
        if (isFolderOrderRecord(rec)) {
          this.orderMap.set(rec.id, rec);
        }
      }
    }
    this.tryAttachSdk();
    if (this.sdk) {
      await this.syncFromSdk(true);
    }
  }

  destroy(): void {
    this.unsubStorage?.();
    this.unsubStorage = null;
    this.unsubSyncComplete?.();
    this.unsubSyncComplete = null;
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

  getSyncStatus(): SortSyncStatus {
    return this.syncStatus;
  }

  private emitData(): void {
    for (const cb of this.dataListeners) cb();
  }

  private setSyncStatus(next: SortSyncStatus): void {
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
    this.unsubStorage?.();
    this.unsubSyncComplete?.();
    this.sdk = found;
    this.refreshStatus();

    if (found.events) {
      this.unsubStorage = found.events.on("storage:changed", (payload) => {
        if (payload?.namespace === SORT_NAMESPACE) {
          void this.handleStorageChanged(payload.key);
        }
      });
      this.unsubSyncComplete = found.events.on("sync:complete", () => {
        void this.syncFromSdk(true);
      });
    }
    return true;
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
      schemaVersion: SORT_SCHEMA_VERSION,
      settings: this.settings,
      orders: Object.fromEntries(this.orderMap.entries())
    });
  }

  private async pushRecord(rec: FolderOrderRecord): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return;
    try {
      await this.sdk.storage.set(SORT_NAMESPACE, orderStorageKey(rec.id), rec);
      this.refreshStatus();
    } catch (err) {
      console.warn("[Nexus Sort] SDK push failed:", err);
    }
  }

  private async handleStorageChanged(key?: string): Promise<void> {
    if (!this.sdk) return;
    if (key && key.includes(".conflict-")) return;
    if (key && key.startsWith("order-")) {
      try {
        const val = await this.sdk.storage.get(SORT_NAMESPACE, key);
        if (isFolderOrderRecord(val)) {
          const local = this.orderMap.get(val.id);
          if (!local || val.updatedAt > local.updatedAt) {
            this.orderMap.set(val.id, val);
            this.emitData();
            await this.persistLocal();
          }
          return;
        }
      } catch {
        // fall through to full sync
      }
    }
    await this.syncFromSdk(true);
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
      const remote = await this.sdk.storage.list(SORT_NAMESPACE);
      const remoteIds = new Set<string>();
      let changed = false;

      for (const entry of remote) {
        if (entry.key.includes(".conflict-")) continue;
        if (entry.key.startsWith("order-") && isFolderOrderRecord(entry.value)) {
          remoteIds.add(entry.value.id);
          const local = this.orderMap.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.orderMap.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(SORT_NAMESPACE, orderStorageKey(local.id), local);
          }
        }
      }

      for (const rec of this.orderMap.values()) {
        if (!remoteIds.has(rec.id)) {
          await this.sdk.storage.set(SORT_NAMESPACE, orderStorageKey(rec.id), rec);
        }
      }

      if (changed) {
        await this.persistLocal();
        this.emitData();
      }
      this.refreshStatus();
    } catch (err) {
      console.warn("[Nexus Sort] syncFromSdk failed:", err);
    } finally {
      this.syncing = false;
      if (this.pendingSync) {
        this.pendingSync = false;
        void this.syncFromSdk(true);
      }
    }
  }

  // --- Queries & Sorting ---

  getFolderOrder(folderPath: string): string[] | null {
    if (!this.settings.enabled) return null;
    const norm = normalizeFolderPath(folderPath);
    const rec = this.orderMap.get(folderOrderId(norm));
    if (!rec || rec.deletedAt !== null || rec.order.length === 0) return null;
    return rec.order;
  }

  hasCustomOrder(folderPath: string): boolean {
    const norm = normalizeFolderPath(folderPath);
    const rec = this.orderMap.get(folderOrderId(norm));
    return Boolean(rec && rec.deletedAt === null && rec.order.length > 0);
  }

  getActiveFolderCount(): number {
    let n = 0;
    for (const rec of this.orderMap.values()) {
      if (rec.deletedAt === null && rec.order.length > 0) n++;
    }
    return n;
  }

  sortChildren<T>(folderPath: string, items: T[], getName: (item: T) => string): T[] {
    const saved = this.getFolderOrder(folderPath);
    return applyCustomOrder(items, getName, saved);
  }

  // --- Mutations ---

  async setFolderOrder(folderPath: string, order: string[]): Promise<FolderOrderRecord> {
    const norm = normalizeFolderPath(folderPath);
    const id = folderOrderId(norm);
    const existing = this.orderMap.get(id);
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const name of order) {
      if (name && !seen.has(name)) {
        seen.add(name);
        unique.push(name);
      }
    }

    const record: FolderOrderRecord = {
      id,
      folderPath: norm,
      order: unique,
      updatedAt: nextTimestamp(existing?.updatedAt),
      deletedAt: null
    };
    this.orderMap.set(id, record);
    await this.persistLocal();
    this.emitData();
    await this.pushRecord(record);
    return record;
  }

  async moveItem(
    folderPath: string,
    currentVisibleNames: string[],
    draggedName: string,
    targetName: string,
    position: "before" | "after"
  ): Promise<string[]> {
    const nextOrder = reorderNameList(currentVisibleNames, draggedName, targetName, position);
    await this.setFolderOrder(folderPath, nextOrder);
    return nextOrder;
  }

  async stepItem(folderPath: string, currentVisibleNames: string[], itemName: string, delta: -1 | 1): Promise<void> {
    const idx = currentVisibleNames.indexOf(itemName);
    if (idx < 0) return;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= currentVisibleNames.length) return;
    const next = [...currentVisibleNames];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved!);
    await this.setFolderOrder(folderPath, next);
  }

  async moveToTop(folderPath: string, currentVisibleNames: string[], itemName: string): Promise<void> {
    const without = currentVisibleNames.filter((n) => n !== itemName);
    await this.setFolderOrder(folderPath, [itemName, ...without]);
  }

  async resetFolder(folderPath: string): Promise<void> {
    const norm = normalizeFolderPath(folderPath);
    const id = folderOrderId(norm);
    const existing = this.orderMap.get(id);
    if (!existing || existing.deletedAt !== null) return;
    const now = nextTimestamp(existing.updatedAt);
    const deleted: FolderOrderRecord = { ...existing, order: [], deletedAt: now, updatedAt: now };
    this.orderMap.set(id, deleted);
    await this.persistLocal();
    this.emitData();
    await this.pushRecord(deleted);
  }

  async resetAll(): Promise<void> {
    const toPush: FolderOrderRecord[] = [];
    for (const rec of this.orderMap.values()) {
      if (rec.deletedAt === null) {
        const now = nextTimestamp(rec.updatedAt);
        const deleted: FolderOrderRecord = { ...rec, order: [], deletedAt: now, updatedAt: now };
        this.orderMap.set(rec.id, deleted);
        toPush.push(deleted);
      }
    }
    if (toPush.length === 0) return;
    await this.persistLocal();
    this.emitData();
    for (const rec of toPush) {
      await this.pushRecord(rec);
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (this.settings.enabled === enabled) return;
    this.settings = { ...this.settings, enabled };
    await this.persistLocal();
    this.emitData();
  }

  /**
   * Keeps custom order intact when a user renames a file or folder inside the same parent.
   */
  async handleVaultRename(oldPath: string, newPath: string): Promise<void> {
    const oldParent = parentPathOf(oldPath);
    const newParent = parentPathOf(newPath);
    const oldName = baseNameOf(oldPath);
    const newName = baseNameOf(newPath);

    if (oldParent === newParent && oldName !== newName) {
      const existing = this.getFolderOrder(oldParent);
      if (existing && existing.includes(oldName)) {
        const updated = existing.map((n) => (n === oldName ? newName : n));
        await this.setFolderOrder(oldParent, updated);
      }
    }

    // If a folder itself was renamed and had its own custom child order, migrate it to the new path
    const oldFolderId = folderOrderId(oldPath);
    const oldFolderRec = this.orderMap.get(oldFolderId);
    if (oldFolderRec && oldFolderRec.deletedAt === null && oldFolderRec.order.length > 0) {
      await this.setFolderOrder(newPath, oldFolderRec.order);
      await this.resetFolder(oldPath);
    }
  }
}
