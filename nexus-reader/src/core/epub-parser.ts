import { unzipSync } from "fflate";

export interface EpubChapter {
  index: number;
  id: string;
  href: string;
  title: string;
  html: string;
  css: string;
}

export interface ParsedEpubBook {
  title: string;
  author: string;
  chapters: EpubChapter[];
  /** On-demand extraction of binary resources (images) for the currently visible chapter */
  extractResources(paths: Iterable<string>): Record<string, Uint8Array>;
  opfDir: string;
}

function decodeText(bytes: Uint8Array | undefined): string {
  if (!bytes) return "";
  return new TextDecoder("utf-8").decode(bytes);
}

function normalizeZipPath(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

function dirname(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(0, idx) : "";
}

export function resolveRelativePath(baseDir: string, href: string): string {
  const cleanHref = href.split("#")[0]!.split("?")[0]!;
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // keep raw
  }
  if (!baseDir) return normalizeZipPath(decoded);
  return normalizeZipPath(`${baseDir}/${decoded}`);
}

function extractAttr(tag: string, attr: string): string {
  const regex = new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = tag.match(regex);
  return (m?.[1] ?? m?.[2] ?? "").trim();
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function parseNcxToc(ncxXml: string, ncxDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const navRegex = /<navPoint\b[^>]*>([\s\S]*?)<\/navPoint>/gi;
  let m: RegExpExecArray | null;
  while ((m = navRegex.exec(ncxXml)) !== null) {
    const block = m[1] ?? "";
    const labelMatch = block.match(/<text[^>]*>([\s\S]*?)<\/text>/i);
    const contentMatch = block.match(/<content\b[^>]*>/i);
    if (!labelMatch || !contentMatch) continue;
    const src = extractAttr(contentMatch[0], "src");
    const label = stripTags(labelMatch[1] ?? "");
    if (src && label) {
      const resolved = resolveRelativePath(ncxDir, src);
      if (!map.has(resolved)) map.set(resolved, label);
    }
  }
  return map;
}

function parseNavXhtmlToc(navHtml: string, navDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRegex.exec(navHtml)) !== null) {
    const href = extractAttr(m[1] ?? "", "href");
    const label = stripTags(m[2] ?? "");
    if (href && label) {
      const resolved = resolveRelativePath(navDir, href);
      if (!map.has(resolved)) map.set(resolved, label);
    }
  }
  return map;
}

function scopeCssRules(rawCss: string): string {
  // Strip @import / @charset / @page / @font-face blocks that can break WebView or leak globally
  const cleaned = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@(import|charset)\b[^;]*;/gi, "")
    .replace(/@(page|font-face)\b[^{]*\{[^{}]*\}/gi, "");

  return cleaned.replace(/(^|[}\n])\s*([^{}@]+?)\s*\{([^{}]*)\}/g, (_match, prefix, selectorList, body) => {
    // Strip fixed black text / white background so dark mode stays readable
    const safeBody = String(body)
      .replace(/\bcolor\s*:\s*(?:#000(?:000)?|black|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))\s*;?/gi, "")
      .replace(/\bbackground(?:-color)?\s*:\s*(?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))\s*;?/gi, "");

    const scopedSelectors = String(selectorList)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        if (/^(html|body)$/i.test(s)) return ".nr-epub-article";
        return `.nr-epub-article ${s.replace(/^(html|body)\s+/i, "")}`;
      })
      .join(", ");

    if (!scopedSelectors || !safeBody.trim()) return String(prefix);
    return `${prefix}\n${scopedSelectors} { ${safeBody} }`;
  });
}

/**
 * Extracts body innerHTML and scoped CSS cleanly while stripping scripts.
 */
function extractChapterContent(
  xhtml: string,
  chapterDir: string,
  files: Record<string, Uint8Array>
): { title: string; body: string; css: string } {
  const titleMatch = xhtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = xhtml.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
  const title = stripTags(h1Match?.[1] ?? titleMatch?.[1] ?? "");

  const cssChunks: string[] = [];
  const linkRegex = /<link\b[^>]*>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRegex.exec(xhtml)) !== null) {
    const rel = extractAttr(lm[0], "rel").toLowerCase();
    const href = extractAttr(lm[0], "href");
    if (href && (rel.includes("stylesheet") || href.toLowerCase().endsWith(".css"))) {
      const cssPath = resolveRelativePath(chapterDir, href);
      const rawCss = decodeText(files[cssPath]);
      if (rawCss) cssChunks.push(scopeCssRules(rawCss));
    }
  }
  const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let st: RegExpExecArray | null;
  while ((st = styleRegex.exec(xhtml)) !== null) {
    if (st[1]) cssChunks.push(scopeCssRules(st[1]));
  }

  const bodyMatch = xhtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const rawBody = bodyMatch?.[1] ?? xhtml;
  const sanitized = rawBody
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<link\b[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");

  return { title, body: sanitized, css: cssChunks.join("\n") };
}

