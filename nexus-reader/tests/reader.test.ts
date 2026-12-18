import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { extractEpubCover, parseEpubBytes } from "../src/core/epub-parser";
import {
  type LocalReaderStore,
  type NexusSDKLike,
  ReaderService
} from "../src/core/reader-service";
import { type ReaderSnapshot, buildReadingNoteMarkdown } from "../src/models/reader";

function createMemoryStore(): LocalReaderStore {
  let snapshot: ReaderSnapshot | null = null;
  return {
    async load() {
      return snapshot ? structuredClone(snapshot) : null;
    },
    async save(next) {
      snapshot = structuredClone(next);
    }
  };
}

function createSharedSdk(): NexusSDKLike {
  const data = new Map<string, Map<string, unknown>>();
  return {
    auth: { isAuthenticated: () => true },
    sync: { getConnectionState: () => "connected" },
    storage: {
      async get(ns, key) {
        return (data.get(ns)?.get(key) as never) ?? null;
      },
      async set(ns, key, value) {
        if (!data.has(ns)) data.set(ns, new Map());
        data.get(ns)!.set(key, structuredClone(value));
      },
      async list(ns) {
        const bucket = data.get(ns);
        if (!bucket) return [];
        return Array.from(bucket.entries()).map(([key, value]) => ({
          key,
          value: structuredClone(value)
        }));
      }
    },
    fileCache: {
      async list() {
        return [{ path: "Nexus/Reader/Books/cloud-book.pdf", size: 2048000, deferred: true }];
      },
      async download() {}
    }
  };
}

