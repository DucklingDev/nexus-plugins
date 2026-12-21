import {
  type ActiveTimerState,
  DEFAULT_POMODORO_SETTINGS,
  type DetailedPomodoroStats,
  type FocusSession,
  type FocusTarget,
  POMODORO_NAMESPACE,
  POMODORO_SCHEMA_VERSION,
  type PomodoroSettings,
  type PomodoroSnapshot,
  type StatsRange,
  TODO_NAMESPACE,
  type TimerMode,
  type TodoGoalOption,
  type TodoTaskOption,
  computeDetailedStats,
  createDefaultTimerState,
  isActiveTimerState,
  isFocusSession,
  isPomodoroSettings,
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
  mode: TimerMode;
  message: string;
  soundKind: "focus" | "break";
  session: FocusSession | null;
}

const TIMER_KEY = "timer-state";
const PREFS_KEY = "prefs";

export class PomodoroService {
  settings: PomodoroSettings = { ...DEFAULT_POMODORO_SETTINGS };
  timer: ActiveTimerState = createDefaultTimerState(DEFAULT_POMODORO_SETTINGS, "pomodoro");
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
        this.timer = createDefaultTimerState(this.settings, "pomodoro");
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
        // fall through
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

  // --- Live Readouts ---

  getRemainingMs(now = this.nowFn()): number {
    if (this.timer.mode === "stopwatch") return 0;
    if (this.timer.status === "running" && this.timer.endAt !== null) {
      return Math.max(0, this.timer.endAt - now);
    }
    return Math.max(0, this.timer.remainingMs);
  }

  getElapsedMs(now = this.nowFn()): number {
    if (this.timer.mode !== "stopwatch") return 0;
    if (this.timer.status === "running" && this.timer.startedAt !== null) {
      return Math.max(0, this.timer.elapsedMs + (now - this.timer.startedAt));
    }
    return Math.max(0, this.timer.elapsedMs);
  }

  getProgressRatio(now = this.nowFn()): number {
    if (this.timer.mode === "stopwatch") {
      // Smooth 60-second sweep on the SVG ring during stopwatch
      const elapsed = this.getElapsedMs(now);
      if (elapsed <= 0) return 0;
      return ((elapsed % 60_000) / 60_000) || 1;
    }
    const total = Math.max(1, this.timer.durationMs);
    const rem = this.getRemainingMs(now);
    return Math.max(0, Math.min(1, 1 - rem / total));
  }

  // --- Mode & Parameter Controls ---

