import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import type NexusInboxPlugin from "../main";

export class NexusInboxSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: NexusInboxPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Nexus Inbox — 个人生活时间线" });

    new Setting(containerEl)
      .setName("显示昵称")
      .setDesc("自定义你的朋友圈昵称（留空则不显示文字）")
      .addText((text) =>
        text
          .setPlaceholder("输入自定义昵称")
          .setValue(this.plugin.settings.displayName === "我的朋友圈" ? "" : this.plugin.settings.displayName)
          .onChange(async (val) => {
            this.plugin.settings.displayName = val.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshOpenViews();
          })
      );

    new Setting(containerEl)
      .setName("个性签名")
      .setDesc("显示在封面下方的一句话简介")
      .addText((text) =>
        text
          .setPlaceholder("Your Life, Your Moments")
          .setValue(this.plugin.settings.signature)
          .onChange(async (val) => {
            this.plugin.settings.signature = val.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshOpenViews();
          })
      );

    new Setting(containerEl)
      .setName("封面背景图")
      .setDesc(
        this.plugin.settings.coverImagePath
          ? `已自定义（也可直接在朋友圈页点击封面更换）`
          : "使用默认渐变封面，点击右侧上传自定义图片"
      )
      .addButton((btn) =>
        btn.setButtonText("选择封面图").onClick(() => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = "image/*";
          input.onchange = async () => {
            const f = input.files?.[0];
            if (f) {
              await this.plugin.uploadProfileImage("cover", f);
              new Notice("已更新封面背景图");
              this.display();
            }
          };
          input.click();
        })
      )
      .addButton((btn) =>
        btn.setButtonText("恢复默认").onClick(async () => {
          await this.plugin.resetProfileImage("cover");
          new Notice("已恢复默认封面");
          this.display();
        })
      );

    new Setting(containerEl)
      .setName("个人头像")
      .setDesc(
        this.plugin.settings.avatarImagePath
          ? `已自定义（也可直接在朋友圈页点击头像更换）`
          : "使用默认头像，点击右侧上传自定义图片"
      )
      .addButton((btn) =>
        btn.setButtonText("选择头像").onClick(() => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = "image/*";
          input.onchange = async () => {
            const f = input.files?.[0];
            if (f) {
              await this.plugin.uploadProfileImage("avatar", f);
              new Notice("已更新个人头像");
              this.display();
            }
          };
          input.click();
        })
      )
      .addButton((btn) =>
        btn.setButtonText("恢复默认").onClick(async () => {
          await this.plugin.resetProfileImage("avatar");
          new Notice("已恢复默认头像");
          this.display();
        })
      );

    new Setting(containerEl)
      .setName("在文件列表中隐藏 Nexus 目录")
      .setDesc("隐藏 Obsidian 左侧文件树里的 Nexus 文件夹（不影响底层文件存储与 Nexus Sync 同步）")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.hideRootFolderInExplorer).onChange(async (val) => {
          this.plugin.settings.hideRootFolderInExplorer = val;
          await this.plugin.saveSettings();
          this.plugin.applyExplorerVisibility();
        })
      );

    new Setting(containerEl)
      .setName("定位后自动解析地点名称")
      .setDesc("点击「获取 GPS」时通过 OpenStreetMap 自动获取中文城市/街道名称，填入所在位置")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableReverseGeocode).onChange(async (val) => {
          this.plugin.settings.enableReverseGeocode = val;
          await this.plugin.saveSettings();
        })
      );

    containerEl.createEl("h3", { text: "照片压缩" });

    new Setting(containerEl)
      .setName("上传时自动压缩照片")
      .setDesc("默认压至长边 1920px、WebP 82% 画质，单张约 200~350KB，大幅节省空间与同步流量（GIF 动图保持原样）")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.compressImages).onChange(async (val) => {
          this.plugin.settings.compressImages = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("最大边长 (px)")
      .setDesc("超过此尺寸的图片将等比缩小")
      .addDropdown((drop) => {
        drop.addOption("1440", "1440px（轻量省流）");
        drop.addOption("1920", "1920px（高清推荐）");
        drop.addOption("2560", "2560px（超清）");
        drop.setValue(String(this.plugin.settings.imageMaxDimension));
        drop.onChange(async (val) => {
          this.plugin.settings.imageMaxDimension = Number(val) || 1920;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("压缩画质")
      .addDropdown((drop) => {
        drop.addOption("0.75", "75%（更小体积）");
        drop.addOption("0.82", "82%（高清平衡推荐）");
        drop.addOption("0.9", "90%（极高画质）");
        drop.setValue(String(this.plugin.settings.imageQuality));
        drop.onChange(async (val) => {
          this.plugin.settings.imageQuality = Number(val) || 0.82;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("动态存储目录")
      .setDesc("每条生活动态都会以标准 Markdown 文件保存在此目录下")
      .addText((text) =>
        text
          .setPlaceholder("Nexus/Inbox/Moments")
          .setValue(this.plugin.settings.momentsFolder)
          .onChange(async (val) => {
            this.plugin.settings.momentsFolder = val.trim() || "Nexus/Inbox/Moments";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("图片附件目录")
      .setDesc("发布的照片原图会按年月与动态 ID 存放在此目录下")
      .addText((text) =>
        text
          .setPlaceholder("Nexus/Inbox/Attachments")
          .setValue(this.plugin.settings.attachmentsFolder)
          .onChange(async (val) => {
            this.plugin.settings.attachmentsFolder = val.trim() || "Nexus/Inbox/Attachments";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("重建时间线索引")
      .setDesc("从 Vault 中的 Markdown 文件重新扫描并刷新时间线缓存")
      .addButton((btn) =>
        btn.setButtonText("立即刷新索引").onClick(async () => {
          await this.plugin.inboxService.reload();
          new Notice(`索引已刷新，共 ${this.plugin.inboxService.getAllMoments().length} 条动态`);
        })
      );
  }
}
