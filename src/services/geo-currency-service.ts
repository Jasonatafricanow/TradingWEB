import { DEFAULT_CURRENCY, getCurrencyForCountry, type CurrencyCode } from "@/config/currency"
import { getClientIp, UNKNOWN_CLIENT_IP } from "@/lib/rate-limit"
import { isPublicIpAddress } from "@/lib/net-ip"

const DEFAULT_IP_GEOLOCATION_API_URL = "https://ipapi.co/{ip}/json/"
const GEO_CACHE_MAX_ENTRIES = 2000
const GEO_CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6 hours

interface GeoCacheEntry {
  currency: CurrencyCode
  expiresAt: number
}

const geoIpCache = new Map<string, GeoCacheEntry>()

export function resetGeoCurrencyCache(): void {
  geoIpCache.clear()
}

function getCachedGeoCurrency(ip: string, now = Date.now()): CurrencyCode | null {
  const entry = geoIpCache.get(ip)
  if (!entry) return null
  if (entry.expiresAt <= now) {
    geoIpCache.delete(ip)
    return null
  }
  // Refresh LRU recency by re-inserting at the tail of Map iteration order.
  geoIpCache.delete(ip)
  geoIpCache.set(ip, entry)
  return entry.currency
}

function setCachedGeoCurrency(ip: string, currency: CurrencyCode, now = Date.now(), ttlMs = GEO_CACHE_TTL_MS): void {
  if (geoIpCache.has(ip)) {
    geoIpCache.delete(ip)
  } else if (geoIpCache.size >= GEO_CACHE_MAX_ENTRIES) {
    // Evict expired entries first, then oldest LRU entry.
    for (const [key, entry] of geoIpCache) {
      if (entry.expiresAt <= now) geoIpCache.delete(key)
    }
    while (geoIpCache.size >= GEO_CACHE_MAX_ENTRIES) {
      const oldestKey = geoIpCache.keys().next().value
      if (oldestKey === undefined) break
      geoIpCache.delete(oldestKey)
    }
  }
  geoIpCache.set(ip, { currency, expiresAt: now + ttlMs })
}

function normalizeCountry(value: string | null): string | null {
  const normalized = value?.trim().toUpperCase()
  if (!normalized || normalized === "XX" || normalized === "T1") return null
  return /^[A-Z]{2}$/.test(normalized) ? normalized : null
}

function firstHeader(headers: Headers, names: string[]): string | null {
  for (const name of names) {
    const value = headers.get(name)
    if (value) return value
  }
  return null
}

export function getCountryCodeFromHeaders(headers: Headers): string | null {
  return normalizeCountry(firstHeader(headers, [
    "cf-ipcountry",
    "x-vercel-ip-country",
    "x-country-code",
    "x-appengine-country",
  ]))
}

/**
 * Resolves a validated public client IP using `getClientIp` (which respects
 * `TRUST_PROXY_HEADERS` and `TRUST_PROXY_HOPS`) plus `net.isIP` and non-public CIDR filtering.
 */
export function getClientIpFromHeaders(headers: Headers): string | null {
  const ip = getClientIp(new Request("http://localhost/", { headers }))
  if (!ip || ip === UNKNOWN_CLIENT_IP) return null
  return isPublicIpAddress(ip) ? ip : null
}

export function getCurrencyFromGeoPayload(payload: unknown): CurrencyCode {
  if (!payload || typeof payload !== "object") return DEFAULT_CURRENCY
  const record = payload as Record<string, unknown>
  const country = typeof record.country === "string"
    ? record.country
    : typeof record.country_code === "string"
      ? record.country_code
      : null
  const currency = typeof record.currency === "string" ? record.currency : null
  return getCurrencyForCountry(country, currency)
}

export async function fetchCurrencyForIp(
  ip: string,
  fetcher: typeof fetch = fetch,
  apiUrlTemplate = process.env.IP_GEOLOCATION_API_URL || DEFAULT_IP_GEOLOCATION_API_URL,
): Promise<CurrencyCode> {
  if (!isPublicIpAddress(ip)) return DEFAULT_CURRENCY
  const url = apiUrlTemplate.replace("{ip}", encodeURIComponent(ip))
  try {
    const response = await fetcher(url, {
      headers: { accept: "application/json", "user-agent": "tradingweb-currency/1.0" },
      cache: "no-store",
    })
    if (!response.ok) return DEFAULT_CURRENCY
    return getCurrencyFromGeoPayload(await response.json())
  } catch {
    return DEFAULT_CURRENCY
  }
}

export async function detectCurrencyFromHeaders(
  headers: Headers,
  fetcher: typeof fetch = fetch,
): Promise<{ currency: CurrencyCode; countryCode: string | null; source: "cdn-country" | "ipapi" | "fallback" }> {
  const countryCode = getCountryCodeFromHeaders(headers)
  if (countryCode) {
    return { currency: getCurrencyForCountry(countryCode), countryCode, source: "cdn-country" }
  }

  const ip = getClientIpFromHeaders(headers)
  if (ip) {
    const cached = getCachedGeoCurrency(ip)
    if (cached) {
      return { currency: cached, countryCode: null, source: "ipapi" }
    }
    const currency = await fetchCurrencyForIp(ip, fetcher)
    setCachedGeoCurrency(ip, currency)
    return { currency, countryCode: null, source: "ipapi" }
  }

  return { currency: DEFAULT_CURRENCY, countryCode: null, source: "fallback" }
}
