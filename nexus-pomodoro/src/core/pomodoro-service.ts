import {
  type ActiveTimerState,
  DEFAULT_POMODORO_SETTINGS,
  type DetailedPomodoroStats,
  type FocusSession,
  type FocusTarget,
  POMODORO_NAMESPACE,
  POMODORO_SCHEMA_VERSION,
  type PomodoroMode,
  type PomodoroSettings,
  type PomodoroSnapshot,
  type StatsRange,
  TODO_NAMESPACE,
  type TodoTaskOption,
  computeDetailedStats,
  createDefaultTimerState,
  isActiveTimerState,
  isFocusSession,
  isPomodoroSettings,
  modeDurationMs,
  nextTimestamp,
  sessionStorageKey,
  toLocalDateKey
} from "../models/pomodoro";

export interface LocalPomodoroStore {
  load(): Promise<PomodoroSnapshot | null>;
  save(snapshot: PomodoroSnapshot): Promise<void>;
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

export type PomodoroSyncStatus = "synced" | "connecting" | "local";

export interface PhaseCompleteEvent {
  completedMode: PomodoroMode;
  nextMode: PomodoroMode;
  session: FocusSession | null;
}

const TIMER_KEY = "timer-state";
const PREFS_KEY = "prefs";

export class PomodoroService {
  settings: PomodoroSettings = { ...DEFAULT_POMODORO_SETTINGS };
  timer: ActiveTimerState = createDefaultTimerState(DEFAULT_POMODORO_SETTINGS);
  private sessionMap = new Map<string, FocusSession>();

  private dataListeners = new Set<() => void>();
  private statusListeners = new Set<() => void>();
  private completeListeners = new Set<(ev: PhaseCompleteEvent) => void>();

  private sdk: NexusSDKLike | null = null;
  private unsubStorage: (() => void) | null = null;
  private unsubSyncComplete: (() => void) | null = null;
  private syncStatus: PomodoroSyncStatus = "local";
  private syncing = false;
  private pendingSync = false;

  constructor(
    private readonly localStore: LocalPomodoroStore,
    private readonly getSdk: () => NexusSDKLike | null = () =>
      typeof window !== "undefined"
        ? ((window as unknown as { __NEXUS_SDK__?: NexusSDKLike }).__NEXUS_SDK__ ?? null)
        : null,
    private readonly nowFn: () => number = () => Date.now()
  ) {}

  async init(): Promise<void> {
    const saved = await this.localStore.load();
    if (saved) {
      if (saved.settings) {
        this.settings = { ...DEFAULT_POMODORO_SETTINGS, ...saved.settings };
      }
      if (isActiveTimerState(saved.timer)) {
        this.timer = saved.timer;
      } else {
        this.timer = createDefaultTimerState(this.settings);
      }
      for (const s of Object.values(saved.sessions ?? {})) {
        if (isFocusSession(s)) {
          this.sessionMap.set(s.id, s);
        }
      }
    }

    this.tryAttachSdk();
    if (this.sdk) {
      await this.syncFromSdk(true);
    }
    await this.checkCompletion();
  }

  destroy(): void {
    this.unsubStorage?.();
    this.unsubStorage = null;
    this.unsubSyncComplete?.();
    this.unsubSyncComplete = null;
    this.dataListeners.clear();
    this.statusListeners.clear();
    this.completeListeners.clear();
  }

  subscribe(cb: () => void): () => void {
    this.dataListeners.add(cb);
    return () => this.dataListeners.delete(cb);
  }

  subscribeStatus(cb: () => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  onPhaseComplete(cb: (ev: PhaseCompleteEvent) => void): () => void {
    this.completeListeners.add(cb);
    return () => this.completeListeners.delete(cb);
  }

  getSyncStatus(): PomodoroSyncStatus {
    return this.syncStatus;
  }

  private emitData(): void {
    for (const cb of this.dataListeners) cb();
  }

  private emitComplete(ev: PhaseCompleteEvent): void {
    for (const cb of this.completeListeners) cb(ev);
  }

  private setSyncStatus(next: PomodoroSyncStatus): void {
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
      this.refreshStatus();
      return true;
    }
    this.unsubStorage?.();
    this.unsubSyncComplete?.();
    this.sdk = found;
    this.refreshStatus();

    if (found.events) {
      this.unsubStorage = found.events.on("storage:changed", (payload) => {
        if (payload?.namespace === POMODORO_NAMESPACE) {
          void this.handleStorageChanged(payload.key);
        }
      });
      this.unsubSyncComplete = found.events.on("sync:complete", () => {
        void this.syncFromSdk(true);
      });
    }
    return true;
  }

