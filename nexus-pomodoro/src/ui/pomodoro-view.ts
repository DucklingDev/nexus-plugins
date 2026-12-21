import { ItemView, Platform, type WorkspaceLeaf, setIcon } from "obsidian";
import type { PomodoroService } from "../core/pomodoro-service";
import {
  type PomodoroMode,
  formatCountdown,
  formatMinutesLabel,
  formatTimeHm,
  modeTitle
} from "../models/pomodoro";

export const VIEW_TYPE_NEXUS_POMODORO = "nexus-pomodoro-view";

const RING_RADIUS = 112;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export class NexusPomodoroView extends ItemView {
  private unsubData: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;
  private tickTimer: number | null = null;
  private labelDebounce: number | null = null;

  // Live DOM handles so 1s ticks update only the countdown & ring stroke without re-rendering DOM
  private syncPillEl: HTMLSpanElement | null = null;
  private modeBtns = new Map<PomodoroMode, HTMLButtonElement>();
  private ringProgressEl: SVGCircleElement | null = null;
  private timeTextEl: HTMLDivElement | null = null;
  private phaseHintEl: HTMLDivElement | null = null;
  private cycleDotsEl: HTMLDivElement | null = null;
  private labelInputEl: HTMLInputElement | null = null;
  private primaryBtnEl: HTMLButtonElement | null = null;
  private soundBtnEl: HTMLButtonElement | null = null;
  private statsWrapEl: HTMLDivElement | null = null;
  private chartWrapEl: HTMLDivElement | null = null;
  private logWrapEl: HTMLDivElement | null = null;
  private timerCardEl: HTMLDivElement | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: PomodoroService
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_POMODORO;
  }

  getDisplayText(): string {
    return "Nexus Pomodoro";
  }

  getIcon(): string {
    return "timer";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("np-root");
    if (Platform.isMobile) {
      this.contentEl.addClass("is-mobile");
    }

    this.buildShell();
    this.syncAllUi();

    this.unsubData = this.service.subscribe(() => {
      this.syncAllUi();
    });
    this.unsubStatus = this.service.subscribeStatus(() => {
      this.syncStatusPill();
    });

    this.tickTimer = window.setInterval(() => {
      this.syncClockDisplay();
    }, 250);
  }

  async onClose(): Promise<void> {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.labelDebounce !== null) {
      window.clearTimeout(this.labelDebounce);
      this.labelDebounce = null;
    }
    this.unsubData?.();
    this.unsubStatus?.();
    this.contentEl.empty();
  }

  private buildShell(): void {
    const root = this.contentEl;
    root.empty();

    const scroll = root.createDiv({ cls: "np-scroll" });
    const container = scroll.createDiv({ cls: "np-container" });

    // Top Header
    const header = container.createDiv({ cls: "np-header" });
    const titleWrap = header.createDiv({ cls: "np-title-wrap" });
    titleWrap.createEl("h2", { cls: "np-title", text: "番茄时钟" });
    this.syncPillEl = titleWrap.createSpan({ cls: "np-sync-pill" });

    const topRight = header.createDiv({ cls: "np-header-actions" });
    this.soundBtnEl = topRight.createEl("button", {
      cls: "np-icon-btn",
      attr: { type: "button", title: "提示音开关" }
    });
    this.soundBtnEl.addEventListener("click", () => {
      void this.service.updateSettings({ soundEnabled: !this.service.settings.soundEnabled });
    });

    // Mode Segmented Control
    const modeBar = container.createDiv({ cls: "np-mode-bar" });
    const modes: Array<{ id: PomodoroMode; label: string }> = [
      { id: "focus", label: "专注" },
      { id: "shortBreak", label: "短休息" },
      { id: "longBreak", label: "长休息" }
    ];
    this.modeBtns.clear();
    for (const m of modes) {
      const btn = modeBar.createEl("button", {
        cls: "np-mode-btn",
        attr: { type: "button" },
        text: m.label
      });
      btn.addEventListener("click", () => {
        void this.service.switchMode(m.id);
      });
      this.modeBtns.set(m.id, btn);
    }

    // Main Timer Card
    const card = container.createDiv({ cls: "np-timer-card" });
    this.timerCardEl = card;

    const ringWrap = card.createDiv({ cls: "np-ring-wrap" });
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 260 260");
    svg.setAttribute("class", "np-ring-svg");

    const track = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    track.setAttribute("cx", "130");
    track.setAttribute("cy", "130");
    track.setAttribute("r", String(RING_RADIUS));
    track.setAttribute("class", "np-ring-track");
    svg.appendChild(track);

    const progress = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    progress.setAttribute("cx", "130");
    progress.setAttribute("cy", "130");
    progress.setAttribute("r", String(RING_RADIUS));
    progress.setAttribute("class", "np-ring-progress");
    progress.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
    progress.style.strokeDashoffset = `${RING_CIRCUMFERENCE}`;
    svg.appendChild(progress);
    this.ringProgressEl = progress;
    ringWrap.appendChild(svg);

    const center = ringWrap.createDiv({ cls: "np-ring-center" });
    this.timeTextEl = center.createDiv({ cls: "np-time-text", text: "25:00" });
    this.phaseHintEl = center.createDiv({ cls: "np-phase-hint", text: "准备专注" });
    this.cycleDotsEl = center.createDiv({ cls: "np-cycle-dots" });

    // Optional Focus Label Input
    const labelWrap = card.createDiv({ cls: "np-label-wrap" });
    const tagIcon = labelWrap.createSpan({ cls: "np-label-icon" });
    setIcon(tagIcon, "target");
    this.labelInputEl = labelWrap.createEl("input", {
      type: "text",
      cls: "np-label-input",
      placeholder: "本次专注目标（可选）…"
    });
    this.labelInputEl.addEventListener("input", () => {
      const val = this.labelInputEl?.value ?? "";
      if (this.labelDebounce !== null) window.clearTimeout(this.labelDebounce);
      this.labelDebounce = window.setTimeout(() => {
        this.labelDebounce = null;
        void this.service.setLabel(val);
      }, 350);
    });

    // Primary Controls Row
    const controls = card.createDiv({ cls: "np-controls" });

    const resetBtn = controls.createEl("button", {
      cls: "np-secondary-btn",
      attr: { type: "button", title: "重置当前阶段" }
    });
    setIcon(resetBtn, "rotate-ccw");
    resetBtn.addEventListener("click", () => {
      void this.service.reset();
    });

    this.primaryBtnEl = controls.createEl("button", {
      cls: "np-primary-btn",
      attr: { type: "button" }
    });
    this.primaryBtnEl.addEventListener("click", () => {
      void this.service.toggleStartPause();
    });

    const skipBtn = controls.createEl("button", {
      cls: "np-secondary-btn",
      attr: { type: "button", title: "跳过到下一阶段" }
    });
    setIcon(skipBtn, "skip-forward");
    skipBtn.addEventListener("click", () => {
      void this.service.skipPhase();
    });

    // Stats Overview Strip
    this.statsWrapEl = container.createDiv({ cls: "np-stats-grid" });

    // 7-Day Focus Bar Chart Card
    const chartCard = container.createDiv({ cls: "np-section-card" });
    chartCard.createDiv({ cls: "np-section-title", text: "近 7 天专注趋势" });
    this.chartWrapEl = chartCard.createDiv({ cls: "np-chart-wrap" });

    // Today's Focus Sessions Log Card
    const logCard = container.createDiv({ cls: "np-section-card" });
    logCard.createDiv({ cls: "np-section-title", text: "今日专注记录" });
    this.logWrapEl = logCard.createDiv({ cls: "np-log-list" });
  }

  private syncAllUi(): void {
    const t = this.service.timer;
    this.syncStatusPill();

    // Update mode theme & pills
    this.timerCardEl?.removeClass("is-focus", "is-shortBreak", "is-longBreak");
    this.timerCardEl?.addClass(`is-${t.mode}`);
    for (const [mode, btn] of this.modeBtns.entries()) {
      btn.toggleClass("is-active", mode === t.mode);
    }

    // Sound icon
    if (this.soundBtnEl) {
      this.soundBtnEl.empty();
      setIcon(this.soundBtnEl, this.service.settings.soundEnabled ? "volume-2" : "volume-x");
      this.soundBtnEl.toggleClass("is-muted", !this.service.settings.soundEnabled);
    }

    // Primary button text/icon
    if (this.primaryBtnEl) {
      this.primaryBtnEl.empty();
      const iconSpan = this.primaryBtnEl.createSpan({ cls: "np-primary-btn-icon" });
      setIcon(iconSpan, t.status === "running" ? "pause" : "play");
      this.primaryBtnEl.createSpan({
        text: t.status === "running" ? "暂停" : t.status === "paused" ? "继续" : "开始专注"
      });
      this.primaryBtnEl.toggleClass("is-running", t.status === "running");
    }

    // Focus label input (only overwrite if not actively focused)
    if (this.labelInputEl && document.activeElement !== this.labelInputEl) {
      this.labelInputEl.value = t.label;
    }

    // Cycle dots
    if (this.cycleDotsEl) {
      this.cycleDotsEl.empty();
      const totalDots = Math.max(1, this.service.settings.longBreakInterval);
      for (let i = 0; i < totalDots; i++) {
        this.cycleDotsEl.createSpan({
          cls: `np-cycle-dot${i < t.cycleCount ? " is-done" : ""}`
        });
      }
    }

    this.syncClockDisplay();
    this.renderStatsAndLog();
  }

  private syncStatusPill(): void {
    if (!this.syncPillEl) return;
    const status = this.service.getSyncStatus();
    this.syncPillEl.removeClass("is-synced", "is-connecting", "is-local");
    this.syncPillEl.addClass(`is-${status}`);
    this.syncPillEl.setText(
      status === "synced" ? "● 跨端已同步" : status === "connecting" ? "● 连接中" : "● 本地模式"
    );
  }

  private syncClockDisplay(): void {
    const t = this.service.timer;
    const remMs = this.service.getRemainingMs();
    const ratio = this.service.getProgressRatio();

    if (this.timeTextEl) {
      this.timeTextEl.setText(formatCountdown(remMs));
    }
    if (this.ringProgressEl) {
      const offset = RING_CIRCUMFERENCE * (1 - ratio);
      this.ringProgressEl.style.strokeDashoffset = `${offset}`;
    }
    if (this.phaseHintEl) {
      const stateText =
        t.status === "running"
          ? `${modeTitle(t.mode)}中`
          : t.status === "paused"
            ? "已暂停"
            : `准备${modeTitle(t.mode)}`;
      this.phaseHintEl.setText(stateText);
    }
  }

  private renderStatsAndLog(): void {
    const stats = this.service.getStats();

    // 1. Summary strip
    if (this.statsWrapEl) {
      this.statsWrapEl.empty();
      const items = [
        { label: "今日番茄", value: `${stats.todayCount}` },
        { label: "今日专注", value: formatMinutesLabel(stats.todayMinutes) },
        { label: "连续天数", value: `${stats.streakDays} 天` },
        { label: "累计番茄", value: `${stats.totalCount}` }
      ];
      for (const it of items) {
        const card = this.statsWrapEl.createDiv({ cls: "np-stat-card" });
        card.createDiv({ cls: "np-stat-val", text: it.value });
        card.createDiv({ cls: "np-stat-label", text: it.label });
      }
    }

    // 2. 7-Day Bar Chart
    if (this.chartWrapEl) {
      this.chartWrapEl.empty();
      const maxMin = Math.max(25, ...stats.last7Days.map((d) => d.minutes));
      for (const day of stats.last7Days) {
        const col = this.chartWrapEl.createDiv({ cls: "np-bar-col" });
        col.createDiv({
          cls: "np-bar-val",
          text: day.minutes > 0 ? `${day.minutes}m` : ""
        });
        const track = col.createDiv({ cls: "np-bar-track" });
        const fill = track.createDiv({
          cls: `np-bar-fill${day.label === "今天" ? " is-today" : ""}`
        });
        const pct = day.minutes > 0 ? Math.max(8, Math.round((day.minutes / maxMin) * 100)) : 0;
        fill.style.height = `${pct}%`;
        col.createDiv({
          cls: `np-bar-label${day.label === "今天" ? " is-today" : ""}`,
          text: day.label
        });
      }
    }

    // 3. Today's Session Log
    if (this.logWrapEl) {
      this.logWrapEl.empty();
      const todayList = this.service.listTodaySessions();
      if (todayList.length === 0) {
        this.logWrapEl.createDiv({
          cls: "np-log-empty",
          text: "今天还没有完成番茄钟，点击上方按钮开始第一次专注吧"
        });
        return;
      }

      for (const sess of todayList) {
        const row = this.logWrapEl.createDiv({ cls: "np-log-row" });
        row.createSpan({ cls: "np-log-dot" });
        const info = row.createDiv({ cls: "np-log-info" });
        info.createDiv({
          cls: "np-log-title",
          text: sess.label || "专注番茄"
        });
        info.createDiv({
          cls: "np-log-meta",
          text: `${formatTimeHm(sess.startedAt)} - ${formatTimeHm(sess.completedAt)} · ${sess.durationMinutes} 分钟`
        });

        const delBtn = row.createEl("button", {
          cls: "np-log-del",
          attr: { type: "button", title: "删除记录" }
        });
        setIcon(delBtn, "trash-2");
        delBtn.addEventListener("click", () => {
          void this.service.deleteSession(sess.id);
        });
      }
    }
  }
}
