"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/contexts/i18n-context";
import { apiFetch } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MagnifyingGlass } from "@phosphor-icons/react";

interface SearchHit {
  kind: string;
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  href: string;
}

export function GlobalSearchPalette() {
  const { t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchHit[]>([]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const clean = query.trim();
    if (!open || !clean) {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await apiFetch(`/api/admin/search?q=${encodeURIComponent(clean)}`);
        const json = await res.json().catch(() => ({ data: [] }));
        if (res.ok && Array.isArray(json.data)) {
          setResults(json.data);
        }
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [open, query]);

  const jumpTo = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full max-w-xs justify-between text-xs text-muted-foreground"
        onClick={() => setOpen(true)}
      >
        <span className="flex items-center gap-2 truncate">
          <MagnifyingGlass className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t("search.trigger")}</span>
        </span>
        <kbd className="hidden sm:inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono">
          {t("search.shortcut")}
        </kbd>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("search.trigger")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("search.placeholder")}
            />
            <div className="max-h-80 overflow-y-auto divide-y rounded-md border">
              {!query.trim() ? (
                <div className="p-4 text-xs text-muted-foreground">{t("search.min_chars")}</div>
              ) : loading ? (
                <div className="p-4 text-xs text-muted-foreground">{t("common.loading")}</div>
              ) : results.length === 0 ? (
                <div className="p-4 text-xs text-muted-foreground">{t("search.empty")}</div>
              ) : (
                results.map((hit) => (
                  <button
                    key={`${hit.kind}:${hit.id}`}
                    type="button"
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-muted/60 transition-colors"
                    onClick={() => jumpTo(hit.href)}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-sm truncate">{hit.title}</div>
                      <div className="text-xs text-muted-foreground truncate">{hit.subtitle}</div>
                    </div>
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      {hit.badge}
                    </Badge>
                  </button>
                ))
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
