import {
  ItemView,
  Menu,
  Modal,
  Notice,
  Platform,
  TFile,
  type WorkspaceLeaf,
  setIcon
} from "obsidian";
import type { InboxService } from "../../core/inbox-service";
import type { NexusCoreAdapter } from "../../integrations/nexus-core-adapter";
import {
  type ComposerDraft,
  type MomentRecord,
  type TimelineFilter,
  extractDateParts
} from "../../models/moment";
import { formatLocationDisplay } from "../../services/location-service";
import type { NexusInboxSettings } from "../../settings/settings";
import { MomentComposerModal } from "../composer/composer-modal";
import { ImageLightboxModal } from "./lightbox-modal";

export const VIEW_TYPE_NEXUS_INBOX = "nexus-inbox-view";

const FILTER_OPTIONS: Array<{ id: TimelineFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "photos", label: "照片" },
  { id: "text", label: "随笔" },
  { id: "location", label: "地点" }
];

function formatWeChatTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHour = Math.floor(diffMs / 3_600_000);

  if (diffMs >= 0 && diffMin < 1) return "刚刚";
  if (diffMs >= 0 && diffMin < 60) return `${diffMin}分钟前`;
  if (diffMs >= 0 && diffHour < 24 && date.getDate() === now.getDate()) {
    return `${diffHour}小时前`;
  }

  const parts = extractDateParts(isoString);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${parts.timeLabel}`;
  }

  if (date.getFullYear() === now.getFullYear()) {
    return `${Number(parts.month)}月${Number(parts.day)}日 ${parts.timeLabel}`;
  }
  return `${parts.year}年${Number(parts.month)}月${Number(parts.day)}日 ${parts.timeLabel}`;
}

export class NexusInboxView extends ItemView {
  private activeFilter: TimelineFilter = "all";
  private searchQuery = "";
  private archiveMonth = "";
  private showToolbar = false;
  private unsubscribe: (() => void) | null = null;
  private unsubCache: (() => void) | null = null;
  private readonly blobUrlCache = new Map<string, string>();
  private readonly inflightBlobs = new Map<string, Promise<string | null>>();

  private coverEl!: HTMLDivElement;
  private coverNameEl!: HTMLElement;
  private coverAvatarEl!: HTMLElement;
  private signatureEl!: HTMLElement;
  private syncDotEl!: HTMLElement;
  private toolbarEl!: HTMLDivElement;
  private filterPillsEl!: HTMLDivElement;
  private archiveSelectEl!: HTMLSelectElement;
  private feedContainerEl!: HTMLDivElement;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: InboxService,
    private readonly nexusAdapter: NexusCoreAdapter,
    private readonly getSettings: () => NexusInboxSettings,
    private readonly saveDraft: (draft: ComposerDraft | null) => Promise<void>,
    private readonly onUploadProfileImage: (kind: "cover" | "avatar", file: File) => Promise<string>
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_INBOX;
  }

  getDisplayText(): string {
    return "Nexus Inbox";
  }

  getIcon(): string {
    return "camera";
  }

  async onOpen(): Promise<void> {
    this.buildShell();
    this.renderAll();

    this.unsubscribe = this.service.subscribe(() => {
      this.renderAll();
    });
    this.unsubCache = this.nexusAdapter.onCacheChanged(() => {
      this.renderAll();
    });
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubCache?.();
    this.unsubCache = null;
    for (const url of this.blobUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrlCache.clear();
    this.inflightBlobs.clear();
    this.contentEl.empty();
  }

  refreshProfile(): void {
    this.renderAll();
  }

  openComposer(editMoment?: MomentRecord): void {
    const settings = this.getSettings();
    new MomentComposerModal(this.app, this.service, {
      mode: editMoment ? "edit" : "create",
      moment: editMoment,
      maxImages: settings.maxImagesPerMoment,
      compression: {
        enabled: settings.compressImages,
        maxDimension: settings.imageMaxDimension,
        quality: settings.imageQuality
      },
      enableReverseGeocode: settings.enableReverseGeocode,
      initialDraft: editMoment ? null : settings.draft,
      resolveMediaUrl: (p) => this.resolveVaultImageUrl(p),
      onSaveDraft: (draft) => this.saveDraft(draft)
    }).open();
  }

  private resolveVaultImageUrl(vaultPath: string): string {
    const cached = this.blobUrlCache.get(vaultPath);
    if (cached) return cached;
    const file = this.app.vault.getAbstractFileByPath(vaultPath);
    if (file instanceof TFile) {
      return this.app.vault.getResourcePath(file);
    }
    return this.app.vault.adapter.getResourcePath(vaultPath);
  }

  private guessImageMime(vaultPath: string): string {
    const ext = vaultPath.split(".").pop()?.toLowerCase() ?? "";
    if (ext === "webp") return "image/webp";
    if (ext === "png") return "image/png";
    if (ext === "gif") return "image/gif";
    if (ext === "avif") return "image/avif";
    if (ext === "svg") return "image/svg+xml";
    return "image/jpeg";
  }

  private async loadFallbackBlobUrl(vaultPath: string): Promise<string | null> {
    const existing = this.blobUrlCache.get(vaultPath);
    if (existing) return existing;

    const inflight = this.inflightBlobs.get(vaultPath);
    if (inflight) return inflight;

    const task = (async (): Promise<string | null> => {
      // 1. If missing locally (e.g. mobile on-demand sync), request download from Nexus Sync first
      const existsLocally =
        this.app.vault.getAbstractFileByPath(vaultPath) instanceof TFile ||
        (await this.app.vault.adapter.exists(vaultPath));
      if (!existsLocally) {
        await this.nexusAdapter.ensureMediaDownloaded(vaultPath);
      }

      // 2. Read binary directly via DataAdapter and create a Blob URL (100% immune to iPadOS/Android WebView quirks)
      try {
        if (!(await this.app.vault.adapter.exists(vaultPath))) {
          return null;
        }
        const data = await this.app.vault.adapter.readBinary(vaultPath);
        const blob = new Blob([data], { type: this.guessImageMime(vaultPath) });
        const blobUrl = URL.createObjectURL(blob);
        this.blobUrlCache.set(vaultPath, blobUrl);
        return blobUrl;
      } catch {
        return null;
      }
    })().finally(() => {
      this.inflightBlobs.delete(vaultPath);
    });

    this.inflightBlobs.set(vaultPath, task);
    return task;
  }

  private attachResilientImage(img: HTMLImageElement, vaultPath: string, onResolved?: (url: string) => void): void {
    const initialUrl = this.resolveVaultImageUrl(vaultPath);
    img.src = initialUrl;

    let recovered = false;
    const tryRecover = () => {
      if (recovered) return;
      recovered = true;
      void this.loadFallbackBlobUrl(vaultPath).then((blobUrl) => {
        if (!blobUrl) return;
        img.src = blobUrl;
        onResolved?.(blobUrl);
      });
    };

    img.addEventListener("error", tryRecover, { once: true });

    // Proactively recover if file is not yet in Obsidian's local TFile cache (e.g. iPad/mobile deferred attachment)
    if (!this.blobUrlCache.has(vaultPath) && !(this.app.vault.getAbstractFileByPath(vaultPath) instanceof TFile)) {
      tryRecover();
    }
  }

  private buildShell(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("ni-root");
    if (Platform.isMobile) {
      root.addClass("is-mobile");
    }

    const scroll = root.createDiv({ cls: "ni-scroll" });
    const stream = scroll.createDiv({ cls: "ni-stream" });

    // Hidden file inputs for direct click-to-change cover & avatar
    const coverInput = root.createEl("input", {
      type: "file",
      attr: { accept: "image/*", style: "display:none" }
    });
    coverInput.addEventListener("change", async () => {
      const file = coverInput.files?.[0];
      if (file) {
        await this.onUploadProfileImage("cover", file);
        new Notice("已更新封面背景");
      }
      coverInput.value = "";
    });

    const avatarInput = root.createEl("input", {
      type: "file",
      attr: { accept: "image/*", style: "display:none" }
    });
    avatarInput.addEventListener("change", async () => {
      const file = avatarInput.files?.[0];
      if (file) {
        await this.onUploadProfileImage("avatar", file);
        new Notice("已更新个人头像");
      }
      avatarInput.value = "";
    });

    // --- WeChat Moments Cover Banner ---
    const cover = stream.createDiv({ cls: "ni-cover", attr: { title: "点击更换封面背景" } });
    this.coverEl = cover;
    cover.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".ni-cover-actions, .ni-cover-profile")) return;
      coverInput.click();
    });

    // Top-right floating actions on Cover (Search/Filter + Camera Publish)
    const coverActions = cover.createDiv({ cls: "ni-cover-actions" });

    const syncBtn = coverActions.createEl("button", {
      cls: "ni-cover-icon-btn",
      attr: { type: "button", title: "同步状态（点击刷新）" }
    });
    this.syncDotEl = syncBtn.createSpan({ cls: "ni-cover-sync-dot" });
    syncBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.nexusAdapter.triggerSync();
      void this.service.reload();
      new Notice("已刷新朋友圈时间线");
    });

    const searchToggleBtn = coverActions.createEl("button", {
      cls: "ni-cover-icon-btn",
      attr: { type: "button", title: "搜索与按月归档筛选" }
    });
    setIcon(searchToggleBtn, "search");
    searchToggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.showToolbar = !this.showToolbar;
      this.toolbarEl.toggleClass("is-hidden", !this.showToolbar);
      if (this.showToolbar) {
        const input = this.toolbarEl.querySelector<HTMLInputElement>(".ni-search-input");
        window.setTimeout(() => input?.focus(), 40);
      }
    });

    const cameraBtn = coverActions.createEl("button", {
      cls: "ni-cover-icon-btn is-camera",
      attr: { type: "button", title: "发布动态" }
    });
    setIcon(cameraBtn, "camera");
    cameraBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openComposer();
    });

    // Bottom-right Name + Avatar overlapping cover edge (click avatar to change!)
    const profileOverlay = cover.createDiv({ cls: "ni-cover-profile" });
    this.coverNameEl = profileOverlay.createSpan({ cls: "ni-cover-name" });
    this.coverAvatarEl = profileOverlay.createDiv({
      cls: "ni-cover-avatar",
      attr: { title: "点击更换头像" }
    });
    this.coverAvatarEl.addEventListener("click", (e) => {
      e.stopPropagation();
      avatarInput.click();
    });

    // Signature below cover right
    const sigRow = stream.createDiv({ cls: "ni-signature-row" });
    this.signatureEl = sigRow.createSpan({ cls: "ni-signature-text" });

    // Collapsible Search + Filter + Month Archive Toolbar
    this.toolbarEl = stream.createDiv({ cls: "ni-filter-drawer is-hidden" });

    const searchBox = this.toolbarEl.createDiv({ cls: "ni-search-box" });
    const searchIcon = searchBox.createSpan({ cls: "ni-search-icon" });
    setIcon(searchIcon, "search");

    const searchInput = searchBox.createEl("input", {
      type: "text",
      cls: "ni-search-input",
      placeholder: "搜索动态内容、地点或标签…"
    });

    const clearBtn = searchBox.createEl("button", {
      cls: "ni-search-clear is-hidden",
      attr: { type: "button", title: "清空搜索" }
    });
    setIcon(clearBtn, "x");

    searchInput.addEventListener("input", () => {
      this.searchQuery = searchInput.value;
      clearBtn.toggleClass("is-hidden", !searchInput.value);
      this.renderFeed();
    });
    clearBtn.addEventListener("click", () => {
      searchInput.value = "";
      this.searchQuery = "";
      clearBtn.addClass("is-hidden");
      this.renderFeed();
      searchInput.focus();
    });

    const filterRow = this.toolbarEl.createDiv({ cls: "ni-filter-bottom-row" });
    this.filterPillsEl = filterRow.createDiv({ cls: "ni-filter-pills" });

    const archiveWrap = filterRow.createDiv({ cls: "ni-archive-wrap" });
    const calIcon = archiveWrap.createSpan({ cls: "ni-archive-icon" });
    setIcon(calIcon, "calendar");
    this.archiveSelectEl = archiveWrap.createEl("select", { cls: "ni-archive-select" });
    this.archiveSelectEl.addEventListener("change", () => {
      this.archiveMonth = this.archiveSelectEl.value;
      this.renderFeed();
    });

    // Pure WeChat Moments Feed List
    this.feedContainerEl = stream.createDiv({ cls: "ni-feed" });
  }

  private renderAll(): void {
    const settings = this.getSettings();
    const displayName = settings.displayName === "我的朋友圈" ? "" : settings.displayName.trim();

    // Custom cover image
    if (settings.coverImagePath) {
      const coverPath = settings.coverImagePath;
      const coverUrl = this.resolveVaultImageUrl(coverPath);
      this.coverEl.style.backgroundImage = `url("${coverUrl}")`;
      this.coverEl.addClass("has-custom-cover");
      if (!this.blobUrlCache.has(coverPath) && !(this.app.vault.getAbstractFileByPath(coverPath) instanceof TFile)) {
        void this.loadFallbackBlobUrl(coverPath).then((blobUrl) => {
          if (blobUrl && this.getSettings().coverImagePath === coverPath) {
            this.coverEl.style.backgroundImage = `url("${blobUrl}")`;
          }
        });
      }
    } else {
      this.coverEl.style.backgroundImage = "";
      this.coverEl.removeClass("has-custom-cover");
    }

    this.coverNameEl.setText(displayName);
    this.coverNameEl.toggleClass("is-hidden", !displayName);
    this.renderAvatarInto(this.coverAvatarEl, settings.avatarImagePath, displayName);
    this.signatureEl.setText(settings.signature || "");

    const status = this.nexusAdapter.getSyncStatus();
    this.syncDotEl.removeClass("is-synced", "is-connecting", "is-local");
    this.syncDotEl.addClass(
      status === "synced" ? "is-synced" : status === "connecting" ? "is-connecting" : "is-local"
    );

    this.renderFilterControls();
    this.renderFeed();
  }

  private renderFilterControls(): void {
    this.filterPillsEl.empty();
    for (const opt of FILTER_OPTIONS) {
      const pill = this.filterPillsEl.createEl("button", {
        cls: `ni-pill-btn${this.activeFilter === opt.id ? " is-active" : ""}`,
        attr: { type: "button" },
        text: opt.label
      });
      pill.addEventListener("click", () => {
        this.activeFilter = opt.id;
        this.renderFilterControls();
        this.renderFeed();
      });
    }

    // Month archive dropdown
    this.archiveSelectEl.empty();
    this.archiveSelectEl.createEl("option", { value: "", text: "全部时间" });
    const tree = this.service.buildArchiveTree();
    for (const y of tree) {
      for (const m of y.months) {
        const opt = this.archiveSelectEl.createEl("option", {
          value: m.monthKey,
          text: `${y.year}年${m.label} (${m.count})`
        });
        if (m.monthKey === this.archiveMonth) {
          opt.selected = true;
        }
      }
    }
  }

  private renderFeed(): void {
    const moments = this.service.queryMoments({
      filter: this.activeFilter,
      search: this.searchQuery,
      archiveMonth: this.archiveMonth || undefined
    });

    this.feedContainerEl.empty();

    if (moments.length === 0) {
      const empty = this.feedContainerEl.createDiv({ cls: "ni-empty" });
      empty.createDiv({
        cls: "ni-empty-title",
        text: this.searchQuery.trim() || this.archiveMonth ? "没有找到匹配的动态" : "还没有朋友圈记录"
      });
      empty.createDiv({
        cls: "ni-empty-desc",
        text: "点击右上角相机图标，记录一张照片、一段随笔或此刻的地点"
      });
      return;
    }

    const rawName = this.getSettings().displayName;
    const displayName = rawName === "我的朋友圈" ? "" : rawName.trim();

    for (const moment of moments) {
      this.renderMomentRow(moment, displayName);
    }
  }

  private renderAvatarInto(el: HTMLElement, avatarPath: string, displayName: string): void {
    el.empty();
    if (avatarPath) {
      const img = el.createEl("img", { cls: "ni-avatar-img" });
      img.alt = "";
      this.attachResilientImage(img, avatarPath);
      return;
    }
    if (displayName) {
      el.setText(displayName.slice(0, 1).toUpperCase());
    } else {
      setIcon(el, "sparkles");
    }
  }

  private renderMomentRow(moment: MomentRecord, displayName: string): void {
    const row = this.feedContainerEl.createDiv({ cls: "ni-moment-row" });

    // Left square-rounded avatar
    const avatarEl = row.createDiv({ cls: "ni-row-avatar" });
    this.renderAvatarInto(avatarEl, this.getSettings().avatarImagePath, displayName);

    // Right content column
    const col = row.createDiv({ cls: "ni-row-content" });

    // Show author name only if user explicitly configured a custom nickname
    if (displayName) {
      col.createDiv({ cls: "ni-row-author", text: displayName });
    }

    // Multi-paragraph text
    if (moment.content.trim()) {
      const body = col.createDiv({ cls: "ni-row-text" });
      const paragraphs = moment.content.split(/\n{2,}/);
      for (const p of paragraphs) {
        const pEl = body.createEl("p", { cls: "ni-row-paragraph" });
        const lines = p.split("\n");
        lines.forEach((line, i) => {
          if (i > 0) pEl.createEl("br");
          pEl.appendText(line);
        });
      }
    }

    // WeChat Moments 1 / 2 / 4 / 9-grid photos
    if (moment.media.length > 0) {
      const shown = moment.media.slice(0, 9);
      const urls = shown.map((p) => this.resolveVaultImageUrl(p));
      const count = shown.length;
      const gridCls =
        count === 1
          ? "is-single"
          : count === 2 || count === 4
            ? "is-two-col"
            : "is-three-col";

      const grid = col.createDiv({ cls: `ni-media-grid ${gridCls}` });
      shown.forEach((vaultPath, idx) => {
        const cell = grid.createDiv({ cls: "ni-media-cell" });
        const img = cell.createEl("img", { cls: "ni-media-img" });
        img.loading = "lazy";
        img.alt = "";
        this.attachResilientImage(img, vaultPath, (resolvedUrl) => {
          urls[idx] = resolvedUrl;
        });
        cell.addEventListener("click", () => {
          new ImageLightboxModal(this.app, urls, idx).open();
        });
      });
    }

    // Location line (static display with map-pin icon, non-clickable)
    const locLabel = moment.location ? formatLocationDisplay(moment.location) : "";
    if (locLabel && moment.location) {
      const locEl = col.createDiv({ cls: "ni-row-location" });
      const locIconEl = locEl.createSpan({ cls: "ni-row-location-icon" });
      setIcon(locIconEl, "map-pin");
      locEl.createSpan({ cls: "ni-row-location-text", text: locLabel });
    }

    // Optional tags (subtle)
    if (moment.tags.length > 0) {
      const tagsEl = col.createDiv({ cls: "ni-row-tags" });
      for (const t of moment.tags) {
        tagsEl.createSpan({ cls: "ni-row-tag", text: `#${t}` });
      }
    }

    // Bottom bar: relative time on left + classic WeChat "··" button on right
    const bottom = col.createDiv({ cls: "ni-row-bottom" });
    bottom.createSpan({
      cls: "ni-row-time",
      text: formatWeChatTime(moment.createdAt)
    });

    const moreBtn = bottom.createEl("button", {
      cls: "ni-wechat-more-btn",
      attr: { type: "button", "aria-label": "更多操作" },
      text: "··"
    });
    moreBtn.addEventListener("click", (e) => this.showMomentMenu(moment, e));
  }

  private showMomentMenu(moment: MomentRecord, evt: MouseEvent): void {
    const menu = new Menu();

    menu.addItem((item) =>
      item
        .setTitle("编辑")
        .setIcon("pencil")
        .onClick(() => this.openComposer(moment))
    );

    menu.addSeparator();

    menu.addItem((item) =>
      item
        .setTitle("删除")
        .setIcon("trash")
        .onClick(() => {
          new ConfirmDeleteModal(this.app, async () => {
            await this.service.deleteMoment(moment.id);
            new Notice("已删除动态");
          }).open();
        })
    );

    menu.showAtMouseEvent(evt);
  }
}

class ConfirmDeleteModal extends Modal {
  constructor(
    app: import("obsidian").App,
    private readonly onConfirm: () => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "删除这条朋友圈？", cls: "ni-composer-title" });
    contentEl.createEl("p", {
      text: "将删除该动态的 Markdown 文件，并安全清理未被其他笔记引用的图片。"
    });
    const actions = contentEl.createDiv({ cls: "ni-composer-tools-right" });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    const delBtn = actions.createEl("button", { text: "删除", cls: "mod-warning" });
    delBtn.addEventListener("click", async () => {
      await this.onConfirm();
      this.close();
    });
  }
}
