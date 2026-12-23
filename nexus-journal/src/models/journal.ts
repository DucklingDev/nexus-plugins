export type MarketType = "cme" | "us_stock" | "crypto";
export type AccountKind = "live" | "prop" | "demo";
export type TradeDirection = "long" | "short";
export type TradeStatus = "closed" | "open";
export type Timeframe = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d";
export type TradingSession = "asia" | "london" | "ny_am" | "ny_pm" | "other";

export interface Candle {
  /** Unix timestamp in seconds */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface CachedKlineBundle {
  tradeId: string;
  symbol: string;
  market: MarketType;
  timeframe: Timeframe;
  fetchedAt: number;
  candles: Candle[];
}

export interface TradingAccount {
  id: string;
  name: string;
  market: MarketType;
  kind: AccountKind;
  currency: string;
  initialBalance: number;
  riskPerTradePct?: number;
  maxDailyLoss?: number;
  color: string;
  note: string;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface TradeRecord {
  id: string;
  accountId: string;
  market: MarketType;
  symbol: string;
  direction: TradeDirection;
  status: TradeStatus;
  /** ISO local datetime string: YYYY-MM-DDTHH:mm */
  entryTime: string;
  entryPrice: number;
  exitTime?: string;
  exitPrice?: number;
  quantity: number;
  stopLoss?: number;
  takeProfit?: number;
  commission: number;
  /** Net PnL in account currency (after commission) */
  pnl: number;
  /** Realized R-multiple if SL is set */
  rMultiple?: number;
  session: TradingSession;
  setups: string[];
  emotions: string[];
  /** Execution discipline rating 1..5 */
  rating: number;
  defaultTimeframe: Timeframe;
  entryReason: string;
  exitReview: string;
  lessons: string;
  screenshotPath?: string;
  linkedNotePath?: string;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface JournalSnapshot {
  accounts: TradingAccount[];
  trades: TradeRecord[];
}

export interface JournalStats {
  totalTrades: number;
  closedTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  avgR: number;
  maxDrawdown: number;
  bestStreak: number;
  worstStreak: number;
  equityCurve: Array<{ date: string; equity: number; pnl: number; tradeId: string }>;
  dailyPnl: Map<string, { pnl: number; count: number; wins: number }>;
  bySetup: Array<{ name: string; count: number; winRate: number; pnl: number }>;
  bySymbol: Array<{ symbol: string; count: number; winRate: number; pnl: number }>;
  bySession: Array<{ session: TradingSession; label: string; count: number; winRate: number; pnl: number }>;
}

export const MARKET_META: Record<MarketType, { label: string; color: string }> = {
  cme: { label: "CME 期货", color: "#f59e0b" },
  us_stock: { label: "美股", color: "#3b82f6" },
  crypto: { label: "加密货币", color: "#8b5cf6" }
};

export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  live: "实盘",
  prop: "考核 / 资管",
  demo: "模拟盘"
};

export const SESSION_LABELS: Record<TradingSession, string> = {
  asia: "亚盘 Asia",
  london: "伦敦盘 London",
  ny_am: "纽约早盘 NY AM",
  ny_pm: "纽约午盘 NY PM",
  other: "其他时段"
};

export const TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400
};

export const DEFAULT_SETUP_PRESETS = [
  "ICT 2022 Model",
  "FVG 回踩",
  "Order Block",
  "Liquidity Sweep",
  "BOS / MSS",
  "Power of Three",
  "银弹 Silver Bullet",
  "趋势回调",
  "关键位突破"
];

export const DEFAULT_EMOTION_PRESETS = [
  "冷静按计划",
  "耐心等待",
  "FOMO 追单",
  "提前止盈",
  "扛单不设损",
  "报复性交易",
  "犹豫错失"
];

export const CME_POINT_VALUES: Record<string, number> = {
  NQ: 20,
  MNQ: 2,
  ES: 50,
  MES: 5,
  GC: 100,
  MGC: 10,
  CL: 1000,
  MCL: 100,
  YM: 5,
  MYM: 0.5,
  RTY: 50,
  M2K: 5,
  SI: 5000,
  "6E": 125000
};

export const QUICK_SYMBOLS: Record<MarketType, string[]> = {
  cme: ["NQ", "MNQ", "ES", "MES", "GC", "CL", "YM", "6E"],
  us_stock: ["NVDA", "TSLA", "AAPL", "QQQ", "SPY", "MSFT", "META", "AMZN"],
  crypto: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "DOGEUSDT", "XRPUSDT"]
};

export function createId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function roundNum(n: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round((n + Number.EPSILON) * factor) / factor;
}

export function nowLocalDateTimeInput(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

export function parseLocalDateTimeSec(isoLocal: string): number {
  const ms = Date.parse(isoLocal);
  if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  return Math.floor(Date.now() / 1000);
}

/**
 * Automatically detects the ICT / Futures trading session (Asia / London / NY AM / NY PM)
 * by converting the local entryTime into America/New_York time (DST-aware).
 */
export function detectSessionFromLocalTime(isoLocal: string): TradingSession {
  const ms = Date.parse(isoLocal);
  if (!Number.isFinite(ms)) return "other";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      hour12: false
    }).formatToParts(new Date(ms));
    const rawHour = Number(parts.find((p) => p.type === "hour")?.value);
    const nyHour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
    if (nyHour >= 18 || nyHour < 2) return "asia";
    if (nyHour >= 2 && nyHour < 7) return "london";
    if (nyHour >= 7 && nyHour < 12) return "ny_am";
    if (nyHour >= 12 && nyHour < 17) return "ny_pm";
    return "other";
  } catch {
    return "other";
  }
}

export function formatCurrencySigned(amount: number, currency = "USD", showPlus = true): string {
  const sym =
    currency === "CNY" ? "¥" : currency === "HKD" ? "HK$" : currency === "USDT" ? "$" : "$";
  const abs = Math.abs(roundNum(amount, 2)).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  if (amount < 0) return `-${sym}${abs}`;
  if (showPlus && amount > 0) return `+${sym}${abs}`;
  return `${sym}${abs}`;
}

export function estimatePnl(params: {
  market: MarketType;
  symbol: string;
  direction: TradeDirection;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  commission: number;
}): number {
  const diff =
    params.direction === "long"
      ? params.exitPrice - params.entryPrice
      : params.entryPrice - params.exitPrice;
  const cleanSym = params.symbol.toUpperCase().replace(/=F$|1!$/, "");
  const multiplier = params.market === "cme" ? (CME_POINT_VALUES[cleanSym] ?? 1) : 1;
  return roundNum(diff * params.quantity * multiplier - Math.abs(params.commission || 0), 2);
}

export function computeRMultiple(params: {
  direction: TradeDirection;
  entryPrice: number;
  exitPrice?: number;
  stopLoss?: number;
}): number | undefined {
  if (params.exitPrice === undefined || params.stopLoss === undefined) return undefined;
  const risk =
    params.direction === "long"
      ? params.entryPrice - params.stopLoss
      : params.stopLoss - params.entryPrice;
  if (risk <= 0) return undefined;
  const reward =
    params.direction === "long"
      ? params.exitPrice - params.entryPrice
      : params.entryPrice - params.exitPrice;
  return roundNum(reward / risk, 2);
}
