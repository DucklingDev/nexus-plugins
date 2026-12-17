import { type App, Modal, Notice, requestUrl, setIcon } from "obsidian";
import type { InboxService } from "../../core/inbox-service";
import type { ComposerDraft, MomentLocation, MomentRecord } from "../../models/moment";
import { type ImageCompressionOptions, compressImageFile } from "../../services/image-service";
import {
  captureCurrentPosition,
  formatLocationDisplay,
  reverseGeocodeLocation
} from "../../services/location-service";
import type { IncomingMediaFile } from "../../storage/vault-repository";

interface MediaPreviewItem {
  kind: "existing" | "new";
  existingPath?: string;
  incoming?: IncomingMediaFile;
  previewUrl: string;
  objectUrlToRevoke?: string;
}

export interface ComposerModalOptions {
  mode: "create" | "edit";
  moment?: MomentRecord;
  maxImages: number;
  compression: ImageCompressionOptions;
  enableReverseGeocode: boolean;
  initialDraft?: ComposerDraft | null;
  resolveMediaUrl: (vaultPath: string) => string;
  onSaveDraft?: (draft: ComposerDraft | null) => Promise<void>;
}

const LARGE_IMAGE_WARN_BYTES = 10 * 1024 * 1024; // 10 MB

export class MomentComposerModal extends Modal {
  private contentText: string;
  private location: MomentLocation | undefined;
  private tagsText: string;
  private mediaItems: MediaPreviewItem[] = [];
  private locating = false;
  private submitting = false;

  private textareaEl!: HTMLTextAreaElement;
  private mediaGridEl!: HTMLDivElement;
  private locationInputEl!: HTMLInputElement;
  private locationMetaEl!: HTMLSpanElement;
  private locationClearBtn!: HTMLButtonElement;
  private gpsBtnEl!: HTMLButtonElement;
  private galleryInputEl!: HTMLInputElement;
  private errorEl!: HTMLDivElement;
  private submitBtnEl!: HTMLButtonElement;

  constructor(
    app: App,
    private readonly service: InboxService,
    private readonly opts: ComposerModalOptions
  ) {
    super(app);

    if (opts.mode === "edit" && opts.moment) {
      this.contentText = opts.moment.content;
      this.location = opts.moment.location ? { ...opts.moment.location } : undefined;
      this.tagsText = opts.moment.tags.join(" ");
      this.mediaItems = opts.moment.media.map((p) => ({
        kind: "existing",
        existingPath: p,
        previewUrl: opts.resolveMediaUrl(p)
      }));
    } else if (opts.initialDraft) {
      this.contentText = opts.initialDraft.content;
      this.location = opts.initialDraft.location ? { ...opts.initialDraft.location } : undefined;
      this.tagsText = opts.initialDraft.tags.join(" ");
    } else {
      this.contentText = "";
      this.location = undefined;
      this.tagsText = "";
    }
  }

