import {
  type ArchiveDayNode,
  type ArchiveMonthNode,
  type ArchiveYearNode,
  type MomentLocation,
  type MomentRecord,
  type TimelineFilter,
  extractDateParts,
  formatLocalISO,
  generateMomentId
} from "../models/moment";
import type { IncomingMediaFile, VaultMomentRepository } from "../storage/vault-repository";

export interface CreateMomentInput {
  content: string;
  newMedia?: IncomingMediaFile[];
  location?: MomentLocation;
  tags?: string[];
  createdAt?: Date;
}

export interface UpdateMomentInput {
  content: string;
  keptMedia: string[];
  newMedia?: IncomingMediaFile[];
  location?: MomentLocation;
  tags?: string[];
}

export interface TimelineQuery {
  filter?: TimelineFilter;
  search?: string;
  archiveYear?: string;
  archiveMonth?: string;
  archiveDate?: string;
}

export interface TimelineGroup {
  key: string;
  label: string;
  moments: MomentRecord[];
}

export class InboxService {
  private moments: MomentRecord[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly repo: VaultMomentRepository,
    private readonly getMaxImages: () => number = () => 9
  ) {}

  async reload(): Promise<void> {
    this.moments = await this.repo.loadAllMoments();
    this.emitChange();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  getAllMoments(): MomentRecord[] {
    return this.moments;
  }

  getMomentById(id: string): MomentRecord | undefined {
    return this.moments.find((m) => m.id === id);
  }

  async createMoment(input: CreateMomentInput): Promise<MomentRecord> {
    const content = input.content.trim();
    const newMedia = input.newMedia ?? [];
    const location = cleanLocation(input.location);
    const tags = cleanTags(input.tags ?? []);

    if (!content && newMedia.length === 0 && !location) {
      throw new Error("请至少输入文字、添加照片或标记地点");
    }

    const maxImages = this.getMaxImages();
    if (newMedia.length > maxImages) {
      throw new Error(`每条动态最多支持 ${maxImages} 张图片`);
    }

    const id = generateMomentId();
    const nowIso = formatLocalISO(input.createdAt ?? new Date());
    const filePath = await this.repo.allocateMomentPath(nowIso);
    const mediaPaths =
      newMedia.length > 0 ? await this.repo.saveAttachments(id, nowIso, newMedia, 1) : [];

    const record: MomentRecord = {
      id,
      filePath,
      content,
      createdAt: nowIso,
      updatedAt: nowIso,
      location,
      media: mediaPaths,
      tags
    };

    await this.repo.saveMoment(record);
    this.moments = [record, ...this.moments].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    this.emitChange();
    return record;
  }

  async updateMoment(id: string, input: UpdateMomentInput): Promise<MomentRecord> {
    const existing = this.moments.find((m) => m.id === id);
    if (!existing) {
      throw new Error("动态不存在");
    }

    const content = input.content.trim();
    const newMedia = input.newMedia ?? [];
    const location = cleanLocation(input.location);
    const tags = cleanTags(input.tags ?? []);
    const totalMediaCount = input.keptMedia.length + newMedia.length;

    if (!content && totalMediaCount === 0 && !location) {
      throw new Error("动态内容不能为空");
    }

    const maxImages = this.getMaxImages();
    if (totalMediaCount > maxImages) {
      throw new Error(`每条动态最多支持 ${maxImages} 张图片`);
    }

    const addedPaths =
      newMedia.length > 0
        ? await this.repo.saveAttachments(
            existing.id,
            existing.createdAt,
            newMedia,
            input.keptMedia.length + 1
          )
        : [];

    const finalMedia = [...input.keptMedia, ...addedPaths];
    const keptSet = new Set(finalMedia);
    const removedMedia = existing.media.filter((p) => !keptSet.has(p));

    const updated: MomentRecord = {
      ...existing,
      content,
      updatedAt: formatLocalISO(new Date()),
      location,
      media: finalMedia,
      tags
    };

    await this.repo.saveMoment(updated);
    for (const removed of removedMedia) {
      await this.repo.safeRemoveAttachment(removed, existing.filePath);
    }

    this.moments = this.moments.map((m) => (m.id === id ? updated : m));
    this.emitChange();
    return updated;
  }

  async deleteMoment(id: string): Promise<void> {
    const existing = this.moments.find((m) => m.id === id);
    if (!existing) return;

    await this.repo.deleteMomentAndSafeCleanupMedia(existing);
    this.moments = this.moments.filter((m) => m.id !== id);
    this.emitChange();
  }

  queryMoments(query: TimelineQuery = {}): MomentRecord[] {
    const filter = query.filter ?? "all";
    const search = (query.search ?? "").trim().toLowerCase();

    return this.moments.filter((m) => {
      if (filter === "photos" && m.media.length === 0) return false;
      if (filter === "text" && m.content.trim().length === 0) return false;
      if (filter === "location" && !m.location) return false;

      if (query.archiveYear || query.archiveMonth || query.archiveDate) {
        const parts = extractDateParts(m.createdAt);
        if (query.archiveDate && parts.dateKey !== query.archiveDate) return false;
        if (query.archiveMonth && parts.monthKey !== query.archiveMonth) return false;
        if (query.archiveYear && parts.year !== query.archiveYear) return false;
      }

      if (search) {
        const haystack = [
          m.content,
          m.location?.name ?? "",
          m.tags.join(" "),
          extractDateParts(m.createdAt).dateKey
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(search)) return false;
      }

      return true;
    });
  }

  groupMomentsByTimelineBucket(moments: MomentRecord[], now: Date = new Date()): TimelineGroup[] {
    const todayKey = extractDateParts(formatLocalISO(now)).dateKey;
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayKey = extractDateParts(formatLocalISO(yesterday)).dateKey;

    const groups = new Map<string, TimelineGroup>();

    for (const m of moments) {
      const parts = extractDateParts(m.createdAt);
      let key: string;
      let label: string;

      if (parts.dateKey === todayKey) {
        key = "today";
        label = "今天";
      } else if (parts.dateKey === yesterdayKey) {
        key = "yesterday";
        label = "昨天";
      } else {
        key = parts.monthKey;
        label = `${parts.year}年${Number(parts.month)}月`;
      }

      let grp = groups.get(key);
      if (!grp) {
        grp = { key, label, moments: [] };
        groups.set(key, grp);
      }
      grp.moments.push(m);
    }

    return Array.from(groups.values());
  }

  buildArchiveTree(): ArchiveYearNode[] {
    const yearMap = new Map<
      string,
      {
        count: number;
        months: Map<string, { label: string; count: number; days: Map<string, ArchiveDayNode> }>;
      }
    >();

    for (const m of this.moments) {
      const { year, month, day, dateKey, monthKey } = extractDateParts(m.createdAt);
      let yNode = yearMap.get(year);
      if (!yNode) {
        yNode = { count: 0, months: new Map() };
        yearMap.set(year, yNode);
      }
      yNode.count++;

      let mNode = yNode.months.get(monthKey);
      if (!mNode) {
        mNode = { label: `${Number(month)}月`, count: 0, days: new Map() };
        yNode.months.set(monthKey, mNode);
      }
      mNode.count++;

      let dNode = mNode.days.get(dateKey);
      if (!dNode) {
        dNode = { dateKey, label: `${Number(month)}月${Number(day)}日`, count: 0 };
        mNode.days.set(dateKey, dNode);
      }
      dNode.count++;
    }

    const years: ArchiveYearNode[] = [];
    for (const [year, yData] of Array.from(yearMap.entries()).sort((a, b) =>
      b[0].localeCompare(a[0])
    )) {
      const months: ArchiveMonthNode[] = [];
      for (const [monthKey, mData] of Array.from(yData.months.entries()).sort((a, b) =>
        b[0].localeCompare(a[0])
      )) {
        const days = Array.from(mData.days.values()).sort((a, b) =>
          b.dateKey.localeCompare(a.dateKey)
        );
        months.push({ monthKey, label: mData.label, count: mData.count, days });
      }
      years.push({ year, count: yData.count, months });
    }
    return years;
  }
}

function cleanLocation(loc?: MomentLocation): MomentLocation | undefined {
  if (!loc) return undefined;
  const name = loc.name?.trim() || undefined;
  const hasCoords = typeof loc.latitude === "number" && typeof loc.longitude === "number";
  if (!name && !hasCoords) return undefined;
  return {
    name,
    latitude: hasCoords ? loc.latitude : undefined,
    longitude: hasCoords ? loc.longitude : undefined,
    accuracyMeters: hasCoords ? loc.accuracyMeters : undefined,
    source: loc.source ?? (hasCoords ? "gps" : "manual")
  };
}

function cleanTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const clean = t.trim().replace(/^#/, "");
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}
