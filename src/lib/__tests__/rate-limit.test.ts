import { afterEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import { getClientIp } from "../rate-limit"

const originalTrustProxyHeaders = process.env.TRUST_PROXY_HEADERS
const originalTrustProxyHops = process.env.TRUST_PROXY_HOPS

function restoreEnv() {
  if (originalTrustProxyHeaders === undefined) {
    delete process.env.TRUST_PROXY_HEADERS
  } else {
    process.env.TRUST_PROXY_HEADERS = originalTrustProxyHeaders
  }
  if (originalTrustProxyHops === undefined) {
    delete process.env.TRUST_PROXY_HOPS
  } else {
    process.env.TRUST_PROXY_HOPS = originalTrustProxyHops
  }
}

describe("getClientIp", () => {
  afterEach(restoreEnv)

  it("does not trust spoofable proxy headers by default", () => {
    delete process.env.TRUST_PROXY_HEADERS

    const request = new Request("http://localhost/api/test", {
      headers: {
        "x-forwarded-for": "203.0.113.10, 198.51.100.20",
        "x-real-ip": "198.51.100.30",
      },
    })

    assert.strictEqual(getClientIp(request), "unknown")
  })

  it("prefers proxy-overwritten single-value headers over spoofable X-Forwarded-For", () => {
    process.env.TRUST_PROXY_HEADERS = "true"

    const request = new Request("http://localhost/api/test", {
      headers: {
        "x-forwarded-for": "203.0.113.10, 198.51.100.20",
        "x-real-ip": "198.51.100.30",
      },
    })

    assert.strictEqual(getClientIp(request), "198.51.100.30")
  })

  it("takes the rightmost trusted X-Forwarded-For hop to resist client spoofing", () => {
    process.env.TRUST_PROXY_HEADERS = "true"
    delete process.env.TRUST_PROXY_HOPS

    const request = new Request("http://localhost/api/test", {
      headers: {
        "x-forwarded-for": "1.2.3.4, 203.0.113.10, 198.51.100.20",
      },
    })

    assert.strictEqual(getClientIp(request), "198.51.100.20")

    process.env.TRUST_PROXY_HOPS = "2"
    assert.strictEqual(getClientIp(request), "203.0.113.10")
  })
})
