import { Plugin, requestUrl } from "obsidian";
import { JournalService } from "./core/journal-service";
import type { CachedKlineBundle, JournalSnapshot, Timeframe } from "./models/journal";
import { NexusJournalView, VIEW_TYPE_NEXUS_JOURNAL } from "./ui/journal-view";
import { TradeEditModal } from "./ui/modals";

export default class NexusJournalPlugin extends Plugin {
  service!: JournalService;
  private sdkPollTimer: number | null = null;

  async onload(): Promise<void> {
    this.service = new JournalService({
      loadLocalSnapshot: async () => {
        const data = (await this.loadData()) as JournalSnapshot | null;
        return data ?? null;
      },
      saveLocalSnapshot: async (snapshot) => {
        await this.saveData(snapshot);
      },
      readKlineCache: async (tradeId: string, timeframe: Timeframe) => {
        const path = `Nexus/Journal/Klines/${tradeId}/${timeframe}.json`;
        try {
          if (await this.app.vault.adapter.exists(path)) {
            const raw = await this.app.vault.adapter.read(path);
            return JSON.parse(raw) as CachedKlineBundle;
          }
        } catch {
          // ignore corrupted cache
        }
        return null;
      },
      writeKlineCache: async (bundle: CachedKlineBundle) => {
        const dirs = [
          "Nexus",
          "Nexus/Journal",
          "Nexus/Journal/Klines",
          `Nexus/Journal/Klines/${bundle.tradeId}`
        ];
        for (const d of dirs) {
          if (!(await this.app.vault.adapter.exists(d))) {
            await this.app.vault.adapter.mkdir(d);
          }
        }
        const path = `Nexus/Journal/Klines/${bundle.tradeId}/${bundle.timeframe}.json`;
        await this.app.vault.adapter.write(path, JSON.stringify(bundle));
      },
      httpFetcher: {
        getJson: async (url: string) => {
          const res = await requestUrl({
            url,
            method: "GET",
            headers: {
              "User-Agent": "Mozilla/5.0 (compatible; NexusJournal/1.0)"
            }
          });
          return res.json;
        }
      }
    });

    await this.service.init();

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
      VIEW_TYPE_NEXUS_JOURNAL,
      (leaf) => new NexusJournalView(leaf, this.service)
    );

    this.addRibbonIcon("candlestick-chart", "打开 Nexus 交易复盘", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-journal",
      name: "打开交易复盘工作台",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "add-nexus-trade",
      name: "记录一笔交易",
      callback: () => new TradeEditModal(this.app, this.service).open()
    });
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
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_JOURNAL)[0];
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_NEXUS_JOURNAL, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}
