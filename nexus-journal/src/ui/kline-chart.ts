import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  LineStyle,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
  createChart,
  createSeriesMarkers
} from "lightweight-charts";
import {
  type Candle,
  type TradeRecord,
  parseLocalDateTimeSec
} from "../models/journal";

export interface KlineChartOptions {
  candles: Candle[];
  trade: TradeRecord;
  replayIndex?: number | null;
}

function formatPrice(p: number): string {
  if (Math.abs(p) >= 10) return p.toFixed(2);
  if (Math.abs(p) >= 1) return p.toFixed(4);
  return p.toFixed(6);
}

function formatTs(sec: number): string {
  const d = new Date(sec * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

/**
 * TradingView Lightweight Charts v5 wrapper for Nexus Journal.
 * Supports cached OHLCV candles, volume histogram, Entry/Exit/SL/TP price lines,
 * Entry/Exit candle markers, crosshair OHLC readout, zoom, and step-by-step replay.
 */
export class KlineCanvasChart {
  private stage: HTMLElement;
  private ohlcBar: HTMLElement;
  private chart: IChartApi | null = null;
  private candleSeries: ISeriesApi<"Candlestick"> | null = null;
  private volumeSeries: ISeriesApi<"Histogram"> | null = null;
  private markersPlugin: ISeriesMarkersPluginApi<Time> | null = null;
  private priceLines: IPriceLine[] = [];
  private resizeObs: ResizeObserver | null = null;

  private candles: Candle[] = [];
  private trade: TradeRecord;
  private replayIndex: number | null = null;

  constructor(private readonly container: HTMLElement, opts: KlineChartOptions) {
    this.trade = opts.trade;
    this.candles = this.sanitizeCandles(opts.candles);
    this.replayIndex = opts.replayIndex ?? null;

    this.ohlcBar = container.createDiv({ cls: "nj-ohlc-bar" });
    this.stage = container.createDiv({ cls: "nj-canvas-stage" });

    if (this.candles.length === 0) {
      this.stage.createDiv({
        cls: "nj-chart-empty-msg",
        text: "暂无 K 线数据，点击上方「获取 K 线」拉取并本地缓存"
      });
      return;
    }

    this.initTradingViewChart();
    this.applyData(true);
  }

  private sanitizeCandles(raw: Candle[]): Candle[] {
    const map = new Map<number, Candle>();
    for (const c of raw) {
      if (Number.isFinite(c.t) && Number.isFinite(c.o) && Number.isFinite(c.c)) {
        map.set(Math.floor(c.t), { ...c, t: Math.floor(c.t) });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.t - b.t);
  }

  private initTradingViewChart(): void {
    const cs = getComputedStyle(this.container);
    const bg = cs.getPropertyValue("--background-primary").trim() || "#111827";
    const text = cs.getPropertyValue("--text-muted").trim() || "#9ca3af";
    const border = cs.getPropertyValue("--background-modifier-border").trim() || "rgba(128,128,128,0.2)";

    const w = Math.max(280, this.stage.clientWidth || 680);
    const h = Math.max(260, this.stage.clientHeight || 380);

    this.chart = createChart(this.stage, {
      width: w,
      height: h,
      layout: {
        background: { type: ColorType.Solid, color: bg },
        textColor: text,
        attributionLogo: false
      },
      grid: {
        vertLines: { color: "rgba(128, 128, 128, 0.1)" },
        horzLines: { color: "rgba(128, 128, 128, 0.1)" }
      },
      crosshair: {
        mode: CrosshairMode.Normal
      },
      rightPriceScale: {
        borderColor: border,
        scaleMargins: { top: 0.1, bottom: 0.2 }
      },
      timeScale: {
        borderColor: border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
        tickMarkFormatter: (time: Time, tickMarkType: number) => {
          if (typeof time !== "number") return String(time);
          const d = new Date(time * 1000);
          const mm = String(d.getMonth() + 1).padStart(2, "0");
          const dd = String(d.getDate()).padStart(2, "0");
          const hh = String(d.getHours()).padStart(2, "0");
          const mi = String(d.getMinutes()).padStart(2, "0");
          if (tickMarkType <= 2) return `${mm}-${dd}`;
          return `${hh}:${mi}`;
        }
      },
      localization: {
        timeFormatter: (t: Time) => (typeof t === "number" ? formatTs(t) : String(t))
      }
    });

    this.candleSeries = this.chart.addSeries(CandlestickSeries, {
      upColor: "#10b981",
      downColor: "#f43f5e",
      borderVisible: false,
      wickUpColor: "#10b981",
      wickDownColor: "#f43f5e"
    });

    this.volumeSeries = this.chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: ""
    });
    this.volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 }
    });

    this.markersPlugin = createSeriesMarkers(this.candleSeries, []);

    this.chart.subscribeCrosshairMove((param) => {
      if (!param.time || !this.candleSeries) {
        this.renderLastOhlc();
        return;
      }
      const d = param.seriesData.get(this.candleSeries) as
        | { open: number; high: number; low: number; close: number; time: number }
        | undefined;
      if (d && typeof d.open === "number") {
        this.renderOhlc(Number(param.time), d.open, d.high, d.low, d.close);
      } else {
        this.renderLastOhlc();
      }
    });

    this.resizeObs = new ResizeObserver(() => {
      if (!this.chart) return;
      const nw = this.stage.clientWidth;
      const nh = this.stage.clientHeight;
      if (nw > 0 && nh > 0) {
        this.chart.applyOptions({ width: nw, height: nh });
      }
    });
    this.resizeObs.observe(this.stage);
  }

  private getActiveCandles(): Candle[] {
    if (this.replayIndex === null) return this.candles;
    return this.candles.slice(0, Math.max(1, Math.min(this.candles.length, this.replayIndex + 1)));
  }

  private applyData(fitContent: boolean): void {
    if (!this.chart || !this.candleSeries || !this.volumeSeries) return;
    const active = this.getActiveCandles();
    if (active.length === 0) return;

    this.candleSeries.setData(
      active.map((c) => ({
        time: c.t as UTCTimestamp,
        open: c.o,
        high: c.h,
        low: c.l,
        close: c.c
      }))
    );

    this.volumeSeries.setData(
      active.map((c) => ({
        time: c.t as UTCTimestamp,
        value: c.v,
        color: c.c >= c.o ? "rgba(16, 185, 129, 0.28)" : "rgba(244, 63, 94, 0.28)"
      }))
    );

    // Clear & re-create horizontal Trade Price Lines (Entry / Exit / SL / TP)
    for (const pl of this.priceLines) {
      try {
        this.candleSeries.removePriceLine(pl);
      } catch {
        // ignore
      }
    }
    this.priceLines = [];

    const addLine = (
      price: number | undefined,
      color: string,
      title: string,
      lineStyle: LineStyle
    ) => {
      if (price === undefined || !Number.isFinite(price) || price <= 0 || !this.candleSeries) return;
      this.priceLines.push(
        this.candleSeries.createPriceLine({
          price,
          color,
          lineWidth: 1,
          lineStyle,
          axisLabelVisible: true,
          title
        })
      );
    };

    addLine(this.trade.entryPrice, "#3b82f6", "IN", LineStyle.Solid);
    if (this.trade.exitPrice !== undefined && this.replayIndex === null) {
      addLine(this.trade.exitPrice, "#f59e0b", "OUT", LineStyle.Dashed);
    }
    addLine(this.trade.stopLoss, "#ef4444", "SL", LineStyle.Dashed);
    addLine(this.trade.takeProfit, "#10b981", "TP", LineStyle.Dashed);

    // Entry & Exit Candle Markers
    const entrySec = parseLocalDateTimeSec(this.trade.entryTime);
    const exitSec = this.trade.exitTime ? parseLocalDateTimeSec(this.trade.exitTime) : null;
    const findNearest = (targetSec: number): Candle | null => {
      let best: Candle | null = null;
      let bestDiff = Infinity;
      for (const c of active) {
        const diff = Math.abs(c.t - targetSec);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = c;
        }
      }
      return best;
    };

    const markers: SeriesMarker<Time>[] = [];
    const entryCandle = findNearest(entrySec);
    if (entryCandle && entryCandle.t <= active[active.length - 1]!.t) {
      markers.push({
        time: entryCandle.t as UTCTimestamp,
        position: this.trade.direction === "long" ? "belowBar" : "aboveBar",
        color: "#3b82f6",
        shape: this.trade.direction === "long" ? "arrowUp" : "arrowDown",
        text: this.trade.direction === "long" ? "做多进场" : "做空进场"
      });
    }

    if (exitSec && this.trade.exitPrice !== undefined) {
      const lastT = active[active.length - 1]!.t;
      if (exitSec <= lastT + 3600) {
        const exitCandle = findNearest(exitSec);
        if (exitCandle) {
          markers.push({
            time: exitCandle.t as UTCTimestamp,
            position: this.trade.direction === "long" ? "aboveBar" : "belowBar",
            color: "#f59e0b",
            shape: "circle",
            text: "出场"
          });
        }
      }
    }

    markers.sort((a, b) => Number(a.time) - Number(b.time));
    this.markersPlugin?.setMarkers(markers);

    if (fitContent) {
      this.chart.timeScale().fitContent();
    }
    this.renderLastOhlc();
  }

  private renderLastOhlc(): void {
    const active = this.getActiveCandles();
    const last = active[active.length - 1];
    if (!last) return;
    this.renderOhlc(last.t, last.o, last.h, last.l, last.c);
  }

  private renderOhlc(t: number, o: number, h: number, l: number, c: number): void {
    const chg = o > 0 ? ((c - o) / o) * 100 : 0;
    const isUp = c >= o;
    this.ohlcBar.innerHTML =
      `<span class="nj-ohlc-time">${formatTs(t)}</span>` +
      `<span>O <b>${formatPrice(o)}</b></span>` +
      `<span>H <b>${formatPrice(h)}</b></span>` +
      `<span>L <b>${formatPrice(l)}</b></span>` +
      `<span class="${isUp ? "is-win" : "is-loss"}">C <b>${formatPrice(c)}</b> (${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%)</span>`;
  }

  setReplayIndex(idx: number | null): void {
    this.replayIndex = idx;
    this.applyData(false);
    this.chart?.timeScale().scrollToRealTime();
  }

  zoom(factor: number): void {
    if (!this.chart) return;
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const center = (range.from + range.to) / 2;
    const halfSpan = Math.max(8, ((range.to - range.from) / 2) * factor);
    ts.setVisibleLogicalRange({
      from: center - halfSpan,
      to: center + halfSpan
    });
  }

  destroy(): void {
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.chart?.remove();
    this.chart = null;
    this.candleSeries = null;
    this.volumeSeries = null;
    this.markersPlugin = null;
    this.priceLines = [];
  }
}
