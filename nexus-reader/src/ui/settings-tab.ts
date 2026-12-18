import { App, PluginSettingTab, Setting } from "obsidian";
import type NexusReaderPlugin from "../main";

export class NexusReaderSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: NexusReaderPlugin
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Nexus Reader 设置" });

    new Setting(containerEl)
      .setName("书库目录")
      .setDesc("通过「导入书籍」添加的 PDF / EPUB 会保存到此目录")
      .addText((text) =>
        text
          .setPlaceholder("Nexus/Reader/Books")
          .setValue(this.plugin.service.settings.booksFolder)
          .onChange(async (val) => {
            await this.plugin.service.updateSettings({
              booksFolder: val.trim() || "Nexus/Reader/Books"
            });
          })
      );

    new Setting(containerEl)
      .setName("读书笔记导出目录")
      .setDesc("点击「导出读书笔记」时生成的 Markdown 文件存放路径")
      .addText((text) =>
        text
          .setPlaceholder("Nexus/Reader/Notes")
          .setValue(this.plugin.service.settings.notesFolder)
          .onChange(async (val) => {
            await this.plugin.service.updateSettings({
              notesFolder: val.trim() || "Nexus/Reader/Notes"
            });
          })
      );

    new Setting(containerEl)
      .setName("扫描整个仓库中的 PDF / EPUB")
      .setDesc("开启后书架会显示仓库内所有 PDF 与 EPUB；关闭后仅显示上方书库目录中的书籍")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.service.settings.scanEntireVault).onChange(async (val) => {
          await this.plugin.service.updateSettings({ scanEntireVault: val });
        })
      );
  }
}
