import { type App, PluginSettingTab, Setting } from "obsidian";
import type NexusHomePlugin from "../main";

export class NexusHomeSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: NexusHomePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Nexus Home 首页看板设置" });

    new Setting(containerEl)
      .setName("启动 Obsidian 时自动打开首页看板")
      .setDesc("开启后，每次打开 Obsidian 会自动展示 Nexus Home 总控看板")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.openOnStartup).onChange(async (v) => {
          this.plugin.settings.openOnStartup = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("手机端底部导航栏替换为首页按钮")
      .setDesc("开启后，将手机端底部悬浮横条中的搜索按钮替换为「首页」按钮，点击一键进入 Nexus Home")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.replaceMobileSearchButton).onChange(async (v) => {
          this.plugin.settings.replaceMobileSearchButton = v;
          await this.plugin.saveSettings();
          this.plugin.syncMobileNavbarHomeButton();
        })
      );

    new Setting(containerEl)
      .setName("隐藏手机端底部导航栏的新建（+）按钮")
      .setDesc("开启后，隐藏手机端底部悬浮横条中的「+」号新建按钮，让底栏更精简")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.hideMobileNewTabButton).onChange(async (v) => {
          this.plugin.settings.hideMobileNewTabButton = v;
          await this.plugin.saveSettings();
          this.plugin.syncMobileNavbarHomeButton();
        })
      );

    new Setting(containerEl)
      .setName("禁用手机端下拉快捷操作")
      .setDesc("开启后，禁止在手机端顶部下拉触发快捷命令面板")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.disableMobilePullAction).onChange(async (v) => {
          this.plugin.settings.disableMobilePullAction = v;
          await this.plugin.saveSettings();
          this.plugin.syncMobilePullAction();
        })
      );

    new Setting(containerEl)
      .setName("顶部问候称呼（可选）")
      .setDesc("例如填写你的昵称，顶部将显示「晚上好，昵称」")
      .addText((text) =>
        text
          .setPlaceholder("留空则仅显示问候语")
          .setValue(this.plugin.settings.displayName)
          .onChange(async (v) => {
            this.plugin.settings.displayName = v.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Inbox 动态目录")
      .setDesc("用于读取最近生活动态预览，默认 Nexus/Inbox/Moments")
      .addText((text) =>
        text.setValue(this.plugin.settings.inboxMomentsFolder).onChange(async (v) => {
          this.plugin.settings.inboxMomentsFolder = v.trim() || "Nexus/Inbox/Moments";
          await this.plugin.saveSettings();
        })
      );
  }
}
