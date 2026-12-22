export type AccountType =
  | "cash"
  | "bank"
  | "alipay"
  | "wechat"
  | "credit"
  | "investment"
  | "other";

export type TransactionType = "expense" | "income" | "transfer";
export type CategoryType = "expense" | "income";
export type RecurringFrequency = "monthly" | "weekly" | "yearly";

export interface CurrencyMeta {
  code: string;
  symbol: string;
  name: string;
  defaultRateToCny: number;
}

export const SUPPORTED_CURRENCIES: CurrencyMeta[] = [
  { code: "CNY", symbol: "¥", name: "人民币", defaultRateToCny: 1 },
  { code: "USD", symbol: "$", name: "美元", defaultRateToCny: 7.25 },
  { code: "HKD", symbol: "HK$", name: "港币", defaultRateToCny: 0.93 },
  { code: "JPY", symbol: "JP¥", name: "日元", defaultRateToCny: 0.048 },
  { code: "EUR", symbol: "€", name: "欧元", defaultRateToCny: 7.85 },
  { code: "GBP", symbol: "£", name: "英镑", defaultRateToCny: 9.2 },
  { code: "SGD", symbol: "S$", name: "新加坡元", defaultRateToCny: 5.4 },
  { code: "AUD", symbol: "A$", name: "澳元", defaultRateToCny: 4.75 },
  { code: "CAD", symbol: "C$", name: "加元", defaultRateToCny: 5.2 },
  { code: "USDT", symbol: "₮", name: "USDT", defaultRateToCny: 7.25 }
];

export const DEFAULT_EXCHANGE_RATES: Record<string, number> = Object.fromEntries(
  SUPPORTED_CURRENCIES.map((c) => [c.code, c.defaultRateToCny])
);

export const ACCOUNT_TYPE_META: Record<
  AccountType,
  { label: string; icon: string; defaultColor: string }
> = {
  cash: { label: "现金", icon: "banknote", defaultColor: "#10b981" },
  bank: { label: "储蓄卡", icon: "landmark", defaultColor: "#3b82f6" },
  alipay: { label: "支付宝", icon: "wallet", defaultColor: "#0ea5e9" },
  wechat: { label: "微信钱包", icon: "message-circle", defaultColor: "#22c55e" },
  credit: { label: "信用卡", icon: "credit-card", defaultColor: "#f43f5e" },
  investment: { label: "投资理财", icon: "trending-up", defaultColor: "#8b5cf6" },
  other: { label: "其他账户", icon: "coins", defaultColor: "#64748b" }
};