  async switchMode(mode: TimerMode): Promise<void> {
    const now = this.nowFn();
    const durationMs =
      mode === "pomodoro"
        ? Math.max(1, this.settings.focusMinutes) * 60_000
        : mode === "countdown"
          ? Math.max(1, this.settings.countdownMinutes) * 60_000
          : 0;

    this.timer = {
      ...this.timer,
      mode,
      status: "idle",
      subPhase: "focus",
      totalSets: Math.max(1, this.settings.pomodoroSets),
      currentSet: 1,
      countdownMinutes: Math.max(1, this.settings.countdownMinutes),
      durationMs,
      remainingMs: durationMs,
      elapsedMs: 0,
      startedAt: null,
      sessionStartedAt: null,
      endAt: null,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async setPomodoroSets(sets: number): Promise<void> {
    const clamped = Math.max(1, Math.min(12, Math.round(sets)));
    const now = this.nowFn();
    this.settings = {
      ...this.settings,
      pomodoroSets: clamped,
      updatedAt: nextTimestamp(this.settings.updatedAt, now)
    };
    this.timer = {
      ...this.timer,
      totalSets: clamped,
      currentSet: Math.min(this.timer.currentSet, clamped),
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(PREFS_KEY, this.settings);
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async setCountdownMinutes(minutes: number): Promise<void> {
    const clamped = Math.max(1, Math.min(240, Math.round(minutes)));
    const now = this.nowFn();
    this.settings = {
      ...this.settings,
      countdownMinutes: clamped,
      updatedAt: nextTimestamp(this.settings.updatedAt, now)
    };
    if (this.timer.mode === "countdown" && this.timer.status === "idle") {
      const durationMs = clamped * 60_000;
      this.timer = {
        ...this.timer,
        countdownMinutes: clamped,
        durationMs,
        remainingMs: durationMs,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    } else {
      this.timer = {
        ...this.timer,
        countdownMinutes: clamped,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    }
    await this.persistLocal();
    this.emitData();
    await this.pushKey(PREFS_KEY, this.settings);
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

  async setLabel(label: string): Promise<void> {
    const trimmed = label.trim().slice(0, 80);
    await this.setTarget(trimmed ? { type: "custom", id: trimmed, name: trimmed } : null);
  }

  // --- Start / Pause / Reset / Finish ---

  async start(): Promise<void> {
    if (this.timer.status === "running") return;
    const now = this.nowFn();

    if (this.timer.mode === "stopwatch") {
      this.timer = {
        ...this.timer,
        status: "running",
        startedAt: now,
        sessionStartedAt: this.timer.sessionStartedAt ?? now,
        endAt: null,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    } else {
      const defaultDurationMs =
        this.timer.mode === "pomodoro"
          ? Math.max(1, this.timer.subPhase === "break" ? this.settings.breakMinutes : this.settings.focusMinutes) *
            60_000
          : Math.max(1, this.timer.countdownMinutes) * 60_000;
      const durationMs = this.timer.status === "idle" ? defaultDurationMs : this.timer.durationMs;
      const remainingMs =
        this.timer.status === "paused" && this.timer.remainingMs > 0 ? this.timer.remainingMs : durationMs;

      this.timer = {
        ...this.timer,
        status: "running",
        durationMs,
        remainingMs,
        startedAt: now,
        sessionStartedAt: this.timer.status === "paused" && this.timer.sessionStartedAt ? this.timer.sessionStartedAt : now,
        endAt: now + remainingMs,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    }

    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  async pause(): Promise<void> {
    if (this.timer.status !== "running") return;
    const now = this.nowFn();

    if (this.timer.mode === "stopwatch") {
      const elapsedMs = this.getElapsedMs(now);
      this.timer = {
        ...this.timer,
        status: "paused",
        elapsedMs,
        startedAt: null,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    } else {
      const remainingMs = this.getRemainingMs(now);
      this.timer = {
        ...this.timer,
        status: "paused",
        remainingMs,
        endAt: null,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    }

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
    const durationMs =
      this.timer.mode === "pomodoro"
        ? Math.max(1, this.settings.focusMinutes) * 60_000
        : this.timer.mode === "countdown"
          ? Math.max(1, this.timer.countdownMinutes) * 60_000
          : 0;

    this.timer = {
      ...this.timer,
      status: "idle",
      subPhase: "focus",
      currentSet: 1,
      durationMs,
      remainingMs: durationMs,
      elapsedMs: 0,
      startedAt: null,
      sessionStartedAt: null,
      endAt: null,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  /**
   * Skips current inter-set break in classic Pomodoro, or jumps to next set.
   */
  async skipBreakOrNextSet(): Promise<void> {
    if (this.timer.mode !== "pomodoro") return;
    const now = this.nowFn();
    const focusMs = Math.max(1, this.settings.focusMinutes) * 60_000;

    if (this.timer.subPhase === "break") {
      this.timer = {
        ...this.timer,
        subPhase: "focus",
        status: "running",
        durationMs: focusMs,
        remainingMs: focusMs,
        startedAt: now,
        sessionStartedAt: now,
        endAt: now + focusMs,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    } else {
      const nextSet = this.timer.currentSet >= this.timer.totalSets ? 1 : this.timer.currentSet + 1;
      this.timer = {
        ...this.timer,
        subPhase: "focus",
        currentSet: nextSet,
        status: "idle",
        durationMs: focusMs,
        remainingMs: focusMs,
        startedAt: null,
        sessionStartedAt: null,
        endAt: null,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };
    }
    await this.persistLocal();
    this.emitData();
    await this.pushKey(TIMER_KEY, this.timer);
  }

  /**
   * Finishes a running/paused Stopwatch session and records the actual focused minutes.
   * Returns the saved FocusSession (or null if elapsed time was under 30 seconds).
   */
  async finishStopwatch(now = this.nowFn()): Promise<FocusSession | null> {
    if (this.timer.mode !== "stopwatch") return null;
    const elapsedMs = this.getElapsedMs(now);
    const startedAt = this.timer.sessionStartedAt ?? now - elapsedMs;

    let createdSession: FocusSession | null = null;
    if (elapsedMs >= 30_000) {
      const durationMinutes = Math.max(1, Math.round(elapsedMs / 60_000));
      const sessionId = `sw-${startedAt}`;
      createdSession = {
        id: sessionId,
        mode: "stopwatch",
        label: this.timer.label.trim(),
        target: this.timer.target ? { ...this.timer.target } : null,
        durationMinutes,
        startedAt,
        completedAt: now,
        updatedAt: nextTimestamp(0, now),
        deletedAt: null
      };
      this.sessionMap.set(sessionId, createdSession);
    }

    this.timer = {
      ...this.timer,
      status: "idle",
      elapsedMs: 0,
      startedAt: null,
      sessionStartedAt: null,
      endAt: null,
      updatedAt: nextTimestamp(this.timer.updatedAt, now)
    };

    await this.persistLocal();
    this.emitData();
    if (createdSession) {
      await this.pushKey(sessionStorageKey(createdSession.id), createdSession);
    }
    await this.pushKey(TIMER_KEY, this.timer);

    if (createdSession) {
      this.emitComplete({
        mode: "stopwatch",
        message: `正计时已记录：专注 ${createdSession.durationMinutes} 分钟！`,
        soundKind: "focus",
        session: createdSession
      });
    }
    return createdSession;
  }

  /**
   * Checks whether a running Pomodoro or Countdown phase has reached 00:00.
   * Deterministic session IDs prevent duplicate records across simultaneously open devices.
   */
  async checkCompletion(now = this.nowFn()): Promise<PhaseCompleteEvent | null> {
    if (
      this.timer.mode === "stopwatch" ||
      this.timer.status !== "running" ||
      this.timer.endAt === null ||
      now < this.timer.endAt
    ) {
      return null;
    }

    const completedAt = this.timer.endAt;
    const startedAt = this.timer.sessionStartedAt ?? completedAt - this.timer.durationMs;
    let createdSession: FocusSession | null = null;

    // --- 1. Countdown mode completion ---
    if (this.timer.mode === "countdown") {
      const sessionId = `cd-${startedAt}`;
      if (!this.sessionMap.has(sessionId)) {
        const durationMinutes = Math.max(1, Math.round(this.timer.durationMs / 60_000));
        createdSession = {
          id: sessionId,
          mode: "countdown",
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

      const resetDuration = Math.max(1, this.timer.countdownMinutes) * 60_000;
      this.timer = {
        ...this.timer,
        status: "idle",
        durationMs: resetDuration,
        remainingMs: resetDuration,
        startedAt: null,
        sessionStartedAt: null,
        endAt: null,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };

      await this.persistLocal();
      this.emitData();
      if (createdSession) await this.pushKey(sessionStorageKey(createdSession.id), createdSession);
      await this.pushKey(TIMER_KEY, this.timer);

      const ev: PhaseCompleteEvent = {
        mode: "countdown",
        message: `倒计时完成！已记录 ${createdSession?.durationMinutes ?? this.timer.countdownMinutes} 分钟专注`,
        soundKind: "focus",
        session: createdSession
      };
      this.emitComplete(ev);
      return ev;
    }

    // --- 2. Classic Pomodoro mode completion ---
    const focusMs = Math.max(1, this.settings.focusMinutes) * 60_000;
    const breakMs = Math.max(1, this.settings.breakMinutes) * 60_000;

    if (this.timer.subPhase === "focus") {
      const sessionId = `pomo-${startedAt}`;
      if (!this.sessionMap.has(sessionId)) {
        const durationMinutes = Math.max(1, Math.round(this.timer.durationMs / 60_000));
        createdSession = {
          id: sessionId,
          mode: "pomodoro",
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

      const finishedSet = this.timer.currentSet;
      const isAllDone = finishedSet >= this.timer.totalSets;

      if (isAllDone) {
        this.timer = {
          ...this.timer,
          status: "idle",
          subPhase: "focus",
          currentSet: 1,
          durationMs: focusMs,
          remainingMs: focusMs,
          startedAt: null,
          sessionStartedAt: null,
          endAt: null,
          updatedAt: nextTimestamp(this.timer.updatedAt, now)
        };
      } else {
        // Enter brief inter-set rest (5m) before next set
        const autoBreak = this.settings.autoStartNextSet;
        this.timer = {
          ...this.timer,
          status: autoBreak ? "running" : "idle",
          subPhase: "break",
          currentSet: finishedSet + 1,
          durationMs: breakMs,
          remainingMs: breakMs,
          startedAt: autoBreak ? now : null,
          sessionStartedAt: autoBreak ? now : null,
          endAt: autoBreak ? now + breakMs : null,
          updatedAt: nextTimestamp(this.timer.updatedAt, now)
        };
      }

      await this.persistLocal();
      this.emitData();
      if (createdSession) await this.pushKey(sessionStorageKey(createdSession.id), createdSession);
      await this.pushKey(TIMER_KEY, this.timer);

      const ev: PhaseCompleteEvent = {
        mode: "pomodoro",
        message: isAllDone
          ? `全部 ${this.timer.totalSets} 组番茄计时已完成！太棒了！`
          : `第 ${finishedSet}/${this.timer.totalSets} 组完成，进入 ${this.settings.breakMinutes} 分钟组间休息`,
        soundKind: "focus",
        session: createdSession
      };
      this.emitComplete(ev);
      return ev;
    } else {
      // Inter-set break finished -> start next focus set
      const autoNext = this.settings.autoStartNextSet;
      this.timer = {
        ...this.timer,
        status: autoNext ? "running" : "idle",
        subPhase: "focus",
        durationMs: focusMs,
        remainingMs: focusMs,
        startedAt: autoNext ? now : null,
        sessionStartedAt: autoNext ? now : null,
        endAt: autoNext ? now + focusMs : null,
        updatedAt: nextTimestamp(this.timer.updatedAt, now)
      };

      await this.persistLocal();
      this.emitData();
      await this.pushKey(TIMER_KEY, this.timer);

      const ev: PhaseCompleteEvent = {
        mode: "pomodoro",
        message: `组间休息结束，开始第 ${this.timer.currentSet}/${this.timer.totalSets} 组番茄专注！`,
        soundKind: "break",
        session: null
      };
      this.emitComplete(ev);
      return ev;
    }
  }

  // --- Settings & History ---

  async updateSettings(patch: Partial<Omit<PomodoroSettings, "updatedAt">>): Promise<void> {
    const now = this.nowFn();
    this.settings = {
      ...this.settings,
      ...patch,
      updatedAt: nextTimestamp(this.settings.updatedAt, now)
    };

    if (this.timer.status === "idle") {
      const durationMs =
        this.timer.mode === "pomodoro"
          ? Math.max(1, this.settings.focusMinutes) * 60_000
          : this.timer.mode === "countdown"
            ? Math.max(1, this.settings.countdownMinutes) * 60_000
            : 0;
      this.timer = {
        ...this.timer,
        totalSets: Math.max(1, this.settings.pomodoroSets),
        countdownMinutes: Math.max(1, this.settings.countdownMinutes),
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
        // fall through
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

  async listTodoGoals(fallbackLocalLoader?: () => Promise<unknown>): Promise<TodoGoalOption[]> {
    const rawGoals: Array<Record<string, unknown>> = [];
    const rawTasks: Array<Record<string, unknown>> = [];

    if (!this.sdk) this.tryAttachSdk();
    if (this.sdk) {
      try {
        const entries = await this.sdk.storage.list(TODO_NAMESPACE);
        for (const entry of entries) {
          if (entry.key.includes(".conflict-") || !entry.value || typeof entry.value !== "object") continue;
          const v = entry.value as Record<string, unknown>;
          if (entry.key.startsWith("goal-")) rawGoals.push(v);
          else if (entry.key.startsWith("task-")) rawTasks.push(v);
        }
      } catch {
        // fall through
      }
    }

    if (rawGoals.length === 0 && fallbackLocalLoader) {
      try {
        const localData = (await fallbackLocalLoader()) as {
          goals?: Record<string, Record<string, unknown>>;
          tasks?: Record<string, Record<string, unknown>>;
        } | null;
        if (localData?.goals) {
          for (const g of Object.values(localData.goals)) {
            if (g) rawGoals.push(g);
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

    const taskCounts = new Map<string, { total: number; done: number }>();
    for (const t of rawTasks) {
      if (t.deletedAt !== null || typeof t.goalId !== "string" || !t.goalId) continue;
      const cur = taskCounts.get(t.goalId) ?? { total: 0, done: 0 };
      cur.total += 1;
      if (t.completed === true) cur.done += 1;
      taskCounts.set(t.goalId, cur);
    }

    const out: TodoGoalOption[] = [];
    const seen = new Set<string>();
    for (const g of rawGoals) {
      if (
        typeof g.id !== "string" ||
        typeof g.title !== "string" ||
        !g.title.trim() ||
        g.deletedAt !== null ||
        g.archived === true ||
        seen.has(g.id)
      ) {
        continue;
      }
      seen.add(g.id);
      const tc = taskCounts.get(g.id);
      const percent =
        tc && tc.total > 0
          ? Math.round((tc.done / tc.total) * 100)
          : typeof g.manualProgress === "number"
            ? Math.max(0, Math.min(100, Math.round(g.manualProgress)))
            : 0;
      out.push({
        id: g.id,
        title: g.title.trim(),
        color: typeof g.color === "string" ? g.color : "#10b981",
        targetDate: typeof g.targetDate === "string" ? g.targetDate : null,
        percent
      });
    }

    return out.sort((a, b) => a.title.localeCompare(b.title));
  }
}
