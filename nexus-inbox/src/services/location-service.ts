import type { MomentLocation } from "../models/moment";

export interface GeoResult {
  ok: true;
  location: MomentLocation;
}

export interface GeoError {
  ok: false;
  message: string;
}

export type JsonFetcher = (url: string) => Promise<unknown>;

interface NominatimResponse {
  display_name?: string;
  name?: string;
  address?: {
    city?: string;
    town?: string;
    municipality?: string;
    county?: string;
    district?: string;
    suburb?: string;
    city_district?: string;
    road?: string;
    pedestrian?: string;
    neighbourhood?: string;
    amenity?: string;
    shop?: string;
    building?: string;
    state?: string;
  };
}

/**
 * Privacy-first on-demand GPS capture.
 * Only called when user explicitly clicks "获取 GPS"; never runs in background.
 */
export async function captureCurrentPosition(timeoutMs = 10_000): Promise<GeoResult | GeoError> {
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
    return { ok: false, message: "当前设备不支持 GPS 定位，请手动输入地点名称" };
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const acc = Math.round(pos.coords.accuracy || 0);
        resolve({
          ok: true,
          location: {
            latitude: lat,
            longitude: lng,
            accuracyMeters: acc > 0 ? acc : undefined,
            source: "gps"
          }
        });
      },
      (err) => {
        switch (err.code) {
          case err.PERMISSION_DENIED:
            resolve({ ok: false, message: "未授予位置权限，可手动输入地点名称" });
            break;
          case err.TIMEOUT:
            resolve({ ok: false, message: "定位超时，可重试或手动输入地点名称" });
            break;
          default:
            resolve({ ok: false, message: "暂时无法获取当前位置，可手动输入地点名称" });
            break;
        }
      },
      {
        enableHighAccuracy: true,
        timeout: timeoutMs,
        maximumAge: 60_000
      }
    );
  });
}

/**
 * Reverse-geocodes GPS coordinates into a concise WeChat-style Chinese place name
 * using OpenStreetMap Nominatim (no API key required).
 */
export async function reverseGeocodeLocation(
  latitude: number,
  longitude: number,
  fetchJson: JsonFetcher
): Promise<string> {
  const url =
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2` +
    `&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}` +
    `&zoom=16&addressdetails=1&accept-language=zh-CN`;

  try {
    const data = (await fetchJson(url)) as NominatimResponse;
    return formatNominatimPlaceName(data);
  } catch {
    return "";
  }
}

export function formatNominatimPlaceName(data: NominatimResponse | null | undefined): string {
  if (!data) return "";
  const addr = data.address;
  if (!addr) {
    return (data.name || "").trim();
  }

  const city = addr.city || addr.municipality || addr.town || addr.state || "";
  const district = addr.city_district || addr.district || addr.county || addr.suburb || "";
  const spot =
    data.name ||
    addr.amenity ||
    addr.shop ||
    addr.building ||
    addr.road ||
    addr.pedestrian ||
    addr.neighbourhood ||
    "";

  const parts: string[] = [];
  for (const seg of [city, district, spot]) {
    const clean = seg.trim();
    if (clean && !parts.includes(clean)) {
      parts.push(clean);
    }
  }

  if (parts.length > 0) {
    return parts.slice(0, 3).join(" · ");
  }

  if (data.display_name) {
    return data.display_name
      .split(",")
      .slice(0, 2)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" · ");
  }
  return "";
}

export function formatLocationDisplay(loc: MomentLocation): string {
  if (loc.name && loc.name.trim()) {
    return loc.name.trim();
  }
  if (typeof loc.latitude === "number" && typeof loc.longitude === "number") {
    return `${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}`;
  }
  return "";
}

export function buildExternalMapUrl(loc: MomentLocation): string | null {
  if (typeof loc.latitude === "number" && typeof loc.longitude === "number") {
    return `https://www.openstreetmap.org/?mlat=${loc.latitude}&mlon=${loc.longitude}#map=15/${loc.latitude}/${loc.longitude}`;
  }
  if (loc.name && loc.name.trim()) {
    return `https://www.openstreetmap.org/search?query=${encodeURIComponent(loc.name.trim())}`;
  }
  return null;
}
