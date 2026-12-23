import {
  type DashboardAssetCardItem,
  type DashboardAssetsSummary,
  type DashboardBookItem,
  type DashboardBookmarkItem,
  type DashboardData,
  type DashboardFinanceSummary,
  type DashboardGoalItem,
  type DashboardMomentItem,
  type DashboardPomodoroSummary,
  type DashboardTaskItem,
  type HeatmapDayDetail,
  buildActivityHeatmap,
  extractDomain,
  toLocalDateKey,
  todayDateString
} from "../models/dashboard";

export interface NexusSDKLike {
  auth?: { isAuthenticated?: () => boolean };
  sync?: { getConnectionState?: () => string };
  storage: {
    get<T = unknown>(namespace: string, key: string): Promise<T | null>;
    set<T = unknown>(namespace: string, key: string, value: T): Promise<void>;
    list(namespace: string): Promise<Array<{ key: string; value: unknown }>>;
  };
  fileCache?: {
    download(path: string): Promise<void>;
  };
  events?: {
    on(event: string, listener: (payload: { namespace?: string; key?: string }) => void): () => void;
  };
}

export interface VaultActivitySummary {
  noteDates: string[];
  momentDates: string[];
}

export interface DashboardHostAdapter {
  readPluginJson(pluginId: string): Promise<Record<string, unknown> | null>;
  loadRecentMoments(limit: number): Promise<DashboardMomentItem[]>;
  loadVaultActivityDates?(): Promise<VaultActivitySummary>;
}

const WATCHED_NAMESPACES = new Set([
  "nexus-todo",
  "nexus-pomodoro",
  "nexus-reader",
  "bookmarks",
  "nexus-finance",
  "nexus-assets"
]);
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

export class DashboardService {
  private sdk: NexusSDKLike | null = null;
  private unsubStorage: (() => void) | null = null;
  private unsubSync: (() => void) | null = null;
  private listeners = new Set<() => void>();

  constructor(
    private readonly host: DashboardHostAdapter,
    private readonly getSdk: () => NexusSDKLike | null = () =>
      typeof window !== "undefined"
        ? ((window as unknown as { __NEXUS_SDK__?: NexusSDKLike }).__NEXUS_SDK__ ?? null)
        : null,
    private readonly nowFn: () => number = () => Date.now()
  ) {}

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  destroy(): void {
    this.unsubStorage?.();
    this.unsubStorage = null;
    this.unsubSync?.();
    this.unsubSync = null;
    this.listeners.clear();
  }

  tryAttachSdk(): boolean {
    const found = this.getSdk();
    if (!found) return false;
    if (found === this.sdk) return true;
    this.unsubStorage?.();
    this.unsubSync?.();
    this.sdk = found;

    if (found.events) {
      this.unsubStorage = found.events.on("storage:changed", (payload) => {
        if (!payload?.namespace || WATCHED_NAMESPACES.has(payload.namespace)) {
          this.emit();
        }
      });
      this.unsubSync = found.events.on("sync:complete", () => {
        this.emit();
      });
    }
    return true;
  }

  getSyncStatus(): "synced" | "connecting" | "local" {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return "local";
    const conn = this.sdk.sync?.getConnectionState?.();
    if (conn === "connected") return "synced";
    if (conn === "connecting" || conn === "reconnecting") return "connecting";
    return this.sdk.auth?.isAuthenticated?.() ? "synced" : "local";
  }

