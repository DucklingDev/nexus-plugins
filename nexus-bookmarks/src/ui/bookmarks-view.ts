import { ItemView, Menu, Notice, Platform, type WorkspaceLeaf, setIcon } from "obsidian";
import type { BookmarkService } from "../bookmark-service";
import {
  type BookmarkRecord,
  type FolderRecord,
  SYSTEM_FOLDER_IDS,
  type SortMode
} from "../models";
import { extractDomainLabel } from "../url";
import { BookmarkEditorModal, FolderNameModal, MoveBookmarkModal } from "./bookmark-modal";

export const VIEW_TYPE_NEXUS_BOOKMARKS = "nexus-bookmarks-view";

// Remember favicon URLs that already failed to load so we never flicker or re-request them.
const failedFaviconUrls = new Set<string>();

const FALLBACK_COLORS = [
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
  "#f97316"
];

function domainColor(domain: string): string {
  let hash = 0;
  for (let i = 0; i < domain.length; i++) {
    hash = (hash * 31 + domain.charCodeAt(i)) | 0;
  }
  return FALLBACK_COLORS[Math.abs(hash) % FALLBACK_COLORS.length]!;
}

export class NexusBookmarksView extends ItemView {
  private activeFolderId: string = SYSTEM_FOLDER_IDS.BOOKMARKS_BAR;
  private searchQuery = "";
  private sortMode: SortMode = "newest";
  private unsubscribe: (() => void) | null = null;
  private unsubscribeStatus: (() => void) | null = null;

