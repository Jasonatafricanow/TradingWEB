import { NextRequest, NextResponse } from "next/server";
import { API_MESSAGES } from "@/lib/api-messages";
import { isAuthorizedCronRequest } from "@/lib/cron-auth";
import { runDueScheduledProductPublishes } from "@/services/admin/product-lifecycle-service";

export async function POST(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: API_MESSAGES.cronUnauthorized }, { status: 401 });
  }
  try {
    const result = await runDueScheduledProductPublishes();
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const { isDemoModeReadOnlyError } = await import("@/lib/errors");
    if (isDemoModeReadOnlyError(error)) {
      const { errorResponse } = await import("@/services/auth/auth-middleware");
      return errorResponse(error);
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : API_MESSAGES.productSchedulePublishFailed },
      { status: 500 },
    );
  }
}
