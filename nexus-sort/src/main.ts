import { Notice, Plugin } from "obsidian";
import { SortService } from "./core/sort-service";
import { FileExplorerController } from "./explorer/explorer-controller";
import { type SortSnapshot, baseNameOf, parentPathOf } from "./models/sort";
import { NexusSortSettingTab } from "./ui/settings-tab";

export default class NexusSortPlugin extends Plugin {
  service!: SortService;
  controller!: FileExplorerController;
  private sdkPollTimer: number | null = null;

  async onload(): Promise<void> {
    this.service = new SortService({
      load: async () => (await this.loadData()) as SortSnapshot | null,
      save: async (snapshot) => {
        await this.saveData(snapshot);
      }
    });

    await this.service.init();
    this.controller = new FileExplorerController(this.app, this.service);

    this.service.subscribe(() => {
      this.controller.refreshSort();
    });

    this.app.workspace.onLayoutReady(() => {
      this.controller.start();
    });

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.controller.attachToExplorers();
        this.controller.refreshSort();
      })
    );

    // Keep custom order intact when a file or folder is renamed
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        void this.service.handleVaultRename(oldPath, file.path);
      })
    );

    // Context menu (works on Desktop right-click AND Mobile long-press)
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!this.service.settings.enabled) return;
        const parentPath = parentPathOf(file.path);
        const itemName = baseNameOf(file.path);
        const siblings = this.controller.getVisibleSiblingNames(parentPath);
        const idx = siblings.indexOf(itemName);

        if (idx > 0) {
          menu.addItem((item) =>
            item
              .setTitle("排序：置顶")
              .setIcon("arrow-up-to-line")
              .onClick(() => {
                void this.service.moveToTop(parentPath, siblings, itemName);
              })
          );
          menu.addItem((item) =>
            item
              .setTitle("排序：上移一位")
              .setIcon("arrow-up")
              .onClick(() => {
                void this.service.stepItem(parentPath, siblings, itemName, -1);
              })
          );
        }

        if (idx >= 0 && idx < siblings.length - 1) {
          menu.addItem((item) =>
            item
              .setTitle("排序：下移一位")
              .setIcon("arrow-down")
              .onClick(() => {
                void this.service.stepItem(parentPath, siblings, itemName, 1);
              })
          );
        }

        if (this.service.hasCustomOrder(parentPath)) {
          menu.addItem((item) =>
            item
              .setTitle("重置当前目录排序")
              .setIcon("rotate-ccw")
              .onClick(async () => {
                await this.service.resetFolder(parentPath);
                new Notice("已恢复当前目录默认排序");
              })
          );
        }
      })
    );

    // Attach to Nexus SDK when ready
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

    this.registerDomEvent(document, "visibilitychange", () => {
      if (!document.hidden) {
        void this.service.syncFromSdk(true);
      }
    });

    this.addCommand({
      id: "toggle-nexus-sort",
      name: "开启 / 暂停自定义文件排序",
      callback: async () => {
        const next = !this.service.settings.enabled;
        await this.service.setEnabled(next);
        new Notice(next ? "已开启自定义文件排序" : "已暂停自定义文件排序");
      }
    });

    this.addCommand({
      id: "reset-all-nexus-sort",
      name: "重置所有自定义文件排序",
      callback: async () => {
        await this.service.resetAll();
        new Notice("已重置所有目录的自定义排序");
      }
    });

    this.addSettingTab(new NexusSortSettingTab(this.app, this));
  }

  onunload(): void {
    if (this.sdkPollTimer !== null) {
      window.clearInterval(this.sdkPollTimer);
      this.sdkPollTimer = null;
    }
    this.controller?.destroy();
    this.service?.destroy();
  }
}
