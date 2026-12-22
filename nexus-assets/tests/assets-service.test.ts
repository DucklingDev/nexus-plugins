import { describe, expect, it } from "vitest";
import { AssetsService, type NexusSdkLike } from "../src/core/assets-service";
import { type AssetSnapshot, computeAssetMetrics } from "../src/models/asset";

function createMemoryHost(sdk?: NexusSdkLike) {
  let snap: AssetSnapshot | null = null;
  return {
    async loadLocalSnapshot() {
      return snap;
    },
    async saveLocalSnapshot(next: AssetSnapshot) {
      snap = structuredClone(next);
    },
    getNexusSdk: () => sdk ?? null
  };
}

function createMockSdk(): { sdk: NexusSdkLike; store: Map<string, unknown> } {
  const store = new Map<string, unknown>();
  const listeners = new Map<string, Set<(p?: { namespace?: string; key?: string }) => void>>();
  const sdk: NexusSdkLike = {
    storage: {
      async get<T>(_ns: string, key: string) {
        return (store.get(key) as T) ?? null;
      },
      async set(_ns: string, key: string, data: unknown) {
        store.set(key, structuredClone(data));
        for (const cb of listeners.get("storage:changed") ?? []) {
          cb({ namespace: "nexus-assets", key });
        }
      },
      async list() {
        return Array.from(store.entries()).map(([key, value]) => ({ key, value }));
      }
    },
    events: {
      on: (event, cb) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
        return () => set.delete(cb);
      }
    }
  };
  return { sdk, store };
}

describe("Nexus Assets V1.0", () => {
  it("computes cost-per-day, extra costs, resale recovery, and per-use pricing accurately", async () => {
    const svc = new AssetsService(createMemoryHost());
    await svc.init();

    const laptop = await svc.saveItem({
      name: "MacBook Pro",
      brand: "Apple",
      category: "数码电子",
      currency: "CNY",
      price: 10000,
      extraCosts: [{ id: "e1", name: "AppleCare+", amount: 2000, date: "2026-01-01" }],
      purchaseDate: "2026-01-01",
      pricingMode: "per_day",
      useCount: 0,
      expectedDays: 1000,
      status: "active",
      note: "主力机",
      tags: []
    });

    // 100 days inclusive (2026-01-01 to 2026-04-10 = 99 diff + 1 = 100 days)
    const m = computeAssetMetrics(laptop, new Date(2026, 3, 10));
    expect(m.totalSpent).toBe(12000);
    expect(m.daysUsed).toBe(100);
    expect(m.costPerDay).toBe(120);
    expect(m.longevityPercent).toBe(10);

    // Retire & sell for 7000 -> netCost 5000 / 100 days = 50/day
    const retired = await svc.retireItem(laptop.id, 7000, "2026-04-10");
    const mRet = computeAssetMetrics(retired!, new Date(2026, 11, 22));
    expect(mRet.daysUsed).toBe(100);
    expect(mRet.netCost).toBe(5000);
    expect(mRet.costPerDay).toBe(50);

    // Per-use item
    const camera = await svc.saveItem({
      name: "Sony A7C2",
      category: "摄影影音",
      currency: "CNY",
      price: 12000,
      extraCosts: [],
      purchaseDate: "2026-12-01",
      pricingMode: "per_use",
      useCount: 9,
      status: "active",
      note: "",
      tags: []
    });
    const used = await svc.incrementUseCount(camera.id, 1);
    const mCam = computeAssetMetrics(used!, new Date(2026, 11, 22));
    expect(mCam.costPerUse).toBe(1200);
    expect(mCam.primaryUnitLabel).toBe("/ 次");
  });

  it("syncs items across two devices via Nexus SDK and ignores .conflict- keys", async () => {
    const { sdk, store } = createMockSdk();
    store.set("item-bad.conflict-1", { id: "item-bad", name: "Bad", price: 999, updatedAt: Date.now() });

    const devA = new AssetsService(createMemoryHost(sdk));
    const devB = new AssetsService(createMemoryHost(sdk));
    await devA.init();
    await devB.init();

    const created = await devA.saveItem({
      name: "Sony XM5",
      category: "摄影影音",
      currency: "CNY",
      price: 2000,
      extraCosts: [],
      purchaseDate: "2026-12-01",
      pricingMode: "per_day",
      useCount: 0,
      status: "active",
      photoThumb: "data:image/webp;base64,AAA",
      note: "",
      tags: []
    });

    await devB.syncFromSdk();
    const listB = devB.getItems({ status: "all" });
    expect(listB.some((i) => i.id === created.id && i.photoThumb === "data:image/webp;base64,AAA")).toBe(true);
    expect(listB.some((i) => i.id === "item-bad")).toBe(false);
  });
});
