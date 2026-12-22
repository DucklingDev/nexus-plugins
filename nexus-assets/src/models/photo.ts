export interface ProcessedAssetPhoto {
  bytes: ArrayBuffer;
  ext: "webp" | "jpg";
  thumbDataUrl: string;
}

/**
 * Compresses an uploaded/pasted item photo into:
 * 1. A crisp high-res WebP/JPEG (max 1200px) to store in Vault (Nexus/Assets/Photos/...)
 * 2. A tiny 240px WebP/JPEG thumbnail (~4-8KB) so cards render instantly on mobile & Web Console.
 */
export function processAssetPhoto(file: File): Promise<ProcessedAssetPhoto> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("解析图片失败"));
      img.onload = () => {
        const iw = img.width || 1;
        const ih = img.height || 1;

        // 1. High-res photo
        const hiScale = Math.min(1, 1200 / Math.max(iw, ih));
        const hw = Math.max(1, Math.round(iw * hiScale));
        const hh = Math.max(1, Math.round(ih * hiScale));
        const hiCanvas = document.createElement("canvas");
        hiCanvas.width = hw;
        hiCanvas.height = hh;
        const hiCtx = hiCanvas.getContext("2d");
        if (!hiCtx) {
          reject(new Error("Canvas unavailable"));
          return;
        }
        hiCtx.imageSmoothingEnabled = true;
        hiCtx.imageSmoothingQuality = "high";
        hiCtx.drawImage(img, 0, 0, hw, hh);

        // 2. Compact 240px thumbnail (4:3 or natural aspect)
        const thScale = Math.min(1, 240 / Math.max(iw, ih));
        const tw = Math.max(1, Math.round(iw * thScale));
        const th = Math.max(1, Math.round(ih * thScale));
        const thCanvas = document.createElement("canvas");
        thCanvas.width = tw;
        thCanvas.height = th;
        const thCtx = thCanvas.getContext("2d");
        if (thCtx) {
          thCtx.imageSmoothingEnabled = true;
          thCtx.imageSmoothingQuality = "high";
          thCtx.drawImage(img, 0, 0, tw, th);
        }
        let thumbDataUrl = thCanvas.toDataURL("image/webp", 0.7);
        if (!thumbDataUrl.startsWith("data:image/webp")) {
          thumbDataUrl = thCanvas.toDataURL("image/jpeg", 0.72);
        }

        const toBlob = (mime: string, q: number) =>
          new Promise<Blob | null>((res) => hiCanvas.toBlob((b) => res(b), mime, q));

        void (async () => {
          const webp = await toBlob("image/webp", 0.82);
          if (webp && webp.type === "image/webp") {
            resolve({ bytes: await webp.arrayBuffer(), ext: "webp", thumbDataUrl });
            return;
          }
          const jpg = await toBlob("image/jpeg", 0.84);
          if (jpg) {
            resolve({ bytes: await jpg.arrayBuffer(), ext: "jpg", thumbDataUrl });
            return;
          }
          reject(new Error("图片压缩失败"));
        })();
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}
