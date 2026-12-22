export interface FinanceIconPreset {
  id: string;
  label: string;
  lucide: string;
}

export const FINANCE_LUCIDE_ICONS: FinanceIconPreset[] = [
  // Food & Drink
  { id: "utensils", label: "餐饮", lucide: "utensils" },
  { id: "coffee", label: "咖啡", lucide: "coffee" },
  { id: "cup-soda", label: "饮品", lucide: "cup-soda" },
  { id: "cake", label: "甜点", lucide: "cake" },
  { id: "wine", label: "聚餐", lucide: "wine" },
  { id: "apple", label: "水果", lucide: "apple" },
  // Transport & Travel
  { id: "car", label: "打车", lucide: "car" },
  { id: "bus", label: "公交", lucide: "bus" },
  { id: "train-front", label: "地铁", lucide: "train-front" },
  { id: "fuel", label: "加油", lucide: "fuel" },
  { id: "plane", label: "机票", lucide: "plane" },
  { id: "luggage", label: "旅行", lucide: "luggage" },
  // Shopping & Life
  { id: "shopping-bag", label: "购物", lucide: "shopping-bag" },
  { id: "shopping-cart", label: "超市", lucide: "shopping-cart" },
  { id: "shirt", label: "服饰", lucide: "shirt" },
  { id: "smartphone", label: "数码", lucide: "smartphone" },
  { id: "laptop", label: "电脑", lucide: "laptop" },
  { id: "package", label: "快递", lucide: "package" },
  // Home & Bills
  { id: "home", label: "房租", lucide: "home" },
  { id: "zap", label: "电费", lucide: "zap" },
  { id: "droplets", label: "水费", lucide: "droplets" },
  { id: "wifi", label: "网费", lucide: "wifi" },
  { id: "repeat", label: "订阅", lucide: "repeat" },
  { id: "wrench", label: "维修", lucide: "wrench" },
  // Fun, Health & Study
  { id: "gamepad-2", label: "游戏", lucide: "gamepad-2" },
  { id: "film", label: "电影", lucide: "film" },
  { id: "music", label: "音乐", lucide: "music" },
  { id: "heart-pulse", label: "医疗", lucide: "heart-pulse" },
  { id: "dumbbell", label: "健身", lucide: "dumbbell" },
  { id: "book-open", label: "学习", lucide: "book-open" },
  { id: "graduation-cap", label: "课程", lucide: "graduation-cap" },
  { id: "paw-print", label: "宠物", lucide: "paw-print" },
  // Social & Finance
  { id: "gift", label: "人情", lucide: "gift" },
  { id: "baby", label: "亲子", lucide: "baby" },
  { id: "banknote", label: "现金", lucide: "banknote" },
  { id: "landmark", label: "银行", lucide: "landmark" },
  { id: "credit-card", label: "信用卡", lucide: "credit-card" },
  { id: "wallet", label: "钱包", lucide: "wallet" },
  { id: "piggy-bank", label: "攒钱", lucide: "piggy-bank" },
  { id: "trending-up", label: "理财", lucide: "trending-up" },
  { id: "briefcase", label: "工资", lucide: "briefcase" },
  { id: "award", label: "奖金", lucide: "award" },
  { id: "sparkles", label: "副业", lucide: "sparkles" },
  { id: "coins", label: "硬币", lucide: "coins" }
];

export const FINANCE_EMOJI_ICONS: Array<{ emoji: string; label: string }> = [
  { emoji: "🍜", label: "餐饮" },
  { emoji: "☕", label: "咖啡" },
  { emoji: "🧋", label: "奶茶" },
  { emoji: "🍔", label: "快餐" },
  { emoji: "🍣", label: "日料" },
  { emoji: "🍎", label: "水果" },
  { emoji: "🚕", label: "打车" },
  { emoji: "🚇", label: "地铁" },
  { emoji: "⛽", label: "加油" },
  { emoji: "✈️", label: "旅行" },
  { emoji: "🛍️", label: "购物" },
  { emoji: "👕", label: "服饰" },
  { emoji: "📱", label: "数码" },
  { emoji: "💻", label: "电脑" },
  { emoji: "🏠", label: "房租" },
  { emoji: "⚡", label: "水电" },
  { emoji: "📶", label: "网费" },
  { emoji: "🎮", label: "游戏" },
  { emoji: "🎬", label: "电影" },
  { emoji: "🏥", label: "医疗" },
  { emoji: "🏋️", label: "健身" },
  { emoji: "📚", label: "学习" },
  { emoji: "🐱", label: "宠物" },
  { emoji: "🎁", label: "礼物" },
  { emoji: "🧧", label: "红包" },
  { emoji: "💳", label: "银行卡" },
  { emoji: "💵", label: "美元" },
  { emoji: "💴", label: "日元" },
  { emoji: "💰", label: "存款" },
  { emoji: "🏦", label: "银行" },
  { emoji: "📈", label: "股票" },
  { emoji: "🐷", label: "攒钱" }
];

export function isImageIcon(icon?: string): boolean {
  return Boolean(icon && icon.startsWith("data:image/"));
}

export function isEmojiIcon(icon?: string): boolean {
  return Boolean(icon && icon.startsWith("emoji:"));
}

