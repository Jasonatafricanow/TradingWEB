import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";

function parseSettingValue(value: string | null): unknown {
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}

function getPaymentRuntimeStatus(): Record<string, unknown> {
  const paypalClientId = Boolean(process.env.PAYPAL_CLIENT_ID);
  const paypalClientSecret = Boolean(process.env.PAYPAL_CLIENT_SECRET);
  const stripePublicKey = Boolean(process.env.STRIPE_PUBLIC_KEY);
  const stripeSecretKey = Boolean(process.env.STRIPE_SECRET_KEY);

  return {
    source: "env",
    paypalConfigured: paypalClientId && paypalClientSecret,
    paypalClientIdConfigured: paypalClientId,
    paypalClientSecretConfigured: paypalClientSecret,
    paypalSandbox: process.env.PAYPAL_SANDBOX !== "false",
    stripeConfigured: stripePublicKey && stripeSecretKey,
    stripePublicKeyConfigured: stripePublicKey,
    stripeSecretKeyConfigured: stripeSecretKey,
    stripeSandbox: process.env.STRIPE_SANDBOX !== "false",
  };
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);

    let rows: { key: string; value: string | null }[] = [];
    try {
      const [result] = await db.$client.execute(
        "SELECT `key`, `value` FROM `site_settings` WHERE `key` LIKE 'site.%'"
      );
      rows = result as { key: string; value: string | null }[];
    } catch {
      rows = [];
    }

    const result: {
      site: Record<string, unknown>;
      payment: Record<string, unknown>;
    } = { site: {}, payment: getPaymentRuntimeStatus() };

    for (const row of rows) {
      const dotIdx = row.key.indexOf(".");
      if (dotIdx < 1) continue;
      const field = row.key.slice(dotIdx + 1);
      result.site[field] = parseSettingValue(row.value);
    }
    if (!result.site.siteName && typeof result.site.name === "string") {
      result.site.siteName = result.site.name;
    }
    if (!result.site.contactEmail && typeof result.site.supportEmail === "string") {
      result.site.contactEmail = result.site.supportEmail;
    }

    return NextResponse.json({ data: result });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    const body = await request.json();
    const changedKeys: string[] = [];

    if (!body?.site || typeof body.site !== "object" || Array.isArray(body.site)) {
      return NextResponse.json({ error: API_MESSAGES.siteSettingsRequired }, { status: 400 });
    }
    const siteEntries = { ...(body.site as Record<string, unknown>) };
    // Keep public storefront keys (site.name / site.supportEmail) synchronized with admin keys.
    if (siteEntries.siteName !== undefined && siteEntries.name === undefined) {
      siteEntries.name = siteEntries.siteName;
    }
    if (siteEntries.contactEmail !== undefined && siteEntries.supportEmail === undefined) {
      siteEntries.supportEmail = siteEntries.contactEmail;
    }
    for (const [field, value] of Object.entries(siteEntries)) {
      const stored = value === null || value === undefined ? "" : String(value);
      await db.$client.execute(
        "INSERT INTO `site_settings` (`key`, `value`) VALUES (?, ?) " +
          "ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)",
        [`site.${field}`, stored]
      );
      changedKeys.push(`site.${field}`);
    }

    if (changedKeys.length > 0) {
      await logActionSafely({ userId: actor.id, action: "settings.update", entityType: "site_settings", details: { keys: changedKeys } });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err);
  }
}
