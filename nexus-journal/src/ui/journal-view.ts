import { ItemView, Notice, Platform, type WorkspaceLeaf, setIcon } from "obsidian";
import type { JournalService } from "../core/journal-service";
import {
  ACCOUNT_KIND_LABELS,
  type Candle,
  MARKET_META,
  SESSION_LABELS,
  TIMEFRAMES,
  type Timeframe,
  type TradeRecord,
  formatCurrencySigned,
  parseLocalDateTimeSec
} from "../models/journal";
import { KlineCanvasChart } from "./kline-chart";
import { TradeEditModal, TradingAccountModal, openLinkedJournalNote } from "./modals";

export const VIEW_TYPE_NEXUS_JOURNAL = "nexus-journal-view";

type JournalTab = "replay" | "accounts" | "calendar" | "analytics";

export class NexusJournalView extends ItemView {
  private activeTab: JournalTab = "replay";
  private selectedAccountId = "";
  private selectedTradeId: string | null = null;
  private mobileDetailOpen = false;
  private activeTimeframe: Timeframe = "15m";
  private searchQuery = "";
  private filterDate = "";
  private calendarMonth = new Date().toISOString().slice(0, 7);

  private chart: KlineCanvasChart | null = null;
  private loadedCandles: Candle[] = [];
  private loadedFromCache = false;
  private loadingKlines = false;
  private klineError = "";
  private replayActive = false;
  private replayIdx = 0;
  private replayTimer: number | null = null;

