import {
  type ActiveNavId,
  INBOX_LIST_ID,
  LIST_COLORS,
  POMODORO_NAMESPACE,
  SCHEMA_VERSION,
  TODO_NAMESPACE,
  type TaskPriority,
  type TodoGoal,
  type TodoList,
  type TodoSnapshot,
  type TodoTask,
  createUuid,
  goalStorageKey,
  isTodoGoal,
  isTodoList,
  isTodoTask,
  isValidDateString,
  listStorageKey,
  nextTimestamp,
  taskStorageKey,
  todayDateString
} from "../models/todo";

export interface LocalSnapshotStore {
  load(): Promise<TodoSnapshot | null>;
  save(snapshot: TodoSnapshot): Promise<void>;
}

export interface NexusSDKLike {
  auth?: { isAuthenticated?: () => boolean };
  sync?: { getConnectionState?: () => string };
  storage: {
    get<T = unknown>(namespace: string, key: string): Promise<T | null>;
    set<T = unknown>(namespace: string, key: string, value: T): Promise<void>;
    list(namespace: string): Promise<Array<{ key: string; value: unknown }>>;
  };
  events?: {
    on(event: string, listener: (payload: { namespace?: string; key?: string }) => void): () => void;
  };
}

export type SyncStatus = "synced" | "connecting" | "local";

export interface CreateTaskInput {
  title: string;
  listId?: string;
  goalId?: string | null;
  notes?: string;
  images?: string[];
  dueDate?: string | null;
  priority?: TaskPriority;
}

export interface UpdateTaskInput {
  title?: string;
  listId?: string;
  goalId?: string | null;
  notes?: string;
  images?: string[];
  dueDate?: string | null;
  priority?: TaskPriority;
  completed?: boolean;
}

export interface CreateGoalInput {
  title: string;
  notes?: string;
  color?: string;
  targetDate?: string | null;
  manualProgress?: number;
}

export interface UpdateGoalInput {
  title?: string;
  notes?: string;
  color?: string;
  targetDate?: string | null;
  manualProgress?: number;
  archived?: boolean;
}

export interface GoalProgressInfo {
  percent: number;
  completedTasks: number;
  totalTasks: number;
  isAuto: boolean;
}

export class TodoService {
  private lists = new Map<string, TodoList>();
  private tasks = new Map<string, TodoTask>();
  private goals = new Map<string, TodoGoal>();
  private pomodoroFocusByGoal = new Map<string, number>();
  private pomodoroFocusByTask = new Map<string, number>();
  private dataListeners = new Set<() => void>();
  private statusListeners = new Set<() => void>();
  private sdk: NexusSDKLike | null = null;
  private unsubSdkEvent: (() => void) | null = null;
  private unsubSyncComplete: (() => void) | null = null;
  private syncStatus: SyncStatus = "local";
  private syncing = false;
  private pendingSync = false;

  constructor(
    private readonly localStore: LocalSnapshotStore,
    private readonly getSdk: () => NexusSDKLike | null = () =>
      (typeof window !== "undefined"
        ? ((window as unknown as { __NEXUS_SDK__?: NexusSDKLike }).__NEXUS_SDK__ ?? null)
        : null)
  ) {}

  async init(): Promise<void> {
    const saved = await this.localStore.load();
    if (saved) {
      for (const l of Object.values(saved.lists ?? {})) {
        if (isTodoList(l)) this.lists.set(l.id, l);
      }
      for (const t of Object.values(saved.tasks ?? {})) {
        if (isTodoTask(t)) this.tasks.set(t.id, t);
      }
      for (const g of Object.values(saved.goals ?? {})) {
        if (isTodoGoal(g)) this.goals.set(g.id, g);
      }
    }
    this.tryAttachSdk();
    if (this.sdk) {
      await this.syncFromSdk(true);
    }
  }

  destroy(): void {
    this.unsubSdkEvent?.();
    this.unsubSdkEvent = null;
    this.unsubSyncComplete?.();
    this.unsubSyncComplete = null;
    this.dataListeners.clear();
    this.statusListeners.clear();
  }

