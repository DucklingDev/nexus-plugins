export const POMODORO_NAMESPACE = "nexus-pomodoro";
export const TODO_NAMESPACE = "nexus-todo";
export const POMODORO_SCHEMA_VERSION = 3;

export type TimerMode = "pomodoro" | "countdown" | "stopwatch";
export type PomodoroSubPhase = "focus" | "break";
export type TimerStatus = "idle" | "running" | "paused";
export type FocusTargetType = "custom" | "folder" | "todo" | "goal";
export type StatsRange = "today" | "week" | "month" | "all";

export interface FocusTarget {
  type: FocusTargetType;
  /** Folder path, Todo task ID, or custom text */
  id: string;
  /** Display label */
  name: string;
}

export interface TodoTaskOption {
  id: string;
  title: string;
  listName: string;
  listColor: string;
  dueDate: string | null;
  priority: number;
}

export interface TodoGoalOption {
  id: string;
  title: string;
  color: string;
  targetDate: string | null;
  percent: number;
}

export interface PomodoroSettings {
  focusMinutes: number;
  breakMinutes: number;
  pomodoroSets: number;
  countdownMinutes: number;
  autoStartNextSet: boolean;
  soundEnabled: boolean;
  updatedAt: number;
}

export const DEFAULT_POMODORO_SETTINGS: PomodoroSettings = {
  focusMinutes: 25,
  breakMinutes: 5,
  pomodoroSets: 4,
  countdownMinutes: 45,
  autoStartNextSet: true,
  soundEnabled: true,
  updatedAt: 0
};

export interface ActiveTimerState {
  mode: TimerMode;
  status: TimerStatus;
  /** Classic Pomodoro: current sub-phase (focus vs break between sets) */
  subPhase: PomodoroSubPhase;
  /** Classic Pomodoro: total planned sets (e.g. 4) */
  totalSets: number;
  /** Classic Pomodoro: 1-based current set index (1..totalSets) */
  currentSet: number;
  /** Countdown: configured duration in minutes (default 45) */
  countdownMinutes: number;
  /** Total duration of current countdown/pomodoro phase in ms (0 for stopwatch) */
  durationMs: number;
  /** Remaining ms when idle/paused (pomodoro & countdown) */
  remainingMs: number;
  /** Accumulated elapsed ms when paused (stopwatch) */
  elapsedMs: number;
  /** Epoch ms when the current running stretch started */
  startedAt: number | null;
  /** Epoch ms when the original focus session began (for log display & dedup) */
  sessionStartedAt: number | null;
  /** Epoch ms when running pomodoro/countdown phase is scheduled to end */
  endAt: number | null;
  /** Optional focus task label */
  label: string;
  target?: FocusTarget | null;
  updatedAt: number;
}

export interface FocusSession {
  id: string;
  mode: "focus" | TimerMode;
  label: string;
  target?: FocusTarget | null;
  durationMinutes: number;
  startedAt: number;
  completedAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface PomodoroSnapshot {
  schemaVersion: number;
  settings: PomodoroSettings;
  timer: ActiveTimerState;
  sessions: Record<string, FocusSession>;
}

export interface TrendBarItem {
  key: string;
  label: string;
  count: number;
  minutes: number;
  isCurrent: boolean;
}

export interface TargetBreakdownItem {
  key: string;
  type: FocusTargetType;
  name: string;
  count: number;
  minutes: number;
  percent: number;
}

export interface TimeSlotStat {
  label: string;
  rangeText: string;
  count: number;
  minutes: number;
}

export interface DetailedPomodoroStats {
  range: StatsRange;
  rangeCount: number;
  rangeMinutes: number;
  avgDailyMinutes: number;
  activeDays: number;
  todayCount: number;
  todayMinutes: number;
  totalCount: number;
  totalMinutes: number;
  streakDays: number;
  bestStreakDays: number;
  trendTitle: string;
  trendBars: TrendBarItem[];
  targetBreakdown: TargetBreakdownItem[];
  timeSlots: TimeSlotStat[];
  peakSlotLabel: string;
  filteredSessions: FocusSession[];
}

export function nextTimestamp(previous = 0, now = Date.now()): number {
  return Math.max(now, previous + 1);
}

export function sessionStorageKey(id: string): string {
  return `sess-${id}`;
}

export function createDefaultTimerState(
  settings: PomodoroSettings = DEFAULT_POMODORO_SETTINGS,
  mode: TimerMode = "pomodoro"
): ActiveTimerState {
  const focusMs = Math.max(1, settings.focusMinutes) * 60_000;
  const countdownMins = Math.max(1, settings.countdownMinutes);
  const durationMs =
    mode === "pomodoro" ? focusMs : mode === "countdown" ? countdownMins * 60_000 : 0;

  return {
    mode,
    status: "idle",
    subPhase: "focus",
    totalSets: Math.max(1, settings.pomodoroSets),
    currentSet: 1,
    countdownMinutes: countdownMins,
    durationMs,
    remainingMs: durationMs,
    elapsedMs: 0,
    startedAt: null,
    sessionStartedAt: null,
    endAt: null,
    label: "",
    target: null,
    updatedAt: 0
  };
}

export function isTimerMode(val: unknown): val is TimerMode {
  return val === "pomodoro" || val === "countdown" || val === "stopwatch";
}

export function isActiveTimerState(val: unknown): val is ActiveTimerState {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;
  return (
    isTimerMode(o.mode) &&
    (o.status === "idle" || o.status === "running" || o.status === "paused") &&
    (o.subPhase === "focus" || o.subPhase === "break") &&
    typeof o.totalSets === "number" &&
    typeof o.currentSet === "number" &&
    typeof o.countdownMinutes === "number" &&
    typeof o.durationMs === "number" &&
    typeof o.remainingMs === "number" &&
    typeof o.elapsedMs === "number" &&
    typeof o.updatedAt === "number"
  );
}

export function isFocusSession(val: unknown): val is FocusSession {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    (o.mode === "focus" || isTimerMode(o.mode)) &&
    typeof o.durationMinutes === "number" &&
    typeof o.completedAt === "number" &&
    typeof o.updatedAt === "number" &&
    (o.deletedAt === null || typeof o.deletedAt === "number")
  );
}

