import { describe, expect, it } from "vitest";
import { JournalService, type NexusSdkLike } from "../src/core/journal-service";
import { normalizeBinanceSymbol, normalizeYahooSymbol, sliceTradeWindow } from "../src/core/market-data";
import {
  type CachedKlineBundle,
  type Candle,
  type JournalSnapshot,
  computeRMultiple,
  estimatePnl
} from "../src/models/journal";

function createMemoryHost(sdk?: NexusSdkLike) {
  let snap: JournalSnapshot | null = null;
  const klineDisk = new Map<string, CachedKlineBundle>();
  let fetchCalls = 0;

  return {
    getFetchCalls: () => fetchCalls,
    host: {
      async loadLocalSnapshot() {
        return snap;
      },
      async saveLocalSnapshot(next: JournalSnapshot) {
        snap = structuredClone(next);
      },
      async readKlineCache(tradeId: string, tf: string) {
        return klineDisk.get(`${tradeId}:${tf}`) ?? null;
      },
      async writeKlineCache(bundle: CachedKlineBundle) {
        klineDisk.set(`${bundle.tradeId}:${bundle.timeframe}`, structuredClone(bundle));
      },
      httpFetcher: {
        async getJson() {
          fetchCalls++;
          // Return mock Binance klines (160 bars around entry)
          const baseMs = Date.parse("2026-12-20T00:00:00Z");
          return Array.from({ length: 160 }, (_, i) => [
            baseMs + i * 900_000,
            "95000",
            "95200",
            "94900",
            "95100",
            "120"
          ]);
        }
      },
      getNexusSdk: () => sdk ?? null
    }
  };
}

describe("Nexus Journal V1.0", () => {
  it("normalizes CME, US Stock, and Crypto symbols and slices 100 bars before entry", () => {
    expect(normalizeYahooSymbol("cme", "NQ")).toBe("NQ=F");
    expect(normalizeYahooSymbol("cme", "MNQ1!")).toBe("MNQ=F");
    expect(normalizeYahooSymbol("cme", "GC")).toBe("GC=F");
    expect(normalizeYahooSymbol("us_stock", "nvda")).toBe("NVDA");
    expect(normalizeBinanceSymbol("btc")).toBe("BTCUSDT");
    expect(normalizeBinanceSymbol("ETH/USDT")).toBe("ETHUSDT");

    const candles: Candle[] = Array.from({ length: 200 }, (_, i) => ({
      t: 1_700_000_000 + i * 900,
      o: 100,
      h: 102,
      l: 99,
      c: 101,
      v: 10
    }));
    const entrySec = candles[120]!.t;
    const exitSec = candles[130]!.t;
    const sliced = sliceTradeWindow(candles, entrySec, exitSec, 100, 20);
    expect(sliced[0]!.t).toBe(candles[20]!.t);
    expect(sliced[sliced.length - 1]!.t).toBe(candles[150]!.t);
  });

  it("caches fetched K-lines locally so subsequent opens require zero network calls", async () => {
    const { host, getFetchCalls } = createMemoryHost();
    const svc = new JournalService(host);
    await svc.init();

    const acc = await svc.saveAccount({
      name: "Binance 合约",
      market: "crypto",
      kind: "live",
      currency: "USDT",
      initialBalance: 10000,
      color: "#8b5cf6",
      note: ""
    });

    const trd = await svc.saveTrade({
      accountId: acc.id,
      market: "crypto",
      symbol: "BTCUSDT",
      direction: "long",
      status: "closed",
      entryTime: "2026-12-20T15:00",
      entryPrice: 95000,
      exitTime: "2026-12-20T17:00",
      exitPrice: 96000,
      quantity: 0.5,
      stopLoss: 94500,
      commission: 5,
      pnl: 495,
      session: "ny_am",
      setups: ["ICT 2022 Model"],
      emotions: ["冷静按计划"],
      rating: 5,
      defaultTimeframe: "15m",
      entryReason: "FVG 回踩",
      exitReview: "",
      lessons: ""
    });

    const first = await svc.getOrFetchKlines(trd, "15m", false);
    expect(first.fromCache).toBe(false);
    expect(first.candles.length).toBeGreaterThan(50);
    expect(getFetchCalls()).toBe(1);

    const second = await svc.getOrFetchKlines(trd, "15m", false);
    expect(second.fromCache).toBe(true);
    expect(getFetchCalls()).toBe(1); // Zero extra network calls!
  });

  it("computes CME futures PnL, R-multiple, equity curve, and setup win rate", async () => {
    // NQ long 2 contracts, +25 pts -> 25 * 2 * $20 - $10 = $990
    expect(
      estimatePnl({
        market: "cme",
        symbol: "NQ",
        direction: "long",
        entryPrice: 21000,
        exitPrice: 21025,
        quantity: 2,
        commission: 10
      })
    ).toBe(990);

    expect(
      computeRMultiple({
        direction: "long",
        entryPrice: 21000,
        exitPrice: 21030,
        stopLoss: 20990
      })
    ).toBe(3);

    const { host } = createMemoryHost();
    const svc = new JournalService(host);
    await svc.init();
    const acc = await svc.saveAccount({
      name: "Topstep 50K",
      market: "cme",
      kind: "prop",
      currency: "USD",
      initialBalance: 50000,
      color: "#f59e0b",
      note: ""
    });

    await svc.saveTrade({
      accountId: acc.id,
      market: "cme",
      symbol: "NQ",
      direction: "long",
      status: "closed",
      entryTime: "2026-12-21T22:30",
      entryPrice: 21000,
      exitTime: "2026-12-21T23:00",
      exitPrice: 21025,
      quantity: 1,
      stopLoss: 20990,
      commission: 4,
      pnl: 496,
      session: "ny_am",
      setups: ["ICT 2022 Model"],
      emotions: ["冷静按计划"],
      rating: 5,
      defaultTimeframe: "5m",
      entryReason: "",
      exitReview: "",
      lessons: ""
    });

    const stats = svc.computeStats(acc.id);
    expect(stats.netPnl).toBe(496);
    expect(stats.winRate).toBe(100);
    expect(stats.bySetup[0]?.name).toBe("ICT 2022 Model");
    expect(svc.getAccountEquity(acc.id).equity).toBe(50496);
  });
});
