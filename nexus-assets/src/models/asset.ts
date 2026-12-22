export type AssetStatus = "active" | "retired";
export type PricingMode = "per_day" | "per_use";
export type AssetSortKey = "cost_desc" | "cost_asc" | "price_desc" | "days_desc" | "recent";

export interface AssetExtraCost {
  id: string;
  name: string;
  amount: number;
  date: string;
}

export interface AssetItem {
  id: string;
  name: string;
  brand?: string;
  category: string;
  currency: string;
  price: number;
  extraCosts: AssetExtraCost[];
  purchaseDate: string; // YYYY-MM-DD
  pricingMode: PricingMode;
  useCount: number;
  expectedDays?: number;
  warrantyEndDate?: string;
  status: AssetStatus;
  retiredDate?: string;
  resalePrice?: number;
  /** High-res photo stored in Vault (Nexus/Assets/Photos/...) */
  photoPath?: string;
  /** Lightweight compressed thumbnail (~4-8KB WebP) for instant display in Obsidian & Web Console */
  photoThumb?: string;
  linkedNotePath?: string;
  note: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface AssetPrefs {
  baseCurrency: string;
  exchangeRates: Record<string, number>;
  updatedAt: number;
}

export interface AssetSnapshot {
  prefs: AssetPrefs;
  items: AssetItem[];
}

export interface AssetMetrics {
  extraTotal: number;
  totalSpent: number;
  netCost: number;
  daysUsed: number;
  costPerDay: number;
  costPerUse: number;
  primaryCost: number;
  primaryUnitLabel: string;
  longevityPercent: number | null;
  warrantyDaysLeft: number | null;
  durationLabel: string;
}

export interface AssetPortfolioSummary {
  baseCurrency: string;
  activeCount: number;
  retiredCount: number;
  totalActiveValue: number;
  totalDailyAmortization: number;
  totalResaleRecovered: number;
  bestValueItem: { item: AssetItem; costPerDayBase: number } | null;
}

export const ASSET_CATEGORIES: Array<{ name: string; icon: string; color: string }> = [
  { name: "数码电子", icon: "laptop", color: "#3b82f6" },
  { name: "家居家电", icon: "lamp", color: "#14b8a6" },
  { name: "服饰鞋包", icon: "shirt", color: "#ec4899" },
  { name: "摄影影音", icon: "camera", color: "#8b5cf6" },
  { name: "运动户外", icon: "dumbbell", color: "#f97316" },
  { name: "交通出行", icon: "bike", color: "#0ea5e9" },
  { name: "学习办公", icon: "armchair", color: "#6366f1" },
  { name: "生活好物", icon: "sparkles", color: "#10b981" },
  { name: "其他", icon: "package", color: "#64748b" }
];

export const ASSET_CURRENCIES: Array<{ code: string; symbol: string; name: string; rateToCny: number }> = [
  { code: "CNY", symbol: "¥", name: "人民币", rateToCny: 1 },
  { code: "USD", symbol: "$", name: "美元", rateToCny: 7.25 },
  { code: "HKD", symbol: "HK$", name: "港币", rateToCny: 0.93 },
  { code: "JPY", symbol: "JP¥", name: "日元", rateToCny: 0.048 },
  { code: "EUR", symbol: "€", name: "欧元", rateToCny: 7.85 },
  { code: "GBP", symbol: "£", name: "英镑", rateToCny: 9.2 },
  { code: "SGD", symbol: "S$", name: "新加坡元", rateToCny: 5.4 },
  { code: "AUD", symbol: "A$", name: "澳元", rateToCny: 4.75 },
  { code: "CAD", symbol: "C$", name: "加元", rateToCny: 5.2 }
];

export const DEFAULT_ASSET_RATES: Record<string, number> = Object.fromEntries(
  ASSET_CURRENCIES.map((c) => [c.code, c.rateToCny])
);

export function createAssetId(prefix = "item"): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function todayDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getCurrencySymbol(code: string): string {
  const found = ASSET_CURRENCIES.find((c) => c.code === code.toUpperCase());
  return found ? found.symbol : `${code} `;
}

export function convertCurrency(
  amount: number,
  from: string,
  to: string,
  rates: Record<string, number>
): number {
  const f = from.toUpperCase();
  const t = to.toUpperCase();
  if (f === t) return roundMoney(amount);
  const rf = rates[f] ?? DEFAULT_ASSET_RATES[f] ?? 1;
  const rt = rates[t] ?? DEFAULT_ASSET_RATES[t] ?? 1;
  return rt > 0 ? roundMoney((amount * rf) / rt) : roundMoney(amount);
}

export function formatMoney(amount: number, currency: string): string {
  const sym = getCurrencySymbol(currency);
  const abs = Math.abs(roundMoney(amount));
  const text = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return amount < 0 ? `-${sym}${text}` : `${sym}${text}`;
}

export function diffDays(fromDate: string, toDate: string): number {
  const [y1, m1, d1] = fromDate.split("-").map(Number);
  const [y2, m2, d2] = toDate.split("-").map(Number);
  const t1 = Date.UTC(y1 || 2026, (m1 || 1) - 1, d1 || 1);
  const t2 = Date.UTC(y2 || 2026, (m2 || 1) - 1, d2 || 1);
  return Math.floor((t2 - t1) / 86_400_000);
}

export function formatDurationLabel(days: number): string {
  if (days <= 1) return "1 天";
  if (days < 30) return `${days} 天`;
  if (days < 365) {
    const months = Math.floor(days / 30);
    const rem = days % 30;
    return rem > 0 ? `${months} 个月 ${rem} 天` : `${months} 个月`;
  }
  const years = Math.floor(days / 365);
  const remDays = days % 365;
  const months = Math.floor(remDays / 30);
  return months > 0 ? `${years} 年 ${months} 个月` : `${years} 年`;
}

export function computeAssetMetrics(item: AssetItem, now = new Date()): AssetMetrics {
  const today = todayDateKey(now);
  const endDate = item.status === "retired" && item.retiredDate ? item.retiredDate : today;
  const rawDays = diffDays(item.purchaseDate, endDate) + 1; // inclusive of purchase day
  const daysUsed = Math.max(1, rawDays);

  const extraTotal = roundMoney(
    (item.extraCosts ?? []).reduce((sum, c) => sum + (Number(c.amount) || 0), 0)
  );
  const totalSpent = roundMoney(Math.max(0, item.price) + extraTotal);
  const recovered = item.status === "retired" ? Math.max(0, item.resalePrice ?? 0) : 0;
  const netCost = roundMoney(Math.max(0, totalSpent - recovered));

  const costPerDay = roundMoney(netCost / daysUsed);
  const uses = Math.max(0, Math.floor(item.useCount || 0));
  const costPerUse = uses > 0 ? roundMoney(netCost / uses) : netCost;

  const isPerUse = item.pricingMode === "per_use";
  const primaryCost = isPerUse ? costPerUse : costPerDay;
  const primaryUnitLabel = isPerUse ? "/ 次" : "/ 天";

  const longevityPercent =
    item.expectedDays && item.expectedDays > 0
      ? Math.round((daysUsed / item.expectedDays) * 100)
      : null;

  const warrantyDaysLeft = item.warrantyEndDate ? diffDays(today, item.warrantyEndDate) : null;

  return {
    extraTotal,
    totalSpent,
    netCost,
    daysUsed,
    costPerDay,
    costPerUse,
    primaryCost,
    primaryUnitLabel,
    longevityPercent,
    warrantyDaysLeft,
    durationLabel: formatDurationLabel(daysUsed)
  };
}

export function getCategoryMeta(name: string): { icon: string; color: string } {
  const found = ASSET_CATEGORIES.find((c) => c.name === name);
  return found ?? { icon: "package", color: "#64748b" };
}
