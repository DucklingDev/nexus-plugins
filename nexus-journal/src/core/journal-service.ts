import {
  type CachedKlineBundle,
  type Candle,
  type JournalSnapshot,
  type JournalStats,
  SESSION_LABELS,
  type Timeframe,
  type TradeRecord,
  type TradingAccount,
  type TradingSession,
  computeRMultiple,
  createId,
  parseLocalDateTimeSec,
  roundNum
} from "../models/journal";
import { type HttpFetcher, fetchMarketCandles } from "./market-data";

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

export interface JournalServiceHost {
  loadLocalSnapshot(): Promise<JournalSnapshot | null>;
  saveLocalSnapshot(snapshot: JournalSnapshot): Promise<void>;
  readKlineCache(tradeId: string, timeframe: Timeframe): Promise<CachedKlineBundle | null>;
  writeKlineCache(bundle: CachedKlineBundle): Promise<void>;
  httpFetcher?: HttpFetcher;
  getNexusSdk?: () => NexusSdkLike | null;
}

const NAMESPACE = "nexus-journal";

export class JournalService {
  private accounts = new Map<string, TradingAccount>();
  private trades = new Map<string, TradeRecord>();
  private memKlineCache = new Map<string, CachedKlineBundle>();
  private listeners = new Set<() => void>();

  private sdk: NexusSdkLike | null = null;
  private sdkUnsubs: Array<() => void> = [];
  private syncing = false;
  private pendingSync = false;
  private syncStatus: "synced" | "connecting" | "local" = "local";

  constructor(private readonly host: JournalServiceHost) {}

