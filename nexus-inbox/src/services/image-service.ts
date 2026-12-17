export interface ImageCompressionOptions {
  enabled: boolean;
  maxDimension: number; // e.g. 1920
  quality: number; // 0.1 - 1.0, e.g. 0.82
}

export interface CompressedImageResult {
  name: string;
  data: ArrayBuffer;
  originalBytes: number;
  compressedBytes: number;
  wasCompressed: boolean;
}

/**
 * Cross-platform client-side image compression using standard Canvas API (Desktop & Mobile).
 * - Keeps GIF animations untouched.
 * - Resizes longest edge to maxDimension (preserving aspect ratio).
 * - Encodes as WebP (with JPEG fallback) and strips EXIF metadata automatically.
 * - Falls back to original bytes if compression fails or doesn't reduce size.
 */
export async function compressImageFile(
  file: File,
  opts: ImageCompressionOptions
): Promise<CompressedImageResult> {
  const originalData = await file.arrayBuffer();
  const originalBytes = originalData.byteLength;
  const fallbackName = file.name || "photo.jpg";

  if (!opts.enabled || file.type === "image/gif" || fallbackName.toLowerCase().endsWith(".gif")) {
    return {
      name: fallbackName,
      data: originalData,
      originalBytes,
      compressedBytes: originalBytes,
      wasCompressed: false
    };
  }

  if (typeof document === "undefined") {
    return {
      name: fallbackName,
      data: originalData,
      originalBytes,
      compressedBytes: originalBytes,
      wasCompressed: false
    };
  }

  try {
    const img = await loadHtmlImage(file);
    const { width, height } = computeTargetSize(img.naturalWidth, img.naturalHeight, opts.maxDimension);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, width, height);

    const quality = Math.max(0.3, Math.min(0.95, opts.quality));

    // Prefer WebP for best size/quality ratio; fall back to JPEG if WebView doesn't encode WebP
    let blob = await canvasToBlob(canvas, "image/webp", quality);
    let ext = "webp";
    if (!blob || blob.type !== "image/webp") {
      blob = await canvasToBlob(canvas, "image/jpeg", quality);
      ext = "jpg";
    }

    if (!blob || blob.size >= originalBytes) {
      return {
        name: fallbackName,
        data: originalData,
        originalBytes,
        compressedBytes: originalBytes,
        wasCompressed: false
      };
    }

    const compressedData = await blob.arrayBuffer();
    const nextName = replaceExtension(fallbackName, ext);

    return {
      name: nextName,
      data: compressedData,
      originalBytes,
      compressedBytes: compressedData.byteLength,
      wasCompressed: true
    };
  } catch {
    return {
      name: fallbackName,
      data: originalData,
      originalBytes,
      compressedBytes: originalBytes,
      wasCompressed: false
    };
  }
}

export function computeTargetSize(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(srcWidth, srcHeight);
  if (longest <= maxDimension) {
    return { width: srcWidth, height: srcHeight };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale))
  };
}

function loadHtmlImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function replaceExtension(filename: string, newExt: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot > 0) {
    return `${filename.slice(0, dot)}.${newExt}`;
  }
  return `${filename}.${newExt}`;
}
