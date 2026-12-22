import { Plugin } from "obsidian";
import { AssetsService } from "./core/assets-service";
import type { AssetSnapshot } from "./models/asset";
import { AssetEditModal } from "./ui/asset-modal";
import { NexusAssetsView, VIEW_TYPE_NEXUS_ASSETS } from "./ui/assets-view";

export default class NexusAssetsPlugin extends Plugin {
  service!: AssetsService;
  private sdkPollTimer: number | null = null;

  async onload(): Promise<void> {
    this.service = new AssetsService({
      loadLocalSnapshot: async () => {
        const data = (await this.loadData()) as AssetSnapshot | null;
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
      VIEW_TYPE_NEXUS_ASSETS,
      (leaf) => new NexusAssetsView(leaf, this.service)
    );

    this.addRibbonIcon("package", "打开 Nexus 长期主义", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-assets",
      name: "打开长期主义物品资产",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "add-nexus-asset",
      name: "添加新物品",
      callback: () => new AssetEditModal(this.app, this.service).open()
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
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_ASSETS)[0];
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_NEXUS_ASSETS, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}
