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
  "linear-gradient(135deg, #d97706, #ea580c)"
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
  private liveClockEl: HTMLElement | null = null;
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

  private tickLivePomodoro(): void {
    if (!this.liveClockEl || !this.latestData) return;
    const p = this.latestData.pomodoro;
    if (p.activeStatus !== "running") return;
    const now = Date.now();
    if (p.activeMode === "stopwatch") {
      const elapsed = p.activeElapsedMs + (p.activeStartedAt ? now - p.activeStartedAt : 0);
      this.liveClockEl.setText(formatClockMs(elapsed, true));
    } else if (p.activeEndAt !== null) {
      this.liveClockEl.setText(formatClockMs(p.activeEndAt - now, false));
    }
  }

  private render(data: DashboardData): void {
    const root = this.contentEl;
    root.empty();
    this.liveClockEl = null;

    const scroll = root.createDiv({ cls: "nh-scroll" });
    const wrap = scroll.createDiv({ cls: "nh-container" });

    // --- 1. Hero Greeting & Launchpad ---
    const hero = wrap.createDiv({ cls: "nh-hero" });
    const heroLeft = hero.createDiv({ cls: "nh-hero-left" });
    const now = new Date();
    const name = this.getSettings().displayName.trim();
    const greetText = name ? `${greetingForHour(now.getHours())}，${name}` : greetingForHour(now.getHours());

    const titleRow = heroLeft.createDiv({ cls: "nh-hero-title-row" });
    titleRow.createEl("h1", { cls: "nh-hero-title", text: greetText });
    titleRow.createSpan({
      cls: `nh-sync-pill is-${data.syncStatus}`,
      text: data.syncStatus === "synced" ? "● 全端已同步" : data.syncStatus === "connecting" ? "● 连接中" : "● 本地模式"
    });

    const summaryBits = [
      formatDateHeader(now),
      `待办 ${data.totalPendingTasks} 项`,
      `今日专注 ${formatMinutesLabel(data.pomodoro.todayMinutes)}`
    ];
    heroLeft.createDiv({ cls: "nh-hero-sub", text: summaryBits.join(" · ") });

    const heroRight = hero.createDiv({ cls: "nh-launchpad" });
    const apps: Array<{ label: string; icon: string; viewType: string }> = [
      { label: "Todo", icon: "check-square", viewType: "nexus-todo-view" },
      { label: "番茄", icon: "timer", viewType: "nexus-pomodoro-view" },
      { label: "书架", icon: "book-open", viewType: "nexus-reader-view" },
      { label: "动态", icon: "camera", viewType: "nexus-inbox-view" },
      { label: "书签", icon: "bookmark", viewType: "nexus-bookmarks-view" }
    ];
    for (const a of apps) {
      const btn = heroRight.createEl("button", {
        cls: "nh-app-pill",
        attr: { type: "button", title: `打开 ${a.label}` }
      });
      const ic = btn.createSpan({ cls: "nh-app-pill-ic" });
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

    // --- 2. Bento Grid ---
    const grid = wrap.createDiv({ cls: "nh-bento-grid" });

    this.renderTasksCard(grid, data);
    this.renderPomodoroCard(grid, data);
    this.renderGoalsCard(grid, data);
    this.renderReaderCard(grid, data);
    this.renderBookmarksCard(grid, data);
    this.renderMomentsCard(grid, data);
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
    const card = grid.createDiv({ cls: "nh-card nh-card-tasks" });
    const subtitle = data.overdueCount > 0 ? `逾期 ${data.overdueCount} 项` : `全部 ${data.totalPendingTasks} →`;
    this.createCardHeader(card, "待办事项", "check-square", "is-indigo", subtitle, () => {
      void this.openPluginView("nexus-todo-view");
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
          new Notice("请先打开 Nexus Todo 完成该任务");
          chk.removeClass("is-done");
        }
      });

      const info = row.createDiv({ cls: "nh-task-info" });
      info.createDiv({ cls: "nh-task-title", text: task.title });
      const meta = info.createDiv({ cls: "nh-task-meta" });
      if (task.isOverdue) {
        meta.createSpan({ cls: "nh-chip is-danger", text: `逾期 ${task.dueDate?.slice(5) ?? ""}` });
      } else if (task.isToday) {
        meta.createSpan({ cls: "nh-chip is-green", text: "今天" });
      } else if (task.dueDate) {
        meta.createSpan({ cls: "nh-chip", text: task.dueDate.slice(5) });
      }
      if (task.goalTitle) {
        meta.createSpan({ cls: "nh-chip is-goal", text: `🎯 ${task.goalTitle}` });
      }

      row.addEventListener("click", () => void this.openPluginView("nexus-todo-view"));
    }
  }

  private renderPomodoroCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-card-pomo" });
    this.createCardHeader(card, "专注时钟", "timer", "is-red", "进入专注 →", () => {
      void this.openPluginView("nexus-pomodoro-view");
    });

    const p = data.pomodoro;
    if (p.activeStatus !== "idle") {
      const liveBanner = card.createDiv({ cls: "nh-pomo-live" });
      liveBanner.createSpan({ cls: "nh-pomo-live-dot" });
      const liveInfo = liveBanner.createDiv({ cls: "nh-pomo-live-info" });
      liveInfo.createDiv({
        cls: "nh-pomo-live-label",
        text: p.activeLabel || (p.activeStatus === "paused" ? "计时已暂停" : "正在专注中")
      });
      const now = Date.now();
      const initialMs =
        p.activeMode === "stopwatch"
          ? p.activeElapsedMs + (p.activeStatus === "running" && p.activeStartedAt ? now - p.activeStartedAt : 0)
          : p.activeStatus === "running" && p.activeEndAt !== null
            ? p.activeEndAt - now
            : p.activeRemainingMs;
      this.liveClockEl = liveBanner.createDiv({
        cls: "nh-pomo-live-clock",
        text: formatClockMs(initialMs, p.activeMode === "stopwatch")
      });
      liveBanner.addEventListener("click", () => void this.openPluginView("nexus-pomodoro-view"));
    }

    const kpis = card.createDiv({ cls: "nh-pomo-kpis" });
    const items = [
      { val: formatMinutesLabel(p.todayMinutes), label: "今日专注" },
      { val: `${p.todayCount} 次`, label: "今日完成" },
      { val: `${p.streakDays} 天`, label: "连续专注" }
    ];
    for (const it of items) {
      const box = kpis.createDiv({ cls: "nh-kpi-box" });
      box.createDiv({ cls: "nh-kpi-val", text: it.val });
      box.createDiv({ cls: "nh-kpi-label", text: it.label });
    }

    // Mini 7-day bar chart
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

  private renderGoalsCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-card-goals" });
    this.createCardHeader(card, "长期目标", "flag", "is-green", "管理目标 →", () => {
      void this.openPluginView("nexus-todo-view");
    });

    const list = card.createDiv({ cls: "nh-goal-list" });
    if (data.goals.length === 0) {
      list.createDiv({ cls: "nh-empty", text: "还没有设定长期目标，去 Todo 里创建一个吧" });
      return;
    }

    for (const g of data.goals) {
      const row = list.createDiv({ cls: "nh-goal-row" });
      const top = row.createDiv({ cls: "nh-goal-top" });
      const left = top.createDiv({ cls: "nh-goal-left" });
      const dot = left.createSpan({ cls: "nh-dot" });
      dot.style.backgroundColor = g.color;
      left.createSpan({ cls: "nh-goal-name", text: g.title });

      const rightBits = [`${g.percent}%`];
      if (g.focusMinutes > 0) rightBits.unshift(`🍅 ${formatMinutesLabel(g.focusMinutes)}`);
      top.createSpan({ cls: "nh-goal-meta", text: rightBits.join(" · ") });

      const track = row.createDiv({ cls: "nh-prog-track" });
      const fill = track.createDiv({ cls: "nh-prog-fill" });
      fill.style.width = `${g.percent}%`;
      fill.style.backgroundColor = g.color;

      row.addEventListener("click", () => void this.openPluginView("nexus-todo-view"));
    }
  }

  private renderReaderCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-card-reader" });
    this.createCardHeader(card, "最近在读", "book-open", "is-amber", "打开书架 →", () => {
      void this.openPluginView("nexus-reader-view");
    });

    const row = card.createDiv({ cls: "nh-books-row" });
    if (data.recentBooks.length === 0) {
      row.createDiv({ cls: "nh-empty", text: "书架暂无阅读记录" });
      return;
    }

    for (const book of data.recentBooks) {
      const item = row.createDiv({ cls: "nh-book-item" });
      const cover = item.createDiv({ cls: "nh-book-cover" });
      cover.style.background = paletteFor(book.title);
      if (book.coverPath) {
        const img = cover.createEl("img", { cls: "nh-book-cover-img" });
        img.alt = "";
        this.attachVaultImage(img, book.coverPath, () => cover.addClass("has-img"));
      }
      cover.createDiv({ cls: "nh-book-cover-txt", text: book.title });
      const bar = cover.createDiv({ cls: "nh-book-bar" });
      const fill = bar.createDiv({ cls: "nh-book-bar-fill" });
      fill.style.width = `${book.percent}%`;

      item.createDiv({ cls: "nh-book-name", text: book.title });
      item.createDiv({ cls: "nh-book-pct", text: `${book.percent}%` });
      item.addEventListener("click", () => void this.openPluginView("nexus-reader-view"));
    }
  }

  private renderBookmarksCard(grid: HTMLElement, data: DashboardData): void {
    const card = grid.createDiv({ cls: "nh-card nh-card-bookmarks" });
    this.createCardHeader(card, "常用书签", "bookmark", "is-sky", "全部书签 →", () => {
      void this.openPluginView("nexus-bookmarks-view");
    });

    const wrap = card.createDiv({ cls: "nh-bm-grid" });
    if (data.bookmarks.length === 0) {
      wrap.createDiv({ cls: "nh-empty", text: "还没有收藏书签" });
      return;
    }

    for (const bm of data.bookmarks) {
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
    const card = grid.createDiv({ cls: "nh-card nh-card-moments" });
    this.createCardHeader(card, "最近动态", "camera", "is-pink", "查看朋友圈 →", () => {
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
