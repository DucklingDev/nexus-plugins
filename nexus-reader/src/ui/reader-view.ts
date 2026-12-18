import { ItemView, Menu, Notice, Platform, TFile, type WorkspaceLeaf, loadPdfJs, setIcon } from "obsidian";
import { type ParsedEpubBook, parseEpubBytes, resolveRelativePath } from "../core/epub-parser";
import type { ReaderService } from "../core/reader-service";
import {
  type BookShelfEntry,
  buildReadingNoteMarkdown,
  formatFileSize
} from "../models/reader";
import { AnnotationModal } from "./annotation-modal";

export const VIEW_TYPE_NEXUS_READER = "nexus-reader-view";

const COVER_PALETTES = [
  "linear-gradient(135deg, #4f46e5, #7c3aed)",
  "linear-gradient(135deg, #0284c7, #2563eb)",
  "linear-gradient(135deg, #059669, #0d9488)",
  "linear-gradient(135deg, #d97706, #ea580c)",
  "linear-gradient(135deg, #be185d, #db2777)",
  "linear-gradient(135deg, #334155, #475569)"
];

function coverPaletteFor(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length]!;
}

function guessResourceMime(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "svg") return "image/svg+xml";
  return "image/jpeg";
}

interface PdfDocLike {
  numPages: number;
  getPage(num: number): Promise<{
    getViewport(opts: { scale: number }): { width: number; height: number };
    render(opts: {
      canvasContext: CanvasRenderingContext2D;
      viewport: { width: number; height: number };
    }): { promise: Promise<void>; cancel?: () => void };
  }>;
  destroy?(): Promise<void>;
}

export class NexusReaderView extends ItemView {
  private mode: "shelf" | "reader" = "shelf";
  private activeCategoryId = "all";
  private shelfSearch = "";
  private activeBook: BookShelfEntry | null = null;
  private showChrome = false;
  private showAnnotations = false;
  private showToc = false;
  private manageToc = false;

  // Cover blob cache for custom book covers
  private readonly coverBlobCache = new Map<string, string>();
  private readonly inflightCovers = new Map<string, Promise<string | null>>();

  // PDF runtime state
  private pdfDoc: PdfDocLike | null = null;
  private pdfPage = 1;
  private pdfScale = 1.25;
  private pdfRenderToken = 0;

  // EPUB horizontal pagination runtime state
  private epubBook: ParsedEpubBook | null = null;
  private epubChapterIndex = 0;
  private epubPageIndex = 0;
  private epubTotalPages = 1;
  private epubPageStride = 0;
  private epubBlobUrls: string[] = [];
  private epubResizeObserver: ResizeObserver | null = null;
  private lastSyncedProgressAt = 0;

