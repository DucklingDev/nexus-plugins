import { extractEpubCover } from "./core/epub-parser";
import {
  type BookCategory,
  type BookMeta,
  type BookProgress,
  bookIdFromPath,
  bookTitleFromPath,
  categoryStorageKey,
  createUuid,
  detectBookFormat,
  formatFileSize,
  isBookCategory,
  isBookMeta,
  isBookProgress,
  metaStorageKey,
  nextTimestamp
} from "./models/reader";

type Entry = { value: unknown; version: number };
type VaultFile = { fileId: string; path: string; size: number; mtime: number };

declare const NexusConsole: {
  context(): Promise<{ vault: string; theme: string }>;
  list(): Promise<Record<string, Entry>>;
  set(key: string, value: unknown, version: number): Promise<Entry>;
  listFiles?: () => Promise<VaultFile[]>;
  readFileDataUrl?: (path: string) => Promise<string>;
  uploadFile?: (path: string, data: ArrayBuffer) => Promise<unknown>;
  previewFile?: (path: string) => Promise<unknown>;
  deleteFile?: (path: string) => Promise<unknown>;
  onChange(fn: () => void): void;
};

const BOOKS_DIR = "Nexus/Reader/Books";
const COVERS_DIR = "Nexus/Reader/Covers";

const el = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const vaultEl = el("#vault");
const errorEl = el("#error");
const toastEl = el("#toast");

const uploadForm = el<HTMLFormElement>("#upload-form");
const bookFilesInput = el<HTMLInputElement>("#book-files");
const fileLabelEl = el("#file-label");
const uploadCatSelect = el<HTMLSelectElement>("#upload-category");
const uploadBtn = el<HTMLButtonElement>("#upload-btn");

const catForm = el<HTMLFormElement>("#cat-form");
const catInput = el<HTMLInputElement>("#cat-input");
const catCountEl = el("#cat-count");
const catListEl = el("#cat-list");

const searchEl = el<HTMLInputElement>("#search");
const bookCountEl = el("#book-count");
const filterPillsEl = el("#filter-pills");
const bookListEl = el("#book-list");

const editBackdrop = el("#edit-backdrop");
const editForm = el<HTMLFormElement>("#edit-form");
const editTitle = el<HTMLInputElement>("#edit-title");
const editCategory = el<HTMLSelectElement>("#edit-category");
const editPathEl = el("#edit-path");
const editCoverPreview = el("#edit-cover-preview");
const editCoverFile = el<HTMLInputElement>("#edit-cover-file");
const editCoverBtnText = el("#edit-cover-btn-text");
const editCoverExtract = el<HTMLButtonElement>("#edit-cover-extract");
const editCoverClear = el<HTMLButtonElement>("#edit-cover-clear");
const editSaveBtn = el<HTMLButtonElement>("#edit-save");

let entries: Record<string, Entry> = {};
let vaultFiles: VaultFile[] = [];
let activeCategory = "all";
let searchQuery = "";
let confirmDeletePath = "";
let toastTimer = 0;

let editingBookPath = "";
let editingCoverPath = "";
const coverDataUrlCache = new Map<string, string>();

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 3500);
}

function getCategories(): BookCategory[] {
  const out: BookCategory[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.startsWith("cat-") && isBookCategory(e.value) && e.value.deletedAt === null) {
      out.push(e.value);
    }
  }
  return out.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt);
}

function getMeta(bookId: string): BookMeta | null {
  const e = entries[metaStorageKey(bookId)];
  return e && isBookMeta(e.value) ? e.value : null;
}

function getProgress(bookId: string): BookProgress | null {
  const e = entries[progressStorageKeyFor(bookId)];
  return e && isBookProgress(e.value) ? e.value : null;
}

function progressStorageKeyFor(bookId: string): string {
  return `prog-${bookId}`;
}