export function parseEpubBytes(buffer: ArrayBuffer, fallbackTitle = "未命名电子书"): ParsedEpubBook {
  const zipBytes = new Uint8Array(buffer);
  // Only decompress text/markup/CSS upfront — skip heavy embedded images/fonts until a chapter actually needs them
  // so 40MB+ illustrated EPUBs open instantly without mobile WebView OOM crashes.
  const rawFiles = unzipSync(zipBytes, {
    filter: (file) => /\.(xml|opf|ncx|x?html?|css)$/i.test(file.name)
  });
  const files: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(rawFiles)) {
    files[normalizeZipPath(k)] = v;
  }

  // 1. Locate OPF path from META-INF/container.xml
  const containerXml = decodeText(files["META-INF/container.xml"]);
  const rootfileMatch = containerXml.match(/<rootfile\b[^>]*>/i);
  const opfPath = rootfileMatch
    ? normalizeZipPath(extractAttr(rootfileMatch[0], "full-path"))
    : Object.keys(files).find((k) => k.toLowerCase().endsWith(".opf")) ?? "";

  if (!opfPath || !files[opfPath]) {
    throw new Error("无效的 EPUB 文件：未找到 content.opf");
  }

  const opfDir = dirname(opfPath);
  const opfXml = decodeText(files[opfPath]);

  const titleMatch = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
  const authorMatch = opfXml.match(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i);
  const title = stripTags(titleMatch?.[1] ?? "") || fallbackTitle;
  const author = stripTags(authorMatch?.[1] ?? "");

  // 2. Parse manifest items
  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  const itemRegex = /<item\b[^>]*>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRegex.exec(opfXml)) !== null) {
    const id = extractAttr(im[0], "id");
    const href = extractAttr(im[0], "href");
    const mediaType = extractAttr(im[0], "media-type");
    const properties = extractAttr(im[0], "properties");
    if (id && href) {
      manifest.set(id, { href, mediaType, properties });
    }
  }

  // 3. Parse TOC (EPUB3 nav or EPUB2 ncx)
  const tocTitles = new Map<string, string>();
  for (const item of manifest.values()) {
    if (item.properties.includes("nav")) {
      const navPath = resolveRelativePath(opfDir, item.href);
      const navHtml = decodeText(files[navPath]);
      for (const [k, v] of parseNavXhtmlToc(navHtml, dirname(navPath))) {
        tocTitles.set(k, v);
      }
    }
  }
  if (tocTitles.size === 0) {
    for (const item of manifest.values()) {
      if (item.mediaType.includes("dtbncx") || item.href.toLowerCase().endsWith(".ncx")) {
        const ncxPath = resolveRelativePath(opfDir, item.href);
        const ncxXml = decodeText(files[ncxPath]);
        for (const [k, v] of parseNcxToc(ncxXml, dirname(ncxPath))) {
          tocTitles.set(k, v);
        }
      }
    }
  }

  // 4. Parse spine order
  const chapters: EpubChapter[] = [];
  const itemrefRegex = /<itemref\b[^>]*>/gi;
  let sm: RegExpExecArray | null;
  let idx = 0;
  while ((sm = itemrefRegex.exec(opfXml)) !== null) {
    const idref = extractAttr(sm[0], "idref");
    const entry = manifest.get(idref);
    if (!entry) continue;
    const fullPath = resolveRelativePath(opfDir, entry.href);
    const bytes = files[fullPath];
    if (!bytes) continue;
    const { title: bodyTitle, body, css } = extractChapterContent(decodeText(bytes), dirname(fullPath), files);
    const chapterTitle = tocTitles.get(fullPath) || bodyTitle || `第 ${idx + 1} 章`;
    chapters.push({
      index: idx,
      id: idref,
      href: fullPath,
      title: chapterTitle,
      html: body,
      css
    });
    idx++;
  }

  if (chapters.length === 0) {
    throw new Error("未能从 EPUB 中解析出可阅读的章节");
  }

  const extractResources = (paths: Iterable<string>): Record<string, Uint8Array> => {
    const wanted = new Set<string>();
    for (const p of paths) {
      if (p) wanted.add(normalizeZipPath(p));
    }
    if (wanted.size === 0) return {};
    const extracted = unzipSync(zipBytes, {
      filter: (file) => wanted.has(normalizeZipPath(file.name))
    });
    const out: Record<string, Uint8Array> = {};
    for (const [k, v] of Object.entries(extracted)) {
      out[normalizeZipPath(k)] = v;
    }
    return out;
  };

  return { title, author, chapters, extractResources, opfDir };
}

