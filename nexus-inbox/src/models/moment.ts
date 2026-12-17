export interface MomentLocation {
  name?: string;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  source?: "gps" | "manual";
}

export interface MomentRecord {
  id: string;
  filePath: string;
  content: string;
  createdAt: string; // ISO-8601 with local timezone offset, e.g. 2026-12-16T14:30:00+08:00
  updatedAt: string;
  location?: MomentLocation;
  media: string[]; // Vault-relative image paths
  tags: string[];
}

export interface ComposerDraft {
  content: string;
  location?: MomentLocation;
  tags: string[];
  updatedAt: number;
}

export type TimelineFilter = "all" | "photos" | "text" | "location";

export interface ArchiveDayNode {
  dateKey: string; // YYYY-MM-DD
  label: string; // e.g. 12月16日
  count: number;
}

export interface ArchiveMonthNode {
  monthKey: string; // YYYY-MM
  label: string; // e.g. 12月
  count: number;
  days: ArchiveDayNode[];
}

export interface ArchiveYearNode {
  year: string; // YYYY
  count: number;
  months: ArchiveMonthNode[];
}

export function generateMomentId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Formats a Date into ISO-8601 preserving the local timezone offset (e.g. 2026-12-16T14:30:00+08:00).
 */
export function formatLocalISO(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const tzOffsetMin = -date.getTimezoneOffset();
  const sign = tzOffsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(tzOffsetMin);
  const tzH = pad(Math.floor(absMin / 60));
  const tzM = pad(absMin % 60);

  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${tzH}:${tzM}`
  );
}

export function extractDateParts(isoString: string): {
  year: string;
  month: string;
  day: string;
  dateKey: string;
  monthKey: string;
  timeLabel: string;
} {
  const d = new Date(isoString);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return extractDateParts(formatLocalISO(now));
  }
  const year = String(d.getFullYear());
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  return {
    year,
    month,
    day,
    dateKey: `${year}-${month}-${day}`,
    monthKey: `${year}-${month}`,
    timeLabel: `${pad(d.getHours())}:${pad(d.getMinutes())}`
  };
}
