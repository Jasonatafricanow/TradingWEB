import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** 登录后回跳地址：只接受站内相对路径，防止 ?redirect= 被用来跳到外站或注入控制字符 */
export function safeRedirectPath(value: string | null | undefined, fallback = "/products"): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 2048 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return fallback;
  }
  try {
    const parsed = new URL(value, "http://localhost");
    if (parsed.origin !== "http://localhost" || !parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

/** 生成带回跳的登录地址 */
export function loginHref(returnTo: string): string {
  return `/auth/login?redirect=${encodeURIComponent(safeRedirectPath(returnTo, "/"))}`;
}
