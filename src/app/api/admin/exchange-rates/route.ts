import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import {
  getEffectiveExchangeRates,
  refreshExchangeRates,
  saveExchangeRates,
  type ExchangeRatesSnapshot,
} from "@/services/exchange-rate-service";
import {
  normalizeCurrencyRates,
  SUPPORTED_CURRENCY_CODES,
  type CurrencyCode,
} from "@/config/currency";
import { API_MESSAGES } from "@/lib/api-messages";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const snapshot = await getEffectiveExchangeRates();
    return NextResponse.json({ data: snapshot });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }

    const body = (await request.json().catch(() => null)) as { rates?: unknown } | null;
    if (!body?.rates || typeof body.rates !== "object" || Array.isArray(body.rates)) {
      return NextResponse.json({ error: API_MESSAGES.exchangeRatesInvalid }, { status: 400 });
    }

    const incoming = body.rates as Record<string, unknown>;
    const sanitized: Partial<Record<CurrencyCode, number>> = { USD: 1 };
    for (const code of SUPPORTED_CURRENCY_CODES) {
      if (code === "USD") continue;
      if (incoming[code] === undefined) continue;
      const numeric = Number(incoming[code]);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        return NextResponse.json({ error: API_MESSAGES.exchangeRatesInvalid }, { status: 400 });
      }
      sanitized[code] = numeric;
    }

    const current = await getEffectiveExchangeRates();
    const now = new Date().toISOString();
    const snapshot: ExchangeRatesSnapshot = {
      base: "USD",
      provider: "manual-override",
      updatedAt: now,
      fetchedAt: now,
      rates: normalizeCurrencyRates({ ...current.rates, ...sanitized }),
    };

    await saveExchangeRates(snapshot);
    await logActionSafely({
      userId: actor.id,
      action: "exchange_rates.override",
      entityType: "site_settings",
      entityId: "currency.rates",
      details: { rates: snapshot.rates },
    });

    return NextResponse.json({ data: snapshot });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }

    const snapshot = await refreshExchangeRates();
    await logActionSafely({
      userId: actor.id,
      action: "exchange_rates.refresh",
      entityType: "site_settings",
      entityId: "currency.rates",
      details: { provider: snapshot.provider, updatedAt: snapshot.updatedAt },
    });

    return NextResponse.json({ data: snapshot });
  } catch (err) {
    return errorResponse(err);
  }
}
