import {
  ACCOUNT_TYPE_META,
  type AccountType,
  type BudgetProgressItem,
  type CategoryBreakdownItem,
  type CategoryType,
  DEFAULT_EXCHANGE_RATES,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INCOME_CATEGORIES,
  type FinanceAccount,
  type FinanceBudget,
  type FinanceCategory,
  type FinancePrefs,
  type FinanceRecurringBill,
  type FinanceSavingsGoal,
  type FinanceSnapshot,
  type FinanceTransaction,
  type MonthSummary,
  type MonthlyTrendPoint,
  type NetWorthSummary,
  type RecurringFrequency,
  type TransactionType,
  advanceRecurringDate,
  convertCurrency,
  createId,
  monthKeyFromDate,
  remainingDaysInMonth,
  roundMoney,
  shiftMonthKey,
  todayDateKey
} from "../models/finance";

export interface NexusStorageApi {
  readJson<T>(key: string): Promise<T | null>;
  writeJson(key: string, data: unknown): Promise<void>;
  list(prefix?: string): Promise<string[]>;
  delete(key: string): Promise<void>;
}

export interface NexusSdkLike {
  storage(namespace: string): NexusStorageApi;
  on?(event: string, cb: (payload?: unknown) => void): () => void;
}

export interface FinanceServiceHost {
  loadLocalSnapshot(): Promise<FinanceSnapshot | null>;
  saveLocalSnapshot(snapshot: FinanceSnapshot): Promise<void>;
  getNexusSdk?: () => NexusSdkLike | null;
  /** Returns map of currencyCode -> CNY value of 1 unit of that currency */
  fetchLiveRates?: () => Promise<Record<string, number> | null>;
}

const NAMESPACE = "nexus-finance";

export class FinanceService {
  private prefs: FinancePrefs = {
    baseCurrency: "CNY",
    exchangeRates: { ...DEFAULT_EXCHANGE_RATES },
    initialized: false,
    updatedAt: 0
  };
  private accounts = new Map<string, FinanceAccount>();
  private categories = new Map<string, FinanceCategory>();
  private transactions = new Map<string, FinanceTransaction>();
  private budgets = new Map<string, FinanceBudget>();
  private savingsGoals = new Map<string, FinanceSavingsGoal>();
  private recurringBills = new Map<string, FinanceRecurringBill>();

  private listeners = new Set<() => void>();
  private sdkStorage: NexusStorageApi | null = null;
  private sdkUnsubs: Array<() => void> = [];
  private syncing = false;
  private pendingSync = false;
  private syncStatus: "synced" | "connecting" | "local" = "local";

  constructor(private readonly host: FinanceServiceHost) {}

  async init(): Promise<void> {
    const local = await this.host.loadLocalSnapshot();
    if (local) {
      this.applySnapshot(local);
    }

    const attached = this.tryAttachSdk();
    if (attached) {
      await this.syncFromSdk();
    }

    this.ensureDefaults();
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
    if (this.sdkStorage) return true;
    const sdk =
      this.host.getNexusSdk?.() ??
      ((globalThis as unknown as { __nexusSdk?: NexusSdkLike }).__nexusSdk ?? null);
    if (!sdk || typeof sdk.storage !== "function") {
      this.syncStatus = "local";
      return false;
    }

    this.sdkStorage = sdk.storage(NAMESPACE);
    this.syncStatus = "connecting";

    if (typeof sdk.on === "function") {
      const unsubStorage = sdk.on("storage:changed", (payload: unknown) => {
        const p = payload as { namespace?: string; key?: string } | undefined;
        if (p?.namespace && p.namespace !== NAMESPACE) return;
        if (p?.key && p.key.includes(".conflict-")) return;
        if (p?.key) {
          void this.readSingleKeyFromSdk(p.key);
        } else {
          void this.syncFromSdk();
        }
      });
      const unsubSync = sdk.on("sync:complete", () => {
        void this.syncFromSdk();
      });
      this.sdkUnsubs.push(unsubStorage, unsubSync);
    }

    return true;
  }

