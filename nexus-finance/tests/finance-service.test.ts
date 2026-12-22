import { describe, expect, it } from "vitest";
import { FinanceService, type NexusSdkLike } from "../src/core/finance-service";
import type { FinanceSnapshot } from "../src/models/finance";

function createMemoryHost(sdk?: NexusSdkLike) {
  let snap: FinanceSnapshot | null = null;
  return {
    async loadLocalSnapshot() {
      return snap;
    },
    async saveLocalSnapshot(next: FinanceSnapshot) {
      snap = structuredClone(next);
    },
    getNexusSdk: () => sdk ?? null
  };
}

function createMockSdk(): { sdk: NexusSdkLike; store: Map<string, unknown> } {
  const store = new Map<string, unknown>();
  const listeners = new Map<string, Set<(p?: { namespace?: string; key?: string }) => void>>();

  const sdk: NexusSdkLike = {
    storage: {
      async get<T>(_ns: string, key: string) {
        return (store.get(key) as T) ?? null;
      },
      async set(_ns: string, key: string, data: unknown) {
        store.set(key, structuredClone(data));
        for (const cb of listeners.get("storage:changed") ?? []) {
          cb({ namespace: "nexus-finance", key });
        }
      },
      async list(_ns: string) {
        return Array.from(store.entries()).map(([key, value]) => ({ key, value }));
      }
    },
    events: {
      on: (event, cb) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
        return () => set.delete(cb);
      }
    }
  };

  return { sdk, store };
}

