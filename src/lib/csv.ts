import { NextResponse } from "next/server"

// Cells starting with these are evaluated as formulas by Excel / Sheets.
const FORMULA_TRIGGER = /^[=+\-@\t\r]/
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/

export function escapeCsvField(value: unknown): string {
  let str = String(value ?? "");
  // Customer- or import-controlled text (names, titles) must not run as a
  // formula when staff open the export; plain numbers like -5 stay intact.
  if (FORMULA_TRIGGER.test(str) && !PLAIN_NUMBER.test(str)) {
    str = "'" + str;
  }
  if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((row) => row.map(escapeCsvField).join(",")).join("\n");
}

const CSV_EXPORT_PAGE_SIZE = 500

/**
 * Streams a CSV in pages so a large export never holds every row (or one
 * query per row) in memory. `fetchPage(offset, limit)` returns already
 * mapped rows; an empty or short page ends the stream.
 */
export function csvStream(
  header: unknown[],
  fetchPage: (offset: number, limit: number) => Promise<unknown[][]>,
  options: { pageSize?: number; bom?: boolean } = {},
): ReadableStream<Uint8Array> {
  const pageSize = options.pageSize ?? CSV_EXPORT_PAGE_SIZE
  const encoder = new TextEncoder()
  let offset = 0
  let started = false
  let done = false
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true
        controller.enqueue(encoder.encode((options.bom ? "\uFEFF" : "") + header.map(escapeCsvField).join(",")))
        return
      }
      if (done) {
        controller.close()
        return
      }
      try {
        const rows = await fetchPage(offset, pageSize)
        offset += rows.length
        if (rows.length < pageSize) done = true
        if (rows.length > 0) controller.enqueue(encoder.encode("\n" + toCsv(rows)))
        if (done) controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
  })
}

type CsvPageResult =
  | unknown[][]
  | {
      rows: unknown[][]
      nextOffset: number | null
    }

interface CreateCsvResponseOptions {
  filename: string
  pageSize?: number
  bom?: boolean
  headers?: Record<string, string>
  onFirstPageReady?: (firstPageRowCount: number) => Promise<void> | void
}

function unpackCsvPage(
  page: CsvPageResult,
  currentOffset: number,
  pageSize: number,
): { rows: unknown[][]; nextOffset: number | null } {
  if (Array.isArray(page)) {
    return {
      rows: page,
      nextOffset: page.length < pageSize ? null : currentOffset + page.length,
    }
  }
  return page
}

/**
 * Prefetches page 0 BEFORE committing HTTP 200 response headers so any
 * database/auth/demo-boundary failure cleanly triggers JSON error handling
 * instead of aborting a half-written 200 text/csv stream.
 */
export async function createCsvResponse(
  header: unknown[],
  fetchPage: (offset: number, limit: number) => Promise<CsvPageResult>,
  options: CreateCsvResponseOptions,
): Promise<NextResponse> {
  const pageSize = options.pageSize ?? CSV_EXPORT_PAGE_SIZE
  const firstPage = unpackCsvPage(await fetchPage(0, pageSize), 0, pageSize)
  if (options.onFirstPageReady) {
    await options.onFirstPageReady(firstPage.rows.length)
  }

  const encoder = new TextEncoder()
  let nextOffset = firstPage.nextOffset
  let emittedFirst = false

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!emittedFirst) {
        emittedFirst = true
        const headText =
          (options.bom ? "\uFEFF" : "") + header.map(escapeCsvField).join(",")
        const bodyText =
          firstPage.rows.length > 0 ? "\n" + toCsv(firstPage.rows) : ""
        controller.enqueue(encoder.encode(headText + bodyText))
        if (nextOffset === null) {
          controller.close()
        }
        return
      }
      if (nextOffset === null) {
        controller.close()
        return
      }
      try {
        const currentOffset = nextOffset
        const page = unpackCsvPage(
          await fetchPage(currentOffset, pageSize),
          currentOffset,
          pageSize,
        )
        nextOffset = page.nextOffset
        if (page.rows.length > 0) {
          controller.enqueue(encoder.encode("\n" + toCsv(page.rows)))
        }
        if (nextOffset === null) {
          controller.close()
        }
      } catch (error) {
        controller.error(error)
      }
    },
  })

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${options.filename}"`,
      ...(options.headers ?? {}),
    },
  })
}
