import { describe, expect, it } from "vitest";
import { type LocalSortStore, type NexusSDKLike, SortService } from "../src/core/sort-service";
import {
  type SortSnapshot,
  applyCustomOrder,
  folderOrderId,
  reorderNameList
} from "../src/models/sort";

function createMemoryStore(): LocalSortStore {
  let snap: SortSnapshot | null = null;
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

describe("Nexus Sort V1.0", () => {
  it("reorders sibling lists cleanly for before/after drops and preserves unsorted new items", () => {
    const initial = ["第二步", "第六步", "第三步", "第一步"];
    const step1 = reorderNameList(initial, "第一步", "第二步", "before");
    expect(step1).toEqual(["第一步", "第二步", "第六步", "第三步"]);

    const step2 = reorderNameList(step1, "第三步", "第二步", "after");
    expect(step2).toEqual(["第一步", "第二步", "第三步", "第六步"]);

    // New item "第七步" not yet in saved order appears naturally at the end
    const withNew = applyCustomOrder(["第七步", "第六步", "第一步", "第三步", "第二步"], (x) => x, step2);
    expect(withNew).toEqual(["第一步", "第二步", "第三步", "第六步", "第七步"]);
  });

  it("persists drag reorder, tracks file & folder renames, and syncs live across devices", async () => {
    const { sdk, data, emit, getSetCalls } = createSharedSdk();
    const mac = new SortService(createMemoryStore(), () => sdk);
    const ipad = new SortService(createMemoryStore(), () => sdk);
    await mac.init();
    await ipad.init();

    // Drag "第一步.md" before "第二步.md" inside "ICT" on Mac
    await mac.moveItem("ICT", ["第二步.md", "第三步.md", "第一步.md"], "第一步.md", "第二步.md", "before");

    // Simulate live Nexus Sync push to iPad
    emit("storage:changed", { namespace: "nexus-sort", key: `order-${folderOrderId("ICT")}` });
    await new Promise((r) => setTimeout(r, 15));

    expect(ipad.getFolderOrder("ICT")).toEqual(["第一步.md", "第二步.md", "第三步.md"]);

    // Rename "第一步.md" -> "01-基本语言.md" inside "ICT" -> order stays intact!
    await mac.handleVaultRename("ICT/第一步.md", "ICT/01-基本语言.md");
    expect(mac.getFolderOrder("ICT")).toEqual(["01-基本语言.md", "第二步.md", "第三步.md"]);

    // Inject stale .conflict- key and ensure syncFromSdk ignores it completely
    data.get("nexus-sort")!.set(`order-${folderOrderId("ICT")}.conflict-ipad-2026`, {
      id: folderOrderId("ICT"),
      folderPath: "ICT",
      order: ["stale"],
      updatedAt: 1,
      deletedAt: null
    });
    const beforeSets = getSetCalls();
    await mac.syncFromSdk(true);
    expect(getSetCalls()).toBe(beforeSets);

    // Reset folder on Mac -> tombstone syncs to iPad
    await mac.resetFolder("ICT");
    await ipad.syncFromSdk(true);
    expect(ipad.getFolderOrder("ICT")).toBeNull();
  });
});
