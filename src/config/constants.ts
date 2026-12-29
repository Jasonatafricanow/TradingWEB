/**
 * 业务常量
 */

function isDbConfigured(env: { NODE_ENV?: string; DB_HOST?: string } = process.env): boolean {
  return Boolean(env.DB_HOST && env.DB_HOST.trim() !== "");
}

/** 演示模式判定（纯函数，便于测试）：有 DB_HOST 时永不 demo；production 默认 fail-closed（除非显式开启 TRADINGWEB_DEMO_MODE 专供无库实机联调）。 */
export function resolveIsDemoMode(
  env: { NODE_ENV?: string; DB_HOST?: string; TRADINGWEB_DEMO_MODE?: string } = process.env,
): boolean {
  if (isDbConfigured(env)) return false;
  if (env.TRADINGWEB_DEMO_MODE === "true" || env.TRADINGWEB_DEMO_MODE === "1") {
    return true;
  }
  if (env.NODE_ENV === "production") return false;
  return true;
}

/** 演示模式检测（未配置数据库且非默认 production 时） */
export const IS_DEMO_MODE = resolveIsDemoMode();
