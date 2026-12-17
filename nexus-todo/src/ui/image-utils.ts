import { type App, TFile } from "obsidian";

export function resolveVaultImageUrl(app: App, vaultPath: string): string {
  const file = app.vault.getAbstractFileByPath(vaultPath);
  if (file instanceof TFile) {
    return app.vault.getResourcePath(file);
  }
  return app.vault.adapter.getResourcePath(vaultPath);
}

const blobCache = new Map<string, string>();
const inflightBlobs = new Map<string, Promise<string | null>>();

function guessMime(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "webp") return "image/webp";
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "avif") return "image/avif";
  return "image/jpeg";
}

function loadResilientBlobUrl(app: App, vaultPath: string): Promise<string | null> {
  const cached = blobCache.get(vaultPath);
  if (cached) return Promise.resolve(cached);

  const existing = inflightBlobs.get(vaultPath);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    try {
      const exists =
        app.vault.getAbstractFileByPath(vaultPath) instanceof TFile ||
        (await app.vault.adapter.exists(vaultPath));
      if (!exists) {
        const sdk = (window as unknown as {
          __NEXUS_SDK__?: { fileCache?: { download(p: string): Promise<void> } };
        }).__NEXUS_SDK__;
        await sdk?.fileCache?.download(vaultPath);
      }
      if (!(await app.vault.adapter.exists(vaultPath))) return null;
      const buf = await app.vault.adapter.readBinary(vaultPath);
      const url = URL.createObjectURL(new Blob([buf], { type: guessMime(vaultPath) }));
      blobCache.set(vaultPath, url);
      return url;
    } catch {
      return null;
    }
  })().finally(() => {
    inflightBlobs.delete(vaultPath);
  });

  inflightBlobs.set(vaultPath, task);
  return task;
}

export function attachResilientTaskImage(
  app: App,
  img: HTMLImageElement,
  vaultPath: string,
  onResolved?: (url: string) => void
): void {
  const cached = blobCache.get(vaultPath);
  img.src = cached ?? resolveVaultImageUrl(app, vaultPath);

  let recovered = false;
  const recover = () => {
    if (recovered) return;
    recovered = true;
    void loadResilientBlobUrl(app, vaultPath).then((url) => {
      if (!url) return;
      img.src = url;
      onResolved?.(url);
    });
  };

  img.addEventListener("error", recover, { once: true });
  if (!cached && !(app.vault.getAbstractFileByPath(vaultPath) instanceof TFile)) {
    recover();
  }
}

async function ensureDir(app: App, dir: string): Promise<void> {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!(await app.vault.adapter.exists(cur))) {
      await app.vault.adapter.mkdir(cur);
    }
  }
}

async function compressIfNeeded(file: File): Promise<{ data: ArrayBuffer; ext: string }> {
  const raw = await file.arrayBuffer();
  const mime = (file.type || "").toLowerCase();
  if (mime === "image/gif" || file.name.toLowerCase().endsWith(".gif")) {
    return { data: raw, ext: "gif" };
  }

  try {
    const blobUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("image load failed"));
        el.src = blobUrl;
      });
      const maxDim = 1920;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { data: raw, ext: guessExt(file) };
      ctx.drawImage(img, 0, 0, width, height);

      const encoded = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/webp", 0.84)
      );
      if (encoded && encoded.size > 0 && encoded.size < raw.byteLength) {
        return { data: await encoded.arrayBuffer(), ext: "webp" };
      }
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch {
    // Fallback to original bytes
  }
  return { data: raw, ext: guessExt(file) };
}

function guessExt(file: File): string {
  const nameExt = file.name.split(".").pop()?.toLowerCase();
  if (nameExt && /^(png|jpe?g|webp|gif|bmp|avif)$/.test(nameExt)) {
    return nameExt === "jpeg" ? "jpg" : nameExt;
  }
  if (file.type.includes("png")) return "png";
  if (file.type.includes("webp")) return "webp";
  return "jpg";
}

export async function saveTaskImageToVault(app: App, file: File): Promise<string> {
  const now = new Date();
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const dir = `Nexus/Todo/Attachments/${y}/${m}`;
  await ensureDir(app, dir);

  const { data, ext } = await compressIfNeeded(file);
  const rand = Math.random().toString(36).slice(2, 8);
  const targetPath = `${dir}/${Date.now()}-${rand}.${ext}`;
  await app.vault.adapter.writeBinary(targetPath, data);
  return targetPath;
}

export function openTodoImageLightbox(urls: string[], startIndex = 0): void {
  if (urls.length === 0) return;
  let index = Math.max(0, Math.min(startIndex, urls.length - 1));

  const overlay = document.createElement("div");
  overlay.className = "nt-lightbox";

  const img = document.createElement("img");
  img.className = "nt-lightbox-img";
  overlay.append(img);

  const counter = document.createElement("div");
  counter.className = "nt-lightbox-counter";
  overlay.append(counter);

  const close = () => {
    window.removeEventListener("keydown", onKey);
    overlay.remove();
  };

  const render = () => {
    img.src = urls[index]!;
    counter.textContent = urls.length > 1 ? `${index + 1} / ${urls.length}` : "";
    counter.style.display = urls.length > 1 ? "block" : "none";
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft" && urls.length > 1) {
      index = (index - 1 + urls.length) % urls.length;
      render();
    } else if (e.key === "ArrowRight" && urls.length > 1) {
      index = (index + 1) % urls.length;
      render();
    }
  };

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay || e.target === img) close();
  });

  window.addEventListener("keydown", onKey);
  render();
  document.body.append(overlay);
}
