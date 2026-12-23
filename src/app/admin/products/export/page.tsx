"use client";

import { useState, useEffect } from "react";
import { useI18n } from "@/contexts/i18n-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Download, Spinner } from "@phosphor-icons/react";

interface Category {
  id: string;
  name: string;
  name_en: string;
}

interface ProductTypeOption {
  code: string;
  label: string;
}

export default function AdminProductsExportPage() {
  const { t } = useI18n();
  const [categories, setCategories] = useState<Category[]>([]);
  const [productTypes, setProductTypes] = useState<ProductTypeOption[]>([]);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [viewFilter, setViewFilter] = useState("all");
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const fetchOptions = async () => {
      try {
        const { apiFetch } = await import("@/lib/client-api");
        const [catRes, typeRes] = await Promise.all([
          apiFetch("/api/admin/categories"),
          apiFetch("/api/admin/product-types?active=true"),
        ]);
        if (catRes.ok) {
          const data = await catRes.json();
          setCategories(data.data || []);
        }
        if (typeRes.ok) {
          const typeData = await typeRes.json();
          if (Array.isArray(typeData.data) && typeData.data.length > 0) {
            setProductTypes(
              (typeData.data as Array<{ code?: string; label?: string }>)
                .filter((item) => Boolean(item.code))
                .map((item) => ({
                  code: String(item.code),
                  label: String(item.label || item.code),
                })),
            );
          }
        }
      } catch (err) {
        console.warn("[admin/products/export] failed to load filter options:", err);
      }
    };
    fetchOptions();
  }, []);

  const handleExport = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (categoryFilter !== "all") params.set("category", categoryFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (typeFilter !== "all") params.set("type", typeFilter);
      if (viewFilter !== "all") params.set("view", viewFilter);

      const queryString = params.toString();
      const url = "/api/admin/products/export" + (queryString ? "?" + queryString : "");

      const { downloadAuthenticatedFile } = await import("@/lib/client-api");
      const timestamp = new Date().toISOString().slice(0, 10);
      await downloadAuthenticatedFile(url, "products-export-" + timestamp + ".csv");
    } catch (err) {
      alert(err instanceof Error ? err.message : "Export failed due to network error");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl p-6 lg:p-8">
          <div className="mb-6">
            <h1 className="text-2xl font-bold text-gray-900">导出产品</h1>
            <p className="mt-1 text-sm text-muted-foreground">将产品数据导出为 CSV 文件</p>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">导出选项</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>按分类筛选（可选）</Label>
                <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                  <SelectTrigger>
                    <SelectValue placeholder="所有分类" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">所有分类</SelectItem>
                    {categories.map((cat) => (
                      <SelectItem key={cat.id} value={cat.id}>
                        {cat.name} / {cat.name_en}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>按状态筛选（可选）</Label>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger>
                    <SelectValue placeholder="所有状态" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">所有状态</SelectItem>
                    <SelectItem value="active">上架 (Active)</SelectItem>
                    <SelectItem value="inactive">下架 (Inactive)</SelectItem>
                    <SelectItem value="sold">已售罄 (Sold)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>{t("products.export_filter_type")}</Label>
                  <Select value={typeFilter} onValueChange={setTypeFilter}>
                    <SelectTrigger>
                      <SelectValue placeholder={t("products.export_all_types")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t("products.export_all_types")}</SelectItem>
                      {(productTypes.length > 0
                        ? productTypes
                        : [
                            { code: "physical", label: t("products.export_type_physical") },
                            { code: "virtual", label: t("products.export_type_virtual") },
                            { code: "service", label: t("products.export_type_service") },
                          ]
                      ).map((pt) => (
                        <SelectItem key={pt.code} value={pt.code}>
                          {pt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{t("products.export_filter_view")}</Label>
                  <Select value={viewFilter} onValueChange={setViewFilter}>
                    <SelectTrigger>
                      <SelectValue placeholder={t("products.export_all_views")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t("products.export_all_views")}</SelectItem>
                      <SelectItem value="missing_cost">{t("products.view_missing_cost")}</SelectItem>
                      <SelectItem value="variant_out_of_stock">{t("products.view_variant_out_of_stock")}</SelectItem>
                      <SelectItem value="needs_pt">{t("products.view_needs_pt")}</SelectItem>
                      <SelectItem value="needs_seo">{t("products.view_needs_seo")}</SelectItem>
                      <SelectItem value="needs_media">{t("products.view_needs_media")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <Button onClick={handleExport} disabled={exporting} className="gap-2 w-full sm:w-auto">
                {exporting ? (
                  <>
                    <Spinner className="h-4 w-4" />
                    导出中...
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" />
                    导出产品
                  </>
                )}
              </Button>
            </CardContent>
          </Card>
        </div>);
}
