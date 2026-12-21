import { type App, type TAbstractFile, TFolder } from "obsidian";
import type { SortService } from "../core/sort-service";
import { baseNameOf, normalizeFolderPath, parentPathOf } from "../models/sort";

interface FileExplorerItemLike {
  file?: TAbstractFile;
}

interface FileExplorerViewLike {
  containerEl?: HTMLElement;
  requestSort?: () => void;
  sort?: () => void;
  getSortedFolderItems?: (folder: TFolder) => FileExplorerItemLike[];
}

type DropPosition = "before" | "after";

export class FileExplorerController {
  private patchedProto: FileExplorerViewLike | null = null;
  private origGetSortedFolderItems: ((this: FileExplorerViewLike, folder: TFolder) => FileExplorerItemLike[]) | null =
    null;

  private attachedContainers = new Map<HTMLElement, () => void>();
  private observer: MutationObserver | null = null;
  private applyingDom = false;
  private domRefreshTimer: number | null = null;

  // Active drag state
  private draggedPath: string | null = null;
  private dropTargetEl: HTMLElement | null = null;
  private dropTargetPath: string | null = null;
  private dropPosition: DropPosition | null = null;

  constructor(
    private readonly app: App,
    private readonly service: SortService
  ) {}

  start(): void {
    this.attachToExplorers();
    this.refreshSort();
  }

