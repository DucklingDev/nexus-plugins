import { ItemView, Notice, Platform, type WorkspaceLeaf, setIcon } from "obsidian";
import type { PomodoroService } from "../core/pomodoro-service";
import {
  type FocusTargetType,
  type StatsRange,
  type TimerMode,
  formatCountdown,
  formatMinutesLabel,
  formatShortDate,
  formatStopwatch,
  formatTimeHm
} from "../models/pomodoro";
import { FocusTargetModal } from "./target-picker-modal";

export const VIEW_TYPE_NEXUS_POMODORO = "nexus-pomodoro-view";

const RING_RADIUS = 112;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function iconForTarget(type?: FocusTargetType): string {
  if (type === "goal") return "flag";
  if (type === "folder") return "folder";
  if (type === "todo") return "check-square";
  return "target";
}

function tagLabelForTarget(type?: FocusTargetType): string {
  if (type === "goal") return "目标";
  if (type === "folder") return "文件夹";
  if (type === "todo") return "Todo";
  return "自由";
}

export class NexusPomodoroView extends ItemView {
  private unsubData: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;
  private tickTimer: number | null = null;
  private statsRange: StatsRange = "today";

  // Live DOM handles
  private syncPillEl: HTMLSpanElement | null = null;
  private modeBtns = new Map<TimerMode, HTMLButtonElement>();
  private rangeBtns = new Map<StatsRange, HTMLButtonElement>();
  private ringProgressEl: SVGCircleElement | null = null;
  private timeTextEl: HTMLDivElement | null = null;
  private phaseHintEl: HTMLDivElement | null = null;
  private cycleDotsEl: HTMLDivElement | null = null;
  private modeConfigEl: HTMLDivElement | null = null;
  private targetPillWrapEl: HTMLDivElement | null = null;
  private primaryBtnEl: HTMLButtonElement | null = null;
  private rightCtrlBtnEl: HTMLButtonElement | null = null;
  private soundBtnEl: HTMLButtonElement | null = null;
  private statsWrapEl: HTMLDivElement | null = null;
  private breakdownWrapEl: HTMLDivElement | null = null;
  private trendTitleEl: HTMLDivElement | null = null;
  private chartWrapEl: HTMLDivElement | null = null;
  private rhythmPeakEl: HTMLSpanElement | null = null;
  private rhythmWrapEl: HTMLDivElement | null = null;
  private logTitleEl: HTMLDivElement | null = null;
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
    this.unsubData?.();
    this.unsubStatus?.();
    this.contentEl.empty();
  }

  private openTargetPicker(): void {
    new FocusTargetModal(this.app, this.service, this.service.timer.target ?? null, (target) => {
      void this.service.setTarget(target);
    }).open();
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

    // Responsive 2-column workspace on Desktop, 1-column on Mobile
    const workspace = container.createDiv({ cls: "np-workspace" });
    const leftCol = workspace.createDiv({ cls: "np-col-timer" });
    const rightCol = workspace.createDiv({ cls: "np-col-stats" });

    // 3 Mode Switcher: 番茄计时 / 倒计时 / 正计时
    const modeBar = leftCol.createDiv({ cls: "np-mode-bar" });
    const modes: Array<{ id: TimerMode; label: string }> = [
      { id: "pomodoro", label: "番茄计时" },
      { id: "countdown", label: "倒计时" },
      { id: "stopwatch", label: "正计时" }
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
    const card = leftCol.createDiv({ cls: "np-timer-card" });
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
    this.phaseHintEl = center.createDiv({ cls: "np-phase-hint", text: "第 1 / 4 组" });
    this.cycleDotsEl = center.createDiv({ cls: "np-cycle-dots" });

    // Mode-specific inline configuration (Sets picker for Pomodoro, Duration picker for Countdown)
    this.modeConfigEl = card.createDiv({ cls: "np-mode-config" });

    // Focus Target Selector Pill (Folder / Todo Task / Custom) — available in all 3 modes
    this.targetPillWrapEl = card.createDiv({ cls: "np-target-bar" });

    // Primary Controls Row
    const controls = card.createDiv({ cls: "np-controls" });

    const resetBtn = controls.createEl("button", {
      cls: "np-secondary-btn",
      attr: { type: "button", title: "重置计时" }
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

    this.rightCtrlBtnEl = controls.createEl("button", {
      cls: "np-secondary-btn",
      attr: { type: "button" }
    });
    this.rightCtrlBtnEl.addEventListener("click", async () => {
      if (this.service.timer.mode === "stopwatch") {
        const saved = await this.service.finishStopwatch();
        if (!saved) {
          new Notice("专注时长不足 30 秒，未计入统计");
        }
      } else if (this.service.timer.mode === "pomodoro") {
        await this.service.skipBreakOrNextSet();
      }
    });

    // --- Detailed Statistics Section (Right Column on Desktop) ---
    const statsHeader = rightCol.createDiv({ cls: "np-stats-header" });
    statsHeader.createDiv({ cls: "np-stats-heading", text: "数据统计" });
    const rangeBar = statsHeader.createDiv({ cls: "np-range-bar" });
    const ranges: Array<{ id: StatsRange; label: string }> = [
      { id: "today", label: "今日" },
      { id: "week", label: "近7天" },
      { id: "month", label: "近30天" },
      { id: "all", label: "全部" }
    ];
    this.rangeBtns.clear();
    for (const r of ranges) {
      const btn = rangeBar.createEl("button", {
        cls: `np-range-btn${this.statsRange === r.id ? " is-active" : ""}`,
        attr: { type: "button" },
        text: r.label
      });
      btn.addEventListener("click", () => {
        this.statsRange = r.id;
        for (const [id, b] of this.rangeBtns.entries()) {
          b.toggleClass("is-active", id === r.id);
        }
        this.renderStatsAndLog();
      });
      this.rangeBtns.set(r.id, btn);
    }

    // 1. KPI Summary Strip
    this.statsWrapEl = rightCol.createDiv({ cls: "np-stats-grid" });

    // 2. Charts 2-column sub-grid
    const chartsGrid = rightCol.createDiv({ cls: "np-charts-grid" });

    const chartCard = chartsGrid.createDiv({ cls: "np-section-card" });
    this.trendTitleEl = chartCard.createDiv({ cls: "np-section-title", text: "近 7 天专注趋势" });
    this.chartWrapEl = chartCard.createDiv({ cls: "np-chart-wrap" });

    const rhythmCard = chartsGrid.createDiv({ cls: "np-section-card" });
    const rhythmHead = rhythmCard.createDiv({ cls: "np-section-head" });
    rhythmHead.createDiv({ cls: "np-section-title", text: "专注时段分布" });
    this.rhythmPeakEl = rhythmHead.createSpan({ cls: "np-section-badge" });
    this.rhythmWrapEl = rhythmCard.createDiv({ cls: "np-rhythm-grid" });

    // 3. Distribution + Session Log 2-column sub-grid
    const detailsGrid = rightCol.createDiv({ cls: "np-details-grid" });

    const breakdownCard = detailsGrid.createDiv({ cls: "np-section-card" });
    breakdownCard.createDiv({ cls: "np-section-title", text: "专注分布（目标 / Todo / 文件夹）" });
    this.breakdownWrapEl = breakdownCard.createDiv({ cls: "np-breakdown-list" });

    const logCard = detailsGrid.createDiv({ cls: "np-section-card" });
    this.logTitleEl = logCard.createDiv({ cls: "np-section-title", text: "专注明细" });
    this.logWrapEl = logCard.createDiv({ cls: "np-log-list" });
  }

  private syncAllUi(): void {
    const t = this.service.timer;
    this.syncStatusPill();

    // Update mode theme & pills
    this.timerCardEl?.removeClass("is-pomodoro", "is-pomodoro-break", "is-countdown", "is-stopwatch");
    if (t.mode === "pomodoro" && t.subPhase === "break") {
      this.timerCardEl?.addClass("is-pomodoro-break");
    } else {
      this.timerCardEl?.addClass(`is-${t.mode}`);
    }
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
      const idleLabel =
        t.mode === "pomodoro"
          ? t.subPhase === "break"
            ? "开始组间休息"
            : "开始番茄"
          : t.mode === "countdown"
            ? "开始倒计时"
            : "开始正计时";
      this.primaryBtnEl.createSpan({
        text: t.status === "running" ? "暂停" : t.status === "paused" ? "继续" : idleLabel
      });
    }

    // Right secondary control button
    if (this.rightCtrlBtnEl) {
      this.rightCtrlBtnEl.empty();
      if (t.mode === "stopwatch") {
        this.rightCtrlBtnEl.removeClass("is-hidden");
        setIcon(this.rightCtrlBtnEl, "check");
        this.rightCtrlBtnEl.title = "结束并保存本次专注记录";
        const active = t.status !== "idle" || this.service.getElapsedMs() > 0;
        this.rightCtrlBtnEl.disabled = !active;
        this.rightCtrlBtnEl.toggleClass("is-finish-active", active);
      } else if (t.mode === "pomodoro") {
        this.rightCtrlBtnEl.removeClass("is-hidden");
        setIcon(this.rightCtrlBtnEl, "skip-forward");
        this.rightCtrlBtnEl.title = t.subPhase === "break" ? "跳过休息，直接进入下一组" : "切到下一组";
        this.rightCtrlBtnEl.disabled = false;
        this.rightCtrlBtnEl.removeClass("is-finish-active");
      } else {
        this.rightCtrlBtnEl.addClass("is-hidden");
      }
    }

    // Cycle dots (classic Pomodoro sets)
    if (this.cycleDotsEl) {
      this.cycleDotsEl.empty();
      if (t.mode === "pomodoro") {
        const total = Math.max(1, Math.min(12, t.totalSets));
        const completedSets = t.subPhase === "break" ? t.currentSet - 1 : t.currentSet - 1;
        for (let i = 0; i < total; i++) {
          const isDone = i < completedSets;
          const isCurrent = i === t.currentSet - 1 && t.subPhase === "focus";
          this.cycleDotsEl.createSpan({
            cls: `np-cycle-dot${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}`
          });
        }
      }
    }

    this.renderModeConfig();
    this.renderTargetPill();
    this.syncClockDisplay();
    this.renderStatsAndLog();
  }

  private renderModeConfig(): void {
    const wrap = this.modeConfigEl;
    if (!wrap) return;
    wrap.empty();

    const t = this.service.timer;

    if (t.mode === "pomodoro") {
      const row = wrap.createDiv({ cls: "np-config-row" });
      row.createSpan({ cls: "np-config-label", text: "专注组数" });

      const stepper = row.createDiv({ cls: "np-stepper" });
      const minusBtn = stepper.createEl("button", {
        cls: "np-step-btn",
        attr: { type: "button", title: "减少一组" }
      });
      setIcon(minusBtn, "minus");
      minusBtn.disabled = t.totalSets <= 1;
      minusBtn.addEventListener("click", () => {
        void this.service.setPomodoroSets(t.totalSets - 1);
      });

      stepper.createSpan({ cls: "np-step-val", text: `${t.totalSets} 组` });

      const plusBtn = stepper.createEl("button", {
        cls: "np-step-btn",
        attr: { type: "button", title: "增加一组" }
      });
      setIcon(plusBtn, "plus");
      plusBtn.disabled = t.totalSets >= 12;
      plusBtn.addEventListener("click", () => {
        void this.service.setPomodoroSets(t.totalSets + 1);
      });

      const presets = row.createDiv({ cls: "np-preset-pills" });
      for (const n of [2, 4, 6]) {
        const pBtn = presets.createEl("button", {
          cls: `np-preset-pill${t.totalSets === n ? " is-active" : ""}`,
          attr: { type: "button" },
          text: `${n}组`
        });
        pBtn.addEventListener("click", () => {
          void this.service.setPomodoroSets(n);
        });
      }
      return;
    }

    if (t.mode === "countdown") {
      const row = wrap.createDiv({ cls: "np-config-row" });
      const disabled = t.status !== "idle";

      const presets = row.createDiv({ cls: "np-preset-pills" });
      for (const mins of [25, 45, 60, 90]) {
        const pBtn = presets.createEl("button", {
          cls: `np-preset-pill${t.countdownMinutes === mins ? " is-active" : ""}`,
          attr: { type: "button" },
          text: `${mins}分`
        });
        pBtn.disabled = disabled;
        pBtn.addEventListener("click", () => {
          void this.service.setCountdownMinutes(mins);
        });
      }

      const inputWrap = row.createDiv({ cls: "np-min-input-wrap" });
      const minInput = inputWrap.createEl("input", {
        type: "number",
        cls: "np-min-input",
        value: String(t.countdownMinutes),
        attr: { min: "1", max: "240", title: "自定义倒计时分钟数" }
      });
      minInput.disabled = disabled;
      minInput.addEventListener("change", () => {
        const val = Number.parseInt(minInput.value, 10);
        if (Number.isFinite(val) && val >= 1) {
          void this.service.setCountdownMinutes(val);
        } else {
          minInput.value = String(t.countdownMinutes);
        }
      });
      inputWrap.createSpan({ cls: "np-min-unit", text: "分钟" });
      return;
    }

    // Stopwatch hint
    wrap.createDiv({
      cls: "np-stopwatch-hint",
      text: "正向记录真实专注时长，完成后点击右侧 ✓ 保存到统计"
    });
  }

  private renderTargetPill(): void {
    const wrap = this.targetPillWrapEl;
    if (!wrap) return;
    wrap.empty();
    wrap.removeClass("is-hidden");

    const target = this.service.timer.target ?? null;
    const label = target?.name || this.service.timer.label;
    const hasTarget = Boolean(label);

    const pickBtn = wrap.createEl("button", {
      cls: `np-target-btn${hasTarget ? " has-target" : ""}`,
      attr: { type: "button", title: "点击选择文件夹、Todo 任务或自定义专注目标" }
    });

    const ic = pickBtn.createSpan({ cls: `np-target-ic is-${target?.type ?? "custom"}` });
    setIcon(ic, iconForTarget(target?.type));

    if (target && target.type !== "custom") {
      pickBtn.createSpan({ cls: `np-target-type-chip is-${target.type}`, text: tagLabelForTarget(target.type) });
    }

    pickBtn.createSpan({
      cls: "np-target-text",
      text: hasTarget ? label : "选择长期目标 / Todo / 文件夹进行专注…"
    });

    const chevron = pickBtn.createSpan({ cls: "np-target-chevron" });
    setIcon(chevron, "chevron-right");

    pickBtn.addEventListener("click", () => this.openTargetPicker());

    if (hasTarget) {
      const clearBtn = wrap.createEl("button", {
        cls: "np-target-clear",
        attr: { type: "button", title: "清除当前专注目标" }
      });
      setIcon(clearBtn, "x");
      clearBtn.addEventListener("click", () => {
        void this.service.setTarget(null);
      });
    }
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
    const ratio = this.service.getProgressRatio();

    if (this.timeTextEl) {
      const formatted =
        t.mode === "stopwatch"
          ? formatStopwatch(this.service.getElapsedMs())
          : formatCountdown(this.service.getRemainingMs());
      this.timeTextEl.setText(formatted);
      this.timeTextEl.toggleClass("is-long", formatted.length > 5);
    }
    if (this.ringProgressEl) {
      const offset = RING_CIRCUMFERENCE * (1 - ratio);
      this.ringProgressEl.style.strokeDashoffset = `${offset}`;
    }
    if (this.phaseHintEl) {
      if (t.mode === "pomodoro") {
        const sub =
          t.subPhase === "break"
            ? `组间休息 · 即将第 ${t.currentSet}/${t.totalSets} 组`
            : `第 ${t.currentSet} / ${t.totalSets} 组 · ${
                t.status === "running" ? "专注中" : t.status === "paused" ? "已暂停" : `${this.service.settings.focusMinutes} 分钟`
              }`;
        this.phaseHintEl.setText(sub);
      } else if (t.mode === "countdown") {
        this.phaseHintEl.setText(
          t.status === "running" ? "倒计时专注中" : t.status === "paused" ? "已暂停" : `倒计时 · ${t.countdownMinutes} 分钟`
        );
      } else {
        this.phaseHintEl.setText(
          t.status === "running" ? "正计时专注中" : t.status === "paused" ? "已暂停 · 点 ✓ 可保存" : "准备正计时"
        );
      }
    }
  }

  private renderStatsAndLog(): void {
    const stats = this.service.getDetailedStats(this.statsRange);

    if (this.statsWrapEl) {
      this.statsWrapEl.empty();
      const rangeLabel =
        this.statsRange === "today"
          ? "今日次数"
          : this.statsRange === "week"
            ? "7天次数"
            : this.statsRange === "month"
              ? "30天次数"
              : "累计次数";
      const items = [
        { label: rangeLabel, value: `${stats.rangeCount}`, sub: `活跃 ${stats.activeDays} 天` },
        { label: "专注时长", value: formatMinutesLabel(stats.rangeMinutes), sub: `累计 ${formatMinutesLabel(stats.totalMinutes)}` },
        { label: "日均专注", value: formatMinutesLabel(stats.avgDailyMinutes), sub: this.statsRange === "today" ? "按今日统计" : "平均每日" },
        { label: "连续专注", value: `${stats.streakDays} 天`, sub: `最长 ${stats.bestStreakDays} 天` }
      ];
      for (const it of items) {
        const card = this.statsWrapEl.createDiv({ cls: "np-stat-card" });
        card.createDiv({ cls: "np-stat-val", text: it.value });
        card.createDiv({ cls: "np-stat-label", text: it.label });
        card.createDiv({ cls: "np-stat-sub", text: it.sub });
      }
    }

    if (this.breakdownWrapEl) {
      this.breakdownWrapEl.empty();
      if (stats.targetBreakdown.length === 0) {
        this.breakdownWrapEl.createDiv({
          cls: "np-log-empty",
          text: "当前时间范围暂无专注记录"
        });
      } else {
        for (const item of stats.targetBreakdown) {
          const row = this.breakdownWrapEl.createDiv({ cls: "np-bd-row" });
          const head = row.createDiv({ cls: "np-bd-head" });
          const left = head.createDiv({ cls: "np-bd-left" });
          const ic = left.createSpan({ cls: `np-bd-ic is-${item.type}` });
          setIcon(ic, iconForTarget(item.type));
          left.createSpan({ cls: "np-bd-name", text: item.name });

          head.createSpan({
            cls: "np-bd-meta",
            text: `${formatMinutesLabel(item.minutes)} · ${item.count}次 · ${item.percent}%`
          });

          const track = row.createDiv({ cls: "np-bd-track" });
          const fill = track.createDiv({ cls: `np-bd-fill is-${item.type}` });
          fill.style.width = `${Math.max(4, item.percent)}%`;
        }
      }
    }

    if (this.trendTitleEl) {
      this.trendTitleEl.setText(stats.trendTitle);
    }
    if (this.chartWrapEl) {
      this.chartWrapEl.empty();
      const isDense = stats.trendBars.length > 10;
      this.chartWrapEl.toggleClass("is-dense", isDense);
      this.chartWrapEl.style.gridTemplateColumns = `repeat(${stats.trendBars.length}, minmax(0, 1fr))`;

      const maxMin = Math.max(25, ...stats.trendBars.map((d) => d.minutes));
      for (const bar of stats.trendBars) {
        const col = this.chartWrapEl.createDiv({
          cls: "np-bar-col",
          attr: { title: `${bar.key} · ${bar.minutes} 分钟 (${bar.count} 次)` }
        });
        if (!isDense) {
          col.createDiv({
            cls: "np-bar-val",
            text: bar.minutes > 0 ? `${bar.minutes}m` : ""
          });
        }
        const track = col.createDiv({ cls: "np-bar-track" });
        const fill = track.createDiv({
          cls: `np-bar-fill${bar.isCurrent ? " is-today" : ""}`
        });
        const pct = bar.minutes > 0 ? Math.max(8, Math.round((bar.minutes / maxMin) * 100)) : 0;
        fill.style.height = `${pct}%`;
        col.createDiv({
          cls: `np-bar-label${bar.isCurrent ? " is-today" : ""}`,
          text: bar.label
        });
      }
    }

    if (this.rhythmPeakEl) {
      this.rhythmPeakEl.setText(stats.peakSlotLabel === "—" ? "暂无高峰时段" : `高效时段：${stats.peakSlotLabel}`);
    }
    if (this.rhythmWrapEl) {
      this.rhythmWrapEl.empty();
      const maxSlotMin = Math.max(25, ...stats.timeSlots.map((s) => s.minutes));
      for (const slot of stats.timeSlots) {
        const col = this.rhythmWrapEl.createDiv({
          cls: "np-rhythm-col",
          attr: { title: `${slot.label} (${slot.rangeText}): ${slot.minutes} 分钟 / ${slot.count} 次` }
        });
        col.createDiv({
          cls: "np-bar-val",
          text: slot.minutes > 0 ? `${slot.minutes}m` : ""
        });
        const track = col.createDiv({ cls: "np-rhythm-track" });
        const fill = track.createDiv({ cls: "np-rhythm-fill" });
        const pct = slot.minutes > 0 ? Math.max(10, Math.round((slot.minutes / maxSlotMin) * 100)) : 0;
        fill.style.height = `${pct}%`;
        col.createDiv({ cls: "np-bar-label", text: slot.label });
      }
    }

    if (this.logTitleEl) {
      this.logTitleEl.setText(`专注明细 (${stats.filteredSessions.length})`);
    }
    if (this.logWrapEl) {
      this.logWrapEl.empty();
      const list = stats.filteredSessions.slice(0, 40);
      if (list.length === 0) {
        this.logWrapEl.createDiv({
          cls: "np-log-empty",
          text: "暂无专注记录，点击上方按钮开始专注吧"
        });
        return;
      }

      for (const sess of list) {
        const row = this.logWrapEl.createDiv({ cls: "np-log-row" });
        const tType = sess.target?.type ?? "custom";
        const ic = row.createSpan({ cls: `np-log-ic is-${tType}` });
        setIcon(ic, iconForTarget(tType));

        const info = row.createDiv({ cls: "np-log-info" });
        info.createDiv({
          cls: "np-log-title",
          text: sess.target?.name || sess.label || "自由专注"
        });
        const datePrefix = this.statsRange === "today" ? "" : `${formatShortDate(sess.completedAt)} `;
        info.createDiv({
          cls: "np-log-meta",
          text: `${datePrefix}${formatTimeHm(sess.startedAt)} - ${formatTimeHm(sess.completedAt)} · ${sess.durationMinutes} 分钟`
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