  onOpen(): void {
    this.modalEl.addClass("ni-composer-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ni-composer");

    // --- Clean Top Header Bar (Cancel | Title | Publish) ---
    const topBar = contentEl.createDiv({ cls: "ni-composer-topbar" });
    const cancelBtn = topBar.createEl("button", {
      cls: "ni-composer-cancel",
      attr: { type: "button" },
      text: "取消"
    });
    cancelBtn.addEventListener("click", () => this.close());

    topBar.createSpan({
      cls: "ni-composer-heading",
      text: this.opts.mode === "create" ? "发表动态" : "编辑动态"
    });

    this.submitBtnEl = topBar.createEl("button", {
      cls: "mod-cta ni-composer-publish",
      attr: { type: "button" },
      text: this.opts.mode === "create" ? "发表" : "保存"
    });
    this.submitBtnEl.addEventListener("click", () => void this.handleSubmit());

    this.errorEl = contentEl.createDiv({ cls: "ni-composer-error is-hidden" });

    // --- Borderless Paper-like Text Editor ---
    this.textareaEl = contentEl.createEl("textarea", {
      cls: "ni-composer-textarea",
      attr: {
        rows: "4",
        placeholder: "这一刻的想法..."
      }
    });
    this.textareaEl.value = this.contentText;
    this.textareaEl.addEventListener("input", () => {
      this.contentText = this.textareaEl.value;
      this.clearError();
      this.persistDraft();
    });

    // Hidden file inputs
    this.galleryInputEl = contentEl.createEl("input", {
      type: "file",
      attr: { accept: "image/*", multiple: "true", style: "display:none" }
    });
    this.galleryInputEl.addEventListener("change", () => {
      if (this.galleryInputEl.files) {
        void this.handleIncomingFiles(this.galleryInputEl.files);
      }
      this.galleryInputEl.value = "";
    });

    const cameraInput = contentEl.createEl("input", {
      type: "file",
      attr: { accept: "image/*", capture: "environment", style: "display:none" }
    });
    cameraInput.addEventListener("change", () => {
      if (cameraInput.files) {
        void this.handleIncomingFiles(cameraInput.files);
      }
      cameraInput.value = "";
    });

    // --- Classic WeChat 9-Grid Media Picker (with "+" tile) ---
    this.mediaGridEl = contentEl.createDiv({ cls: "ni-composer-media-grid" });
    this.renderMediaGrid();

    // --- Clean Hairline Option Rows (Location, Tags, Camera) ---
    const rows = contentEl.createDiv({ cls: "ni-composer-rows" });

    // Row 1: Location
    const locRow = rows.createDiv({ cls: "ni-composer-row" });
    const locIcon = locRow.createSpan({ cls: "ni-composer-row-icon" });
    setIcon(locIcon, "map-pin");

    const locInputWrap = locRow.createDiv({ cls: "ni-composer-row-main" });
    this.locationInputEl = locInputWrap.createEl("input", {
      cls: "ni-clean-input",
      attr: { placeholder: "所在位置（点击右侧定位或手动输入）" }
    });
    this.locationInputEl.value = this.location?.name ?? "";
    this.locationInputEl.addEventListener("input", () => {
      const val = this.locationInputEl.value;
      if (!val.trim() && this.location?.latitude === undefined) {
        this.location = undefined;
      } else {
        this.location = {
          ...(this.location ?? { source: "manual" }),
          name: val
        };
      }
      this.updateLocationMetaUI();
      this.persistDraft();
    });

    this.locationMetaEl = locInputWrap.createSpan({ cls: "ni-loc-coords" });

    const locRight = locRow.createDiv({ cls: "ni-composer-row-right" });
    this.locationClearBtn = locRight.createEl("button", {
      cls: "ni-inline-pill is-hidden",
      attr: { type: "button", title: "清除定位" },
      text: "清除"
    });
    this.locationClearBtn.addEventListener("click", () => {
      this.location = undefined;
      this.locationInputEl.value = "";
      this.updateLocationMetaUI();
      this.persistDraft();
    });

    this.gpsBtnEl = locRight.createEl("button", {
      cls: "ni-inline-pill",
      attr: { type: "button" },
      text: "获取 GPS"
    });
    this.gpsBtnEl.addEventListener("click", () => void this.handleCaptureGPS());
    this.updateLocationMetaUI();

    // Row 2: Tags
    const tagsRow = rows.createDiv({ cls: "ni-composer-row" });
    const tagIcon = tagsRow.createSpan({ cls: "ni-composer-row-icon" });
    setIcon(tagIcon, "hash");

    const tagsInput = tagsRow.createEl("input", {
      cls: "ni-clean-input",
      attr: { placeholder: "添加标签（可选，空格分隔）" }
    });
    tagsInput.value = this.tagsText;
    tagsInput.addEventListener("input", () => {
      this.tagsText = tagsInput.value;
      this.persistDraft();
    });

    // Row 3: Quick Camera trigger (especially handy on mobile)
    const camRow = rows.createDiv({ cls: "ni-composer-row is-clickable" });
    const camIcon = camRow.createSpan({ cls: "ni-composer-row-icon" });
    setIcon(camIcon, "camera");
    camRow.createSpan({ cls: "ni-composer-row-label", text: "拍摄照片" });
    camRow.createSpan({ cls: "ni-composer-row-hint", text: "调用相机" });
    camRow.addEventListener("click", () => cameraInput.click());

    window.setTimeout(() => this.textareaEl.focus(), 15);
  }

