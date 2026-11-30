"use client";

import { useI18n } from "@/contexts/i18n-context";
import { useCurrency } from "@/contexts/currency-context";
import type { StorefrontZone } from "@/hooks/use-storefront-facts";

/** 配送区运费表：直接读 /api/delivery-zones 的真实配置（与结账页同源）。 */
export function ZoneRatesTable({
  zones,
  headClassName = "",
}: {
  zones: StorefrontZone[] | null;
  headClassName?: string;
}) {
  const { t, locale } = useI18n();
  const { format } = useCurrency();

  if (!zones || zones.length === 0) return null;

  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr className={`border-b border-border ${headClassName}`}>
          <th className="px-6 py-3 text-left font-medium text-muted-foreground">{t("home.fulfilment.zone")}</th>
          <th className="px-6 py-3 text-right font-medium text-muted-foreground">{t("home.fulfilment.rate")}</th>
          <th className="px-6 py-3 text-right font-medium text-muted-foreground">{t("home.fulfilment.free")}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border-subtle">
        {zones.map((z) => (
          <tr key={z.id}>
            <td className="px-6 py-4">
              <span className="font-medium">{locale === "zh" ? z.name : z.name_en || z.name}</span>
            </td>
            <td className="px-6 py-4 text-right tabular-nums">{format(Number(z.base_rate))}</td>
            <td className="px-6 py-4 text-right tabular-nums text-muted-foreground">
              {z.free_shipping_min != null && Number(z.free_shipping_min) > 0 ? format(Number(z.free_shipping_min)) : "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
