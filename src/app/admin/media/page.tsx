"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useI18n } from "@/contexts/i18n-context";
import { translate } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getErrorMessage } from "@/lib/error-message";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Check, Copy, MagnifyingGlass, Trash, Upload } from "@phosphor-icons/react";

interface MediaReferenceItem {
  entity_type: string;
  record_id: string;
  product_id: string;
  product_title: string;
  variant_title?: string | null;
}

interface MediaItem {
  id: string;
  filename: string;
  original_name: string;
  mime_type: string;
  size: number;
  url: string;
  alt_text: string | null;
  usage_count?: number;
  created_at: string;
}

export default function AdminMediaPage() {
  const { t, locale } = useI18n();
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MediaItem | null>(null);
  const [deleteReferences, setDeleteReferences] = useState<MediaReferenceItem[]>([]);
  const [referencesLoading, setReferencesLoading] = useState(false);
  const [replaceMediaId, setReplaceMediaId] = useState("");
  const [replaceUrl, setReplaceUrl] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchMedia = useCallback(async (search?: string, targetPage = 1) => {
    try {
      const { apiFetch } = await import("@/lib/client-api");
      const params = new URLSearchParams();
      if (search) params.set("search", search);
      params.set("page", String(targetPage));
      params.set("limit", String(pageSize));
      const res = await apiFetch(`/api/admin/media?${params}`);
      if (res.ok) {
        const data = await res.json();
        const rows = data.data || [];
        setMedia(rows);
        setTotal(typeof data.total === "number" ? data.total : rows.length);
      }
    } catch (err) {
      console.warn("[admin/media] failed to load media:", err);
    } finally {
      setLoading(false);
    }
  }, [pageSize]);

  useEffect(() => {
    fetchMedia(searchQuery, page);
  }, [fetchMedia, page]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const { apiFetch } = await import("@/lib/client-api");
      const res = await apiFetch("/api/admin/media/upload", {
        method: "POST",
        body: formData,
      });
      if (res.ok) {
        setPage(1);
        fetchMedia(searchQuery, 1);
      } else {
        let errorMsg = "Upload failed";
        const contentType = res.headers.get("content-type");
        if (contentType && contentType.includes("application/json")) {
          const data = await res.json();
          errorMsg = getErrorMessage(data.error, "Upload failed");
        } else {
          errorMsg = `Upload failed (HTTP ${res.status})`;
        }
        alert(errorMsg);
      }
    } catch {
      alert("Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleCopyUrl = async (item: MediaItem) => {
    try {
      await navigator.clipboard.writeText(item.url);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = item.url;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      if (textarea.parentNode) textarea.parentNode.removeChild(textarea);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const openDeleteDialog = async (item: MediaItem) => {
    setDeleteTarget(item);
    setDeleteReferences([]);
    setReplaceMediaId("");
    setReplaceUrl("");
    setDeleteError(null);
    setReferencesLoading(true);
    try {
      const { apiFetch } = await import("@/lib/client-api");
      const res = await apiFetch(`/api/admin/media?references_for=${encodeURIComponent(item.id)}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.data?.references) {
        setDeleteReferences(json.data.references);
      }
    } catch (err) {
      console.warn("[admin/media] reference lookup failed; server will re-check on delete:", err);
    } finally {
      setReferencesLoading(false);
    }
  };

  const handleDelete = async (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const { apiFetch } = await import("@/lib/client-api");
      const params = new URLSearchParams({ id: deleteTarget.id });
      if (replaceMediaId) params.set("replace_with_media_id", replaceMediaId);
      else if (replaceUrl.trim()) params.set("replace_with_url", replaceUrl.trim());
      const res = await apiFetch(`/api/admin/media?${params}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setDeleteTarget(null);
        const nextPage = media.length === 1 && page > 1 ? page - 1 : page;
        setPage(nextPage);
        fetchMedia(searchQuery, nextPage);
      } else {
        if (Array.isArray(json.references)) {
          setDeleteReferences(json.references);
        }
        setDeleteError(getErrorMessage(json.error, "Delete failed"));
      }
    } catch {
      setDeleteError("Delete failed");
    } finally {
      setDeleting(false);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setPage(1);
    fetchMedia(searchQuery, 1);
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  if (loading) {
    return (
      <div className="flex"><div className="flex-1 p-8 space-y-4">
          <Skeleton className="h-8 w-48" />
          <div className="grid grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-48 rounded-lg" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
    <div className="mx-auto max-w-6xl p-6 lg:p-8">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">媒体库</h1>
              <p className="mt-1 text-sm text-muted-foreground">{total} 个文件</p>
            </div>
            <div className="flex gap-2">
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleUpload}
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
              />
              <Button onClick={() => fileInputRef.current?.click()} disabled={uploading} className="gap-2">
                <Upload className="h-4 w-4" />
                {uploading ? "上传中..." : "上传文件"}
              </Button>
            </div>
          </div>

          <form onSubmit={handleSearch} className="mb-6">
            <div className="relative max-w-sm">
              <MagnifyingGlass className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="搜索文件名..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
              />
            </div>
          </form>

          {media.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                暂无媒体文件，点击上传按钮添加
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
              {media.map((item) => (
                <Card
                  key={item.id}
                  className="group overflow-hidden hover:shadow-md transition-shadow cursor-pointer"
                  onClick={() => handleCopyUrl(item)}
                >
                  <div className="relative aspect-square bg-gray-100">
                    <img
                      src={item.url}
                      alt={item.alt_text || item.original_name}
                      className="w-full h-full object-cover"
                      onError={(e) => { (e.target as HTMLImageElement).src = "/placeholder.svg"; }}
                    />
                    <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                      {copiedId === item.id ? (
                        <span className="flex items-center gap-1 text-white text-xs bg-green-500 px-2 py-1 rounded">
                          <Check className="h-3 w-3" /> 已复制
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 text-white text-xs bg-blue-500 px-2 py-1 rounded">
                          <Copy className="h-3 w-3" /> 复制链接
                        </span>
                      )}
                    </div>
                    <button
                      onClick={(e) => { e.stopPropagation(); openDeleteDialog(item); }}
                      className="absolute top-2 right-2 bg-red-500 text-white p-1.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-600"
                    >
                      <Trash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="p-2 space-y-1">
                    <p className="text-xs truncate text-gray-700" title={item.original_name}>{item.original_name}</p>
                    <div className="flex items-center justify-between gap-1">
                      <p className="text-[10px] text-muted-foreground">{formatSize(item.size)}</p>
                      <Badge variant={(item.usage_count ?? 0) > 0 ? "secondary" : "outline"} className="text-[10px] px-1.5 py-0">
                        {(item.usage_count ?? 0) > 0
                          ? translate(locale, "media.in_use_badge", { count: item.usage_count ?? 0 })
                          : t("media.unused_badge")}
                      </Badge>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="mt-6 flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                {page} / {totalPages}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => {
                    setLoading(true);
                    setPage((p) => Math.max(1, p - 1));
                  }}
                >
                  {t("products.picker_prev")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => {
                    setLoading(true);
                    setPage((p) => Math.min(totalPages, p + 1));
                  }}
                >
                  {t("products.picker_next")}
                </Button>
              </div>
            </div>
          )}
        </div>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除 "{deleteTarget?.original_name}" 吗？此操作不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {referencesLoading ? (
            <p className="text-xs text-muted-foreground">{t("media.checking_references")}</p>
          ) : deleteReferences.length > 0 && (
            <div className="space-y-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs">
              <p className="font-medium text-amber-900">
                {translate(locale, "media.replace_required_hint", { count: deleteReferences.length })}
              </p>
              <div className="max-h-24 overflow-y-auto space-y-1 text-amber-800">
                {deleteReferences.slice(0, 8).map((ref) => (
                  <div key={`${ref.entity_type}:${ref.record_id}`}>
                    · {ref.product_title}{ref.variant_title ? ` (${ref.variant_title})` : ""}
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <label className="block font-medium text-gray-800">{t("media.replace_label")}</label>
                <select
                  className="w-full rounded border bg-white px-2 py-1.5 text-xs"
                  value={replaceMediaId}
                  onChange={(e) => { setReplaceMediaId(e.target.value); if (e.target.value) setReplaceUrl(""); }}
                >
                  <option value="">{t("media.select_existing")}</option>
                  {media
                    .filter((m) => m.id !== deleteTarget?.id)
                    .map((m) => (
                      <option key={m.id} value={m.id}>{m.original_name}</option>
                    ))}
                </select>
                <Input
                  placeholder={t("media.replace_url_placeholder")}
                  value={replaceUrl}
                  disabled={Boolean(replaceMediaId)}
                  onChange={(e) => setReplaceUrl(e.target.value)}
                />
              </div>
            </div>
          )}
          {deleteError && <p className="text-xs text-red-600">{deleteError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} disabled={deleting} className="bg-red-600 hover:bg-red-700">
              {deleting ? "删除中..." : "删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