async function loadCoverDataUrl(path: string, target: HTMLElement): Promise<void> {
  if (!path || !NexusConsole.readFileDataUrl) return;
  const cached = coverDataUrlCache.get(path);
  if (cached) {
    const img = document.createElement("img");
    img.src = cached;
    img.alt = "";
    target.replaceChildren(img);
    return;
  }
  try {
    const dataUrl = await NexusConsole.readFileDataUrl(path);
    if (!dataUrl) return;
    coverDataUrlCache.set(path, dataUrl);
    const img = document.createElement("img");
    img.src = dataUrl;
    img.alt = "";
    target.replaceChildren(img);
  } catch {
    // ignore missing cover
  }
}

function render(): void {
  const categories = getCategories();
  const catById = new Map(categories.map((c) => [c.id, c]));

  // Sync upload category dropdown
  const prevUploadCat = uploadCatSelect.value;
  uploadCatSelect.replaceChildren(
    new Option("不指定分类", ""),
    ...categories.map((c) => new Option(c.name, c.id))
  );
  if (catById.has(prevUploadCat)) uploadCatSelect.value = prevUploadCat;

  // Render category chips
  catCountEl.textContent = `${categories.length} 个分类`;
  catListEl.replaceChildren();
  if (categories.length === 0) {
    const p = document.createElement("p");
    p.textContent = "暂无自定义分类，添加后将同步到客户端书架顶部。";
    catListEl.append(p);
  } else {
    for (const c of categories) {
      const chip = document.createElement("span");
      chip.className = "cat-chip";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = c.name;
      const del = document.createElement("button");
      del.type = "button";
      del.title = "删除分类";
      del.textContent = "×";
      del.onclick = async () => {
        const key = categoryStorageKey(c.id);
        const ver = entries[key]?.version ?? 0;
        const now = nextTimestamp(c.updatedAt);
        const deleted: BookCategory = { ...c, deletedAt: now, updatedAt: now };
        try {
          entries[key] = await NexusConsole.set(key, deleted, ver);
          showToast(`已删除分类「${c.name}」`);
          render();
        } catch (err) {
          errorEl.textContent = String(err);
        }
      };
      chip.append(nameSpan, del);
      catListEl.append(chip);
    }
  }

  // Build book list from vault files
  const books = vaultFiles
    .filter((f) => {
      const fmt = detectBookFormat(f.path);
      return Boolean(fmt) && !f.path.startsWith(".obsidian/") && !f.path.startsWith("__env/");
    })
    .map((f) => {
      const id = bookIdFromPath(f.path);
      const format = detectBookFormat(f.path)!;
      const meta = getMeta(id);
      const prog = getProgress(id);
      const cat = meta?.categoryId ? catById.get(meta.categoryId) ?? null : null;
      return {
        id,
        path: f.path,
        format,
        size: f.size,
        mtime: f.mtime,
        title: (meta?.title || "").trim() || bookTitleFromPath(f.path),
        coverPath: (meta?.coverPath || "").trim(),
        categoryId: cat?.id ?? "",
        categoryName: cat?.name ?? "",
        percent: prog?.percent ?? 0
      };
    })
    .sort((a, b) => b.mtime - a.mtime || a.title.localeCompare(b.title));

  // Filter pills
  if (activeCategory !== "all" && !catById.has(activeCategory)) {
    activeCategory = "all";
  }
  const pills: Array<{ id: string; label: string }> = [
    { id: "all", label: `全部 (${books.length})` },
    ...categories.map((c) => ({
      id: c.id,
      label: `${c.name} (${books.filter((b) => b.categoryId === c.id).length})`
    }))
  ];
  filterPillsEl.replaceChildren(
    ...pills.map((p) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = p.label;
      btn.setAttribute("aria-pressed", String(activeCategory === p.id));
      btn.onclick = () => {
        activeCategory = p.id;
        render();
      };
      return btn;
    })
  );

  const q = searchQuery.trim().toLowerCase();
  const visible = books.filter((b) => {
    if (activeCategory !== "all" && b.categoryId !== activeCategory) return false;
    if (q && !b.title.toLowerCase().includes(q) && !b.path.toLowerCase().includes(q)) return false;
    return true;
  });

  bookCountEl.textContent = `${visible.length} 本`;
  bookListEl.replaceChildren();
  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = q ? "没有找到匹配的书籍" : "当前分类下暂无书籍，请在上方上传 PDF 或 EPUB。";
    bookListEl.append(empty);
    return;
  }

  for (const b of visible) {
    const row = document.createElement("div");
    row.className = "book-row";

    const left = document.createElement("div");
    left.className = "book-left";

    const thumb = document.createElement("div");
    thumb.className = "book-thumb";
    thumb.textContent = b.format.toUpperCase();
    if (b.coverPath) {
      void loadCoverDataUrl(b.coverPath, thumb);
    }

    const info = document.createElement("div");
    info.className = "book-info";
    const titleRow = document.createElement("div");
    titleRow.className = "book-title-row";
    const tEl = document.createElement("span");
    tEl.className = "book-title";
    tEl.textContent = b.title;
    titleRow.append(tEl);
    if (b.categoryName) {
      const tag = document.createElement("span");
      tag.className = "book-cat-tag";
      tag.textContent = b.categoryName;
      titleRow.append(tag);
    }

    const sub = document.createElement("div");
    sub.className = "book-sub";
    sub.textContent = `${b.format.toUpperCase()} · ${formatFileSize(b.size)} · 进度 ${b.percent}% · ${b.path}`;
    info.append(titleRow, sub);
    left.append(thumb, info);

    const actions = document.createElement("div");
    actions.className = "book-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "row-btn";
    editBtn.textContent = "编辑";
    editBtn.onclick = () => openEditModal(b.path, b.title, b.categoryId, b.coverPath);
    actions.append(editBtn);

    if (NexusConsole.previewFile) {
      const viewBtn = document.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "row-btn";
      viewBtn.textContent = "查看";
      viewBtn.onclick = () => void NexusConsole.previewFile!(b.path);
      actions.append(viewBtn);
    }

    if (NexusConsole.deleteFile) {
      if (confirmDeletePath === b.path) {
        const ok = document.createElement("button");
        ok.type = "button";
        ok.className = "danger-btn";
        ok.textContent = "确认删除";
        ok.onclick = async () => {
          try {
            await NexusConsole.deleteFile!(b.path);
            confirmDeletePath = "";
            showToast(`已删除《${b.title}》，将同步到所有设备`);
            await load();
          } catch (err) {
            errorEl.textContent = String(err);
          }
        };
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "row-btn";
        cancel.textContent = "取消";
        cancel.onclick = () => {
          confirmDeletePath = "";
          render();
        };
        actions.append(ok, cancel);
      } else {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "danger-btn";
        delBtn.textContent = "删除";
        delBtn.onclick = () => {
          confirmDeletePath = b.path;
          render();
        };
        actions.append(delBtn);
      }
    }

    row.append(left, actions);
    bookListEl.append(row);
  }
}

