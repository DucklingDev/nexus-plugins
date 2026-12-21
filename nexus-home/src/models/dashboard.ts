export interface HomeSettings {
  openOnStartup: boolean;
  displayName: string;
  inboxMomentsFolder: string;
}

export const DEFAULT_HOME_SETTINGS: HomeSettings = {
  openOnStartup: false,
  displayName: "",
  inboxMomentsFolder: "Nexus/Inbox/Moments"
};

export interface DashboardTaskItem {
  id: string;
  title: string;
  dueDate: string | null;
  priority: number;
  listName: string;
  listColor: string;
  goalTitle: string | null;
  isOverdue: boolean;
  isToday: boolean;
}

export interface DashboardGoalItem {
  id: string;
  title: string;
  color: string;
  targetDate: string | null;
  percent: number;
  completedTasks: number;
  totalTasks: number;
  focusMinutes: number;
}

export interface DashboardPomodoroSummary {
  todayCount: number;
  todayMinutes: number;
  streakDays: number;
  weekMinutes: number;
  activeMode: "pomodoro" | "countdown" | "stopwatch";
  activeStatus: "idle" | "running" | "paused";
  activeEndAt: number | null;
  activeStartedAt: number | null;
  activeRemainingMs: number;
  activeElapsedMs: number;
  activeLabel: string;
  last7Days: Array<{ label: string; minutes: number; isToday: boolean }>;
}

export interface DashboardBookItem {
  id: string;
  path: string;
  title: string;
  format: "pdf" | "epub";
  coverPath: string;
  percent: number;
  lastReadAt: number;
}

export interface DashboardBookmarkItem {
  id: string;
  title: string;
  url: string;
  faviconUrl: string;
  domain: string;
}

export interface DashboardMomentItem {
  path: string;
  text: string;
  createdAt: number;
  locationName: string;
  firstImagePath: string;
  imageCount: number;
}

export interface DashboardData {
  syncStatus: "synced" | "connecting" | "local";
  todayTasks: DashboardTaskItem[];
  totalPendingTasks: number;
  overdueCount: number;
  goals: DashboardGoalItem[];
  pomodoro: DashboardPomodoroSummary;
  recentBooks: DashboardBookItem[];
  bookmarks: DashboardBookmarkItem[];
  recentMoments: DashboardMomentItem[];
}

export function todayDateString(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function toLocalDateKey(epochMs: number): string {
  return todayDateString(new Date(epochMs));
}

export function formatMinutesLabel(minutes: number): string {
  if (minutes <= 0) return "0 分钟";
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} 小时` : `${h}h ${m}m`;
}

export function formatClockMs(ms: number, isStopwatch: boolean): string {
  const totalSeconds = Math.max(0, isStopwatch ? Math.floor(ms / 1000) : Math.ceil(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function greetingForHour(hour: number): string {
  if (hour < 6) return "夜深了，注意休息";
  if (hour < 11) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

export function formatDateHeader(now = new Date()): string {
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()] ?? ""}`;
}

export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function formatRelativeMomentTime(epochMs: number, now = Date.now()): string {
  const diffMin = Math.max(0, Math.floor((now - epochMs) / 60_000));
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
