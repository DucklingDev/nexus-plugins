import { Plugin, TFile } from "obsidian";
import { InboxService } from "./core/inbox-service";
import { MomentComposerModal } from "./features/composer/composer-modal";
import { NexusInboxView, VIEW_TYPE_NEXUS_INBOX } from "./features/timeline/inbox-view";
import { NexusCoreAdapter } from "./integrations/nexus-core-adapter";
import type { ComposerDraft } from "./models/moment";
import { compressImageFile } from "./services/image-service";
import { DEFAULT_SETTINGS, type NexusInboxSettings } from "./settings/settings";
import { NexusInboxSettingTab } from "./settings/settings-tab";
import { type InboxFileAdapter, VaultMomentRepository } from "./storage/vault-repository";

export default class NexusInboxPlugin extends Plugin {
  settings: NexusInboxSettings = { ...DEFAULT_SETTINGS };
  inboxService!: InboxService;
  nexusAdapter!: NexusCoreAdapter;

  private reloadTimer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.applyExplorerVisibility();

    this.nexusAdapter = new NexusCoreAdapter();
    const fileAdapter = this.createObsidianFileAdapter();
    const repo = new VaultMomentRepository(
      fileAdapter,
      () => this.settings.momentsFolder,
      () => this.settings.attachmentsFolder
    );

    this.inboxService = new InboxService(repo, () => this.settings.maxImagesPerMoment);
    await this.inboxService.reload();

    this.registerView(
      VIEW_TYPE_NEXUS_INBOX,
      (leaf) =>
        new NexusInboxView(
          leaf,
          this.inboxService,
          this.nexusAdapter,
          () => this.settings,
          (draft) => this.saveDraft(draft),
          (kind, file) => this.uploadProfileImage(kind, file)
        )
    );

