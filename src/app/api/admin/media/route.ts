import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { and, desc, eq, like, sql } from "drizzle-orm";
import { deleteMediaStorageObject } from "@/services/media/media-storage";
import {
  attachMediaUsageCounts,
  findMediaReferences,
  replaceAndOptionalDeleteMedia,
} from "@/services/media/media-usage-service";
import { API_MESSAGES } from "@/lib/api-messages";
import { logActionSafely } from "@/services/admin/audit-service";

export const runtime = "nodejs";

function parsePositiveInt(value: string | null, fallback: number, max: number): number {
  const parsed = Number.parseInt(value || "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

async function getDb() {
  return (await import("@/lib/db")).db;
}

async function getMediaTable() {
  return (await import("@/storage/database/shared/schema")).mediaLibrary;
}

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);

    const url = new URL(request.url);
    const referencesFor = (url.searchParams.get("references_for") || "").trim();
    const db = await getDb();
    const mediaTable = await getMediaTable();

    if (referencesFor) {
      const [record] = await db
        .select()
        .from(mediaTable)
        .where(eq(mediaTable.id, referencesFor))
        .limit(1);
      if (!record) {
        return NextResponse.json({ error: API_MESSAGES.mediaNotFound }, { status: 404 });
      }
      const references = await findMediaReferences({ url: record.url, filename: record.filename });
      return NextResponse.json({
        data: {
          media: record,
          usage_count: references.length,
          references,
        },
      });
    }

    const search = (url.searchParams.get("search") || "").trim().slice(0, 100);
    const page = parsePositiveInt(url.searchParams.get("page"), 1, 10000);
    const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 100);
    const offset = (page - 1) * limit;

    const whereClause = search
      ? and(like(mediaTable.original_name, `%${search}%`))
      : undefined;

    const [rows, countResult] = await Promise.all([
      db
        .select()
        .from(mediaTable)
        .where(whereClause)
        .orderBy(desc(mediaTable.created_at))
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql`count(*)` })
        .from(mediaTable)
        .where(whereClause)
        .then((r) => Number(r[0]?.count || 0)),
    ]);

    const enriched = await attachMediaUsageCounts(rows);

    return NextResponse.json({
      data: enriched,
      total: countResult,
      page,
      limit,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const user = await requireUser(request);
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action || "").trim();

    if (action !== "replace") {
      return NextResponse.json({ error: API_MESSAGES.mediaUnsupportedAction }, { status: 400 });
    }

    const result = await replaceAndOptionalDeleteMedia({
      sourceMediaId: String(body.source_media_id || "").trim(),
      replaceWithMediaId: typeof body.replace_with_media_id === "string" ? body.replace_with_media_id : null,
      replaceWithUrl: typeof body.replace_with_url === "string" ? body.replace_with_url : null,
      deleteSource: Boolean(body.delete_source),
      userId: user.id,
    });

    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const user = await requireUser(request);

    const url = new URL(request.url);
    const id = (url.searchParams.get("id") || "").trim();
    const replaceWithMediaId = (url.searchParams.get("replace_with_media_id") || "").trim();
    const replaceWithUrl = (url.searchParams.get("replace_with_url") || "").trim();

    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    const db = await getDb();
    const mediaTable = await getMediaTable();

    const [record] = await db
      .select()
      .from(mediaTable)
      .where(eq(mediaTable.id, id))
      .limit(1);

    if (!record) {
      return NextResponse.json({ error: "Media not found" }, { status: 404 });
    }

    const references = await findMediaReferences({ url: record.url, filename: record.filename });
    if (references.length > 0) {
      if (!replaceWithMediaId && !replaceWithUrl) {
        return NextResponse.json(
          {
            error: API_MESSAGES.mediaInUse,
            code: "MEDIA_IN_USE",
            usage_count: references.length,
            references,
          },
          { status: 409 },
        );
      }

      const replaced = await replaceAndOptionalDeleteMedia({
        sourceMediaId: id,
        replaceWithMediaId: replaceWithMediaId || null,
        replaceWithUrl: replaceWithUrl || null,
        deleteSource: true,
        userId: user.id,
      });
      return NextResponse.json({ success: true, ...replaced });
    }

    await deleteMediaStorageObject({ filename: record.filename, url: record.url });
    await db.delete(mediaTable).where(eq(mediaTable.id, id));
    await logActionSafely({
      userId: user.id,
      action: "media_delete",
      entityType: "media",
      entityId: id,
      details: { url: record.url, filename: record.filename },
    });

    return NextResponse.json({ success: true, replaced_count: 0 });
  } catch (err) {
    return errorResponse(err);
  }
}
