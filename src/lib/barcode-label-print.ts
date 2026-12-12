// Zero-dependency Code39 SVG barcode encoder and printable shelf/product label sheet generator

const CODE39_MAP: Record<string, string> = {
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn",
  "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw",
  "8": "wnnwnnwnn", "9": "nnwwnnwnn", A: "wnnnnwnnw", B: "nnwnnwnnw",
  C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn", F: "nnwnwwnnn",
  G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn",
  K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn", N: "nnnnwnnww",
  O: "wnnnwnnwn", P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn",
  S: "nnwnnnwwn", T: "nnnnwnwwn", U: "wwnnnnnnw", V: "nwwnnnnnw",
  W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn", Z: "nwwnwnnnn",
  "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", $: "nwnwnwnnn",
  "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn", "*": "nwnnwnwnn",
};

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderCode39Svg(rawValue: string): string {
  const clean = rawValue
    .toUpperCase()
    .replace(/[^0-9A-Z\-.\s$/+%]/g, "")
    .slice(0, 24);
  if (!clean) return "";
  const encoded = `*${clean}*`;
  const narrow = 1.6;
  const wide = 3.8;
  const gap = 1.6;
  let x = 4;
  const rects: string[] = [];

  for (const ch of encoded) {
    const pattern = CODE39_MAP[ch];
    if (!pattern) continue;
    for (let i = 0; i < pattern.length; i++) {
      const w = pattern[i] === "w" ? wide : narrow;
      if (i % 2 === 0) {
        rects.push(`<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="38" fill="#111"/>`);
      }
      x += w;
    }
    x += gap;
  }
  const totalWidth = Math.ceil(x + 4);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} 38" width="100%" height="38" preserveAspectRatio="xMidYMid meet">${rects.join("")}</svg>`;
}

export interface PrintableLabelItem {
  title: string;
  variantTitle?: string | null;
  sku?: string | null;
  barcode?: string | null;
  price: string;
}

export function openPrintableBarcodeLabels(items: PrintableLabelItem[], sheetTitle: string) {
  if (items.length === 0) return;
  const cards = items
    .map((item) => {
      const code = (item.barcode || item.sku || "").trim();
      const svg = code ? renderCode39Svg(code) : "";
      return `<div class="label">
        <div class="title">${escapeHtml(item.title)}</div>
        ${item.variantTitle ? `<div class="variant">${escapeHtml(item.variantTitle)}</div>` : ""}
        <div class="price">${escapeHtml(item.price)}</div>
        ${svg ? `<div class="barcode">${svg}</div>` : ""}
        <div class="code">${escapeHtml(code || "—")}</div>
      </div>`;
    })
    .join("");

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(sheetTitle)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; margin: 16px; color: #111; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
    .label {
      border: 1px dashed #9ca3af;
      border-radius: 6px;
      padding: 10px;
      text-align: center;
      page-break-inside: avoid;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-height: 126px;
    }
    .title { font-size: 12px; font-weight: 600; line-height: 1.25; max-height: 30px; overflow: hidden; }
    .variant { font-size: 10px; color: #4b5563; margin-top: 2px; }
    .price { font-size: 16px; font-weight: 700; font-family: ui-monospace, monospace; margin: 4px 0; }
    .barcode { margin: 2px auto; max-width: 190px; }
    .code { font-size: 10px; font-family: ui-monospace, monospace; color: #374151; letter-spacing: 0.08em; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid #e5e7eb; }
    .print-btn { background: #111827; color: #fff; border: 0; border-radius: 6px; padding: 6px 14px; font-size: 13px; cursor: pointer; }
    @media print {
      body { margin: 6mm; }
      .toolbar { display: none; }
      .label { border-color: #d1d5db; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <strong>${escapeHtml(sheetTitle)} (${items.length})</strong>
    <button class="print-btn" onclick="window.print()">Print</button>
  </div>
  <div class="grid">${cards}</div>
</body>
</html>`;

  const win = window.open("", "_blank", "width=880,height=720");
  if (win) {
    win.document.open();
    win.document.write(html);
    win.document.close();
  }
}