  async init(): Promise<void> {
    const local = await this.host.loadLocalSnapshot();
    if (local) {
      for (const a of local.accounts ?? []) this.accounts.set(a.id, a);
      for (const t of local.trades ?? []) this.trades.set(t.id, t);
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
      accounts: Array.from(this.accounts.values()),
      trades: Array.from(this.trades.values())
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

  private applyRemote(key: string, raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    if (key.startsWith("acc-")) {
      const inc = raw as TradingAccount;
      const ex = this.accounts.get(inc.id);
      if (!ex || inc.updatedAt > ex.updatedAt) {
        this.accounts.set(inc.id, inc);
        return true;
      }
    } else if (key.startsWith("trd-")) {
      const inc = raw as TradeRecord;
      const ex = this.trades.get(inc.id);
      if (!ex || inc.updatedAt > ex.updatedAt) {
        this.trades.set(inc.id, inc);
        return true;
      }
    }
    return false;
  }

  private async readSingleKeyFromSdk(key: string): Promise<void> {
    if (!this.sdk || key.includes(".conflict-")) return;
    try {
      const raw = await this.sdk.storage.get(NAMESPACE, key);
      if (this.applyRemote(key, raw)) {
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
      for (const e of entries) {
        remoteKeys.add(e.key);
        if (this.applyRemote(e.key, e.value)) changed = true;
      }

      for (const a of this.accounts.values()) {
        if (!remoteKeys.has(a.id)) await this.pushKey(a.id, a);
      }
      for (const t of this.trades.values()) {
        if (!remoteKeys.has(t.id)) await this.pushKey(t.id, t);
      }

      this.syncStatus = "synced";
      if (changed) await this.persistLocal();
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

  // --- Accounts ---

  getAccounts(): TradingAccount[] {
    return Array.from(this.accounts.values())
      .filter((a) => !a.deleted)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  getAccountById(id: string): TradingAccount | undefined {
    const a = this.accounts.get(id);
    return a && !a.deleted ? a : undefined;
  }

  getAccountEquity(accountId: string): { equity: number; netPnl: number; returnPct: number; count: number } {
    const acc = this.getAccountById(accountId);
    if (!acc) return { equity: 0, netPnl: 0, returnPct: 0, count: 0 };
    let netPnl = 0;
    let count = 0;
    for (const t of this.trades.values()) {
      if (t.deleted || t.accountId !== accountId) continue;
      count++;
      if (t.status === "closed") netPnl += t.pnl;
    }
    netPnl = roundNum(netPnl, 2);
    const equity = roundNum(acc.initialBalance + netPnl, 2);
    const returnPct =
      acc.initialBalance > 0 ? roundNum((netPnl / acc.initialBalance) * 100, 2) : 0;
    return { equity, netPnl, returnPct, count };
  }

  async saveAccount(
    input: Omit<TradingAccount, "id" | "createdAt" | "updatedAt"> & { id?: string }
  ): Promise<TradingAccount> {
    const now = Date.now();
    const ex = input.id ? this.accounts.get(input.id) : undefined;
    const acc: TradingAccount = {
      id: ex?.id ?? createId("acc"),
      name: input.name.trim(),
      market: input.market,
      kind: input.kind,
      currency: (input.currency || "USD").toUpperCase(),
      initialBalance: roundNum(Math.max(0, input.initialBalance), 2),
      riskPerTradePct: input.riskPerTradePct,
      maxDailyLoss: input.maxDailyLoss,
      color: input.color || "#6366f1",
      note: (input.note ?? "").trim(),
      createdAt: ex?.createdAt ?? now,
      updatedAt: now,
      deleted: false
    };
    this.accounts.set(acc.id, acc);
    await this.persistLocal();
    await this.pushKey(acc.id, acc);
    this.emit();
    return acc;
  }

  async deleteAccount(id: string): Promise<void> {
    const ex = this.accounts.get(id);
    if (!ex) return;
    const tomb: TradingAccount = { ...ex, deleted: true, updatedAt: Date.now() };
    this.accounts.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  // --- Trades ---

  getTrades(filter?: {
    accountId?: string;
    market?: string;
    symbol?: string;
    date?: string; // YYYY-MM-DD
    query?: string;
  }): TradeRecord[] {
    const q = filter?.query?.trim().toLowerCase() ?? "";
    return Array.from(this.trades.values())
      .filter((t) => {
        if (t.deleted) return false;
        if (filter?.accountId && t.accountId !== filter.accountId) return false;
        if (filter?.market && t.market !== filter.market) return false;
        if (filter?.symbol && t.symbol.toUpperCase() !== filter.symbol.toUpperCase()) return false;
        if (filter?.date && !t.entryTime.startsWith(filter.date)) return false;
        if (q) {
          const hay = `${t.symbol} ${t.setups.join(" ")} ${t.emotions.join(" ")} ${t.entryReason} ${t.exitReview} ${t.lessons}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.entryTime.localeCompare(a.entryTime) || b.createdAt - a.createdAt);
  }

  getTradeById(id: string): TradeRecord | undefined {
    const t = this.trades.get(id);
    return t && !t.deleted ? t : undefined;
  }

  async saveTrade(
    input: Omit<TradeRecord, "id" | "createdAt" | "updatedAt"> & { id?: string }
  ): Promise<TradeRecord> {
    const now = Date.now();
    const ex = input.id ? this.trades.get(input.id) : undefined;
    const rMult =
      input.rMultiple ??
      computeRMultiple({
        direction: input.direction,
        entryPrice: input.entryPrice,
        exitPrice: input.exitPrice,
        stopLoss: input.stopLoss
      });

    const trade: TradeRecord = {
      id: ex?.id ?? createId("trd"),
      accountId: input.accountId,
      market: input.market,
      symbol: input.symbol.trim().toUpperCase(),
      direction: input.direction,
      status: input.status,
      entryTime: input.entryTime,
      entryPrice: input.entryPrice,
      exitTime: input.status === "closed" ? input.exitTime : undefined,
      exitPrice: input.status === "closed" ? input.exitPrice : undefined,
      quantity: Math.max(0.0001, input.quantity || 1),
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      commission: roundNum(Math.abs(input.commission || 0), 2),
      pnl: roundNum(input.pnl || 0, 2),
      rMultiple: rMult,
      session: input.session || "ny_am",
      setups: (input.setups ?? []).map((s) => s.trim()).filter(Boolean),
      emotions: (input.emotions ?? []).map((s) => s.trim()).filter(Boolean),
      rating: Math.max(1, Math.min(5, Math.round(input.rating || 3))),
      defaultTimeframe: input.defaultTimeframe || "15m",
      entryReason: (input.entryReason ?? "").trim(),
      exitReview: (input.exitReview ?? "").trim(),
      lessons: (input.lessons ?? "").trim(),
      screenshotPath: input.screenshotPath?.trim() || undefined,
      linkedNotePath: input.linkedNotePath?.trim() || undefined,
      createdAt: ex?.createdAt ?? now,
      updatedAt: now,
      deleted: false
    };

    this.trades.set(trade.id, trade);
    await this.persistLocal();
    await this.pushKey(trade.id, trade);
    this.emit();
    return trade;
  }

  async deleteTrade(id: string): Promise<void> {
    const ex = this.trades.get(id);
    if (!ex) return;
    const tomb: TradeRecord = { ...ex, deleted: true, updatedAt: Date.now() };
    this.trades.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  // --- Cached K-Line Loader (100 bars before entry + post-entry bars) ---

  async getOrFetchKlines(
    trade: TradeRecord,
    timeframe: Timeframe,
    forceRefresh = false
  ): Promise<{ candles: Candle[]; fromCache: boolean; fetchedAt: number }> {
    const cacheKey = `${trade.id}:${timeframe}`;

    if (!forceRefresh) {
      const mem = this.memKlineCache.get(cacheKey);
      if (mem && mem.candles.length > 0) {
        return { candles: mem.candles, fromCache: true, fetchedAt: mem.fetchedAt };
      }
      const disk = await this.host.readKlineCache(trade.id, timeframe);
      if (disk && disk.candles.length > 0) {
        this.memKlineCache.set(cacheKey, disk);
        return { candles: disk.candles, fromCache: true, fetchedAt: disk.fetchedAt };
      }
    }

    if (!this.host.httpFetcher) {
      throw new Error("未配置行情拉取器");
    }

    const entryTimeSec = parseLocalDateTimeSec(trade.entryTime);
    const exitTimeSec = trade.exitTime ? parseLocalDateTimeSec(trade.exitTime) : undefined;
    const candles = await fetchMarketCandles(this.host.httpFetcher, {
      market: trade.market,
      symbol: trade.symbol,
      timeframe,
      entryTimeSec,
      exitTimeSec,
      barsBefore: 100,
      barsAfter: 50
    });

    const bundle: CachedKlineBundle = {
      tradeId: trade.id,
      symbol: trade.symbol,
      market: trade.market,
      timeframe,
      fetchedAt: Date.now(),
      candles
    };

    this.memKlineCache.set(cacheKey, bundle);
    await this.host.writeKlineCache(bundle);
    return { candles, fromCache: false, fetchedAt: bundle.fetchedAt };
  }

  // --- Pro Trading Analytics ---

  computeStats(accountId?: string): JournalStats {
    const trades = this.getTrades(accountId ? { accountId } : undefined);
    const closed = trades
      .filter((t) => t.status === "closed")
      .sort((a, b) => a.entryTime.localeCompare(b.entryTime));

    let wins = 0;
    let losses = 0;
    let breakeven = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let rSum = 0;
    let rCount = 0;
    let curWinStreak = 0;
    let curLossStreak = 0;
    let bestStreak = 0;
    let worstStreak = 0;

    const startEquity = accountId
      ? (this.getAccountById(accountId)?.initialBalance ?? 0)
      : this.getAccounts().reduce((s, a) => s + a.initialBalance, 0);

    let runningEquity = startEquity;
    let peakEquity = startEquity;
    let maxDrawdown = 0;

    const equityCurve: JournalStats["equityCurve"] = [];
    const dailyPnl = new Map<string, { pnl: number; count: number; wins: number }>();
    const setupMap = new Map<string, { count: number; wins: number; pnl: number }>();
    const symMap = new Map<string, { count: number; wins: number; pnl: number }>();
    const sessMap = new Map<TradingSession, { count: number; wins: number; pnl: number }>();

    for (const t of closed) {
      if (t.pnl > 0) {
        wins++;
        grossProfit += t.pnl;
        curWinStreak++;
        curLossStreak = 0;
        if (curWinStreak > bestStreak) bestStreak = curWinStreak;
      } else if (t.pnl < 0) {
        losses++;
        grossLoss += Math.abs(t.pnl);
        curLossStreak++;
        curWinStreak = 0;
        if (curLossStreak > worstStreak) worstStreak = curLossStreak;
      } else {
        breakeven++;
      }

      if (t.rMultiple !== undefined && Number.isFinite(t.rMultiple)) {
        rSum += t.rMultiple;
        rCount++;
      }

      runningEquity = roundNum(runningEquity + t.pnl, 2);
      if (runningEquity > peakEquity) peakEquity = runningEquity;
      const dd = roundNum(peakEquity - runningEquity, 2);
      if (dd > maxDrawdown) maxDrawdown = dd;

      const dateKey = t.entryTime.slice(0, 10);
      equityCurve.push({ date: dateKey, equity: runningEquity, pnl: t.pnl, tradeId: t.id });

      const dCur = dailyPnl.get(dateKey) ?? { pnl: 0, count: 0, wins: 0 };
      dCur.pnl = roundNum(dCur.pnl + t.pnl, 2);
      dCur.count++;
      if (t.pnl > 0) dCur.wins++;
      dailyPnl.set(dateKey, dCur);

      for (const s of t.setups) {
        const sc = setupMap.get(s) ?? { count: 0, wins: 0, pnl: 0 };
        sc.count++;
        if (t.pnl > 0) sc.wins++;
        sc.pnl = roundNum(sc.pnl + t.pnl, 2);
        setupMap.set(s, sc);
      }

      const sy = symMap.get(t.symbol) ?? { count: 0, wins: 0, pnl: 0 };
      sy.count++;
      if (t.pnl > 0) sy.wins++;
      sy.pnl = roundNum(sy.pnl + t.pnl, 2);
      symMap.set(t.symbol, sy);

      const se = sessMap.get(t.session) ?? { count: 0, wins: 0, pnl: 0 };
      se.count++;
      if (t.pnl > 0) se.wins++;
      se.pnl = roundNum(se.pnl + t.pnl, 2);
      sessMap.set(t.session, se);
    }

    const netPnl = roundNum(grossProfit - grossLoss, 2);
    const winRate = closed.length > 0 ? roundNum((wins / closed.length) * 100, 1) : 0;
    const profitFactor =
      grossLoss > 0 ? roundNum(grossProfit / grossLoss, 2) : grossProfit > 0 ? 99 : 0;

    return {
      totalTrades: trades.length,
      closedTrades: closed.length,
      wins,
      losses,
      breakeven,
      winRate,
      netPnl,
      grossProfit: roundNum(grossProfit, 2),
      grossLoss: roundNum(grossLoss, 2),
      profitFactor,
      avgWin: wins > 0 ? roundNum(grossProfit / wins, 2) : 0,
      avgLoss: losses > 0 ? roundNum(grossLoss / losses, 2) : 0,
      avgR: rCount > 0 ? roundNum(rSum / rCount, 2) : 0,
      maxDrawdown,
      bestStreak,
      worstStreak,
      equityCurve,
      dailyPnl,
      bySetup: Array.from(setupMap.entries())
        .map(([name, s]) => ({
          name,
          count: s.count,
          winRate: roundNum((s.wins / s.count) * 100, 1),
          pnl: s.pnl
        }))
        .sort((a, b) => b.pnl - a.pnl),
      bySymbol: Array.from(symMap.entries())
        .map(([symbol, s]) => ({
          symbol,
          count: s.count,
          winRate: roundNum((s.wins / s.count) * 100, 1),
          pnl: s.pnl
        }))
        .sort((a, b) => b.pnl - a.pnl),
      bySession: Array.from(sessMap.entries())
        .map(([session, s]) => ({
          session,
          label: SESSION_LABELS[session],
          count: s.count,
          winRate: roundNum((s.wins / s.count) * 100, 1),
          pnl: s.pnl
        }))
        .sort((a, b) => b.pnl - a.pnl)
    };
  }
}