  private sidebarEl!: HTMLDivElement;
  private mobileFolderSelectEl!: HTMLSelectElement;
  private headingTitleEl!: HTMLElement;
  private headingCountEl!: HTMLElement;
  private listContainerEl!: HTMLDivElement;
  private syncBadgeEls: HTMLElement[] = [];

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: BookmarkService
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_BOOKMARKS;
  }

  getDisplayText(): string {
    return "Nexus Bookmarks";
  }

  getIcon(): string {
    return "bookmark";
  }

  async onOpen(): Promise<void> {
    this.buildShell();
    this.renderAll();

    this.unsubscribe = this.service.subscribe(() => {
      this.renderAll();
    });
    this.unsubscribeStatus = this.service.subscribeStatus(() => {
      this.renderSyncBadges();
    });

    // Pull latest remote files (including folder deletion tombstones) whenever view opens
    void this.service.syncWithNexus(true);
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeStatus?.();
    this.unsubscribeStatus = null;
    this.contentEl.empty();
  }

  openAddModal(): void {
    new BookmarkEditorModal(this.app, this.service, {
      mode: "add",
      defaultFolderId: this.activeFolderId
    }).open();
  }

  private buildShell(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("nb-root");
    if (Platform.isMobile) {
      root.addClass("is-mobile");
    }

    this.syncBadgeEls = [];

    // --- Desktop Left Sidebar ---
    const sidebar = root.createDiv({ cls: "nb-sidebar" });
    const sidebarHead = sidebar.createDiv({ cls: "nb-sidebar-header" });
    const brandWrap = sidebarHead.createDiv({ cls: "nb-brand-wrap" });
    const brandIcon = brandWrap.createSpan({ cls: "nb-brand-icon" });
    setIcon(brandIcon, "bookmark");
    brandWrap.createSpan({ cls: "nb-brand-title", text: "Bookmarks" });

    const desktopBadge = sidebarHead.createEl("button", {
      cls: "nb-sync-badge",
      attr: { type: "button", title: "点击立即同步" }
    });
    desktopBadge.addEventListener("click", () => {
      void this.service.syncWithNexus(true);
      new Notice("正在与 Nexus Sync 同步书签...");
    });
    this.syncBadgeEls.push(desktopBadge);

    this.sidebarEl = sidebar.createDiv({ cls: "nb-folder-nav" });

    const sidebarFooter = sidebar.createDiv({ cls: "nb-sidebar-footer" });
    const newFolderBtn = sidebarFooter.createEl("button", {
      cls: "nb-new-folder-btn",
      attr: { type: "button" }
    });
    const plusIcon = newFolderBtn.createSpan({ cls: "nb-btn-icon" });
    setIcon(plusIcon, "folder-plus");
    newFolderBtn.createSpan({ text: "新建文件夹" });
    newFolderBtn.addEventListener("click", () => this.openCreateFolderModal());

    // --- Right Main Panel ---
    const main = root.createDiv({ cls: "nb-main" });
    const inner = main.createDiv({ cls: "nb-main-inner" });

    // Mobile Top Header (shown on mobile / narrow screens)
    const mobileBar = inner.createDiv({ cls: "nb-mobile-bar" });
    const mobileSelectWrap = mobileBar.createDiv({ cls: "nb-mobile-select-wrap" });
    this.mobileFolderSelectEl = mobileSelectWrap.createEl("select", {
      cls: "dropdown nb-mobile-select"
    });
    this.mobileFolderSelectEl.addEventListener("change", () => {
      this.activeFolderId = this.mobileFolderSelectEl.value;
      this.renderAll();
    });

    const mobileRight = mobileBar.createDiv({ cls: "nb-mobile-actions" });
    const mobileBadge = mobileRight.createEl("button", {
      cls: "nb-sync-badge",
      attr: { type: "button", title: "点击立即同步" }
    });
    mobileBadge.addEventListener("click", () => {
      void this.service.syncWithNexus(true);
      new Notice("正在同步书签...");
    });
    this.syncBadgeEls.push(mobileBadge);

    const mobileFolderMenuBtn = mobileRight.createEl("button", {
      cls: "clickable-icon nb-mobile-icon-btn",
      attr: { type: "button", "aria-label": "文件夹管理" }
    });
    setIcon(mobileFolderMenuBtn, "folder-plus");
    mobileFolderMenuBtn.addEventListener("click", (e) => this.showMobileFolderMenu(e));

    const mobileAddBtn = mobileRight.createEl("button", {
      cls: "mod-cta nb-mobile-add-btn",
      attr: { type: "button" },
      text: "+ 添加"
    });
    mobileAddBtn.addEventListener("click", () => this.openAddModal());

    // Desktop Folder Title Row
    const mainHeader = inner.createDiv({ cls: "nb-main-header" });
    const titleWrap = mainHeader.createDiv({ cls: "nb-heading-wrap" });
    this.headingTitleEl = titleWrap.createEl("h2", { cls: "nb-heading-title" });
    this.headingCountEl = titleWrap.createSpan({ cls: "nb-heading-count" });

    const addBtn = mainHeader.createEl("button", {
      cls: "mod-cta nb-add-btn",
      attr: { type: "button" }
    });
    const addIcon = addBtn.createSpan({ cls: "nb-btn-icon" });
    setIcon(addIcon, "plus");
    addBtn.createSpan({ text: "添加书签" });
    addBtn.addEventListener("click", () => this.openAddModal());

    // Search + Sort Toolbar
    const toolbar = inner.createDiv({ cls: "nb-toolbar" });
    const searchWrap = toolbar.createDiv({ cls: "nb-search-wrap" });
    const searchIcon = searchWrap.createSpan({ cls: "nb-search-icon" });
    setIcon(searchIcon, "search");

    const searchInput = searchWrap.createEl("input", {
      type: "search",
      cls: "nb-search-input",
      placeholder: "搜索书签名称、URL 或域名..."
    });
    searchInput.value = this.searchQuery;
    searchInput.addEventListener("input", () => {
      this.searchQuery = searchInput.value;
      this.renderBookmarkList();
    });

    const sortSelect = toolbar.createEl("select", { cls: "dropdown nb-sort-select" });
    sortSelect.createEl("option", { value: "newest", text: "最近添加" });
    sortSelect.createEl("option", { value: "title", text: "按名称" });
    sortSelect.value = this.sortMode;
    sortSelect.addEventListener("change", () => {
      this.sortMode = sortSelect.value as SortMode;
      this.renderBookmarkList();
    });

    // Vertical Bookmark List
    this.listContainerEl = inner.createDiv({ cls: "nb-list" });
  }

  private renderAll(): void {
    const folders = this.service.listFolders();
    const validIds = new Set<string>([SYSTEM_FOLDER_IDS.ALL, ...folders.map((f) => f.id)]);
    if (!validIds.has(this.activeFolderId)) {
      this.activeFolderId = folders[0]?.id ?? SYSTEM_FOLDER_IDS.ALL;
    }

    this.renderSyncBadges();
    this.renderFolders();
    this.renderBookmarkList();
  }

  private renderSyncBadges(): void {
    const status = this.service.getSyncStatus();
    const label =
      status === "synced" ? "已同步" : status === "syncing" ? "同步中" : "本地模式";

    for (const el of this.syncBadgeEls) {
      el.empty();
      el.createSpan({ cls: "nb-sync-dot" });
      el.createSpan({ text: label });
      el.removeClass("is-synced", "is-syncing", "is-local");
      el.addClass(
        status === "synced" ? "is-synced" : status === "syncing" ? "is-syncing" : "is-local"
      );
    }
  }

  private renderFolders(): void {
    this.sidebarEl.empty();
    this.mobileFolderSelectEl.empty();

    const navItems: Array<{ id: string; name: string; folder?: FolderRecord }> = [
      { id: SYSTEM_FOLDER_IDS.ALL, name: "全部书签" },
      ...this.service.listFolders().map((f) => ({ id: f.id, name: f.name, folder: f }))
    ];

    for (const item of navItems) {
      const count = this.service.countBookmarksInFolder(item.id);

      const opt = this.mobileFolderSelectEl.createEl("option", {
        value: item.id,
        text: `${item.name} (${count})`
      });
      if (item.id === this.activeFolderId) {
        opt.selected = true;
      }

      const row = this.sidebarEl.createDiv({
        cls: `nb-folder-item${item.id === this.activeFolderId ? " is-active" : ""}`
      });

      const left = row.createDiv({ cls: "nb-folder-item-left" });
      const iconEl = left.createSpan({ cls: "nb-folder-icon" });
      setIcon(
        iconEl,
        item.id === SYSTEM_FOLDER_IDS.ALL
          ? "layers"
          : item.id === SYSTEM_FOLDER_IDS.BOOKMARKS_BAR
            ? "star"
            : "folder"
      );
      left.createSpan({ cls: "nb-folder-name", text: item.name });

      const right = row.createDiv({ cls: "nb-folder-item-right" });
      right.createSpan({ cls: "nb-folder-count", text: String(count) });

      if (item.folder && !item.folder.isSystem) {
        const moreBtn = right.createEl("button", {
          cls: "clickable-icon nb-folder-more",
          attr: { type: "button", "aria-label": "文件夹选项" }
        });
        setIcon(moreBtn, "more-horizontal");
        moreBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.showCustomFolderMenu(item.folder!, e);
        });
      }

      row.addEventListener("click", () => {
        this.activeFolderId = item.id;
        this.renderAll();
      });
    }
  }

  private renderBookmarkList(): void {
    const items = this.service.listBookmarks({
      folderId: this.activeFolderId,
      search: this.searchQuery,
      sort: this.sortMode
    });

    this.headingTitleEl.setText(this.service.getFolderName(this.activeFolderId));
    this.headingCountEl.setText(`${items.length}`);

    this.listContainerEl.empty();

    if (items.length === 0) {
      const empty = this.listContainerEl.createDiv({ cls: "nb-empty" });
      const emptyIcon = empty.createDiv({ cls: "nb-empty-icon" });
      setIcon(emptyIcon, this.searchQuery.trim() ? "search" : "bookmark");
      empty.createDiv({
        cls: "nb-empty-title",
        text: this.searchQuery.trim() ? "没有找到匹配的书签" : "这里还没有收藏"
      });
      empty.createDiv({
        cls: "nb-empty-desc",
        text: this.searchQuery.trim()
          ? "试试搜索其他关键词、域名或切换到「全部书签」"
          : "点击右上角「添加书签」收藏你常用的网站"
      });
      return;
    }

    const group = this.listContainerEl.createDiv({ cls: "nb-list-group" });
    for (const bm of items) {
      this.renderBookmarkRow(group, bm);
    }
  }

  private renderBookmarkRow(parent: HTMLElement, bm: BookmarkRecord): void {
    const row = parent.createDiv({ cls: "nb-item" });

    row.addEventListener("click", () => {
      window.open(bm.url, "_blank", "noopener,noreferrer");
    });

    const domain = extractDomainLabel(bm.url);
    const fallbackBg = domainColor(domain);

    const iconWrap = row.createDiv({ cls: "nb-favicon-wrap" });
    const renderFallback = () => {
      iconWrap.empty();
      const badge = iconWrap.createSpan({
        cls: "nb-favicon-fallback",
        text: domain.slice(0, 1).toUpperCase()
      });
      badge.style.backgroundColor = fallbackBg;
    };

    if (bm.faviconUrl && !failedFaviconUrls.has(bm.faviconUrl)) {
      const img = iconWrap.createEl("img", { cls: "nb-favicon-img" });
      img.src = bm.faviconUrl;
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => {
        failedFaviconUrls.add(bm.faviconUrl);
        renderFallback();
      };
    } else {
      renderFallback();
    }

    const info = row.createDiv({ cls: "nb-item-info" });
    info.createDiv({ cls: "nb-item-title", text: bm.title });
    const sub = info.createDiv({ cls: "nb-item-domain" });
    sub.createSpan({ cls: "nb-item-host", text: domain });
    if (this.activeFolderId === SYSTEM_FOLDER_IDS.ALL) {
      sub.createSpan({
        cls: "nb-item-folder-pill",
        text: this.service.getFolderName(bm.folderId)
      });
    }

    const actions = row.createDiv({ cls: "nb-item-actions" });

    // Desktop quick-copy button on hover
    const copyBtn = actions.createEl("button", {
      cls: "clickable-icon nb-item-quick-btn",
      attr: { type: "button", "aria-label": "复制链接", title: "复制链接" }
    });
    setIcon(copyBtn, "copy");
    copyBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(bm.url);
        new Notice("已复制链接");
      } catch {
        new Notice("复制失败");
      }
    });

    const menuBtn = actions.createEl("button", {
      cls: "clickable-icon nb-item-menu-btn",
      attr: { type: "button", "aria-label": "更多操作" }
    });
    setIcon(menuBtn, "more-horizontal");
    menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.showBookmarkMenu(bm, e);
    });
  }

  private showBookmarkMenu(bm: BookmarkRecord, evt: MouseEvent): void {
    const menu = new Menu();

    menu.addItem((item) =>
      item
        .setTitle("编辑")
        .setIcon("pencil")
        .onClick(() => {
          new BookmarkEditorModal(this.app, this.service, {
            mode: "edit",
            bookmark: bm
          }).open();
        })
    );

    menu.addItem((item) =>
      item
        .setTitle("复制链接")
        .setIcon("copy")
        .onClick(async () => {
          try {
            await navigator.clipboard.writeText(bm.url);
            new Notice("已复制链接");
          } catch {
            new Notice("复制失败");
          }
        })
    );

    menu.addItem((item) =>
      item
        .setTitle("移动到文件夹")
        .setIcon("folder-input")
        .onClick(() => {
          new MoveBookmarkModal(this.app, this.service, bm).open();
        })
    );

    menu.addSeparator();

    menu.addItem((item) =>
      item
        .setTitle("删除")
        .setIcon("trash")
        .onClick(async () => {
          await this.service.deleteBookmark(bm.id);
          new Notice(`已删除「${bm.title}」`);
        })
    );

    menu.showAtMouseEvent(evt);
  }

  private showCustomFolderMenu(folder: FolderRecord, evt: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle("重命名")
        .setIcon("pencil")
        .onClick(() => {
          new FolderNameModal(this.app, "重命名文件夹", folder.name, async (newName) => {
            await this.service.renameFolder(folder.id, newName);
            new Notice("已重命名文件夹");
          }).open();
        })
    );
    menu.addItem((item) =>
      item
        .setTitle("删除文件夹")
        .setIcon("trash")
        .onClick(async () => {
          const moved = await this.service.deleteFolder(folder.id);
          new Notice(
            moved > 0
              ? `已删除文件夹「${folder.name}」，其中 ${moved} 个书签已移至「其他书签」`
              : `已删除文件夹「${folder.name}」`
          );
        })
    );
    menu.showAtMouseEvent(evt);
  }

  private showMobileFolderMenu(evt: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle("新建文件夹")
        .setIcon("folder-plus")
        .onClick(() => this.openCreateFolderModal())
    );

    const activeCustom = this.service
      .listFolders()
      .find((f) => f.id === this.activeFolderId && !f.isSystem);
    if (activeCustom) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle(`重命名「${activeCustom.name}」`)
          .setIcon("pencil")
          .onClick(() => {
            new FolderNameModal(this.app, "重命名文件夹", activeCustom.name, async (newName) => {
              await this.service.renameFolder(activeCustom.id, newName);
              new Notice("已重命名文件夹");
            }).open();
          })
      );
      menu.addItem((item) =>
        item
          .setTitle(`删除「${activeCustom.name}」`)
          .setIcon("trash")
          .onClick(async () => {
            const moved = await this.service.deleteFolder(activeCustom.id);
            new Notice(
              moved > 0
                ? `已删除，其中 ${moved} 个书签已移至「其他书签」`
                : `已删除文件夹「${activeCustom.name}」`
            );
          })
      );
    }
    menu.showAtMouseEvent(evt);
  }

  private openCreateFolderModal(): void {
    new FolderNameModal(this.app, "新建文件夹", "", async (name) => {
      const created = await this.service.createFolder(name);
      this.activeFolderId = created.id;
      new Notice(`已创建文件夹「${created.name}」`);
    }).open();
  }
}