  subscribe(listener: () => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  getSyncStatus(): SyncStatus {
    return this.syncStatus;
  }

  private emitData(): void {
    for (const cb of this.dataListeners) cb();
  }

  private setSyncStatus(next: SyncStatus): void {
    if (this.syncStatus === next) return;
    this.syncStatus = next;
    for (const cb of this.statusListeners) cb();
  }

  tryAttachSdk(): boolean {
    const found = this.getSdk();
    if (!found) {
      this.setSyncStatus("local");
      return false;
    }
    if (found === this.sdk) {
      this.refreshStatusFromSdk();
      return true;
    }
    this.unsubSdkEvent?.();
    this.unsubSyncComplete?.();
    this.sdk = found;
    this.refreshStatusFromSdk();
    if (found.events) {
      this.unsubSdkEvent = found.events.on("storage:changed", (payload) => {
        if (payload?.namespace === TODO_NAMESPACE) {
          void this.syncFromSdk(true);
        } else if (payload?.namespace === POMODORO_NAMESPACE) {
          void this.refreshPomodoroStats();
        }
      });
      this.unsubSyncComplete = found.events.on("sync:complete", () => {
        void this.syncFromSdk(true);
      });
    }
    return true;
  }

  private refreshStatusFromSdk(): void {
    if (!this.sdk) {
      this.setSyncStatus("local");
      return;
    }
    const conn = this.sdk.sync?.getConnectionState?.();
    if (conn === "connected") {
      this.setSyncStatus("synced");
    } else if (conn === "connecting" || conn === "reconnecting") {
      this.setSyncStatus("connecting");
    } else {
      this.setSyncStatus(this.sdk.auth?.isAuthenticated?.() ? "synced" : "local");
    }
  }

  private async persistLocal(): Promise<void> {
    const snapshot: TodoSnapshot = {
      schemaVersion: SCHEMA_VERSION,
      lists: Object.fromEntries(this.lists.entries()),
      tasks: Object.fromEntries(this.tasks.entries()),
      goals: Object.fromEntries(this.goals.entries())
    };
    await this.localStore.save(snapshot);
  }

  private async pushRecordToSdk(key: string, record: TodoList | TodoTask | TodoGoal): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return;
    try {
      await this.sdk.storage.set(TODO_NAMESPACE, key, record);
      this.refreshStatusFromSdk();
    } catch (err) {
      console.warn("[Nexus Todo] SDK push failed, kept locally:", err);
    }
  }