  private applySnapshot(snap: FinanceSnapshot): void {
    if (snap.prefs) {
      this.prefs = {
        baseCurrency: snap.prefs.baseCurrency || "CNY",
        exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...(snap.prefs.exchangeRates ?? {}) },
        initialized: snap.prefs.initialized,
        updatedAt: snap.prefs.updatedAt ?? 0
      };
    }
    for (const a of snap.accounts ?? []) this.accounts.set(a.id, a);
    for (const c of snap.categories ?? []) this.categories.set(c.id, c);
    for (const t of snap.transactions ?? []) this.transactions.set(t.id, t);
    for (const b of snap.budgets ?? []) this.budgets.set(b.id, b);
    for (const s of snap.savingsGoals ?? []) this.savingsGoals.set(s.id, s);
    for (const r of snap.recurringBills ?? []) this.recurringBills.set(r.id, r);
  }

  private toSnapshot(): FinanceSnapshot {
    return {
      prefs: this.prefs,
      accounts: Array.from(this.accounts.values()),
      categories: Array.from(this.categories.values()),
      transactions: Array.from(this.transactions.values()),
      budgets: Array.from(this.budgets.values()),
      savingsGoals: Array.from(this.savingsGoals.values()),
      recurringBills: Array.from(this.recurringBills.values())
    };
  }

  private async persistLocal(): Promise<void> {
    await this.host.saveLocalSnapshot(this.toSnapshot());
  }

  private ensureDefaults(): void {
    const now = Date.now();
    if (this.categories.size === 0) {
      for (const c of [...DEFAULT_EXPENSE_CATEGORIES, ...DEFAULT_INCOME_CATEGORIES]) {
        this.categories.set(c.id, { ...c, updatedAt: now });
      }
    }
    if (!this.prefs.initialized && this.accounts.size === 0) {
      const starters: Array<{ id: string; name: string; type: AccountType; currency: string }> = [
        { id: "acc-default-wechat", name: "微信钱包", type: "wechat", currency: "CNY" },
        { id: "acc-default-alipay", name: "支付宝", type: "alipay", currency: "CNY" },
        { id: "acc-default-bank", name: "储蓄卡", type: "bank", currency: "CNY" },
        { id: "acc-default-cash", name: "现金", type: "cash", currency: "CNY" }
      ];
      for (const s of starters) {
        const meta = ACCOUNT_TYPE_META[s.type];
        this.accounts.set(s.id, {
          id: s.id,
          name: s.name,
          type: s.type,
          currency: s.currency,
          initialBalance: 0,
          color: meta.defaultColor,
          icon: meta.icon,
          includeInNetWorth: true,
          createdAt: now,
          updatedAt: now
        });
      }
      this.prefs.initialized = true;
      this.prefs.updatedAt = now;
    }
  }

  private async pushKey(key: string, data: unknown): Promise<void> {
    if (!this.sdkStorage) return;
    try {
      await this.sdkStorage.writeJson(key, data);
      this.syncStatus = "synced";
    } catch {
      // keep local; next sync will reconcile
    }
  }

  private mergeRecord<T extends { id: string; updatedAt: number }>(
    map: Map<string, T>,
    incoming: T
  ): boolean {
    const existing = map.get(incoming.id);
    if (!existing || incoming.updatedAt > existing.updatedAt) {
      map.set(incoming.id, incoming);
      return true;
    }
    return false;
  }

  private async readSingleKeyFromSdk(key: string): Promise<void> {
    if (!this.sdkStorage || key.includes(".conflict-")) return;
    try {
      const raw = await this.sdkStorage.readJson<Record<string, unknown>>(key);
      if (!raw) return;
      let changed = false;
      if (key === "prefs") {
        const inc = raw as unknown as FinancePrefs;
        if ((inc.updatedAt ?? 0) > (this.prefs.updatedAt ?? 0)) {
          this.prefs = {
            baseCurrency: inc.baseCurrency || "CNY",
            exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...(inc.exchangeRates ?? {}) },
            initialized: inc.initialized ?? true,
            updatedAt: inc.updatedAt ?? Date.now()
          };
          changed = true;
        }
      } else if (key.startsWith("acc-")) {
        changed = this.mergeRecord(this.accounts, raw as unknown as FinanceAccount);
      } else if (key.startsWith("cat-")) {
        changed = this.mergeRecord(this.categories, raw as unknown as FinanceCategory);
      } else if (key.startsWith("tx-")) {
        changed = this.mergeRecord(this.transactions, raw as unknown as FinanceTransaction);
      } else if (key.startsWith("bgt-")) {
        changed = this.mergeRecord(this.budgets, raw as unknown as FinanceBudget);
      } else if (key.startsWith("sav-")) {
        changed = this.mergeRecord(this.savingsGoals, raw as unknown as FinanceSavingsGoal);
      } else if (key.startsWith("rec-")) {
        changed = this.mergeRecord(this.recurringBills, raw as unknown as FinanceRecurringBill);
      }
      if (changed) {
        this.syncStatus = "synced";
        await this.persistLocal();
        this.emit();
      }
    } catch {
      // ignore
    }
  }

  async syncFromSdk(): Promise<void> {
    if (!this.sdkStorage) return;
    if (this.syncing) {
      this.pendingSync = true;
      return;
    }
    this.syncing = true;
    try {
      const keys = (await this.sdkStorage.list()).filter((k) => !k.includes(".conflict-"));
      let changed = false;
      const remoteKeySet = new Set(keys);

      for (const key of keys) {
        const raw = await this.sdkStorage.readJson<Record<string, unknown>>(key);
        if (!raw) continue;
        if (key === "prefs") {
          const inc = raw as unknown as FinancePrefs;
          if ((inc.updatedAt ?? 0) > (this.prefs.updatedAt ?? 0)) {
            this.prefs = {
              baseCurrency: inc.baseCurrency || "CNY",
              exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...(inc.exchangeRates ?? {}) },
              initialized: inc.initialized ?? true,
              updatedAt: inc.updatedAt ?? Date.now()
            };
            changed = true;
          }
        } else if (key.startsWith("acc-")) {
          if (this.mergeRecord(this.accounts, raw as unknown as FinanceAccount)) changed = true;
        } else if (key.startsWith("cat-")) {
          if (this.mergeRecord(this.categories, raw as unknown as FinanceCategory)) changed = true;
        } else if (key.startsWith("tx-")) {
          if (this.mergeRecord(this.transactions, raw as unknown as FinanceTransaction)) changed = true;
        } else if (key.startsWith("bgt-")) {
          if (this.mergeRecord(this.budgets, raw as unknown as FinanceBudget)) changed = true;
        } else if (key.startsWith("sav-")) {
          if (this.mergeRecord(this.savingsGoals, raw as unknown as FinanceSavingsGoal)) changed = true;
        } else if (key.startsWith("rec-")) {
          if (this.mergeRecord(this.recurringBills, raw as unknown as FinanceRecurringBill)) changed = true;
        }
      }

      // Push local records that do not exist remotely yet
      if (this.prefs.updatedAt > 0 && !remoteKeySet.has("prefs")) {
        await this.pushKey("prefs", this.prefs);
      }
      for (const a of this.accounts.values()) {
        if (!remoteKeySet.has(a.id)) await this.pushKey(a.id, a);
      }
      for (const c of this.categories.values()) {
        if (!remoteKeySet.has(c.id)) await this.pushKey(c.id, c);
      }
      for (const t of this.transactions.values()) {
        if (!remoteKeySet.has(t.id)) await this.pushKey(t.id, t);
      }
      for (const b of this.budgets.values()) {
        if (!remoteKeySet.has(b.id)) await this.pushKey(b.id, b);
      }
      for (const s of this.savingsGoals.values()) {
        if (!remoteKeySet.has(s.id)) await this.pushKey(s.id, s);
      }
      for (const r of this.recurringBills.values()) {
        if (!remoteKeySet.has(r.id)) await this.pushKey(r.id, r);
      }

      this.syncStatus = "synced";
      if (changed) {
        await this.persistLocal();
      }
      this.emit();
    } catch {
      // keep existing state
    } finally {
      this.syncing = false;
      if (this.pendingSync) {
        this.pendingSync = false;
        void this.syncFromSdk();
      }
    }
  }

  // --- Prefs & Currencies ---

  getPrefs(): FinancePrefs {
    return {
      ...this.prefs,
      exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...this.prefs.exchangeRates }
    };
  }

  async updatePrefs(patch: {
    baseCurrency?: string;
    exchangeRates?: Record<string, number>;
    ratesUpdatedAt?: number;
  }): Promise<void> {
    this.prefs = {
      ...this.prefs,
      baseCurrency: patch.baseCurrency ?? this.prefs.baseCurrency,
      exchangeRates: {
        ...DEFAULT_EXCHANGE_RATES,
        ...this.prefs.exchangeRates,
        ...(patch.exchangeRates ?? {})
      },
      ratesUpdatedAt: patch.ratesUpdatedAt ?? this.prefs.ratesUpdatedAt,
      initialized: true,
      updatedAt: Date.now()
    };
    await this.persistLocal();
    await this.pushKey("prefs", this.prefs);
    this.emit();
  }

  async refreshExchangeRates(force = false): Promise<{ updated: boolean; rates: Record<string, number> }> {
    const TEN_MIN = 10 * 60 * 1000;
    const now = Date.now();
    if (!force && this.prefs.ratesUpdatedAt && now - this.prefs.ratesUpdatedAt < TEN_MIN) {
      return { updated: false, rates: this.getPrefs().exchangeRates };
    }
    if (!this.host.fetchLiveRates) {
      return { updated: false, rates: this.getPrefs().exchangeRates };
    }
    try {
      const fetched = await this.host.fetchLiveRates();
      if (!fetched || Object.keys(fetched).length === 0) {
        return { updated: false, rates: this.getPrefs().exchangeRates };
      }
      const merged: Record<string, number> = {
        ...DEFAULT_EXCHANGE_RATES,
        ...this.prefs.exchangeRates,
        ...fetched,
        CNY: 1
      };
      await this.updatePrefs({ exchangeRates: merged, ratesUpdatedAt: now });
      return { updated: true, rates: merged };
    } catch {
      return { updated: false, rates: this.getPrefs().exchangeRates };
    }
  }

  getExchangeRate(fromCurrency: string, toCurrency: string): number {
    const from = fromCurrency.toUpperCase();
    const to = toCurrency.toUpperCase();
    if (from === to) return 1;
    const rates = this.getPrefs().exchangeRates;
    const fromRate = rates[from] ?? DEFAULT_EXCHANGE_RATES[from] ?? 1;
    const toRate = rates[to] ?? DEFAULT_EXCHANGE_RATES[to] ?? 1;
    if (toRate <= 0) return 1;
    return Math.round((fromRate / toRate) * 10000) / 10000;
  }

  toBaseCurrency(amount: number, currency: string): number {
    return convertCurrency(amount, currency, this.prefs.baseCurrency, this.prefs.exchangeRates);
  }

  // --- Accounts ---

  getAccounts(includeArchived = false): FinanceAccount[] {
    return Array.from(this.accounts.values())
      .filter((a) => !a.deleted && (includeArchived || !a.archived))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  getAccountById(id: string): FinanceAccount | undefined {
    const a = this.accounts.get(id);
    return a && !a.deleted ? a : undefined;
  }

  async saveAccount(
    input: Omit<FinanceAccount, "id" | "createdAt" | "updatedAt"> & { id?: string }
  ): Promise<FinanceAccount> {
    const now = Date.now();
    const existing = input.id ? this.accounts.get(input.id) : undefined;
    const acc: FinanceAccount = {
      id: existing?.id ?? createId("acc"),
      name: input.name.trim(),
      type: input.type,
      currency: input.currency.toUpperCase(),
      initialBalance: roundMoney(input.initialBalance),
      creditLimit: input.creditLimit !== undefined ? roundMoney(input.creditLimit) : undefined,
      color: input.color || ACCOUNT_TYPE_META[input.type].defaultColor,
      icon: input.icon || ACCOUNT_TYPE_META[input.type].icon,
      includeInNetWorth: input.includeInNetWorth,
      archived: input.archived ?? false,
      createdAt: existing?.createdAt ?? now,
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
    const existing = this.accounts.get(id);
    if (!existing) return;
    const tomb: FinanceAccount = { ...existing, deleted: true, updatedAt: Date.now() };
    this.accounts.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  getAccountBalance(accountId: string): number {
    const acc = this.accounts.get(accountId);
    if (!acc || acc.deleted) return 0;
    let bal = acc.initialBalance;
    for (const tx of this.transactions.values()) {
      if (tx.deleted) continue;
      if (tx.type === "income" && tx.accountId === accountId) {
        bal += tx.amount;
      } else if (tx.type === "expense" && tx.accountId === accountId) {
        bal -= tx.amount;
      } else if (tx.type === "transfer") {
        if (tx.accountId === accountId) {
          bal -= tx.amount + (tx.fee ?? 0);
        }
        if (tx.toAccountId === accountId) {
          bal += tx.toAmount ?? tx.amount;
        }
      }
    }
    return roundMoney(bal);
  }

  getNetWorthSummary(): NetWorthSummary {
    let totalAssets = 0;
    let totalLiabilities = 0;
    for (const acc of this.getAccounts(false)) {
      if (!acc.includeInNetWorth) continue;
      const bal = this.getAccountBalance(acc.id);
      const inBase = this.toBaseCurrency(bal, acc.currency);
      if (inBase >= 0) {
        totalAssets += inBase;
      } else {
        totalLiabilities += Math.abs(inBase);
      }
    }
    return {
      baseCurrency: this.prefs.baseCurrency,
      totalAssets: roundMoney(totalAssets),
      totalLiabilities: roundMoney(totalLiabilities),
      netWorth: roundMoney(totalAssets - totalLiabilities)
    };
  }

  // --- Categories ---

  getCategories(type?: CategoryType): FinanceCategory[] {
    return Array.from(this.categories.values())
      .filter((c) => !c.deleted && (!type || c.type === type))
      .sort((a, b) => (a.isDefault === b.isDefault ? a.name.localeCompare(b.name, "zh-CN") : a.isDefault ? -1 : 1));
  }

  getCategoryById(id?: string): FinanceCategory | undefined {
    if (!id) return undefined;
    const c = this.categories.get(id);
    return c && !c.deleted ? c : undefined;
  }

  async saveCategory(
    input: Omit<FinanceCategory, "id" | "updatedAt"> & { id?: string }
  ): Promise<FinanceCategory> {
    const now = Date.now();
    const existing = input.id ? this.categories.get(input.id) : undefined;
    const cat: FinanceCategory = {
      id: existing?.id ?? createId("cat"),
      name: input.name.trim(),
      type: input.type,
      icon: input.icon || "tag",
      color: input.color || "#6366f1",
      isDefault: existing?.isDefault ?? false,
      updatedAt: now,
      deleted: false
    };
    this.categories.set(cat.id, cat);
    await this.persistLocal();
    await this.pushKey(cat.id, cat);
    this.emit();
    return cat;
  }

  // --- Transactions ---

  getTransactions(filter?: {
    monthKey?: string;
    accountId?: string;
    type?: TransactionType;
    categoryId?: string;
    query?: string;
  }): FinanceTransaction[] {
    const q = filter?.query?.trim().toLowerCase() ?? "";
    return Array.from(this.transactions.values())
      .filter((tx) => {
        if (tx.deleted) return false;
        if (filter?.monthKey && monthKeyFromDate(tx.date) !== filter.monthKey) return false;
        if (
          filter?.accountId &&
          tx.accountId !== filter.accountId &&
          tx.toAccountId !== filter.accountId
        ) {
          return false;
        }
        if (filter?.type && tx.type !== filter.type) return false;
        if (filter?.categoryId && tx.categoryId !== filter.categoryId) return false;
        if (q) {
          const catName = this.getCategoryById(tx.categoryId)?.name.toLowerCase() ?? "";
          const accName = this.getAccountById(tx.accountId)?.name.toLowerCase() ?? "";
          const note = tx.note.toLowerCase();
          const tags = tx.tags.join(" ").toLowerCase();
          if (!catName.includes(q) && !accName.includes(q) && !note.includes(q) && !tags.includes(q)) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  }

  async saveTransaction(
    input: Omit<FinanceTransaction, "id" | "createdAt" | "updatedAt"> & { id?: string }
  ): Promise<FinanceTransaction> {
    const now = Date.now();
    const existing = input.id ? this.transactions.get(input.id) : undefined;
    const acc = this.getAccountById(input.accountId);
    const toAcc = input.toAccountId ? this.getAccountById(input.toAccountId) : undefined;
    const currency = (input.currency || acc?.currency || this.prefs.baseCurrency).toUpperCase();
    const toCurrency = toAcc?.currency ?? input.toCurrency;

    let toAmount = input.toAmount;
    if (input.type === "transfer" && toCurrency && toAmount === undefined) {
      toAmount = convertCurrency(input.amount, currency, toCurrency, this.prefs.exchangeRates);
    }

    const baseCur = this.prefs.baseCurrency.toUpperCase();
    const rateToBase =
      input.rateToBase ??
      (currency !== baseCur ? this.getExchangeRate(currency, baseCur) : 1);

    const tx: FinanceTransaction = {
      id: existing?.id ?? createId("tx"),
      type: input.type,
      amount: roundMoney(Math.abs(input.amount)),
      currency,
      accountId: input.accountId,
      toAccountId: input.type === "transfer" ? input.toAccountId : undefined,
      toAmount: input.type === "transfer" && toAmount !== undefined ? roundMoney(Math.abs(toAmount)) : undefined,
      toCurrency: input.type === "transfer" ? toCurrency : undefined,
      fee: input.type === "transfer" && input.fee ? roundMoney(Math.abs(input.fee)) : undefined,
      categoryId: input.type === "transfer" ? undefined : input.categoryId,
      date: input.date || todayDateKey(),
      note: (input.note ?? "").trim(),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      rateToBase,
      baseCurrencyAtTx: input.baseCurrencyAtTx ?? baseCur,
      savingGoalId: input.savingGoalId,
      recurringId: input.recurringId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deleted: false
    };

    this.transactions.set(tx.id, tx);
    await this.persistLocal();
    await this.pushKey(tx.id, tx);
    this.emit();
    return tx;
  }

  async deleteTransaction(id: string): Promise<void> {
    const existing = this.transactions.get(id);
    if (!existing) return;
    const tomb: FinanceTransaction = { ...existing, deleted: true, updatedAt: Date.now() };
    this.transactions.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  // --- Analytics ---

  getMonthSummary(monthKey: string): MonthSummary {
    const txs = this.getTransactions({ monthKey });
    let expense = 0;
    let income = 0;
    const expMap = new Map<string, { amount: number; count: number }>();
    const incMap = new Map<string, { amount: number; count: number }>();

    for (const tx of txs) {
      const txInBase =
        tx.rateToBase && tx.baseCurrencyAtTx === this.prefs.baseCurrency
          ? roundMoney(tx.amount * tx.rateToBase)
          : this.toBaseCurrency(tx.amount, tx.currency);
      if (tx.type === "expense") {
        expense += txInBase;
        const cid = tx.categoryId ?? "cat-exp-other";
        const cur = expMap.get(cid) ?? { amount: 0, count: 0 };
        cur.amount += txInBase;
        cur.count += 1;
        expMap.set(cid, cur);
      } else if (tx.type === "income") {
        income += txInBase;
        const cid = tx.categoryId ?? "cat-inc-other";
        const cur = incMap.get(cid) ?? { amount: 0, count: 0 };
        cur.amount += txInBase;
        cur.count += 1;
        incMap.set(cid, cur);
      }
    }

    expense = roundMoney(expense);
    income = roundMoney(income);
    const balance = roundMoney(income - expense);
    const savingsRate = income > 0 ? Math.max(0, Math.round(((income - expense) / income) * 100)) : 0;

    const toBreakdown = (
      map: Map<string, { amount: number; count: number }>,
      total: number
    ): CategoryBreakdownItem[] =>
      Array.from(map.entries())
        .map(([categoryId, stats]) => {
          const cat = this.getCategoryById(categoryId);
          return {
            categoryId,
            name: cat?.name ?? "未分类",
            icon: cat?.icon ?? "tag",
            color: cat?.color ?? "#64748b",
            amount: roundMoney(stats.amount),
            percent: total > 0 ? Math.round((stats.amount / total) * 1000) / 10 : 0,
            count: stats.count
          };
        })
        .sort((a, b) => b.amount - a.amount);

    return {
      monthKey,
      baseCurrency: this.prefs.baseCurrency,
      expense,
      income,
      balance,
      savingsRate,
      count: txs.length,
      expenseByCategory: toBreakdown(expMap, expense),
      incomeByCategory: toBreakdown(incMap, income)
    };
  }

  getMonthlyTrend(monthsCount = 6, endMonthKey = todayDateKey().slice(0, 7)): MonthlyTrendPoint[] {
    const out: MonthlyTrendPoint[] = [];
    for (let i = monthsCount - 1; i >= 0; i--) {
      const mk = shiftMonthKey(endMonthKey, -i);
      const sum = this.getMonthSummary(mk);
      const mNum = Number(mk.split("-")[1]);
      out.push({
        monthKey: mk,
        label: `${mNum}月`,
        expense: sum.expense,
        income: sum.income,
        balance: sum.balance
      });
    }
    return out;
  }

  // --- Budgets ---

  getBudgets(): FinanceBudget[] {
    return Array.from(this.budgets.values())
      .filter((b) => !b.deleted)
      .sort((a, b) => (a.categoryId === null ? -1 : b.categoryId === null ? 1 : a.id.localeCompare(b.id)));
  }

  async saveBudget(input: {
    id?: string;
    categoryId: string | null;
    amount: number;
    currency?: string;
  }): Promise<FinanceBudget> {
    const now = Date.now();
    // Deduplicate by categoryId so each category (or total=null) has at most one active budget
    const existingByCat = Array.from(this.budgets.values()).find(
      (b) => !b.deleted && b.categoryId === input.categoryId
    );
    const existing = (input.id ? this.budgets.get(input.id) : undefined) ?? existingByCat;
    const budget: FinanceBudget = {
      id: existing?.id ?? createId("bgt"),
      categoryId: input.categoryId,
      amount: roundMoney(Math.max(0, input.amount)),
      currency: (input.currency || this.prefs.baseCurrency).toUpperCase(),
      updatedAt: now,
      deleted: false
    };
    this.budgets.set(budget.id, budget);
    await this.persistLocal();
    await this.pushKey(budget.id, budget);
    this.emit();
    return budget;
  }

  async deleteBudget(id: string): Promise<void> {
    const existing = this.budgets.get(id);
    if (!existing) return;
    const tomb: FinanceBudget = { ...existing, deleted: true, updatedAt: Date.now() };
    this.budgets.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  getBudgetProgress(monthKey: string, now = new Date()): BudgetProgressItem[] {
    const sum = this.getMonthSummary(monthKey);
    const remDays = remainingDaysInMonth(monthKey, now);
    const catSpend = new Map(sum.expenseByCategory.map((c) => [c.categoryId, c.amount]));

    return this.getBudgets().map((budget) => {
      const limitBase = this.toBaseCurrency(budget.amount, budget.currency);
      const spentBase =
        budget.categoryId === null ? sum.expense : roundMoney(catSpend.get(budget.categoryId) ?? 0);
      const remainingBase = roundMoney(limitBase - spentBase);
      const percent = limitBase > 0 ? Math.round((spentBase / limitBase) * 1000) / 10 : 0;
      const dailyAllowance = remDays > 0 && remainingBase > 0 ? roundMoney(remainingBase / remDays) : 0;
      const status: "safe" | "warn" | "over" =
        percent >= 100 ? "over" : percent >= 75 ? "warn" : "safe";

      const cat = budget.categoryId ? this.getCategoryById(budget.categoryId) : undefined;
      return {
        budget,
        label: budget.categoryId === null ? "月度总预算" : cat?.name ?? "分类预算",
        color: budget.categoryId === null ? "#6366f1" : cat?.color ?? "#6366f1",
        icon: budget.categoryId === null ? "pie-chart" : cat?.icon ?? "tag",
        limitBase,
        spentBase,
        remainingBase,
        percent,
        dailyAllowance,
        status
      };
    });
  }

  // --- Savings Goals ---

  getSavingsGoals(): FinanceSavingsGoal[] {
    return Array.from(this.savingsGoals.values())
      .filter((s) => !s.deleted)
      .sort((a, b) => Number(Boolean(a.completed)) - Number(Boolean(b.completed)) || a.createdAt - b.createdAt);
  }

  async saveSavingsGoal(
    input: Omit<FinanceSavingsGoal, "id" | "deposits" | "createdAt" | "updatedAt"> & {
      id?: string;
    }
  ): Promise<FinanceSavingsGoal> {
    const now = Date.now();
    const existing = input.id ? this.savingsGoals.get(input.id) : undefined;
    const goal: FinanceSavingsGoal = {
      id: existing?.id ?? createId("sav"),
      name: input.name.trim(),
      icon: input.icon || "piggy-bank",
      color: input.color || "#10b981",
      currency: (input.currency || this.prefs.baseCurrency).toUpperCase(),
      targetAmount: roundMoney(Math.max(0.01, input.targetAmount)),
      currentAmount: roundMoney(Math.max(0, input.currentAmount)),
      targetDate: input.targetDate || null,
      linkedAccountId: input.linkedAccountId || null,
      deposits: existing?.deposits ?? [],
      completed: input.completed ?? input.currentAmount >= input.targetAmount,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deleted: false
    };
    this.savingsGoals.set(goal.id, goal);
    await this.persistLocal();
    await this.pushKey(goal.id, goal);
    this.emit();
    return goal;
  }

  async depositToSavingsGoal(
    goalId: string,
    opts: {
      amount: number;
      date?: string;
      note?: string;
      fromAccountId?: string;
      isWithdraw?: boolean;
    }
  ): Promise<FinanceSavingsGoal | null> {
    const existing = this.savingsGoals.get(goalId);
    if (!existing || existing.deleted) return null;

    const absAmt = roundMoney(Math.abs(opts.amount));
    if (absAmt <= 0) return existing;

    const signed = opts.isWithdraw ? -absAmt : absAmt;
    const now = Date.now();
    const date = opts.date || todayDateKey();

    const deposit = {
      id: createId("dep"),
      amount: signed,
      date,
      note: (opts.note ?? "").trim() || (opts.isWithdraw ? "取出存款" : "存入攒钱计划"),
      accountId: opts.fromAccountId || undefined,
      createdAt: now
    };

    const nextAmount = roundMoney(Math.max(0, existing.currentAmount + signed));
    const updated: FinanceSavingsGoal = {
      ...existing,
      currentAmount: nextAmount,
      completed: nextAmount >= existing.targetAmount,
      deposits: [deposit, ...existing.deposits].slice(0, 100),
      updatedAt: now
    };

    this.savingsGoals.set(goalId, updated);
    await this.persistLocal();
    await this.pushKey(goalId, updated);

    // If a source account was chosen and linkedAccountId is different, record transfer/expense
    if (opts.fromAccountId) {
      const fromAcc = this.getAccountById(opts.fromAccountId);
      if (fromAcc) {
        const linkedAcc = existing.linkedAccountId
          ? this.getAccountById(existing.linkedAccountId)
          : undefined;
        if (linkedAcc && linkedAcc.id !== fromAcc.id) {
          const fromId = opts.isWithdraw ? linkedAcc.id : fromAcc.id;
          const toId = opts.isWithdraw ? fromAcc.id : linkedAcc.id;
          const fromCur = opts.isWithdraw ? linkedAcc.currency : fromAcc.currency;
          const txAmt = convertCurrency(absAmt, existing.currency, fromCur, this.prefs.exchangeRates);
          await this.saveTransaction({
            type: "transfer",
            amount: txAmt,
            currency: fromCur,
            accountId: fromId,
            toAccountId: toId,
            date,
            note: `${existing.name} · ${deposit.note}`,
            tags: ["攒钱"],
            savingGoalId: goalId
          });
        }
      }
    }

    this.emit();
    return updated;
  }

  async deleteSavingsGoal(id: string): Promise<void> {
    const existing = this.savingsGoals.get(id);
    if (!existing) return;
    const tomb: FinanceSavingsGoal = { ...existing, deleted: true, updatedAt: Date.now() };
    this.savingsGoals.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  // --- Recurring Bills ---

  getRecurringBills(): FinanceRecurringBill[] {
    return Array.from(this.recurringBills.values())
      .filter((r) => !r.deleted)
      .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate));
  }

  async saveRecurringBill(
    input: Omit<FinanceRecurringBill, "id" | "createdAt" | "updatedAt"> & { id?: string }
  ): Promise<FinanceRecurringBill> {
    const now = Date.now();
    const existing = input.id ? this.recurringBills.get(input.id) : undefined;
    const bill: FinanceRecurringBill = {
      id: existing?.id ?? createId("rec"),
      name: input.name.trim(),
      type: input.type,
      amount: roundMoney(Math.abs(input.amount)),
      currency: (input.currency || this.prefs.baseCurrency).toUpperCase(),
      accountId: input.accountId,
      categoryId: input.categoryId,
      frequency: input.frequency,
      nextDueDate: input.nextDueDate || todayDateKey(),
      note: (input.note ?? "").trim(),
      active: input.active,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deleted: false
    };
    this.recurringBills.set(bill.id, bill);
    await this.persistLocal();
    await this.pushKey(bill.id, bill);
    this.emit();
    return bill;
  }

  async recordRecurringBillNow(billId: string): Promise<FinanceTransaction | null> {
    const bill = this.recurringBills.get(billId);
    if (!bill || bill.deleted) return null;

    const tx = await this.saveTransaction({
      type: bill.type,
      amount: bill.amount,
      currency: bill.currency,
      accountId: bill.accountId,
      categoryId: bill.categoryId,
      date: todayDateKey(),
      note: bill.note ? `${bill.name} · ${bill.note}` : bill.name,
      tags: ["周期账单"],
      recurringId: bill.id
    });

    const updated: FinanceRecurringBill = {
      ...bill,
      nextDueDate: advanceRecurringDate(bill.nextDueDate, bill.frequency),
      updatedAt: Date.now()
    };
    this.recurringBills.set(bill.id, updated);
    await this.persistLocal();
    await this.pushKey(bill.id, updated);
    this.emit();
    return tx;
  }

  async deleteRecurringBill(id: string): Promise<void> {
    const existing = this.recurringBills.get(id);
    if (!existing) return;
    const tomb: FinanceRecurringBill = { ...existing, deleted: true, updatedAt: Date.now() };
    this.recurringBills.set(id, tomb);
    await this.persistLocal();
    await this.pushKey(id, tomb);
    this.emit();
  }

  // --- CSV Export ---

  exportTransactionsToCsv(monthKey?: string): string {
    const txs = this.getTransactions(monthKey ? { monthKey } : undefined);
    const header = ["日期", "类型", "分类", "金额", "币种", "账户", "转入账户", "标签", "备注"];
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = txs.map((tx) => {
      const typeLabel = tx.type === "expense" ? "支出" : tx.type === "income" ? "收入" : "转账";
      const cat = tx.type === "transfer" ? "账户转账" : this.getCategoryById(tx.categoryId)?.name ?? "";
      const acc = this.getAccountById(tx.accountId)?.name ?? "";
      const toAcc = tx.toAccountId ? this.getAccountById(tx.toAccountId)?.name ?? "" : "";
      return [
        tx.date,
        typeLabel,
        cat,
        String(tx.amount),
        tx.currency,
        acc,
        toAcc,
        tx.tags.join(" "),
        tx.note
      ]
        .map(esc)
        .join(",");
    });
    return `\uFEFF${header.map(esc).join(",")}\n${rows.join("\n")}`;
  }
}
