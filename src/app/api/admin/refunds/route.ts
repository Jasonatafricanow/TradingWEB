import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse, AuthError } from "@/services/auth/auth-middleware"
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope"
import { listRefunds, getRefund, createRefund, processRefund, confirmReturn, restockWebRefund, submitPayPalRefund, completeRefund } from "@/services/admin/refund-service"

// GET /api/admin/refunds?page=&pageSize=&status=&search=
export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const params = request.nextUrl.searchParams;
    const search = params.get("search")?.trim();
    const status = params.get("status")?.trim();
    const result = await listRefunds({
      page: Number(params.get("page")) || 1,
      pageSize: Number(params.get("pageSize")) || 50,
      search: search || undefined,
      status: status || undefined,
      storeId: allowedStoreId,
    })
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}

// POST /api/admin/refunds — 创建退款申请
export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request)
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = await request.json()
    const { order_id, reason, amount, evidence } = body
    if (!order_id || !reason || !amount) {
      return NextResponse.json({ error: "order_id, reason, and amount are required" }, { status: 400 })
    }
    const data = await createRefund({ order_id, reason, amount, evidence, processed_by: user.id, allowedStoreId })
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}

// PUT /api/admin/refunds — 审批/处理
export async function PUT(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request)
    const allowedStoreId = await resolveStaffStoreScope(user);
    const body = await request.json()
    const { id, action, admin_note, transaction_id, return_items } = body as {
      id: string
      action: "approved" | "rejected" | "returned" | "payout" | "reconcile" | "complete" | "restock"
      return_items?: Array<{ order_item_id: string; quantity: number }>
      transaction_id?: string
      admin_note?: string
    }

    if (!id || !action) {
      return NextResponse.json({ error: "id and action are required" }, { status: 400 })
    }

    let data
    if (action === "payout" || action === "reconcile" || action === "complete") {
      // Strictly require admin role (blocks managers even if granted the "refunds" section).
      if (user.role !== "admin") {
        throw new AuthError("Admin role required for refund payout or reconciliation", 403);
      }
      if (action === "payout") {
        const detail = await getRefund(id, allowedStoreId);
        const paymentMethod = (detail?.order as { payment_method?: string | null } | undefined)?.payment_method;
        if (detail && paymentMethod && paymentMethod !== "paypal") {
          data = await completeRefund(id, transaction_id, user.id, { allowedStoreId, adminNote: admin_note });
        } else if (detail && !paymentMethod) {
          data = await completeRefund(id, transaction_id, user.id, { allowedStoreId, adminNote: admin_note });
        } else {
          data = await submitPayPalRefund(id, user.id, { allowedStoreId });
        }
      } else {
        data = await completeRefund(id, transaction_id, user.id, { allowedStoreId, adminNote: admin_note });
      }
    } else if (action === "restock") {
      data = await restockWebRefund(id, user.id, return_items || [], allowedStoreId);
    } else if (action === "returned") {
      // Receipt confirmation is separate from repayment and inventory restocking.
      data = await confirmReturn(id, user.id, allowedStoreId)
    } else {
      data = await processRefund(id, action, admin_note, user.id, allowedStoreId)
    }
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