describe("Nexus Reader V1.0", () => {
  it("parses a standard EPUB archive with metadata, TOC, and chapters", () => {
    const epubBytes = zipSync({
      "META-INF/container.xml": strToU8(
        `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
      ),
      "OEBPS/content.opf": strToU8(`
        <package>
          <metadata><dc:title>测试电子书</dc:title><dc:creator>Nexus</dc:creator></metadata>
          <manifest>
            <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
            <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine>
            <itemref idref="ch1"/>
            <itemref idref="ch2"/>
          </spine>
        </package>
      `),
      "OEBPS/toc.ncx": strToU8(`
        <ncx><navMap>
          <navPoint><navLabel><text>第一章 开篇</text></navLabel><content src="ch1.xhtml"/></navPoint>
          <navPoint><navLabel><text>第二章 深入</text></navLabel><content src="ch2.xhtml"/></navPoint>
        </navMap></ncx>
      `),
      "OEBPS/ch1.xhtml": strToU8(`<html><body><h1>开篇</h1><p>你好世界</p><script>alert(1)</script></body></html>`),
      "OEBPS/ch2.xhtml": strToU8(`<html><body><p>第二章正文</p></body></html>`)
    });

    const copy = new Uint8Array(epubBytes.byteLength);
    copy.set(epubBytes);
    const parsed = parseEpubBytes(copy.buffer);
    expect(parsed.title).toBe("测试电子书");
    expect(parsed.author).toBe("Nexus");
    expect(parsed.chapters).toHaveLength(2);
    expect(parsed.chapters[0]?.title).toBe("第一章 开篇");
    expect(parsed.chapters[0]?.html).toContain("你好世界");
    expect(parsed.chapters[0]?.html).not.toContain("<script>");
  });

  it("auto-extracts embedded EPUB2/EPUB3 cover images", () => {
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const epubBytes = zipSync({
      "META-INF/container.xml": strToU8(
        `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
      ),
      "OEBPS/content.opf": strToU8(`
        <package>
          <metadata>
            <dc:title>数字极简主义</dc:title>
            <meta name="cover" content="cover-img"/>
          </metadata>
          <manifest>
            <item id="cover-img" href="Images/cover.jpeg" media-type="image/jpeg"/>
          </manifest>
        </package>
      `),
      "OEBPS/Images/cover.jpeg": fakeJpg
    });
    const copy = new Uint8Array(epubBytes.byteLength);
    copy.set(epubBytes);
    const extracted = extractEpubCover(copy.buffer);
    expect(extracted).not.toBeNull();
    expect(extracted?.title).toBe("数字极简主义");
    expect(extracted?.ext).toBe("jpg");
    expect(extracted?.data).toEqual(fakeJpg);
  });

  it("syncs reading progress and annotations across devices and includes cloud-only books on shelf", async () => {
    const sdk = createSharedSdk();
    const mac = new ReaderService(createMemoryStore(), () => sdk);
    const ipad = new ReaderService(createMemoryStore(), () => sdk);
    await mac.init();
    await ipad.init();

    const bookPath = "Nexus/Reader/Books/斗数与人生.pdf";
    await mac.saveProgress({ bookPath, format: "pdf", locationIndex: 42, totalUnits: 200 });
    const note = await mac.addAnnotation({
      bookPath,
      locatorLabel: "第 42 页",
      locationIndex: 42,
      quote: "核心摘录句子",
      comment: "很受启发"
    });

    await ipad.syncFromSdk();
    expect(ipad.getProgress(bookPath)?.locationIndex).toBe(42);
    expect(ipad.getProgress(bookPath)?.percent).toBe(21);
    expect(ipad.listAnnotations(bookPath)).toHaveLength(1);

    const shelf = await ipad.buildShelf([{ path: bookPath, size: 1024000, mtime: 1000 }]);
    expect(shelf.map((b) => b.path)).toContain(bookPath);
    expect(shelf.find((b) => b.path === "Nexus/Reader/Books/cloud-book.pdf")?.cloudOnly).toBe(true);

    const md = buildReadingNoteMarkdown("斗数与人生", bookPath, "pdf", ipad.getProgress(bookPath), ipad.listAnnotations(bookPath));
    expect(md).toContain("# 斗数与人生");
    expect(md).toContain("> 核心摘录句子");
    expect(md).toContain("很受启发");

    await ipad.deleteAnnotation(note.id);
    await mac.syncFromSdk();
    expect(mac.listAnnotations(bookPath)).toHaveLength(0);
  });

  it("ignores .conflict- files and live-updates progress via storage:changed", async () => {
    const listeners = new Map<string, Set<(payload: { namespace?: string; key?: string }) => void>>();
    const data = new Map<string, Map<string, unknown>>();
    let setCalls = 0;

    const sdk: NexusSDKLike = {
      auth: { isAuthenticated: () => true },
      sync: { getConnectionState: () => "connected" },
      storage: {
        async get(ns, key) {
          return (data.get(ns)?.get(key) as never) ?? null;
        },
        async set(ns, key, value) {
          setCalls++;
          if (!data.has(ns)) data.set(ns, new Map());
          data.get(ns)!.set(key, structuredClone(value));
        },
        async list(ns) {
          const bucket = data.get(ns);
          if (!bucket) return [];
          return Array.from(bucket.entries()).map(([key, value]) => ({
            key,
            value: structuredClone(value)
          }));
        }
      },
      events: {
        on(event, cb) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event)!.add(cb);
          return () => listeners.get(event)?.delete(cb);
        }
      }
    };

    const bookPath = "Nexus/Reader/Books/demo.epub";
    const mac = new ReaderService(createMemoryStore(), () => sdk);
    await mac.init();
    const initial = await mac.saveProgress({ bookPath, format: "epub", locationIndex: 4, totalUnits: 17, scrollRatio: 0.2 });

    // Inject a stale conflict file alongside the real progress key
    data.get("nexus-reader")!.set(`prog-${initial.id}.conflict-phone-2026`, {
      ...initial,
      locationIndex: 1,
      scrollRatio: 0,
      updatedAt: initial.updatedAt - 10_000
    });

    const beforeSyncSets = setCalls;
    await mac.syncFromSdk(true);
    expect(setCalls).toBe(beforeSyncSets); // Must NOT re-push due to stale conflict file

    // Simulate mobile writing a newer progress record & firing storage:changed
    const newer = { ...initial, locationIndex: 4, scrollRatio: 0.75, updatedAt: initial.updatedAt + 5000 };
    data.get("nexus-reader")!.set(`prog-${initial.id}`, newer);

    let notified = 0;
    mac.subscribe(() => {
      notified++;
    });
    for (const cb of listeners.get("storage:changed") ?? []) {
      cb({ namespace: "nexus-reader", key: `prog-${initial.id}` });
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(notified).toBe(1);
    expect(mac.getProgress(bookPath)?.scrollRatio).toBe(0.75);
  });

  it("registers Apple Books-style on-demand defer policy for books only (not covers)", async () => {
    let policy: ((path: string) => boolean) | null = null;
    const sdk: NexusSDKLike = {
      auth: { isAuthenticated: () => true },
      sync: { getConnectionState: () => "connected" },
      storage: {
        async get() { return null; },
        async set() {},
        async list() { return []; }
      },
      fileCache: {
        register(fn) {
          policy = fn;
          return () => { policy = null; };
        },
        async list() { return []; },
        async download() {},
        async release(paths) { return paths; }
      }
    };

    const svc = new ReaderService(createMemoryStore(), () => sdk);
    await svc.init();
    expect(policy).not.toBeNull();
    expect(policy!("Nexus/Reader/Books/demo.epub")).toBe(true);
    expect(policy!("Nexus/Reader/Books/book.pdf")).toBe(true);
    expect(policy!("Nexus/Reader/Covers/cover.jpg")).toBe(false);
    expect(policy!("Notes/hello.md")).toBe(false);
    expect(await svc.releaseLocalBook("Nexus/Reader/Books/demo.epub")).toBe(true);
    svc.destroy();
    expect(policy).toBeNull();
  });
});
