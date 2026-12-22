import { NextRequest, NextResponse } from "next/server";
import { notFound } from "next/navigation";
import { resolveUrlRedirect } from "@/services/admin/redirect-service";

export const dynamic = "force-dynamic";

const UNSAFE_REDIRECT_CHARS = /[\x00-\x1f\x7f\\]/;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ legacyPath: string[] }> },
) {
  const { legacyPath } = await params;
  const oldPath = `/${legacyPath.join("/")}`;
  const match = await resolveUrlRedirect(oldPath);
  if (!match) notFound();

  if (
    typeof match.new_path !== "string"
    || !match.new_path.startsWith("/")
    || match.new_path.startsWith("//")
    || UNSAFE_REDIRECT_CHARS.test(match.new_path)
  ) {
    notFound();
  }

  let target: URL;
  try {
    target = new URL(match.new_path, request.nextUrl.origin);
  } catch {
    notFound();
  }
  if (target.origin !== request.nextUrl.origin) {
    notFound();
  }
  if (!match.new_path.includes("?")) {
    target.search = request.nextUrl.search;
  }
  return NextResponse.redirect(target, match.status_code);
}
