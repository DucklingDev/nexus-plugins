export const READER_NAMESPACE = "nexus-reader";
export const READER_SCHEMA_VERSION = 1;

export type BookFormat = "pdf" | "epub";

export interface ReaderSettings {
  booksFolder: string;
  notesFolder: string;
  scanEntireVault: boolean;
  epubFontSize: number;
  epubLineHeight: number;
  pdfScale: number;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  booksFolder: "Nexus/Reader/Books",
  notesFolder: "Nexus/Reader/Notes",
  scanEntireVault: true,
  epubFontSize: 17,
  epubLineHeight: 1.8,
  pdfScale: 1.25
};

export interface BookProgress {
  /** Stable key derived from bookPath */
  id: string;
  bookPath: string;
  title: string;
  format: BookFormat;
  /** 1-based page for PDF, 0-based chapter index for EPUB */
  locationIndex: number;
  totalUnits: number;
  /** 0..1 scroll ratio inside current chapter/page */
  scrollRatio: number;
  /** 0..100 integer percent */
  percent: number;
  lastReadAt: number;
  updatedAt: number;
}

export type AnnotationColor = "amber" | "green" | "blue" | "pink";

export interface BookAnnotation {
  id: string;
  bookId: string;
  bookPath: string;
  /** Human-readable locator, e.g. "第 12 页" or "第 3 章" */
  locatorLabel: string;
  locationIndex: number;
  quote: string;
  comment: string;
  color: AnnotationColor;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface BookCategory {
  id: string;
  name: string;
  order: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface BookMeta {
  /** Same deterministic bookIdFromPath(bookPath) */
  id: string;
  bookPath: string;
  title: string;
  coverPath: string;
  categoryId: string;
  hiddenChapterHrefs?: string[];
  updatedAt: number;
}

export interface BookShelfEntry {
  id: string;
  path: string;
  title: string;
  format: BookFormat;
  size: number;
  mtime: number;
  cloudOnly: boolean;
  coverPath: string;
  categoryId: string;
  categoryName: string;
  progress: BookProgress | null;
  annotationCount: number;
}

export interface ReaderSnapshot {
  schemaVersion: number;
  settings: ReaderSettings;
  categories?: Record<string, BookCategory>;
  metas?: Record<string, BookMeta>;
  progress: Record<string, BookProgress>;
  annotations: Record<string, BookAnnotation>;
}

export function detectBookFormat(path: string): BookFormat | null {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "pdf") return "pdf";
  if (ext === "epub") return "epub";
  return null;
}

export function bookTitleFromPath(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.(pdf|epub)$/i, "");
}

/**
 * Generates a deterministic, URL/storage-key-safe ID from a Vault-relative book path.
 */
export function bookIdFromPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `b_${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function progressStorageKey(bookId: string): string {
  return `prog-${bookId}`;
}

export function annotationStorageKey(id: string): string {
  return `note-${id}`;
}

export function categoryStorageKey(id: string): string {
  return `cat-${id}`;
}

export function metaStorageKey(bookId: string): string {
  return `meta-${bookId}`;
}

export function createUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function nextTimestamp(previous?: number): number {
  return Math.max(Date.now(), (previous ?? 0) + 1);
}

export function formatFileSize(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** idx).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function isBookProgress(v: unknown): v is BookProgress {
  const o = v as BookProgress;
  return (
    Boolean(o) &&
    typeof o.id === "string" &&
    typeof o.bookPath === "string" &&
    (o.format === "pdf" || o.format === "epub") &&
    typeof o.locationIndex === "number" &&
    typeof o.updatedAt === "number"
  );
}

export function isBookAnnotation(v: unknown): v is BookAnnotation {
  const o = v as BookAnnotation;
  return (
    Boolean(o) &&
    typeof o.id === "string" &&
    typeof o.bookId === "string" &&
    typeof o.bookPath === "string" &&
    typeof o.createdAt === "number" &&
    typeof o.updatedAt === "number" &&
    (o.deletedAt === null || typeof o.deletedAt === "number")
  );
}

export function isBookCategory(v: unknown): v is BookCategory {
  const o = v as BookCategory;
  return (
    Boolean(o) &&
    typeof o.id === "string" &&
    typeof o.name === "string" &&
    typeof o.updatedAt === "number" &&
    (o.deletedAt === null || typeof o.deletedAt === "number")
  );
}

export function isBookMeta(v: unknown): v is BookMeta {
  const o = v as BookMeta;
  return (
    Boolean(o) &&
    typeof o.id === "string" &&
    typeof o.bookPath === "string" &&
    typeof o.updatedAt === "number"
  );
}

/**
 * Generates a clean Obsidian Markdown reading note from a book's highlights & annotations.
 */
export function buildReadingNoteMarkdown(
  title: string,
  bookPath: string,
  format: BookFormat,
  progress: BookProgress | null,
  annotations: BookAnnotation[]
): string {
  const now = new Date().toISOString();
  const lines: string[] = [
    "---",
    "nexus_type: reading-notes",
    `book_title: ${JSON.stringify(title)}`,
    `book_path: ${JSON.stringify(bookPath)}`,
    `book_format: ${format}`,
    `progress: ${progress?.percent ?? 0}`,
    `updated_at: ${JSON.stringify(now)}`,
    "---",
    "",
    `# ${title}`,
    "",
    `> 来源书籍：[[${bookPath}]] · 当前进度：**${progress?.percent ?? 0}%**`,
    ""
  ];

  const active = annotations
    .filter((a) => a.deletedAt === null)
    .sort((a, b) => a.locationIndex - b.locationIndex || a.createdAt - b.createdAt);

  if (active.length === 0) {
    lines.push("_暂无书签或批注。_", "");
    return lines.join("\n");
  }

  lines.push(`## 摘录与批注 (${active.length})`, "");
  for (const a of active) {
    lines.push(`### ${a.locatorLabel}`);
    if (a.quote.trim()) {
      for (const ql of a.quote.trim().split("\n")) {
        lines.push(`> ${ql}`);
      }
      lines.push("");
    }
    if (a.comment.trim()) {
      lines.push(a.comment.trim(), "");
    }
  }
  return lines.join("\n");
}
