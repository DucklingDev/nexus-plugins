import {
  type AssetItem,
  type AssetPortfolioSummary,
  type AssetPrefs,
  type AssetSnapshot,
  type AssetSortKey,
  type AssetStatus,
  DEFAULT_ASSET_RATES,
  computeAssetMetrics,
  convertCurrency,
  createAssetId,
  roundMoney,
  todayDateKey
} from "../models/asset";

export interface NexusSdkLike {
  auth?: { isAuthenticated?: () => boolean };
  sync?: { getConnectionState?: () => string };
  storage: {
    get<T = unknown>(namespace: string, key: string): Promise<T | null>;
    set<T = unknown>(namespace: string, key: string, value: T): Promise<void>;
    list(namespace: string): Promise<Array<{ key: string; value: unknown }>>;
  };
  events?: {
    on(
      event: string,
      listener: (payload?: { namespace?: string; key?: string }) => void
    ): () => void;
  };
}

export interface AssetsServiceHost {
  loadLocalSnapshot(): Promise<AssetSnapshot | null>;
  saveLocalSnapshot(snapshot: AssetSnapshot): Promise<void>;
  getNexusSdk?: () => NexusSdkLike | null;
}

const NAMESPACE = "nexus-assets";

export class AssetsService {
  private prefs: AssetPrefs = {
    baseCurrency: "CNY",
    exchangeRates: { ...DEFAULT_ASSET_RATES },
    updatedAt: 0
  };
  private items = new Map<string, AssetItem>();
  private listeners = new Set<() => void>();

  private sdk: NexusSdkLike | null = null;
  private sdkUnsubs: Array<() => void> = [];
  private syncing = false;
  private pendingSync = false;
  private syncStatus: "synced" | "connecting" | "local" = "local";

  constructor(private readonly host: AssetsServiceHost) {}

  async init(): Promise<void> {
    const local = await this.host.loadLocalSnapshot();
    if (local) {
      if (local.prefs) {
        this.prefs = {
          baseCurrency: local.prefs.baseCurrency || "CNY",
          exchangeRates: { ...DEFAULT_ASSET_RATES, ...(local.prefs.exchangeRates ?? {}) },
          updatedAt: local.prefs.updatedAt ?? 0
        };
      }
      for (const item of local.items ?? []) {
        this.items.set(item.id, item);
      }
    }

    if (this.tryAttachSdk()) {
      await this.syncFromSdk();
    }

    await this.persistLocal();
    this.emit();
  }

