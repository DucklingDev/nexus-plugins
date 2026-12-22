import { Plugin } from "obsidian";
import { FinanceService } from "./core/finance-service";
import type { FinanceSnapshot } from "./models/finance";
import { NexusFinanceView, VIEW_TYPE_NEXUS_FINANCE } from "./ui/finance-view";
import { TransactionModal } from "./ui/modals";
import { NexusFinanceSettingTab } from "./ui/settings-tab";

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