  destroy(): void {
    this.clearDropIndicator();
    if (this.domRefreshTimer !== null) {
      window.clearTimeout(this.domRefreshTimer);
      this.domRefreshTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;

    for (const cleanup of this.attachedContainers.values()) {
      cleanup();
    }
    this.attachedContainers.clear();

    if (this.patchedProto && this.origGetSortedFolderItems) {
      this.patchedProto.getSortedFolderItems = this.origGetSortedFolderItems;
    }
    this.patchedProto = null;
    this.origGetSortedFolderItems = null;
  }

  attachToExplorers(): void {
    const leaves = this.app.workspace.getLeavesOfType("file-explorer");
    for (const leaf of leaves) {
      const view = leaf.view as unknown as FileExplorerViewLike;
      if (!view) continue;

      // 1. Patch getSortedFolderItems on the prototype once for native Obsidian sorting
      const proto = Object.getPrototypeOf(view) as FileExplorerViewLike | null;
      if (proto && typeof proto.getSortedFolderItems === "function" && this.patchedProto !== proto) {
        this.origGetSortedFolderItems = proto.getSortedFolderItems;
        this.patchedProto = proto;
        const origFn = this.origGetSortedFolderItems;
        const service = this.service;

        proto.getSortedFolderItems = function (this: FileExplorerViewLike, folder: TFolder): FileExplorerItemLike[] {
          const base = origFn.call(this, folder);
          if (!Array.isArray(base) || base.length <= 1) return base;
          const folderPath = normalizeFolderPath(folder?.path ?? "");
          return service.sortChildren(folderPath, base, (item) => item?.file?.name ?? "");
        };
      }

      // 2. Bind drag-and-drop listeners on the File Explorer container
      const rootEl = view.containerEl?.querySelector<HTMLElement>(".nav-files-container") ?? view.containerEl;
      if (rootEl && !this.attachedContainers.has(rootEl)) {
        const cleanup = this.bindDragHandlers(rootEl);
        this.attachedContainers.set(rootEl, cleanup);
        this.ensureObserver(rootEl);
      }
    }
  }

  refreshSort(): void {
    this.attachToExplorers();
    const leaves = this.app.workspace.getLeavesOfType("file-explorer");
    for (const leaf of leaves) {
      const view = leaf.view as unknown as FileExplorerViewLike;
      try {
        if (typeof view?.requestSort === "function") {
          view.requestSort();
        } else if (typeof view?.sort === "function") {
          view.sort();
        }
      } catch {
        // fallback to DOM sort below
      }
    }
    this.scheduleDomApply();
  }

  /**
   * Reads the currently displayed direct sibling names for a folder from the File Explorer DOM
   * (falling back to vault children if the folder is not currently rendered).
   */
  getVisibleSiblingNames(folderPath: string): string[] {
    const norm = normalizeFolderPath(folderPath);

    for (const rootEl of this.attachedContainers.keys()) {
      const container = this.findChildrenContainer(rootEl, norm);
      if (container) {
        const names: string[] = [];
        for (const child of Array.from(container.children)) {
          if (!(child instanceof HTMLElement)) continue;
          const titleEl = child.querySelector<HTMLElement>(":scope > .nav-folder-title, :scope > .nav-file-title");
          const p = titleEl?.getAttribute("data-path");
          if (p) names.push(baseNameOf(p));
        }
        if (names.length > 0) return names;
      }
    }

    // Fallback: vault folder children sorted by current saved order
    const folder = norm ? this.app.vault.getAbstractFileByPath(norm) : this.app.vault.getRoot();
    if (folder instanceof TFolder) {
      const raw = folder.children.map((c) => c.name);
      return this.service.sortChildren(norm, raw, (n) => n);
    }
    return [];
  }

  private findChildrenContainer(rootEl: HTMLElement, normFolderPath: string): HTMLElement | null {
    if (!normFolderPath) {
      // Root children container
      const rootFolder = rootEl.querySelector<HTMLElement>(".nav-folder.mod-root > .nav-folder-children");
      if (rootFolder) return rootFolder;
      return rootEl.querySelector<HTMLElement>(":scope > div > .nav-folder-children");
    }
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(normFolderPath)
      : normFolderPath.replace(/"/g, '\\"');
    const titleEl = rootEl.querySelector<HTMLElement>(`.nav-folder-title[data-path="${escaped}"]`);
    return titleEl?.parentElement?.querySelector<HTMLElement>(":scope > .nav-folder-children") ?? null;
  }

  private ensureObserver(rootEl: HTMLElement): void {
    if (this.observer) return;
    this.observer = new MutationObserver(() => {
      if (this.applyingDom) return;
      this.scheduleDomApply();
    });
    this.observer.observe(rootEl, { childList: true, subtree: true });
  }

  private scheduleDomApply(): void {
    if (this.domRefreshTimer !== null) return;
    this.domRefreshTimer = window.setTimeout(() => {
      this.domRefreshTimer = null;
      this.applyDomOrder();
    }, 30);
  }

  private applyDomOrder(): void {
    if (!this.service.settings.enabled || this.applyingDom) return;
    this.applyingDom = true;
    try {
      for (const rootEl of this.attachedContainers.keys()) {
        const containers = rootEl.querySelectorAll<HTMLElement>(".nav-folder-children");
        containers.forEach((container) => {
          const parentFolder = container.parentElement;
          let folderPath = "";
          if (parentFolder && !parentFolder.classList.contains("mod-root")) {
            const titleEl = parentFolder.querySelector<HTMLElement>(":scope > .nav-folder-title[data-path]");
            folderPath = normalizeFolderPath(titleEl?.getAttribute("data-path") ?? "");
          }
          const savedOrder = this.service.getFolderOrder(folderPath);
          if (!savedOrder || savedOrder.length === 0) return;

          const items: Array<{ el: HTMLElement; name: string }> = [];
          for (const child of Array.from(container.children)) {
            if (!(child instanceof HTMLElement)) continue;
            const t = child.querySelector<HTMLElement>(":scope > .nav-folder-title, :scope > .nav-file-title");
            const p = t?.getAttribute("data-path");
            if (p) items.push({ el: child, name: baseNameOf(p) });
          }
          if (items.length <= 1) return;

          const sorted = this.service.sortChildren(folderPath, items, (x) => x.name);
          let needsMove = false;
          for (let i = 0; i < sorted.length; i++) {
            if (sorted[i]!.el !== items[i]!.el) {
              needsMove = true;
              break;
            }
          }
          if (!needsMove) return;

          for (const item of sorted) {
            container.appendChild(item.el);
          }
        });
      }
    } finally {
      this.applyingDom = false;
    }
  }

  private resolveDraggedPath(): string | null {
    if (this.draggedPath) return this.draggedPath;
    const dm = (this.app as unknown as { dragManager?: { draggable?: { file?: TAbstractFile } } }).dragManager;
    const p = dm?.draggable?.file?.path;
    return typeof p === "string" ? normalizeFolderPath(p) : null;
  }

  private clearDropIndicator(): void {
    if (this.dropTargetEl) {
      this.dropTargetEl.removeClass("ns-drop-before", "ns-drop-after");
    }
    this.dropTargetEl = null;
    this.dropTargetPath = null;
    this.dropPosition = null;
  }

  private bindDragHandlers(rootEl: HTMLElement): () => void {
    const onDragStart = (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      const titleEl = target?.closest<HTMLElement>(".nav-file-title[data-path], .nav-folder-title[data-path]");
      const p = titleEl?.getAttribute("data-path");
      this.draggedPath = p ? normalizeFolderPath(p) : null;
    };

    const onDragOver = (e: DragEvent) => {
      if (!this.service.settings.enabled) return;
      const dragged = this.resolveDraggedPath();
      if (!dragged) return;

      const target = e.target as HTMLElement | null;
      const titleEl = target?.closest<HTMLElement>(".nav-file-title[data-path], .nav-folder-title[data-path]");
      if (!titleEl) {
        this.clearDropIndicator();
        return;
      }

      const targetPath = normalizeFolderPath(titleEl.getAttribute("data-path") ?? "");
      if (!targetPath || targetPath === dragged) {
        this.clearDropIndicator();
        return;
      }

      // Only reorder siblings inside the same parent folder;
      // cross-folder drags fall through untouched to Obsidian's native move!
      if (parentPathOf(dragged) !== parentPathOf(targetPath)) {
        this.clearDropIndicator();
        return;
      }

      const rect = titleEl.getBoundingClientRect();
      const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
      const isFolder = titleEl.classList.contains("nav-folder-title");

      let pos: DropPosition | null = null;
      if (isFolder) {
        // Top 28% -> before, Bottom 28% -> after, Middle 44% -> native drop INTO folder
        if (relY < 0.28) pos = "before";
        else if (relY > 0.72) pos = "after";
      } else {
        pos = relY < 0.5 ? "before" : "after";
      }

      if (!pos) {
        this.clearDropIndicator();
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "move";
      }

      if (this.dropTargetEl !== titleEl || this.dropPosition !== pos) {
        this.clearDropIndicator();
        this.dropTargetEl = titleEl;
        this.dropTargetPath = targetPath;
        this.dropPosition = pos;
        titleEl.addClass(pos === "before" ? "ns-drop-before" : "ns-drop-after");
      }
    };

    const onDrop = (e: DragEvent) => {
      if (!this.service.settings.enabled) return;
      const dragged = this.resolveDraggedPath();
      const targetPath = this.dropTargetPath;
      const position = this.dropPosition;

      if (!dragged || !targetPath || !position || dragged === targetPath) {
        this.clearDropIndicator();
        this.draggedPath = null;
        return;
      }

      const parentPath = parentPathOf(dragged);
      if (parentPath !== parentPathOf(targetPath)) {
        this.clearDropIndicator();
        this.draggedPath = null;
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const visibleNames = this.getVisibleSiblingNames(parentPath);
      const draggedName = baseNameOf(dragged);
      const targetName = baseNameOf(targetPath);

      this.clearDropIndicator();
      this.draggedPath = null;

      void this.service.moveItem(parentPath, visibleNames, draggedName, targetName, position).then(() => {
        this.refreshSort();
      });
    };

    const onDragEnd = () => {
      this.clearDropIndicator();
      this.draggedPath = null;
    };

    const onDragLeave = (e: DragEvent) => {
      const related = e.relatedTarget as Node | null;
      if (!related || !rootEl.contains(related)) {
        this.clearDropIndicator();
      }
    };

    rootEl.addEventListener("dragstart", onDragStart, true);
    rootEl.addEventListener("dragover", onDragOver, true);
    rootEl.addEventListener("drop", onDrop, true);
    rootEl.addEventListener("dragend", onDragEnd, true);
    rootEl.addEventListener("dragleave", onDragLeave, true);

    return () => {
      rootEl.removeEventListener("dragstart", onDragStart, true);
      rootEl.removeEventListener("dragover", onDragOver, true);
      rootEl.removeEventListener("drop", onDrop, true);
      rootEl.removeEventListener("dragend", onDragEnd, true);
      rootEl.removeEventListener("dragleave", onDragLeave, true);
    };
  }
}