  private unsub: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: JournalService
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_JOURNAL;
  }

  getDisplayText(): string {
    return "Nexus 交易复盘";
  }

  getIcon(): string {
    return "candlestick-chart";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("nj-root");
    if (Platform.isMobile) this.contentEl.addClass("is-mobile");
    this.unsub = this.service.onChange(() => this.render());
    this.render();
  }

  async onClose(): Promise<void> {
    this.stopReplayTimer();
    this.chart?.destroy();
    this.chart = null;
    this.unsub?.();
    this.unsub = null;
  }

  openAddTrade(): void {
    new TradeEditModal(
      this.app,
      this.service,
      undefined,
      this.selectedAccountId || undefined,
      (saved) => {
        this.selectedTradeId = saved.id;
        this.mobileDetailOpen = true;
        this.activeTimeframe = saved.defaultTimeframe;
        this.activeTab = "replay";
        this.loadedCandles = [];
        this.klineError = "";
        this.render();
        void this.loadKlinesForSelected(false);
      }
    ).open();
  }

  private stopReplayTimer(): void {
    if (this.replayTimer !== null) {
      window.clearInterval(this.replayTimer);
      this.replayTimer = null;
    }
  }

  render(): void {
    this.stopReplayTimer();
    this.chart?.destroy();
    this.chart = null;

    const root = this.contentEl;
    root.empty();

    const scroll = root.createDiv({ cls: "nj-scroll" });
    const container = scroll.createDiv({ cls: "nj-container" });

    this.renderHeader(container);
    this.renderTabs(container);

    const body = container.createDiv({ cls: "nj-body" });
    if (this.activeTab === "replay") {
      this.renderReplayWorkspace(body);
    } else if (this.activeTab === "accounts") {
      this.renderAccountsTab(body);
    } else if (this.activeTab === "calendar") {
      this.renderCalendarTab(body);
    } else {
      this.renderAnalyticsTab(body);
    }
  }

  private renderHeader(parent: HTMLElement): void {
    const header = parent.createDiv({ cls: "nj-header" });
    const left = header.createDiv({ cls: "nj-title-row" });
    left.createEl("h1", { cls: "nj-title", text: "Nexus 交易复盘" });
    const st = this.service.getSyncStatus();
    left.createSpan({
      cls: `nj-sync-pill is-${st}`,
      text: st === "synced" ? "已同步" : st === "connecting" ? "同步中" : "本地"
    });

    const right = header.createDiv({ cls: "nj-header-right" });
    const accSel = right.createEl("select", { cls: "nj-filter-select" });
    accSel.createEl("option", { value: "", text: "全部交易账户" });
    for (const a of this.service.getAccounts()) {
      const opt = accSel.createEl("option", {
        value: a.id,
        text: `${a.name} (${MARKET_META[a.market].label})`
      });
      if (a.id === this.selectedAccountId) opt.selected = true;
    }
    accSel.addEventListener("change", () => {
      this.selectedAccountId = accSel.value;
      this.render();
    });

    const addAccBtn = right.createEl("button", { cls: "nj-btn", text: "+ 账户" });
    addAccBtn.type = "button";
    addAccBtn.addEventListener("click", () => new TradingAccountModal(this.app, this.service).open());

    const addTrdBtn = right.createEl("button", { cls: "nj-btn nj-btn-primary", text: "+ 记录交易" });
    addTrdBtn.type = "button";
    addTrdBtn.addEventListener("click", () => this.openAddTrade());
  }

  private renderTabs(parent: HTMLElement): void {
    const tabs = parent.createDiv({ cls: "nj-tabs" });
    for (const [id, label, icon] of [
      ["replay", "K 线复盘", "candlestick-chart"],
      ["accounts", "交易账户", "wallet"],
      ["calendar", "盈亏日历", "calendar"],
      ["analytics", "复盘统计", "bar-chart-3"]
    ] as const) {
      const btn = tabs.createEl("button", {
        cls: `nj-tab ${this.activeTab === id ? "is-active" : ""}`
      });
      btn.type = "button";
      const ic = btn.createSpan({ cls: "nj-tab-ic" });
      setIcon(ic, icon);
      btn.createSpan({ text: label });
      btn.addEventListener("click", () => {
        if (this.activeTab === id) return;
        this.activeTab = id;
        this.mobileDetailOpen = false;
        this.render();
      });
    }
  }

  // --- Tab 1: Split K-Line Replay Studio ---

  private renderReplayWorkspace(parent: HTMLElement): void {
    const trades = this.service.getTrades({
      accountId: this.selectedAccountId || undefined,
      date: this.filterDate || undefined,
      query: this.searchQuery
    });

    if (!this.selectedTradeId || !trades.some((t) => t.id === this.selectedTradeId)) {
      const first = trades[0] ?? null;
      if (first && first.id !== this.selectedTradeId) {
        this.selectedTradeId = first.id;
        this.activeTimeframe = first.defaultTimeframe;
        this.loadedCandles = [];
        this.klineError = "";
        this.replayActive = false;
      } else if (!first) {
        this.selectedTradeId = null;
        this.mobileDetailOpen = false;
      }
    }

    const isMobile = Platform.isMobile;
    const showList = !isMobile || !this.mobileDetailOpen;
    const showDetail = !isMobile || this.mobileDetailOpen;

    const split = parent.createDiv({
      cls: `nj-split ${isMobile ? (this.mobileDetailOpen ? "is-mobile-detail" : "is-mobile-list") : ""}`
    });

    // Left: Trade list panel
    if (showList) {
      const leftPane = split.createDiv({ cls: "nj-list-pane" });
      const searchRow = leftPane.createDiv({ cls: "nj-list-search-row" });
      const searchInp = searchRow.createEl("input", {
        cls: "nj-input",
        type: "search",
        attr: { placeholder: "搜索品种、策略、复盘..." }
      });
      searchInp.value = this.searchQuery;
      searchInp.addEventListener("input", () => {
        this.searchQuery = searchInp.value;
        this.render();
      });

      if (this.filterDate) {
        const clearDate = leftPane.createEl("button", {
          cls: "nj-date-chip",
          text: `筛选日期：${this.filterDate} ✕`
        });
        clearDate.type = "button";
        clearDate.addEventListener("click", () => {
          this.filterDate = "";
          this.render();
        });
      }

      const list = leftPane.createDiv({ cls: "nj-trade-list" });
      if (trades.length === 0) {
        const empty = list.createDiv({ cls: "nj-empty-card" });
        empty.createDiv({ cls: "nj-empty-title", text: "还没有交易记录" });
        empty.createDiv({
          cls: "nj-empty-sub",
          text: "先点右上角「+ 账户」创建交易账户，再「+ 记录交易」即可自动拉取并缓存 K 线复盘"
        });
      } else {
        for (const trd of trades) {
          const acc = this.service.getAccountById(trd.accountId);
          const cur = acc?.currency ?? "USD";
          const row = list.createDiv({
            cls: `nj-trade-item ${!isMobile && trd.id === this.selectedTradeId ? "is-selected" : ""}`
          });
          row.addEventListener("click", () => {
            const changed = this.selectedTradeId !== trd.id;
            this.selectedTradeId = trd.id;
            if (isMobile) this.mobileDetailOpen = true;
            if (changed) {
              this.activeTimeframe = trd.defaultTimeframe;
              this.loadedCandles = [];
              this.klineError = "";
              this.replayActive = false;
            }
            this.render();
            if (changed || this.loadedCandles.length === 0) {
              void this.loadKlinesForSelected(false);
            }
          });

          const top = row.createDiv({ cls: "nj-ti-top" });
          const symWrap = top.createDiv({ cls: "nj-ti-sym-wrap" });
          symWrap.createSpan({ cls: "nj-ti-sym", text: trd.symbol });
          symWrap.createSpan({
            cls: `nj-dir-badge is-${trd.direction}`,
            text: trd.direction === "long" ? "多" : "空"
          });
          symWrap.createSpan({
            cls: "nj-mkt-badge",
            text: MARKET_META[trd.market].label
          });

          top.createSpan({
            cls: `nj-ti-pnl ${trd.pnl >= 0 ? "is-win" : "is-loss"}`,
            text: trd.status === "open" ? "持仓中" : formatCurrencySigned(trd.pnl, cur)
          });

          const sub = row.createDiv({ cls: "nj-ti-sub" });
          sub.createSpan({ text: trd.entryTime.replace("T", " ") });
          if (trd.rMultiple !== undefined) {
            sub.createSpan({
              cls: trd.rMultiple >= 0 ? "is-win" : "is-loss",
              text: `${trd.rMultiple >= 0 ? "+" : ""}${trd.rMultiple}R`
            });
          }
          if (trd.setups.length > 0) {
            const tags = row.createDiv({ cls: "nj-ti-tags" });
            for (const s of trd.setups.slice(0, 3)) {
              tags.createSpan({ cls: "nj-mini-tag", text: s });
            }
          }
        }
      }
    }

    // Right: K-Line Replay Studio + Review Panel
    if (showDetail) {
      const rightPane = split.createDiv({ cls: "nj-detail-pane" });
      if (isMobile) {
        const backBar = rightPane.createDiv({ cls: "nj-mobile-back-bar" });
        const backBtn = backBar.createEl("button", { cls: "nj-btn nj-btn-sm", text: "← 返回交易列表" });
        backBtn.type = "button";
        backBtn.addEventListener("click", () => {
          this.mobileDetailOpen = false;
          this.stopReplayTimer();
          this.render();
        });
      }

      const selected = this.selectedTradeId ? this.service.getTradeById(this.selectedTradeId) : undefined;
      if (!selected) {
        const empty = rightPane.createDiv({ cls: "nj-empty-card" });
        empty.createDiv({ cls: "nj-empty-title", text: "选择一笔交易开始 K 线复盘" });
        empty.createDiv({
          cls: "nj-empty-sub",
          text: "自动拉取进场前 100 根 + 进场后 K 线并本地永久缓存，支持 CME / 美股 / 加密全周期切换与逐根回放"
        });
        return;
      }

      this.renderTradeDetailAndChart(rightPane, selected);

      // Auto-load cached or fetch K-lines if not loaded yet
      if (this.loadedCandles.length === 0 && !this.loadingKlines && !this.klineError) {
        void this.loadKlinesForSelected(false);
      }
    }
  }

  private renderTradeDetailAndChart(parent: HTMLElement, trade: TradeRecord): void {
    const acc = this.service.getAccountById(trade.accountId);
    const cur = acc?.currency ?? "USD";

    // Trade Header
    const head = parent.createDiv({ cls: "nj-detail-head" });
    const hLeft = head.createDiv({ cls: "nj-detail-title-wrap" });
    hLeft.createEl("h2", { cls: "nj-detail-sym", text: trade.symbol });
    hLeft.createSpan({
      cls: `nj-dir-badge is-${trade.direction}`,
      text: trade.direction === "long" ? "做多 LONG" : "做空 SHORT"
    });
    hLeft.createSpan({ cls: "nj-mkt-badge", text: MARKET_META[trade.market].label });
    if (acc) hLeft.createSpan({ cls: "nj-acc-pill", text: acc.name });

    const hRight = head.createDiv({ cls: "nj-detail-actions" });
    if (trade.linkedNotePath) {
      const nBtn = hRight.createEl("button", { cls: "nj-btn nj-btn-sm", text: "📄 打开笔记" });
      nBtn.type = "button";
      nBtn.addEventListener("click", () => openLinkedJournalNote(this.app, trade.linkedNotePath!));
    }
    const editBtn = hRight.createEl("button", { cls: "nj-btn nj-btn-sm", text: "编辑交易" });
    editBtn.type = "button";
    editBtn.addEventListener("click", () => {
      new TradeEditModal(this.app, this.service, trade, undefined, () => {
        this.render();
      }).open();
    });

    // Quick Execution Summary Strip
    const strip = parent.createDiv({ cls: "nj-exec-strip" });
    const addMetric = (lbl: string, val: string, cls = "") => {
      const box = strip.createDiv({ cls: "nj-exec-box" });
      box.createDiv({ cls: "nj-exec-lbl", text: lbl });
      box.createDiv({ cls: `nj-exec-val ${cls}`, text: val });
    };
    addMetric(
      "净盈亏 PnL",
      trade.status === "open" ? "持仓中" : formatCurrencySigned(trade.pnl, cur),
      trade.pnl >= 0 ? "is-win" : "is-loss"
    );
    addMetric(
      "R 倍数",
      trade.rMultiple !== undefined ? `${trade.rMultiple >= 0 ? "+" : ""}${trade.rMultiple}R` : "—",
      (trade.rMultiple ?? 0) >= 0 ? "is-win" : "is-loss"
    );
    addMetric("进场价", String(trade.entryPrice));
    addMetric("出场价", trade.exitPrice !== undefined ? String(trade.exitPrice) : "—");
    addMetric("止损 / 止盈", `${trade.stopLoss ?? "—"} / ${trade.takeProfit ?? "—"}`);
    addMetric("时段", SESSION_LABELS[trade.session]);

    // K-Line Toolbar: Timeframes + Cache Pill + Zoom + Replay
    const chartCard = parent.createDiv({ cls: "nj-chart-card" });
    const toolbar = chartCard.createDiv({ cls: "nj-chart-toolbar" });

    const tfGroup = toolbar.createDiv({ cls: "nj-tf-group" });
    for (const tf of TIMEFRAMES) {
      const btn = tfGroup.createEl("button", {
        cls: `nj-tf-btn ${this.activeTimeframe === tf ? "is-active" : ""}`,
        text: tf
      });
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (this.activeTimeframe === tf) return;
        this.activeTimeframe = tf;
        this.loadedCandles = [];
        this.klineError = "";
        this.replayActive = false;
        this.render();
        void this.loadKlinesForSelected(false);
      });
    }

    const toolsRight = toolbar.createDiv({ cls: "nj-chart-tools" });
    if (this.loadingKlines) {
      toolsRight.createSpan({ cls: "nj-cache-pill is-loading", text: "拉取 K 线中..." });
    } else if (this.loadedCandles.length > 0) {
      toolsRight.createSpan({
        cls: `nj-cache-pill ${this.loadedFromCache ? "is-cached" : "is-fresh"}`,
        text: this.loadedFromCache
          ? `本地已缓存 (${this.loadedCandles.length} 根)`
          : `已拉取并保存 (${this.loadedCandles.length} 根)`
      });
    }

    const fetchBtn = toolsRight.createEl("button", {
      cls: "nj-btn nj-btn-sm",
      text: this.loadedCandles.length > 0 ? "刷新 K 线" : "获取 K 线"
    });
    fetchBtn.type = "button";
    fetchBtn.addEventListener("click", () => void this.loadKlinesForSelected(true));

    if (this.loadedCandles.length > 0) {
      const zIn = toolsRight.createEl("button", { cls: "nj-btn nj-btn-sm", text: "+" });
      zIn.type = "button";
      zIn.addEventListener("click", () => this.chart?.zoom(0.75));

      const zOut = toolsRight.createEl("button", { cls: "nj-btn nj-btn-sm", text: "−" });
      zOut.type = "button";
      zOut.addEventListener("click", () => this.chart?.zoom(1.33));

      const repBtn = toolsRight.createEl("button", {
        cls: `nj-btn nj-btn-sm ${this.replayActive ? "nj-btn-primary" : ""}`,
        text: this.replayActive ? "退出回放" : "逐根回放"
      });
      repBtn.type = "button";
      repBtn.addEventListener("click", () => {
        this.replayActive = !this.replayActive;
        if (this.replayActive) {
          const entrySec = parseLocalDateTimeSec(trade.entryTime);
          const idx = this.loadedCandles.findIndex((c) => c.t >= entrySec);
          this.replayIdx = idx > 5 ? idx : Math.min(this.loadedCandles.length - 1, 99);
        }
        this.render();
      });
    }

    // Replay transport bar when active
    if (this.replayActive && this.loadedCandles.length > 0) {
      const repBar = chartCard.createDiv({ cls: "nj-replay-bar" });
      repBar.createSpan({
        cls: "nj-replay-info",
        text: `回放进度：第 ${this.replayIdx + 1} / ${this.loadedCandles.length} 根 K 线`
      });
      const btns = repBar.createDiv({ cls: "nj-replay-btns" });
      const prev = btns.createEl("button", { cls: "nj-btn nj-btn-sm", text: "◀ 上一根" });
      prev.type = "button";
      prev.addEventListener("click", () => {
        this.stopReplayTimer();
        this.replayIdx = Math.max(10, this.replayIdx - 1);
        this.chart?.setReplayIndex(this.replayIdx);
        repBar.querySelector(".nj-replay-info")!.textContent = `回放进度：第 ${this.replayIdx + 1} / ${this.loadedCandles.length} 根 K 线`;
      });

      const play = btns.createEl("button", { cls: "nj-btn nj-btn-sm nj-btn-primary", text: "▶ 自动播放" });
      play.type = "button";
      play.addEventListener("click", () => {
        if (this.replayTimer !== null) {
          this.stopReplayTimer();
          play.textContent = "▶ 自动播放";
          return;
        }
        play.textContent = "⏸ 暂停";
        this.replayTimer = window.setInterval(() => {
          if (this.replayIdx >= this.loadedCandles.length - 1) {
            this.stopReplayTimer();
            play.textContent = "▶ 自动播放";
            return;
          }
          this.replayIdx += 1;
          this.chart?.setReplayIndex(this.replayIdx);
          const infoEl = repBar.querySelector(".nj-replay-info");
          if (infoEl) infoEl.textContent = `回放进度：第 ${this.replayIdx + 1} / ${this.loadedCandles.length} 根 K 线`;
        }, 450);
      });

      const next = btns.createEl("button", { cls: "nj-btn nj-btn-sm", text: "下一根 ▶" });
      next.type = "button";
      next.addEventListener("click", () => {
        this.stopReplayTimer();
        this.replayIdx = Math.min(this.loadedCandles.length - 1, this.replayIdx + 1);
        this.chart?.setReplayIndex(this.replayIdx);
        repBar.querySelector(".nj-replay-info")!.textContent = `回放进度：第 ${this.replayIdx + 1} / ${this.loadedCandles.length} 根 K 线`;
      });
    }

    if (this.klineError) {
      chartCard.createDiv({ cls: "nj-warn-box", text: this.klineError });
    }

    // Canvas Chart container
    const canvasHost = chartCard.createDiv({ cls: "nj-chart-host" });
    this.chart = new KlineCanvasChart(canvasHost, {
      candles: this.loadedCandles,
      trade,
      replayIndex: this.replayActive ? this.replayIdx : null
    });

    // Review Notes Panel
    const reviewCard = parent.createDiv({ cls: "nj-review-card" });
    if (trade.setups.length > 0 || trade.emotions.length > 0) {
      const tagRow = reviewCard.createDiv({ cls: "nj-review-tags" });
      for (const s of trade.setups) tagRow.createSpan({ cls: "nj-setup-pill", text: `🎯 ${s}` });
      for (const e of trade.emotions) tagRow.createSpan({ cls: "nj-emo-pill", text: `🧠 ${e}` });
    }

    const rGrid = reviewCard.createDiv({ cls: "nj-review-grid" });
    const b1 = rGrid.createDiv({ cls: "nj-review-box" });
    b1.createDiv({ cls: "nj-review-lbl", text: "进场逻辑 / 结构分析" });
    b1.createDiv({ cls: "nj-review-txt", text: trade.entryReason || "暂无记录，点击右上角「编辑交易」补充" });

    const b2 = rGrid.createDiv({ cls: "nj-review-box" });
    b2.createDiv({ cls: "nj-review-lbl", text: "出场复盘 & 经验教训" });
    b2.createDiv({ cls: "nj-review-txt", text: trade.lessons || trade.exitReview || "暂无记录" });
  }

  private async loadKlinesForSelected(forceRefresh: boolean): Promise<void> {
    const trade = this.selectedTradeId ? this.service.getTradeById(this.selectedTradeId) : undefined;
    if (!trade) return;
    const targetId = trade.id;
    const targetTf = this.activeTimeframe;

    this.loadingKlines = true;
    this.klineError = "";
    this.render();

    try {
      const res = await this.service.getOrFetchKlines(trade, targetTf, forceRefresh);
      if (this.selectedTradeId !== targetId || this.activeTimeframe !== targetTf) return;
      this.loadedCandles = res.candles;
      this.loadedFromCache = res.fromCache;
      this.loadingKlines = false;
      this.render();
    } catch (err) {
      if (this.selectedTradeId !== targetId || this.activeTimeframe !== targetTf) return;
      this.loadingKlines = false;
      this.klineError = err instanceof Error ? err.message : "拉取 K 线失败，请检查网络或品种代码";
      this.render();
    }
  }

  // --- Tab 2: Accounts ---

  private renderAccountsTab(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: "nj-section-bar" });
    bar.createDiv({ cls: "nj-section-title", text: "我的交易账户" });
    const addBtn = bar.createEl("button", { cls: "nj-btn nj-btn-primary", text: "+ 添加交易账户" });
    addBtn.type = "button";
    addBtn.addEventListener("click", () => new TradingAccountModal(this.app, this.service).open());

    const accounts = this.service.getAccounts();
    if (accounts.length === 0) {
      const empty = parent.createDiv({ cls: "nj-empty-card" });
      empty.createDiv({ cls: "nj-empty-title", text: "还没有添加交易账户" });
      empty.createDiv({
        cls: "nj-empty-sub",
        text: "支持手动添加 CME 期货考核/实盘、美股券商、加密货币合约等任意账户"
      });
      return;
    }

    const grid = parent.createDiv({ cls: "nj-acc-grid" });
    for (const acc of accounts) {
      const eq = this.service.getAccountEquity(acc.id);
      const card = grid.createDiv({ cls: "nj-acc-card" });
      card.style.borderLeft = `4px solid ${acc.color}`;
      card.addEventListener("click", () => new TradingAccountModal(this.app, this.service, acc).open());

      const top = card.createDiv({ cls: "nj-acc-top" });
      top.createDiv({ cls: "nj-acc-name", text: acc.name });
      top.createSpan({
        cls: "nj-mkt-badge",
        text: `${MARKET_META[acc.market].label} · ${ACCOUNT_KIND_LABELS[acc.kind]}`
      });

      card.createDiv({
        cls: "nj-acc-eq",
        text: formatCurrencySigned(eq.equity, acc.currency, false)
      });

      const sub = card.createDiv({ cls: "nj-acc-sub" });
      sub.createSpan({
        cls: eq.netPnl >= 0 ? "is-win" : "is-loss",
        text: `净盈亏 ${formatCurrencySigned(eq.netPnl, acc.currency)} (${eq.returnPct >= 0 ? "+" : ""}${eq.returnPct}%)`
      });
      sub.createSpan({ text: `${eq.count} 笔交易` });

      if (acc.note) {
        card.createDiv({ cls: "nj-acc-note", text: acc.note });
      }
    }
  }

  // --- Tab 3: PnL Calendar ---

  private renderCalendarTab(parent: HTMLElement): void {
    const stats = this.service.computeStats(this.selectedAccountId || undefined);
    const [yStr, mStr] = this.calendarMonth.split("-");
    const year = Number(yStr) || new Date().getFullYear();
    const month = Number(mStr) || new Date().getMonth() + 1;

    const head = parent.createDiv({ cls: "nj-section-bar" });
    head.createDiv({ cls: "nj-section-title", text: `${year}年${month}月 盈亏日历` });
    const nav = head.createDiv({ cls: "nj-cal-nav" });
    const prev = nav.createEl("button", { cls: "nj-btn nj-btn-sm", text: "‹ 上月" });
    prev.type = "button";
    prev.addEventListener("click", () => {
      const d = new Date(year, month - 2, 1);
      this.calendarMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      this.render();
    });
    const next = nav.createEl("button", { cls: "nj-btn nj-btn-sm", text: "下月 ›" });
    next.type = "button";
    next.addEventListener("click", () => {
      const d = new Date(year, month, 1);
      this.calendarMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      this.render();
    });

    const cal = parent.createDiv({ cls: "nj-cal-grid" });
    for (const wd of ["日", "一", "二", "三", "四", "五", "六"]) {
      cal.createDiv({ cls: "nj-cal-wd", text: wd });
    }

    const firstDow = new Date(year, month - 1, 1).getDay();
    const daysInMonth = new Date(year, month, 0).getDate();
    for (let i = 0; i < firstDow; i++) {
      cal.createDiv({ cls: "nj-cal-cell is-empty" });
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dk = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const info = stats.dailyPnl.get(dk);
      const cls = info
        ? info.pnl > 0
          ? "is-win"
          : info.pnl < 0
            ? "is-loss"
            : "is-flat"
        : "";
      const cell = cal.createDiv({ cls: `nj-cal-cell ${cls}` });
      cell.createDiv({ cls: "nj-cal-day", text: String(d) });
      if (info) {
        cell.createDiv({
          cls: "nj-cal-pnl",
          text: formatCurrencySigned(info.pnl, "USD")
        });
        cell.createDiv({ cls: "nj-cal-cnt", text: `${info.count} 笔` });
        cell.addEventListener("click", () => {
          this.filterDate = dk;
          this.activeTab = "replay";
          this.render();
        });
      }
    }
  }

  // --- Tab 4: Pro Analytics ---

  private renderAnalyticsTab(parent: HTMLElement): void {
    const st = this.service.computeStats(this.selectedAccountId || undefined);

    const kpis = parent.createDiv({ cls: "nj-kpi-grid" });
    const addKpi = (lbl: string, val: string, sub: string, cls = "") => {
      const c = kpis.createDiv({ cls: "nj-kpi-card" });
      c.createDiv({ cls: "nj-kpi-lbl", text: lbl });
      c.createDiv({ cls: `nj-kpi-val ${cls}`, text: val });
      c.createDiv({ cls: "nj-kpi-sub", text: sub });
    };

    addKpi(
      "累计净盈亏",
      formatCurrencySigned(st.netPnl, "USD"),
      `已平仓 ${st.closedTrades} 笔 · 胜 ${st.wins} / 负 ${st.losses}`,
      st.netPnl >= 0 ? "is-win" : "is-loss"
    );
    addKpi("胜率 Win Rate", `${st.winRate}%`, `最长连胜 ${st.bestStreak} · 最长连亏 ${st.worstStreak}`);
    addKpi(
      "盈亏比 Profit Factor",
      st.profitFactor >= 99 ? "∞" : String(st.profitFactor),
      `均盈 ${formatCurrencySigned(st.avgWin, "USD")} · 均亏 -${formatCurrencySigned(st.avgLoss, "USD", false)}`
    );
    addKpi(
      "平均 R 倍数",
      `${st.avgR >= 0 ? "+" : ""}${st.avgR}R`,
      `最大回撤 ${formatCurrencySigned(-st.maxDrawdown, "USD")}`
    );

    // Equity Curve SVG
    const eqCard = parent.createDiv({ cls: "nj-panel-card" });
    eqCard.createDiv({ cls: "nj-panel-title", text: "资金曲线 Equity Curve" });
    if (st.equityCurve.length < 2) {
      eqCard.createDiv({ cls: "nj-empty-sub", text: "完成至少 2 笔已平仓交易后展示资金曲线" });
    } else {
      this.renderEquityCurveSvg(eqCard, st.equityCurve);
    }

    // Breakdown tables: By Setup, By Symbol, By Session
    const bGrid = parent.createDiv({ cls: "nj-breakdown-grid" });
    this.renderBreakdownCard(
      bGrid,
      "按策略模型 (Setup) 表现",
      st.bySetup.map((x) => ({ name: x.name, count: x.count, winRate: x.winRate, pnl: x.pnl }))
    );
    this.renderBreakdownCard(
      bGrid,
      "按品种表现",
      st.bySymbol.map((x) => ({ name: x.symbol, count: x.count, winRate: x.winRate, pnl: x.pnl }))
    );
    this.renderBreakdownCard(
      bGrid,
      "按交易时段表现",
      st.bySession.map((x) => ({ name: x.label, count: x.count, winRate: x.winRate, pnl: x.pnl }))
    );
  }

  private renderBreakdownCard(
    parent: HTMLElement,
    title: string,
    rows: Array<{ name: string; count: number; winRate: number; pnl: number }>
  ): void {
    const card = parent.createDiv({ cls: "nj-panel-card" });
    card.createDiv({ cls: "nj-panel-title", text: title });
    if (rows.length === 0) {
      card.createDiv({ cls: "nj-empty-sub", text: "暂无统计数据" });
      return;
    }
    const list = card.createDiv({ cls: "nj-bd-list" });
    for (const r of rows) {
      const row = list.createDiv({ cls: "nj-bd-row" });
      row.createSpan({ cls: "nj-bd-name", text: r.name });
      row.createSpan({ cls: "nj-bd-meta", text: `${r.count}笔 · ${r.winRate}%` });
      row.createSpan({
        cls: `nj-bd-pnl ${r.pnl >= 0 ? "is-win" : "is-loss"}`,
        text: formatCurrencySigned(r.pnl, "USD")
      });
    }
  }

  private renderEquityCurveSvg(
    parent: HTMLElement,
    points: Array<{ date: string; equity: number }>
  ): void {
    const NS = "http://www.w3.org/2000/svg";
    const W = 680;
    const H = 170;
    const padX = 24;
    const padY = 18;
    const plotW = W - padX * 2;
    const plotH = H - padY * 2;
    const vals = points.map((p) => p.equity);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;

    const coords = points.map((p, i) => ({
      x: padX + (i / Math.max(1, points.length - 1)) * plotW,
      y: padY + plotH - ((p.equity - minV) / span) * plotH,
      p
    }));

    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.classList.add("nj-eq-svg");

    const isUp = vals[vals.length - 1]! >= vals[0]!;
    const stroke = isUp ? "#10b981" : "#f43f5e";
    const fill = isUp ? "rgba(16, 185, 129, 0.14)" : "rgba(244, 63, 94, 0.14)";

    const areaD =
      `M ${coords[0]!.x} ${padY + plotH} ` +
      coords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ") +
      ` L ${coords[coords.length - 1]!.x} ${padY + plotH} Z`;
    const area = document.createElementNS(NS, "path");
    area.setAttribute("d", areaD);
    area.setAttribute("fill", fill);
    svg.appendChild(area);

    const lineD = coords
      .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(" ");
    const line = document.createElementNS(NS, "path");
    line.setAttribute("d", lineD);
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", stroke);
    line.setAttribute("stroke-width", "2.4");
    svg.appendChild(line);

    parent.appendChild(svg);
  }
}
