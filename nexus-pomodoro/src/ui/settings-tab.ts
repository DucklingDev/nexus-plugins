import { type App, PluginSettingTab, Setting } from "obsidian";
import type NexusPomodoroPlugin from "../main";

export class NexusPomodoroSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: NexusPomodoroPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Nexus Pomodoro 设置" });

    const s = this.plugin.service.settings;
    const status = this.plugin.service.getSyncStatus();
    new Setting(containerEl)
      .setName("同步状态")
      .setDesc(
        status === "synced"
          ? "已接入 Nexus Sync，计时状态与专注记录实时跨设备同步"
          : status === "connecting"
            ? "正在连接 Nexus Sync…"
            : "本地模式（未检测到 Nexus Sync 连接）"
      );

    new Setting(containerEl)
      .setName("专注时长（分钟）")
      .setDesc("单个番茄钟的默认专注时长，默认 25 分钟")
      .addText((text) =>
        text
          .setValue(String(s.focusMinutes))
          .onChange((val) => {
            const num = Math.max(1, Math.min(180, Number.parseInt(val, 10) || 25));
            void this.plugin.service.updateSettings({ focusMinutes: num });
          })
      );

    new Setting(containerEl)
      .setName("短休息时长（分钟）")
      .setDesc("每次专注结束后的短休息时长，默认 5 分钟")
      .addText((text) =>
        text
          .setValue(String(s.shortBreakMinutes))
          .onChange((val) => {
            const num = Math.max(1, Math.min(60, Number.parseInt(val, 10) || 5));
            void this.plugin.service.updateSettings({ shortBreakMinutes: num });
          })
      );

    new Setting(containerEl)
      .setName("长休息时长（分钟）")
      .setDesc("完成一轮番茄周期后的长休息时长，默认 15 分钟")
      .addText((text) =>
        text
          .setValue(String(s.longBreakMinutes))
          .onChange((val) => {
            const num = Math.max(1, Math.min(90, Number.parseInt(val, 10) || 15));
            void this.plugin.service.updateSettings({ longBreakMinutes: num });
          })
      );

    new Setting(containerEl)
      .setName("长休息间隔（番茄数）")
      .setDesc("每完成多少个专注番茄进入一次长休息，默认 4 个")
      .addText((text) =>
        text
          .setValue(String(s.longBreakInterval))
          .onChange((val) => {
            const num = Math.max(2, Math.min(10, Number.parseInt(val, 10) || 4));
            void this.plugin.service.updateSettings({ longBreakInterval: num });
          })
      );

    new Setting(containerEl)
      .setName("专注结束后自动开始休息")
      .addToggle((toggle) =>
        toggle.setValue(s.autoStartBreak).onChange((v) => {
          void this.plugin.service.updateSettings({ autoStartBreak: v });
        })
      );

    new Setting(containerEl)
      .setName("休息结束后自动开始专注")
      .addToggle((toggle) =>
        toggle.setValue(s.autoStartFocus).onChange((v) => {
          void this.plugin.service.updateSettings({ autoStartFocus: v });
        })
      );

    new Setting(containerEl)
      .setName("完成提示音")
      .setDesc("专注或休息倒计时结束时播放轻柔提示音")
      .addToggle((toggle) =>
        toggle.setValue(s.soundEnabled).onChange((v) => {
          void this.plugin.service.updateSettings({ soundEnabled: v });
        })
      );
  }
}
