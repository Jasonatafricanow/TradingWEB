import { getStoredToken } from "@/contexts/auth-context"

export async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const token = getStoredToken()

  const headers: Record<string, string> = {}
  if (!(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json"
  }
  if (token) {
    headers["Authorization"] = `Bearer ${token}`
  }

  return fetch(url, {
    credentials: options.credentials ?? "same-origin",
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
  })
}

type HtmlTarget = { location: { href: string }; close(): void }

/**
 * Show an auth-protected HTML document (e.g. an invoice) in `target`, a tab
 * the click handler opened synchronously so popup blockers allow it. A plain
 * link cannot send the Bearer token, so the route would answer 401.
 */
export async function openAuthenticatedHtml(url: string, target: HtmlTarget | null): Promise<void> {
  const res = await apiFetch(url)
  if (!res.ok) {
    target?.close()
    throw new Error(`HTTP ${res.status}`)
  }
  const objectUrl = URL.createObjectURL(new Blob([await res.text()], { type: "text/html" }))
  if (target) target.location.href = objectUrl
  else window.location.assign(objectUrl)
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
}

/**
 * Download an auth-protected file (e.g. CSV export) via Bearer-authenticated fetch
 * so admin export endpoints do not fail with 401 on plain anchor navigation.
 */
export async function downloadAuthenticatedFile(url: string, fallbackFilename: string): Promise<void> {
  const res = await apiFetch(url)
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    const msg =
      typeof json?.error === "string"
        ? json.error
        : typeof json?.error?.message === "string"
          ? json.error.message
          : `HTTP ${res.status}`
    throw new Error(msg)
  }
  const blob = await res.blob()
  const disposition = res.headers.get("content-disposition") || ""
  const match = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i.exec(disposition)
  const filename = match?.[1] ? decodeURIComponent(match[1]) : fallbackFilename
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = objectUrl
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
}
