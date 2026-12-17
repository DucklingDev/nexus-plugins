import { safeLogOrigin } from "./url";

export interface PageMetadata {
  title: string;
  faviconUrl: string;
  fetched: boolean;
}

export type HtmlFetcher = (url: string) => Promise<string>;

/**
 * Extracts webpage title and favicon URL from HTML without fetching body content or screenshots.
 * Never throws: falls back to domain title and /favicon.ico if network request fails.
 */
export async function fetchPageMetadata(
  url: string,
  fetcher: HtmlFetcher
): Promise<PageMetadata> {
  const parsed = new URL(url);
  const fallbackTitle = parsed.hostname.replace(/^www\./, "");
  const fallbackFavicon = `${parsed.origin}/favicon.ico`;

  try {
    const html = await fetcher(url);
    const title = extractTitleFromHtml(html) || fallbackTitle;
    const faviconUrl = extractFaviconFromHtml(html, parsed.origin, url) || fallbackFavicon;
    return {
      title,
      faviconUrl,
      fetched: true
    };
  } catch {
    console.debug(`[Nexus Bookmarks] Metadata fetch fallback for ${safeLogOrigin(url)}`);
    return {
      title: fallbackTitle,
      faviconUrl: fallbackFavicon,
      fetched: false
    };
  }
}

export function extractTitleFromHtml(html: string): string {
  // 1. Prefer <title>...</title>
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch?.[1]) {
    const cleaned = decodeHtmlEntities(titleMatch[1].replace(/\s+/g, " ").trim());
    if (cleaned) return cleaned;
  }

  // 2. Fallback to Open Graph <meta property="og:title" content="...">
  const ogMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["'][^>]*>/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["'][^>]*>/i);
  if (ogMatch?.[1]) {
    const cleaned = decodeHtmlEntities(ogMatch[1].replace(/\s+/g, " ").trim());
    if (cleaned) return cleaned;
  }

  return "";
}

export function extractFaviconFromHtml(html: string, origin: string, pageUrl: string): string {
  const linkRegex = /<link\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  let candidateHref = "";

  while ((match = linkRegex.exec(html)) !== null) {
    const tag = match[0];
    const relMatch = tag.match(/\brel=["']([^"']+)["']/i);
    if (!relMatch?.[1]) continue;
    const rel = relMatch[1].toLowerCase();
    if (
      rel === "icon" ||
      rel === "shortcut icon" ||
      rel.split(/\s+/).includes("icon") ||
      rel === "apple-touch-icon"
    ) {
      const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
      if (hrefMatch?.[1]) {
        candidateHref = hrefMatch[1].trim();
        if (rel === "icon" || rel === "shortcut icon") {
          break;
        }
      }
    }
  }

  if (!candidateHref) {
    return `${origin}/favicon.ico`;
  }

  try {
    const resolved = new URL(candidateHref, pageUrl);
    if (resolved.protocol === "http:" || resolved.protocol === "https:") {
      return resolved.toString();
    }
  } catch {
    // ignore invalid href
  }
  return `${origin}/favicon.ico`;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ");
}
