import {
  type Candle,
  type MarketType,
  TIMEFRAME_SECONDS,
  type Timeframe
} from "../models/journal";

export interface HttpFetcher {
  getJson(url: string): Promise<unknown>;
}

const CME_ALIAS_MAP: Record<string, string> = {
  NQ: "NQ=F",
  MNQ: "MNQ=F",
  ES: "ES=F",
  MES: "MES=F",
  GC: "GC=F",
  MGC: "MGC=F",
  CL: "CL=F",
  MCL: "MCL=F",
  YM: "YM=F",
  MYM: "MYM=F",
  RTY: "RTY=F",
  M2K: "M2K=F",
  SI: "SI=F",
  "6E": "6E=F",
  "6J": "6J=F",
  "6B": "6B=F",
  NG: "NG=F",
  ZB: "ZB=F",
  ZN: "ZN=F"
};

export function normalizeYahooSymbol(market: MarketType, rawSymbol: string): string {
  const s = rawSymbol.trim().toUpperCase().replace(/\s+/g, "");
  if (market === "cme") {
    const stripped = s.replace(/1!$/, "").replace(/=F$/, "");
    if (CME_ALIAS_MAP[stripped]) return CME_ALIAS_MAP[stripped]!;
    return s.endsWith("=F") ? s : `${stripped}=F`;
  }
  return s;
}

export function normalizeBinanceSymbol(rawSymbol: string): string {
  const s = rawSymbol.trim().toUpperCase().replace(/[\s/_-]/g, "");
  if (
    s.endsWith("USDT") ||
    s.endsWith("USDC") ||
    s.endsWith("BUSD") ||
    (s.length > 3 && s.endsWith("BTC"))
  ) {
    return s;
  }
  return `${s}USDT`;
}

function aggregateCandles(candles: Candle[], targetSec: number): Candle[] {
  if (candles.length === 0) return [];
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const bucketT = Math.floor(c.t / targetSec) * targetSec;
    const existing = buckets.get(bucketT);
    if (!existing) {
      buckets.set(bucketT, { ...c, t: bucketT });
    } else {
      existing.h = Math.max(existing.h, c.h);
      existing.l = Math.min(existing.l, c.l);
      existing.c = c.c;
      existing.v += c.v;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.t - b.t);
}

/**
 * Slices candles to keep up to `barsBefore` candles strictly before/at entryTimeSec
 * plus post-entry candles (up to exit + barsAfterExit, or barsAfterEntry if open).
 */
export function sliceTradeWindow(
  candles: Candle[],
  entryTimeSec: number,
  exitTimeSec: number | undefined,
  barsBefore = 100,
  barsAfter = 50
): Candle[] {
  if (candles.length === 0) return [];
  const sorted = [...candles].sort((a, b) => a.t - b.t);

  let entryIdx = sorted.findIndex((c) => c.t >= entryTimeSec);
  if (entryIdx === -1) entryIdx = sorted.length - 1;

  const startIdx = Math.max(0, entryIdx - barsBefore);

  let endIdx = sorted.length - 1;
  if (exitTimeSec && exitTimeSec >= entryTimeSec) {
    const exitIdx = sorted.findIndex((c) => c.t >= exitTimeSec);
    if (exitIdx !== -1) {
      endIdx = Math.min(sorted.length - 1, exitIdx + barsAfter);
    }
  } else {
    endIdx = Math.min(sorted.length - 1, entryIdx + Math.max(barsAfter, 60));
  }

  return sorted.slice(startIdx, endIdx + 1);
}

export async function fetchMarketCandles(
  fetcher: HttpFetcher,
  params: {
    market: MarketType;
    symbol: string;
    timeframe: Timeframe;
    entryTimeSec: number;
    exitTimeSec?: number;
    barsBefore?: number;
    barsAfter?: number;
  }
): Promise<Candle[]> {
  const barsBefore = params.barsBefore ?? 100;
  const barsAfter = params.barsAfter ?? 50;
  const tfSec = TIMEFRAME_SECONDS[params.timeframe];

  if (params.market === "crypto") {
    return fetchBinanceCandles(fetcher, {
      symbol: normalizeBinanceSymbol(params.symbol),
      timeframe: params.timeframe,
      entryTimeSec: params.entryTimeSec,
      exitTimeSec: params.exitTimeSec,
      barsBefore,
      barsAfter,
      tfSec
    });
  }

  return fetchYahooCandles(fetcher, {
    yahooSymbol: normalizeYahooSymbol(params.market, params.symbol),
    timeframe: params.timeframe,
    entryTimeSec: params.entryTimeSec,
    exitTimeSec: params.exitTimeSec,
    barsBefore,
    barsAfter,
    tfSec
  });
}

