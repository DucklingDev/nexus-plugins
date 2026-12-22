import { Plugin, requestUrl } from "obsidian";
import { FinanceService } from "./core/finance-service";
import { type FinanceSnapshot, SUPPORTED_CURRENCIES } from "./models/finance";
import { NexusFinanceView, VIEW_TYPE_NEXUS_FINANCE } from "./ui/finance-view";
import { TransactionModal } from "./ui/modals";
import { NexusFinanceSettingTab } from "./ui/settings-tab";

async function fetchLiveCnyRates(): Promise<Record<string, number> | null> {
  const codes = SUPPORTED_CURRENCIES.map((c) => c.code);
  const parseFromCnyBase = (ratesPerCny: Record<string, number>): Record<string, number> => {
    const out: Record<string, number> = { CNY: 1 };
    for (const code of codes) {
      if (code === "CNY" || code === "USDT") continue;
      const perCny = ratesPerCny[code];
      if (typeof perCny === "number" && perCny > 0) {
        out[code] = Math.round((1 / perCny) * 10000) / 10000;
      }
    }
    if (out.USD) out.USDT = out.USD;
    return out;
  };

  // Source 1: open.er-api.com (free, no key, includes HKD/SGD/CNY/USD/JPY/EUR/GBP/AUD/CAD)
  try {
    const res = await requestUrl({
      url: "https://open.er-api.com/v6/latest/CNY",
      method: "GET"
    });
    const json = res.json as { result?: string; rates?: Record<string, number> };
    if (json?.rates && typeof json.rates.USD === "number") {
      return parseFromCnyBase(json.rates);
    }
  } catch {
    // fallback below
  }

  // Source 2: api.frankfurter.app (ECB rates, free, no key)
  try {
    const res = await requestUrl({
      url: "https://api.frankfurter.app/latest?from=CNY",
      method: "GET"
    });
    const json = res.json as { rates?: Record<string, number> };
    if (json?.rates && typeof json.rates.USD === "number") {
      return parseFromCnyBase(json.rates);
    }
  } catch {
    // offline
  }

  return null;
}

export default class NexusFinancePlugin extends Plugin {
  service!: FinanceService;
  private sdkPollTimer: number | null = null;

  async onload(): Promise<void> {
    this.service = new FinanceService({
      loadLocalSnapshot: async () => {
        const data = (await this.loadData()) as FinanceSnapshot | null;
        return data ?? null;
      },
      saveLocalSnapshot: async (snapshot) => {
        await this.saveData(snapshot);
      },
      fetchLiveRates: fetchLiveCnyRates
    });

    await this.service.init();

    // Silently refresh exchange rates on startup if older than 6 hours
    const lastUpdated = this.service.getPrefs().ratesUpdatedAt ?? 0;
    if (Date.now() - lastUpdated > 6 * 60 * 60 * 1000) {
      void this.service.refreshExchangeRates(true);
    }

    this.registerDomEvent(window, "nexus-sdk-ready" as keyof WindowEventMap, () => {
      if (this.service.tryAttachSdk()) {
        void this.service.syncFromSdk();
      }
    });

    let attempts = 0;
    this.sdkPollTimer = window.setInterval(() => {
      attempts++;
      if (this.service.tryAttachSdk()) {
        void this.service.syncFromSdk();
        if (this.sdkPollTimer !== null) {
          window.clearInterval(this.sdkPollTimer);
          this.sdkPollTimer = null;
        }
      } else if (attempts >= 30 && this.sdkPollTimer !== null) {
        window.clearInterval(this.sdkPollTimer);
        this.sdkPollTimer = null;
      }
    }, 500);

    this.registerView(
      VIEW_TYPE_NEXUS_FINANCE,
      (leaf) => new NexusFinanceView(leaf, this.service)
    );

    this.addRibbonIcon("wallet", "打开 Nexus 记账", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-finance",
      name: "打开 Nexus 记账",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "quick-add-transaction",
      name: "快速记一笔",
      callback: () => new TransactionModal(this.app, this.service, undefined, "expense").open()
    });

    this.addSettingTab(new NexusFinanceSettingTab(this.app, this));
  }

  onunload(): void {
    if (this.sdkPollTimer !== null) {
      window.clearInterval(this.sdkPollTimer);
      this.sdkPollTimer = null;
    }
    this.service?.destroy();
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_FINANCE)[0];
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_NEXUS_FINANCE, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}
