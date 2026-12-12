import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";

export type PromotionCampaignType = "flash_sale" | "spend_threshold" | "bundle" | "free_shipping";

export interface PromotionCampaign {
  id: string;
  name: string;
  type: PromotionCampaignType;
  discount_type: "percentage" | "fixed";
  discount_value: number;
  min_spend: number;
  priority: number;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
  notes: string | null;
  created_at: string;
}

const SETTINGS_KEY = "promotions.campaigns";
const ALLOWED_TYPES = new Set<PromotionCampaignType>(["flash_sale", "spend_threshold", "bundle", "free_shipping"]);
const demoCampaignStore: PromotionCampaign[] = [];

async function loadCampaigns(): Promise<PromotionCampaign[]> {
  if (IS_DEMO_MODE) return [...demoCampaignStore];
  try {
    const [rows] = await db.$client.execute(
      "SELECT `value` FROM `site_settings` WHERE `key` = ? LIMIT 1",
      [SETTINGS_KEY],
    );
    const first = (rows as Array<{ value?: string | null }>)[0];
    if (!first?.value) return [];
    const parsed = JSON.parse(first.value);
    return Array.isArray(parsed) ? (parsed as PromotionCampaign[]) : [];
  } catch {
    return [];
  }
}

async function saveCampaigns(campaigns: PromotionCampaign[]): Promise<void> {
  if (IS_DEMO_MODE) {
    demoCampaignStore.splice(0, demoCampaignStore.length, ...campaigns);
    return;
  }
  await db.$client.execute(
    "INSERT INTO `site_settings` (`key`, `value`) VALUES (?, ?) " +
      "ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)",
    [SETTINGS_KEY, JSON.stringify(campaigns)],
  );
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const data = await loadCampaigns();
    return NextResponse.json({ data: data.sort((a, b) => a.priority - b.priority) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") throw new AuthError("Admin role required", 403);

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 120) : "";
    const type = typeof body?.type === "string" ? (body.type as PromotionCampaignType) : ("" as PromotionCampaignType);
    if (!name || !ALLOWED_TYPES.has(type)) {
      return NextResponse.json({ error: API_MESSAGES.campaignInvalid }, { status: 400 });
    }

    const item: PromotionCampaign = {
      id: randomUUID(),
      name,
      type,
      discount_type: body?.discount_type === "fixed" ? "fixed" : "percentage",
      discount_value: Math.max(0, Number(body?.discount_value) || 0),
      min_spend: Math.max(0, Number(body?.min_spend) || 0),
      priority: Number.isFinite(Number(body?.priority)) ? Math.trunc(Number(body?.priority)) : 10,
      starts_at: typeof body?.starts_at === "string" && body.starts_at.trim() ? body.starts_at.trim() : null,
      ends_at: typeof body?.ends_at === "string" && body.ends_at.trim() ? body.ends_at.trim() : null,
      is_active: body?.is_active !== false,
      notes: typeof body?.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 500) : null,
      created_at: new Date().toISOString(),
    };

    const current = await loadCampaigns();
    const next = [...current, item];
    await saveCampaigns(next);

    await logActionSafely({
      userId: actor.id,
      action: "promotion_campaign.create",
      entityType: "promotion_campaign",
      entityId: item.id,
      details: { name: item.name, type: item.type, priority: item.priority },
    });

    return NextResponse.json({ data: item }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") throw new AuthError("Admin role required", 403);

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const id = typeof body?.id === "string" ? body.id.trim() : "";
    if (!id) return NextResponse.json({ error: API_MESSAGES.campaignNotFound }, { status: 400 });

    const current = await loadCampaigns();
    const idx = current.findIndex((c) => c.id === id);
    if (idx < 0) return NextResponse.json({ error: API_MESSAGES.campaignNotFound }, { status: 404 });

    const prev = current[idx];
    const nextType = typeof body?.type === "string" && ALLOWED_TYPES.has(body.type as PromotionCampaignType)
      ? (body.type as PromotionCampaignType)
      : prev.type;
    const updated: PromotionCampaign = {
      ...prev,
      name: typeof body?.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : prev.name,
      type: nextType,
      discount_type: body?.discount_type === "fixed" ? "fixed" : body?.discount_type === "percentage" ? "percentage" : prev.discount_type,
      discount_value: body?.discount_value !== undefined ? Math.max(0, Number(body.discount_value) || 0) : prev.discount_value,
      min_spend: body?.min_spend !== undefined ? Math.max(0, Number(body.min_spend) || 0) : prev.min_spend,
      priority: body?.priority !== undefined && Number.isFinite(Number(body.priority)) ? Math.trunc(Number(body.priority)) : prev.priority,
      starts_at: body?.starts_at !== undefined ? (typeof body.starts_at === "string" && body.starts_at.trim() ? body.starts_at.trim() : null) : prev.starts_at,
      ends_at: body?.ends_at !== undefined ? (typeof body.ends_at === "string" && body.ends_at.trim() ? body.ends_at.trim() : null) : prev.ends_at,
      is_active: body?.is_active !== undefined ? Boolean(body.is_active) : prev.is_active,
      notes: body?.notes !== undefined ? (typeof body.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 500) : null) : prev.notes,
    };

    const next = current.map((c, i) => (i === idx ? updated : c));
    await saveCampaigns(next);

    await logActionSafely({
      userId: actor.id,
      action: "promotion_campaign.update",
      entityType: "promotion_campaign",
      entityId: id,
      details: { name: updated.name, is_active: updated.is_active },
    });

    return NextResponse.json({ data: updated });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") throw new AuthError("Admin role required", 403);

    const id = request.nextUrl.searchParams.get("id")?.trim() || "";
    if (!id) return NextResponse.json({ error: API_MESSAGES.campaignNotFound }, { status: 400 });

    const current = await loadCampaigns();
    const next = current.filter((c) => c.id !== id);
    if (next.length === current.length) {
      return NextResponse.json({ error: API_MESSAGES.campaignNotFound }, { status: 404 });
    }

    await saveCampaigns(next);
    await logActionSafely({
      userId: actor.id,
      action: "promotion_campaign.delete",
      entityType: "promotion_campaign",
      entityId: id,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err);
  }
}
