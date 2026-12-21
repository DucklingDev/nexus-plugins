import { describe, expect, it } from "vitest";
import {
  type LocalPomodoroStore,
  type NexusSDKLike,
  PomodoroService
} from "../src/core/pomodoro-service";
import {
  type PomodoroSnapshot,
  formatCountdown,
  formatMinutesLabel
} from "../src/models/pomodoro";

function createMemoryStore(): LocalPomodoroStore {
  let snap: PomodoroSnapshot | null = null;
  return {
    async load() {
      return snap ? structuredClone(snap) : null;
    },
    async save(next) {
      snap = structuredClone(next);
    }
  };
}

function createSharedSdk() {
  const data = new Map<string, Map<string, unknown>>();
  const listeners = new Map<string, Set<(payload: { namespace?: string; key?: string }) => void>>();
  let setCalls = 0;

  const sdk: NexusSDKLike = {
    auth: { isAuthenticated: () => true },
    sync: { getConnectionState: () => "connected" },
    storage: {
      async get(ns, key) {
        return (data.get(ns)?.get(key) as never) ?? null;
      },
      async set(ns, key, value) {
        setCalls++;
        if (!data.has(ns)) data.set(ns, new Map());
        data.get(ns)!.set(key, structuredClone(value));
      },
      async list(ns) {
        const bucket = data.get(ns);
        if (!bucket) return [];
        return Array.from(bucket.entries()).map(([key, value]) => ({
          key,
          value: structuredClone(value)
        }));
      }
    },
    events: {
      on(event, cb) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(cb);
        return () => listeners.get(event)?.delete(cb);
      }
    }
  };

  const emit = (event: string, payload: { namespace?: string; key?: string }) => {
    for (const cb of listeners.get(event) ?? []) cb(payload);
  };

  return { sdk, data, emit, getSetCalls: () => setCalls };
}

