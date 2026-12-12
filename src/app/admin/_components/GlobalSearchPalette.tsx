"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/contexts/i18n-context";
import { apiFetch } from "@/lib/client-api";
import { ADMIN_NAV_GROUPS, canRoleAccessAdminPath } from "@/components/admin-navigation";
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

interface GlobalSearchPaletteProps {
  staffRole?: string | null;
  staffSections?: string[];
}

export function GlobalSearchPalette({ staffRole, staffSections }: GlobalSearchPaletteProps = {}) {
  const { t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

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

  const navHits = useMemo<SearchHit[]>(() => {
    const clean = query.trim().toLowerCase();
    const list: SearchHit[] = [];
    for (const group of ADMIN_NAV_GROUPS) {
      const groupLabel = t(group.labelKey);
      for (const item of group.items) {
        if (staffRole && !canRoleAccessAdminPath(item.href, staffRole, staffSections)) continue;
        const label = t(item.labelKey);
        if (!clean || label.toLowerCase().includes(clean) || item.id.toLowerCase().includes(clean) || item.href.toLowerCase().includes(clean) || groupLabel.toLowerCase().includes(clean)) {
          list.push({
            kind: "page",
            id: item.id,
            title: label,
            subtitle: `${groupLabel} · ${item.href}`,
            badge: t("search.badge_page"),
            href: item.href,
          });
        }
      }
    }
    return clean ? list.slice(0, 6) : list.slice(0, 10);
  }, [query, staffRole, staffSections, t]);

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

  const combinedHits = useMemo(() => {
    if (!query.trim()) return navHits;
    return [...navHits, ...results];
  }, [query, navHits, results]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, results.length, open]);

  const jumpTo = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (combinedHits.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % combinedHits.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + combinedHits.length) % combinedHits.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = combinedHits[activeIndex] || combinedHits[0];
      if (target) jumpTo(target.href);
    }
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
              onKeyDown={handleInputKeyDown}
              placeholder={t("search.placeholder")}
            />
            {!query.trim() && (
              <div className="text-[11px] font-medium text-muted-foreground px-1">{t("search.quick_pages")}</div>
            )}
            <div className="max-h-80 overflow-y-auto divide-y rounded-md border">
              {loading && combinedHits.length === 0 ? (
                <div className="p-4 text-xs text-muted-foreground">{t("common.loading")}</div>
              ) : combinedHits.length === 0 ? (
                <div className="p-4 text-xs text-muted-foreground">{t("search.empty")}</div>
              ) : (
                combinedHits.map((hit, idx) => (
                  <button
                    key={`${hit.kind}:${hit.id}`}
                    type="button"
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors ${
                      idx === activeIndex ? "bg-blue-50/70" : "hover:bg-muted/60"
                    }`}
                    onMouseEnter={() => setActiveIndex(idx)}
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
            <div className="text-[11px] text-muted-foreground flex items-center justify-between px-1">
              <span>{t("search.keyboard_hint")}</span>
              {loading && <span>{t("common.loading")}</span>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
