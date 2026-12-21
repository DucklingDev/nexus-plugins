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
      .setName("番茄单组专注时长（分钟）")
      .setDesc("经典番茄计时每组的专注时长，默认 25 分钟")
      .addText((text) =>
        text.setValue(String(s.focusMinutes)).onChange((val) => {
          const num = Math.max(1, Math.min(180, Number.parseInt(val, 10) || 25));
          void this.plugin.service.updateSettings({ focusMinutes: num });
        })
      );

    new Setting(containerEl)
      .setName("番茄组间休息时长（分钟）")
      .setDesc("每完成一组番茄后的组间休息时长，默认 5 分钟")
      .addText((text) =>
        text.setValue(String(s.breakMinutes)).onChange((val) => {
          const num = Math.max(1, Math.min(60, Number.parseInt(val, 10) || 5));
          void this.plugin.service.updateSettings({ breakMinutes: num });
        })
      );

    new Setting(containerEl)
      .setName("默认番茄组数")
      .setDesc("经典番茄计时默认连续执行的组数，默认 4 组")
      .addText((text) =>
        text.setValue(String(s.pomodoroSets)).onChange((val) => {
          const num = Math.max(1, Math.min(12, Number.parseInt(val, 10) || 4));
          void this.plugin.service.setPomodoroSets(num);
        })
      );

    new Setting(containerEl)
      .setName("默认倒计时时长（分钟）")
      .setDesc("倒计时模式的默认时长，默认 45 分钟")
      .addText((text) =>
        text.setValue(String(s.countdownMinutes)).onChange((val) => {
          const num = Math.max(1, Math.min(240, Number.parseInt(val, 10) || 45));
          void this.plugin.service.setCountdownMinutes(num);
        })
      );

    new Setting(containerEl)
      .setName("番茄多组自动连播")
      .setDesc("一组番茄结束后自动进入组间休息并继续下一组")
      .addToggle((toggle) =>
        toggle.setValue(s.autoStartNextSet).onChange((v) => {
          void this.plugin.service.updateSettings({ autoStartNextSet: v });
        })
      );

    new Setting(containerEl)
      .setName("完成提示音")
      .setDesc("计时结束时播放轻柔提示音")
      .addToggle((toggle) =>
        toggle.setValue(s.soundEnabled).onChange((v) => {
          void this.plugin.service.updateSettings({ soundEnabled: v });
        })
      );
  }
}
