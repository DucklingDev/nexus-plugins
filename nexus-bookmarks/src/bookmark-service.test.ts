import { describe, expect, it } from "vitest";
import { BookmarkService, type LocalPersistence } from "./bookmark-service";
import { extractFaviconFromHtml, extractTitleFromHtml, fetchPageMetadata } from "./metadata";
import { type LocalBookmarkStoreData, SYSTEM_FOLDER_IDS } from "./models";
import type { NexusSyncAdapter } from "./nexus-adapter";
import { validateBookmarkUrl } from "./url";

class MemoryLocalPersistence implements LocalPersistence {
  snapshot: LocalBookmarkStoreData | null = null;
  async load(): Promise<LocalBookmarkStoreData | null> {
    return this.snapshot ? structuredClone(this.snapshot) : null;
  }
  async save(data: LocalBookmarkStoreData): Promise<void> {
    this.snapshot = structuredClone(data);
  }
}

class MockNexusCloud {
  readonly records = new Map<string, unknown>();

  createAdapter(onlineRef: { online: boolean }): NexusSyncAdapter {
    return {
      isAvailable: () => true,
      isConnected: () => onlineRef.online,
      putRecord: async (key, value) => {
        if (!onlineRef.online) throw new Error("offline");
        this.records.set(key, structuredClone(value));
      },
      listRecords: async () => {
        if (!onlineRef.online) return [];
        return Array.from(this.records.entries()).map(([key, value]) => ({
          key,
          value: structuredClone(value)
        }));
      },
      subscribeStorageChanges: () => () => {}
    };
  }
}

class OfflineOnlyNexusAdapter implements NexusSyncAdapter {
  isAvailable() { return false; }
  isConnected() { return false; }
  async putRecord() { throw new Error("unavailable"); }
  async listRecords() { return []; }
  subscribeStorageChanges() { return () => {}; }
}

