import { type App, Modal, Notice, Setting, requestUrl } from "obsidian";
import type { BookmarkService } from "../bookmark-service";
import { fetchPageMetadata } from "../metadata";
import { type BookmarkRecord, SYSTEM_FOLDER_IDS } from "../models";
import { extractDomainLabel, validateBookmarkUrl } from "../url";

export interface BookmarkModalOptions {
  mode: "add" | "edit";
  bookmark?: BookmarkRecord;
  defaultFolderId?: string;
}

export class BookmarkEditorModal extends Modal {
  private urlValue: string;
  private titleValue: string;
  private faviconUrl: string;
  private folderId: string;
  private titleManuallyEdited = false;
  private fetchTimer: number | null = null;
  private fetchSeq = 0;

  private urlInputEl!: HTMLInputElement;
  private titleInputEl!: HTMLInputElement;
  private previewEl!: HTMLDivElement;
  private errorEl!: HTMLDivElement;

  constructor(
    app: App,
    private readonly service: BookmarkService,
    private readonly opts: BookmarkModalOptions
  ) {
    super(app);
    this.urlValue = opts.bookmark?.url ?? "";
    this.titleValue = opts.bookmark?.title ?? "";
    this.faviconUrl = opts.bookmark?.faviconUrl ?? "";
    this.folderId =
      opts.bookmark?.folderId ??
      (opts.defaultFolderId && opts.defaultFolderId !== SYSTEM_FOLDER_IDS.ALL
        ? opts.defaultFolderId
        : SYSTEM_FOLDER_IDS.BOOKMARKS_BAR);
    if (opts.mode === "edit") {
      this.titleManuallyEdited = true;
    }
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nb-modal");

    contentEl.createEl("h3", {
      text: this.opts.mode === "add" ? "添加书签" : "编辑书签",
      cls: "nb-modal-title"
    });

    this.errorEl = contentEl.createDiv({ cls: "nb-modal-error is-hidden" });

    // URL field + explicit Paste button (never reads clipboard without user click!)
    const urlSetting = new Setting(contentEl).setName("网页地址");
    urlSetting.addText((text) => {
      this.urlInputEl = text.inputEl;
      text
        .setPlaceholder("https://github.com")
        .setValue(this.urlValue)
        .onChange((val) => {
          this.urlValue = val;
          this.clearError();
          this.scheduleMetadataFetch();
        });
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void this.handleSubmit();
        }
      });
    });

    urlSetting.addButton((btn) =>
      btn
        .setButtonText("粘贴")
        .setTooltip("从剪贴板粘贴网址")
        .onClick(async () => {
          try {
            const clip = (await navigator.clipboard.readText()).trim();
            const parsed = validateBookmarkUrl(clip);
            if (!parsed.ok) {
              new Notice("剪贴板中不是有效的 HTTP/HTTPS 网址");
              return;
            }
            this.urlValue = parsed.url;
            this.urlInputEl.value = parsed.url;
            this.clearError();
            void this.runMetadataFetch(parsed.url);
          } catch {
            new Notice("无法读取剪贴板，请直接粘贴到输入框");
          }
        })
    );

    // Subtle preview / fetch status bar
    this.previewEl = contentEl.createDiv({ cls: "nb-preview-box is-hidden" });

    // Title field
    new Setting(contentEl).setName("书签名称").addText((text) => {
      this.titleInputEl = text.inputEl;
      text
        .setPlaceholder("自动获取网页标题，可自定义")
        .setValue(this.titleValue)
        .onChange((val) => {
          this.titleValue = val;
          this.titleManuallyEdited = val.trim().length > 0;
        });
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void this.handleSubmit();
        }
      });
    });

    // Folder dropdown (1-level folders only)
    const folders = this.service.listFolders();
    if (folders.length > 0) {
      if (!folders.some((f) => f.id === this.folderId)) {
        this.folderId = folders[0]!.id;
      }
      new Setting(contentEl).setName("保存到文件夹").addDropdown((drop) => {
        for (const f of folders) {
          drop.addOption(f.id, f.name);
        }
        drop.setValue(this.folderId);
        drop.onChange((val) => {
          this.folderId = val;
        });
      });
    } else {
      this.folderId = "";
    }

    // Actions
    const actionsEl = contentEl.createDiv({ cls: "nb-modal-actions" });
    const cancelBtn = actionsEl.createEl("button", { text: "取消" });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = actionsEl.createEl("button", {
      text: this.opts.mode === "add" ? "保存书签" : "保存修改",
      cls: "mod-cta"
    });
    saveBtn.addEventListener("click", () => void this.handleSubmit());

    window.setTimeout(() => this.urlInputEl.focus(), 10);
  }

  onClose(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.contentEl.empty();
  }

  private scheduleMetadataFetch(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    const parsed = validateBookmarkUrl(this.urlValue);
    if (!parsed.ok) {
      this.previewEl.addClass("is-hidden");
      return;
    }

    const dup = this.service.findDuplicateByUrl(parsed.url, this.opts.bookmark?.id);
    if (dup) {
      this.showError(`该网址已收藏在「${this.service.getFolderName(dup.folderId)}」中（${dup.title}）`);
    }

    this.fetchTimer = window.setTimeout(() => {
      void this.runMetadataFetch(parsed.url);
    }, 450);
  }

  private async runMetadataFetch(url: string): Promise<void> {
    const seq = ++this.fetchSeq;
    this.renderPreview("loading", extractDomainLabel(url), "", "正在获取网站信息...");

    const meta = await fetchPageMetadata(url, async (targetUrl) => {
      const res = await requestUrl({
        url: targetUrl,
        method: "GET",
        headers: { Accept: "text/html,application/xhtml+xml" },
        throw: true
      });
      return res.text;
    });
    if (seq !== this.fetchSeq) return;

    this.faviconUrl = meta.faviconUrl;
    if (!this.titleManuallyEdited) {
      this.titleValue = meta.title;
      this.titleInputEl.value = meta.title;
    }

    this.renderPreview(
      meta.fetched ? "ok" : "fallback",
      meta.title,
      meta.faviconUrl,
      meta.fetched ? "已自动获取网站信息" : "未能访问该网页，仍可手动保存"
    );
  }

  private renderPreview(
    state: "loading" | "ok" | "fallback",
    title: string,
    faviconUrl: string,
    hint: string
  ): void {
    this.previewEl.removeClass("is-hidden");
    this.previewEl.empty();

    const iconWrap = this.previewEl.createDiv({ cls: "nb-favicon-wrap" });
    if (faviconUrl) {
      const img = iconWrap.createEl("img", { cls: "nb-favicon-img" });
      img.src = faviconUrl;
      img.onerror = () => {
        iconWrap.empty();
        iconWrap.createSpan({ cls: "nb-favicon-fallback", text: title.slice(0, 1).toUpperCase() });
      };
    } else {
      iconWrap.createSpan({ cls: "nb-favicon-fallback", text: title.slice(0, 1).toUpperCase() });
    }

    const info = this.previewEl.createDiv({ cls: "nb-preview-info" });
    info.createDiv({ cls: "nb-preview-title", text: title });
    info.createDiv({ cls: "nb-preview-hint", text: hint });

    if (state === "ok") {
      this.previewEl.createSpan({ cls: "nb-preview-badge is-ok", text: "成功" });
    }
  }

  private showError(message: string): void {
    this.errorEl.setText(message);
    this.errorEl.removeClass("is-hidden");
  }

  private clearError(): void {
    this.errorEl.addClass("is-hidden");
    this.errorEl.setText("");
  }

  private async handleSubmit(): Promise<void> {
    this.clearError();
    try {
      if (this.opts.mode === "add") {
        await this.service.addBookmark({
          url: this.urlValue,
          title: this.titleValue,
          faviconUrl: this.faviconUrl,
          folderId: this.folderId
        });
        new Notice("已保存书签");
      } else if (this.opts.bookmark) {
        await this.service.updateBookmark(this.opts.bookmark.id, {
          url: this.urlValue,
          title: this.titleValue,
          faviconUrl: this.faviconUrl || undefined,
          folderId: this.folderId
        });
        new Notice("已更新书签");
      }
      this.close();
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
    }
  }
}