  private refreshStatus(): void {
    if (!this.sdk) {
      this.setSyncStatus("local");
      return;
    }
    const conn = this.sdk.sync?.getConnectionState?.();
    if (conn === "connected") this.setSyncStatus("synced");
    else if (conn === "connecting" || conn === "reconnecting") this.setSyncStatus("connecting");
    else this.setSyncStatus(this.sdk.auth?.isAuthenticated?.() ? "synced" : "local");
  }

  private async persistLocal(): Promise<void> {
    await this.localStore.save({
      schemaVersion: POMODORO_SCHEMA_VERSION,
      settings: this.settings,
      timer: this.timer,
      sessions: Object.fromEntries(this.sessionMap.entries())
    });
  }

  private async pushKey(key: string, value: unknown): Promise<void> {
    if (!this.sdk) this.tryAttachSdk();
    if (!this.sdk) return;
    try {
      await this.sdk.storage.set(POMODORO_NAMESPACE, key, value);
      this.refreshStatus();
    } catch (err) {
      console.warn("[Nexus Pomodoro] SDK push failed:", err);
    }
  }

  private async handleStorageChanged(key?: string): Promise<void> {
    if (!this.sdk) return;
    if (key && key.includes(".conflict-")) return;
    if (key === TIMER_KEY) {
      try {
        const remote = await this.sdk.storage.get(POMODORO_NAMESPACE, TIMER_KEY);
        if (isActiveTimerState(remote) && remote.updatedAt > this.timer.updatedAt) {
          this.timer = remote;
          this.emitData();
          await this.persistLocal();
          return;
        }
      } catch {
        // fall through to full sync
      }
    }
    await this.syncFromSdk(true);
  }

  async syncFromSdk(silent = false): Promise<void> {
    if (this.syncing) {
      this.pendingSync = true;
      return;
    }
    if (!this.tryAttachSdk() || !this.sdk) return;
    this.syncing = true;
    this.pendingSync = false;
    if (!silent) this.refreshStatus();

    try {
      const remote = await this.sdk.storage.list(POMODORO_NAMESPACE);
      const remoteSessionIds = new Set<string>();
      let sawRemoteTimer = false;
      let sawRemotePrefs = false;
      let changed = false;

      for (const entry of remote) {
        if (entry.key.includes(".conflict-")) continue;

        if (entry.key === TIMER_KEY && isActiveTimerState(entry.value)) {
          sawRemoteTimer = true;
          if (entry.value.updatedAt > this.timer.updatedAt) {
            this.timer = entry.value;
            changed = true;
          } else if (this.timer.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(POMODORO_NAMESPACE, TIMER_KEY, this.timer);
          }
        } else if (entry.key === PREFS_KEY && isPomodoroSettings(entry.value)) {
          sawRemotePrefs = true;
          if (entry.value.updatedAt > this.settings.updatedAt) {
            this.settings = { ...DEFAULT_POMODORO_SETTINGS, ...entry.value };
            changed = true;
          } else if (this.settings.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(POMODORO_NAMESPACE, PREFS_KEY, this.settings);
          }
        } else if (entry.key.startsWith("sess-") && isFocusSession(entry.value)) {
          remoteSessionIds.add(entry.value.id);
          const local = this.sessionMap.get(entry.value.id);
          if (!local || entry.value.updatedAt > local.updatedAt) {
            this.sessionMap.set(entry.value.id, entry.value);
            changed = true;
          } else if (local.updatedAt > entry.value.updatedAt) {
            await this.sdk.storage.set(POMODORO_NAMESPACE, sessionStorageKey(local.id), local);
          }
        }
      }

      if (!sawRemoteTimer && this.timer.updatedAt > 0) {
        await this.sdk.storage.set(POMODORO_NAMESPACE, TIMER_KEY, this.timer);
      }
      if (!sawRemotePrefs && this.settings.updatedAt > 0) {
        await this.sdk.storage.set(POMODORO_NAMESPACE, PREFS_KEY, this.settings);
      }
      for (const s of this.sessionMap.values()) {
        if (!remoteSessionIds.has(s.id)) {
          await this.sdk.storage.set(POMODORO_NAMESPACE, sessionStorageKey(s.id), s);
        }
      }

      if (changed) {
        await this.persistLocal();
        this.emitData();
      }
      this.refreshStatus();
    } catch (err) {
      console.warn("[Nexus Pomodoro] syncFromSdk failed:", err);
    } finally {
      this.syncing = false;
      if (this.pendingSync) {
        this.pendingSync = false;
        void this.syncFromSdk(true);
      }
    }
  }