  async ensureFileDownloaded(path: string): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (this.sdk?.fileCache?.download) {
      await this.sdk.fileCache.download(path);
    }
  }

  /**
   * Lets the user check off a Today task directly on the Home Dashboard,
   * writing straight to Nexus Todo's SDK storage so all devices stay in sync.
   */
  async completeTodoTask(taskId: string): Promise<boolean> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return false;
    const key = `task-${taskId}`;
    const existing = (await this.sdk.storage.get<Record<string, unknown>>("nexus-todo", key)) ?? null;
    if (!existing || existing.deletedAt !== null) return false;
    const now = Math.max(this.nowFn(), (typeof existing.updatedAt === "number" ? existing.updatedAt : 0) + 1);
    const updated = {
      ...existing,
      completed: true,
      completedAt: now,
      updatedAt: now
    };
    await this.sdk.storage.set("nexus-todo", key, updated);
    this.emit();
    return true;
  }

  /**
   * Adds a quick task directly into Nexus Todo's Inbox (due today) from the Home Dashboard.
   */
  async quickAddTodoTask(rawTitle: string): Promise<boolean> {
    const title = rawTitle.trim();
    if (!title) return false;
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return false;
    const now = this.nowFn();
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `id-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const task = {
      id,
      listId: "inbox",
      title,
      notes: "",
      completed: false,
      completedAt: null,
      dueDate: todayDateString(new Date(now)),
      priority: 0,
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    };
    await this.sdk.storage.set("nexus-todo", `task-${id}`, task);
    this.emit();
    return true;
  }

  private async listNamespace(ns: string): Promise<Array<{ key: string; value: unknown }>> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return [];
    try {
      const items = await this.sdk.storage.list(ns);
      return items.filter((e) => !e.key.includes(".conflict-"));
    } catch {
      return [];
    }
  }

  async loadDashboard(): Promise<DashboardData> {
    const nowMs = this.nowFn();
    const todayStr = todayDateString(new Date(nowMs));

    const [
      todoEntries,
      pomoEntries,
      readerEntries,
      bookmarkEntries,
      financeEntries,
      assetsEntries,
      recentMoments,
      vaultActivity
    ] = await Promise.all([
      this.listNamespace("nexus-todo"),
      this.listNamespace("nexus-pomodoro"),
      this.listNamespace("nexus-reader"),
      this.listNamespace("bookmarks"),
      this.listNamespace("nexus-finance"),
      this.listNamespace("nexus-assets"),
      this.host.loadRecentMoments(3).catch(() => []),
      this.host.loadVaultActivityDates?.().catch(() => ({ noteDates: [], momentDates: [] })) ??
        Promise.resolve({ noteDates: [], momentDates: [] })
    ]);

    const heatmapDetail = new Map<string, HeatmapDayDetail>();
    const bump = (dateKey: string, field: keyof HeatmapDayDetail, amount = 1) => {
      if (!dateKey || dateKey.length !== 10) return;
      const cur = heatmapDetail.get(dateKey) ?? { notes: 0, todos: 0, pomodoros: 0, reading: 0, moments: 0 };
      cur[field] += amount;
      heatmapDetail.set(dateKey, cur);
    };

    for (const dk of vaultActivity.noteDates) bump(dk, "notes", 1);
    for (const dk of vaultActivity.momentDates) bump(dk, "moments", 1);

    // --- 1. Pomodoro Aggregation (also computes focus minutes per goal & heatmap) ---
    const focusByGoal = new Map<string, number>();
    const focusByTask = new Map<string, number>();
    const pomodoro = await this.buildPomodoroSummary(pomoEntries, nowMs, focusByGoal, focusByTask, bump);

    // --- 2. Todo & Long-Term Goals Aggregation ---
    const { todayTasks, totalPendingTasks, overdueCount, goals } = await this.buildTodoAndGoals(
      todoEntries,
      todayStr,
      focusByGoal,
      focusByTask,
      bump
    );

    // --- 3. Reader Recent Books ---
    const recentBooks = await this.buildRecentBooks(readerEntries, bump);

    // --- 4. Bookmarks ---
    const bookmarks = await this.buildBookmarks(bookmarkEntries);

    // --- 5. Finance ---
    const finance = await this.buildFinanceSummary(financeEntries, nowMs);

    // --- 6. Long-Term Assets ---
    const assets = await this.buildAssetsSummary(assetsEntries, nowMs);

    const heatmap = buildActivityHeatmap(heatmapDetail, nowMs);

    return {
      syncStatus: this.getSyncStatus(),
      todayTasks,
      totalPendingTasks,
      overdueCount,
      goals,
      pomodoro,
      finance,
      assets,
      recentBooks,
      bookmarks,
      recentMoments,
      heatmap
    };
  }

  private async buildPomodoroSummary(
    entries: Array<{ key: string; value: unknown }>,
    nowMs: number,
    focusByGoal: Map<string, number>,
    focusByTask: Map<string, number>,
    bumpHeatmap: (dateKey: string, field: keyof HeatmapDayDetail, amount?: number) => void
  ): Promise<DashboardPomodoroSummary> {
    let rawTimer: Record<string, unknown> | null = null;
    const rawSessions: Array<Record<string, unknown>> = [];

    for (const e of entries) {
      if (!e.value || typeof e.value !== "object") continue;
      if (e.key === "timer-state") rawTimer = e.value as Record<string, unknown>;
      else if (e.key.startsWith("sess-")) rawSessions.push(e.value as Record<string, unknown>);
    }

    if (!rawTimer && rawSessions.length === 0) {
      const local = await this.host.readPluginJson("nexus-pomodoro");
      if (local) {
        if (local.timer && typeof local.timer === "object") rawTimer = local.timer as Record<string, unknown>;
        if (local.sessions && typeof local.sessions === "object") {
          for (const s of Object.values(local.sessions as Record<string, Record<string, unknown>>)) {
            if (s) rawSessions.push(s);
          }
        }
      }
    }

    const todayKey = toLocalDateKey(nowMs);
    const byDay = new Map<string, { count: number; minutes: number }>();

    for (const s of rawSessions) {
      if (s.deletedAt !== null || typeof s.durationMinutes !== "number" || typeof s.completedAt !== "number") {
        continue;
      }
      const dk = toLocalDateKey(s.completedAt);
      bumpHeatmap(dk, "pomodoros", 1);
      const cur = byDay.get(dk) ?? { count: 0, minutes: 0 };
      cur.count += 1;
      cur.minutes += s.durationMinutes;
      byDay.set(dk, cur);

      const target = s.target as { type?: string; id?: string } | null | undefined;
      if (target?.id) {
        if (target.type === "goal") {
          focusByGoal.set(target.id, (focusByGoal.get(target.id) ?? 0) + s.durationMinutes);
        } else if (target.type === "todo") {
          focusByTask.set(target.id, (focusByTask.get(target.id) ?? 0) + s.durationMinutes);
        }
      }
    }

    const today = byDay.get(todayKey) ?? { count: 0, minutes: 0 };

    // Streak
    let streakDays = 0;
    const cursor = new Date(nowMs);
    cursor.setHours(12, 0, 0, 0);
    if (!byDay.has(toLocalDateKey(cursor.getTime()))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (byDay.has(toLocalDateKey(cursor.getTime()))) {
      streakDays++;
      cursor.setDate(cursor.getDate() - 1);
    }

    // Last 7 days
    let weekMinutes = 0;
    const last7Days: Array<{ label: string; minutes: number; isToday: boolean }> = [];
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(nowMs);
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - offset);
      const dk = toLocalDateKey(d.getTime());
      const mins = byDay.get(dk)?.minutes ?? 0;
      weekMinutes += mins;
      last7Days.push({
        label: offset === 0 ? "今" : WEEKDAYS[d.getDay()] ?? "",
        minutes: mins,
        isToday: offset === 0
      });
    }

    const activeMode =
      rawTimer?.mode === "countdown" || rawTimer?.mode === "stopwatch" ? rawTimer.mode : "pomodoro";
    const activeStatus =
      rawTimer?.status === "running" || rawTimer?.status === "paused" ? rawTimer.status : "idle";

    return {
      todayCount: today.count,
      todayMinutes: today.minutes,
      streakDays,
      weekMinutes,
      activeMode,
      activeStatus,
      activeEndAt: typeof rawTimer?.endAt === "number" ? rawTimer.endAt : null,
      activeStartedAt: typeof rawTimer?.startedAt === "number" ? rawTimer.startedAt : null,
      activeRemainingMs: typeof rawTimer?.remainingMs === "number" ? rawTimer.remainingMs : 0,
      activeElapsedMs: typeof rawTimer?.elapsedMs === "number" ? rawTimer.elapsedMs : 0,
      activeLabel: typeof rawTimer?.label === "string" ? rawTimer.label : "",
      last7Days
    };
  }

  private async buildTodoAndGoals(
    entries: Array<{ key: string; value: unknown }>,
    todayStr: string,
    focusByGoal: Map<string, number>,
    focusByTask: Map<string, number>,
    bumpHeatmap: (dateKey: string, field: keyof HeatmapDayDetail, amount?: number) => void
  ): Promise<{
    todayTasks: DashboardTaskItem[];
    totalPendingTasks: number;
    overdueCount: number;
    goals: DashboardGoalItem[];
  }> {
    const lists = new Map<string, { name: string; color: string }>();
    lists.set("inbox", { name: "收集箱", color: "#6366f1" });
    const rawTasks: Array<Record<string, unknown>> = [];
    const rawGoals: Array<Record<string, unknown>> = [];

    for (const e of entries) {
      if (!e.value || typeof e.value !== "object") continue;
      const v = e.value as Record<string, unknown>;
      if (e.key.startsWith("list-") && v.deletedAt === null && typeof v.id === "string" && typeof v.name === "string") {
        lists.set(v.id, { name: v.name, color: typeof v.color === "string" ? v.color : "#6366f1" });
      } else if (e.key.startsWith("task-")) {
        rawTasks.push(v);
      } else if (e.key.startsWith("goal-")) {
        rawGoals.push(v);
      }
    }

    if (rawTasks.length === 0 && rawGoals.length === 0) {
      const local = await this.host.readPluginJson("nexus-todo");
      if (local) {
        for (const l of Object.values((local.lists as Record<string, Record<string, unknown>>) ?? {})) {
          if (l && l.deletedAt === null && typeof l.id === "string" && typeof l.name === "string") {
            lists.set(l.id, { name: l.name, color: typeof l.color === "string" ? l.color : "#6366f1" });
          }
        }
        for (const t of Object.values((local.tasks as Record<string, Record<string, unknown>>) ?? {})) {
          if (t) rawTasks.push(t);
        }
        for (const g of Object.values((local.goals as Record<string, Record<string, unknown>>) ?? {})) {
          if (g) rawGoals.push(g);
        }
      }
    }

    const goalNameMap = new Map<string, string>();
    const goalTaskStats = new Map<string, { total: number; done: number; taskFocusMin: number }>();

    for (const g of rawGoals) {
      if (g.deletedAt === null && typeof g.id === "string" && typeof g.title === "string") {
        goalNameMap.set(g.id, g.title);
      }
    }

    let totalPendingTasks = 0;
    let overdueCount = 0;
    const candidateTasks: DashboardTaskItem[] = [];

    for (const t of rawTasks) {
      if (t.deletedAt !== null || typeof t.id !== "string" || typeof t.title !== "string") continue;
      const completed = t.completed === true;
      const goalId = typeof t.goalId === "string" && t.goalId ? t.goalId : null;

      if (goalId) {
        const cur = goalTaskStats.get(goalId) ?? { total: 0, done: 0, taskFocusMin: 0 };
        cur.total += 1;
        if (completed) cur.done += 1;
        cur.taskFocusMin += focusByTask.get(t.id) ?? 0;
        goalTaskStats.set(goalId, cur);
      }

      if (completed) {
        if (typeof t.completedAt === "number") {
          bumpHeatmap(toLocalDateKey(t.completedAt), "todos", 1);
        }
        continue;
      }
      totalPendingTasks++;

      const dueDate = typeof t.dueDate === "string" ? t.dueDate : null;
      const isOverdue = Boolean(dueDate && dueDate < todayStr);
      const isToday = Boolean(dueDate && dueDate === todayStr);
      if (isOverdue) overdueCount++;

      // "今日待办" strictly shows tasks due today or overdue (matching Nexus Todo's Today view)
      if (!isToday && !isOverdue) continue;

      const listInfo = lists.get(typeof t.listId === "string" ? t.listId : "inbox") ?? {
        name: "收集箱",
        color: "#6366f1"
      };

      candidateTasks.push({
        id: t.id,
        title: t.title.trim(),
        dueDate,
        priority: typeof t.priority === "number" ? t.priority : 0,
        listName: listInfo.name,
        listColor: listInfo.color,
        goalTitle: goalId ? goalNameMap.get(goalId) ?? null : null,
        isOverdue,
        isToday
      });
    }

    candidateTasks.sort((a, b) => {
      if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      return b.priority - a.priority;
    });

    const goals: DashboardGoalItem[] = [];
    for (const g of rawGoals) {
      if (g.deletedAt !== null || g.archived === true || typeof g.id !== "string" || typeof g.title !== "string") {
        continue;
      }
      const stat = goalTaskStats.get(g.id);
      const totalTasks = stat?.total ?? 0;
      const completedTasks = stat?.done ?? 0;
      const percent =
        totalTasks > 0
          ? Math.round((completedTasks / totalTasks) * 100)
          : typeof g.manualProgress === "number"
            ? Math.max(0, Math.min(100, Math.round(g.manualProgress)))
            : 0;
      const focusMinutes = (focusByGoal.get(g.id) ?? 0) + (stat?.taskFocusMin ?? 0);

      goals.push({
        id: g.id,
        title: g.title.trim(),
        color: typeof g.color === "string" ? g.color : "#10b981",
        targetDate: typeof g.targetDate === "string" ? g.targetDate : null,
        percent,
        completedTasks,
        totalTasks,
        focusMinutes
      });
    }

    return {
      todayTasks: candidateTasks.slice(0, 7),
      totalPendingTasks,
      overdueCount,
      goals: goals.slice(0, 5)
    };
  }

  private async buildRecentBooks(
    entries: Array<{ key: string; value: unknown }>,
    bumpHeatmap: (dateKey: string, field: keyof HeatmapDayDetail, amount?: number) => void
  ): Promise<DashboardBookItem[]> {
    const progMap = new Map<string, Record<string, unknown>>();
    const metaMap = new Map<string, Record<string, unknown>>();

    for (const e of entries) {
      if (!e.value || typeof e.value !== "object") continue;
      const v = e.value as Record<string, unknown>;
      if (e.key.startsWith("prog-") && typeof v.id === "string") {
        progMap.set(v.id, v);
        if (typeof v.lastReadAt === "number" && v.lastReadAt > 0) {
          bumpHeatmap(toLocalDateKey(v.lastReadAt), "reading", 1);
        }
      } else if (e.key.startsWith("meta-") && typeof v.id === "string") {
        metaMap.set(v.id, v);
      } else if (e.key.startsWith("note-") && v.deletedAt === null && typeof v.createdAt === "number") {
        bumpHeatmap(toLocalDateKey(v.createdAt), "reading", 1);
      }
    }

    if (progMap.size === 0 && metaMap.size === 0) {
      const local = await this.host.readPluginJson("nexus-reader");
      if (local) {
        for (const p of Object.values((local.progress as Record<string, Record<string, unknown>>) ?? {})) {
          if (p && typeof p.id === "string") progMap.set(p.id, p);
        }
        for (const m of Object.values((local.metas as Record<string, Record<string, unknown>>) ?? {})) {
          if (m && typeof m.id === "string") metaMap.set(m.id, m);
        }
      }
    }

    const ids = new Set<string>([...progMap.keys(), ...metaMap.keys()]);
    const books: DashboardBookItem[] = [];
    for (const id of ids) {
      const p = progMap.get(id);
      const m = metaMap.get(id);
      const path = (typeof p?.bookPath === "string" && p.bookPath) || (typeof m?.bookPath === "string" ? m.bookPath : "");
      if (!path) continue;
      const rawName = path.split("/").pop()?.replace(/\.(pdf|epub)$/i, "") ?? "未命名书籍";
      const title =
        (typeof m?.title === "string" && m.title.trim()) ||
        (typeof p?.title === "string" && p.title.trim()) ||
        rawName;
      books.push({
        id,
        path,
        title,
        format: path.toLowerCase().endsWith(".pdf") ? "pdf" : "epub",
        coverPath: typeof m?.coverPath === "string" ? m.coverPath : "",
        percent: typeof p?.percent === "number" ? Math.max(0, Math.min(100, p.percent)) : 0,
        lastReadAt: typeof p?.lastReadAt === "number" ? p.lastReadAt : 0
      });
    }

    return books.sort((a, b) => b.lastReadAt - a.lastReadAt || a.title.localeCompare(b.title)).slice(0, 4);
  }

  private async buildBookmarks(entries: Array<{ key: string; value: unknown }>): Promise<DashboardBookmarkItem[]> {
    const raw: Array<Record<string, unknown>> = [];
    for (const e of entries) {
      if (e.key.startsWith("bm-") && e.value && typeof e.value === "object") {
        raw.push(e.value as Record<string, unknown>);
      }
    }

    if (raw.length === 0) {
      const local = await this.host.readPluginJson("nexus-bookmarks");
      if (local?.bookmarks && typeof local.bookmarks === "object") {
        for (const b of Object.values(local.bookmarks as Record<string, Record<string, unknown>>)) {
          if (b) raw.push(b);
        }
      }
    }

    return raw
      .filter((b) => b.deletedAt === null && typeof b.id === "string" && typeof b.url === "string")
      .sort((a, b) => {
        const aBar = a.folderId === "bookmarks-bar" ? 1 : 0;
        const bBar = b.folderId === "bookmarks-bar" ? 1 : 0;
        if (aBar !== bBar) return bBar - aBar;
        return (typeof b.createdAt === "number" ? b.createdAt : 0) - (typeof a.createdAt === "number" ? a.createdAt : 0);
      })
      .slice(0, 8)
      .map((b) => ({
        id: String(b.id),
        title: (typeof b.title === "string" && b.title.trim()) || extractDomain(String(b.url)),
        url: String(b.url),
        faviconUrl: typeof b.faviconUrl === "string" ? b.faviconUrl : "",
        domain: extractDomain(String(b.url))
      }));
  }

  private async buildFinanceSummary(
    entries: Array<{ key: string; value: unknown }>,
    nowMs: number
  ): Promise<DashboardFinanceSummary> {
    const defaultRates: Record<string, number> = {
      CNY: 1,
      USD: 7.25,
      HKD: 0.93,
      JPY: 0.048,
      EUR: 7.85,
      GBP: 9.2,
      SGD: 5.4,
      AUD: 4.75,
      CAD: 5.2,
      USDT: 7.25
    };
    const symbols: Record<string, string> = {
      CNY: "¥",
      USD: "$",
      HKD: "HK$",
      JPY: "JP¥",
      EUR: "€",
      GBP: "£",
      SGD: "S$",
      AUD: "A$",
      CAD: "C$",
      USDT: "₮"
    };

    let baseCurrency = "CNY";
    let rates: Record<string, number> = { ...defaultRates };
    const accounts: Array<Record<string, unknown>> = [];
    const txs: Array<Record<string, unknown>> = [];
    const budgets: Array<Record<string, unknown>> = [];

    for (const e of entries) {
      if (!e.value || typeof e.value !== "object") continue;
      const obj = e.value as Record<string, unknown>;
      if (e.key === "prefs") {
        if (typeof obj.baseCurrency === "string" && obj.baseCurrency) {
          baseCurrency = obj.baseCurrency.toUpperCase();
        }
        if (obj.exchangeRates && typeof obj.exchangeRates === "object") {
          rates = { ...defaultRates, ...(obj.exchangeRates as Record<string, number>) };
        }
      } else if (e.key.startsWith("acc-")) {
        accounts.push(obj);
      } else if (e.key.startsWith("tx-")) {
        txs.push(obj);
      } else if (e.key.startsWith("bgt-")) {
        budgets.push(obj);
      }
    }

    if (accounts.length === 0 && txs.length === 0) {
      const local = await this.host.readPluginJson("nexus-finance");
      if (local) {
        const prefs = local.prefs as Record<string, unknown> | undefined;
        if (typeof prefs?.baseCurrency === "string") baseCurrency = prefs.baseCurrency.toUpperCase();
        if (prefs?.exchangeRates && typeof prefs.exchangeRates === "object") {
          rates = { ...defaultRates, ...(prefs.exchangeRates as Record<string, number>) };
        }
        if (Array.isArray(local.accounts)) accounts.push(...(local.accounts as Array<Record<string, unknown>>));
        if (Array.isArray(local.transactions)) txs.push(...(local.transactions as Array<Record<string, unknown>>));
        if (Array.isArray(local.budgets)) budgets.push(...(local.budgets as Array<Record<string, unknown>>));
      }
    }

    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const toBase = (amount: number, cur: string): number => {
      const from = cur.toUpperCase();
      if (from === baseCurrency) return round2(amount);
      const rFrom = rates[from] ?? 1;
      const rTo = rates[baseCurrency] ?? 1;
      return rTo > 0 ? round2((amount * rFrom) / rTo) : round2(amount);
    };

    const activeAccounts = accounts.filter((a) => !a.deleted && !a.archived && typeof a.id === "string");
    const activeTxs = txs.filter((t) => !t.deleted && typeof t.id === "string");
    const nowDate = new Date(nowMs);
    const monthPrefix = todayDateString(nowDate).slice(0, 7);

    let monthExpense = 0;
    let monthIncome = 0;
    let monthTxCount = 0;
    for (const tx of activeTxs) {
      const dateStr = typeof tx.date === "string" ? tx.date : "";
      if (!dateStr.startsWith(monthPrefix)) continue;
      monthTxCount++;
      const amount = typeof tx.amount === "number" ? tx.amount : 0;
      const cur = typeof tx.currency === "string" ? tx.currency : baseCurrency;
      const rateSnap = typeof tx.rateToBase === "number" ? tx.rateToBase : null;
      const val =
        rateSnap && tx.baseCurrencyAtTx === baseCurrency ? round2(amount * rateSnap) : toBase(amount, cur);
      if (tx.type === "expense") monthExpense += val;
      else if (tx.type === "income") monthIncome += val;
    }
    monthExpense = round2(monthExpense);
    monthIncome = round2(monthIncome);

    // Net Worth
    let netWorth = 0;
    for (const acc of activeAccounts) {
      if (acc.includeInNetWorth === false) continue;
      const id = String(acc.id);
      let bal = typeof acc.initialBalance === "number" ? acc.initialBalance : 0;
      for (const tx of activeTxs) {
        const amt = typeof tx.amount === "number" ? tx.amount : 0;
        if (tx.type === "income" && tx.accountId === id) bal += amt;
        else if (tx.type === "expense" && tx.accountId === id) bal -= amt;
        else if (tx.type === "transfer") {
          if (tx.accountId === id) bal -= amt + (typeof tx.fee === "number" ? tx.fee : 0);
          if (tx.toAccountId === id) bal += typeof tx.toAmount === "number" ? tx.toAmount : amt;
        }
      }
      const cur = typeof acc.currency === "string" ? acc.currency : baseCurrency;
      netWorth += toBase(bal, cur);
    }
    netWorth = round2(netWorth);

    // Total Monthly Budget
    const totalBudget = budgets.find((b) => !b.deleted && b.categoryId === null);
    let budgetLimit: number | null = null;
    let budgetRemaining: number | null = null;
    let budgetPercent = 0;
    let budgetDailyAllowance = 0;
    if (totalBudget && typeof totalBudget.amount === "number" && totalBudget.amount > 0) {
      const bCur = typeof totalBudget.currency === "string" ? totalBudget.currency : baseCurrency;
      budgetLimit = toBase(totalBudget.amount, bCur);
      budgetRemaining = round2(budgetLimit - monthExpense);
      budgetPercent = budgetLimit > 0 ? Math.round((monthExpense / budgetLimit) * 1000) / 10 : 0;
      const daysInMonth = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 0).getDate();
      const remDays = Math.max(1, daysInMonth - nowDate.getDate() + 1);
      budgetDailyAllowance = budgetRemaining > 0 ? round2(budgetRemaining / remDays) : 0;
    }

    return {
      hasData: activeAccounts.length > 0 || activeTxs.length > 0,
      baseCurrency,
      currencySymbol: symbols[baseCurrency] ?? `${baseCurrency} `,
      monthExpense,
      monthIncome,
      monthBalance: round2(monthIncome - monthExpense),
      netWorth,
      budgetLimit,
      budgetRemaining,
      budgetPercent,
      budgetDailyAllowance,
      monthTxCount
    };
  }

  private async buildAssetsSummary(
    entries: Array<{ key: string; value: unknown }>,
    nowMs: number
  ): Promise<DashboardAssetsSummary> {
    const defaultRates: Record<string, number> = {
      CNY: 1,
      USD: 7.25,
      HKD: 0.93,
      JPY: 0.048,
      EUR: 7.85,
      GBP: 9.2,
      SGD: 5.4,
      AUD: 4.75,
      CAD: 5.2
    };
    const symbols: Record<string, string> = {
      CNY: "¥",
      USD: "$",
      HKD: "HK$",
      JPY: "JP¥",
      EUR: "€",
      GBP: "£",
      SGD: "S$",
      AUD: "A$",
      CAD: "C$"
    };

    let baseCurrency = "CNY";
    let rates: Record<string, number> = { ...defaultRates };
    const rawItems: Array<Record<string, unknown>> = [];

    for (const e of entries) {
      if (!e.value || typeof e.value !== "object") continue;
      const obj = e.value as Record<string, unknown>;
      if (e.key === "prefs") {
        if (typeof obj.baseCurrency === "string" && obj.baseCurrency) {
          baseCurrency = obj.baseCurrency.toUpperCase();
        }
        if (obj.exchangeRates && typeof obj.exchangeRates === "object") {
          rates = { ...defaultRates, ...(obj.exchangeRates as Record<string, number>) };
        }
      } else if (e.key.startsWith("item-")) {
        rawItems.push(obj);
      }
    }

    if (rawItems.length === 0) {
      const local = await this.host.readPluginJson("nexus-assets");
      if (local) {
        const prefs = local.prefs as Record<string, unknown> | undefined;
        if (typeof prefs?.baseCurrency === "string") baseCurrency = prefs.baseCurrency.toUpperCase();
        if (prefs?.exchangeRates && typeof prefs.exchangeRates === "object") {
          rates = { ...defaultRates, ...(prefs.exchangeRates as Record<string, number>) };
        }
        if (Array.isArray(local.items)) {
          rawItems.push(...(local.items as Array<Record<string, unknown>>));
        }
      }
    }

    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const toBase = (amount: number, cur: string): number => {
      const from = cur.toUpperCase();
      if (from === baseCurrency) return round2(amount);
      const rf = rates[from] ?? 1;
      const rt = rates[baseCurrency] ?? 1;
      return rt > 0 ? round2((amount * rf) / rt) : round2(amount);
    };

    const todayStr = todayDateString(new Date(nowMs));
    const diffDays = (fromDate: string, toDate: string): number => {
      const [y1, m1, d1] = fromDate.split("-").map(Number);
      const [y2, m2, d2] = toDate.split("-").map(Number);
      const t1 = Date.UTC(y1 || 2026, (m1 || 1) - 1, d1 || 1);
      const t2 = Date.UTC(y2 || 2026, (m2 || 1) - 1, d2 || 1);
      return Math.floor((t2 - t1) / 86_400_000);
    };

    const items = rawItems.filter((i) => !i.deleted && typeof i.id === "string");
    let activeCount = 0;
    let retiredCount = 0;
    let totalActiveValue = 0;
    let totalDailyAmortization = 0;
    const activeCards: Array<DashboardAssetCardItem & { sortVal: number }> = [];

    for (const item of items) {
      const status = item.status === "retired" ? "retired" : "active";
      if (status === "retired") {
        retiredCount++;
        continue;
      }
      activeCount++;
      const cur = typeof item.currency === "string" ? item.currency.toUpperCase() : baseCurrency;
      const price = typeof item.price === "number" ? Math.max(0, item.price) : 0;
      const extraCosts = Array.isArray(item.extraCosts)
        ? (item.extraCosts as Array<{ amount?: number }>).reduce(
            (s, c) => s + (typeof c?.amount === "number" ? c.amount : 0),
            0
          )
        : 0;
      const totalSpent = round2(price + extraCosts);
      const purchaseDate = typeof item.purchaseDate === "string" ? item.purchaseDate : todayStr;
      const daysUsed = Math.max(1, diffDays(purchaseDate, todayStr) + 1);
      const costPerDay = round2(totalSpent / daysUsed);
      const pricingMode = item.pricingMode === "per_use" ? "per_use" : "per_day";
      const useCount = typeof item.useCount === "number" ? Math.max(0, Math.floor(item.useCount)) : 0;
      const costPerUse = useCount > 0 ? round2(totalSpent / useCount) : totalSpent;

      totalActiveValue += toBase(totalSpent, cur);
      totalDailyAmortization += toBase(costPerDay, cur);

      activeCards.push({
        id: String(item.id),
        name: typeof item.name === "string" ? item.name : "未命名物品",
        category: typeof item.category === "string" ? item.category : "其他",
        currency: cur,
        currencySymbol: symbols[cur] ?? `${cur} `,
        primaryCost: pricingMode === "per_use" ? costPerUse : costPerDay,
        primaryUnitLabel: pricingMode === "per_use" ? "/次" : "/天",
        daysUsed,
        useCount,
        pricingMode,
        photoPath: typeof item.photoPath === "string" ? item.photoPath : "",
        photoThumb: typeof item.photoThumb === "string" ? item.photoThumb : "",
        sortVal: toBase(totalSpent, cur)
      });
    }

    const featuredItems: DashboardAssetCardItem[] = activeCards
      .sort((a, b) => (b.photoThumb || b.photoPath ? 1 : 0) - (a.photoThumb || a.photoPath ? 1 : 0) || b.sortVal - a.sortVal)
      .slice(0, 3)
      .map(({ sortVal: _s, ...rest }) => rest);

    return {
      hasData: activeCount > 0 || retiredCount > 0,
      baseCurrency,
      currencySymbol: symbols[baseCurrency] ?? `${baseCurrency} `,
      activeCount,
      retiredCount,
      totalActiveValue: round2(totalActiveValue),
      totalDailyAmortization: round2(totalDailyAmortization),
      featuredItems
    };
  }
}
