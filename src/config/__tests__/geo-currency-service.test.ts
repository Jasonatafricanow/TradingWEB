import { afterEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  detectCurrencyFromHeaders,
  fetchCurrencyForIp,
  getClientIpFromHeaders,
  getCountryCodeFromHeaders,
  getCurrencyFromGeoPayload,
  resetGeoCurrencyCache,
} from "../../services/geo-currency-service"

const originalTrustProxyHeaders = process.env.TRUST_PROXY_HEADERS
const originalTrustProxyHops = process.env.TRUST_PROXY_HOPS

function restoreEnv() {
  resetGeoCurrencyCache()
  if (originalTrustProxyHeaders === undefined) delete process.env.TRUST_PROXY_HEADERS
  else process.env.TRUST_PROXY_HEADERS = originalTrustProxyHeaders
  if (originalTrustProxyHops === undefined) delete process.env.TRUST_PROXY_HOPS
  else process.env.TRUST_PROXY_HOPS = originalTrustProxyHops
}

describe("geo currency helpers", () => {
  afterEach(restoreEnv)

  it("reads visitor country from CDN headers", () => {
    const headers = new Headers({
      "cf-ipcountry": "mz",
      "x-forwarded-for": "203.0.113.10",
    })

    assert.strictEqual(getCountryCodeFromHeaders(headers), "MZ")
  })

  it("normalizes geolocation API currency payloads", () => {
    assert.strictEqual(getCurrencyFromGeoPayload({ country: "MZ", currency: "MZN" }), "MZN")
    assert.strictEqual(getCurrencyFromGeoPayload({ country_code: "CN", currency: "CNY" }), "CNY")
    assert.strictEqual(getCurrencyFromGeoPayload({ country: "US", currency: "ABC" }), "USD")
    assert.strictEqual(getCurrencyFromGeoPayload({ country: "ZZ", currency: "ABC" }), "USD")
  })

  it("extracts validated public client IP only when TRUST_PROXY_HEADERS is enabled", () => {
    delete process.env.TRUST_PROXY_HEADERS
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-forwarded-for": "203.0.113.10" })), null)
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-real-ip": "203.0.113.10" })), null)

    process.env.TRUST_PROXY_HEADERS = "true"
    process.env.TRUST_PROXY_HOPS = "2"
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-forwarded-for": "203.0.113.10, 10.0.0.1" })), "203.0.113.10")
    delete process.env.TRUST_PROXY_HOPS
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-forwarded-for": "192.168.1.10" })), null)
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-real-ip": "127.0.0.1" })), null)
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-real-ip": "::1" })), null)
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-real-ip": "not-an-ip" })), null)
    assert.strictEqual(getClientIpFromHeaders(new Headers({ "x-real-ip": "203.0.113.10/../../etc" })), null)
  })

  it("detects currency from CDN country before using IP lookup", async () => {
    const detected = await detectCurrencyFromHeaders(new Headers({ "cf-ipcountry": "CN" }), async () => {
      throw new Error("fetch should not run")
    })

    assert.deepStrictEqual(detected, { currency: "CNY", countryCode: "CN", source: "cdn-country" })
  })

  it("uses IP geolocation as a fallback and rejects non-public IPs", async () => {
    const fetcher = async (url: string | URL | Request) => {
      assert.strictEqual(String(url), "https://geo.example/203.0.113.10/json/")
      return new Response(JSON.stringify({ country: "MZ", currency: "MZN" }), { status: 200 })
    }

    const currency = await fetchCurrencyForIp(
      "203.0.113.10",
      fetcher as typeof fetch,
      "https://geo.example/{ip}/json/",
    )
    assert.strictEqual(currency, "MZN")

    const privateCurrency = await fetchCurrencyForIp(
      "127.0.0.1",
      (async () => { throw new Error("fetch must not run for private IP") }) as unknown as typeof fetch,
      "https://geo.example/{ip}/json/",
    )
    assert.strictEqual(privateCurrency, "USD")
  })

  it("falls back to USD when IP geolocation is unavailable", async () => {
    const fetcher = async () => {
      throw new Error("network unavailable")
    }

    const currency = await fetchCurrencyForIp(
      "203.0.113.10",
      fetcher as typeof fetch,
      "https://geo.example/{ip}/json/",
    )

    assert.strictEqual(currency, "USD")
  })

  it("caches IP geolocation lookups per IP in the bounded LRU TTL cache", async () => {
    process.env.TRUST_PROXY_HEADERS = "true"
    let calls = 0
    const fetcher = async () => {
      calls += 1
      return new Response(JSON.stringify({ country: "MZ", currency: "MZN" }), { status: 200 })
    }

    const headers = new Headers({ "x-real-ip": "203.0.113.55" })
    const first = await detectCurrencyFromHeaders(headers, fetcher as typeof fetch)
    const second = await detectCurrencyFromHeaders(headers, fetcher as typeof fetch)

    assert.deepStrictEqual(first, { currency: "MZN", countryCode: null, source: "ipapi" })
    assert.deepStrictEqual(second, { currency: "MZN", countryCode: null, source: "ipapi" })
    assert.strictEqual(calls, 1)
  })
})