  // --- Live Timer Readouts ---

  getRemainingMs(now = this.nowFn()): number {
    if (this.timer.status === "running" && this.timer.endAt !== null) {
      return Math.max(0, this.timer.endAt - now);
    }
    return Math.max(0, this.timer.remainingMs);
  }

  getProgressRatio(now = this.nowFn()): number {
    const total = Math.max(1, this.timer.durationMs);
    const rem = this.getRemainingMs(now);
    return Math.max(0, Math.min(1, 1 - rem / total));
  }

  // --- Timer Actions ---

  async start(): Promise<void> {
    if (this.timer.status === "running") return;
    const now = this.nowFn();
    const durationMs = this.timer.status === "idle" ? modeDurationMs(this.timer.mode, this.settings) : this.timer.durationMs;
    const remainingMs = this.timer.status === "paused" && this.timer.remainingMs > 0 ? this.timer.remainingMs : durationMs;
    const startedAt = this.timer.status === "paused" && this.timer.startedAt ? this.timer.startedAt : now;

    this.timer = {
      ...this.timer,
      status: "running",
      durationMs,
      remainingMs,
      startedAt,
      endAt: now + remainingMs,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async pause(): Promise<void> {
    if (this.timer.status !== "running") return;
    const now = this.nowFn();
    const remainingMs = this.getRemainingMs(now);
    this.timer = {
      ...this.timer,
      status: "paused",
      remainingMs,
      endAt: null,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async toggleStartPause(): Promise<void> {
    if (this.timer.status === "running") {
      await this.pause();
    } else {
      await this.start();
    }
  }

  async reset(): Promise<void> {
    const now = this.nowFn();
    const durationMs = modeDurationMs(this.timer.mode, this.settings);
    this.timer = {
      ...this.timer,
      status: "idle",
      durationMs,
      remainingMs: durationMs,
      startedAt: null,
      endAt: null,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async switchMode(mode: PomodoroMode): Promise<void> {
    const now = this.nowFn();
    const durationMs = modeDurationMs(mode, this.settings);
    this.timer = {
      ...this.timer,
      mode,
      status: "idle",
      durationMs,
      remainingMs: durationMs,
      startedAt: null,
      endAt: null,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async setLabel(label: string): Promise<void> {
    const trimmed = label.slice(0, 80);
    if (trimmed === this.timer.label) return;
    const now = this.nowFn();
    this.timer = {
      ...this.timer,
      label: trimmed,
      target: trimmed ? { type: "custom", id: trimmed, name: trimmed } : null,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async setTarget(target: FocusTarget | null): Promise<void> {
    const cleanTarget = target
      ? { type: target.type, id: target.id.trim(), name: target.name.trim().slice(0, 80) }
      : null;
    const now = this.nowFn();
    this.timer = {
      ...this.timer,
      target: cleanTarget,
      label: cleanTarget ? cleanTarget.name : "",
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async skipPhase(): Promise<void> {
    const completedMode = this.timer.mode;
    const nextMode = this.computeNextMode(completedMode, this.timer.cycleCount);
    const nextCycle =
      completedMode === "focus"
        ? (this.timer.cycleCount + 1) % Math.max(1, this.settings.longBreakInterval)
        : this.timer.cycleCount;
    const now = this.nowFn();
    const durationMs = modeDurationMs(nextMode, this.settings);

    this.timer = {
      ...this.timer,
      mode: nextMode,
      status: "idle",
      durationMs,
      remainingMs: durationMs,
      startedAt: null,
      endAt: null,
      cycleCount: nextCycle,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  private computeNextMode(completedMode: PomodoroMode, currentCycleCount: number): PomodoroMode {
    if (completedMode === "focus") {
      const interval = Math.max(1, this.settings.longBreakInterval);
      return (currentCycleCount + 1) % interval === 0 ? "longBreak" : "shortBreak";
    }
    return "focus";
  }

  /**
   * Checks whether a running phase has reached 00:00.
   * Uses a deterministic session ID (`focus-<startedAt>`) so two open devices finishing
   * the same Pomodoro simultaneously never create duplicate focus records.
   */
  async checkCompletion(now = this.nowFn()): Promise<PhaseCompleteEvent | null> {
    if (this.timer.status !== "running" || this.timer.endAt === null || now < this.timer.endAt) {
      return null;
    }

    const completedMode = this.timer.mode;
    const completedAt = this.timer.endAt;
    const startedAt = this.timer.startedAt ?? completedAt - this.timer.durationMs;
    let createdSession: FocusSession | null = null;

    if (completedMode === "focus") {
      const sessionId = `focus-${startedAt}`;
      const existing = this.sessionMap.get(sessionId);
      if (!existing) {
        const durationMinutes = Math.max(1, Math.round(this.timer.durationMs / 60_000));
        createdSession = {
          id: sessionId,
          mode: "focus",
          label: this.timer.label.trim(),
          target: this.timer.target ? { ...this.timer.target } : null,
          durationMinutes,
          startedAt,
          completedAt,
          updatedAt: nextTimestamp(0, completedAt),
          deletedAt: null
        };
        this.sessionMap.set(sessionId, createdSession);
      }
    }

    const interval = Math.max(1, this.settings.longBreakInterval);
    const nextMode = this.computeNextMode(completedMode, this.timer.cycleCount);
    const nextCycle = completedMode === "focus" ? (this.timer.cycleCount + 1) % interval : this.timer.cycleCount;
    const nextDuration = modeDurationMs(nextMode, this.settings);
    const autoStart =
      completedMode === "focus" ? this.settings.autoStartBreak : this.settings.autoStartFocus;

    this.timer = {
      ...this.timer,
      mode: nextMode,
      status: autoStart ? "running" : "idle",
      durationMs: nextDuration,
      remainingMs: nextDuration,
      startedAt: autoStart ? now : null,
      endAt: autoStart ? now + nextDuration : null,
      cycleCount: nextCycle,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };

    await this.persistLocal();
    this.emitData();

    if (createdSession) {
      await this.pushKey(sessionStorageKey(createdSession.id), createdSession);
    }
    await this.pushKey(TIMER_KEY, this.timer);

    const ev: PhaseCompleteEvent = { completedMode, nextMode, session: createdSession };
    this.emitComplete(ev);
    return ev;
  }

  // --- Settings & History ---

  async updateSettings(patch: Partial<Omit<PomodoroSettings, "updatedAt">>): Promise<void> {
    const now = this.nowFn();
    this.settings = {
      ...this.settings,
      ...patch,
      updatedAt: nextTimestamp(this.settings.updatedAt, now)
    };

    // If timer is idle, immediately update its displayed duration to reflect new settings
    if (this.timer.status === "idle") {
      const durationMs = modeDurationMs(this.timer.mode, this.settings);
      this.timer = {
        ...this.timer,
        durationMs,
        remainingMs: durationMs,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    }

    await this.persistLocal();
    this.emitData();
    await this.pushKey(PREFS_KEY, this.settings);
    if (this.timer.status === "idle") {
      await this.pushKey(TIMER_KEY, this.timer);
    }
  }

  async deleteSession(id: string): Promise<void> {
    const existing = this.sessionMap.get(id);
    if (!existing || existing.deletedAt !== null) return;
    const now = nextTimestamp(existing.updatedAt, this.nowFn());
    const deleted: FocusSession = { ...existing, deletedAt: now, updatedAt: now };
    this.sessionMap.set(id, deleted);
    await this.persistLocal();
    this.emitData();
    await this.pushKey(sessionStorageKey(id), deleted);
  }

  listTodaySessions(now = this.nowFn()): FocusSession[] {
    const todayKey = toLocalDateKey(now);
    return Array.from(this.sessionMap.values())
      .filter((s) => s.deletedAt === null && toLocalDateKey(s.completedAt) === todayKey)
      .sort((a, b) => b.completedAt - a.completedAt);
  }

  getDetailedStats(range: StatsRange = "today", now = this.nowFn()): DetailedPomodoroStats {
    return computeDetailedStats(Array.from(this.sessionMap.values()), range, now);
  }

  /**
   * Loads active (uncompleted, non-deleted) tasks from Nexus Todo via Nexus SDK storage.
   */
  async listTodoTasks(fallbackLocalLoader?: () => Promise<unknown>): Promise<TodoTaskOption[]> {
    const lists = new Map<string, { name: string; color: string }>();
    lists.set("inbox", { name: "收集箱", color: "#6366f1" });
    const rawTasks: Array<Record<string, unknown>> = [];

    if (!this.sdk) this.tryAttachSdk();
    if (this.sdk) {
      try {
        const entries = await this.sdk.storage.list(TODO_NAMESPACE);
        for (const entry of entries) {
          if (entry.key.includes(".conflict-") || !entry.value || typeof entry.value !== "object") continue;
          const v = entry.value as Record<string, unknown>;
          if (entry.key.startsWith("list-") && v.deletedAt === null && typeof v.id === "string" && typeof v.name === "string") {
            lists.set(v.id, {
              name: v.name,
              color: typeof v.color === "string" ? v.color : "#6366f1"
            });
          } else if (entry.key.startsWith("task-")) {
            rawTasks.push(v);
          }
        }
      } catch {
        // fall through to local fallback
      }
    }

    if (rawTasks.length === 0 && fallbackLocalLoader) {
      try {
        const localData = (await fallbackLocalLoader()) as {
          lists?: Record<string, Record<string, unknown>>;
          tasks?: Record<string, Record<string, unknown>>;
        } | null;
        if (localData?.lists) {
          for (const l of Object.values(localData.lists)) {
            if (l && l.deletedAt === null && typeof l.id === "string" && typeof l.name === "string") {
              lists.set(l.id, {
                name: l.name,
                color: typeof l.color === "string" ? l.color : "#6366f1"
              });
            }
          }
        }
        if (localData?.tasks) {
          for (const t of Object.values(localData.tasks)) {
            if (t) rawTasks.push(t);
          }
        }
      } catch {
        // ignore
      }
    }

    const out: TodoTaskOption[] = [];
    const seen = new Set<string>();
    for (const t of rawTasks) {
      if (
        typeof t.id !== "string" ||
        typeof t.title !== "string" ||
        !t.title.trim() ||
        t.deletedAt !== null ||
        t.completed === true ||
        seen.has(t.id)
      ) {
        continue;
      }
      seen.add(t.id);
      const listInfo = lists.get(typeof t.listId === "string" ? t.listId : "inbox") ?? {
        name: "收集箱",
        color: "#6366f1"
      };
      out.push({
        id: t.id,
        title: t.title.trim(),
        listName: listInfo.name,
        listColor: listInfo.color,
        dueDate: typeof t.dueDate === "string" ? t.dueDate : null,
        priority: typeof t.priority === "number" ? t.priority : 0
      });
    }

    return out.sort((a, b) => {
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      if (a.dueDate && !b.dueDate) return -1;
      if (!a.dueDate && b.dueDate) return 1;
      return b.priority - a.priority || a.title.localeCompare(b.title);
    });
  }
}
