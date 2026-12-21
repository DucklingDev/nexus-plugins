import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import type NexusSortPlugin from "../main";

export class NexusSortSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: NexusSortPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Nexus Sort 文件排序设置" });

    const status = this.plugin.service.getSyncStatus();
    const count = this.plugin.service.getActiveFolderCount();

    new Setting(containerEl)
      .setName("同步状态")
      .setDesc(
        status === "synced"
          ? `已接入 Nexus Sync，当前已保存 ${count} 个目录的自定义排序并跨设备同步`
          : status === "connecting"
            ? "正在连接 Nexus Sync…"
            : `本地模式（已保存 ${count} 个目录的自定义排序）`
      );

    new Setting(containerEl)
      .setName("启用自定义拖拽排序")
      .setDesc("在左侧文件列表中拖动同级文件或文件夹即可直接排序（拖到文件夹中间仍可移入文件夹）")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.service.settings.enabled).onChange((v) => {
          void this.plugin.service.setEnabled(v).then(() => {
            this.plugin.controller.refreshSort();
          });
        })
      );

    new Setting(containerEl)
      .setName("重置所有自定义排序")
      .setDesc("恢复所有目录为 Obsidian 默认排序（会同步到所有设备）")
      .addButton((btn) =>
        btn
          .setButtonText("全部重置")
          .setWarning()
          .onClick(async () => {
            await this.plugin.service.resetAll();
            this.plugin.controller.refreshSort();
            new Notice("已重置所有目录的自定义排序");
            this.display();
          })
      );
  }
}