    // Ribbon & Command Palette entrypoints
    this.addRibbonIcon("sparkles", "打开 Nexus Inbox", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-inbox",
      name: "打开 Nexus Inbox 时间线",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "create-nexus-inbox-moment",
      name: "发布新动态",
      callback: () => this.openComposer()
    });

    this.addSettingTab(new NexusInboxSettingTab(this.app, this));

    // Watch Vault changes inside Moments folder so remote Nexus Sync updates refresh timeline live
    const watchPath = (path: string) => {
      const root = this.settings.momentsFolder.replace(/^\/+|\/+$/g, "");
      if (path.startsWith(`${root}/`) && path.endsWith(".md")) {
        this.scheduleReload();
      }
    };

    this.registerEvent(this.app.vault.on("create", (f) => watchPath(f.path)));
    this.registerEvent(this.app.vault.on("modify", (f) => watchPath(f.path)));
    this.registerEvent(this.app.vault.on("delete", (f) => watchPath(f.path)));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      watchPath(f.path);
      watchPath(oldPath);
    }));
  }

  onunload(): void {
    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
    }
    document.body.removeClass("ni-hide-nexus-folder");
  }

  applyExplorerVisibility(): void {
    document.body.toggleClass("ni-hide-nexus-folder", this.settings.hideRootFolderInExplorer);
  }

  private scheduleReload(): void {
    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
    }
    this.reloadTimer = window.setTimeout(() => {
      this.reloadTimer = null;
      void this.inboxService.reload();
    }, 350);
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_INBOX);
    if (existing.length > 0 && existing[0]) {
      workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = workspace.getLeaf(true);
    await leaf.setViewState({ type: VIEW_TYPE_NEXUS_INBOX, active: true });
    workspace.revealLeaf(leaf);
  }

  openComposer(): void {
    new MomentComposerModal(this.app, this.inboxService, {
      mode: "create",
      maxImages: this.settings.maxImagesPerMoment,
      compression: {
        enabled: this.settings.compressImages,
        maxDimension: this.settings.imageMaxDimension,
        quality: this.settings.imageQuality
      },
      enableReverseGeocode: this.settings.enableReverseGeocode,
      initialDraft: this.settings.draft,
      resolveMediaUrl: (p) => {
        const f = this.app.vault.getAbstractFileByPath(p);
        return f instanceof TFile
          ? this.app.vault.getResourcePath(f)
          : this.app.vault.adapter.getResourcePath(p);
      },
      onSaveDraft: (draft) => this.saveDraft(draft)
    }).open();
  }

  async saveDraft(draft: ComposerDraft | null): Promise<void> {
    this.settings.draft = draft;
    await this.saveSettings();
  }

  async uploadProfileImage(kind: "cover" | "avatar", file: File): Promise<string> {
    const processed = await compressImageFile(file, {
      enabled: true,
      maxDimension: kind === "cover" ? 1600 : 512,
      quality: 0.85
    });
    const ext = processed.name.endsWith(".webp")
      ? "webp"
      : processed.name.endsWith(".png")
        ? "png"
        : "jpg";
    const profileDir = "Nexus/Inbox/Profile";
    if (!(await this.app.vault.adapter.exists("Nexus"))) {
      await this.app.vault.adapter.mkdir("Nexus");
    }
    if (!(await this.app.vault.adapter.exists("Nexus/Inbox"))) {
      await this.app.vault.adapter.mkdir("Nexus/Inbox");
    }
    if (!(await this.app.vault.adapter.exists(profileDir))) {
      await this.app.vault.adapter.mkdir(profileDir);
    }

    // Include timestamp in filename so Obsidian & browsers immediately bust image cache
    const targetPath = `${profileDir}/${kind}-${Date.now()}.${ext}`;
    await this.app.vault.adapter.writeBinary(targetPath, processed.data);

    const oldPath = kind === "cover" ? this.settings.coverImagePath : this.settings.avatarImagePath;
    if (oldPath && oldPath !== targetPath && (await this.app.vault.adapter.exists(oldPath))) {
      await this.app.vault.adapter.remove(oldPath);
    }

    if (kind === "cover") {
      this.settings.coverImagePath = targetPath;
    } else {
      this.settings.avatarImagePath = targetPath;
    }
    await this.saveSettings();
    this.refreshOpenViews();
    return targetPath;
  }

  async resetProfileImage(kind: "cover" | "avatar"): Promise<void> {
    const oldPath = kind === "cover" ? this.settings.coverImagePath : this.settings.avatarImagePath;
    if (oldPath && (await this.app.vault.adapter.exists(oldPath))) {
      await this.app.vault.adapter.remove(oldPath);
    }
    if (kind === "cover") {
      this.settings.coverImagePath = "";
    } else {
      this.settings.avatarImagePath = "";
    }
    await this.saveSettings();
    this.refreshOpenViews();
  }

  refreshOpenViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_NEXUS_INBOX)) {
      const view = leaf.view;
      if (view instanceof NexusInboxView) {
        view.refreshProfile();
      }
    }
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<NexusInboxSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(loaded ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private createObsidianFileAdapter(): InboxFileAdapter {
    const adapter = this.app.vault.adapter;
    return {
      exists: (path) => adapter.exists(path),
      readText: (path) => adapter.read(path),
      writeText: (path, content) => adapter.write(path, content),
      writeBinary: (path, data) => adapter.writeBinary(path, data),
      remove: async (path) => {
        if (await adapter.exists(path)) {
          await adapter.remove(path);
        }
      },
      mkdir: (path) => adapter.mkdir(path),
      listMarkdownFiles: async (rootDir) => {
        const results: string[] = [];
        const queue: string[] = [rootDir];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          const listed = await adapter.list(cur);
          for (const f of listed.files) {
            if (f.endsWith(".md")) results.push(f);
          }
          for (const sub of listed.folders) {
            queue.push(sub);
          }
        }
        return results;
      },
      isAttachmentReferencedElsewhere: async (targetPath, excludeMomentPath) => {
        const allMd = this.app.vault.getMarkdownFiles();
        for (const mdFile of allMd) {
          if (mdFile.path === excludeMomentPath) continue;
          const text = await this.app.vault.cachedRead(mdFile);
          if (text.includes(targetPath)) {
            return true;
          }
        }
        return false;
      }
    };
  }
}
