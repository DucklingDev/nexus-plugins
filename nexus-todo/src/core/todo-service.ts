import {
  type ActiveNavId,
  INBOX_LIST_ID,
  LIST_COLORS,
  SCHEMA_VERSION,
  TODO_NAMESPACE,
  type TaskPriority,
  type TodoList,
  type TodoSnapshot,
  type TodoTask,
  createUuid,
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
  notes?: string;
  images?: string[];
  dueDate?: string | null;
  priority?: TaskPriority;
}

export interface UpdateTaskInput {
  title?: string;
  listId?: string;
  notes?: string;
  images?: string[];
  dueDate?: string | null;
  priority?: TaskPriority;
  completed?: boolean;
}

export class TodoService {
  private lists = new Map<string, TodoList>();
  private tasks = new Map<string, TodoTask>();
  private dataListeners = new Set<() => void>();
  private statusListeners = new Set<() => void>();
  private sdk: NexusSDKLike | null = null;
  private unsubSdkEvent: (() => void) | null = null;
  private syncStatus: SyncStatus = "local";
  private syncing = false;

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
    }
    this.tryAttachSdk();
    if (this.sdk) {
      await this.syncFromSdk(true);
    }
  }

  destroy(): void {
    this.unsubSdkEvent?.();
    this.unsubSdkEvent = null;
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
    this.sdk = found;
    this.refreshStatusFromSdk();
    if (found.events) {
      this.unsubSdkEvent = found.events.on("storage:changed", (payload) => {
        if (payload?.namespace === TODO_NAMESPACE) {
          void this.syncFromSdk(true);
        }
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
      tasks: Object.fromEntries(this.tasks.entries())
    };
    await this.localStore.save(snapshot);
  }

  private async pushRecordToSdk(key: string, record: TodoList | TodoTask): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return;
    try {
      await this.sdk.storage.set(TODO_NAMESPACE, key, record);
      this.refreshStatusFromSdk();
    } catch (err) {
      console.warn("[Nexus Todo] SDK push failed, kept locally:", err);
    }
  }

  async syncFromSdk(silent = false): Promise<void> {
    if (this.syncing) return;
    if (!this.tryAttachSdk() || !this.sdk) return;
    this.syncing = true;
    if (!silent) this.refreshStatusFromSdk();
    try {
      const remoteItems = await this.sdk.storage.list(TODO_NAMESPACE);
      const remoteListKeys = new Set<string>();
      const remoteTaskKeys = new Set<string>();
      let changed = false;

      for (const entry of remoteItems) {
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

      if (changed) {
        await this.persistLocal();
        this.emitData();
      }
      this.refreshStatusFromSdk();
    } catch (err) {
      console.warn("[Nexus Todo] syncFromSdk failed:", err);
    } finally {
      this.syncing = false;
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

    const task: TodoTask = {
      id: createUuid(),
      listId,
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
      all: allCount,
      completed: completedCount,
      byList
    };
  }
}
