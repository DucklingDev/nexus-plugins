import { describe, expect, it } from "vitest";
import { computeTargetSize } from "../services/image-service";
import { formatNominatimPlaceName } from "../services/location-service";
import { parseMomentMarkdown, serializeMomentMarkdown } from "../storage/markdown-codec";
import { type InboxFileAdapter, VaultMomentRepository } from "../storage/vault-repository";
import { InboxService } from "./inbox-service";

class InMemoryVaultAdapter implements InboxFileAdapter {
  readonly textFiles = new Map<string, string>();
  readonly binaryFiles = new Map<string, ArrayBuffer>();
  readonly dirs = new Set<string>();

  async exists(path: string): Promise<boolean> {
    return this.textFiles.has(path) || this.binaryFiles.has(path) || this.dirs.has(path);
  }
  async readText(path: string): Promise<string> {
    const t = this.textFiles.get(path);
    if (t === undefined) throw new Error(`Not found: ${path}`);
    return t;
  }
  async writeText(path: string, content: string): Promise<void> {
    this.textFiles.set(path, content);
  }
  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    this.binaryFiles.set(path, data.slice(0));
  }
  async remove(path: string): Promise<void> {
    this.textFiles.delete(path);
    this.binaryFiles.delete(path);
  }
  async mkdir(path: string): Promise<void> {
    this.dirs.add(path);
  }
  async listMarkdownFiles(rootDir: string): Promise<string[]> {
    const prefix = `${rootDir}/`;
    return Array.from(this.textFiles.keys()).filter(
      (p) => p.startsWith(prefix) && p.endsWith(".md")
    );
  }
  async isAttachmentReferencedElsewhere(
    targetPath: string,
    excludeMomentPath: string
  ): Promise<boolean> {
    for (const [p, content] of this.textFiles.entries()) {
      if (p === excludeMomentPath) continue;
      if (content.includes(targetPath)) return true;
    }
    return false;
  }
}

describe("Nexus Inbox V1.0 Acceptance Tests", () => {
  it("formats Nominatim reverse-geocode results into concise WeChat-style Chinese place names", () => {
    const place = formatNominatimPlaceName({
      name: "南长街",
      address: {
        city: "无锡市",
        city_district: "梁溪区",
        road: "南长街"
      }
    });
    expect(place).toBe("无锡市 · 梁溪区 · 南长街");
  });

  it("computes aspect-ratio preserving compression dimensions without upscaling small images", () => {
    expect(computeTargetSize(4000, 3000, 1920)).toEqual({ width: 1920, height: 1440 });
    expect(computeTargetSize(3000, 4000, 1920)).toEqual({ width: 1440, height: 1920 });
    expect(computeTargetSize(1080, 720, 1920)).toEqual({ width: 1080, height: 720 });
  });
  it("serializes and parses standard Markdown frontmatter cleanly without unused fields", () => {
    const md = serializeMomentMarkdown({
      id: "uuid-001",
      filePath: "Nexus/Inbox/Moments/2026/12/2026-12-16-001.md",
      content: "今天去了一家不错的咖啡店。",
      createdAt: "2026-12-16T14:30:00+08:00",
      updatedAt: "2026-12-16T14:30:00+08:00",
      media: [],
      tags: ["life"]
    });
    expect(md).not.toContain("location_name");
    expect(md).not.toContain("media:");

    const parsed = parseMomentMarkdown("Nexus/Inbox/Moments/2026/12/2026-12-16-001.md", md);
    expect(parsed?.id).toBe("uuid-001");
    expect(parsed?.content).toBe("今天去了一家不错的咖啡店。");
    expect(parsed?.tags).toEqual(["life"]);
  });

  it("publishes text, 9 photos, and GPS location, persists across reload, builds archive tree, and protects shared attachments on delete", async () => {
    const adapter = new InMemoryVaultAdapter();
    const repo = new VaultMomentRepository(
      adapter,
      () => "Nexus/Inbox/Moments",
      () => "Nexus/Inbox/Attachments"
    );
    const svc = new InboxService(repo, () => 9);
    await svc.reload();

    // 1. Text-only moment
    const m1 = await svc.createMoment({
      content: "第一条纯文字随笔",
      createdAt: new Date("2026-12-15T10:00:00+08:00")
    });
    expect(m1.filePath).toBe("Nexus/Inbox/Moments/2026/12/2026-12-15-001.md");

    // 2. 9 photos + GPS location moment
    const ninePhotos = Array.from({ length: 9 }, (_, i) => ({
      name: `pic-${i + 1}.jpg`,
      data: new Uint8Array([i + 1, 2, 3]).buffer
    }));
    const m2 = await svc.createMoment({
      content: "九宫格旅行照片",
      newMedia: ninePhotos,
      location: {
        name: "无锡市中心",
        latitude: 31.5747,
        longitude: 120.3016,
        accuracyMeters: 15,
        source: "gps"
      },
      tags: ["旅行"],
      createdAt: new Date("2026-12-16T14:30:00+08:00")
    });
    expect(m2.media).toHaveLength(9);
    expect(adapter.binaryFiles.size).toBe(9);

    // Reject 10th photo
    await expect(
      svc.createMoment({
        content: "超限测试",
        newMedia: Array.from({ length: 10 }, (_, i) => ({
          name: `${i}.jpg`,
          data: new ArrayBuffer(1)
        }))
      })
    ).rejects.toThrow("最多支持 9 张");

    // 3. Reload from Vault (simulating plugin restart)
    const restarted = new InboxService(repo, () => 9);
    await restarted.reload();
    expect(restarted.getAllMoments()).toHaveLength(2);
    expect(restarted.queryMoments({ filter: "photos" })).toHaveLength(1);
    expect(restarted.queryMoments({ filter: "location" })).toHaveLength(1);
    expect(restarted.queryMoments({ search: "无锡" })).toHaveLength(1);

    // 4. Archive tree (Year -> Month -> Day)
    const tree = restarted.buildArchiveTree();
    expect(tree[0]?.year).toBe("2026");
    expect(tree[0]?.months[0]?.days).toHaveLength(2);

    // 5. Safe attachment cleanup: if another note references media[0], deleting m2 keeps media[0] and deletes media[1..8]
    const sharedPhoto = m2.media[0]!;
    await adapter.writeText("Notes/TripSummary.md", `回顾照片：![[${sharedPhoto}]]`);

    await restarted.deleteMoment(m2.id);
    expect(adapter.binaryFiles.has(sharedPhoto)).toBe(true);
    expect(adapter.binaryFiles.size).toBe(1);
  });
});
