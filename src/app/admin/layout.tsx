"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import { useAuth } from "@/contexts/auth-context";
import { useI18n } from "@/contexts/i18n-context";
import { AdminSidebar } from "@/components/admin-sidebar";
import { canRoleAccessAdminPath } from "@/components/admin-navigation";
import { ErrorBoundary } from "@/components/error-boundary";
import { BreadcrumbProvider } from "./_components/breadcrumb-context";
import { GlobalSearchPalette } from "./_components/GlobalSearchPalette";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { List } from "@phosphor-icons/react";

type StaffGateStatus = "loading" | "ready" | "denied" | "error";

export default function AdminLayout({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [staffStatus, setStaffStatus] = useState<StaffGateStatus>("loading");
  const [staffRole, setStaffRole] = useState<string | null>(null);
  const [staffName, setStaffName] = useState<string | null>(null);
  const [staffSections, setStaffSections] = useState<string[] | undefined>(undefined);
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading } = useAuth();
  const { t } = useI18n();

  // ── 鉴权闸门：未登录 → 跳登录页，带 redirect 回跳 ──
  useEffect(() => {
    if (!loading && !user) {
      router.replace(`/auth/login?redirect=${encodeURIComponent(pathname)}`);
    }
  }, [loading, user, router, pathname]);

  const verifyStaff = useCallback(async () => {
    setStaffStatus("loading");
    try {
      const res = await apiFetch("/api/admin/staff/me");
      if (res.status === 401 || res.status === 403) {
        setStaffStatus("denied");
        toast.error(t("errors.access_denied"));
        router.replace("/");
        return;
      }
      if (!res.ok) {
        setStaffStatus("error");
        return;
      }
      const json = await res.json();
      if (!json?.data?.role) {
        setStaffStatus("denied");
        toast.error(t("errors.access_denied"));
        router.replace("/");
        return;
      }
      setStaffRole(String(json.data.role));
      setStaffName(typeof json.data.name === "string" ? json.data.name : null);
      setStaffSections(Array.isArray(json.data.sections) ? json.data.sections : undefined);
      setStaffStatus("ready");
    } catch {
      setStaffStatus("error");
    }
  }, [router, t]);

  useEffect(() => {
    if (!loading && user) {
      void verifyStaff();
    }
  }, [loading, user, verifyStaff]);

  if (loading || (user && staffStatus === "loading")) {
    return (
      <div className="flex h-screen items-center justify-center text-sm text-gray-500">
        {t("common.loading")}
      </div>
    );
  }

  if (!user || staffStatus === "denied") return null;

  if (staffStatus === "error") {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-gray-600">{t("admin.staff_check_failed")}</p>
        <Button size="sm" variant="outline" onClick={() => void verifyStaff()}>
          {t("admin.retry_verify")}
        </Button>
      </div>
    );
  }

  const routeAllowed = canRoleAccessAdminPath(pathname, staffRole, staffSections);
  const sidebarProps = { staffRole, staffName, staffSections };

  return (
    <BreadcrumbProvider>
      {/* Mobile header bar */}
      <div className="fixed top-0 left-0 right-0 z-50 flex h-14 items-center gap-3 border-b border-gray-200 bg-white px-4 md:hidden">
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={t("admin.mobile_menu")}
            >
              <List className="h-5 w-5" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 p-0">
            <AdminSidebar {...sidebarProps} />
          </SheetContent>
        </Sheet>
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded bg-blue-600">
            <span className="text-xs font-bold text-white">GT</span>
          </div>
          <span className="text-sm font-bold text-gray-900">{t("admin.brand")}</span>
        </div>
      </div>

      <div className="flex h-screen overflow-hidden bg-gray-50">
        {/* Desktop sidebar */}
        <div className="hidden md:block">
          <AdminSidebar {...sidebarProps} />
        </div>

        {/* Main content */}
        <main className="flex-1 overflow-y-auto pt-14 md:pt-0">
          <div className="mx-auto max-w-7xl px-6 pt-4 lg:px-8 flex items-center justify-end gap-3 print:hidden">
            <GlobalSearchPalette staffRole={staffRole} staffSections={staffSections} />
          </div>
          <div className="mx-auto max-w-7xl p-6 lg:p-8 pt-3">
            {routeAllowed ? (
              <ErrorBoundary resetKey={pathname}>
                {children}
              </ErrorBoundary>
            ) : (
              <div className="mx-auto max-w-md rounded-xl border bg-white p-8 text-center shadow-sm">
                <h2 className="text-base font-semibold text-gray-900">{t("errors.access_denied")}</h2>
                <p className="mt-2 text-sm text-gray-500">{t("admin.access_denied_desc")}</p>
                <div className="mt-4">
                  <Link href="/admin">
                    <Button size="sm" variant="outline">{t("nav.dashboard")}</Button>
                  </Link>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </BreadcrumbProvider>
  );
}
