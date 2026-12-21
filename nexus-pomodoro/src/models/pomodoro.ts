export const POMODORO_NAMESPACE = "nexus-pomodoro";
export const POMODORO_SCHEMA_VERSION = 1;

export type PomodoroMode = "focus" | "shortBreak" | "longBreak";
export type TimerStatus = "idle" | "running" | "paused";

export interface PomodoroSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  longBreakInterval: number;
  autoStartBreak: boolean;
  autoStartFocus: boolean;
  soundEnabled: boolean;
  updatedAt: number;
}

export const DEFAULT_POMODORO_SETTINGS: PomodoroSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  longBreakInterval: 4,
  autoStartBreak: false,
  autoStartFocus: false,
  soundEnabled: true,
  updatedAt: 0
};

export interface ActiveTimerState {
  mode: PomodoroMode;
  status: TimerStatus;
  /** Total duration of current phase in milliseconds */
  durationMs: number;
  /** Remaining duration in milliseconds when idle or paused */
  remainingMs: number;
  /** Epoch ms when the running phase started */
  startedAt: number | null;
  /** Epoch ms when the running phase is scheduled to end */
  endAt: number | null;
  /** Optional focus task label */
  label: string;
  /** Completed focus count inside current long-break cycle (0..longBreakInterval-1) */
  cycleCount: number;
  updatedAt: number;
}

export interface FocusSession {
  id: string;
  mode: "focus";
  label: string;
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

export interface DailyFocusStat {
  dateKey: string; // YYYY-MM-DD
  label: string; // e.g. 周一 / 今天
  count: number;
  minutes: number;
}

export interface PomodoroStats {
  todayCount: number;
  todayMinutes: number;
  totalCount: number;
  totalMinutes: number;
  streakDays: number;
  last7Days: DailyFocusStat[];
}

export function createUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function nextTimestamp(previous = 0, now = Date.now()): number {
  return Math.max(now, previous + 1);
}

export function sessionStorageKey(id: string): string {
  return `sess-${id}`;
}

export function modeDurationMs(mode: PomodoroMode, settings: PomodoroSettings): number {
  if (mode === "shortBreak") return Math.max(1, settings.shortBreakMinutes) * 60_000;
  if (mode === "longBreak") return Math.max(1, settings.longBreakMinutes) * 60_000;
  return Math.max(1, settings.focusMinutes) * 60_000;
}

export function createDefaultTimerState(settings: PomodoroSettings = DEFAULT_POMODORO_SETTINGS): ActiveTimerState {
  const durationMs = modeDurationMs("focus", settings);
  return {
    mode: "focus",
    status: "idle",
    durationMs,
    remainingMs: durationMs,
    startedAt: null,
    endAt: null,
    label: "",
    cycleCount: 0,
    updatedAt: 0
  };
}

export function isPomodoroMode(val: unknown): val is PomodoroMode {
  return val === "focus" || val === "shortBreak" || val === "longBreak";
}

export function isActiveTimerState(val: unknown): val is ActiveTimerState {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;
  return (
    isPomodoroMode(o.mode) &&
    (o.status === "idle" || o.status === "running" || o.status === "paused") &&
    typeof o.durationMs === "number" &&
    typeof o.remainingMs === "number" &&
    typeof o.updatedAt === "number"
  );
}

export function isFocusSession(val: unknown): val is FocusSession {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    o.mode === "focus" &&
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
    typeof o.shortBreakMinutes === "number" &&
    typeof o.longBreakMinutes === "number" &&
    typeof o.updatedAt === "number"
  );
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function toLocalDateKey(epochMs: number): string {
  const d = new Date(epochMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatTimeHm(epochMs: number): string {
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatMinutesLabel(totalMinutes: number): string {
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m === 0 ? `${h} 小时` : `${h}h ${m}m`;
}

export function modeTitle(mode: PomodoroMode): string {
  if (mode === "shortBreak") return "短休息";
  if (mode === "longBreak") return "长休息";
  return "专注";
}

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

export function computePomodoroStats(sessions: FocusSession[], now = Date.now()): PomodoroStats {
  const active = sessions.filter((s) => s.deletedAt === null);
  const todayKey = toLocalDateKey(now);

  const byDay = new Map<string, { count: number; minutes: number }>();
  let totalCount = 0;
  let totalMinutes = 0;

  for (const s of active) {
    totalCount++;
    totalMinutes += s.durationMinutes;
    const key = toLocalDateKey(s.completedAt);
    const cur = byDay.get(key) ?? { count: 0, minutes: 0 };
    cur.count += 1;
    cur.minutes += s.durationMinutes;
    byDay.set(key, cur);
  }

  const today = byDay.get(todayKey) ?? { count: 0, minutes: 0 };

  // Compute consecutive streak days (starting from today, or yesterday if today has 0 yet)
  let streakDays = 0;
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  if (!byDay.has(toLocalDateKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (byDay.has(toLocalDateKey(cursor.getTime()))) {
    streakDays++;
    cursor.setDate(cursor.getDate() - 1);
  }

  // Last 7 days bar data (oldest -> today)
  const last7Days: DailyFocusStat[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(now);
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    const key = toLocalDateKey(d.getTime());
    const bucket = byDay.get(key) ?? { count: 0, minutes: 0 };
    last7Days.push({
      dateKey: key,
      label: offset === 0 ? "今天" : `周${WEEKDAY_LABELS[d.getDay()] ?? ""}`,
      count: bucket.count,
      minutes: bucket.minutes
    });
  }

  return {
    todayCount: today.count,
    todayMinutes: today.minutes,
    totalCount,
    totalMinutes,
    streakDays,
    last7Days
  };
}