export class FolderNameModal extends Modal {
  private value: string;

  constructor(
    app: App,
    private readonly titleText: string,
    private readonly initialName: string,
    private readonly onSubmit: (name: string) => Promise<void>
  ) {
    super(app);
    this.value = initialName;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nb-modal");

    contentEl.createEl("h3", { text: this.titleText, cls: "nb-modal-title" });
    const errorEl = contentEl.createDiv({ cls: "nb-modal-error is-hidden" });

    let inputEl!: HTMLInputElement;
    new Setting(contentEl).setName("文件夹名称").addText((text) => {
      inputEl = text.inputEl;
      text
        .setPlaceholder("例如：开发工具、学习资源")
        .setValue(this.value)
        .onChange((val) => {
          this.value = val;
          errorEl.addClass("is-hidden");
        });
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void submit();
        }
      });
    });

    const submit = async () => {
      try {
        await this.onSubmit(this.value);
        this.close();
      } catch (err) {
        errorEl.setText(err instanceof Error ? err.message : String(err));
        errorEl.removeClass("is-hidden");
      }
    };

    const actions = contentEl.createDiv({ cls: "nb-modal-actions" });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    actions
      .createEl("button", { text: "确定", cls: "mod-cta" })
      .addEventListener("click", () => void submit());

    window.setTimeout(() => {
      inputEl.focus();
      inputEl.select();
    }, 10);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class MoveBookmarkModal extends Modal {
  private targetFolderId: string;

  constructor(
    app: App,
    private readonly service: BookmarkService,
    private readonly bookmark: BookmarkRecord
  ) {
    super(app);
    this.targetFolderId = bookmark.folderId;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nb-modal");

    contentEl.createEl("h3", { text: "移动书签", cls: "nb-modal-title" });

    new Setting(contentEl)
      .setName(`将「${this.bookmark.title}」移动到`)
      .addDropdown((drop) => {
        for (const f of this.service.listFolders()) {
          drop.addOption(f.id, f.name);
        }
        drop.setValue(this.targetFolderId);
        drop.onChange((val) => {
          this.targetFolderId = val;
        });
      });

    const actions = contentEl.createDiv({ cls: "nb-modal-actions" });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    actions
      .createEl("button", { text: "移动", cls: "mod-cta" })
      .addEventListener("click", async () => {
        await this.service.moveBookmark(this.bookmark.id, this.targetFolderId);
        new Notice(`已移动到「${this.service.getFolderName(this.targetFolderId)}」`);
        this.close();
      });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
