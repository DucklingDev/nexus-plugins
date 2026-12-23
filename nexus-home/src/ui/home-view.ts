import { ItemView, Notice, Platform, TFile, type WorkspaceLeaf, setIcon } from "obsidian";
import type { DashboardService } from "../core/dashboard-service";
import {
  type DashboardData,
  type HomeSettings,
  formatClockMs,
  formatDateHeader,
  formatMinutesLabel,
  formatRelativeMomentTime,
  greetingForHour
} from "../models/dashboard";

export const VIEW_TYPE_NEXUS_HOME = "nexus-home-view";

const COVER_PALETTES = [
  "linear-gradient(135deg, #4f46e5, #7c3aed)",
  "linear-gradient(135deg, #0284c7, #2563eb)",
  "linear-gradient(135deg, #059669, #0d9488)",
  "linear-gradient(135deg, #d97706, #ea580c)",
  "linear-gradient(135deg, #be185d, #db2777)"
];

function paletteFor(str: string): string {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return COVER_PALETTES[h % COVER_PALETTES.length]!;
}

function guessMime(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  return "image/jpeg";
}

export class NexusHomeView extends ItemView {
  private unsub: (() => void) | null = null;
  private liveClockTimer: number | null = null;
  private refreshDebounce: number | null = null;
  private latestData: DashboardData | null = null;
  private liveClockEls: HTMLElement[] = [];
  private readonly blobCache = new Map<string, string>();
  private readonly inflightBlobs = new Map<string, Promise<string | null>>();

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: DashboardService,
    private readonly getSettings: () => HomeSettings,
    private readonly openPluginView: (viewType: string) => Promise<void>
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_HOME;
  }

  getDisplayText(): string {
    return "Nexus Home";
  }

  getIcon(): string {
    return "layout-dashboard";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("nh-root");
    if (Platform.isMobile) {
      this.contentEl.addClass("is-mobile");
    }

    this.unsub = this.service.subscribe(() => {
      this.scheduleRefresh();
    });

    this.liveClockTimer = window.setInterval(() => {
      this.tickLivePomodoro();
    }, 1000);

    await this.refresh();
  }

  async onClose(): Promise<void> {
    this.unsub?.();
    this.unsub = null;
    if (this.liveClockTimer !== null) {
      window.clearInterval(this.liveClockTimer);
      this.liveClockTimer = null;
    }
    if (this.refreshDebounce !== null) {
      window.clearTimeout(this.refreshDebounce);
      this.refreshDebounce = null;
    }
    for (const url of this.blobCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobCache.clear();
    this.inflightBlobs.clear();
    this.contentEl.empty();
  }

  private scheduleRefresh(): void {
    if (this.refreshDebounce !== null) window.clearTimeout(this.refreshDebounce);
    this.refreshDebounce = window.setTimeout(() => {
      this.refreshDebounce = null;
      void this.refresh();
    }, 150);
  }

  async refresh(): Promise<void> {
    const data = await this.service.loadDashboard();
    this.latestData = data;
    this.render(data);
  }

  private async loadVaultImageBlob(path: string): Promise<string | null> {
    const cached = this.blobCache.get(path);
    if (cached) return cached;
    const inflight = this.inflightBlobs.get(path);
    if (inflight) return inflight;

    const task = (async (): Promise<string | null> => {
      try {
        const exists =
          this.app.vault.getAbstractFileByPath(path) instanceof TFile ||
          (await this.app.vault.adapter.exists(path));
        if (!exists) {
          await this.service.ensureFileDownloaded(path);
        }
        if (!(await this.app.vault.adapter.exists(path))) return null;
        const bin = await this.app.vault.adapter.readBinary(path);
        const url = URL.createObjectURL(new Blob([bin], { type: guessMime(path) }));
        this.blobCache.set(path, url);
        return url;
      } catch {
        return null;
      }
    })().finally(() => {
      this.inflightBlobs.delete(path);
    });

    this.inflightBlobs.set(path, task);
    return task;
  }

  private attachVaultImage(img: HTMLImageElement, path: string, onLoaded?: () => void): void {
    const cached = this.blobCache.get(path);
    if (cached) {
      img.src = cached;
      onLoaded?.();
      return;
    }
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      img.src = this.app.vault.getResourcePath(f);
      onLoaded?.();
    }
    const recover = () => {
      void this.loadVaultImageBlob(path).then((url) => {
        if (!url) return;
        img.src = url;
        onLoaded?.();
      });
    };
    img.addEventListener("error", recover, { once: true });
    if (!(f instanceof TFile)) recover();
  }

  private getCurrentPomodoroClockText(data: DashboardData): string {
    const p = data.pomodoro;
    const now = Date.now();
    if (p.activeMode === "stopwatch") {
      const elapsed = p.activeElapsedMs + (p.activeStatus === "running" && p.activeStartedAt ? now - p.activeStartedAt : 0);
      return formatClockMs(elapsed, true);
    }
    const rem = p.activeStatus === "running" && p.activeEndAt !== null ? p.activeEndAt - now : p.activeRemainingMs;
    return formatClockMs(rem, false);
  }

  private tickLivePomodoro(): void {
    if (this.liveClockEls.length === 0 || !this.latestData) return;
    if (this.latestData.pomodoro.activeStatus !== "running") return;
    const text = this.getCurrentPomodoroClockText(this.latestData);
    for (const el of this.liveClockEls) {
      el.setText(text);
    }
  }

  private render(data: DashboardData): void {
    const root = this.contentEl;
    root.empty();
    this.liveClockEls = [];

    const scroll = root.createDiv({ cls: "nh-scroll" });
    const wrap = scroll.createDiv({ cls: "nh-container" });

    // --- 1. Ambient Hero Header ---
    const hero = wrap.createDiv({ cls: "nh-hero" });
    const heroLeft = hero.createDiv({ cls: "nh-hero-left" });
    const now = new Date();
    const name = this.getSettings().displayName.trim();
    const greetText = name ? `${greetingForHour(now.getHours())}，${name}` : greetingForHour(now.getHours());

    const titleRow = heroLeft.createDiv({ cls: "nh-hero-title-row" });
    titleRow.createEl("h1", { cls: "nh-hero-title", text: greetText });
    titleRow.createSpan({
      cls: `nh-sync-pill is-${data.syncStatus}`,
      text: data.syncStatus === "synced" ? "● 全端同步" : data.syncStatus === "connecting" ? "● 连接中" : "● 本地"
    });
    heroLeft.createDiv({ cls: "nh-hero-date", text: formatDateHeader(now) });

    const heroRight = hero.createDiv({ cls: "nh-launchpad" });
    const apps: Array<{ label: string; icon: string; viewType: string; cls: string }> = [
      { label: "Todo", icon: "check-square", viewType: "nexus-todo-view", cls: "is-indigo" },
      { label: "记账", icon: "wallet", viewType: "nexus-finance-view", cls: "is-green" },
      { label: "好物", icon: "package", viewType: "nexus-assets-view", cls: "is-violet" },
      { label: "番茄", icon: "timer", viewType: "nexus-pomodoro-view", cls: "is-red" },
      { label: "书架", icon: "book-open", viewType: "nexus-reader-view", cls: "is-amber" },
      { label: "动态", icon: "camera", viewType: "nexus-inbox-view", cls: "is-pink" },
      { label: "书签", icon: "bookmark", viewType: "nexus-bookmarks-view", cls: "is-sky" }
    ];
    for (const a of apps) {
      const btn = heroRight.createEl("button", {
        cls: "nh-app-pill",
        attr: { type: "button", title: `打开 ${a.label}` }
      });
      const ic = btn.createSpan({ cls: `nh-app-pill-ic ${a.cls}` });
      setIcon(ic, a.icon);
      btn.createSpan({ text: a.label });
      btn.addEventListener("click", () => void this.openPluginView(a.viewType));
    }

    const refreshBtn = heroRight.createEl("button", {
      cls: "nh-icon-btn",
      attr: { type: "button", title: "刷新看板" }
    });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.addEventListener("click", () => void this.refresh());

    // --- 2. Top 4-Pillar Life Pulse Tiles (Tasks · Focus · Finance · Long-Term Assets) ---
    const kpiRow = wrap.createDiv({ cls: "nh-hero-kpis" });
    const fin = data.finance;
    const ast = data.assets;
    const fmtFin = (n: number) =>
      `${fin.currencySymbol}${Math.abs(n).toLocaleString("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
      })}`;
    const fmtAst = (n: number) =>
      `${ast.currencySymbol}${Math.abs(n).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })}`;

    const kpiDefs = [
      {
        cls: "is-indigo",
        icon: "check-circle-2",
        label: "今日待办",
        value: `${data.todayTasks.length} 项`,
        sub:
          data.overdueCount > 0
            ? `${data.overdueCount} 项已逾期 · 共 ${data.totalPendingTasks} 项待办`
            : `全部待办 ${data.totalPendingTasks} 项`,
        viewType: "nexus-todo-view"
      },
      {
        cls: "is-red",
        icon: "flame",
        label: "今日专注",
        value: formatMinutesLabel(data.pomodoro.todayMinutes),
        sub: `连续 ${data.pomodoro.streakDays} 天 · 本周 ${formatMinutesLabel(data.pomodoro.weekMinutes)}`,
        viewType: "nexus-pomodoro-view"
      },
      {
        cls: "is-green",
        icon: "wallet",
        label: "本月支出",
        value: fmtFin(fin.monthExpense),
        sub:
          fin.budgetRemaining !== null
            ? fin.budgetRemaining >= 0
              ? `预算剩 ${fmtFin(fin.budgetRemaining)} · 净资产 ${fmtFin(fin.netWorth)}`
              : `已超支 ${fmtFin(Math.abs(fin.budgetRemaining))}`
            : `净资产 ${fmtFin(fin.netWorth)}`,
        viewType: "nexus-finance-view"
      },
      {
        cls: "is-violet",
        icon: "package",
        label: "长期好物日均",
        value: `${fmtAst(ast.totalDailyAmortization)}/天`,
        sub:
          ast.activeCount > 0
            ? `在役 ${ast.activeCount} 件 · 总值 ${fmtFin(ast.totalActiveValue)}`
            : "记录好物，越用越值",
        viewType: "nexus-assets-view"
      }
    ];

    for (const k of kpiDefs) {
      const tile = kpiRow.createDiv({ cls: `nh-stat-tile ${k.cls}` });
      const top = tile.createDiv({ cls: "nh-stat-top" });
      top.createSpan({ cls: "nh-stat-lbl", text: k.label });
      const ic = top.createSpan({ cls: `nh-stat-ic ${k.cls}` });
      setIcon(ic, k.icon);
      tile.createDiv({ cls: "nh-stat-val", text: k.value });
      tile.createDiv({ cls: "nh-stat-sub", text: k.sub });
      tile.addEventListener("click", () => void this.openPluginView(k.viewType));
    }

    // --- 3. Symmetrical 3-Row 12-Col Bento Workspace ---
    const grid = wrap.createDiv({ cls: "nh-bento-grid" });
    // Row 1 (5 + 4 + 3 = 12): Action & Focus
    this.renderTasksCard(grid, data);
    this.renderGoalsCard(grid, data);
    this.renderPomodoroCard(grid, data);
    // Row 2 (6 + 6 = 12): Wealth & Long-Termism
    this.renderFinanceCard(grid, data);
    this.renderAssetsCard(grid, data);
    // Row 3 (4 + 4 + 4 = 12): Knowledge & Life
    this.renderReaderCard(grid, data);
    this.renderMomentsCard(grid, data);
    this.renderBookmarksCard(grid, data);

    // --- 4. Full-Width 365-Day Activity Footprint ---
    this.renderHeatmapCard(wrap, data);
  }

  private renderFinanceCard(parent: HTMLElement, data: DashboardData): void {
    const f = data.finance;
    const card = parent.createDiv({ cls: "nh-card nh-span-6 nh-finance-card" });

    const head = card.createDiv({ cls: "nh-card-head" });
    const left = head.createDiv({ cls: "nh-card-title-wrap" });
    const ic = left.createSpan({ cls: "nh-card-ic is-green" });
    setIcon(ic, "wallet");
    left.createSpan({ cls: "nh-card-title", text: "本月财务" });

    const right = head.createDiv({ cls: "nh-fin-actions" });
    const quickBtn = right.createEl("button", {
      cls: "nh-fin-quick-btn",
      text: "+ 记一笔",
      attr: { type: "button" }
    });
    quickBtn.addEventListener("click", () => {
      const cmds = (this.app as unknown as { commands?: { executeCommandById?: (id: string) => boolean } })
        .commands;
      const ok = cmds?.executeCommandById?.("nexus-finance:quick-add-transaction");
      if (!ok) {
        void this.openPluginView("nexus-finance-view");
      }
    });

    const enterBtn = right.createEl("button", {
      cls: "nh-card-link",
      text: "记账 →",
      attr: { type: "button" }
    });
    enterBtn.addEventListener("click", () => void this.openPluginView("nexus-finance-view"));

    const fmt = (n: number, sign = false) => {
      const abs = Math.abs(n).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
      if (n < 0) return `-${f.currencySymbol}${abs}`;
      if (sign && n > 0) return `+${f.currencySymbol}${abs}`;
      return `${f.currencySymbol}${abs}`;
    };

    const metrics = card.createDiv({ cls: "nh-fin-grid nh-fin-grid-2x2" });

    const m1 = metrics.createDiv({ cls: "nh-fin-stat" });
    m1.createDiv({ cls: "nh-fin-lbl", text: "本月支出" });
    m1.createDiv({ cls: "nh-fin-val is-expense", text: fmt(f.monthExpense) });
    m1.createDiv({ cls: "nh-fin-sub", text: `${f.monthTxCount} 笔账单` });

    const m2 = metrics.createDiv({ cls: "nh-fin-stat" });
    m2.createDiv({ cls: "nh-fin-lbl", text: "本月收入" });
    m2.createDiv({ cls: "nh-fin-val is-income", text: fmt(f.monthIncome) });
    m2.createDiv({ cls: "nh-fin-sub", text: `结余 ${fmt(f.monthBalance, true)}` });

    const m3 = metrics.createDiv({ cls: "nh-fin-stat" });
    m3.createDiv({ cls: "nh-fin-lbl", text: `当前净资产 (${f.baseCurrency})` });
    m3.createDiv({ cls: "nh-fin-val", text: fmt(f.netWorth) });
    m3.createDiv({ cls: "nh-fin-sub", text: f.hasData ? "多币种已折算" : "暂未添加账户" });

    const m4 = metrics.createDiv({ cls: "nh-fin-stat" });
    if (f.budgetLimit !== null && f.budgetRemaining !== null) {
      const status = f.budgetPercent >= 100 ? "over" : f.budgetPercent >= 75 ? "warn" : "safe";
      m4.createDiv({ cls: "nh-fin-lbl", text: "月度预算剩余" });
      m4.createDiv({
        cls: `nh-fin-val ${status === "over" ? "is-expense" : "is-income"}`,
        text: fmt(f.budgetRemaining)
      });
      const bar = m4.createDiv({ cls: "nh-fin-bar" });
      const fill = bar.createDiv({ cls: `nh-fin-bar-fill is-${status}` });
      fill.style.width = `${Math.min(100, f.budgetPercent)}%`;
      m4.createDiv({
        cls: "nh-fin-sub",
        text:
          status === "over"
            ? `已超支 (${f.budgetPercent}%)`
            : `日均可用 ${fmt(f.budgetDailyAllowance)}`
      });
    } else {
      m4.createDiv({ cls: "nh-fin-lbl", text: "月度预算" });
      m4.createDiv({ cls: "nh-fin-val is-muted", text: "未设置" });
      m4.createDiv({ cls: "nh-fin-sub", text: "点击进入记账设置预算" });
    }
  }

  private renderAssetsCard(parent: HTMLElement, data: DashboardData): void {
    const a = data.assets;
    const card = parent.createDiv({ cls: "nh-card nh-span-6 nh-assets-card" });

    const head = card.createDiv({ cls: "nh-card-head" });
    const left = head.createDiv({ cls: "nh-card-title-wrap" });
    const ic = left.createSpan({ cls: "nh-card-ic is-violet" });
    setIcon(ic, "package");
    left.createSpan({ cls: "nh-card-title", text: "长期主义 · 物品资产" });

    const right = head.createDiv({ cls: "nh-fin-actions" });
    const addBtn = right.createEl("button", {
      cls: "nh-asset-quick-btn",
      text: "+ 添加好物",
      attr: { type: "button" }
    });
    addBtn.addEventListener("click", () => {
      const cmds = (this.app as unknown as { commands?: { executeCommandById?: (id: string) => boolean } })
        .commands;
      const ok = cmds?.executeCommandById?.("nexus-assets:add-nexus-asset");
      if (!ok) {
        void this.openPluginView("nexus-assets-view");
      }
    });

    const enterBtn = right.createEl("button", {
      cls: "nh-card-link",
      text: "全部 →",
      attr: { type: "button" }
    });
    enterBtn.addEventListener("click", () => void this.openPluginView("nexus-assets-view"));

    // Summary bar
    const sumBar = card.createDiv({ cls: "nh-asset-sum-bar" });
    const fmtBase = (n: number) =>
      `${a.currencySymbol}${n.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })}`;
    sumBar.createSpan({ text: `在役 ${a.activeCount} 件` });
    sumBar.createSpan({ text: `总值 ${fmtBase(a.totalActiveValue)}` });
    sumBar.createSpan({
      cls: "nh-asset-sum-accent",
      text: `日均摊销 ${fmtBase(a.totalDailyAmortization)}/天`
    });

    if (a.featuredItems.length === 0) {
      card.createDiv({
        cls: "nh-empty",
        text: "还没有记录长期好物，添加你的主力设备与照片，看它每天变得更值！"
      });
      return;
    }

    const row = card.createDiv({ cls: "nh-asset-showcase" });
    for (const item of a.featuredItems) {
      const tile = row.createDiv({ cls: "nh-asset-tile" });
      const media = tile.createDiv({ cls: "nh-asset-media" });
      if (item.photoPath) {
        const img = media.createEl("img", { cls: "nh-asset-photo", attr: { alt: item.name } });
        if (item.photoThumb) img.src = item.photoThumb;
        this.attachVaultImage(img, item.photoPath);
      } else if (item.photoThumb) {
        media.createEl("img", {
          cls: "nh-asset-photo",
          attr: { src: item.photoThumb, alt: item.name }
        });
      } else {
        const ph = media.createSpan({ cls: "nh-asset-ph" });
        setIcon(ph, "package");
      }

      const info = tile.createDiv({ cls: "nh-asset-info" });
      info.createDiv({ cls: "nh-asset-name", text: item.name });
      const costRow = info.createDiv({ cls: "nh-asset-cost-row" });
      costRow.createSpan({
        cls: "nh-asset-cost",
        text: `${item.currencySymbol}${item.primaryCost.toFixed(2)}${item.primaryUnitLabel}`
      });
      costRow.createSpan({
        cls: "nh-asset-days",
        text: item.pricingMode === "per_use" ? `${item.useCount}次` : `${item.daysUsed}天`
      });

      tile.addEventListener("click", () => void this.openPluginView("nexus-assets-view"));
    }
  }

  private renderHeatmapCard(parent: HTMLElement, data: DashboardData): void {
    const hm = data.heatmap;
    const card = parent.createDiv({ cls: "nh-card nh-heatmap-card" });

    const head = card.createDiv({ cls: "nh-hm-head" });
    const left = head.createDiv({ cls: "nh-card-title-wrap" });
    const ic = left.createSpan({ cls: "nh-card-ic is-green" });
    setIcon(ic, "activity");
    left.createSpan({ cls: "nh-card-title", text: "年度足迹" });
    left.createSpan({
      cls: "nh-hm-summary",
      text: `过去一年 ${hm.totalActions} 次活跃 · 活跃 ${hm.activeDays} 天 · 最长连续 ${hm.longestStreak} 天`
    });

    const right = head.createDiv({ cls: "nh-hm-legend" });
    right.createSpan({ text: "少" });
    for (const lvl of [0, 1, 2, 3, 4]) {
      right.createSpan({ cls: `nh-hm-cell is-lvl-${lvl} is-legend` });
    }
    right.createSpan({ text: "多" });

    // Scrollable heatmap body (auto-scrolls right on mobile so recent months are immediately visible)
    const scrollWrap = card.createDiv({ cls: "nh-hm-scroll" });
    const board = scrollWrap.createDiv({ cls: "nh-hm-board" });

    // Month labels row aligned with the 53 week columns
    const monthRow = board.createDiv({ cls: "nh-hm-months" });
    const monthByWeek = new Map<number, string>();
    for (const ml of hm.monthLabels) {
      monthByWeek.set(ml.weekIndex, ml.label);
    }
    for (let w = 0; w < hm.weeks.length; w++) {
      monthRow.createSpan({ cls: "nh-hm-month-lbl", text: monthByWeek.get(w) ?? "" });
    }

    const bodyRow = board.createDiv({ cls: "nh-hm-body" });
    const daysCol = bodyRow.createDiv({ cls: "nh-hm-weekdays" });
    ["", "一", "", "三", "", "五", ""].forEach((lbl) => {
      daysCol.createSpan({ cls: "nh-hm-weekday", text: lbl });
    });

    const weeksGrid = bodyRow.createDiv({ cls: "nh-hm-weeks" });
    const detailBar = card.createDiv({
      cls: "nh-hm-detail",
      text: "悬停或点击任意方块查看当日足迹明细（笔记 · 待办 · 专注 · 阅读 · 动态）"
    });

    const formatDetail = (cell: (typeof hm.weeks)[number][number]): string => {
      if (cell.isFuture) return `${cell.dateKey}`;
      if (cell.total === 0) return `${cell.dateKey} · 当日暂无记录`;
      const parts: string[] = [];
      if (cell.detail.notes > 0) parts.push(`笔记 ${cell.detail.notes}`);
      if (cell.detail.todos > 0) parts.push(`待办 ${cell.detail.todos}`);
      if (cell.detail.pomodoros > 0) parts.push(`专注 ${cell.detail.pomodoros}`);
      if (cell.detail.reading > 0) parts.push(`阅读 ${cell.detail.reading}`);
      if (cell.detail.moments > 0) parts.push(`动态 ${cell.detail.moments}`);
      return `${cell.dateKey} · 共 ${cell.total} 次活跃（${parts.join(" · ")}）`;
    };

    for (const week of hm.weeks) {
      const col = weeksGrid.createDiv({ cls: "nh-hm-col" });
      for (const cell of week) {
        const sq = col.createSpan({
          cls: `nh-hm-cell is-lvl-${cell.level}${cell.isFuture ? " is-future" : ""}`,
          attr: { title: formatDetail(cell) }
        });
        if (!cell.isFuture) {
          sq.addEventListener("mouseenter", () => {
            detailBar.setText(formatDetail(cell));
          });
          sq.addEventListener("click", () => {
            detailBar.setText(formatDetail(cell));
          });
        }
      }
    }

    window.requestAnimationFrame(() => {
      scrollWrap.scrollLeft = scrollWrap.scrollWidth;
    });
  }

  private createCardHeader(
    card: HTMLElement,
    title: string,
    icon: string,
    accentCls: string,
    actionLabel: string,
    onAction: () => void
  ): void {
    const head = card.createDiv({ cls: "nh-card-head" });
    const left = head.createDiv({ cls: "nh-card-title-wrap" });
    const ic = left.createSpan({ cls: `nh-card-ic ${accentCls}` });
    setIcon(ic, icon);
    left.createSpan({ cls: "nh-card-title", text: title });

    const btn = head.createEl("button", {
      cls: "nh-card-link",
      attr: { type: "button" },
      text: actionLabel
    });
    btn.addEventListener("click", onAction);
  }

  private renderTasksCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-span-5" });
    this.createCardHeader(card, "今日待办", "check-square", "is-indigo", "进入 Todo →", () => {
      void this.openPluginView("nexus-todo-view");
    });

    // Quick add task directly on Home screen
    const quickRow = card.createDiv({ cls: "nh-quick-add" });
    const plusIc = quickRow.createSpan({ cls: "nh-quick-ic" });
    setIcon(plusIc, "plus");
    const input = quickRow.createEl("input", {
      type: "text",
      cls: "nh-quick-input",
      placeholder: "快速添加今日待办，按回车保存…"
    });
    input.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      input.value = "";
      const ok = await this.service.quickAddTodoTask(val);
      if (ok) {
        new Notice(`已添加待办「${val}」`);
        await this.refresh();
      } else {
        new Notice("请先确认 Nexus Sync 已连接");
      }
    });

    const list = card.createDiv({ cls: "nh-task-list" });
    if (data.todayTasks.length === 0) {
      list.createDiv({ cls: "nh-empty", text: "今天没有待办任务，享受轻松时光" });
      return;
    }

    for (const task of data.todayTasks) {
      const row = list.createDiv({ cls: "nh-task-row" });
      const chk = row.createEl("button", {
        cls: `nh-task-chk is-p${task.priority}`,
        attr: { type: "button", title: "点击完成任务" }
      });
      chk.addEventListener("click", async (e) => {
        e.stopPropagation();
        chk.addClass("is-done");
        const ok = await this.service.completeTodoTask(task.id);
        if (ok) {
          new Notice(`已完成「${task.title}」`);
          await this.refresh();
        } else {
          chk.removeClass("is-done");
        }
      });

      const info = row.createDiv({ cls: "nh-task-info" });
      info.createDiv({ cls: "nh-task-title", text: task.title });
      const meta = info.createDiv({ cls: "nh-task-meta" });
      if (task.isOverdue) {
        meta.createSpan({ cls: "nh-badge is-danger", text: `逾期 ${task.dueDate?.slice(5) ?? ""}` });
      } else if (task.isToday) {
        meta.createSpan({ cls: "nh-badge is-green", text: "今天" });
      } else if (task.dueDate) {
        meta.createSpan({ cls: "nh-badge", text: task.dueDate.slice(5) });
      }
      if (task.goalTitle) {
        meta.createSpan({ cls: "nh-badge is-goal", text: `🎯 ${task.goalTitle}` });
      }

      row.addEventListener("click", () => void this.openPluginView("nexus-todo-view"));
    }
  }

  private renderGoalsCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-span-4" });
    this.createCardHeader(card, "长期目标", "flag", "is-green", "管理 →", () => {
      void this.openPluginView("nexus-todo-view");
    });

    const list = card.createDiv({ cls: "nh-goal-list" });
    if (data.goals.length === 0) {
      list.createDiv({ cls: "nh-empty", text: "去 Todo 的「长期目标」设定今年最重要的事" });
      return;
    }

    for (const g of data.goals) {
      const row = list.createDiv({ cls: "nh-goal-row" });
      const top = row.createDiv({ cls: "nh-goal-top" });
      const left = top.createDiv({ cls: "nh-goal-left" });
      const dot = left.createSpan({ cls: "nh-dot" });
      dot.style.backgroundColor = g.color;
      left.createSpan({ cls: "nh-goal-name", text: g.title });
      top.createSpan({ cls: "nh-goal-pct", text: `${g.percent}%` });

      const track = row.createDiv({ cls: "nh-prog-track" });
      const fill = track.createDiv({ cls: "nh-prog-fill" });
      fill.style.width = `${Math.max(4, g.percent)}%`;
      fill.style.backgroundColor = g.color;

      const sub = row.createDiv({ cls: "nh-goal-sub" });
      if (g.totalTasks > 0) {
        sub.createSpan({ text: `${g.completedTasks}/${g.totalTasks} 拆解任务` });
      } else {
        sub.createSpan({ text: g.targetDate ? `目标日 ${g.targetDate}` : "手动进度" });
      }
      if (g.focusMinutes > 0) {
        sub.createSpan({ cls: "nh-goal-focus", text: `🍅 ${formatMinutesLabel(g.focusMinutes)}` });
      }

      row.addEventListener("click", () => void this.openPluginView("nexus-todo-view"));
    }
  }

  private renderPomodoroCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-span-3 nh-card-pomo" });
    this.createCardHeader(card, "专注节奏", "timer", "is-red", "打开 →", () => {
      void this.openPluginView("nexus-pomodoro-view");
    });

    const p = data.pomodoro;
    if (p.activeStatus !== "idle") {
      const live = card.createDiv({ cls: "nh-pomo-live" });
      const top = live.createDiv({ cls: "nh-pomo-live-top" });
      top.createSpan({ cls: "nh-pomo-live-dot" });
      top.createSpan({
        cls: "nh-pomo-live-label",
        text: p.activeLabel || (p.activeStatus === "paused" ? "计时已暂停" : "正在专注")
      });
      const clk = live.createDiv({
        cls: "nh-pomo-live-clock",
        text: this.getCurrentPomodoroClockText(data)
      });
      this.liveClockEls.push(clk);
      live.addEventListener("click", () => void this.openPluginView("nexus-pomodoro-view"));
    } else {
      const cta = card.createEl("button", {
        cls: "nh-pomo-cta",
        attr: { type: "button" }
      });
      const ic = cta.createSpan({ cls: "nh-pomo-cta-ic" });
      setIcon(ic, "play");
      cta.createSpan({ text: "开始一次专注" });
      cta.addEventListener("click", () => void this.openPluginView("nexus-pomodoro-view"));
    }

    const chartLabel = card.createDiv({ cls: "nh-sub-label", text: "近 7 天专注趋势" });
    chartLabel.title = `近 7 天累计 ${formatMinutesLabel(p.weekMinutes)}`;

    const chart = card.createDiv({ cls: "nh-mini-chart" });
    const maxMin = Math.max(25, ...p.last7Days.map((d) => d.minutes));
    for (const d of p.last7Days) {
      const col = chart.createDiv({ cls: "nh-mini-col", attr: { title: `${d.minutes} 分钟` } });
      const track = col.createDiv({ cls: "nh-mini-track" });
      const fill = track.createDiv({ cls: `nh-mini-fill${d.isToday ? " is-today" : ""}` });
      fill.style.height = d.minutes > 0 ? `${Math.max(12, Math.round((d.minutes / maxMin) * 100))}%` : "0%";
      col.createDiv({ cls: `nh-mini-lbl${d.isToday ? " is-today" : ""}`, text: d.label });
    }
  }

  private renderReaderCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-span-4" });
    this.createCardHeader(card, "最近在读", "book-open", "is-amber", "全部书架 →", () => {
      void this.openPluginView("nexus-reader-view");
    });

    const row = card.createDiv({ cls: "nh-books-row" });
    if (data.recentBooks.length === 0) {
      row.createDiv({ cls: "nh-empty", text: "书架暂无阅读记录" });
      return;
    }

    for (const book of data.recentBooks.slice(0, 3)) {
      const item = row.createDiv({ cls: "nh-book-item" });
      const cover = item.createDiv({ cls: "nh-book-cover" });
      cover.style.background = paletteFor(book.title);
      if (book.coverPath) {
        const img = cover.createEl("img", { cls: "nh-book-cover-img" });
        img.alt = "";
        this.attachVaultImage(img, book.coverPath, () => cover.addClass("has-img"));
      }
      cover.createDiv({ cls: "nh-book-cover-txt", text: book.title });
      cover.createSpan({ cls: "nh-book-pct-pill", text: `${book.percent}%` });
      const bar = cover.createDiv({ cls: "nh-book-bar" });
      const fill = bar.createDiv({ cls: "nh-book-bar-fill" });
      fill.style.width = `${book.percent}%`;

      item.createDiv({ cls: "nh-book-name", text: book.title });
      item.addEventListener("click", () => void this.openPluginView("nexus-reader-view"));
    }
  }

  private renderBookmarksCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-span-4" });
    this.createCardHeader(card, "常用书签", "bookmark", "is-sky", "全部书签 →", () => {
      void this.openPluginView("nexus-bookmarks-view");
    });

    const wrap = card.createDiv({ cls: "nh-bm-grid" });
    if (data.bookmarks.length === 0) {
      wrap.createDiv({ cls: "nh-empty", text: "还没有收藏书签" });
      return;
    }

    for (const bm of data.bookmarks.slice(0, 6)) {
      const a = wrap.createEl("a", {
        cls: "nh-bm-tile",
        attr: { href: bm.url, target: "_blank", rel: "noopener noreferrer", title: bm.url }
      });
      const badge = a.createSpan({
        cls: "nh-bm-icon",
        text: (bm.domain[0] || "W").toUpperCase()
      });
      badge.style.background = paletteFor(bm.domain);

      const txt = a.createDiv({ cls: "nh-bm-txt" });
      txt.createDiv({ cls: "nh-bm-title", text: bm.title });
      txt.createDiv({ cls: "nh-bm-domain", text: bm.domain });
    }
  }

  private renderMomentsCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-span-4" });
    this.createCardHeader(card, "最近动态", "camera", "is-pink", "朋友圈 →", () => {
      void this.openPluginView("nexus-inbox-view");
    });

    const list = card.createDiv({ cls: "nh-moment-list" });
    if (data.recentMoments.length === 0) {
      list.createDiv({ cls: "nh-empty", text: "还没有发布生活动态" });
      return;
    }

    for (const m of data.recentMoments) {
      const row = list.createDiv({ cls: "nh-moment-row" });
      if (m.firstImagePath) {
        const thumbWrap = row.createDiv({ cls: "nh-moment-thumb-wrap" });
        const img = thumbWrap.createEl("img", { cls: "nh-moment-thumb" });
        img.alt = "";
        this.attachVaultImage(img, m.firstImagePath);
        if (m.imageCount > 1) {
          thumbWrap.createSpan({ cls: "nh-moment-img-cnt", text: String(m.imageCount) });
        }
      }

      const info = row.createDiv({ cls: "nh-moment-info" });
      info.createDiv({
        cls: "nh-moment-text",
        text: m.text || (m.imageCount > 0 ? `分享了 ${m.imageCount} 张照片` : "生活记录")
      });
      const metaBits = [formatRelativeMomentTime(m.createdAt)];
      if (m.locationName) metaBits.push(`📍 ${m.locationName}`);
      info.createDiv({ cls: "nh-moment-meta", text: metaBits.join(" · ") });

      row.addEventListener("click", () => void this.openPluginView("nexus-inbox-view"));
    }
  }
}