export interface ExtractedEpubCover {
  title: string;
  data: Uint8Array;
  ext: string;
}

function extFromMediaTypeOrHref(mediaType: string, href: string): string {
  const mt = mediaType.toLowerCase();
  if (mt.includes("png")) return "png";
  if (mt.includes("webp")) return "webp";
  if (mt.includes("gif")) return "gif";
  if (mt.includes("svg")) return "svg";
  const ext = href.split(".").pop()?.toLowerCase();
  if (ext && /^(png|jpe?g|webp|gif|svg)$/.test(ext)) {
    return ext === "jpeg" ? "jpg" : ext;
  }
  return "jpg";
}

/**
 * Extracts the cover image (and metadata title) from an EPUB2/EPUB3 archive.
 * Supports EPUB3 `properties="cover-image"`, EPUB2 `<meta name="cover">`, and common cover filenames.
 */
export function extractEpubCover(buffer: ArrayBuffer): ExtractedEpubCover | null {
  try {
    const rawFiles = unzipSync(new Uint8Array(buffer));
    const files: Record<string, Uint8Array> = {};
    for (const [k, v] of Object.entries(rawFiles)) {
      files[normalizeZipPath(k)] = v;
    }

    const containerXml = decodeText(files["META-INF/container.xml"]);
    const rootfileMatch = containerXml.match(/<rootfile\b[^>]*>/i);
    const opfPath = rootfileMatch
      ? normalizeZipPath(extractAttr(rootfileMatch[0], "full-path"))
      : Object.keys(files).find((k) => k.toLowerCase().endsWith(".opf")) ?? "";
    if (!opfPath || !files[opfPath]) return null;

    const opfDir = dirname(opfPath);
    const opfXml = decodeText(files[opfPath]);
    const titleMatch = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
    const title = stripTags(titleMatch?.[1] ?? "");

    const manifest: Array<{ id: string; href: string; mediaType: string; properties: string }> = [];
    const itemRegex = /<item\b[^>]*>/gi;
    let im: RegExpExecArray | null;
    while ((im = itemRegex.exec(opfXml)) !== null) {
      const id = extractAttr(im[0], "id");
      const href = extractAttr(im[0], "href");
      const mediaType = extractAttr(im[0], "media-type");
      const properties = extractAttr(im[0], "properties");
      if (id && href) manifest.push({ id, href, mediaType, properties });
    }

    const byId = new Map(manifest.map((m) => [m.id, m]));
    const isImage = (m: { mediaType: string; href: string }) =>
      m.mediaType.toLowerCase().startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(m.href);

    // 1. EPUB3 cover-image property
    let picked = manifest.find((m) => m.properties.toLowerCase().includes("cover-image") && isImage(m));

    // 2. EPUB2 <meta name="cover" content="..."/>
    if (!picked) {
      const metaRegex = /<meta\b[^>]*>/gi;
      let mm: RegExpExecArray | null;
      while ((mm = metaRegex.exec(opfXml)) !== null) {
        const name = extractAttr(mm[0], "name").toLowerCase();
        const content = extractAttr(mm[0], "content");
        if (name === "cover" && content) {
          const candidate = byId.get(content);
          if (candidate && isImage(candidate)) {
            picked = candidate;
            break;
          }
          // Some EPUBs put the href directly in content
          const byHref = manifest.find((m) => m.href === content && isImage(m));
          if (byHref) {
            picked = byHref;
            break;
          }
        }
      }
    }

    // 3. Heuristic: image item whose id or href contains "cover"
    if (!picked) {
      picked = manifest.find(
        (m) => isImage(m) && (/cover/i.test(m.id) || /(?:^|\/)cover[^/]*\.(png|jpe?g|webp|gif)$/i.test(m.href))
      );
    }

    if (!picked) return null;
    const coverZipPath = resolveRelativePath(opfDir, picked.href);
    const bytes = files[coverZipPath];
    if (!bytes || bytes.byteLength === 0) return null;

    return {
      title,
      data: bytes,
      ext: extFromMediaTypeOrHref(picked.mediaType, picked.href)
    };
  } catch {
    return null;
  }
}
