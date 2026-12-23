/**
 * 业务常量
 */

/** 演示模式判定（纯函数，便于测试）：production 下永不 demo；非 production 且未配 DB 时 demo。 */
export function resolveIsDemoMode(env: { NODE_ENV?: string; DB_HOST?: string } = process.env): boolean {
  if (env.NODE_ENV === "production") return false;
  return !env.DB_HOST || env.DB_HOST.trim() === "";
}

/** 演示模式检测（未配置数据库且非 production 时） */
export const IS_DEMO_MODE = resolveIsDemoMode();
