import { describe, expect, it } from "vitest";
import { DashboardService, type NexusSDKLike } from "../src/core/dashboard-service";

describe("Nexus Home V1.0", () => {
  it("aggregates Todo, Long-Term Goals, Pomodoro focus time, Reader books, Bookmarks, and Inbox moments", async () => {
    const now = new Date("2026-12-22T10:30:00+08:00").getTime();
    const store = new Map<string, Map<string, unknown>>([
      [
        "nexus-todo",
        new Map<string, unknown>([
          ["goal-g1", { id: "g1", title: "完成 ICT 课程", color: "#10b981", targetDate: "2027-03-01", manualProgress: 0, archived: false, deletedAt: null }],
          ["task-t1", { id: "t1", listId: "inbox", goalId: "g1", title: "复习第一步笔记", completed: false, dueDate: "2026-12-22", priority: 2, updatedAt: 100, deletedAt: null }],
          ["task-t2", { id: "t2", listId: "inbox", goalId: "g1", title: "整理术语表", completed: true, dueDate: "2026-12-21", priority: 1, updatedAt: 100, deletedAt: null }]
        ])
      ],
      [
        "nexus-pomodoro",
        new Map<string, unknown>([
          ["timer-state", { mode: "pomodoro", status: "running", endAt: now + 15 * 60_000, label: "完成 ICT 课程", updatedAt: now }],
          ["sess-1", { id: "s1", durationMinutes: 25, completedAt: now - 3600_000, target: { type: "goal", id: "g1" }, deletedAt: null }],
          ["sess-2", { id: "s2", durationMinutes: 45, completedAt: now - 1800_000, target: { type: "todo", id: "t1" }, deletedAt: null }]
        ])
      ],
      [
        "nexus-reader",
        new Map<string, unknown>([
          ["prog-b1", { id: "b1", bookPath: "Nexus/Reader/Books/数字极简.epub", title: "数字极简", percent: 42, lastReadAt: now - 5000 }],
          ["meta-b1", { id: "b1", bookPath: "Nexus/Reader/Books/数字极简.epub", title: "数字极简", coverPath: "Nexus/Reader/Covers/b1.jpg" }]
        ])
      ],
      [
        "bookmarks",
        new Map<string, unknown>([
          ["bm-1", { id: "1", title: "GitHub", url: "https://github.com", folderId: "bookmarks-bar", createdAt: now, deletedAt: null }]
        ])
      ]
    ]);

    const sdk: NexusSDKLike = {
      auth: { isAuthenticated: () => true },
      sync: { getConnectionState: () => "connected" },
      storage: {
        async get(ns, key) {
          return (store.get(ns)?.get(key) as never) ?? null;
        },
        async set(ns, key, value) {
          if (!store.has(ns)) store.set(ns, new Map());
          store.get(ns)!.set(key, structuredClone(value));
        },
        async list(ns) {
          return Array.from(store.get(ns)?.entries() ?? []).map(([key, value]) => ({
            key,
            value: structuredClone(value)
          }));
        }
      }
    };

    const svc = new DashboardService(
      {
        readPluginJson: async () => null,
        loadRecentMoments: async () => [
          {
            path: "Nexus/Inbox/Moments/2026/12/2026-12-22-001.md",
            text: "今天学习状态拉满",
            createdAt: now - 600_000,
            locationName: "上海",
            firstImagePath: "",
            imageCount: 0
          }
        ],
        loadVaultActivityDates: async () => ({
          noteDates: ["2026-12-22", "2026-12-21"],
          momentDates: ["2026-12-22"]
        })
      },
      () => sdk,
      () => now
    );

    const data = await svc.loadDashboard();
    expect(data.syncStatus).toBe("synced");
    expect(data.todayTasks).toHaveLength(1);
    expect(data.todayTasks[0]?.goalTitle).toBe("完成 ICT 课程");
    expect(data.goals).toHaveLength(1);
    expect(data.goals[0]?.percent).toBe(50);
    // Goal aggregates BOTH direct goal focus (25m) + linked task focus (45m) = 70m!
    expect(data.goals[0]?.focusMinutes).toBe(70);
    expect(data.pomodoro.todayCount).toBe(2);
    expect(data.pomodoro.todayMinutes).toBe(70);
    expect(data.pomodoro.activeStatus).toBe("running");
    expect(data.recentBooks[0]?.percent).toBe(42);
    expect(data.bookmarks[0]?.domain).toBe("github.com");
    expect(data.recentMoments[0]?.locationName).toBe("上海");
    expect(data.heatmap.weeks).toHaveLength(53);
    expect(data.heatmap.activeDays).toBeGreaterThanOrEqual(2);
    expect(data.heatmap.totalActions).toBeGreaterThanOrEqual(5);

    // Completing task directly on dashboard updates Todo storage & pushes goal to 100%
    expect(await svc.completeTodoTask("t1")).toBe(true);
    const updated = await svc.loadDashboard();
    expect(updated.todayTasks).toHaveLength(0);
    expect(updated.goals[0]?.percent).toBe(100);
  });
});