export function isPomodoroSettings(val: unknown): val is PomodoroSettings {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;
  return (
    typeof o.focusMinutes === "number" &&
    typeof o.countdownMinutes === "number" &&
    typeof o.pomodoroSets === "number" &&
    typeof o.updatedAt === "number"
  );
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatStopwatch(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function toLocalDateKey(epochMs: number): string {
  const d = new Date(epochMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function toLocalMonthKey(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function formatTimeHm(epochMs: number): string {
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatShortDate(epochMs: number, now = Date.now()): string {
  const key = toLocalDateKey(epochMs);
  if (key === toLocalDateKey(now)) return "今天";
  const yest = new Date(now);
  yest.setDate(yest.getDate() - 1);
  if (key === toLocalDateKey(yest.getTime())) return "昨天";
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatMinutesLabel(totalMinutes: number): string {
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m === 0 ? `${h} 小时` : `${h}h ${m}m`;
}

export function modeTitle(mode: TimerMode): string {
  if (mode === "countdown") return "倒计时";
  if (mode === "stopwatch") return "正计时";
  return "番茄计时";
}

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

function startOfDayMs(epochMs: number): number {
  const d = new Date(epochMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function computeBestStreak(dayKeys: Set<string>): number {
  if (dayKeys.size === 0) return 0;
  const sorted = Array.from(dayKeys).sort();
  let best = 1;
  let cur = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = new Date(`${sorted[i - 1]}T12:00:00`).getTime();
    const next = new Date(`${sorted[i]}T12:00:00`).getTime();
    const diffDays = Math.round((next - prev) / 86_400_000);
    if (diffDays === 1) {
      cur++;
      if (cur > best) best = cur;
    } else if (diffDays > 1) {
      cur = 1;
    }
  }
  return best;
}

export function computeDetailedStats(
  sessions: FocusSession[],
  range: StatsRange = "today",
  now = Date.now()
): DetailedPomodoroStats {
  const active = sessions
    .filter((s) => s.deletedAt === null)
    .sort((a, b) => b.completedAt - a.completedAt);

  const todayKey = toLocalDateKey(now);
  const todayStart = startOfDayMs(now);

  let rangeStart = 0;
  let spanDays = 1;
  if (range === "today") {
    rangeStart = todayStart;
    spanDays = 1;
  } else if (range === "week") {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - 6);
    rangeStart = d.getTime();
    spanDays = 7;
  } else if (range === "month") {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - 29);
    rangeStart = d.getTime();
    spanDays = 30;
  }

  const byDayAll = new Map<string, { count: number; minutes: number }>();
  const byMonthAll = new Map<string, { count: number; minutes: number }>();
  let totalCount = 0;
  let totalMinutes = 0;

  for (const s of active) {
    totalCount++;
    totalMinutes += s.durationMinutes;
    const dk = toLocalDateKey(s.completedAt);
    const dBucket = byDayAll.get(dk) ?? { count: 0, minutes: 0 };
    dBucket.count += 1;
    dBucket.minutes += s.durationMinutes;
    byDayAll.set(dk, dBucket);

    const mk = toLocalMonthKey(s.completedAt);
    const mBucket = byMonthAll.get(mk) ?? { count: 0, minutes: 0 };
    mBucket.count += 1;
    mBucket.minutes += s.durationMinutes;
    byMonthAll.set(mk, mBucket);
  }

  const today = byDayAll.get(todayKey) ?? { count: 0, minutes: 0 };

  let streakDays = 0;
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  if (!byDayAll.has(toLocalDateKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (byDayAll.has(toLocalDateKey(cursor.getTime()))) {
    streakDays++;
    cursor.setDate(cursor.getDate() - 1);
  }
  const bestStreakDays = Math.max(streakDays, computeBestStreak(new Set(byDayAll.keys())));

  const filteredSessions =
    range === "all" ? active : active.filter((s) => s.completedAt >= rangeStart);

  let rangeCount = 0;
  let rangeMinutes = 0;
  const activeRangeDays = new Set<string>();
  const targetMap = new Map<string, { type: FocusTargetType; name: string; count: number; minutes: number }>();

  const timeSlots: TimeSlotStat[] = [
    { label: "深夜", rangeText: "00-06", count: 0, minutes: 0 },
    { label: "早晨", rangeText: "06-09", count: 0, minutes: 0 },
    { label: "上午", rangeText: "09-12", count: 0, minutes: 0 },
    { label: "午间", rangeText: "12-14", count: 0, minutes: 0 },
    { label: "下午", rangeText: "14-18", count: 0, minutes: 0 },
    { label: "晚上", rangeText: "18-22", count: 0, minutes: 0 },
    { label: "夜间", rangeText: "22-24", count: 0, minutes: 0 }
  ];

  for (const s of filteredSessions) {
    rangeCount++;
    rangeMinutes += s.durationMinutes;
    activeRangeDays.add(toLocalDateKey(s.completedAt));

    const tType: FocusTargetType = s.target?.type ?? "custom";
    const tName = (s.target?.name || s.label || "自由专注").trim();
    const tKey = `${tType}:${s.target?.id || tName}`;
    const tb = targetMap.get(tKey) ?? { type: tType, name: tName, count: 0, minutes: 0 };
    tb.count += 1;
    tb.minutes += s.durationMinutes;
    targetMap.set(tKey, tb);

    const hr = new Date(s.startedAt || s.completedAt).getHours();
    const slotIdx =
      hr < 6 ? 0 : hr < 9 ? 1 : hr < 12 ? 2 : hr < 14 ? 3 : hr < 18 ? 4 : hr < 22 ? 5 : 6;
    timeSlots[slotIdx]!.count += 1;
    timeSlots[slotIdx]!.minutes += s.durationMinutes;
  }

  const effectiveDays =
    range === "all" ? Math.max(1, activeRangeDays.size) : Math.max(1, spanDays);
  const avgDailyMinutes = Math.round(rangeMinutes / effectiveDays);

  const targetBreakdown: TargetBreakdownItem[] = Array.from(targetMap.entries())
    .map(([key, item]) => ({
      key,
      ...item,
      percent: rangeMinutes > 0 ? Math.round((item.minutes / rangeMinutes) * 100) : 0
    }))
    .sort((a, b) => b.minutes - a.minutes || b.count - a.count)
    .slice(0, 8);

  let peakSlotLabel = "—";
  let peakMinutes = 0;
  for (const slot of timeSlots) {
    if (slot.minutes > peakMinutes) {
      peakMinutes = slot.minutes;
      peakSlotLabel = `${slot.label} (${slot.rangeText})`;
    }
  }

  const trendBars: TrendBarItem[] = [];
  let trendTitle = "近 7 天专注趋势";

  if (range === "month") {
    trendTitle = "近 30 天专注趋势";
    for (let offset = 29; offset >= 0; offset--) {
      const d = new Date(now);
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - offset);
      const dk = toLocalDateKey(d.getTime());
      const b = byDayAll.get(dk) ?? { count: 0, minutes: 0 };
      const showLabel = offset === 0 ? "今" : offset % 5 === 0 ? `${d.getDate()}` : "";
      trendBars.push({
        key: dk,
        label: showLabel,
        count: b.count,
        minutes: b.minutes,
        isCurrent: offset === 0
      });
    }
  } else if (range === "all") {
    trendTitle = "近 6 个月专注趋势";
    const curMonthKey = toLocalMonthKey(now);
    for (let offset = 5; offset >= 0; offset--) {
      const d = new Date(now);
      d.setDate(1);
      d.setHours(12, 0, 0, 0);
      d.setMonth(d.getMonth() - offset);
      const mk = toLocalMonthKey(d.getTime());
      const b = byMonthAll.get(mk) ?? { count: 0, minutes: 0 };
      trendBars.push({
        key: mk,
        label: `${d.getMonth() + 1}月`,
        count: b.count,
        minutes: b.minutes,
        isCurrent: mk === curMonthKey
      });
    }
  } else {
    trendTitle = "近 7 天专注趋势";
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(now);
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - offset);
      const dk = toLocalDateKey(d.getTime());
      const b = byDayAll.get(dk) ?? { count: 0, minutes: 0 };
      trendBars.push({
        key: dk,
        label: offset === 0 ? "今天" : `周${WEEKDAY_LABELS[d.getDay()] ?? ""}`,
        count: b.count,
        minutes: b.minutes,
        isCurrent: offset === 0
      });
    }
  }

  return {
    range,
    rangeCount,
    rangeMinutes,
    avgDailyMinutes,
    activeDays: activeRangeDays.size,
    todayCount: today.count,
    todayMinutes: today.minutes,
    totalCount,
    totalMinutes,
    streakDays,
    bestStreakDays,
    trendTitle,
    trendBars,
    targetBreakdown,
    timeSlots,
    peakSlotLabel,
    filteredSessions
  };
}
