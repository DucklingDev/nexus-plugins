import { describe, expect, it } from "vitest";
import {
  type LocalPomodoroStore,
  type NexusSDKLike,
  PomodoroService
} from "../src/core/pomodoro-service";
import {
  type PomodoroSnapshot,
  formatCountdown,
  formatMinutesLabel,
  formatStopwatch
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

describe("Nexus Pomodoro V1.2 (Pomodoro Sets + Countdown + Stopwatch)", () => {
  it("formats countdown, stopwatch, and duration labels cleanly", () => {
    expect(formatCountdown(45 * 60_000)).toBe("45:00");
    expect(formatCountdown(90 * 60_000)).toBe("1:30:00");
    expect(formatStopwatch(0)).toBe("00:00");
    expect(formatStopwatch(65_000)).toBe("01:05");
    expect(formatStopwatch(3661_000)).toBe("1:01:01");
    expect(formatMinutesLabel(45)).toBe("45 分钟");
    expect(formatMinutesLabel(95)).toBe("1h 35m");
  });

  it("runs classic multi-set Pomodoro (selectable sets + inter-set break) and completes cleanly", async () => {
    let clock = new Date("2026-12-22T09:00:00+08:00").getTime();
    const svc = new PomodoroService(createMemoryStore(), () => null, () => clock);
    await svc.init();

    await svc.setPomodoroSets(2);
    expect(svc.timer.totalSets).toBe(2);
    expect(svc.timer.currentSet).toBe(1);

    await svc.setLabel("写周报");
    await svc.start();
    expect(svc.timer.status).toBe("running");

    // Finish set 1 -> enters 5-min inter-set break and advances currentSet to 2
    clock += 25 * 60_000;
    const ev1 = await svc.checkCompletion();
    expect(ev1?.session?.durationMinutes).toBe(25);
    expect(svc.timer.subPhase).toBe("break");
    expect(svc.timer.currentSet).toBe(2);

    // Finish 5-min break -> auto-starts set 2 focus
    clock += 5 * 60_000;
    await svc.checkCompletion();
    expect(svc.timer.subPhase).toBe("focus");
    expect(svc.timer.status).toBe("running");

    // Finish set 2 (final set) -> resets to idle set 1
    clock += 25 * 60_000;
    const ev2 = await svc.checkCompletion();
    expect(ev2?.message).toContain("全部 2 组");
    expect(svc.timer.status).toBe("idle");
    expect(svc.timer.currentSet).toBe(1);

    const stats = svc.getDetailedStats("today");
    expect(stats.todayCount).toBe(2);
    expect(stats.todayMinutes).toBe(50);
  });

  it("supports customizable Countdown (default 45m) and Stopwatch (count-up + finish/record)", async () => {
    let clock = new Date("2026-12-22T14:00:00+08:00").getTime();
    const { sdk, data } = createSharedSdk();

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
        ]
      ])
    );

    const svc = new PomodoroService(createMemoryStore(), () => sdk, () => clock);
    await svc.init();

    // 1. Countdown mode (default 45m, change to 60m, attach Todo task)
    await svc.switchMode("countdown");
    expect(svc.timer.countdownMinutes).toBe(45);
    await svc.setCountdownMinutes(60);
    expect(svc.getRemainingMs()).toBe(60 * 60_000);
    await svc.setTarget({ type: "todo", id: "t1", name: "完成季度复盘" });
    await svc.start();
    clock += 60 * 60_000;
    const cdEv = await svc.checkCompletion();
    expect(cdEv?.session?.durationMinutes).toBe(60);
    expect(cdEv?.session?.mode).toBe("countdown");

    // 2. Stopwatch mode (count up 32m on a Folder, pause 5m, finish and record)
    await svc.switchMode("stopwatch");
    await svc.setTarget({ type: "folder", id: "ICT", name: "ICT" });
    await svc.start();
    clock += 20 * 60_000;
    await svc.pause();
    expect(svc.getElapsedMs()).toBe(20 * 60_000);
    clock += 5 * 60_000; // paused time should NOT count
    expect(svc.getElapsedMs()).toBe(20 * 60_000);
    await svc.start();
    clock += 12 * 60_000;
    const swSession = await svc.finishStopwatch();
    expect(swSession?.durationMinutes).toBe(32);
    expect(swSession?.mode).toBe("stopwatch");
    expect(svc.timer.status).toBe("idle");

    const stats = svc.getDetailedStats("week");
    expect(stats.rangeCount).toBe(2);
    expect(stats.rangeMinutes).toBe(92);
    expect(stats.targetBreakdown.map((b) => b.type).sort()).toEqual(["folder", "todo"]);
  });

  it("syncs live timer across devices without duplicating sessions or touching .conflict- files", async () => {
    let clock = new Date("2026-12-22T10:00:00+08:00").getTime();
    const { sdk, data, emit, getSetCalls } = createSharedSdk();

    const mac = new PomodoroService(createMemoryStore(), () => sdk, () => clock);
    const phone = new PomodoroService(createMemoryStore(), () => sdk, () => clock);
    await mac.init();
    await phone.init();

    await mac.switchMode("countdown");
    await mac.setTarget({ type: "folder", id: "ICT", name: "ICT" });
    await mac.start();
    emit("storage:changed", { namespace: "nexus-pomodoro", key: "timer-state" });
    await new Promise((r) => setTimeout(r, 15));

    expect(phone.timer.mode).toBe("countdown");
    expect(phone.timer.status).toBe("running");
    expect(phone.timer.target?.name).toBe("ICT");

    clock += 45 * 60_000;
    await mac.checkCompletion();
    await phone.checkCompletion();
    await mac.syncFromSdk(true);
    await phone.syncFromSdk(true);

    expect(mac.listTodaySessions()).toHaveLength(1);
    expect(phone.listTodaySessions()).toHaveLength(1);

    // Ignore .conflict- keys
    data.get("nexus-pomodoro")!.set("timer-state.conflict-phone-2026", {
      ...mac.timer,
      updatedAt: mac.timer.updatedAt - 50_000
    });
    const beforeSets = getSetCalls();
    await mac.syncFromSdk(true);
    expect(getSetCalls()).toBe(beforeSets);
  });
});
