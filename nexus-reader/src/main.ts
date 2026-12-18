import { Plugin } from "obsidian";
import { ReaderService } from "./core/reader-service";
import type { ReaderSnapshot } from "./models/reader";
import { NexusReaderView, VIEW_TYPE_NEXUS_READER } from "./ui/reader-view";
import { NexusReaderSettingTab } from "./ui/settings-tab";

export default class NexusReaderPlugin extends Plugin {
  service!: ReaderService;
  private sdkPollTimer: number | null = null;
  private fallbackTimer: number | null = null;

  async onload(): Promise<void> {
    this.service = new ReaderService({
      load: async () => (await this.loadData()) as ReaderSnapshot | null,
      save: async (snapshot) => {
        await this.saveData(snapshot);
      }
    });

    await this.service.init();

    this.registerDomEvent(window, "nexus-sdk-ready" as keyof WindowEventMap, () => {
      if (this.service.tryAttachSdk()) {
        void this.service.syncFromSdk(true);
      }
    });

    let attempts = 0;
    this.sdkPollTimer = window.setInterval(() => {
      attempts++;
      if (this.service.tryAttachSdk()) {
        void this.service.syncFromSdk(true);
        if (this.sdkPollTimer !== null) {
          window.clearInterval(this.sdkPollTimer);
          this.sdkPollTimer = null;
        }
      } else if (attempts >= 30 && this.sdkPollTimer !== null) {
        window.clearInterval(this.sdkPollTimer);
        this.sdkPollTimer = null;
      }
    }, 500);

    this.fallbackTimer = window.setInterval(() => {
      if (!document.hidden) {
        void this.service.syncFromSdk(true);
      }
    }, 60_000);

    this.registerDomEvent(document, "visibilitychange", () => {
      if (!document.hidden) {
        void this.service.syncFromSdk(true);
      }
    });

    this.registerView(VIEW_TYPE_NEXUS_READER, (leaf) => new NexusReaderView(leaf, this.service));

    this.addRibbonIcon("book-open", "打开 Nexus Reader 书架", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-reader",
      name: "打开 Nexus Reader 书架",
      callback: () => void this.activateView()
    });

    this.addSettingTab(new NexusReaderSettingTab(this.app, this));
  }

  onunload(): void {
    if (this.sdkPollTimer !== null) {
      window.clearInterval(this.sdkPollTimer);
      this.sdkPollTimer = null;
    }
    if (this.fallbackTimer !== null) {
      window.clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    this.service?.destroy();
  }

  private async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_READER)[0];
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_NEXUS_READER, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}