describe("Nexus Bookmarks V1.0 Acceptance Tests", () => {
  it("validates HTTP/HTTPS URLs and rejects unsafe schemes", () => {
    expect(validateBookmarkUrl("github.com").ok).toBe(true);
    expect(validateBookmarkUrl("https://obsidian.md/").ok).toBe(true);
    expect(validateBookmarkUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateBookmarkUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateBookmarkUrl("data:text/html,<h1>x</h1>").ok).toBe(false);
  });

  it("extracts title/og:title and favicon, and falls back gracefully when fetch fails", async () => {
    const html = `
      <html>
        <head>
          <title>GitHub · Build software</title>
          <link rel="icon" href="/assets/favicon.png" />
        </head>
      </html>
    `;
    expect(extractTitleFromHtml(html)).toBe("GitHub · Build software");
    expect(extractFaviconFromHtml(html, "https://github.com", "https://github.com/")).toBe(
      "https://github.com/assets/favicon.png"
    );

    const ogOnly = `<meta property="og:title" content="TradingView Charts" />`;
    expect(extractTitleFromHtml(ogOnly)).toBe("TradingView Charts");

    // Failed network fetch never throws and provides domain fallback
    const failed = await fetchPageMetadata("https://unreachable.example.com/a", async () => {
      throw new Error("network down");
    });
    expect(failed.fetched).toBe(false);
    expect(failed.title).toBe("unreachable.example.com");
    expect(failed.faviconUrl).toBe("https://unreachable.example.com/favicon.ico");
  });

  it("manages 1-level folders, protects system folders, moves bookmarks on folder delete, and blocks duplicate URLs", async () => {
    const local = new MemoryLocalPersistence();
    const svc = new BookmarkService(local, new OfflineOnlyNexusAdapter());
    await svc.init();

    // Local fallback status when Nexus Sync is unavailable
    expect(svc.getSyncStatus()).toBe("local-only");

    // Default seed folders exist and can be renamed or deleted by the user
    expect(svc.listFolders().map((f) => f.id)).toEqual([
      SYSTEM_FOLDER_IDS.BOOKMARKS_BAR,
      SYSTEM_FOLDER_IDS.OTHER_BOOKMARKS
    ]);
    await expect(svc.deleteFolder(SYSTEM_FOLDER_IDS.ALL)).rejects.toThrow();

    // Create 1-level custom folder & add bookmark
    const devFolder = await svc.createFolder("开发工具");
    const bm = await svc.addBookmark({
      url: "https://github.com/",
      title: "GitHub",
      folderId: devFolder.id
    });

    // Duplicate URL rejected (even without trailing slash)
    await expect(svc.addBookmark({ url: "https://github.com" })).rejects.toThrow("已收藏");

    // Search by title / domain / URL
    expect(svc.listBookmarks({ folderId: SYSTEM_FOLDER_IDS.ALL, search: "git" })).toHaveLength(1);

    // Deleting custom folder moves its bookmarks to "其他书签"
    const moved = await svc.deleteFolder(devFolder.id);
    expect(moved).toBe(1);
    const inOther = svc.listBookmarks({ folderId: SYSTEM_FOLDER_IDS.OTHER_BOOKMARKS });
    expect(inOther.map((b) => b.id)).toEqual([bm.id]);

    // User can also delete default "书签栏" and "其他书签" cleanly without losing bookmarks
    await svc.deleteFolder(SYSTEM_FOLDER_IDS.BOOKMARKS_BAR);
    await svc.deleteFolder(SYSTEM_FOLDER_IDS.OTHER_BOOKMARKS);
    expect(svc.listFolders()).toHaveLength(0);
    expect(svc.listBookmarks({ folderId: SYSTEM_FOLDER_IDS.ALL }).map((b) => b.id)).toEqual([bm.id]);

    // Restart Obsidian simulation: deleted default folders stay deleted and bookmark remains intact
    const restarted = new BookmarkService(local, new OfflineOnlyNexusAdapter());
    await restarted.init();
    expect(restarted.listFolders()).toHaveLength(0);
    expect(restarted.listBookmarks({ folderId: SYSTEM_FOLDER_IDS.ALL })).toHaveLength(1);
  });

  it("syncs offline edits, concurrent multi-device changes without overwrite, and tombstone deletes via Nexus SDK", async () => {
    const cloud = new MockNexusCloud();
    const macOnline = { online: true };
    const phoneOnline = { online: false };

    const mac = new BookmarkService(new MemoryLocalPersistence(), cloud.createAdapter(macOnline));
    const phone = new BookmarkService(new MemoryLocalPersistence(), cloud.createAdapter(phoneOnline));
    await mac.init();
    await phone.init();

    expect(mac.getSyncStatus()).toBe("synced");
    expect(phone.getSyncStatus()).toBe("syncing");

    // Mac adds GitHub while online; Phone adds Obsidian while OFFLINE
    const macBm = await mac.addBookmark({ url: "https://github.com", title: "GitHub" });
    const phoneBm = await phone.addBookmark({ url: "https://obsidian.md", title: "Obsidian" });

    // Phone comes back online and syncs -> BOTH bookmarks exist on BOTH devices (no overwrite!)
    phoneOnline.online = true;
    await phone.syncWithNexus();
    await mac.syncWithNexus();

    expect(phone.listBookmarks({ folderId: SYSTEM_FOLDER_IDS.ALL }).map((b) => b.title).sort()).toEqual([
      "GitHub",
      "Obsidian"
    ]);
    expect(mac.listBookmarks({ folderId: SYSTEM_FOLDER_IDS.ALL }).map((b) => b.title).sort()).toEqual([
      "GitHub",
      "Obsidian"
    ]);

    // Mac deletes GitHub -> tombstone propagates to Phone and does NOT resurrect
    await mac.deleteBookmark(macBm.id);
    await phone.syncWithNexus();

    expect(phone.listBookmarks({ folderId: SYSTEM_FOLDER_IDS.ALL }).map((b) => b.id)).toEqual([
      phoneBm.id
    ]);
  });
});
