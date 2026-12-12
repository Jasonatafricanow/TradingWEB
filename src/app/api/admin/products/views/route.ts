import { NextRequest, NextResponse } from "next/server";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import {
  createSavedView,
  deleteSavedView,
  listSavedViews,
} from "@/services/admin/product-bulk-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    if (IS_DEMO_MODE) return NextResponse.json({ data: [] });
    const searchParams =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;
    const scope = (searchParams.get("scope") || "products").trim() || "products";
    const data = await listSavedViews(scope);
    return NextResponse.json({ data });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const body = await request.json();
    const view = await createSavedView({
      scope: typeof body.scope === "string" ? body.scope : "products",
      name: String(body.name || ""),
      filters: body.filters,
      userId: user.id,
    });
    return NextResponse.json({ data: view }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const searchParams =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;
    const id = String(searchParams.get("id") || "").trim();
    const scope = (searchParams.get("scope") || "products").trim() || "products";
    const deleted = await deleteSavedView(id, scope);
    if (!deleted) {
      return NextResponse.json({ error: API_MESSAGES.savedViewNotFound }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
