import { NextRequest, NextResponse } from "next/server"
import { IS_DEMO_MODE } from "@/config/constants"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { logActionSafely } from "@/services/admin/audit-service"
import { db } from '@/lib/db'
import { eq, asc } from 'drizzle-orm'
import { emailTemplates } from '@/storage/database/shared/schema'

const DEMO_EMAIL_TEMPLATES = [
  { id: "demo-tpl-1", key: "payment_confirmed", name: "Payment Confirmed", subject: "Order {{order_no}} confirmed", body_html: "<p>Thank you for your payment.</p>", variables: "order_no,total_amount", is_active: true },
  { id: "demo-tpl-2", key: "shipped", name: "Order Shipped", subject: "Order {{order_no}} has shipped", body_html: "<p>Your tracking number is {{tracking_number}}.</p>", variables: "order_no,tracking_number", is_active: true },
  { id: "demo-tpl-3", key: "abandoned_cart", name: "Abandoned Cart", subject: "Complete your order", body_html: "<p>Your items are still waiting.</p>", variables: "customer_name,cart_url", is_active: true },
];

// GET /api/admin/email-templates
export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: DEMO_EMAIL_TEMPLATES })
    }
    const data = await db.select().from(emailTemplates).orderBy(asc(emailTemplates.key));
    return NextResponse.json({ data: data || [] })
  } catch (err) {
    return errorResponse(err)
  }
}

// PUT /api/admin/email-templates — 更新模板
export async function PUT(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const actor = await requireUser(request)
    const body = await request.json()
    const { id, subject, body_html, is_active } = body

    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 })

    const updateData: Record<string, unknown> = { updated_at: new Date() }
    if (subject !== undefined) updateData.subject = subject
    if (body_html !== undefined) updateData.body_html = body_html
    if (is_active !== undefined) updateData.is_active = is_active

    await db.update(emailTemplates).set(updateData as Partial<typeof emailTemplates.$inferInsert>).where(eq(emailTemplates.id, id));
    const [data] = await db.select().from(emailTemplates).where(eq(emailTemplates.id, id)).limit(1);
    await logActionSafely({
      userId: actor.id,
      action: "email_template.update",
      entityType: "email_template",
      entityId: String(id),
      details: { key: data?.key ?? null, is_active: data?.is_active ?? null },
    })
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