  destroy(): void {
    for (const u of this.sdkUnsubs) {
      try {
        u();
      } catch {
        // ignore
      }
    }
    this.sdkUnsubs = [];
    this.listeners.clear();
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        // ignore
      }
    }
  }

  getSyncStatus(): "synced" | "connecting" | "local" {
    return this.syncStatus;
  }

  tryAttachSdk(): boolean {
    if (this.sdk) return true;
    const sdk =
      this.host.getNexusSdk?.() ??
      (typeof window !== "undefined"
        ? ((window as unknown as { __NEXUS_SDK__?: NexusSdkLike }).__NEXUS_SDK__ ?? null)
        : null);
    if (!sdk || !sdk.storage || typeof sdk.storage.list !== "function") {
      this.syncStatus = "local";
      return false;
    }

    this.sdk = sdk;
    this.syncStatus = "connecting";

    if (sdk.events && typeof sdk.events.on === "function") {
      const unsubStorage = sdk.events.on("storage:changed", (payload) => {
        if (payload?.namespace && payload.namespace !== NAMESPACE) return;
        if (payload?.key && payload.key.includes(".conflict-")) return;
        if (payload?.key) {
          void this.readSingleKeyFromSdk(payload.key);
        } else {
          void this.syncFromSdk();
        }
      });
      const unsubSync = sdk.events.on("sync:complete", () => {
        void this.syncFromSdk();
      });
      this.sdkUnsubs.push(unsubStorage, unsubSync);
    }

    return true;
  }

  private async persistLocal(): Promise<void> {
    await this.host.saveLocalSnapshot({
      prefs: this.prefs,
      items: Array.from(this.items.values())
    });
  }

  private async pushKey(key: string, data: unknown): Promise<void> {
    if (!this.sdk) return;
    try {
      await this.sdk.storage.set(NAMESPACE, key, data);
      this.syncStatus = "synced";
    } catch {
      // keep local
    }
  }

  private applyRemoteEntry(key: string, raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    if (key === "prefs") {
      const inc = raw as AssetPrefs;
      if ((inc.updatedAt ?? 0) > (this.prefs.updatedAt ?? 0)) {
        this.prefs = {
          baseCurrency: inc.baseCurrency || "CNY",
          exchangeRates: { ...DEFAULT_ASSET_RATES, ...(inc.exchangeRates ?? {}) },
          updatedAt: inc.updatedAt ?? Date.now()
        };
        return true;
      }
      return false;
    }
    if (key.startsWith("item-")) {
      const inc = raw as AssetItem;
      const existing = this.items.get(inc.id);
      if (!existing || inc.updatedAt > existing.updatedAt) {
        this.items.set(inc.id, inc);
        return true;
      }
    }
    return false;
  }

  private async readSingleKeyFromSdk(key: string): Promise<void> {
    if (!this.sdk || key.includes(".conflict-")) return;
    try {
      const raw = await this.sdk.storage.get<Record<string, unknown>>(NAMESPACE, key);
      if (!raw) return;
      if (this.applyRemoteEntry(key, raw)) {
        this.syncStatus = "synced";
        await this.persistLocal();
        this.emit();
      }
    } catch {
      // ignore
    }
  }

  async syncFromSdk(): Promise<void> {
    if (!this.sdk) return;
    if (this.syncing) {
      this.pendingSync = true;
      return;
    }
    this.syncing = true;
    try {
      const entries = (await this.sdk.storage.list(NAMESPACE)).filter(
        (e) => !e.key.includes(".conflict-")
      );
      let changed = false;
      const remoteKeys = new Set<string>();

      for (const entry of entries) {
        remoteKeys.add(entry.key);
        if (this.applyRemoteEntry(entry.key, entry.value)) {
          changed = true;
        }
      }

      if (this.prefs.updatedAt > 0 && !remoteKeys.has("prefs")) {
        await this.pushKey("prefs", this.prefs);
      }
      for (const item of this.items.values()) {
        if (!remoteKeys.has(item.id)) {
          await this.pushKey(item.id, item);
        }
      }

      this.syncStatus = "synced";
      if (changed) {
        await this.persistLocal();
      }
      this.emit();
    } catch {
      // ignore
    } finally {
      this.syncing = false;
      if (this.pendingSync) {
        this.pendingSync = false;
        void this.syncFromSdk();
      }
    }
  }

  getPrefs(): AssetPrefs {
    return {
      ...this.prefs,
      exchangeRates: { ...DEFAULT_ASSET_RATES, ...this.prefs.exchangeRates }
    };
  }

  async updatePrefs(patch: {
    baseCurrency?: string;
    exchangeRates?: Record<string, number>;
  }): Promise<void> {
    this.prefs = {
      baseCurrency: patch.baseCurrency ?? this.prefs.baseCurrency,
      exchangeRates: {
        ...DEFAULT_ASSET_RATES,
        ...this.prefs.exchangeRates,
        ...(patch.exchangeRates ?? {})
      },
      updatedAt: Date.now()
    };
    await this.persistLocal();
    await this.pushKey("prefs", this.prefs);
    this.emit();
  }

  toBaseCurrency(amount: number, currency: string): number {
    return convertCurrency(amount, currency, this.prefs.baseCurrency, this.prefs.exchangeRates);
  }

  getItems(filter?: {
    status?: AssetStatus | "all";
    category?: string;
    query?: string;
    sort?: AssetSortKey;
    now?: Date;
  }): AssetItem[] {
    const now = filter?.now ?? new Date();
    const q = filter?.query?.trim().toLowerCase() ?? "";
    const list = Array.from(this.items.values()).filter((item) => {
      if (item.deleted) return false;
      if (filter?.status && filter.status !== "all" && item.status !== filter.status) return false;
      if (filter?.category && item.category !== filter.category) return false;
      if (q) {
        const hay = `${item.name} ${item.brand ?? ""} ${item.category} ${item.note} ${item.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sort = filter?.sort ?? "recent";
    return list.sort((a, b) => {
      const ma = computeAssetMetrics(a, now);
      const mb = computeAssetMetrics(b, now);
      if (sort === "cost_desc") {
        return this.toBaseCurrency(mb.primaryCost, b.currency) - this.toBaseCurrency(ma.primaryCost, a.currency);
      }
      if (sort === "cost_asc") {
        return this.toBaseCurrency(ma.primaryCost, a.currency) - this.toBaseCurrency(mb.primaryCost, b.currency);
      }
      if (sort === "price_desc") {
        return this.toBaseCurrency(mb.totalSpent, b.currency) - this.toBaseCurrency(ma.totalSpent, a.currency);
      }
      if (sort === "days_desc") {
        return mb.daysUsed - ma.daysUsed;
      }
      return b.purchaseDate.localeCompare(a.purchaseDate) || b.createdAt - a.createdAt;
    });
  }

  async saveItem(
    input: Omit<AssetItem, "id" | "createdAt" | "updatedAt"> & { id?: string }
  ): Promise<AssetItem> {
    const now = Date.now();
    const existing = input.id ? this.items.get(input.id) : undefined;
    const item: AssetItem = {
      id: existing?.id ?? createAssetId("item"),
      name: input.name.trim(),
      brand: input.brand?.trim() || undefined,
      category: input.category.trim() || "其他",
      currency: (input.currency || this.prefs.baseCurrency).toUpperCase(),
      price: roundMoney(Math.max(0, input.price)),
      extraCosts: input.extraCosts ?? [],
      purchaseDate: input.purchaseDate || todayDateKey(),
      pricingMode: input.pricingMode || "per_day",
      useCount: Math.max(0, Math.floor(input.useCount || 0)),
      expectedDays: input.expectedDays && input.expectedDays > 0 ? Math.floor(input.expectedDays) : undefined,
      warrantyEndDate: input.warrantyEndDate?.trim() || undefined,
      status: input.status || "active",
      retiredDate: input.status === "retired" ? input.retiredDate || todayDateKey() : undefined,
      resalePrice:
        input.status === "retired" && input.resalePrice !== undefined
          ? roundMoney(Math.max(0, input.resalePrice))
          : undefined,
      photoPath: input.photoPath?.trim() || undefined,
      photoThumb: input.photoThumb || undefined,
      linkedNotePath: input.linkedNotePath?.trim() || undefined,
      note: (input.note ?? "").trim(),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deleted: false
    };

    this.items.set(item.id, item);
    await this.persistLocal();
    await this.pushKey(item.id, item);
    this.emit();
    return item;
  }

  async incrementUseCount(id: string, delta = 1): Promise<AssetItem | null> {
    const existing = this.items.get(id);
    if (!existing || existing.deleted) return null;
    const updated: AssetItem = {
      ...existing,
      useCount: Math.max(0, (existing.useCount || 0) + delta),
      updatedAt: Date.now()
    };
    this.items.set(id, updated);
    await this.persistLocal();
    await this.pushKey(id, updated);
    this.emit();
    return updated;
  }

  async retireItem(id: string, resalePrice = 0, retiredDate = todayDateKey()): Promise<AssetItem | null> {
    const existing = this.items.get(id);
    if (!existing || existing.deleted) return null;
    const updated: AssetItem = {
      ...existing,
      status: "retired",
      retiredDate,
      resalePrice: roundMoney(Math.max(0, resalePrice)),
      updatedAt: Date.now()
    };
    this.items.set(id, updated);
    await this.persistLocal();
    await this.pushKey(id, updated);
    this.emit();
    return updated;
  }

  async deleteItem(id: string): Promise<void> {
    const existing = this.items.get(id);
    if (!existing) return;
    const tomb: AssetItem = { ...existing, deleted: true, updatedAt: Date.now() };
    this.items.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  getPortfolioSummary(now = new Date()): AssetPortfolioSummary {
    const all = this.getItems({ status: "all", now });
    let activeCount = 0;
    let retiredCount = 0;
    let totalActiveValue = 0;
    let totalDailyAmortization = 0;
    let totalResaleRecovered = 0;
    let bestValueItem: { item: AssetItem; costPerDayBase: number } | null = null;

    for (const item of all) {
      const m = computeAssetMetrics(item, now);
      if (item.status === "active") {
        activeCount++;
        totalActiveValue += this.toBaseCurrency(m.totalSpent, item.currency);
        const dailyBase = this.toBaseCurrency(m.costPerDay, item.currency);
        totalDailyAmortization += dailyBase;
        if (
          m.daysUsed >= 7 &&
          (!bestValueItem || dailyBase < bestValueItem.costPerDayBase)
        ) {
          bestValueItem = { item, costPerDayBase: dailyBase };
        }
      } else {
        retiredCount++;
        totalResaleRecovered += this.toBaseCurrency(item.resalePrice ?? 0, item.currency);
      }
    }

    return {
      baseCurrency: this.prefs.baseCurrency,
      activeCount,
      retiredCount,
      totalActiveValue: roundMoney(totalActiveValue),
      totalDailyAmortization: roundMoney(totalDailyAmortization),
      totalResaleRecovered: roundMoney(totalResaleRecovered),
      bestValueItem
    };
  }
}