export interface FinanceAccount {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  initialBalance: number;
  creditLimit?: number;
  color: string;
  icon: string;
  includeInNetWorth: boolean;
  archived?: boolean;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface FinanceCategory {
  id: string;
  name: string;
  type: CategoryType;
  icon: string;
  color: string;
  isDefault?: boolean;
  updatedAt: number;
  deleted?: boolean;
}

export interface FinanceTransaction {
  id: string;
  type: TransactionType;
  amount: number;
  currency: string;
  accountId: string;
  toAccountId?: string;
  toAmount?: number;
  toCurrency?: string;
  fee?: number;
  categoryId?: string;
  date: string; // YYYY-MM-DD
  note: string;
  tags: string[];
  /** Snapshot of exchange rate (1 tx.currency = rateToBase * baseCurrencyAtTx) at recording time */
  rateToBase?: number;
  baseCurrencyAtTx?: string;
  /** Optional receipt/invoice image path in Vault (e.g. Nexus/Finance/Receipts/...) */
  receiptPath?: string;
  /** Optional linked Obsidian Markdown note path */
  linkedNotePath?: string;
  savingGoalId?: string;
  recurringId?: string;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface FinanceBudget {
  id: string;
  /** null means Total Monthly Budget */
  categoryId: string | null;
  amount: number;
  currency: string;
  updatedAt: number;
  deleted?: boolean;
}

export interface SavingsDeposit {
  id: string;
  amount: number; // positive = deposit, negative = withdraw
  date: string; // YYYY-MM-DD
  note: string;
  accountId?: string;
  createdAt: number;
}

export interface FinanceSavingsGoal {
  id: string;
  name: string;
  icon: string;
  color: string;
  currency: string;
  targetAmount: number;
  currentAmount: number;
  targetDate: string | null;
  linkedAccountId: string | null;
  deposits: SavingsDeposit[];
  completed?: boolean;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface FinanceRecurringBill {
  id: string;
  name: string;
  type: CategoryType;
  amount: number;
  currency: string;
  accountId: string;
  categoryId: string;
  frequency: RecurringFrequency;
  nextDueDate: string; // YYYY-MM-DD
  note: string;
  active: boolean;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface FinancePrefs {
  baseCurrency: string;
  exchangeRates: Record<string, number>;
  ratesUpdatedAt?: number;
  initialized?: boolean;
  updatedAt: number;
}

export interface FinanceSnapshot {
  prefs: FinancePrefs;
  accounts: FinanceAccount[];
  categories: FinanceCategory[];
  transactions: FinanceTransaction[];
  budgets: FinanceBudget[];
  savingsGoals: FinanceSavingsGoal[];
  recurringBills: FinanceRecurringBill[];
}

export interface NetWorthSummary {
  baseCurrency: string;
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
}

export interface CategoryBreakdownItem {
  categoryId: string;
  name: string;
  icon: string;
  color: string;
  amount: number;
  percent: number;
  count: number;
}

export interface MonthSummary {
  monthKey: string;
  baseCurrency: string;
  expense: number;
  income: number;
  balance: number;
  savingsRate: number; // 0..100
  count: number;
  expenseByCategory: CategoryBreakdownItem[];
  incomeByCategory: CategoryBreakdownItem[];
}

export interface MonthlyTrendPoint {
  monthKey: string;
  label: string;
  expense: number;
  income: number;
  balance: number;
}

export interface YearSummary {
  year: number;
  baseCurrency: string;
  totalExpense: number;
  totalIncome: number;
  netBalance: number;
  savingsRate: number;
  txCount: number;
  months: MonthlyTrendPoint[];
  topExpenseCategories: CategoryBreakdownItem[];
}

export interface NetWorthHistoryPoint {
  monthKey: string;
  label: string;
  netWorth: number;
  assets: number;
  liabilities: number;
}

export interface BudgetProgressItem {
  budget: FinanceBudget;
  label: string;
  color: string;
  icon: string;
  limitBase: number;
  spentBase: number;
  remainingBase: number;
  percent: number;
  dailyAllowance: number;
  status: "safe" | "warn" | "over";
}

export const DEFAULT_EXPENSE_CATEGORIES: Array<Omit<FinanceCategory, "updatedAt">> = [
  { id: "cat-exp-food", name: "餐饮美食", type: "expense", icon: "utensils", color: "#f97316", isDefault: true },
  { id: "cat-exp-transport", name: "交通出行", type: "expense", icon: "car", color: "#3b82f6", isDefault: true },
  { id: "cat-exp-shopping", name: "日用购物", type: "expense", icon: "shopping-bag", color: "#ec4899", isDefault: true },
  { id: "cat-exp-housing", name: "居家水电", type: "expense", icon: "home", color: "#14b8a6", isDefault: true },
  { id: "cat-exp-fun", name: "娱乐休闲", type: "expense", icon: "gamepad-2", color: "#8b5cf6", isDefault: true },
  { id: "cat-exp-health", name: "医疗健康", type: "expense", icon: "heart-pulse", color: "#ef4444", isDefault: true },
  { id: "cat-exp-study", name: "学习提升", type: "expense", icon: "book-open", color: "#6366f1", isDefault: true },
  { id: "cat-exp-clothes", name: "服饰美容", type: "expense", icon: "shirt", color: "#d946ef", isDefault: true },
  { id: "cat-exp-social", name: "人情往来", type: "expense", icon: "gift", color: "#f43f5e", isDefault: true },
  { id: "cat-exp-sub", name: "订阅会员", type: "expense", icon: "repeat", color: "#0ea5e9", isDefault: true },
  { id: "cat-exp-travel", name: "旅行度假", type: "expense", icon: "plane", color: "#06b6d4", isDefault: true },
  { id: "cat-exp-other", name: "其他支出", type: "expense", icon: "more-horizontal", color: "#64748b", isDefault: true }
];

export const DEFAULT_INCOME_CATEGORIES: Array<Omit<FinanceCategory, "updatedAt">> = [
  { id: "cat-inc-salary", name: "工资薪金", type: "income", icon: "briefcase", color: "#10b981", isDefault: true },
  { id: "cat-inc-bonus", name: "奖金绩效", type: "income", icon: "award", color: "#f59e0b", isDefault: true },
  { id: "cat-inc-side", name: "副业外快", type: "income", icon: "sparkles", color: "#8b5cf6", isDefault: true },
  { id: "cat-inc-invest", name: "投资收益", type: "income", icon: "trending-up", color: "#06b6d4", isDefault: true },
  { id: "cat-inc-gift", name: "红包礼金", type: "income", icon: "gift", color: "#f43f5e", isDefault: true },
  { id: "cat-inc-refund", name: "退款报销", type: "income", icon: "rotate-ccw", color: "#3b82f6", isDefault: true },
  { id: "cat-inc-other", name: "其他收入", type: "income", icon: "plus-circle", color: "#64748b", isDefault: true }
];

export function createId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function getCurrencySymbol(code: string): string {
  const found = SUPPORTED_CURRENCIES.find((c) => c.code === code.toUpperCase());
  return found ? found.symbol : `${code} `;
}

export function convertCurrency(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  rates: Record<string, number>
): number {
  const from = fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  if (from === to) return roundMoney(amount);
  const fromRate = rates[from] ?? DEFAULT_EXCHANGE_RATES[from] ?? 1;
  const toRate = rates[to] ?? DEFAULT_EXCHANGE_RATES[to] ?? 1;
  if (toRate <= 0) return roundMoney(amount);
  return roundMoney((amount * fromRate) / toRate);
}

export function formatMoney(amount: number, currency: string, showSign = false): string {
  const sym = getCurrencySymbol(currency);
  const abs = Math.abs(roundMoney(amount));
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  if (amount < 0) return `-${sym}${formatted}`;
  if (showSign && amount > 0) return `+${sym}${formatted}`;
  return `${sym}${formatted}`;
}

export function todayDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function monthKeyFromDate(dateStr: string): string {
  return dateStr.slice(0, 7);
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr) || new Date().getFullYear();
  const m = (Number(mStr) || 1) - 1;
  const d = new Date(y, m + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-");
  return `${y}年${Number(m)}月`;
}

export function advanceRecurringDate(dateStr: string, frequency: RecurringFrequency): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y || 2026, (m || 1) - 1, d || 1);
  if (frequency === "weekly") {
    dt.setDate(dt.getDate() + 7);
  } else if (frequency === "yearly") {
    dt.setFullYear(dt.getFullYear() + 1);
  } else {
    dt.setMonth(dt.getMonth() + 1);
  }
  return todayDateKey(dt);
}

export function remainingDaysInMonth(monthKey: string, now = new Date()): number {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr) || now.getFullYear();
  const m = Number(mStr) || now.getMonth() + 1;
  const daysInMonth = new Date(y, m, 0).getDate();
  const currentMonthKey = todayDateKey(now).slice(0, 7);
  if (monthKey > currentMonthKey) return daysInMonth;
  if (monthKey < currentMonthKey) return 0;
  return Math.max(1, daysInMonth - now.getDate() + 1);
}

export function daysUntilDate(targetDate: string, now = new Date()): number {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const [y, m, d] = targetDate.split("-").map(Number);
  const targetStart = new Date(y || 2026, (m || 1) - 1, d || 1).getTime();
  return Math.ceil((targetStart - todayStart) / 86_400_000);
}
