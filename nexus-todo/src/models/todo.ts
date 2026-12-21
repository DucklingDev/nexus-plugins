export const TODO_NAMESPACE = "nexus-todo";
export const POMODORO_NAMESPACE = "nexus-pomodoro";
export const INBOX_LIST_ID = "inbox";
export const SCHEMA_VERSION = 2;

export type TaskPriority = 0 | 1 | 2 | 3; // 0: 无, 1: 低, 2: 中, 3: 高

export interface TodoList {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface TodoGoal {
  id: string;
  title: string;
  notes: string;
  color: string;
  /** Optional target deadline YYYY-MM-DD */
  targetDate: string | null;
  /** Manual progress 0..100 used when no Todo tasks are linked */
  manualProgress: number;
  /** Custom drag-and-drop order of linked subtask IDs */
  taskOrder?: string[];
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface TodoTask {
  id: string;
  listId: string;
  goalId?: string | null;
  title: string;
  notes: string;
  images?: string[];
  completed: boolean;
  completedAt: number | null;
  /** Local date string YYYY-MM-DD or null */
  dueDate: string | null;
  priority: TaskPriority;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface TodoSnapshot {
  schemaVersion: number;
  lists: Record<string, TodoList>;
  tasks: Record<string, TodoTask>;
  goals?: Record<string, TodoGoal>;
}

export type SmartViewId = "today" | "inbox" | "upcoming" | "goals" | "all" | "completed";
export type ActiveNavId = SmartViewId | `list:${string}`;

export const LIST_COLORS = [
  "#6366f1", // indigo
  "#0ea5e9", // sky
  "#10b981", // emerald
  "#f59e0b", // amber
  "#ef4444", // red
  "#ec4899", // pink
  "#8b5cf6"  // violet
];

export const PRIORITY_LABELS: Record<TaskPriority, string> = {
  0: "无优先级",
  1: "低",
  2: "中",
  3: "高"
};

export function createUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function nextTimestamp(previous?: number): number {
  return Math.max(Date.now(), (previous ?? 0) + 1);
}

export function todayDateString(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isValidDateString(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

function buildValidDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Extracts a due date from natural text inside a task title (e.g. "注销公司 公式 12-21",
 * "12月21日", "2027-01-05", "今天", "明天", "后天") and strips the matched token cleanly.
 */
export function parseTaskDateFromTitle(
  rawTitle: string,
  now = new Date()
): { title: string; dueDate: string | null } {
  const original = rawTitle.trim();
  if (!original) return { title: "", dueDate: null };

  const currentYear = now.getFullYear();

  const patterns: Array<{
    regex: RegExp;
    resolve: (m: RegExpMatchArray) => string | null;
  }> = [
    // 1. Full YYYY-MM-DD or YYYY/MM/DD or YYYY年MM月DD日(号)
    {
      regex: /(?:^|[\s,，;；])(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?(?=$|[\s,，;；])/,
      resolve: (m) => buildValidDate(Number(m[1]), Number(m[2]), Number(m[3]))
    },
    // 2. Chinese M月D日 / M月D号 (current year)
    {
      regex: /(?:^|[\s,，;；])(\d{1,2})月(\d{1,2})[日号](?=$|[\s,，;；])/,
      resolve: (m) => buildValidDate(currentYear, Number(m[1]), Number(m[2]))
    },
    // 3. M-D or M/D or M.D (current year, e.g. "注销公司 公式 12-21")
    {
      regex: /(?:^|[\s,，;；])(\d{1,2})[-/.](\d{1,2})(?=$|[\s,，;；])/,
      resolve: (m) => buildValidDate(currentYear, Number(m[1]), Number(m[2]))
    },
    // 4. Relative Chinese keywords at token boundary
    {
      regex: /(?:^|[\s,，;；])(今天|明天|后天)(?=$|[\s,，;；])/,
      resolve: (m) => {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        if (m[1] === "明天") d.setDate(d.getDate() + 1);
        else if (m[1] === "后天") d.setDate(d.getDate() + 2);
        return todayDateString(d);
      }
    }
  ];

  for (const { regex, resolve } of patterns) {
    const match = original.match(regex);
    if (!match || match.index === undefined) continue;
    const dueDate = resolve(match);
    if (!dueDate) continue;

    const before = original.slice(0, match.index);
    const after = original.slice(match.index + match[0].length);
    const cleaned = `${before} ${after}`.replace(/\s+/g, " ").trim();
    return {
      title: cleaned || original,
      dueDate
    };
  }

  return { title: original, dueDate: null };
}

export function formatDueDateLabel(dueDate: string | null, today = todayDateString()): {
  label: string;
  status: "overdue" | "today" | "tomorrow" | "upcoming" | "none";
} {
  if (!dueDate) return { label: "", status: "none" };
  const sameYear = dueDate.slice(0, 4) === today.slice(0, 4);
  const displayDate = sameYear ? dueDate.slice(5) : dueDate;
  if (dueDate < today) {
    return { label: `已逾期 · ${displayDate}`, status: "overdue" };
  }
  if (dueDate === today) {
    return { label: "今天", status: "today" };
  }
  const t = new Date(`${today}T00:00:00`);
  t.setDate(t.getDate() + 1);
  if (dueDate === todayDateString(t)) {
    return { label: "明天", status: "tomorrow" };
  }
  return { label: displayDate, status: "upcoming" };
}

export function isTodoList(v: unknown): v is TodoList {
  const o = v as TodoList;
  return (
    Boolean(o) &&
    typeof o.id === "string" &&
    typeof o.name === "string" &&
    typeof o.createdAt === "number" &&
    typeof o.updatedAt === "number" &&
    (o.deletedAt === null || typeof o.deletedAt === "number")
  );
}

export function isTodoTask(v: unknown): v is TodoTask {
  const o = v as TodoTask;
  return (
    Boolean(o) &&
    typeof o.id === "string" &&
    typeof o.listId === "string" &&
    typeof o.title === "string" &&
    typeof o.completed === "boolean" &&
    typeof o.createdAt === "number" &&
    typeof o.updatedAt === "number" &&
    (o.deletedAt === null || typeof o.deletedAt === "number")
  );
}

export function isTodoGoal(v: unknown): v is TodoGoal {
  const o = v as TodoGoal;
  return (
    Boolean(o) &&
    typeof o.id === "string" &&
    typeof o.title === "string" &&
    typeof o.createdAt === "number" &&
    typeof o.updatedAt === "number" &&
    (o.deletedAt === null || typeof o.deletedAt === "number")
  );
}

export function taskStorageKey(id: string): string {
  return `task-${id}`;
}

export function listStorageKey(id: string): string {
  return `list-${id}`;
}

export function goalStorageKey(id: string): string {
  return `goal-${id}`;
}

export function formatFocusMinutes(minutes: number): string {
  if (minutes <= 0) return "";
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} 小时` : `${h}h ${m}m`;
}