  onClose(): void {
    for (const item of this.mediaItems) {
      if (item.objectUrlToRevoke) {
        URL.revokeObjectURL(item.objectUrlToRevoke);
      }
    }
    this.contentEl.empty();
  }

  private async handleIncomingFiles(fileList: FileList): Promise<void> {
    const remaining = this.opts.maxImages - this.mediaItems.length;
    if (remaining <= 0) {
      new Notice(`每条动态最多添加 ${this.opts.maxImages} 张图片`);
      return;
    }

    const picked = Array.from(fileList).slice(0, remaining);
    if (fileList.length > remaining) {
      new Notice(`已达到 ${this.opts.maxImages} 张上限，仅添加前 ${remaining} 张`);
    }

    for (const file of picked) {
      const processed = await compressImageFile(file, this.opts.compression);
      if (!processed.wasCompressed && processed.compressedBytes > LARGE_IMAGE_WARN_BYTES) {
        new Notice(`图片「${file.name}」超过 10MB，将以原图保存至 Vault`, 5000);
      }
      const previewBlob = new Blob([processed.data], {
        type: processed.name.endsWith(".webp")
          ? "image/webp"
          : processed.name.endsWith(".jpg")
            ? "image/jpeg"
            : file.type || "image/jpeg"
      });
      const objectUrl = URL.createObjectURL(previewBlob);
      this.mediaItems.push({
        kind: "new",
        incoming: { name: processed.name, data: processed.data },
        previewUrl: objectUrl,
        objectUrlToRevoke: objectUrl
      });
    }

    this.clearError();
    this.renderMediaGrid();
  }

  private renderMediaGrid(): void {
    this.mediaGridEl.empty();

    this.mediaItems.forEach((item, idx) => {
      const cell = this.mediaGridEl.createDiv({ cls: "ni-composer-thumb" });
      const img = cell.createEl("img", { cls: "ni-composer-thumb-img" });
      img.src = item.previewUrl;

      const overlay = cell.createDiv({ cls: "ni-composer-thumb-actions" });
      if (idx > 0) {
        const leftBtn = overlay.createEl("button", {
          cls: "ni-thumb-btn",
          attr: { type: "button", title: "前移" },
          text: "‹"
        });
        leftBtn.addEventListener("click", () => {
          const prev = this.mediaItems[idx - 1]!;
          this.mediaItems[idx - 1] = item;
          this.mediaItems[idx] = prev;
          this.renderMediaGrid();
        });
      }
      if (idx < this.mediaItems.length - 1) {
        const rightBtn = overlay.createEl("button", {
          cls: "ni-thumb-btn",
          attr: { type: "button", title: "后移" },
          text: "›"
        });
        rightBtn.addEventListener("click", () => {
          const next = this.mediaItems[idx + 1]!;
          this.mediaItems[idx + 1] = item;
          this.mediaItems[idx] = next;
          this.renderMediaGrid();
        });
      }

      const removeBtn = overlay.createEl("button", {
        cls: "ni-thumb-btn is-remove",
        attr: { type: "button", title: "移除" },
        text: "×"
      });
      removeBtn.addEventListener("click", () => {
        if (item.objectUrlToRevoke) {
          URL.revokeObjectURL(item.objectUrlToRevoke);
        }
        this.mediaItems.splice(idx, 1);
        this.renderMediaGrid();
      });
    });

    // Classic WeChat "+" square add-photo tile
    if (this.mediaItems.length < this.opts.maxImages) {
      const addTile = this.mediaGridEl.createEl("button", {
        cls: "ni-add-photo-tile",
        attr: { type: "button", title: "添加照片（最多 9 张）" }
      });
      setIcon(addTile, "plus");
      addTile.addEventListener("click", () => this.galleryInputEl.click());
    }
  }