  private unsubData: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: ReaderService
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_READER;
  }

  getDisplayText(): string {
    return "Nexus Reader";
  }

  getIcon(): string {
    return "book-open";
  }

  async onOpen(): Promise<void> {
    this.pdfScale = this.service.settings.pdfScale;
    this.contentEl.addClass("nr-root");
    if (Platform.isMobile) {
      this.contentEl.addClass("is-mobile");
    }

    this.keyHandler = (e: KeyboardEvent) => {
      if (this.mode !== "reader") return;
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        void this.turnPage(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        void this.turnPage(1);
      }
    };
    window.addEventListener("keydown", this.keyHandler);

    this.unsubData = this.service.subscribe(() => {
      if (this.mode === "shelf") {
        void this.renderShelf();
      } else {
        this.applyRemoteProgressIfNeeded();
        if (this.showAnnotations) this.renderAnnotationsDrawer();
        if (this.showToc) this.renderTocDrawer();
      }
    });
    this.unsubStatus = this.service.subscribeStatus(() => {
      if (this.mode === "shelf") void this.renderShelf();
    });

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        this.setImmersiveReadingMode(leaf === this.leaf && this.mode === "reader");
      })
    );

    await this.renderShelf();
  }

  private setImmersiveReadingMode(active: boolean): void {
    document.body.classList.toggle("nr-immersive-reading", active);
  }

  async onClose(): Promise<void> {
    this.setImmersiveReadingMode(false);
    if (this.keyHandler) {
      window.removeEventListener("keydown", this.keyHandler);
      this.keyHandler = null;
    }
    this.unsubData?.();
    this.unsubStatus?.();
    for (const url of this.coverBlobCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.coverBlobCache.clear();
    this.inflightCovers.clear();
    await this.cleanupReaderResources();
    this.contentEl.empty();
  }

  private async loadCoverBlobUrl(coverPath: string): Promise<string | null> {
    const cached = this.coverBlobCache.get(coverPath);
    if (cached) return cached;
    const existing = this.inflightCovers.get(coverPath);
    if (existing) return existing;

    const task = (async (): Promise<string | null> => {
      try {
        const exists =
          this.app.vault.getAbstractFileByPath(coverPath) instanceof TFile ||
          (await this.app.vault.adapter.exists(coverPath));
        if (!exists) {
          await this.service.ensureBookDownloaded(coverPath);
        }
        if (!(await this.app.vault.adapter.exists(coverPath))) return null;
        const data = await this.app.vault.adapter.readBinary(coverPath);
        const url = URL.createObjectURL(new Blob([data], { type: guessResourceMime(coverPath) }));
        this.coverBlobCache.set(coverPath, url);
        return url;
      } catch {
        return null;
      }
    })().finally(() => {
      this.inflightCovers.delete(coverPath);
    });

    this.inflightCovers.set(coverPath, task);
    return task;
  }

  private async cleanupReaderResources(): Promise<void> {
    this.epubResizeObserver?.disconnect();
    this.epubResizeObserver = null;
    if (this.pdfDoc?.destroy) {
      try {
        await this.pdfDoc.destroy();
      } catch {
        // ignore
      }
    }
    this.pdfDoc = null;
    this.epubBook = null;
    for (const url of this.epubBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.epubBlobUrls = [];
  }

  // =========================================================
  // BOOKSHELF VIEW
  // =========================================================

  async renderShelf(): Promise<void> {
    this.mode = "shelf";
    this.setImmersiveReadingMode(false);
    const root = this.contentEl;
    root.empty();

    const shell = root.createDiv({ cls: "nr-shelf-shell" });

    // Top bar
    const header = shell.createDiv({ cls: "nr-shelf-header" });
    const titleWrap = header.createDiv({ cls: "nr-shelf-title-wrap" });
    titleWrap.createEl("h2", { cls: "nr-shelf-title", text: "书架" });
    const status = this.service.getSyncStatus();
    titleWrap.createSpan({
      cls: `nr-sync-pill is-${status}`,
      text: status === "synced" ? "● 进度已同步" : status === "connecting" ? "● 连接中" : "● 本地模式"
    });

    const actions = header.createDiv({ cls: "nr-shelf-actions" });
    const searchInput = actions.createEl("input", {
      type: "search",
      cls: "nr-search-input",
      placeholder: "搜索书名…",
      value: this.shelfSearch
    });
    searchInput.addEventListener("input", () => {
      this.shelfSearch = searchInput.value;
      void this.renderShelfGrid(gridEl, emptyEl);
    });

    // Category filter pills ("全部" + custom categories managed from Nexus Console)
    const categories = this.service.getActiveCategories();
    if (this.activeCategoryId !== "all" && !categories.some((c) => c.id === this.activeCategoryId)) {
      this.activeCategoryId = "all";
    }

    const filterBar = shell.createDiv({ cls: "nr-filter-bar" });
    const pills: Array<{ id: string; label: string }> = [
      { id: "all", label: "全部" },
      ...categories.map((c) => ({ id: c.id, label: c.name }))
    ];
    for (const f of pills) {
      const btn = filterBar.createEl("button", {
        cls: `nr-filter-pill${this.activeCategoryId === f.id ? " is-active" : ""}`,
        attr: { type: "button" },
        text: f.label
      });
      btn.addEventListener("click", () => {
        this.activeCategoryId = f.id;
        void this.renderShelf();
      });
    }

    const gridEl = shell.createDiv({ cls: "nr-book-grid" });
    const emptyEl = shell.createDiv({ cls: "nr-empty is-hidden" });
    await this.renderShelfGrid(gridEl, emptyEl);
  }

  private async renderShelfGrid(gridEl: HTMLDivElement, emptyEl: HTMLDivElement): Promise<void> {
    const localFiles = this.app.vault.getFiles().map((f) => ({
      path: f.path,
      size: f.stat.size,
      mtime: f.stat.mtime
    }));
    const allBooks = await this.service.buildShelf(localFiles);
    const q = this.shelfSearch.trim().toLowerCase();
    const visible = allBooks.filter((b) => {
      if (q && !b.title.toLowerCase().includes(q) && !b.path.toLowerCase().includes(q)) return false;
      if (this.activeCategoryId !== "all" && b.categoryId !== this.activeCategoryId) return false;
      return true;
    });

    gridEl.empty();
    if (visible.length === 0) {
      emptyEl.removeClass("is-hidden");
      emptyEl.empty();
      emptyEl.createDiv({
        cls: "nr-empty-title",
        text: q ? "没有找到匹配的书籍" : this.activeCategoryId !== "all" ? "该分类下暂无书籍" : "书架空空如也"
      });
      emptyEl.createDiv({
        cls: "nr-empty-desc",
        text: "请在 Nexus Console 网页后台的「书架管理」中上传 PDF / EPUB 并配置分类"
      });
      return;
    }

    emptyEl.addClass("is-hidden");
    for (const book of visible) {
      const card = gridEl.createDiv({ cls: "nr-book-card" });

      const cover = card.createDiv({ cls: "nr-book-cover" });
      cover.style.background = coverPaletteFor(book.title);
      if (book.coverPath) {
        const img = cover.createEl("img", { cls: "nr-book-cover-img" });
        img.alt = "";
        const cached = this.coverBlobCache.get(book.coverPath);
        if (cached) {
          img.src = cached;
          cover.addClass("has-cover-img");
        } else {
          const f = this.app.vault.getAbstractFileByPath(book.coverPath);
          if (f instanceof TFile) {
            img.src = this.app.vault.getResourcePath(f);
            cover.addClass("has-cover-img");
          }
          const recover = () => {
            void this.loadCoverBlobUrl(book.coverPath).then((url) => {
              if (!url) return;
              img.src = url;
              cover.addClass("has-cover-img");
            });
          };
          img.addEventListener("error", recover, { once: true });
          if (!(f instanceof TFile)) recover();
        }
      }

      const statusBadge = cover.createSpan({
        cls: `nr-book-storage-icon ${book.cloudOnly ? "is-cloud" : "is-local"}`,
        attr: { title: book.cloudOnly ? "仅在云端，点击阅读时自动下载" : "已缓存到本机，可离线阅读" }
      });
      setIcon(statusBadge, book.cloudOnly ? "cloud" : "hard-drive");

      if (!book.cloudOnly) {
        const moreBtn = cover.createEl("button", {
          cls: "nr-book-more-btn",
          attr: { type: "button", title: "本地缓存管理" }
        });
        setIcon(moreBtn, "more-horizontal");
        moreBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const menu = new Menu();
          menu.addItem((item) =>
            item
              .setTitle("移除本地缓存（仅保留云端）")
              .setIcon("cloud-off")
              .onClick(async () => {
                const ok = await this.service.releaseLocalBook(book.path);
                if (ok) {
                  new Notice(`已移除本地缓存，云端书籍与阅读进度不受影响`);
                } else {
                  new Notice("当前书籍暂无法移除缓存（请确认已同步完成）");
                }
              })
          );
          menu.showAtMouseEvent(e);
        });
      }
      cover.createDiv({ cls: "nr-book-cover-title", text: book.title });

      const pct = book.progress?.percent ?? 0;
      const bar = cover.createDiv({ cls: "nr-book-progress-track" });
      const fill = bar.createDiv({ cls: "nr-book-progress-fill" });
      fill.style.width = `${pct}%`;

      const meta = card.createDiv({ cls: "nr-book-meta" });
      meta.createDiv({ cls: "nr-book-name", text: book.title });
      const subParts: string[] = [];
      if (book.categoryName) subParts.push(book.categoryName);
      subParts.push(formatFileSize(book.size));
      if (pct > 0) subParts.push(`${pct}%`);
      if (book.annotationCount > 0) subParts.push(`${book.annotationCount} 批注`);
      meta.createDiv({ cls: "nr-book-sub", text: subParts.join(" · ") });

      card.addEventListener("click", () => {
        void this.openBook(book);
      });
    }
  }

  // =========================================================
  // READER VIEW (PDF + EPUB)
  // =========================================================

  async openBook(book: BookShelfEntry): Promise<void> {
    await this.cleanupReaderResources();
    this.activeBook = book;
    this.mode = "reader";
    this.setImmersiveReadingMode(true);
    this.showChrome = false;
    this.showAnnotations = false;
    this.showToc = false;
    this.manageToc = false;

    const root = this.contentEl;
    root.empty();
    const loading = root.createDiv({ cls: "nr-loading", text: book.cloudOnly ? "正在从云端下载书籍…" : "正在打开书籍…" });

    try {
      const existsLocally =
        this.app.vault.getAbstractFileByPath(book.path) instanceof TFile ||
        (await this.app.vault.adapter.exists(book.path));
      if (!existsLocally) {
        await this.service.ensureBookDownloaded(book.path);
      }
      if (!(await this.app.vault.adapter.exists(book.path))) {
        throw new Error("未找到本地书籍文件，请确认 Nexus Sync 已连接并完成下载");
      }

      const data = await this.app.vault.adapter.readBinary(book.path);
      const savedProgress = this.service.getProgress(book.path);
      this.lastSyncedProgressAt = savedProgress?.updatedAt ?? 0;

      if (book.format === "pdf") {
        const pdfjsLib = await loadPdfJs();
        const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(data) });
        this.pdfDoc = (await loadingTask.promise) as PdfDocLike;
        this.pdfPage = Math.max(1, Math.min(savedProgress?.locationIndex || 1, this.pdfDoc.numPages));
        this.buildReaderShell();
        await this.renderCurrentPdfPage(false);
      } else {
        this.epubBook = parseEpubBytes(data, book.title);
        const rawStartIdx = Math.max(
          0,
          Math.min(savedProgress?.locationIndex ?? 0, this.epubBook.chapters.length - 1)
        );
        const startIdx = this.ensureVisibleChapterIndex(rawStartIdx);
        this.epubChapterIndex = startIdx;
        this.buildReaderShell();
        this.renderCurrentEpubChapter(startIdx === rawStartIdx ? (savedProgress?.scrollRatio ?? 0) : 0, false);
      }
    } catch (err) {
      loading.setText(`打开失败：${String(err)}`);
      const backBtn = root.createEl("button", { cls: "nr-retry-back", text: "返回书架" });
      backBtn.addEventListener("click", () => {
        void this.cleanupReaderResources().then(() => this.renderShelf());
      });
    }
  }

  private buildReaderShell(): void {
    const book = this.activeBook;
    if (!book) return;
    const root = this.contentEl;
    root.empty();

    const shell = root.createDiv({ cls: "nr-reader-shell is-immersive" });

    // Top floating overlay bar (tap center to toggle, Fanqie Novel style)
    const top = shell.createDiv({ cls: "nr-reader-top is-chrome-hidden" });
    const left = top.createDiv({ cls: "nr-reader-top-left" });

    const backBtn = left.createEl("button", {
      cls: "nr-icon-btn",
      attr: { type: "button", title: "返回书架" }
    });
    setIcon(backBtn, "arrow-left");
    backBtn.addEventListener("click", () => {
      void this.cleanupReaderResources().then(() => this.renderShelf());
    });

    if (book.format === "epub") {
      const tocBtn = left.createEl("button", {
        cls: "nr-icon-btn",
        attr: { type: "button", title: "目录" }
      });
      setIcon(tocBtn, "list");
      tocBtn.addEventListener("click", () => {
        this.showToc = !this.showToc;
        this.showAnnotations = false;
        this.syncDrawers();
      });
    }

    left.createSpan({
      cls: "nr-reader-book-title",
      text: this.epubBook?.title || book.title
    });

    const right = top.createDiv({ cls: "nr-reader-top-right" });

    // Zoom / Font size controls
    const smallerBtn = right.createEl("button", {
      cls: "nr-icon-btn",
      attr: { type: "button", title: book.format === "pdf" ? "缩小" : "减小字号" }
    });
    setIcon(smallerBtn, "minus");
    smallerBtn.addEventListener("click", () => void this.adjustScale(-1));

    const largerBtn = right.createEl("button", {
      cls: "nr-icon-btn",
      attr: { type: "button", title: book.format === "pdf" ? "放大" : "增大字号" }
    });
    setIcon(largerBtn, "plus");
    largerBtn.addEventListener("click", () => void this.adjustScale(1));

    const addNoteBtn = right.createEl("button", {
      cls: "nr-icon-btn",
      attr: { type: "button", title: "添加书签 / 批注" }
    });
    setIcon(addNoteBtn, "highlighter");
    addNoteBtn.addEventListener("click", () => this.openAddAnnotation());

    const drawerBtn = right.createEl("button", {
      cls: "nr-icon-btn",
      attr: { type: "button", title: "批注与书签列表" }
    });
    setIcon(drawerBtn, "bookmark");
    drawerBtn.addEventListener("click", () => {
      this.showAnnotations = !this.showAnnotations;
      this.showToc = false;
      this.syncDrawers();
    });

    const exportBtn = right.createEl("button", {
      cls: "nr-icon-btn",
      attr: { type: "button", title: "导出为 Obsidian 读书笔记" }
    });
    setIcon(exportBtn, "file-text");
    exportBtn.addEventListener("click", () => void this.exportReadingNote());

    // Middle stage + drawers
    const body = shell.createDiv({ cls: "nr-reader-body" });
    body.createDiv({ cls: "nr-drawer nr-toc-drawer is-hidden" });
    const stage = body.createDiv({ cls: "nr-reader-stage" });
    body.createDiv({ cls: "nr-drawer nr-notes-drawer is-hidden" });

    // Tap left 30% -> prev page/chapter, right 30% -> next page/chapter, center 40% -> toggle menus
    stage.addEventListener("click", (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("a, button, input, textarea")) return;
      const sel = window.getSelection()?.toString()?.trim();
      if (sel) return;

      if (this.showToc || this.showAnnotations) {
        this.showToc = false;
        this.showAnnotations = false;
        this.syncDrawers();
        return;
      }

      const rect = stage.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

      if (relX < 0.3) {
        if (this.showChrome) this.setChromeVisible(false);
        void this.turnPage(-1);
      } else if (relX > 0.7) {
        if (this.showChrome) this.setChromeVisible(false);
        void this.turnPage(1);
      } else {
        this.setChromeVisible(!this.showChrome);
      }
    });

    // Horizontal swipe gesture for mobile/iPad page turning — block Obsidian's left/right sidebar swipe gestures
    let touchStartX = 0;
    let touchStartY = 0;
    let isHorizontalSwipe = false;

    const blockSidebarTouch = (e: TouchEvent) => {
      e.stopPropagation();
    };
    shell.addEventListener("touchstart", blockSidebarTouch, { passive: true });
    shell.addEventListener("touchmove", blockSidebarTouch, { passive: true });
    shell.addEventListener("touchend", blockSidebarTouch, { passive: true });
    shell.addEventListener("touchcancel", blockSidebarTouch, { passive: true });

    stage.addEventListener(
      "touchstart",
      (e: TouchEvent) => {
        e.stopPropagation();
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0]!.clientX;
        touchStartY = e.touches[0]!.clientY;
        isHorizontalSwipe = false;
      },
      { passive: true }
    );
    stage.addEventListener(
      "touchmove",
      (e: TouchEvent) => {
        e.stopPropagation();
        if (e.touches.length !== 1) return;
        const dx = e.touches[0]!.clientX - touchStartX;
        const dy = e.touches[0]!.clientY - touchStartY;
        if (!isHorizontalSwipe && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          isHorizontalSwipe = true;
        }
        if (isHorizontalSwipe) {
          e.preventDefault();
        }
      },
      { passive: false }
    );
    stage.addEventListener(
      "touchend",
      (e: TouchEvent) => {
        e.stopPropagation();
        if (e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0]!.clientX - touchStartX;
        const dy = e.changedTouches[0]!.clientY - touchStartY;
        if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (this.showChrome) this.setChromeVisible(false);
          void this.turnPage(dx < 0 ? 1 : -1);
        }
        isHorizontalSwipe = false;
      },
      { passive: true }
    );
    stage.addEventListener(
      "touchcancel",
      (e: TouchEvent) => {
        e.stopPropagation();
        isHorizontalSwipe = false;
      },
      { passive: true }
    );

    // Subtle minimal footer bar always visible (chapter + percent, Fanqie / Kindle style)
    const miniFooter = shell.createDiv({ cls: "nr-mini-footer" });
    miniFooter.createSpan({ cls: "nr-mini-footer-left" });
    miniFooter.createSpan({ cls: "nr-mini-footer-right" });

    // Bottom floating pagination bar (toggled with center tap)
    const bottom = shell.createDiv({ cls: "nr-reader-bottom is-chrome-hidden" });
    const prevBtn = bottom.createEl("button", {
      cls: "nr-nav-page-btn",
      attr: { type: "button" },
      text: book.format === "pdf" ? "上一页" : "上一章"
    });
    prevBtn.addEventListener("click", () => void this.stepPage(-1));

    bottom.createSpan({ cls: "nr-page-indicator" });

    const nextBtn = bottom.createEl("button", {
      cls: "nr-nav-page-btn",
      attr: { type: "button" },
      text: book.format === "pdf" ? "下一页" : "下一章"
    });
    nextBtn.addEventListener("click", () => void this.stepPage(1));
  }

  private setChromeVisible(visible: boolean): void {
    this.showChrome = visible;
    const top = this.contentEl.querySelector<HTMLElement>(".nr-reader-top");
    const bottom = this.contentEl.querySelector<HTMLElement>(".nr-reader-bottom");
    top?.toggleClass("is-chrome-hidden", !visible);
    bottom?.toggleClass("is-chrome-hidden", !visible);
  }

  private getHiddenChapterSet(): Set<string> {
    if (!this.activeBook) return new Set();
    return new Set(this.service.getHiddenChapterHrefs(this.activeBook.path));
  }

  private ensureVisibleChapterIndex(preferredIndex: number): number {
    if (!this.epubBook) return 0;
    const hidden = this.getHiddenChapterSet();
    const cur = this.epubBook.chapters[preferredIndex];
    if (cur && !hidden.has(cur.href)) return preferredIndex;
    const forward = this.findAdjacentVisibleChapter(preferredIndex, 1);
    if (forward !== null) return forward;
    const backward = this.findAdjacentVisibleChapter(preferredIndex, -1);
    return backward ?? preferredIndex;
  }

  private findAdjacentVisibleChapter(fromIndex: number, delta: -1 | 1): number | null {
    if (!this.epubBook) return null;
    const hidden = this.getHiddenChapterSet();
    let idx = fromIndex + delta;
    while (idx >= 0 && idx < this.epubBook.chapters.length) {
      const ch = this.epubBook.chapters[idx];
      if (ch && !hidden.has(ch.href)) return idx;
      idx += delta;
    }
    return null;
  }

  /**
   * True horizontal page turning (Fanqie Novel / Apple Books style):
   * - For PDF: turns directly to prev/next page.
   * - For EPUB: turns horizontally across CSS multi-column pages inside the chapter;
   *   at chapter boundaries seamlessly flips to prev/next visible (non-hidden) chapter.
   */
  private async turnPage(delta: -1 | 1): Promise<void> {
    if (!this.activeBook) return;
    if (this.activeBook.format === "pdf") {
      await this.stepPage(delta);
      return;
    }
    if (!this.epubBook) return;

    if (delta > 0) {
      if (this.epubPageIndex < this.epubTotalPages - 1) {
        this.epubPageIndex++;
        this.applyEpubPageTransform(true);
        this.saveEpubProgress();
      } else {
        const nextIdx = this.findAdjacentVisibleChapter(this.epubChapterIndex, 1);
        if (nextIdx !== null) {
          this.epubChapterIndex = nextIdx;
          this.renderCurrentEpubChapter(0);
        } else {
          new Notice("已经是最后一页了");
        }
      }
    } else {
      if (this.epubPageIndex > 0) {
        this.epubPageIndex--;
        this.applyEpubPageTransform(true);
        this.saveEpubProgress();
      } else {
        const prevIdx = this.findAdjacentVisibleChapter(this.epubChapterIndex, -1);
        if (prevIdx !== null) {
          this.epubChapterIndex = prevIdx;
          this.renderCurrentEpubChapter(1);
        } else {
          new Notice("已经是第一页了");
        }
      }
    }
  }

  private async adjustScale(delta: number): Promise<void> {
    if (!this.activeBook) return;
    if (this.activeBook.format === "pdf") {
      this.pdfScale = Math.max(0.6, Math.min(2.6, Number((this.pdfScale + delta * 0.15).toFixed(2))));
      await this.service.updateSettings({ pdfScale: this.pdfScale });
      await this.renderCurrentPdfPage();
    } else {
      const next = Math.max(13, Math.min(28, this.service.settings.epubFontSize + delta * 1));
      await this.service.updateSettings({ epubFontSize: next });
      const ratio = this.epubTotalPages > 1 ? this.epubPageIndex / (this.epubTotalPages - 1) : 0;
      const content = this.contentEl.querySelector<HTMLElement>(".nr-epub-article");
      if (content) {
        content.style.fontSize = `${next}px`;
        this.layoutEpubColumns(ratio);
      }
    }
  }

  private async stepPage(delta: number): Promise<void> {
    if (!this.activeBook) return;
    if (this.activeBook.format === "pdf" && this.pdfDoc) {
      const next = Math.max(1, Math.min(this.pdfDoc.numPages, this.pdfPage + delta));
      if (next === this.pdfPage) return;
      this.pdfPage = next;
      await this.renderCurrentPdfPage();
    } else if (this.activeBook.format === "epub" && this.epubBook) {
      const next = this.findAdjacentVisibleChapter(this.epubChapterIndex, delta > 0 ? 1 : -1);
      if (next === null) return;
      this.epubChapterIndex = next;
      this.renderCurrentEpubChapter(0);
    }
  }

  private async renderCurrentPdfPage(shouldSave = true): Promise<void> {
    if (!this.pdfDoc || !this.activeBook) return;
    const token = ++this.pdfRenderToken;
    const stage = this.contentEl.querySelector<HTMLDivElement>(".nr-reader-stage");
    const indicator = this.contentEl.querySelector<HTMLSpanElement>(".nr-page-indicator");
    if (!stage) return;

    if (indicator) {
      const pct = Math.round((this.pdfPage / this.pdfDoc.numPages) * 100);
      indicator.setText(`第 ${this.pdfPage} / ${this.pdfDoc.numPages} 页 (${pct}%)`);
      this.updateMiniFooter(this.activeBook.title, `${this.pdfPage}/${this.pdfDoc.numPages} · ${pct}%`);
    }

    const page = await this.pdfDoc.getPage(this.pdfPage);
    if (token !== this.pdfRenderToken) return;

    const baseViewport = page.getViewport({ scale: 1 });
    const containerWidth = Math.max(280, stage.clientWidth - (Platform.isMobile ? 16 : 48));
    const fitScale = containerWidth / baseViewport.width;
    const effectiveScale = Platform.isMobile ? fitScale * (this.pdfScale / 1.25) : this.pdfScale;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const viewport = page.getViewport({ scale: effectiveScale * dpr });

    stage.empty();
    stage.scrollTop = 0;
    const wrap = stage.createDiv({ cls: "nr-pdf-page-wrap" });
    const canvas = wrap.createEl("canvas", { cls: "nr-pdf-canvas" });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    await page.render({ canvasContext: ctx, viewport }).promise;
    if (token !== this.pdfRenderToken) return;

    if (shouldSave) {
      void this.service
        .saveProgress({
          bookPath: this.activeBook.path,
          title: this.activeBook.title,
          format: "pdf",
          locationIndex: this.pdfPage,
          totalUnits: this.pdfDoc.numPages
        })
        .then((saved) => {
          this.lastSyncedProgressAt = Math.max(this.lastSyncedProgressAt, saved.updatedAt);
        });
    }
  }

  private renderCurrentEpubChapter(initialRatio: number, shouldSave = true): void {
    if (!this.epubBook || !this.activeBook) return;
    const chapter = this.epubBook.chapters[this.epubChapterIndex];
    if (!chapter) return;

    this.epubResizeObserver?.disconnect();
    this.epubResizeObserver = null;

    const stage = this.contentEl.querySelector<HTMLDivElement>(".nr-reader-stage");
    if (!stage) return;

    stage.empty();
    stage.addClass("is-epub-paginated");

    if (chapter.css) {
      const styleEl = stage.createEl("style");
      styleEl.textContent = chapter.css;
    }

    const viewport = stage.createDiv({ cls: "nr-epub-viewport" });
    const article = viewport.createDiv({ cls: "nr-epub-article" });
    article.style.fontSize = `${this.service.settings.epubFontSize}px`;
    article.style.lineHeight = String(this.service.settings.epubLineHeight);

    const parsedDom = new DOMParser().parseFromString(chapter.html, "text/html");
    const chapterDir = chapter.href.includes("/") ? chapter.href.slice(0, chapter.href.lastIndexOf("/")) : "";

    // Collect hidden footnote contents (EPUB3 <aside epub:type="footnote"> & Duokan footnotes)
    const footnotes = new Map<string, string>();
    parsedDom.body
      .querySelectorAll('aside[epub\\:type="footnote"], aside[type="footnote"], [class*="footnote-content"], [class*="duokan-footnote-item"]')
      .forEach((node) => {
        const id = node.getAttribute("id");
        const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
        if (id && text) footnotes.set(id, text);
        node.querySelectorAll("[id]").forEach((child) => {
          const cid = child.getAttribute("id");
          const ctext = (child.textContent ?? "").replace(/\s+/g, " ").trim();
          if (cid && ctext && !footnotes.has(cid)) footnotes.set(cid, ctext);
        });
        node.classList.add("nr-epub-footnote-hidden");
      });

    // Revoke previous chapter's image Blob URLs to keep mobile RAM low on illustrated books
    for (const url of this.epubBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.epubBlobUrls = [];

    // Resolve embedded EPUB images lazily (only decompress images referenced by THIS chapter)
    const imgElements = Array.from(parsedDom.body.querySelectorAll("img, image"));
    const neededImagePaths = new Set<string>();
    for (const el of imgElements) {
      const rawSrc = el.getAttribute("src") || el.getAttribute("xlink:href") || el.getAttribute("href");
      if (rawSrc && !rawSrc.startsWith("http") && !rawSrc.startsWith("data:")) {
        neededImagePaths.add(resolveRelativePath(chapterDir, rawSrc));
      }
    }
    const chapterImages = this.epubBook.extractResources(neededImagePaths);

    imgElements.forEach((el) => {
      const rawSrc = el.getAttribute("src") || el.getAttribute("xlink:href") || el.getAttribute("href");
      if (rawSrc && !rawSrc.startsWith("http") && !rawSrc.startsWith("data:")) {
        const zipPath = resolveRelativePath(chapterDir, rawSrc);
        const bytes = chapterImages[zipPath];
        if (bytes) {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const url = URL.createObjectURL(new Blob([copy], { type: guessResourceMime(zipPath) }));
          this.epubBlobUrls.push(url);
          if (el.tagName.toLowerCase() === "img") el.setAttribute("src", url);
          else el.setAttribute("href", url);
        }
      }

      if (el.tagName.toLowerCase() === "img") {
        const cls = (el.getAttribute("class") || "").toLowerCase();
        const alt = (el.getAttribute("alt") || "").toLowerCase();
        const inLink = Boolean(el.closest("a"));
        const parentText = (el.parentElement?.textContent || "").trim();
        const isFootnoteOrInline =
          inLink ||
          /footnote|note|icon|inline|duokan-footnote/.test(cls) ||
          alt === "note" ||
          (el.parentElement?.tagName.toLowerCase() === "p" && parentText.length > 0);
        if (isFootnoteOrInline) el.classList.add("nr-epub-inline-img");
        else el.classList.add("nr-epub-block-img");
      }
    });

    while (parsedDom.body.firstChild) {
      article.appendChild(document.adoptNode(parsedDom.body.firstChild));
    }

    // Intercept footnote clicks and display a clean floating popover
    article.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || "";
      if (!href.startsWith("#")) return;
      const targetId = href.slice(1);
      const noteText = footnotes.get(targetId);
      if (!noteText) return;
      a.classList.add("nr-epub-noteref");
      a.addEventListener("click", (e) => {
        e.preventDefault();
        new Notice(noteText, 8000);
      });
    });

    // Re-paginate once images load or viewport resizes
    article.querySelectorAll("img.nr-epub-block-img").forEach((img) => {
      img.addEventListener("load", () => {
        const ratio = this.epubTotalPages > 1 ? this.epubPageIndex / (this.epubTotalPages - 1) : initialRatio;
        this.layoutEpubColumns(ratio);
      }, { once: true });
    });

    window.requestAnimationFrame(() => {
      this.layoutEpubColumns(initialRatio);
      if (shouldSave) {
        this.saveEpubProgress();
      }
    });

    if (typeof ResizeObserver !== "undefined") {
      this.epubResizeObserver = new ResizeObserver(() => {
        const ratio = this.epubTotalPages > 1 ? this.epubPageIndex / (this.epubTotalPages - 1) : 0;
        this.layoutEpubColumns(ratio);
      });
      this.epubResizeObserver.observe(viewport);
    }
  }

  private layoutEpubColumns(targetRatio: number): void {
    const viewport = this.contentEl.querySelector<HTMLDivElement>(".nr-epub-viewport");
    const article = this.contentEl.querySelector<HTMLDivElement>(".nr-epub-article");
    if (!viewport || !article) return;

    const gap = 36;
    const width = Math.max(240, Math.floor(viewport.clientWidth));
    const height = Math.max(200, Math.floor(viewport.clientHeight));

    article.style.transition = "none";
    article.style.height = `${height}px`;
    article.style.columnWidth = `${width}px`;
    article.style.columnGap = `${gap}px`;
    article.style.width = `${width}px`;

    // Force layout calculation so scrollWidth reflects true multi-column page count
    const totalScrollW = article.scrollWidth;
    this.epubPageStride = width + gap;
    this.epubTotalPages = Math.max(1, Math.round((totalScrollW + gap) / this.epubPageStride));
    const clampedRatio = Math.max(0, Math.min(1, targetRatio));
    this.epubPageIndex = Math.min(
      this.epubTotalPages - 1,
      Math.max(0, Math.round(clampedRatio * (this.epubTotalPages - 1)))
    );

    this.applyEpubPageTransform(false);
    this.updateEpubIndicators();
  }

  private applyEpubPageTransform(animate: boolean): void {
    const article = this.contentEl.querySelector<HTMLDivElement>(".nr-epub-article");
    if (!article) return;
    article.style.transition = animate ? "transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)" : "none";
    article.style.transform = `translateX(-${this.epubPageIndex * this.epubPageStride}px)`;
    this.updateEpubIndicators();
  }

  private updateEpubIndicators(): void {
    if (!this.epubBook) return;
    const chapter = this.epubBook.chapters[this.epubChapterIndex];
    if (!chapter) return;
    const ratio = this.epubTotalPages > 1 ? this.epubPageIndex / (this.epubTotalPages - 1) : 1;
    const pct = Math.min(
      100,
      Math.max(1, Math.round(((this.epubChapterIndex + Math.max(ratio, 0.05)) / this.epubBook.chapters.length) * 100))
    );
    const indicator = this.contentEl.querySelector<HTMLSpanElement>(".nr-page-indicator");
    if (indicator) {
      indicator.setText(`${chapter.title} · 第 ${this.epubPageIndex + 1}/${this.epubTotalPages} 页 (${pct}%)`);
    }
    this.updateMiniFooter(chapter.title, `${this.epubPageIndex + 1}/${this.epubTotalPages} · ${pct}%`);
  }

  private saveEpubProgress(): void {
    if (!this.activeBook || !this.epubBook) return;
    const ratio = this.epubTotalPages > 1 ? this.epubPageIndex / (this.epubTotalPages - 1) : 0;
    void this.service
      .saveProgress({
        bookPath: this.activeBook.path,
        title: this.epubBook.title || this.activeBook.title,
        format: "epub",
        locationIndex: this.epubChapterIndex,
        totalUnits: this.epubBook.chapters.length,
        scrollRatio: ratio
      })
      .then((saved) => {
        this.lastSyncedProgressAt = Math.max(this.lastSyncedProgressAt, saved.updatedAt);
      });
  }

  /**
   * Live cross-device follow: when another device turns pages in the same open book,
   * automatically jump/flip to the exact page or chapter position without echoing back.
   */
  private applyRemoteProgressIfNeeded(): void {
    if (this.mode !== "reader" || !this.activeBook) return;
    const remote = this.service.getProgress(this.activeBook.path);
    if (!remote || remote.updatedAt <= this.lastSyncedProgressAt) return;
    this.lastSyncedProgressAt = remote.updatedAt;

    if (this.activeBook.format === "pdf" && this.pdfDoc) {
      const targetPage = Math.max(1, Math.min(remote.locationIndex || 1, this.pdfDoc.numPages));
      if (targetPage !== this.pdfPage) {
        this.pdfPage = targetPage;
        void this.renderCurrentPdfPage(false);
      }
      return;
    }

    if (this.activeBook.format === "epub" && this.epubBook) {
      const targetChapter = Math.max(0, Math.min(remote.locationIndex ?? 0, this.epubBook.chapters.length - 1));
      const targetRatio = Math.max(0, Math.min(1, remote.scrollRatio ?? 0));
      if (targetChapter !== this.epubChapterIndex) {
        this.epubChapterIndex = targetChapter;
        this.renderCurrentEpubChapter(targetRatio, false);
      } else {
        const targetPage = Math.min(
          this.epubTotalPages - 1,
          Math.max(0, Math.round(targetRatio * Math.max(0, this.epubTotalPages - 1)))
        );
        if (targetPage !== this.epubPageIndex) {
          this.epubPageIndex = targetPage;
          this.applyEpubPageTransform(true);
        }
      }
    }
  }

  // =========================================================
  // TOC, ANNOTATIONS & MARKDOWN EXPORT
  // =========================================================

  private updateMiniFooter(leftText: string, rightText: string): void {
    const left = this.contentEl.querySelector<HTMLElement>(".nr-mini-footer-left");
    const right = this.contentEl.querySelector<HTMLElement>(".nr-mini-footer-right");
    if (left) left.setText(leftText);
    if (right) right.setText(rightText);
  }

  private syncDrawers(): void {
    const tocEl = this.contentEl.querySelector<HTMLDivElement>(".nr-toc-drawer");
    const notesEl = this.contentEl.querySelector<HTMLDivElement>(".nr-notes-drawer");
    if (tocEl) {
      tocEl.toggleClass("is-hidden", !this.showToc);
      if (this.showToc) this.renderTocDrawer();
    }
    if (notesEl) {
      notesEl.toggleClass("is-hidden", !this.showAnnotations);
      if (this.showAnnotations) this.renderAnnotationsDrawer();
    }
  }

  private renderTocDrawer(): void {
    const tocEl = this.contentEl.querySelector<HTMLDivElement>(".nr-toc-drawer");
    if (!tocEl || !this.epubBook || !this.activeBook) return;
    tocEl.empty();

    const hiddenSet = new Set(this.service.getHiddenChapterHrefs(this.activeBook.path));
    const visibleChapters = this.epubBook.chapters.filter((ch) => !hiddenSet.has(ch.href));
    const chaptersToShow = this.manageToc ? this.epubBook.chapters : visibleChapters;

    const head = tocEl.createDiv({ cls: "nr-drawer-head" });
    head.createDiv({
      cls: "nr-drawer-title",
      text: this.manageToc
        ? `管理目录 (${visibleChapters.length}/${this.epubBook.chapters.length})`
        : `目录 (${visibleChapters.length})`
    });

    const toggleManageBtn = head.createEl("button", {
      cls: "nr-mini-btn",
      attr: { type: "button" },
      text: this.manageToc ? "完成" : "管理"
    });
    toggleManageBtn.addEventListener("click", () => {
      this.manageToc = !this.manageToc;
      this.renderTocDrawer();
    });

    const list = tocEl.createDiv({ cls: "nr-drawer-list" });
    if (chaptersToShow.length === 0) {
      list.createDiv({ cls: "nr-drawer-empty", text: "目录章节已全部隐藏，点击右上角「管理」可恢复显示" });
      return;
    }

    for (const ch of chaptersToShow) {
      const isHidden = hiddenSet.has(ch.href);
      const row = list.createDiv({
        cls: `nr-toc-row${ch.index === this.epubChapterIndex ? " is-active" : ""}${isHidden ? " is-hidden-ch" : ""}`
      });

      const btn = row.createEl("button", {
        cls: "nr-toc-item",
        attr: { type: "button" },
        text: ch.title
      });
      btn.addEventListener("click", () => {
        this.epubChapterIndex = ch.index;
        this.showToc = false;
        this.manageToc = false;
        this.syncDrawers();
        this.renderCurrentEpubChapter(0);
      });

      if (this.manageToc) {
        const hideBtn = row.createEl("button", {
          cls: `nr-toc-toggle${isHidden ? " is-restore" : ""}`,
          attr: { type: "button" },
          text: isHidden ? "显示" : "隐藏"
        });
        hideBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          void this.service.toggleChapterHidden(this.activeBook!.path, ch.href);
        });
      }
    }
  }

  private renderAnnotationsDrawer(): void {
    const notesEl = this.contentEl.querySelector<HTMLDivElement>(".nr-notes-drawer");
    if (!notesEl || !this.activeBook) return;
    notesEl.empty();

    const items = this.service.listAnnotations(this.activeBook.path);
    const head = notesEl.createDiv({ cls: "nr-drawer-head" });
    head.createDiv({ cls: "nr-drawer-title", text: `书签与批注 (${items.length})` });
    const exportBtn = head.createEl("button", {
      cls: "nr-mini-btn",
      attr: { type: "button" },
      text: "导出笔记"
    });
    exportBtn.addEventListener("click", () => void this.exportReadingNote());

    const list = notesEl.createDiv({ cls: "nr-drawer-list" });
    if (items.length === 0) {
      list.createDiv({ cls: "nr-drawer-empty", text: "选中文字或点击上方高亮图标即可添加批注" });
      return;
    }

    for (const item of items) {
      const card = list.createDiv({ cls: `nr-note-card is-${item.color}` });
      const top = card.createDiv({ cls: "nr-note-card-top" });
      const locBtn = top.createEl("button", {
        cls: "nr-note-loc",
        attr: { type: "button" },
        text: item.locatorLabel
      });
      locBtn.addEventListener("click", () => {
        if (this.activeBook?.format === "pdf") {
          this.pdfPage = Math.max(1, item.locationIndex);
          void this.renderCurrentPdfPage();
        } else if (this.activeBook?.format === "epub") {
          this.epubChapterIndex = Math.max(0, item.locationIndex);
          this.renderCurrentEpubChapter(0);
        }
        if (Platform.isMobile) {
          this.showAnnotations = false;
          this.syncDrawers();
        }
      });

      const del = top.createEl("button", {
        cls: "nr-note-del",
        attr: { type: "button" },
        text: "删除"
      });
      del.addEventListener("click", () => void this.service.deleteAnnotation(item.id));

      if (item.quote) {
        card.createDiv({ cls: "nr-note-quote", text: item.quote });
      }
      if (item.comment) {
        card.createDiv({ cls: "nr-note-comment", text: item.comment });
      }
    }
  }

  private openAddAnnotation(): void {
    if (!this.activeBook) return;
    const selectedText = window.getSelection()?.toString()?.trim() ?? "";
    const locatorLabel =
      this.activeBook.format === "pdf"
        ? `第 ${this.pdfPage} 页`
        : this.epubBook?.chapters[this.epubChapterIndex]?.title ?? `第 ${this.epubChapterIndex + 1} 章`;
    const locationIndex = this.activeBook.format === "pdf" ? this.pdfPage : this.epubChapterIndex;

    new AnnotationModal(this.app, this.service, {
      bookPath: this.activeBook.path,
      locatorLabel,
      locationIndex,
      initialQuote: selectedText,
      onSaved: () => {
        if (this.showAnnotations) this.renderAnnotationsDrawer();
      }
    }).open();
  }

  private async exportReadingNote(): Promise<void> {
    if (!this.activeBook) return;
    const title = this.epubBook?.title || this.activeBook.title;
    const safeTitle = title.replace(/[\\/:*?"<>|]/g, "-");
    const dir = this.service.settings.notesFolder.replace(/^\/+|\/+$/g, "") || "Nexus/Reader/Notes";
    const parts = dir.split("/");
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!(await this.app.vault.adapter.exists(cur))) {
        await this.app.vault.adapter.mkdir(cur);
      }
    }

    const notePath = `${dir}/${safeTitle}.md`;
    const md = buildReadingNoteMarkdown(
      title,
      this.activeBook.path,
      this.activeBook.format,
      this.service.getProgress(this.activeBook.path),
      this.service.listAnnotations(this.activeBook.path)
    );
    await this.app.vault.adapter.write(notePath, md);
    new Notice(`已导出读书笔记：${notePath}`);
    await this.app.workspace.openLinkText(notePath, "", true);
  }
}
