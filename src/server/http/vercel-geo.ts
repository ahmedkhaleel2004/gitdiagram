import "server-only";

import { safeDecode } from "~/lib/safe-decode";

/**
 * Where the caller is, from headers named after Vercel's that our Worker fills
 * from Cloudflare's geolocation (src/lib/cloudflare-edge.ts). Empty without it.
 */
export interface RequestGeo {
  country: string;
  region: string;
  city: string;
  lat: number | null;
  lon: number | null;
}

export function requestGeo(request: Request): RequestGeo {
  const headers = request.headers;
  const lat = Number.parseFloat(headers.get("x-vercel-ip-latitude") ?? "");
  const lon = Number.parseFloat(headers.get("x-vercel-ip-longitude") ?? "");
  return {
    country: headers.get("x-vercel-ip-country") ?? "",
    region: headers.get("x-vercel-ip-country-region") ?? "",
    // Vercel percent-encodes the city; off Vercel it may be anything.
    city: safeDecode(headers.get("x-vercel-ip-city") ?? ""),
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
  };
}
