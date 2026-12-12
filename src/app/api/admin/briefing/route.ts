import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { generateBriefing, renderBriefingHtml } from "@/services/cron/briefing-service";
import { sendEmail } from "@/services/notifications/email-service";
import { EMAIL_TEMPLATES } from "@/services/notifications/email-messages";
import { SITE } from "@/config/site";

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const actor = await requireUser(request);

    const data = await generateBriefing();
    const html = await renderBriefingHtml(data);
    const to = process.env.BRIEFING_EMAIL || SITE.email;
    const result = await sendEmail({
      to,
      subject: `${SITE.name} Daily Briefing - ${data.date}`,
      body: html,
      contentType: "html",
      templateKey: EMAIL_TEMPLATES.dailyBriefing.key,
      dedupeKey: `daily-briefing:${data.date}:${to.toLowerCase()}`,
    });

    await logActionSafely({
      userId: actor.id,
      action: "briefing.trigger",
      entityType: "briefing",
      details: { date: data.date, emailStatus: result.status, duplicate: !result.created },
    });

    return NextResponse.json({
      success: true,
      date: data.date,
      summary: {
        revenue: data.revenue,
        orders: data.newOrders,
        paidOrders: data.paidOrders,
        pv: data.pageViews,
        lowStock: data.lowStock,
        recovered: data.recoveredCarts,
      },
      emailSent: result.status === "sent",
      emailStatus: result.status,
      emailDuplicate: !result.created,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
