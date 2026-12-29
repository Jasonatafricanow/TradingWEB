import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/lib/db";
import { users } from "@/storage/database/shared/schema";
import { logActionSafely } from "@/services/admin/audit-service";
import { parsePosJson, posApiErrorResponse } from "@/services/admin/pos-api-response";
import { PosApiError } from "@/services/admin/pos-errors";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { requirePosAccountUser } from "../_pos-account-auth";

const WALKIN_EMAIL_SUFFIX = "@pos.invalid";

const createPosCustomerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(255).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
}).strict();

function publicEmail(email: string | null | undefined): string | null {
  if (!email || email.toLowerCase().endsWith(WALKIN_EMAIL_SUFFIX)) return null;
  return email;
}

// GET /api/admin/pos/customers?limit=50&search=<q>
export async function GET(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const params = request.nextUrl.searchParams;
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(params.get("limit")) || 50)));
    const search = (params.get("search") ?? "").trim();

    const escapedSearch = search.replace(/[\\%_]/g, "\\$&");
    const likePattern = `%${escapedSearch}%`;
    const searchClause = search
      ? " AND (u.name LIKE ? ESCAPE '\\\\' OR (u.email NOT LIKE '%@pos.invalid' AND u.email LIKE ? ESCAPE '\\\\') OR u.phone LIKE ? ESCAPE '\\\\')"
      : "";
    const searchParams = search ? [likePattern, likePattern, likePattern] : [];

    // Explicit column projection (never SELECT u.* or expose password_hash).
    // Include customers who ordered at this store or have not ordered at any other store yet
    // (e.g., walk-in / newly created customers), while preventing cross-store customer enumeration.
    // Explicit COLLATE utf8mb4_unicode_ci avoids ER_CANT_AGGREGATE_2COLLATIONS between
    // 0000_legal_malcolm_colcord tables (orders/staff) and 0003_create_users_table (users).
    const [rows] = await db.$client.execute(
      `SELECT u.id, u.name, u.email, u.phone,
              COALESCE(sc.orders_count, 0) AS orders_count
       FROM users u
       LEFT JOIN (
         SELECT o.user_id, COUNT(*) AS orders_count
         FROM orders o
         WHERE o.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
         GROUP BY o.user_id
       ) sc ON sc.user_id COLLATE utf8mb4_unicode_ci = u.id COLLATE utf8mb4_unicode_ci
       WHERE u.is_active = TRUE
         AND (
           sc.orders_count IS NOT NULL
           OR NOT EXISTS (
             SELECT 1 FROM orders other_o
             WHERE other_o.user_id COLLATE utf8mb4_unicode_ci = u.id COLLATE utf8mb4_unicode_ci
               AND other_o.store_id IS NOT NULL
               AND other_o.store_id COLLATE utf8mb4_unicode_ci <> ? COLLATE utf8mb4_unicode_ci
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM staff st
           WHERE st.user_id COLLATE utf8mb4_unicode_ci = u.id COLLATE utf8mb4_unicode_ci
         )
         ${searchClause}
       ORDER BY COALESCE(sc.orders_count, 0) DESC, u.created_at DESC
       LIMIT ?`,
      [operator.storeId, operator.storeId, ...searchParams, String(limit)],
    );

    const data = ((rows as Array<{
      id: string;
      name: string | null;
      email: string;
      phone: string | null;
      orders_count: number | string;
    }>) || []).map((row) => ({
      id: row.id,
      name: row.name ?? publicEmail(row.email) ?? row.phone ?? row.id,
      email: publicEmail(row.email),
      phone: row.phone ?? null,
      orders_count: Number(row.orders_count || 0),
    }));

    return NextResponse.json({ data });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}

// POST /api/admin/pos/customers
export async function POST(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const raw = await parsePosJson(request);
    const parsed = createPosCustomerSchema.safeParse({
      name: raw.name,
      email: raw.email === "" ? null : raw.email,
      phone: raw.phone === "" ? null : raw.phone,
    });
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; ");
      throw new PosApiError("CUSTOMER_REQUEST_INVALID", msg, 400);
    }

    const id = randomUUID();
    const providedEmail = parsed.data.email ? parsed.data.email.toLowerCase() : null;
    if (providedEmail) {
      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, providedEmail))
        .limit(1);
      if (existing) {
        throw new PosApiError("CUSTOMER_EMAIL_EXISTS", "Customer email already exists", 409);
      }
    }

    const storedEmail = providedEmail ?? `walkin+${id}${WALKIN_EMAIL_SUFFIX}`;
    try {
      await db.insert(users).values({
        id,
        email: storedEmail,
        name: parsed.data.name,
        phone: parsed.data.phone ?? null,
        is_active: true,
      });
    } catch (insertError) {
      const code = (insertError as { code?: string; cause?: { code?: string } })?.code
        ?? (insertError as { cause?: { code?: string } })?.cause?.code;
      if (code === "ER_DUP_ENTRY" && providedEmail) {
        throw new PosApiError("CUSTOMER_EMAIL_EXISTS", "Customer email already exists", 409);
      }
      throw insertError;
    }

    await logActionSafely({
      userId: user.id,
      action: "pos.customer.create",
      entityType: "customer",
      entityId: id,
      details: { storeId: operator.storeId, operatorStaffId: operator.staffId, hasEmail: Boolean(providedEmail) },
    });

    return NextResponse.json({
      data: {
        id,
        name: parsed.data.name,
        email: providedEmail,
        phone: parsed.data.phone ?? null,
        orders_count: 0,
      },
    }, { status: 201 });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
