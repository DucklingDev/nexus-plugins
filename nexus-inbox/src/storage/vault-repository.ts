import { type MomentRecord, extractDateParts } from "../models/moment";
import { parseMomentMarkdown, serializeMomentMarkdown } from "./markdown-codec";

export interface InboxFileAdapter {
  exists(path: string): Promise<boolean>;
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
  writeBinary(path: string, data: ArrayBuffer): Promise<void>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  listMarkdownFiles(rootDir: string): Promise<string[]>;
  /** Checks whether any markdown file in the vault (excluding excludePath) references targetPath. */
  isAttachmentReferencedElsewhere(targetPath: string, excludeMomentPath: string): Promise<boolean>;
}

export interface IncomingMediaFile {
  name: string;
  data: ArrayBuffer;
}

export class VaultMomentRepository {
  constructor(
    private readonly adapter: InboxFileAdapter,
    private readonly getMomentsFolder: () => string,
    private readonly getAttachmentsFolder: () => string
  ) {}

  private cleanFolder(dir: string): string {
    return dir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  }

  private async ensureParentDirs(filePath: string): Promise<void> {
    const parts = filePath.split("/");
    if (parts.length <= 1) return;
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i]!;
      if (!(await this.adapter.exists(cur))) {
        await this.adapter.mkdir(cur);
      }
    }
  }

  async loadAllMoments(): Promise<MomentRecord[]> {
    const root = this.cleanFolder(this.getMomentsFolder());
    if (!(await this.adapter.exists(root))) {
      return [];
    }
    const paths = await this.adapter.listMarkdownFiles(root);
    const moments: MomentRecord[] = [];
    for (const p of paths) {
      try {
        const raw = await this.adapter.readText(p);
        const parsed = parseMomentMarkdown(p, raw);
        if (parsed) {
          moments.push(parsed);
        }
      } catch {
        // Skip unreadable files
      }
    }
    moments.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return moments;
  }

  async allocateMomentPath(createdAtIso: string): Promise<string> {
    const root = this.cleanFolder(this.getMomentsFolder());
    const { year, month, dateKey } = extractDateParts(createdAtIso);
    const dir = `${root}/${year}/${month}`;

    for (let seq = 1; seq <= 999; seq++) {
      const num = String(seq).padStart(3, "0");
      const candidate = `${dir}/${dateKey}-${num}.md`;
      if (!(await this.adapter.exists(candidate))) {
        return candidate;
      }
    }
    return `${dir}/${dateKey}-${Date.now()}.md`;
  }

  async saveAttachments(
    momentId: string,
    createdAtIso: string,
    files: IncomingMediaFile[],
    startIndex = 1
  ): Promise<string[]> {
    const root = this.cleanFolder(this.getAttachmentsFolder());
    const { year, month } = extractDateParts(createdAtIso);
    const baseDir = `${root}/${year}/${month}/${momentId}`;

    const savedPaths: string[] = [];
    let index = startIndex;

    for (const file of files) {
      const ext = extractImageExtension(file.name);
      let candidate = `${baseDir}/${String(index).padStart(2, "0")}.${ext}`;
      while (await this.adapter.exists(candidate)) {
        index++;
        candidate = `${baseDir}/${String(index).padStart(2, "0")}.${ext}`;
      }
      await this.ensureParentDirs(candidate);
      await this.adapter.writeBinary(candidate, file.data);
      savedPaths.push(candidate);
      index++;
    }

    return savedPaths;
  }

  async saveMoment(moment: MomentRecord): Promise<void> {
    await this.ensureParentDirs(moment.filePath);
    const markdown = serializeMomentMarkdown(moment);
    await this.adapter.writeText(moment.filePath, markdown);
  }

  async deleteMomentAndSafeCleanupMedia(moment: MomentRecord): Promise<void> {
    if (await this.adapter.exists(moment.filePath)) {
      await this.adapter.remove(moment.filePath);
    }

    for (const mediaPath of moment.media) {
      await this.safeRemoveAttachment(mediaPath, moment.filePath);
    }
  }

  async safeRemoveAttachment(mediaPath: string, excludeMomentPath: string): Promise<boolean> {
    if (!(await this.adapter.exists(mediaPath))) return false;
    const referenced = await this.adapter.isAttachmentReferencedElsewhere(
      mediaPath,
      excludeMomentPath
    );
    if (referenced) {
      return false;
    }
    await this.adapter.remove(mediaPath);
    return true;
  }
}

function extractImageExtension(filename: string): string {
  const lower = filename.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot >= 0) {
    const ext = lower.slice(dot + 1);
    if (/^(jpe?g|png|webp|gif|heic|heif|avif)$/.test(ext)) {
      return ext === "jpeg" ? "jpg" : ext;
    }
  }
  return "jpg";
}
