import { describe, expect, it, vi } from "vitest";

import { createCsvResponse, csvStream } from "@/lib/csv";
import { DemoModeReadOnlyError } from "@/lib/errors";
import { errorResponse } from "@/services/auth/auth-middleware";

const read = (stream: ReadableStream<Uint8Array>) => new Response(stream).text();

describe("csvStream", () => {
  it("pages until a short page and never loads everything at once", async () => {
    const data = Array.from({ length: 5 }, (_, i) => [`row${i}`, i]);
    const fetchPage = vi.fn(async (offset: number, limit: number) => data.slice(offset, offset + limit));
    const text = await read(csvStream(["Name", "N"], fetchPage, { pageSize: 2 }));
    expect(text.split("\n")).toEqual(["Name,N", "row0,0", "row1,1", "row2,2", "row3,3", "row4,4"]);
    expect(fetchPage.mock.calls.map(([offset, limit]) => [offset, limit])).toEqual([[0, 2], [2, 2], [4, 2]]);
  });

  it("neutralises formulas and keeps an exact multiple of the page size complete", async () => {
    const pages = [[["=HYPERLINK(1)", "-5"], ["ok", "x,y"]], []];
    const text = await read(csvStream(["A", "B"], async () => pages.shift() ?? [], { pageSize: 2 }));
    expect(text).toBe("A,B\n'=HYPERLINK(1),-5\nok,\"x,y\"");
  });

  it("errors the stream when a page query fails", async () => {
    const stream = csvStream(["A"], async () => { throw new Error("db down"); });
    await expect(read(stream)).rejects.toThrow();
  });
});

describe("createCsvResponse", () => {
  it("prefetches page 0 before committing HTTP 200 headers so DB or demo-readonly failures return JSON errors", async () => {
    await expect(
      createCsvResponse(
        ["ColA", "ColB"],
        async () => {
          throw new Error("ER_ACCESS_DENIED_ERROR");
        },
        { filename: "broken.csv", bom: true },
      ),
    ).rejects.toThrow("ER_ACCESS_DENIED_ERROR");

    let caught: unknown;
    try {
      await createCsvResponse(
        ["ColA"],
        async () => {
          throw new DemoModeReadOnlyError();
        },
        { filename: "demo.csv" },
      );
    } catch (err) {
      caught = err;
    }
    const errRes = errorResponse(caught);
    expect(errRes.status).toBe(501);
    expect(await errRes.json()).toMatchObject({
      error: { code: "DEMO_MODE_READ_ONLY", retryable: false },
    });
  });

  it("streams multi-page rows and cursor-based parent-child pages cleanly after page-0 prefetch", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => [`item-${i}`, i * 10]);
    const fetchPage = vi.fn(async (offset: number, limit: number) => rows.slice(offset, offset + limit));
    const onFirstPageReady = vi.fn();
    const res = await createCsvResponse(["Item", "Score"], fetchPage, {
      filename: "items.csv",
      pageSize: 2,
      bom: true,
      onFirstPageReady,
    });
    expect(res.status).toBe(200);
    expect(onFirstPageReady).toHaveBeenCalledWith(2);
    const rawBytes = new Uint8Array(await res.clone().arrayBuffer());
    expect(Array.from(rawBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const body = await res.text();
    expect(body).toBe("Item,Score\nitem-0,0\nitem-1,10\nitem-2,20\nitem-3,30\nitem-4,40");
    expect(fetchPage.mock.calls).toEqual([
      [0, 2],
      [2, 2],
      [4, 2],
    ]);
  });
});
