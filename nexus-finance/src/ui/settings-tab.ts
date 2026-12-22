import { type App, PluginSettingTab, Setting } from "obsidian";
import type NexusFinancePlugin from "../main";
import { SUPPORTED_CURRENCIES } from "../models/finance";
import { ExchangeRatesModal } from "./modals";

export class NexusFinanceSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: NexusFinancePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Nexus 记账设置" });

    const prefs = this.plugin.service.getPrefs();

    new Setting(containerEl)
      .setName("统计主币种")
      .setDesc("总资产、月度收支、预算统计将按汇率自动换算为主币种")
      .addDropdown((dd) => {
        for (const c of SUPPORTED_CURRENCIES) {
          dd.addOption(c.code, `${c.code} · ${c.name} (${c.symbol})`);
        }
        dd.setValue(prefs.baseCurrency);
        dd.onChange(async (val) => {
          await this.plugin.service.updatePrefs({ baseCurrency: val });
        });
      });

    new Setting(containerEl)
      .setName("汇率配置")
      .setDesc("自定义各外币对人民币（CNY）的换算汇率")
      .addButton((btn) =>
        btn.setButtonText("编辑汇率").onClick(() => {
          new ExchangeRatesModal(this.app, this.plugin.service).open();
        })
      );
  }
}
