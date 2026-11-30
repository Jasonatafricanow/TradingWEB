import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** 登录后回跳地址：只接受站内相对路径，防止 ?redirect= 被用来跳到外站 */
export function safeRedirectPath(value: string | null | undefined, fallback = "/products"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  return value;
}

/** 生成带回跳的登录地址 */
export function loginHref(returnTo: string): string {
  return `/auth/login?redirect=${encodeURIComponent(safeRedirectPath(returnTo, "/"))}`;
}