  private async handleCaptureGPS(): Promise<void> {
    if (this.locating) return;
    this.locating = true;
    this.gpsBtnEl.setText("定位中...");
    this.gpsBtnEl.disabled = true;

    const res = await captureCurrentPosition();
    this.locating = false;
    this.gpsBtnEl.setText("获取 GPS");
    this.gpsBtnEl.disabled = false;

    if (!res.ok) {
      new Notice(res.message, 5000);
      this.locationInputEl.focus();
      return;
    }

    let resolvedName = this.locationInputEl.value.trim() || this.location?.name || "";
    if (
      !resolvedName &&
      this.opts.enableReverseGeocode &&
      typeof res.location.latitude === "number" &&
      typeof res.location.longitude === "number"
    ) {
      this.gpsBtnEl.setText("解析地名...");
      this.gpsBtnEl.disabled = true;
      resolvedName = await reverseGeocodeLocation(
        res.location.latitude,
        res.location.longitude,
        async (url) => {
          const resp = await requestUrl({
            url,
            method: "GET",
            headers: {
              Accept: "application/json",
              "User-Agent": "NexusInbox/1.0 (Obsidian Plugin)"
            }
          });
          return resp.json;
        }
      );
      this.gpsBtnEl.setText("获取 GPS");
      this.gpsBtnEl.disabled = false;
    }

    this.location = {
      ...res.location,
      name: resolvedName
    };
    if (resolvedName) {
      this.locationInputEl.value = resolvedName;
    }
    this.updateLocationMetaUI();
    this.persistDraft();
    new Notice(resolvedName ? `已定位：${resolvedName}` : "已获取 GPS 坐标");
  }

  private updateLocationMetaUI(): void {
    const hasCoords =
      typeof this.location?.latitude === "number" &&
      typeof this.location?.longitude === "number";
    const hasAnything = Boolean(hasCoords || this.location?.name?.trim());

    this.locationMetaEl.setText(
      hasCoords
        ? `${this.location!.latitude!.toFixed(4)}, ${this.location!.longitude!.toFixed(4)}`
        : ""
    );
    this.locationClearBtn.toggleClass("is-hidden", !hasAnything);
  }

  private persistDraft(): void {
    if (this.opts.mode !== "create" || !this.opts.onSaveDraft) return;
    const tags = parseTagsText(this.tagsText);
    const hasAnything =
      this.contentText.trim().length > 0 ||
      Boolean(this.location && formatLocationDisplay(this.location)) ||
      tags.length > 0;

    void this.opts.onSaveDraft(
      hasAnything
        ? {
            content: this.contentText,
            location: this.location,
            tags,
            updatedAt: Date.now()
          }
        : null
    );
  }

  private showError(msg: string): void {
    this.errorEl.setText(msg);
    this.errorEl.removeClass("is-hidden");
  }

  private clearError(): void {
    this.errorEl.addClass("is-hidden");
    this.errorEl.setText("");
  }

  private async handleSubmit(): Promise<void> {
    if (this.submitting) return;
    this.clearError();
    this.submitting = true;
    this.submitBtnEl.disabled = true;

    try {
      const tags = parseTagsText(this.tagsText);
      const newMedia = this.mediaItems
        .filter((m) => m.kind === "new" && m.incoming)
        .map((m) => m.incoming!);
      const keptMedia = this.mediaItems
        .filter((m) => m.kind === "existing" && m.existingPath)
        .map((m) => m.existingPath!);

      if (this.opts.mode === "create") {
        await this.service.createMoment({
          content: this.contentText,
          newMedia,
          location: this.location,
          tags
        });
        await this.opts.onSaveDraft?.(null);
        new Notice("已发表动态");
      } else if (this.opts.moment) {
        await this.service.updateMoment(this.opts.moment.id, {
          content: this.contentText,
          keptMedia,
          newMedia,
          location: this.location,
          tags
        });
        new Notice("已更新动态");
      }
      this.close();
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
    } finally {
      this.submitting = false;
      this.submitBtnEl.disabled = false;
    }
  }
}

function parseTagsText(raw: string): string[] {
  return raw
    .split(/[\s,，]+/)
    .map((s) => s.trim().replace(/^#/, ""))
    .filter(Boolean);
}
