import { Plugin } from "obsidian";
import { BookmarkService } from "./bookmark-service";
import type { LocalBookmarkStoreData } from "./models";
import { WindowNexusAdapter } from "./nexus-adapter";
import { BookmarkEditorModal } from "./ui/bookmark-modal";
import { NexusBookmarksView, VIEW_TYPE_NEXUS_BOOKMARKS } from "./ui/bookmarks-view";

export default class NexusBookmarksPlugin extends Plugin {
  service!: BookmarkService;

  async onload(): Promise<void> {
    this.service = new BookmarkService(
      {
        load: async () => (await this.loadData()) as LocalBookmarkStoreData | null,
        save: async (data) => {
          await this.saveData(data);
        }
      },
      new WindowNexusAdapter()
    );

    await this.service.init();

    this.registerView(
      VIEW_TYPE_NEXUS_BOOKMARKS,
      (leaf) => new NexusBookmarksView(leaf, this.service)
    );

    // 1. Ribbon icon entrypoint
    this.addRibbonIcon("bookmark", "打开 Nexus Bookmarks", () => {
      void this.activateView();
    });

    // 2. Command: Open Nexus Bookmarks
    this.addCommand({
      id: "open-nexus-bookmarks",
      name: "打开 Nexus Bookmarks",
      callback: () => {
        void this.activateView();
      }
    });

    // 3. Command: Add Bookmark
    this.addCommand({
      id: "add-nexus-bookmark",
      name: "添加书签",
      callback: () => {
        new BookmarkEditorModal(this.app, this.service, { mode: "add" }).open();
      }
    });

    // Silent fallback safety net every 60s (real-time sync is driven by WebSocket events)
    this.registerInterval(
      window.setInterval(() => {
        void this.service.syncWithNexus(false, true);
      }, 60_000)
    );

    // Silent catch-up when returning to foreground on mobile
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void this.service.syncWithNexus(false, true);
      }
    });
  }

  onunload(): void {
    this.service?.destroy();
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_BOOKMARKS);
    if (existing.length > 0 && existing[0]) {
      workspace.revealLeaf(existing[0]);
      return;
    }

    const leaf = workspace.getLeaf(true);
    await leaf.setViewState({
      type: VIEW_TYPE_NEXUS_BOOKMARKS,
      active: true
    });
    workspace.revealLeaf(leaf);
  }
}
