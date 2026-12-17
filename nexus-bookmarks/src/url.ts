export interface ParsedUrlResult {
  ok: true;
  url: string;
  canonicalKey: string;
  hostname: string;
  origin: string;
}

export interface ParsedUrlError {
  ok: false;
  error: string;
}

/**
 * Validates and normalizes user-provided URLs.
 * - Strictly allows only http:// and https:// protocols.
 * - Rejects javascript:, file:, data:, vbscript:, etc.
 */
export function validateBookmarkUrl(rawInput: string): ParsedUrlResult | ParsedUrlError {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入网址" };
  }

  // Reject explicit non-http(s) schemes before adding default https://
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  let candidate = trimmed;
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme !== "http" && scheme !== "https") {
      return { ok: false, error: `不支持的协议 "${scheme}:"，仅允许 HTTP 或 HTTPS 网址` };
    }
  } else {
    candidate = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "网址格式无效，请检查后重试" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "仅允许 HTTP 或 HTTPS 网址" };
  }

  if (!parsed.hostname || !parsed.hostname.includes(".")) {
    // Allow localhost explicitly for self-hosted/local tools
    if (parsed.hostname !== "localhost") {
      return { ok: false, error: "请输入有效的域名或网址" };
    }
  }

  const normalized = parsed.toString();
  const canonicalKey = buildCanonicalUrlKey(parsed);

  return {
    ok: true,
    url: normalized,
    canonicalKey,
    hostname: parsed.hostname.replace(/^www\./, ""),
    origin: parsed.origin
  };
}

/**
 * Canonical comparison key for duplicate detection (case-insensitive host, ignores trailing slash on path).
 */
export function buildCanonicalUrlKey(url: URL): string {
  const host = url.host.toLowerCase();
  const path = url.pathname.replace(/\/+$/, "") || "";
  return `${url.protocol}//${host}${path}${url.search}`;
}

export function getCanonicalKeyFromString(rawUrl: string): string {
  try {
    return buildCanonicalUrlKey(new URL(rawUrl));
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function extractDomainLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

/**
 * Returns only origin for safe logging without leaking query parameters or tokens.
 */
export function safeLogOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return "[invalid-url]";
  }
}