describe("Nexus Finance V1.0", () => {
  it("tracks multi-account & multi-currency balances, transfers, and net worth", async () => {
    const svc = new FinanceService(createMemoryHost());
    await svc.init();

    await svc.updatePrefs({
      baseCurrency: "CNY",
      exchangeRates: { CNY: 1, USD: 7.2, HKD: 0.9 }
    });

    const cnyAcc = await svc.saveAccount({
      name: "招行储蓄卡",
      type: "bank",
      currency: "CNY",
      initialBalance: 10000,
      color: "#3b82f6",
      icon: "landmark",
      includeInNetWorth: true
    });

    const usdAcc = await svc.saveAccount({
      name: "美股账户",
      type: "investment",
      currency: "USD",
      initialBalance: 1000,
      color: "#8b5cf6",
      icon: "trending-up",
      includeInNetWorth: true
    });

    const creditAcc = await svc.saveAccount({
      name: "招行信用卡",
      type: "credit",
      currency: "CNY",
      initialBalance: -500,
      creditLimit: 50000,
      color: "#f43f5e",
      icon: "credit-card",
      includeInNetWorth: true
    });

    // Expense in USD ($100 = ¥720)
    await svc.saveTransaction({
      type: "expense",
      amount: 100,
      currency: "USD",
      accountId: usdAcc.id,
      categoryId: "cat-exp-shopping",
      date: "2026-12-20",
      note: "Amazon",
      tags: ["海淘"]
    });

    // Cross-currency transfer: ¥7200 from CNY bank -> $1000 USD account (fee ¥10)
    await svc.saveTransaction({
      type: "transfer",
      amount: 7200,
      currency: "CNY",
      accountId: cnyAcc.id,
      toAccountId: usdAcc.id,
      toAmount: 1000,
      fee: 10,
      date: "2026-12-21",
      note: "换汇入金",
      tags: []
    });

    expect(svc.getAccountBalance(cnyAcc.id)).toBe(2790); // 10000 - 7200 - 10
    expect(svc.getAccountBalance(usdAcc.id)).toBe(1900); // 1000 - 100 + 1000
    expect(svc.getAccountBalance(creditAcc.id)).toBe(-500);

    const nw = svc.getNetWorthSummary();
    // Assets: 2790 CNY + 1900*7.2 (13680) = 16470; Liabilities: 500; NetWorth: 15970
    expect(nw.totalAssets).toBe(16470);
    expect(nw.totalLiabilities).toBe(500);
    expect(nw.netWorth).toBe(15970);
  });

  it("computes monthly budgets, daily allowance, and over-budget status", async () => {
    const svc = new FinanceService(createMemoryHost());
    await svc.init();
    const acc = svc.getAccounts()[0]!;

    await svc.saveBudget({ categoryId: null, amount: 3000, currency: "CNY" });
    await svc.saveBudget({ categoryId: "cat-exp-food", amount: 500, currency: "CNY" });

    await svc.saveTransaction({
      type: "expense",
      amount: 600,
      currency: "CNY",
      accountId: acc.id,
      categoryId: "cat-exp-food",
      date: "2026-12-10",
      note: "聚餐",
      tags: []
    });

    const progress = svc.getBudgetProgress("2026-12", new Date(2026, 11, 22));
    const total = progress.find((p) => p.budget.categoryId === null)!;
    const food = progress.find((p) => p.budget.categoryId === "cat-exp-food")!;

    expect(total.spentBase).toBe(600);
    expect(total.remainingBase).toBe(2400);
    expect(total.status).toBe("safe");
    expect(total.dailyAllowance).toBe(240); // 2400 / 10 remaining days (22..31)

    expect(food.spentBase).toBe(600);
    expect(food.status).toBe("over");
    expect(food.percent).toBe(120);
  });

  it("supports savings goals deposits, withdrawals, linked transfers, and recurring bills", async () => {
    const svc = new FinanceService(createMemoryHost());
    await svc.init();
    const [accA, accB] = svc.getAccounts();

    const goal = await svc.saveSavingsGoal({
      name: "日本旅行",
      icon: "piggy-bank",
      color: "#10b981",
      currency: "CNY",
      targetAmount: 10000,
      currentAmount: 2000,
      targetDate: "2027-06-01",
      linkedAccountId: accB!.id
    });

    await svc.depositToSavingsGoal(goal.id, {
      amount: 3000,
      fromAccountId: accA!.id,
      note: "年终奖存入"
    });

    const updatedGoal = svc.getSavingsGoals().find((g) => g.id === goal.id)!;
    expect(updatedGoal.currentAmount).toBe(5000);
    expect(svc.getAccountBalance(accA!.id)).toBe(-3000);
    expect(svc.getAccountBalance(accB!.id)).toBe(3000);

    // Recurring bill
    const bill = await svc.saveRecurringBill({
      name: "房租",
      type: "expense",
      amount: 3500,
      currency: "CNY",
      accountId: accA!.id,
      categoryId: "cat-exp-housing",
      frequency: "monthly",
      nextDueDate: "2026-12-22",
      note: "",
      active: true
    });

    const tx = await svc.recordRecurringBillNow(bill.id);
    expect(tx?.amount).toBe(3500);
    const updatedBill = svc.getRecurringBills().find((b) => b.id === bill.id)!;
    expect(updatedBill.nextDueDate).toBe("2027-01-22");

    const csv = svc.exportTransactionsToCsv();
    expect(csv).toContain("房租");
  });

  it("syncs records across two devices via Nexus SDK and ignores .conflict- keys", async () => {
    const { sdk, store } = createMockSdk();
    store.set("tx-bad.conflict-123", { id: "tx-bad", amount: 999999, updatedAt: Date.now() });

    const devA = new FinanceService(createMemoryHost(sdk));
    const devB = new FinanceService(createMemoryHost(sdk));
    await devA.init();
    await devB.init();

    const acc = devA.getAccounts()[0]!;
    const created = await devA.saveTransaction({
      type: "expense",
      amount: 42.5,
      currency: "CNY",
      accountId: acc.id,
      categoryId: "cat-exp-food",
      date: "2026-12-22",
      note: "咖啡",
      tags: ["日常"]
    });

    await devB.syncFromSdk();
    const txsB = devB.getTransactions();
    expect(txsB.some((t) => t.id === created.id && t.amount === 42.5)).toBe(true);
    expect(txsB.some((t) => t.id === "tx-bad")).toBe(false);
  });

  it("fetches live exchange rates and snapshots historical rate per transaction", async () => {
    const svc = new FinanceService({
      ...createMemoryHost(),
      fetchLiveRates: async () => ({ CNY: 1, USD: 7.35, JPY: 0.05 })
    });
    await svc.init();

    const res = await svc.refreshExchangeRates(true);
    expect(res.updated).toBe(true);
    expect(svc.getExchangeRate("USD", "CNY")).toBe(7.35);

    const usdAcc = await svc.saveAccount({
      name: "USD Card",
      type: "bank",
      currency: "USD",
      initialBalance: 500,
      color: "#3b82f6",
      icon: "landmark",
      includeInNetWorth: true
    });

    await svc.saveTransaction({
      type: "expense",
      amount: 10,
      currency: "USD",
      accountId: usdAcc.id,
      categoryId: "cat-exp-food",
      date: "2026-12-22",
      note: "Lunch",
      tags: []
    });

    // Later exchange rate changes, but historical month summary keeps the 7.35 snapshot
    await svc.updatePrefs({ exchangeRates: { USD: 8.0 } });
    const summary = svc.getMonthSummary("2026-12");
    expect(summary.expense).toBe(73.5);
  });

  it("computes annual summary, 12-month net worth history, and stores receipt/note links", async () => {
    const svc = new FinanceService(createMemoryHost());
    await svc.init();
    const acc = await svc.saveAccount({
      name: "主卡",
      type: "bank",
      currency: "CNY",
      initialBalance: 10000,
      color: "#3b82f6",
      icon: "landmark",
      includeInNetWorth: true
    });

    const tx = await svc.saveTransaction({
      type: "expense",
      amount: 1200,
      currency: "CNY",
      accountId: acc.id,
      categoryId: "cat-exp-travel",
      date: "2026-11-15",
      note: "机票",
      tags: ["旅行"],
      receiptPath: "Nexus/Finance/Receipts/r1.webp",
      linkedNotePath: "Travel/Tokyo.md"
    });
    expect(tx.receiptPath).toBe("Nexus/Finance/Receipts/r1.webp");
    expect(tx.linkedNotePath).toBe("Travel/Tokyo.md");

    await svc.saveTransaction({
      type: "income",
      amount: 5000,
      currency: "CNY",
      accountId: acc.id,
      categoryId: "cat-inc-salary",
      date: "2026-12-10",
      note: "工资",
      tags: []
    });

    const annual = svc.getYearSummary(2026);
    expect(annual.totalExpense).toBe(1200);
    expect(annual.totalIncome).toBe(5000);
    expect(annual.netBalance).toBe(3800);
    expect(annual.months).toHaveLength(12);

    const history = svc.getNetWorthHistory(12, "2026-12");
    expect(history).toHaveLength(12);
    expect(history[10]!.netWorth).toBe(8800); // 2026-11: 10000 - 1200
    expect(history[11]!.netWorth).toBe(13800); // 2026-12: 8800 + 5000
  });
});
