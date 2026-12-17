import { describe, expect, it } from "vitest";
import {
  type LocalSnapshotStore,
  type NexusSDKLike,
  TodoService
} from "../src/core/todo-service";
import { INBOX_LIST_ID, type TodoSnapshot, formatDueDateLabel, parseTaskDateFromTitle } from "../src/models/todo";

function createMemoryStore(): LocalSnapshotStore {
  let snapshot: TodoSnapshot | null = null;
  return {
    async load() {
      return snapshot ? structuredClone(snapshot) : null;
    },
    async save(next) {
      snapshot = structuredClone(next);
    }
  };
}

function createSharedSdk(): NexusSDKLike {
  const data = new Map<string, Map<string, unknown>>();
  const listeners = new Set<(payload: { namespace?: string; key?: string }) => void>();
  return {
    auth: { isAuthenticated: () => true },
    sync: { getConnectionState: () => "connected" },
    storage: {
      async get(ns, key) {
        return (data.get(ns)?.get(key) as never) ?? null;
      },
      async set(ns, key, value) {
        if (!data.has(ns)) data.set(ns, new Map());
        data.get(ns)!.set(key, structuredClone(value));
        for (const cb of listeners) cb({ namespace: ns, key });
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
      on(_event, cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }
    }
  };
}

describe("Nexus Todo V1.0", () => {
  it("supports offline CRUD, list deletion fallback to inbox, smart views, and persistence", async () => {
    const store = createMemoryStore();
    const svc = new TodoService(store, () => null);
    await svc.init();
    expect(svc.getSyncStatus()).toBe("local");

    const work = await svc.createList("工作", "#6366f1");
    const t1 = await svc.createTask({ title: "写周报", listId: work.id, dueDate: "2026-12-18", priority: 3 });
    const t2 = await svc.createTask({ title: "买牛奶", dueDate: "2026-12-20", priority: 1 });
    await svc.createTask({ title: "已逾期任务", dueDate: "2026-12-10", priority: 2 });

    expect(svc.queryTasks("today", "", "2026-12-18").map((t) => t.title)).toEqual(["已逾期任务", "写周报"]);
    expect(svc.queryTasks("upcoming", "", "2026-12-18").map((t) => t.title)).toEqual(["买牛奶"]);
    expect(svc.queryTasks(`list:${work.id}`, "", "2026-12-18").map((t) => t.id)).toEqual([t1.id]);

    // Deleting custom list moves its tasks safely back to Inbox
    await svc.deleteList(work.id);
    expect(svc.getActiveLists()).toHaveLength(0);
    expect(svc.getTaskById(t1.id)?.listId).toBe(INBOX_LIST_ID);

    // Toggle completed
    await svc.toggleTask(t2.id);
    expect(svc.queryTasks("completed", "", "2026-12-18").map((t) => t.id)).toEqual([t2.id]);

    // Reload from local snapshot
    const reloaded = new TodoService(store, () => null);
    await reloaded.init();
    expect(reloaded.getAllActiveTasks()).toHaveLength(3);
  });

  it("syncs per-record changes and tombstones across two devices via Nexus SDK without clobbering", async () => {
    const sdk = createSharedSdk();
    const mac = new TodoService(createMemoryStore(), () => sdk);
    const phone = new TodoService(createMemoryStore(), () => sdk);
    await mac.init();
    await phone.init();

    // Both devices create tasks concurrently
    const macTask = await mac.createTask({ title: "Mac 任务", dueDate: "2026-12-18" });
    const phoneTask = await phone.createTask({ title: "Phone 任务", priority: 2 });

    await mac.syncFromSdk();
    await phone.syncFromSdk();

    expect(mac.getAllActiveTasks().map((t) => t.title).sort()).toEqual(["Mac 任务", "Phone 任务"]);
    expect(phone.getAllActiveTasks().map((t) => t.title).sort()).toEqual(["Mac 任务", "Phone 任务"]);

    // Phone deletes Mac's task -> tombstone propagates cleanly to Mac
    await phone.deleteTask(macTask.id);
    await mac.syncFromSdk();
    expect(mac.getTaskById(macTask.id)).toBeNull();
    expect(mac.getTaskById(phoneTask.id)?.title).toBe("Phone 任务");
  });

  it("formats due dates cleanly for overdue, today, tomorrow, and upcoming", () => {
    expect(formatDueDateLabel("2026-12-17", "2026-12-18").status).toBe("overdue");
    expect(formatDueDateLabel("2026-12-18", "2026-12-18")).toEqual({ label: "今天", status: "today" });
    expect(formatDueDateLabel("2026-12-19", "2026-12-18")).toEqual({ label: "明天", status: "tomorrow" });
    expect(formatDueDateLabel("2026-12-25", "2026-12-18")).toEqual({ label: "12-25", status: "upcoming" });
    expect(formatDueDateLabel("2027-02-10", "2026-12-18")).toEqual({ label: "2027-02-10", status: "upcoming" });
    expect(formatDueDateLabel("2025-11-01", "2026-12-18")).toEqual({ label: "已逾期 · 2025-11-01", status: "overdue" });
  });

  it("parses natural dates from task titles (M-D, Chinese date, YYYY-MM-DD, and relative keywords)", () => {
    const now = new Date(2026, 11, 18); // 2026-12-18
    expect(parseTaskDateFromTitle("注销公司 公式 12-21", now)).toEqual({
      title: "注销公司 公式",
      dueDate: "2026-12-21"
    });
    expect(parseTaskDateFromTitle("12月21日 提交材料", now)).toEqual({
      title: "提交材料",
      dueDate: "2026-12-21"
    });
    expect(parseTaskDateFromTitle("年度复盘 2027-01-05", now)).toEqual({
      title: "年度复盘",
      dueDate: "2027-01-05"
    });
    expect(parseTaskDateFromTitle("明天 寄快递", now)).toEqual({
      title: "寄快递",
      dueDate: "2026-12-19"
    });
    // Invalid dates should not trigger
    expect(parseTaskDateFromTitle("检查 13-40 错误码", now)).toEqual({
      title: "检查 13-40 错误码",
      dueDate: null
    });
  });
});