  async refreshPomodoroStats(): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return;
    try {
      const entries = await this.sdk.storage.list(POMODORO_NAMESPACE);
      const nextByGoal = new Map<string, number>();
      const nextByTask = new Map<string, number>();

      for (const entry of entries) {
        if (entry.key.includes(".conflict-") || !entry.key.startsWith("sess-")) continue;
        const v = entry.value as {
          deletedAt?: number | null;
          durationMinutes?: number;
          target?: { type?: string; id?: string } | null;
        } | null;
        if (!v || v.deletedAt !== null || typeof v.durationMinutes !== "number" || !v.target?.id) {
          continue;
        }
        if (v.target.type === "goal") {
          nextByGoal.set(v.target.id, (nextByGoal.get(v.target.id) ?? 0) + v.durationMinutes);
        } else if (v.target.type === "todo") {
          nextByTask.set(v.target.id, (nextByTask.get(v.target.id) ?? 0) + v.durationMinutes);
        }
      }

      this.pomodoroFocusByGoal = nextByGoal;
      this.pomodoroFocusByTask = nextByTask;
      this.emitData();
    } catch {
      // Ignore if pomodoro namespace does not exist yet
    }
  }

  getGoalFocusMinutes(goalId: string): number {
    let total = this.pomodoroFocusByGoal.get(goalId) ?? 0;
    for (const t of this.tasks.values()) {
      if (t.deletedAt === null && t.goalId === goalId) {
        total += this.pomodoroFocusByTask.get(t.id) ?? 0;
      }
    }
    return total;
  }

  getTaskFocusMinutes(taskId: string): number {
    return this.pomodoroFocusByTask.get(taskId) ?? 0;
  }

  async syncFromSdk(silent = false): Promise<void> {
    if (this.syncing) {
      this.pendingSync = true;
      return;
    }
    if (!this.tryAttachSdk() || !this.sdk) return;
    this.syncing = true;
    this.pendingSync = false;
    if (!silent) this.refreshStatusFromSdk();
    try {
      const remoteItems = await this.sdk.storage.list(TODO_NAMESPACE);
      const remoteListKeys = new Set<string>();
      const remoteTaskKeys = new Set<string>();
      const remoteGoalKeys = new Set<string>();
      let changed = false;

      for (const entry of remoteItems) {
        if (entry.key.includes(".conflict-")) continue;
        if (entry.key.startsWith("list-") && isTodoList(entry.value)) {
          remoteListKeys.add(entry.value.id);
          const local = this.lists.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.lists.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(TODO_NAMESPACE, listStorageKey(local.id), local);
          }
        } else if (entry.key.startsWith("task-") && isTodoTask(entry.value)) {
          remoteTaskKeys.add(entry.value.id);
          const local = this.tasks.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.tasks.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(TODO_NAMESPACE, taskStorageKey(local.id), local);
          }
        } else if (entry.key.startsWith("goal-") && isTodoGoal(entry.value)) {
          remoteGoalKeys.add(entry.value.id);
          const local = this.goals.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.goals.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(TODO_NAMESPACE, goalStorageKey(local.id), local);
          }
        }
      }

      // Push local-only offline records to SDK
      for (const local of this.lists.values()) {
        if (!remoteListKeys.has(local.id)) {
          await this.sdk.storage.set(TODO_NAMESPACE, listStorageKey(local.id), local);
        }
      }
      for (const local of this.tasks.values()) {
        if (!remoteTaskKeys.has(local.id)) {
          await this.sdk.storage.set(TODO_NAMESPACE, taskStorageKey(local.id), local);
        }
      }
      for (const local of this.goals.values()) {
        if (!remoteGoalKeys.has(local.id)) {
          await this.sdk.storage.set(TODO_NAMESPACE, goalStorageKey(local.id), local);
        }
      }

      if (changed) {
        await this.persistLocal();
        this.emitData();
      }
      await this.refreshPomodoroStats();
      this.refreshStatusFromSdk();
    } catch (err) {
      console.warn("[Nexus Todo] syncFromSdk failed:", err);
    } finally {
      this.syncing = false;
      if (this.pendingSync) {
        this.pendingSync = false;
        void this.syncFromSdk(true);
      }
    }
  }

  // --- List CRUD ---

  getActiveLists(): TodoList[] {
    return Array.from(this.lists.values())
      .filter((l) => l.deletedAt === null)
      .sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
  }

  getListById(id: string): TodoList | null {
    const l = this.lists.get(id);
    return l && l.deletedAt === null ? l : null;
  }

  async createList(name: string, color?: string): Promise<TodoList> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("清单名称不能为空");
    const now = nextTimestamp();
    const activeCount = this.getActiveLists().length;
    const list: TodoList = {
      id: createUuid(),
      name: trimmed,
      color: color || LIST_COLORS[activeCount % LIST_COLORS.length]!,
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    };
    this.lists.set(list.id, list);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(listStorageKey(list.id), list);
    return list;
  }

  async renameList(id: string, name: string, color?: string): Promise<TodoList> {
    const existing = this.getListById(id);
    if (!existing) throw new Error("清单不存在");
    const trimmed = name.trim();
    if (!trimmed) throw new Error("清单名称不能为空");
    const updated: TodoList = {
      ...existing,
      name: trimmed,
      color: color ?? existing.color,
      updatedAt: nextTimestamp(existing.updatedAt)
    };
    this.lists.set(id, updated);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(listStorageKey(id), updated);
    return updated;
  }

  async deleteList(id: string): Promise<void> {
    const existing = this.getListById(id);
    if (!existing) return;
    const now = nextTimestamp(existing.updatedAt);
    const deleted: TodoList = {
      ...existing,
      deletedAt: now,
      updatedAt: now
    };
    this.lists.set(id, deleted);

    // Move tasks in this list back to Inbox so nothing is lost
    const affected: TodoTask[] = [];
    for (const t of this.tasks.values()) {
      if (t.deletedAt === null && t.listId === id) {
        const moved: TodoTask = {
          ...t,
          listId: INBOX_LIST_ID,
          updatedAt: nextTimestamp(t.updatedAt)
        };
        this.tasks.set(moved.id, moved);
        affected.push(moved);
      }
    }

    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(listStorageKey(id), deleted);
    for (const t of affected) {
      await this.pushRecordToSdk(taskStorageKey(t.id), t);
    }
  }

  // --- Task CRUD ---

  getAllActiveTasks(): TodoTask[] {
    return Array.from(this.tasks.values()).filter((t) => t.deletedAt === null);
  }

  getTaskById(id: string): TodoTask | null {
    const t = this.tasks.get(id);
    return t && t.deletedAt === null ? t : null;
  }

  async createTask(input: CreateTaskInput): Promise<TodoTask> {
    const title = input.title.trim();
    if (!title) throw new Error("任务标题不能为空");
    const listId = input.listId && (input.listId === INBOX_LIST_ID || this.getListById(input.listId))
      ? input.listId
      : INBOX_LIST_ID;
    const dueDate = input.dueDate && isValidDateString(input.dueDate) ? input.dueDate : null;
    const priority: TaskPriority = [0, 1, 2, 3].includes(input.priority ?? 0) ? (input.priority ?? 0) : 0;
    const now = nextTimestamp();

    const images = Array.isArray(input.images)
      ? input.images.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];

    const goalId = input.goalId && this.getGoalById(input.goalId) ? input.goalId : null;
    const task: TodoTask = {
      id: createUuid(),
      listId,
      ...(goalId ? { goalId } : {}),
      title,
      notes: (input.notes ?? "").trim(),
      ...(images.length > 0 ? { images } : {}),
      completed: false,
      completedAt: null,
      dueDate,
      priority,
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    };
    this.tasks.set(task.id, task);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(taskStorageKey(task.id), task);
    return task;
  }

  async updateTask(id: string, patch: UpdateTaskInput): Promise<TodoTask> {
    const existing = this.getTaskById(id);
    if (!existing) throw new Error("任务不存在");

    const title = patch.title !== undefined ? patch.title.trim() : existing.title;
    if (!title) throw new Error("任务标题不能为空");

    const nextCompleted = patch.completed !== undefined ? patch.completed : existing.completed;
    const now = nextTimestamp(existing.updatedAt);

    const nextImages =
      patch.images !== undefined
        ? patch.images.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        : existing.images ?? [];

    const updated: TodoTask = {
      ...existing,
      title,
      notes: patch.notes !== undefined ? patch.notes.trim() : existing.notes,
      images: nextImages,
      listId: patch.listId !== undefined ? patch.listId : existing.listId,
      goalId:
        patch.goalId !== undefined
          ? patch.goalId && this.getGoalById(patch.goalId)
            ? patch.goalId
            : null
          : existing.goalId ?? null,
      dueDate:
        patch.dueDate !== undefined
          ? patch.dueDate && isValidDateString(patch.dueDate)
            ? patch.dueDate
            : null
          : existing.dueDate,
      priority: patch.priority !== undefined ? patch.priority : existing.priority,
      completed: nextCompleted,
      completedAt: nextCompleted ? (existing.completed ? existing.completedAt : now) : null,
      updatedAt: now
    };
    this.tasks.set(id, updated);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(taskStorageKey(id), updated);
    return updated;
  }

  async toggleTask(id: string): Promise<TodoTask> {
    const existing = this.getTaskById(id);
    if (!existing) throw new Error("任务不存在");
    return this.updateTask(id, { completed: !existing.completed });
  }

  async deleteTask(id: string): Promise<void> {
    const existing = this.getTaskById(id);
    if (!existing) return;
    const now = nextTimestamp(existing.updatedAt);
    const deleted: TodoTask = {
      ...existing,
      deletedAt: now,
      updatedAt: now
    };
    this.tasks.set(id, deleted);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(taskStorageKey(id), deleted);
  }

  // --- Long-Term Goal CRUD ---

  getActiveGoals(includeArchived = false): TodoGoal[] {
    return Array.from(this.goals.values())
      .filter((g) => g.deletedAt === null && (includeArchived || !g.archived))
      .sort((a, b) => Number(a.archived) - Number(b.archived) || b.createdAt - a.createdAt);
  }

  getGoalById(id: string): TodoGoal | null {
    const g = this.goals.get(id);
    return g && g.deletedAt === null ? g : null;
  }

  getGoalTasks(goalId: string): TodoTask[] {
    const goal = this.getGoalById(goalId);
    const rank = new Map<string, number>();
    if (Array.isArray(goal?.taskOrder)) {
      goal.taskOrder.forEach((id, idx) => {
        if (!rank.has(id)) rank.set(id, idx);
      });
    }
    return this.getAllActiveTasks()
      .filter((t) => t.goalId === goalId)
      .sort((a, b) => {
        const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
        const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
        if (ra !== rb) return ra - rb;
        return a.createdAt - b.createdAt;
      });
  }

  async reorderGoalTasks(goalId: string, orderedTaskIds: string[]): Promise<void> {
    const existing = this.getGoalById(goalId);
    if (!existing) return;
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const id of orderedTaskIds) {
      if (id && !seen.has(id)) {
        seen.add(id);
        unique.push(id);
      }
    }
    const updated: TodoGoal = {
      ...existing,
      taskOrder: unique,
      updatedAt: nextTimestamp(existing.updatedAt)
    };
    this.goals.set(goalId, updated);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(goalStorageKey(goalId), updated);
  }

  getGoalProgress(goalId: string): GoalProgressInfo {
    const goal = this.getGoalById(goalId);
    const linked = this.getGoalTasks(goalId);
    if (linked.length > 0) {
      const done = linked.filter((t) => t.completed).length;
      return {
        percent: Math.round((done / linked.length) * 100),
        completedTasks: done,
        totalTasks: linked.length,
        isAuto: true
      };
    }
    const manual = Math.max(0, Math.min(100, Math.round(goal?.manualProgress ?? 0)));
    return {
      percent: manual,
      completedTasks: 0,
      totalTasks: 0,
      isAuto: false
    };
  }

  async createGoal(input: CreateGoalInput): Promise<TodoGoal> {
    const title = input.title.trim();
    if (!title) throw new Error("目标标题不能为空");
    const now = nextTimestamp();
    const activeCount = this.getActiveGoals(true).length;
    const goal: TodoGoal = {
      id: createUuid(),
      title,
      notes: (input.notes ?? "").trim(),
      color: input.color || LIST_COLORS[activeCount % LIST_COLORS.length]!,
      targetDate: input.targetDate && isValidDateString(input.targetDate) ? input.targetDate : null,
      manualProgress: Math.max(0, Math.min(100, Math.round(input.manualProgress ?? 0))),
      archived: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    };
    this.goals.set(goal.id, goal);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(goalStorageKey(goal.id), goal);
    return goal;
  }

  async updateGoal(id: string, patch: UpdateGoalInput): Promise<TodoGoal> {
    const existing = this.getGoalById(id);
    if (!existing) throw new Error("目标不存在");
    const title = patch.title !== undefined ? patch.title.trim() : existing.title;
    if (!title) throw new Error("目标标题不能为空");
    const updated: TodoGoal = {
      ...existing,
      title,
      notes: patch.notes !== undefined ? patch.notes.trim() : existing.notes,
      color: patch.color ?? existing.color,
      targetDate:
        patch.targetDate !== undefined
          ? patch.targetDate && isValidDateString(patch.targetDate)
            ? patch.targetDate
            : null
          : existing.targetDate,
      manualProgress:
        patch.manualProgress !== undefined
          ? Math.max(0, Math.min(100, Math.round(patch.manualProgress)))
          : existing.manualProgress,
      archived: patch.archived !== undefined ? patch.archived : existing.archived,
      updatedAt: nextTimestamp(existing.updatedAt)
    };
    this.goals.set(id, updated);
    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(goalStorageKey(id), updated);
    return updated;
  }

  async deleteGoal(id: string): Promise<void> {
    const existing = this.getGoalById(id);
    if (!existing) return;
    const now = nextTimestamp(existing.updatedAt);
    const deleted: TodoGoal = { ...existing, deletedAt: now, updatedAt: now };
    this.goals.set(id, deleted);

    // Unlink tasks belonging to this goal without deleting the tasks themselves
    const affected: TodoTask[] = [];
    for (const t of this.tasks.values()) {
      if (t.deletedAt === null && t.goalId === id) {
        const unlinked: TodoTask = {
          ...t,
          goalId: null,
          updatedAt: nextTimestamp(t.updatedAt)
        };
        this.tasks.set(unlinked.id, unlinked);
        affected.push(unlinked);
      }
    }

    await this.persistLocal();
    this.emitData();
    await this.pushRecordToSdk(goalStorageKey(id), deleted);
    for (const t of affected) {
      await this.pushRecordToSdk(taskStorageKey(t.id), t);
    }
  }

  // --- Queries & Smart Views ---

  queryTasks(nav: ActiveNavId, search = "", today = todayDateString()): TodoTask[] {
    const q = search.trim().toLowerCase();
    const list = this.getAllActiveTasks().filter((t) => {
      if (q && !t.title.toLowerCase().includes(q) && !t.notes.toLowerCase().includes(q)) {
        return false;
      }
      if (nav === "completed") return t.completed;
      if (t.completed) return false;
      if (nav === "today") return Boolean(t.dueDate && t.dueDate <= today);
      if (nav === "inbox") return t.listId === INBOX_LIST_ID;
      if (nav === "upcoming") return Boolean(t.dueDate && t.dueDate > today);
      if (nav === "all") return true;
      if (nav.startsWith("list:")) {
        return t.listId === nav.slice(5);
      }
      return true;
    });

    if (nav === "completed") {
      return list.sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt));
    }

    // Active tasks: overdue/earliest dueDate first, then priority desc, then newest createdAt
    return list.sort((a, b) => {
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
        return a.dueDate.localeCompare(b.dueDate);
      }
      if (a.dueDate && !b.dueDate) return -1;
      if (!a.dueDate && b.dueDate) return 1;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return b.createdAt - a.createdAt;
    });
  }

  getCounts(today = todayDateString()): {
    today: number;
    inbox: number;
    upcoming: number;
    goals: number;
    all: number;
    completed: number;
    byList: Record<string, number>;
  } {
    const active = this.getAllActiveTasks();
    let todayCount = 0;
    let inboxCount = 0;
    let upcomingCount = 0;
    let allCount = 0;
    let completedCount = 0;
    const byList: Record<string, number> = {};

    for (const t of active) {
      if (t.completed) {
        completedCount++;
        continue;
      }
      allCount++;
      if (t.listId === INBOX_LIST_ID) {
        inboxCount++;
      } else {
        byList[t.listId] = (byList[t.listId] ?? 0) + 1;
      }
      if (t.dueDate) {
        if (t.dueDate <= today) todayCount++;
        else upcomingCount++;
      }
    }

    return {
      today: todayCount,
      inbox: inboxCount,
      upcoming: upcomingCount,
      goals: this.getActiveGoals(false).length,
      all: allCount,
      completed: completedCount,
      byList
    };
  }
}