function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const idx = dataUrl.indexOf(",");
  const b64 = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function uint8ToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function openEditModal(bookPath: string, title: string, categoryId: string, coverPath: string): void {
  editingBookPath = bookPath;
  editingCoverPath = coverPath;
  editTitle.value = title;
  editPathEl.textContent = bookPath;
  editCoverExtract.hidden = detectBookFormat(bookPath) !== "epub";

  const categories = getCategories();
  editCategory.replaceChildren(
    new Option("未分类", ""),
    ...categories.map((c) => new Option(c.name, c.id))
  );
  editCategory.value = categoryId;

  editCoverPreview.textContent = "无封面";
  if (coverPath) {
    void loadCoverDataUrl(coverPath, editCoverPreview);
  }
  editBackdrop.hidden = false;
}

function closeEditModal(): void {
  editBackdrop.hidden = true;
  editingBookPath = "";
  editingCoverPath = "";
  editCoverFile.value = "";
}

el("#edit-close").onclick = closeEditModal;
el("#edit-cancel").onclick = closeEditModal;
editBackdrop.onclick = (e) => {
  if (e.target === editBackdrop) closeEditModal();
};

editCoverClear.onclick = () => {
  editingCoverPath = "";
  editCoverPreview.textContent = "无封面";
};

editCoverExtract.onclick = async () => {
  if (!editingBookPath || !NexusConsole.readFileDataUrl || !NexusConsole.uploadFile) return;
  editCoverExtract.disabled = true;
  editCoverExtract.textContent = "提取中…";
  try {
    const dataUrl = await NexusConsole.readFileDataUrl(editingBookPath);
    const buf = dataUrlToArrayBuffer(dataUrl);
    const extracted = extractEpubCover(buf);
    if (!extracted) {
      showToast("未在该 EPUB 中检测到内置封面");
      return;
    }
    const bookId = bookIdFromPath(editingBookPath);
    const targetPath = `${COVERS_DIR}/${bookId}-${Date.now()}.${extracted.ext}`;
    await NexusConsole.uploadFile(targetPath, uint8ToArrayBuffer(extracted.data));
    editingCoverPath = targetPath;
    if (extracted.title && editTitle.value === bookTitleFromPath(editingBookPath)) {
      editTitle.value = extracted.title;
    }
    await loadCoverDataUrl(targetPath, editCoverPreview);
    showToast("已提取原书封面，点击「保存修改」生效");
  } catch (err) {
    errorEl.textContent = "提取封面失败：" + String(err);
  } finally {
    editCoverExtract.disabled = false;
    editCoverExtract.textContent = "提取原书封面";
  }
};

