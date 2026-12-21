export const SORT_NAMESPACE = "nexus-sort";
export const SORT_SCHEMA_VERSION = 1;

export interface FolderOrderRecord {
  /** Deterministic key id derived from normalized folderPath */
  id: string;
  /** Parent folder path ("" for vault root, "ICT", "ICT/Sub", etc.) */
  folderPath: string;
  /** Ordered list of direct child names (basenames) inside this folder */
  order: string[];
  updatedAt: number;
  deletedAt: number | null;
}

export interface SortSettings {
  enabled: boolean;
}

export const DEFAULT_SORT_SETTINGS: SortSettings = {
  enabled: true
};

export interface SortSnapshot {
  schemaVersion: number;
  settings: SortSettings;
  orders: Record<string, FolderOrderRecord>;
}

export function normalizeFolderPath(raw: string): string {
  const clean = raw.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return clean === "/" ? "" : clean;
}

export function parentPathOf(itemPath: string): string {
  const clean = normalizeFolderPath(itemPath);
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(0, idx) : "";
}

export function baseNameOf(itemPath: string): string {
  const clean = normalizeFolderPath(itemPath);
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/**
 * Stable deterministic ID for a folder path (FNV-1a 64-bit hex) so all devices map
 * the same folder to the exact same Nexus SDK storage key (`order-<id>`).
 */
export function folderOrderId(folderPath: string): string {
  const norm = normalizeFolderPath(folderPath);
  if (!norm) return "root";
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < norm.length; i++) {
    const ch = norm.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `f_${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function orderStorageKey(id: string): string {
  return `order-${id}`;
}

export function nextTimestamp(previous = 0, now = Date.now()): number {
  return Math.max(now, previous + 1);
}

export function isFolderOrderRecord(val: unknown): val is FolderOrderRecord {
  if (!val || typeof val !== "object") return false;
  const o = val as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    typeof o.folderPath === "string" &&
    Array.isArray(o.order) &&
    o.order.every((item) => typeof item === "string") &&
    typeof o.updatedAt === "number" &&
    (o.deletedAt === null || typeof o.deletedAt === "number")
  );
}

/**
 * Pure reorder helper: moves `draggedName` before or after `targetName` within `currentNames`.
 * Preserves relative positions of all other items and deduplicates cleanly.
 */
export function reorderNameList(
  currentNames: string[],
  draggedName: string,
  targetName: string,
  position: "before" | "after"
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const n of currentNames) {
    if (!seen.has(n)) {
      seen.add(n);
      unique.push(n);
    }
  }
  if (!seen.has(draggedName)) unique.push(draggedName);
  if (!seen.has(targetName)) unique.push(targetName);
  if (draggedName === targetName) return unique;

  const withoutDragged = unique.filter((n) => n !== draggedName);
  const targetIdx = withoutDragged.indexOf(targetName);
  if (targetIdx < 0) return unique;

  const insertIdx = position === "before" ? targetIdx : targetIdx + 1;
  withoutDragged.splice(insertIdx, 0, draggedName);
  return withoutDragged;
}

/**
 * Applies a saved custom order to any list of items (preserving original relative order
 * for any newly added items not yet in `savedOrder`).
 */
export function applyCustomOrder<T>(
  items: T[],
  getName: (item: T) => string,
  savedOrder: string[] | null
): T[] {
  if (!savedOrder || savedOrder.length === 0) return items;
  const rank = new Map<string, number>();
  savedOrder.forEach((name, idx) => {
    if (!rank.has(name)) rank.set(name, idx);
  });

  return items
    .map((item, origIdx) => ({
      item,
      origIdx,
      orderIdx: rank.get(getName(item)) ?? Number.MAX_SAFE_INTEGER
    }))
    .sort((a, b) => a.orderIdx - b.orderIdx || a.origIdx - b.origIdx)
    .map((x) => x.item);
}
