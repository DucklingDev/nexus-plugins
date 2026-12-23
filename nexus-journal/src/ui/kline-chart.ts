import {
  type Candle,
  type TradeRecord,
  parseLocalDateTimeSec
} from "../models/journal";

export interface KlineChartOptions {
  candles: Candle[];
  trade: TradeRecord;
  replayIndex?: number | null; // if set, only render candles[0..replayIndex]
}

function formatPrice(p: number): string {
  if (Math.abs(p) >= 1000) return p.toFixed(2);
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

export class KlineCanvasChart {
  private canvas: HTMLCanvasElement;
  private ohlcBar: HTMLElement;
  private candles: Candle[] = [];
  private trade: TradeRecord;
  private replayIndex: number | null = null;

  private viewStart = 0;
  private viewCount = 120;
  private hoverIdx: number | null = null;
  private dragging = false;
  private dragStartX = 0;
  private dragStartView = 0;
  private resizeObs: ResizeObserver | null = null;

  constructor(private readonly container: HTMLElement, opts: KlineChartOptions) {
    this.trade = opts.trade;
    this.candles = opts.candles;
    this.replayIndex = opts.replayIndex ?? null;

    this.ohlcBar = container.createDiv({ cls: "nj-ohlc-bar" });
    const stage = container.createDiv({ cls: "nj-canvas-stage" });
    this.canvas = stage.createEl("canvas", { cls: "nj-kline-canvas" });

    this.resetViewport();
    this.bindInteractions();

    this.resizeObs = new ResizeObserver(() => this.draw());
    this.resizeObs.observe(stage);
    window.requestAnimationFrame(() => this.draw());
  }

  destroy(): void {
    this.resizeObs?.disconnect();
    this.resizeObs = null;
  }

  updateData(candles: Candle[], trade: TradeRecord, replayIndex: number | null = null): void {
    this.candles = candles;
    this.trade = trade;
    this.replayIndex = replayIndex;
    this.resetViewport();
    this.draw();
  }

  setReplayIndex(idx: number | null): void {
    this.replayIndex = idx;
    const total = this.getActiveCandles().length;
    if (this.viewStart + this.viewCount < total) {
      this.viewStart = Math.max(0, total - this.viewCount);
    }
    this.draw();
  }

  zoom(factor: number): void {
    const total = this.getActiveCandles().length;
    if (total === 0) return;
    const center = this.viewStart + this.viewCount / 2;
    const nextCount = Math.max(20, Math.min(Math.max(total, 30), Math.round(this.viewCount * factor)));
    this.viewCount = nextCount;
    this.viewStart = Math.max(0, Math.min(Math.max(0, total - nextCount), Math.round(center - nextCount / 2)));
    this.draw();
  }

  resetViewport(): void {
    const total = this.getActiveCandles().length;
    this.viewCount = Math.min(Math.max(total, 24), 140);
    this.viewStart = Math.max(0, total - this.viewCount);
  }

  private getActiveCandles(): Candle[] {
    if (this.replayIndex === null) return this.candles;
    return this.candles.slice(0, Math.max(1, Math.min(this.candles.length, this.replayIndex + 1)));
  }

  private bindInteractions(): void {
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.zoom(e.deltaY > 0 ? 1.18 : 0.84);
      },
      { passive: false }
    );

    this.canvas.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      this.dragStartX = e.clientX;
      this.dragStartView = this.viewStart;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener("pointermove", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const plotW = Math.max(1, rect.width - 74);

      if (this.dragging) {
        const dx = e.clientX - this.dragStartX;
        const barsDelta = Math.round((-dx / plotW) * this.viewCount);
        const total = this.getActiveCandles().length;
        this.viewStart = Math.max(
          0,
          Math.min(Math.max(0, total - this.viewCount), this.dragStartView + barsDelta)
        );
        this.draw();
        return;
      }

      const active = this.getActiveCandles();
      const vis = active.slice(this.viewStart, this.viewStart + this.viewCount);
      if (vis.length === 0) return;
      const relIdx = Math.floor((x / plotW) * vis.length);
      if (relIdx >= 0 && relIdx < vis.length) {
        this.hoverIdx = this.viewStart + relIdx;
      } else {
        this.hoverIdx = null;
      }
      this.draw();
    });

    const endDrag = () => {
      this.dragging = false;
    };
    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);
    this.canvas.addEventListener("pointerleave", () => {
      this.dragging = false;
      this.hoverIdx = null;
      this.draw();
    });
  }

  draw(): void {
    const stage = this.canvas.parentElement;
    if (!stage) return;
    const cssW = Math.max(280, stage.clientWidth);
    const cssH = Math.max(260, stage.clientHeight || 360);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (this.canvas.width !== Math.floor(cssW * dpr) || this.canvas.height !== Math.floor(cssH * dpr)) {
      this.canvas.width = Math.floor(cssW * dpr);
      this.canvas.height = Math.floor(cssH * dpr);
    }

    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const active = this.getActiveCandles();
    if (active.length === 0) {
      ctx.fillStyle = "#888";
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("暂无 K 线数据，点击上方「获取 K 线」拉取并本地缓存", cssW / 2, cssH / 2);
      return;
    }

    const start = Math.max(0, Math.min(this.viewStart, Math.max(0, active.length - 1)));
    const vis = active.slice(start, start + this.viewCount);
    if (vis.length === 0) return;

    const padLeft = 10;
    const padRight = 70;
    const padTop = 18;
    const padBottom = 26;
    const plotW = cssW - padLeft - padRight;
    const plotH = cssH - padTop - padBottom;

    // Price range (include trade Entry/Exit/SL/TP if within reasonable range)
    let minP = Infinity;
    let maxP = -Infinity;
    let maxV = 1;
    for (const c of vis) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
      if (c.v > maxV) maxV = c.v;
    }

    const considerLevel = (lvl?: number) => {
      if (lvl === undefined || !Number.isFinite(lvl) || lvl <= 0) return;
      // Only expand range if level is within 25% of candle range so outliers don't flatten candles
      const mid = (minP + maxP) / 2;
      if (Math.abs(lvl - mid) <= mid * 0.25) {
        if (lvl < minP) minP = lvl;
        if (lvl > maxP) maxP = lvl;
      }
    };
    considerLevel(this.trade.entryPrice);
    considerLevel(this.trade.exitPrice);
    considerLevel(this.trade.stopLoss);
    considerLevel(this.trade.takeProfit);

    const span = maxP - minP || Math.max(1, maxP * 0.01);
    minP -= span * 0.08;
    maxP += span * 0.08;

    const priceToY = (p: number) => padTop + ((maxP - p) / (maxP - minP)) * plotH;
    const stepX = plotW / vis.length;
    const idxToX = (relIdx: number) => padLeft + (relIdx + 0.5) * stepX;

    const styles = getComputedStyle(this.container);
    const mutedColor = styles.getPropertyValue("--text-muted").trim() || "#888";
    const gridColor = "rgba(128, 128, 128, 0.13)";

    // Horizontal grid & price axis
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.fillStyle = mutedColor;
    ctx.font = "11px monospace";
    ctx.textAlign = "left";
    const gridRows = 5;
    for (let i = 0; i <= gridRows; i++) {
      const y = padTop + (plotH / gridRows) * i;
      const priceVal = maxP - ((maxP - minP) / gridRows) * i;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.fillText(formatPrice(priceVal), padLeft + plotW + 6, y + 4);
    }

    // Find Entry & Exit candle indices inside visible window
    const entrySec = parseLocalDateTimeSec(this.trade.entryTime);
    const exitSec = this.trade.exitTime ? parseLocalDateTimeSec(this.trade.exitTime) : null;

    const findNearestIdx = (targetSec: number): number => {
      let best = -1;
      let bestDiff = Infinity;
      for (let i = 0; i < vis.length; i++) {
        const diff = Math.abs(vis[i]!.t - targetSec);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = i;
        }
      }
      // Only mark if within visible time range
      if (vis.length > 0 && (targetSec < vis[0]!.t - 86400 * 3 || targetSec > vis[vis.length - 1]!.t + 86400 * 3)) {
        return -1;
      }
      return best;
    };

    const entryVisIdx = findNearestIdx(entrySec);
    const exitVisIdx = exitSec ? findNearestIdx(exitSec) : -1;

    // Trade hold zone shading
    if (entryVisIdx >= 0 && exitVisIdx >= entryVisIdx) {
      const x1 = idxToX(entryVisIdx);
      const x2 = idxToX(exitVisIdx);
      ctx.fillStyle =
        this.trade.pnl >= 0 ? "rgba(16, 185, 129, 0.07)" : "rgba(244, 63, 94, 0.07)";
      ctx.fillRect(x1, padTop, Math.max(stepX, x2 - x1), plotH);
    }

    // Volume histogram at bottom 15%
    const volMaxH = plotH * 0.16;
    const barW = Math.max(1.5, Math.min(12, stepX * 0.66));
    for (let i = 0; i < vis.length; i++) {
      const c = vis[i]!;
      const x = idxToX(i);
      const bull = c.c >= c.o;
      const vh = (c.v / maxV) * volMaxH;
      ctx.fillStyle = bull ? "rgba(16, 185, 129, 0.18)" : "rgba(244, 63, 94, 0.18)";
      ctx.fillRect(x - barW / 2, padTop + plotH - vh, barW, vh);
    }

    // Candlesticks
    for (let i = 0; i < vis.length; i++) {
      const c = vis[i]!;
      const x = idxToX(i);
      const bull = c.c >= c.o;
      const color = bull ? "#10b981" : "#f43f5e";
      const yH = priceToY(c.h);
      const yL = priceToY(c.l);
      const yO = priceToY(c.o);
      const yC = priceToY(c.c);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, yH);
      ctx.lineTo(x, yL);
      ctx.stroke();

      ctx.fillStyle = color;
      const top = Math.min(yO, yC);
      const h = Math.max(1.5, Math.abs(yC - yO));
      ctx.fillRect(x - barW / 2, top, barW, h);
    }

    // Horizontal Trade Level Lines (Entry, Exit, SL, TP)
    const drawLevelLine = (price: number | undefined, color: string, label: string, dashed = true) => {
      if (price === undefined || !Number.isFinite(price)) return;
      const y = priceToY(price);
      if (y < padTop - 4 || y > padTop + plotH + 4) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Price tag on right axis
      ctx.fillStyle = color;
      ctx.fillRect(padLeft + plotW + 2, y - 8, 66, 16);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 10px monospace";
      ctx.textAlign = "left";
      ctx.fillText(label, padLeft + plotW + 5, y + 3.5);
      ctx.restore();
    };

    drawLevelLine(this.trade.stopLoss, "#ef4444", `SL ${formatPrice(this.trade.stopLoss ?? 0)}`, true);
    drawLevelLine(this.trade.takeProfit, "#10b981", `TP ${formatPrice(this.trade.takeProfit ?? 0)}`, true);
    drawLevelLine(this.trade.entryPrice, "#3b82f6", `IN ${formatPrice(this.trade.entryPrice)}`, false);
    if (this.trade.exitPrice !== undefined) {
      drawLevelLine(this.trade.exitPrice, "#f59e0b", `OUT ${formatPrice(this.trade.exitPrice)}`, true);
    }

    // Entry & Exit vertical markers + arrow badges
    if (entryVisIdx >= 0) {
      const x = idxToX(entryVisIdx);
      const y = priceToY(this.trade.entryPrice);
      ctx.save();
      ctx.strokeStyle = "rgba(59, 130, 246, 0.55)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = "#3b82f6";
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = "bold 10px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(this.trade.direction === "long" ? "▲ 进场" : "▼ 进场", x, padTop + 12);
      ctx.restore();
    }

    if (exitVisIdx >= 0 && this.trade.exitPrice !== undefined) {
      const x = idxToX(exitVisIdx);
      const y = priceToY(this.trade.exitPrice);
      ctx.save();
      ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = "#f59e0b";
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f59e0b";
      ctx.font = "bold 10px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("● 出场", x, padTop + plotH - 6);
      ctx.restore();
    }

    // Time axis labels
    ctx.fillStyle = mutedColor;
    ctx.font = "10px monospace";
    ctx.textAlign = "center";
    const labelCount = Math.min(6, vis.length);
    for (let i = 0; i < labelCount; i++) {
      const idx = Math.floor((i / Math.max(1, labelCount - 1)) * (vis.length - 1));
      const c = vis[idx];
      if (!c) continue;
      ctx.fillText(formatTs(c.t), idxToX(idx), cssH - 8);
    }

    // Hover crosshair & OHLC bar
    const inspectIdx = this.hoverIdx !== null ? this.hoverIdx : active.length - 1;
    const inspectCandle = active[inspectIdx] ?? vis[vis.length - 1]!;
    if (this.hoverIdx !== null) {
      const rel = this.hoverIdx - start;
      if (rel >= 0 && rel < vis.length) {
        const hx = idxToX(rel);
        const hy = priceToY(inspectCandle.c);
        ctx.save();
        ctx.strokeStyle = "rgba(148, 163, 184, 0.5)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, padTop);
        ctx.lineTo(hx, padTop + plotH);
        ctx.moveTo(padLeft, hy);
        ctx.lineTo(padLeft + plotW, hy);
        ctx.stroke();
        ctx.restore();
      }
    }

    const chgPct = inspectCandle.o > 0 ? ((inspectCandle.c - inspectCandle.o) / inspectCandle.o) * 100 : 0;
    const isUp = inspectCandle.c >= inspectCandle.o;
    this.ohlcBar.innerHTML =
      `<span class="nj-ohlc-time">${formatTs(inspectCandle.t)}</span>` +
      `<span>O <b>${formatPrice(inspectCandle.o)}</b></span>` +
      `<span>H <b>${formatPrice(inspectCandle.h)}</b></span>` +
      `<span>L <b>${formatPrice(inspectCandle.l)}</b></span>` +
      `<span class="${isUp ? "is-win" : "is-loss"}">C <b>${formatPrice(inspectCandle.c)}</b> (${chgPct >= 0 ? "+" : ""}${chgPct.toFixed(2)}%)</span>`;
  }
}