editCoverFile.onchange = async () => {
  const file = editCoverFile.files?.[0];
  editCoverFile.value = "";
  if (!file || !editingBookPath || !NexusConsole.uploadFile) return;

  editCoverBtnText.textContent = "上传中…";
  try {
    const ext = (file.name.split(".").pop()?.toLowerCase() || "jpg").replace("jpeg", "jpg");
    const bookId = bookIdFromPath(editingBookPath);
    const targetPath = `${COVERS_DIR}/${bookId}-${Date.now()}.${ext}`;
    const buf = await file.arrayBuffer();
    await NexusConsole.uploadFile(targetPath, buf);
    editingCoverPath = targetPath;
    await loadCoverDataUrl(targetPath, editCoverPreview);
    showToast("封面已上传，点击「保存修改」生效");
  } catch (err) {
    errorEl.textContent = "封面上传失败：" + String(err);
  } finally {
    editCoverBtnText.textContent = "上传封面";
  }
};

editForm.onsubmit = async (e) => {
  e.preventDefault();
  if (!editingBookPath) return;
  const title = editTitle.value.trim();
  if (!title) return;
  editSaveBtn.disabled = true;
  try {
    const bookId = bookIdFromPath(editingBookPath);
    const key = metaStorageKey(bookId);
    const existing = getMeta(bookId);
    const ver = entries[key]?.version ?? 0;
    const next: BookMeta = {
      id: bookId,
      bookPath: editingBookPath,
      title,
      coverPath: editingCoverPath,
      categoryId: editCategory.value,
      updatedAt: nextTimestamp(existing?.updatedAt)
    };
    entries[key] = await NexusConsole.set(key, next, ver);
    closeEditModal();
    showToast("已保存书籍信息，将同步到所有设备");
    render();
  } catch (err) {
    errorEl.textContent = String(err);
  } finally {
    editSaveBtn.disabled = false;
  }
};

bookFilesInput.onchange = () => {
  const count = bookFilesInput.files?.length ?? 0;
  fileLabelEl.textContent = count > 0 ? `已选择 ${count} 个文件` : "选择 PDF 或 EPUB 文件（支持多选）";
};

