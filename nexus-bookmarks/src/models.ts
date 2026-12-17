export const SCHEMA_VERSION = 1;

export const SYSTEM_FOLDER_IDS = {
  ALL: "all-bookmarks",
  BOOKMARKS_BAR: "bookmarks-bar",
  OTHER_BOOKMARKS: "other-bookmarks"
} as const;

export const SYSTEM_FOLDERS: ReadonlyArray<FolderRecord> = [
  {
    id: SYSTEM_FOLDER_IDS.BOOKMARKS_BAR,
    name: "书签栏",
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    isSystem: true
  },
  {
    id: SYSTEM_FOLDER_IDS.OTHER_BOOKMARKS,
    name: "其他书签",
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    isSystem: true
  }
];

export interface BookmarkRecord {
  id: string;
  url: string;
  title: string;
  faviconUrl: string;
  folderId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface FolderRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  isSystem?: boolean;
}

export type SortMode = "newest" | "title";

export type SyncStatusMode = "synced" | "syncing" | "local-only";

export interface LocalBookmarkStoreData {
  schemaVersion: number;
  bookmarks: Record<string, BookmarkRecord>;
  folders: Record<string, FolderRecord>;
  /** Keys (e.g. "bm_<id>" or "fl_<id>") waiting to be flushed to Nexus SDK when online. */
  dirtyKeys: string[];
}

export function createEmptyStoreData(): LocalBookmarkStoreData {
  return {
    schemaVersion: SCHEMA_VERSION,
    bookmarks: {},
    folders: {},
    dirtyKeys: []
  };
}

export function isSystemFolderId(folderId: string): boolean {
  return folderId === SYSTEM_FOLDER_IDS.ALL;
}

export function isDefaultSeedFolderId(folderId: string): boolean {
  return (
    folderId === SYSTEM_FOLDER_IDS.BOOKMARKS_BAR ||
    folderId === SYSTEM_FOLDER_IDS.OTHER_BOOKMARKS
  );
}

export function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
