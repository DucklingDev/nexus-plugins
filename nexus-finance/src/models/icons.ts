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

/**
 * Compresses an uploaded image File into a lightweight 96x96 data URL (<10KB)
 * so it syncs cleanly via Nexus SDK JSON and renders in both Obsidian & Web Console.
 */
export function compressImageFileToIconDataUrl(file: File, size = 96): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      // Keep tiny SVGs as-is if under 16KB
      if (file.type === "image/svg+xml" && dataUrl.length < 16_000) {
        resolve(dataUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error("解析图片失败"));
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        // Center-crop square
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const webp = canvas.toDataURL("image/webp", 0.82);
        if (webp.startsWith("data:image/webp")) {
          resolve(webp);
        } else {
          resolve(canvas.toDataURL("image/png"));
        }
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}
