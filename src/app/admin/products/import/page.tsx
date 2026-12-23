"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import Papa from "papaparse";
import { useI18n } from "@/contexts/i18n-context";
import { translate } from "@/i18n";
import { CheckCircle, Download, FileText, Spinner, Upload, WarningCircle, XCircle } from "@phosphor-icons/react";

const TEMPLATE_COLUMNS = [
  "Product_ID",
  "Title",
  "Title_EN",
  "Description",
  "Description_EN",
  "Price",
  "Compare_At_Price",
  "Cost_Price",
  "Category",
  "Status",
  "Type",
  "Delivery_Method",
  "Duration",
  "Barcode",
  "Vendor",
  "Collection",
  "Tags",
  "Meta_Title",
  "Meta_Description",
  "Variants",
];

const VALID_STATUSES = ["active", "inactive", "sold"];
const DEFAULT_VALID_TYPES = ["service", "virtual", "physical"];

function escapeCsvValue(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

interface ImportPreviewRow {
  row: number;
  action: "create" | "update" | "error";
  product_id: string | null;
  title: string;
  matched_by: string | null;
  changes: string[];
  variant_count: number;
  error?: string;
}

interface ImportResult {
  dry_run?: boolean;
  mode?: "create" | "upsert";
  imported: number;
  created?: number;
  updated?: number;
  failed: number;
  total: number;
  preview_rows?: ImportPreviewRow[];
  errors?: { row: number; error: string }[];
  warnings?: { row: number; warning: string }[];
}

export default function AdminProductsImportPage() {
  const { t, locale } = useI18n();
  const [validTypes, setValidTypes] = useState<string[]>(DEFAULT_VALID_TYPES);
  const [file, setFile] = useState<File | null>(null);
  const [parsedData, setParsedData] = useState<Record<string, string>[] | null>(null);
  const [rowErrors, setRowErrors] = useState<{ row: number; error: string }[]>([]);
  const [validCount, setValidCount] = useState(0);
  const [errorCount, setErrorCount] = useState(0);
  const [importMode, setImportMode] = useState<"create" | "upsert">("upsert");
  const [importing, setImporting] = useState(false);
  const [dryRunning, setDryRunning] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const validateRow = useCallback((row: Record<string, string>, allowedTypes: string[]): string | null => {
    if (!row.Title || !row.Title.trim()) return "Title is required";
    if (!row.Price || row.Price.trim() === "" || isNaN(parseFloat(row.Price))) return "Price is required and must be a number";
    if (row.Compare_At_Price && row.Compare_At_Price.trim() && isNaN(parseFloat(row.Compare_At_Price))) return "Compare_At_Price must be a number";
    if (row.Cost_Price && row.Cost_Price.trim() && isNaN(parseFloat(row.Cost_Price))) return "Cost_Price must be a number";
    if (row.Variants && row.Variants.trim().startsWith("[")) {
      try {
        const variants = JSON.parse(row.Variants) as unknown;
        if (!Array.isArray(variants)) return "Variants JSON must be an array";
      } catch {
        return "Variants must be valid JSON or legacy title:price:stock format";
      }
    }
    if (row.Status && row.Status.trim() && !VALID_STATUSES.includes(row.Status.trim().toLowerCase())) {
      return `Invalid status: "${row.Status}". Valid values: ${VALID_STATUSES.join(", ")}`;
    }
    if (row.Type && row.Type.trim() && !allowedTypes.includes(row.Type.trim().toLowerCase())) {
      return `Invalid type: "${row.Type}". Valid values: ${allowedTypes.join(", ")}`;
    }
    return null;
  }, []);

  const revalidateRows = useCallback((rows: Record<string, string>[], allowedTypes: string[]) => {
    const errors: { row: number; error: string }[] = [];
    let valid = 0;
    let errCount = 0;

    rows.forEach((row, i) => {
      const error = validateRow(row, allowedTypes);
      if (error) {
        errors.push({ row: i + 1, error });
        errCount++;
      } else {
        valid++;
      }
    });

    setRowErrors(errors);
    setValidCount(valid);
    setErrorCount(errCount);
  }, [validateRow]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { apiFetch } = await import("@/lib/client-api");
        const res = await apiFetch("/api/admin/product-types?active=true");
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        const codes = Array.isArray(json.data)
          ? (json.data as Array<{ code?: string }>)
              .map((item) => String(item.code || "").trim().toLowerCase())
              .filter(Boolean)
          : [];
        if (active && codes.length > 0) {
          setValidTypes(codes);
        }
      } catch (err) {
        console.warn("[admin/products/import] failed to load product types, using built-in defaults:", err);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (parsedData) {
      revalidateRows(parsedData, validTypes);
    }
  }, [parsedData, validTypes, revalidateRows]);

  const handleFile = useCallback((selectedFile: File | null) => {
    if (!selectedFile) return;
    if (!selectedFile.name.endsWith(".csv")) {
      alert("Please select a CSV file");
      return;
    }

    setFile(selectedFile);
    setResult(null);
    setDryRunResult(null);

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = String(e.target?.result || "").replace(/^\uFEFF/, "");
      Papa.parse(text, {
        header: true,
        skipEmptyLines: true,
        complete: (results) => {
          const rows = results.data as Record<string, string>[];
          setParsedData(rows);
          revalidateRows(rows, validTypes);
        },
        error: () => {
          alert("Failed to parse CSV file");
        },
      });
    };
    reader.readAsText(selectedFile);
  }, [revalidateRows, validTypes]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const droppedFile = e.dataTransfer.files[0];
      handleFile(droppedFile);
    },
    [handleFile]
  );

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = () => setDragOver(false);

  const downloadTemplate = () => {
    const headers = TEMPLATE_COLUMNS.join(",");
    const sampleRow = [
      "",
      "Sample Product",
      "Sample Product EN",
      "Product description in Chinese",
      "Product description in English",
      "99.99",
      "129.99",
      "55.00",
      "CategoryName",
      "active",
      "physical",
      "shipping",
      "",
      "0123456789012",
      "Acme",
      "Summer",
      "tag1,tag2",
      "SEO Title",
      "SEO Description",
      JSON.stringify([
        {
          title: "Basic",
          sku: "BASIC-001",
          barcode: "0123456789012",
          price: "79.99",
          compare_at_price: "99.99",
          cost: "40.00",
          stock: 0,
          weight: "0.50",
          weight_unit: "kg",
          option1: "Color: Black",
          image: "",
          is_default: true,
        },
        {
          title: "Premium",
          sku: "PREM-001",
          barcode: "0123456789013",
          price: "129.99",
          compare_at_price: "",
          cost: "70.00",
          stock: 0,
          weight: "0.60",
          weight_unit: "kg",
          option1: "Color: Silver",
          image: "",
          is_default: false,
        },
      ]),
    ]
      .map(escapeCsvValue)
      .join(",");
    const csvContent = headers + "\n" + sampleRow;
    const blob = new Blob(["\ufeff" + csvContent], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "products-import-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const runImportRequest = async (dryRun: boolean) => {
    if (!parsedData || parsedData.length === 0) return;
    if (dryRun) {
      setDryRunning(true);
    } else {
      setImporting(true);
    }
    try {
      const { apiFetch } = await import("@/lib/client-api");
      const res = await apiFetch("/api/admin/products/import", {
        method: "POST",
        body: JSON.stringify({
          products: parsedData,
          mode: importMode,
          dry_run: dryRun,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        const errMsg =
          typeof data.error === "string"
            ? data.error
            : typeof data.error?.message === "string"
              ? data.error.message
              : t("products.quote_action_failed");
        alert(errMsg);
        return;
      }
      if (dryRun) {
        setDryRunResult(data);
      } else {
        setResult(data);
      }
    } catch {
      alert("Import failed due to network error");
    } finally {
      if (dryRun) setDryRunning(false);
      else setImporting(false);
    }
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const resetForm = () => {
    setFile(null);
    setParsedData(null);
    setRowErrors([]);
    setValidCount(0);
    setErrorCount(0);
    setDryRunResult(null);
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const previewRows = parsedData ? parsedData.slice(0, 10) : [];

  return (
    <div className="mx-auto max-w-6xl p-6 lg:p-8">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">批量导入产品</h1>
              <p className="mt-1 text-sm text-muted-foreground">通过 CSV 文件批量导入或更新产品</p>
            </div>
            <Button variant="outline" onClick={downloadTemplate} className="gap-2">
              <Download className="h-4 w-4" />
              下载 Excel 模板
            </Button>
          </div>

          {/* Step 1: Upload */}
          <Card className="mb-6">
            <CardHeader>
              <CardTitle className="text-base">1. 上传 CSV 文件</CardTitle>
            </CardHeader>
            <CardContent>
              <div
                className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
                  dragOver
                    ? "border-primary bg-primary/5"
                    : "border-gray-300 hover:border-gray-400"
                }`}
                onDrop={handleDrop}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv"
                  className="hidden"
                  onChange={(e) => handleFile(e.target.files?.[0] || null)}
                />
                {file ? (
                  <div className="flex items-center justify-center gap-3">
                    <FileText className="h-8 w-8 text-primary" />
                    <div className="text-left">
                      <p className="font-medium">{file.name}</p>
                      <p className="text-sm text-muted-foreground">{formatFileSize(file.size)}</p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ml-2 text-red-500"
                      onClick={(e) => {
                        e.stopPropagation();
                        resetForm();
                      }}
                    >
                      移除
                    </Button>
                  </div>
                ) : (
                  <div>
                    <Upload className="mx-auto h-10 w-10 text-muted-foreground mb-3" />
                    <p className="text-sm text-muted-foreground">
                      拖拽 CSV 文件到此处，或点击选择文件
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">支持 .csv 格式</p>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Step 2: Preview */}
          {parsedData && (
            <Card className="mb-6">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">2. 数据预览</CardTitle>
                  <div className="flex items-center gap-3 text-sm">
                    <span className="flex items-center gap-1">
                      共 <strong>{parsedData.length}</strong> 行
                    </span>
                    <Badge variant="default" className="bg-green-100 text-green-700 hover:bg-green-100">
                      <CheckCircle className="h-3 w-3 mr-1" />
                      有效: {validCount}
                    </Badge>
                    {errorCount > 0 && (
                      <Badge variant="destructive">
                        <XCircle className="h-3 w-3 mr-1" />
                        错误: {errorCount}
                      </Badge>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="px-4 py-3 font-medium w-12">#</th>
                        <th className="px-4 py-3 font-medium">Title</th>
                        <th className="px-4 py-3 font-medium">Price</th>
                        <th className="px-4 py-3 font-medium">Category</th>
                        <th className="px-4 py-3 font-medium">Vendor</th>
                        <th className="px-4 py-3 font-medium">Barcode</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium">Type</th>
                        <th className="px-4 py-3 font-medium">Variants</th>
                        <th className="px-4 py-3 font-medium">错误</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.map((row, i) => {
                        const error = rowErrors.find((e) => e.row === i + 1);
                        return (
                          <tr
                            key={i}
                            className={`border-b last:border-0 hover:bg-gray-50 ${
                              error ? "bg-red-50" : ""
                            }`}
                          >
                            <td className="px-4 py-3 text-xs text-muted-foreground">{i + 1}</td>
                            <td className="px-4 py-3 font-medium">{row.Title || "-"}</td>
                            <td className="px-4 py-3">{row.Price || "-"}</td>
                            <td className="px-4 py-3 text-xs">{row.Category || "-"}</td>
                            <td className="px-4 py-3 text-xs">{row.Vendor || "-"}</td>
                            <td className="px-4 py-3 text-xs font-mono">{row.Barcode || "-"}</td>
                            <td className="px-4 py-3">{row.Status || "-"}</td>
                            <td className="px-4 py-3">{row.Type || "-"}</td>
                            <td className="px-4 py-3 text-xs max-w-[200px] truncate">
                              {row.Variants || "-"}
                            </td>
                            <td className="px-4 py-3">
                              {error && (
                                <span className="text-xs text-red-600 flex items-center gap-1">
                                  <WarningCircle className="h-3 w-3 shrink-0" />
                                  {error.error}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {parsedData.length > 10 && (
                  <p className="px-4 py-2 text-xs text-muted-foreground border-t">
                    显示前 10 行，共 {parsedData.length} 行
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {/* Step 3: Import */}
          {parsedData && (
            <Card className="mb-6">
              <CardHeader>
                <CardTitle className="text-base">3. 确认导入</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2 rounded-lg border bg-gray-50 p-3">
                  <p className="text-xs font-medium text-gray-700">{t("products.import_mode_label")}</p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                    <label className={`flex items-start gap-2 rounded-md border p-2.5 cursor-pointer ${importMode === "upsert" ? "border-primary bg-white" : "bg-white/60"}`}>
                      <input
                        type="radio"
                        name="importMode"
                        checked={importMode === "upsert"}
                        onChange={() => { setImportMode("upsert"); setDryRunResult(null); }}
                        className="mt-0.5"
                      />
                      <span>{t("products.import_mode_upsert")}</span>
                    </label>
                    <label className={`flex items-start gap-2 rounded-md border p-2.5 cursor-pointer ${importMode === "create" ? "border-primary bg-white" : "bg-white/60"}`}>
                      <input
                        type="radio"
                        name="importMode"
                        checked={importMode === "create"}
                        onChange={() => { setImportMode("create"); setDryRunResult(null); }}
                        className="mt-0.5"
                      />
                      <span>{t("products.import_mode_create")}</span>
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => runImportRequest(true)}
                    disabled={dryRunning || importing || parsedData.length === 0}
                    className="gap-2"
                  >
                    {dryRunning ? <Spinner className="h-4 w-4" /> : <CheckCircle className="h-4 w-4" />}
                    {t("products.import_dry_run")}
                  </Button>
                  <Button
                    onClick={() => runImportRequest(false)}
                    disabled={importing || dryRunning || validCount === 0}
                    className="gap-2"
                  >
                    {importing ? (
                      <>
                        <Spinner className="h-4 w-4" />
                        导入中...
                      </>
                    ) : (
                      <>
                        <Upload className="h-4 w-4" />
                        确认导入 ({validCount} 条有效数据)
                      </>
                    )}
                  </Button>
                  <Button variant="outline" onClick={resetForm}>
                    重新选择文件
                  </Button>
                </div>

                {dryRunResult && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-blue-900">
                        {translate(locale, "products.import_dry_run_summary", {
                          created: dryRunResult.created ?? 0,
                          updated: dryRunResult.updated ?? 0,
                          failed: dryRunResult.failed,
                        })}
                      </span>
                    </div>
                    {dryRunResult.preview_rows && dryRunResult.preview_rows.length > 0 && (
                      <div className="max-h-56 overflow-y-auto rounded border bg-white">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b bg-gray-50 text-left text-muted-foreground">
                              <th className="px-3 py-2">#</th>
                              <th className="px-3 py-2">{t("products.import_col_title")}</th>
                              <th className="px-3 py-2">{t("products.import_col_action")}</th>
                              <th className="px-3 py-2">{t("products.import_col_changes")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dryRunResult.preview_rows.map((pr) => (
                              <tr key={pr.row} className="border-b last:border-0">
                                <td className="px-3 py-1.5 text-muted-foreground">{pr.row}</td>
                                <td className="px-3 py-1.5 font-medium">{pr.title}</td>
                                <td className="px-3 py-1.5">
                                  <Badge variant={pr.action === "error" ? "destructive" : pr.action === "update" ? "secondary" : "default"}>
                                    {pr.action}{pr.matched_by ? ` (${pr.matched_by})` : ""}
                                  </Badge>
                                </td>
                                <td className="px-3 py-1.5 text-muted-foreground">
                                  {pr.error ? <span className="text-red-600">{pr.error}</span> : (pr.changes.join(", ") || "—")}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {/* Result */}
                {result && (
                  <div className="mt-4 p-4 rounded-lg border">
                    <h4 className="font-medium mb-2">导入结果</h4>
                    <div className="flex flex-wrap items-center gap-3 text-sm">
                      <span>
                        总计: <strong>{result.total}</strong>
                      </span>
                      <Badge variant="default" className="bg-green-100 text-green-700">
                        成功: {result.imported}
                      </Badge>
                      {typeof result.created === "number" && (
                        <Badge variant="secondary">+{result.created}</Badge>
                      )}
                      {typeof result.updated === "number" && result.updated > 0 && (
                        <Badge variant="secondary">~{result.updated}</Badge>
                      )}
                      {result.failed > 0 && (
                        <Badge variant="destructive">失败: {result.failed}</Badge>
                      )}
                    </div>
                    {result.errors && result.errors.length > 0 && (
                      <div className="mt-3 max-h-32 overflow-y-auto">
                        <p className="text-xs font-medium text-red-600 mb-1">错误详情:</p>
                        {result.errors.map((e, i) => (
                          <p key={i} className="text-xs text-red-500">
                            第 {e.row} 行: {e.error}
                          </p>
                        ))}
                      </div>
                    )}
                    {result.warnings && result.warnings.length > 0 && (
                      <div className="mt-3 max-h-32 overflow-y-auto">
                        <p className="text-xs font-medium text-amber-600 mb-1">{t("admin.import.warnings_title")}</p>
                        {result.warnings.map((w, i) => (
                          <p key={i} className="text-xs text-amber-600">
                            {translate(locale, "admin.import.row_warning", { row: w.row, warning: w.warning })}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>);
}