export function extractEmoji(icon: string): string {
  return icon.slice(6);
}

export interface CompressedIconResult {
  dataUrl: string;
  format: string;
  bytes: number;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const idx = dataUrl.indexOf(",");
  if (idx === -1) return dataUrl.length;
  const payload = dataUrl.slice(idx + 1);
  if (dataUrl.slice(0, idx).includes(";base64")) {
    return Math.ceil((payload.length * 3) / 4);
  }
  return payload.length;
}

function hasTransparency(ctx: CanvasRenderingContext2D, size: number): boolean {
  try {
    const data = ctx.getImageData(0, 0, size, size).data;
    for (let i = 3; i < data.length; i += 4) {
      if ((data[i] ?? 255) < 250) return true;
    }
  } catch {
    return true;
  }
  return false;
}

function encodeSmallestFromCanvas(canvas: HTMLCanvasElement, opaque: boolean): CompressedIconResult {
  const tryMime = (mime: string, quality?: number): string | null => {
    try {
      const url = quality !== undefined ? canvas.toDataURL(mime, quality) : canvas.toDataURL(mime);
      if (url.startsWith(`data:${mime}`)) return url;
    } catch {
      // format unsupported on this WebView
    }
    return null;
  };

  const candidates: Array<{ format: string; dataUrl: string }> = [];
  const avif = tryMime("image/avif", 0.6);
  if (avif) candidates.push({ format: "AVIF", dataUrl: avif });

  const webp = tryMime("image/webp", 0.72);
  if (webp) candidates.push({ format: "WebP", dataUrl: webp });

  if (opaque) {
    const jpeg = tryMime("image/jpeg", 0.75);
    if (jpeg) candidates.push({ format: "JPEG", dataUrl: jpeg });
  }

  const png = tryMime("image/png");
  if (png) candidates.push({ format: "PNG", dataUrl: png });

  candidates.sort((a, b) => a.dataUrl.length - b.dataUrl.length);
  let best = candidates[0] ?? { format: "PNG", dataUrl: canvas.toDataURL("image/png") };

  // Extra pass if still > 4.5KB
  if (estimateDataUrlBytes(best.dataUrl) > 4500) {
    const tighter =
      tryMime("image/avif", 0.45) ??
      tryMime("image/webp", 0.52) ??
      (opaque ? tryMime("image/jpeg", 0.58) : null);
    if (tighter && tighter.length < best.dataUrl.length) {
      const fmt = tighter.startsWith("data:image/avif")
        ? "AVIF"
        : tighter.startsWith("data:image/webp")
          ? "WebP"
          : "JPEG";
      best = { format: fmt, dataUrl: tighter };
    }
  }

  return {
    dataUrl: best.dataUrl,
    format: best.format,
    bytes: estimateDataUrlBytes(best.dataUrl)
  };
}

/**
 * Compresses an uploaded image File into the smallest possible 64x64 icon data URL
 * (automatically testing AVIF / WebP / JPEG / PNG and picking the smallest format).
 */
export function compressImageFileToIcon(file: File, size = 64): Promise<CompressedIconResult> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const rawDataUrl = String(reader.result || "");
      const svgBytes = file.type === "image/svg+xml" ? estimateDataUrlBytes(rawDataUrl) : Infinity;

      const img = new Image();
      img.onerror = () => {
        if (file.type === "image/svg+xml") {
          resolve({ dataUrl: rawDataUrl, format: "SVG", bytes: svgBytes });
          return;
        }
        reject(new Error("解析图片失败"));
      };
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve({ dataUrl: rawDataUrl, format: "IMG", bytes: estimateDataUrlBytes(rawDataUrl) });
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        const minSide = Math.min(img.width || size, img.height || size);
        const sx = ((img.width || size) - minSide) / 2;
        const sy = ((img.height || size) - minSide) / 2;
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

        const opaque = !hasTransparency(ctx, size);
        const bestRaster = encodeSmallestFromCanvas(canvas, opaque);
        if (svgBytes < bestRaster.bytes && svgBytes <= 4096) {
          resolve({ dataUrl: rawDataUrl, format: "SVG", bytes: svgBytes });
          return;
        }
        resolve(bestRaster);
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Compresses a receipt/invoice photo (max 1280px, WebP/JPEG) into binary bytes
 * ready to be written into the Vault (Nexus/Finance/Receipts/...).
 */
export function compressReceiptImage(
  file: File,
  maxSide = 1280
): Promise<{ bytes: ArrayBuffer; ext: "webp" | "jpg" }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("解析图片失败"));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas unavailable"));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);

        const toBlob = (mime: string, q: number) =>
          new Promise<Blob | null>((res) => canvas.toBlob((b) => res(b), mime, q));

        void (async () => {
          const webp = await toBlob("image/webp", 0.78);
          if (webp && webp.type === "image/webp") {
            resolve({ bytes: await webp.arrayBuffer(), ext: "webp" });
            return;
          }
          const jpg = await toBlob("image/jpeg", 0.8);
          if (jpg) {
            resolve({ bytes: await jpg.arrayBuffer(), ext: "jpg" });
            return;
          }
          reject(new Error("压缩失败"));
        })();
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}