uploadForm.onsubmit = async (e) => {
  e.preventDefault();
  const files = bookFilesInput.files ? Array.from(bookFilesInput.files) : [];
  if (files.length === 0) {
    showToast("请先选择 PDF 或 EPUB 文件");
    return;
  }
  if (!NexusConsole.uploadFile) {
    errorEl.textContent = "当前 Nexus Console 版本不支持上传文件，请重启新版 Nexus Server";
    return;
  }

  uploadBtn.disabled = true;
  uploadBtn.textContent = "上传中…";
  errorEl.textContent = "";
  const selectedCat = uploadCatSelect.value;

  try {
    let uploaded = 0;
    let coversExtracted = 0;
    for (const file of files) {
      const fmt = detectBookFormat(file.name);
      if (!fmt) continue;
      const safeName = file.name.replace(/[\\:*?"<>|]/g, "-");
      const targetPath = `${BOOKS_DIR}/${safeName}`;
      const buf = await file.arrayBuffer();
      await NexusConsole.uploadFile(targetPath, buf);

      let autoCoverPath = "";
      let autoTitle = "";
      if (fmt === "epub") {
        const extracted = extractEpubCover(buf);
        if (extracted) {
          const bookId = bookIdFromPath(targetPath);
          autoCoverPath = `${COVERS_DIR}/${bookId}-${Date.now()}.${extracted.ext}`;
          await NexusConsole.uploadFile(autoCoverPath, uint8ToArrayBuffer(extracted.data));
          autoTitle = extracted.title;
          coversExtracted++;
        }
      }

      if (selectedCat || autoCoverPath || autoTitle) {
        const bookId = bookIdFromPath(targetPath);
        const key = metaStorageKey(bookId);
        const existing = getMeta(bookId);
        const ver = entries[key]?.version ?? 0;
        const meta: BookMeta = {
          id: bookId,
          bookPath: targetPath,
          title: existing?.title || autoTitle || bookTitleFromPath(targetPath),
          coverPath: autoCoverPath || existing?.coverPath || "",
          categoryId: selectedCat || existing?.categoryId || "",
          updatedAt: nextTimestamp(existing?.updatedAt)
        };
        entries[key] = await NexusConsole.set(key, meta, ver);
      }
      uploaded++;
    }
    bookFilesInput.value = "";
    fileLabelEl.textContent = "选择 PDF 或 EPUB 文件（支持多选）";
    showToast(
      coversExtracted > 0
        ? `已导入 ${uploaded} 本书籍（自动提取 ${coversExtracted} 张封面），正在同步到各端`
        : `已导入 ${uploaded} 本书籍，正在同步到所有设备`
    );
    await load();
  } catch (err) {
    errorEl.textContent = "导入失败：" + String(err);
  } finally {
    uploadBtn.disabled = false;
    uploadBtn.textContent = "上传并导入";
  }
};

catForm.onsubmit = async (e) => {
  e.preventDefault();
  const name = catInput.value.trim();
  if (!name) return;
  const id = createUuid();
  const now = nextTimestamp();
  const cat: BookCategory = {
    id,
    name,
    order: getCategories().length,
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  };
  const key = categoryStorageKey(id);
  try {
    entries[key] = await NexusConsole.set(key, cat, 0);
    catInput.value = "";
    showToast(`已添加分类「${name}」`);
    render();
  } catch (err) {
    errorEl.textContent = String(err);
  }
};

searchEl.oninput = () => {
  searchQuery = searchEl.value;
  render();
};

async function load(): Promise<void> {
  try {
    const ctx = await NexusConsole.context();
    document.documentElement.dataset.theme = ctx.theme;
    vaultEl.textContent = ctx.vault;
    if (!ctx.vault) {
      errorEl.textContent = "请先选择仓库";
      return;
    }
    entries = await NexusConsole.list();
    if (NexusConsole.listFiles) {
      try {
        vaultFiles = await NexusConsole.listFiles();
      } catch {
        vaultFiles = [];
      }
    }
    errorEl.textContent = "";
    render();
  } catch (err) {
    errorEl.textContent = String(err);
  }
}

NexusConsole.onChange(() => void load());
void load();