async function fetchBinanceCandles(
  fetcher: HttpFetcher,
  p: {
    symbol: string;
    timeframe: Timeframe;
    entryTimeSec: number;
    exitTimeSec?: number;
    barsBefore: number;
    barsAfter: number;
    tfSec: number;
  }
): Promise<Candle[]> {
  const startMs = Math.max(0, (p.entryTimeSec - (p.barsBefore + 10) * p.tfSec) * 1000);
  const anchorEndSec = p.exitTimeSec && p.exitTimeSec > p.entryTimeSec ? p.exitTimeSec : p.entryTimeSec;
  const endMs = Math.min(
    Date.now(),
    (anchorEndSec + (p.barsAfter + 15) * p.tfSec) * 1000
  );

  const endpoints = [
    `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(p.symbol)}&interval=${p.timeframe}&startTime=${startMs}&endTime=${endMs}&limit=1000`,
    `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(p.symbol)}&interval=${p.timeframe}&startTime=${startMs}&endTime=${endMs}&limit=1000`,
    `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(p.symbol)}&interval=${p.timeframe}&startTime=${startMs}&endTime=${endMs}&limit=1000`
  ];

  let lastErr: unknown = null;
  for (const url of endpoints) {
    try {
      const raw = (await fetcher.getJson(url)) as Array<Array<string | number>>;
      if (!Array.isArray(raw) || raw.length === 0) continue;
      const candles: Candle[] = raw
        .map((row) => ({
          t: Math.floor(Number(row[0]) / 1000),
          o: Number(row[1]),
          h: Number(row[2]),
          l: Number(row[3]),
          c: Number(row[4]),
          v: Number(row[5]) || 0
        }))
        .filter((c) => Number.isFinite(c.o) && Number.isFinite(c.c));
      if (candles.length > 0) {
        return sliceTradeWindow(candles, p.entryTimeSec, p.exitTimeSec, p.barsBefore, p.barsAfter);
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error(`无法获取 ${p.symbol} 的 K 线数据`);
}

async function fetchYahooCandles(
  fetcher: HttpFetcher,
  p: {
    yahooSymbol: string;
    timeframe: Timeframe;
    entryTimeSec: number;
    exitTimeSec?: number;
    barsBefore: number;
    barsAfter: number;
    tfSec: number;
  }
): Promise<Candle[]> {
  // Yahoo doesn't have native 4h; fetch 1h and aggregate into 4h cleanly
  const yahooInterval = p.timeframe === "4h" ? "60m" : p.timeframe === "1h" ? "60m" : p.timeframe;
  const gapFactor = p.timeframe === "1d" ? 1.8 : 4.0; // account for weekends & overnight market closures
  const period1 = Math.max(0, Math.floor(p.entryTimeSec - p.barsBefore * p.tfSec * gapFactor));
  const anchorEnd = p.exitTimeSec && p.exitTimeSec > p.entryTimeSec ? p.exitTimeSec : p.entryTimeSec;
  const nowSec = Math.floor(Date.now() / 1000);
  const period2 = Math.min(nowSec, Math.floor(anchorEnd + p.barsAfter * p.tfSec * gapFactor));

  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  let lastErr: unknown = null;

  for (const host of hosts) {
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(p.yahooSymbol)}?interval=${yahooInterval}&period1=${period1}&period2=${period2}&includePrePost=true`;
    try {
      const json = (await fetcher.getJson(url)) as {
        chart?: {
          result?: Array<{
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
          error?: { description?: string };
        };
      };

      const res = json?.chart?.result?.[0];
      const ts = res?.timestamp ?? [];
      const q = res?.indicators?.quote?.[0];
      if (!q || ts.length === 0) continue;

      let candles: Candle[] = [];
      for (let i = 0; i < ts.length; i++) {
        const o = q.open?.[i];
        const h = q.high?.[i];
        const l = q.low?.[i];
        const c = q.close?.[i];
        const v = q.volume?.[i] ?? 0;
        if (
          typeof o === "number" &&
          typeof h === "number" &&
          typeof l === "number" &&
          typeof c === "number"
        ) {
          candles.push({ t: ts[i]!, o, h, l, c, v: typeof v === "number" ? v : 0 });
        }
      }

      if (p.timeframe === "4h") {
        candles = aggregateCandles(candles, 14400);
      }

      if (candles.length > 0) {
        return sliceTradeWindow(candles, p.entryTimeSec, p.exitTimeSec, p.barsBefore, p.barsAfter);
      }
    } catch (err) {
      lastErr = err;
    }
  }

  throw (
    lastErr ??
    new Error(
      `无法获取 ${p.yahooSymbol} (${p.timeframe}) 的 K 线。提示：Yahoo 对 1m 仅支持近 7 天、5m/15m 仅支持近 60 天，可尝试切换更大周期。`
    )
  );
}