describe("Nexus Pomodoro V1.0", () => {
  it("formats countdown and duration labels cleanly", () => {
    expect(formatCountdown(25 * 60_000)).toBe("25:00");
    expect(formatCountdown(61_000)).toBe("01:01");
    expect(formatCountdown(500)).toBe("00:01");
    expect(formatCountdown(0)).toBe("00:00");
    expect(formatMinutesLabel(45)).toBe("45 分钟");
    expect(formatMinutesLabel(60)).toBe("1 小时");
    expect(formatMinutesLabel(95)).toBe("1h 35m");
  });

  it("handles start, pause, resume, completion, long-break cycle, and stats accurately", async () => {
    let clock = new Date("2026-12-22T09:00:00+08:00").getTime();
    const svc = new PomodoroService(createMemoryStore(), () => null, () => clock);
    await svc.init();

    await svc.setLabel("写周报");
    await svc.start();
    expect(svc.timer.status).toBe("running");

    // Advance 10 minutes and pause
    clock += 10 * 60_000;
    expect(svc.getRemainingMs()).toBe(15 * 60_000);
    await svc.pause();
    expect(svc.timer.status).toBe("paused");
    expect(svc.getRemainingMs()).toBe(15 * 60_000);

    // Wait 5 minutes while paused -> remaining time must NOT decrease
    clock += 5 * 60_000;
    expect(svc.getRemainingMs()).toBe(15 * 60_000);

    // Resume and complete remaining 15 minutes
    await svc.start();
    clock += 15 * 60_000;
    const completed = await svc.checkCompletion();
    expect(completed?.completedMode).toBe("focus");
    expect(completed?.nextMode).toBe("shortBreak");
    expect(completed?.session?.label).toBe("写周报");
    expect(completed?.session?.durationMinutes).toBe(25);

    const stats = svc.getDetailedStats("today");
    expect(stats.todayCount).toBe(1);
    expect(stats.todayMinutes).toBe(25);
    expect(stats.streakDays).toBe(1);
    expect(stats.bestStreakDays).toBe(1);
    expect(stats.targetBreakdown).toHaveLength(1);
    expect(stats.targetBreakdown[0]?.name).toBe("写周报");
    expect(stats.peakSlotLabel).toContain("上午");
    expect(svc.listTodaySessions()).toHaveLength(1);
  });

  it("supports selecting Folder or Nexus Todo task as focus target and aggregates detailed breakdown stats", async () => {
    let clock = new Date("2026-12-22T14:00:00+08:00").getTime();
    const { sdk, data } = createSharedSdk();

    // Seed Nexus Todo tasks into shared SDK
    data.set(
      "nexus-todo",
      new Map<string, unknown>([
        ["list-work", { id: "work", name: "工作", color: "#ef4444", deletedAt: null }],
        [
          "task-1",
          {
            id: "t1",
            listId: "work",
            title: "完成季度复盘",
            completed: false,
            dueDate: "2026-12-22",
            priority: 3,
            deletedAt: null
          }
        ],
        [
          "task-done",
          {
            id: "t2",
            listId: "work",
            title: "已完成任务",
            completed: true,
            dueDate: null,
            priority: 0,
            deletedAt: null
          }
        ]
      ])
    );

    const svc = new PomodoroService(createMemoryStore(), () => sdk, () => clock);
    await svc.init();

    const todos = await svc.listTodoTasks();
    expect(todos).toHaveLength(1);
    expect(todos[0]?.title).toBe("完成季度复盘");
    expect(todos[0]?.listName).toBe("工作");

    // 1. Focus on Todo task
    await svc.setTarget({ type: "todo", id: "t1", name: "完成季度复盘" });
    await svc.start();
    clock += 25 * 60_000;
    await svc.checkCompletion();

    // 2. Focus on Folder
    await svc.switchMode("focus");
    await svc.setTarget({ type: "folder", id: "学习/算法", name: "学习/算法" });
    await svc.start();
    clock += 25 * 60_000;
    await svc.checkCompletion();

    const weekStats = svc.getDetailedStats("week");
    expect(weekStats.rangeCount).toBe(2);
    expect(weekStats.rangeMinutes).toBe(50);
    expect(weekStats.targetBreakdown).toHaveLength(2);
    expect(weekStats.targetBreakdown.map((b) => b.type).sort()).toEqual(["folder", "todo"]);
    expect(weekStats.peakSlotLabel).toContain("下午");

    const monthStats = svc.getDetailedStats("month");
    expect(monthStats.trendBars).toHaveLength(30);
    const allStats = svc.getDetailedStats("all");
    expect(allStats.trendBars).toHaveLength(6);
  });

  it("syncs live countdown and completed sessions across two devices without duplicating records or touching .conflict- files", async () => {
    let clock = new Date("2026-12-22T10:00:00+08:00").getTime();
    const { sdk, data, emit, getSetCalls } = createSharedSdk();

    const mac = new PomodoroService(createMemoryStore(), () => sdk, () => clock);
    const phone = new PomodoroService(createMemoryStore(), () => sdk, () => clock);
    await mac.init();
    await phone.init();

    // Start on Mac -> live-sync to Phone
    await mac.setLabel("读《数字极简》");
    await mac.start();
    emit("storage:changed", { namespace: "nexus-pomodoro", key: "timer-state" });
    await new Promise((r) => setTimeout(r, 15));

    expect(phone.timer.status).toBe("running");
    expect(phone.timer.label).toBe("读《数字极简》");

    // Both devices finish at the same time -> deterministic session ID prevents duplicate records!
    clock += 25 * 60_000;
    await mac.checkCompletion();
    await phone.checkCompletion();
    await mac.syncFromSdk(true);
    await phone.syncFromSdk(true);

    expect(mac.listTodaySessions()).toHaveLength(1);
    expect(phone.listTodaySessions()).toHaveLength(1);

    // Inject stale .conflict- file and ensure syncFromSdk ignores it completely
    data.get("nexus-pomodoro")!.set("timer-state.conflict-phone-2026", {
      ...mac.timer,
      updatedAt: mac.timer.updatedAt - 50_000
    });
    const beforeSets = getSetCalls();
    await mac.syncFromSdk(true);
    expect(getSetCalls()).toBe(beforeSets);

    // Delete on Phone -> syncs tombstone to Mac
    const sid = phone.listTodaySessions()[0]!.id;
    await phone.deleteSession(sid);
    await mac.syncFromSdk(true);
    expect(mac.listTodaySessions()).toHaveLength(0);
  });
});
