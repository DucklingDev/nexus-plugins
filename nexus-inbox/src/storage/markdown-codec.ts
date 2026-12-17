import type { MomentLocation, MomentRecord } from "../models/moment";

/**
 * Serializes a MomentRecord into a human-readable Obsidian Markdown file with YAML frontmatter.
 * Follows Section 4.2: omits location fields when absent, omits media when empty.
 */
export function serializeMomentMarkdown(moment: MomentRecord): string {
  const lines: string[] = [
    "---",
    "nexus_type: inbox-moment",
    `nexus_id: ${yamlString(moment.id)}`,
    `created_at: ${yamlString(moment.createdAt)}`,
    `updated_at: ${yamlString(moment.updatedAt)}`
  ];

  if (moment.location) {
    const loc = moment.location;
    if (loc.name && loc.name.trim()) {
      lines.push(`location_name: ${yamlString(loc.name.trim())}`);
    }
    if (typeof loc.latitude === "number" && Number.isFinite(loc.latitude)) {
      lines.push(`latitude: ${Number(loc.latitude.toFixed(6))}`);
    }
    if (typeof loc.longitude === "number" && Number.isFinite(loc.longitude)) {
      lines.push(`longitude: ${Number(loc.longitude.toFixed(6))}`);
    }
    if (typeof loc.accuracyMeters === "number" && Number.isFinite(loc.accuracyMeters)) {
      lines.push(`location_accuracy_m: ${Math.round(loc.accuracyMeters)}`);
    }
    if (loc.source) {
      lines.push(`location_source: ${yamlString(loc.source)}`);
    }
  }

  if (moment.media.length > 0) {
    lines.push("media:");
    for (const p of moment.media) {
      lines.push(`  - ${yamlString(p)}`);
    }
  }

  if (moment.tags.length > 0) {
    lines.push("tags:");
    for (const t of moment.tags) {
      lines.push(`  - ${yamlString(t)}`);
    }
  }

  lines.push("---", "");
  if (moment.content.trim().length > 0) {
    lines.push(moment.content.trimEnd(), "");
  }
  return lines.join("\n");
}

/**
 * Parses a Vault Markdown file into a MomentRecord if it has `nexus_type: inbox-moment`.
 * Returns null for non-moment markdown files.
 */
export function parseMomentMarkdown(filePath: string, raw: string): MomentRecord | null {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;

  const endIdx = normalized.indexOf("\n---\n", 4);
  const endIdxEOF = endIdx < 0 && normalized.endsWith("\n---") ? normalized.length - 4 : -1;
  const splitIdx = endIdx >= 0 ? endIdx : endIdxEOF;
  if (splitIdx < 0) return null;

  const fmBlock = normalized.slice(4, splitIdx);
  const body = endIdx >= 0 ? normalized.slice(endIdx + 5).trim() : "";

  const scalars = new Map<string, string>();
  const lists = new Map<string, string[]>();
  let currentListKey: string | null = null;

  for (const line of fmBlock.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (line.startsWith("  - ") || line.startsWith("- ")) {
      if (currentListKey) {
        const val = unquoteYaml(trimmed.slice(2).trim());
        const arr = lists.get(currentListKey) ?? [];
        if (val) arr.push(val);
        lists.set(currentListKey, arr);
      }
      continue;
    }

    currentListKey = null;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const rest = line.slice(colon + 1).trim();

    if (rest === "") {
      currentListKey = key;
      lists.set(key, []);
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      const arr = inner
        ? inner
            .split(",")
            .map((s) => unquoteYaml(s.trim()))
            .filter(Boolean)
        : [];
      lists.set(key, arr);
    } else {
      scalars.set(key, unquoteYaml(rest));
    }
  }

  if (scalars.get("nexus_type") !== "inbox-moment") {
    return null;
  }

  const id = scalars.get("nexus_id") || filePath;
  const createdAt = scalars.get("created_at") || new Date().toISOString();
  const updatedAt = scalars.get("updated_at") || createdAt;

  const locName = scalars.get("location_name");
  const latStr = scalars.get("latitude");
  const lngStr = scalars.get("longitude");
  const accStr = scalars.get("location_accuracy_m");
  const locSource = scalars.get("location_source");

  let location: MomentLocation | undefined;
  if (locName || latStr || lngStr) {
    location = {
      name: locName || undefined,
      latitude: latStr !== undefined ? Number(latStr) : undefined,
      longitude: lngStr !== undefined ? Number(lngStr) : undefined,
      accuracyMeters: accStr !== undefined ? Number(accStr) : undefined,
      source: locSource === "gps" || locSource === "manual" ? locSource : undefined
    };
  }

  return {
    id,
    filePath,
    content: body,
    createdAt,
    updatedAt,
    location,
    media: lists.get("media") ?? [],
    tags: lists.get("tags") ?? []
  };
}

function yamlString(val: string): string {
  return JSON.stringify(val);
}

function unquoteYaml(raw: string): string {
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    if (raw.startsWith('"')) {
      try {
        return JSON.parse(raw) as string;
      } catch {
        return raw.slice(1, -1);
      }
    }
    return raw.slice(1, -1);
  }
  return raw;
}
