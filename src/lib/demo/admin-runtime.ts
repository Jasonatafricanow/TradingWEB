import { randomUUID } from "node:crypto";
import { API_MESSAGES } from "@/lib/api-messages";
import { DEMO_CATEGORIES, DEMO_PRODUCTS } from "@/lib/demo/catalog";
import { NotFoundError, ValidationError } from "@/lib/errors";
import {
  validateCustomers,
  validateOrders,
  validateProducts,
} from "@/services/import/validator";
import type {
  CreateImportSessionRequest,
  CreateImportSessionResponse,
  CustomerLinkStrategy,
  ImportBatchResult,
  ImportCustomersEnvelope,
  ImportJobReconciliation,
  ImportJobStatus,
  ImportJobSummary,
  ImportJobType,
  ImportOrdersEnvelope,
  ImportProductsEnvelope,
  ImportRecordError,
  ImportSessionDetail,
  ImportSessionStatus,
  ImportSource,
} from "@/types/import-contract";

interface DemoImageRow {
  id: string;
  product_id: string;
  variant_id: string | null;
  src: string;
  original_url: string;
  alt: string | null;
  position: number;
  mirror_status: string;
}

interface DemoSupplierQuoteRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_code: string;
  supplier_is_active: boolean;
  product_id: string;
  variant_id: string | null;
  variant_title: string | null;
  variant_sku: string | null;
  supplier_sku: string | null;
  purchase_unit: string;
  pack_size: number;
  moq: number;
  unit_price: string;
  base_unit_price: number;
  base_unit_cost: string;
  currency: string;
  lead_time_days: number | null;
  effective_from: string;
  is_preferred: boolean;
  is_lowest_price: boolean;
  is_effective: boolean;
  is_active: boolean;
  notes: string | null;
}

const demoProductOverrides = new Map<string, Record<string, unknown>>();
const demoProductImages = new Map<string, DemoImageRow[]>();
const demoProductQuotes = new Map<string, DemoSupplierQuoteRow[]>();

export function demoGetAdminProductDetail(productId: string): Record<string, unknown> | null {
  const base = DEMO_PRODUCTS.find((p) => p.id === productId);
  const override = demoProductOverrides.get(productId);
  if (!base && !override) return null;
  const merged: Record<string, unknown> = { ...(base ?? {}), ...(override ?? {}) };
  const catId = String(merged.category_id ?? "");
  const cat = DEMO_CATEGORIES.find((c) => c.id === catId) ?? null;
  return {
    ...merged,
    categories: cat
      ? { id: cat.id, name: cat.name, name_en: cat.name_en, type: cat.type }
      : null,
  };
}

export function demoUpdateAdminProduct(productId: string, body: Record<string, unknown>) {
  const existing = demoGetAdminProductDetail(productId);
  if (!existing) throw new NotFoundError(API_MESSAGES.productNotFound);
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (
      k === "id"
      || k === "variants"
      || k === "expected_fields"
      || k === "expected_variants"
      || k === "force_overwrite"
      || k === "stock_adjustments"
      || v === undefined
    ) {
      continue;
    }
    patch[k] = v;
  }
  const next = { ...existing, ...patch };
  demoProductOverrides.set(productId, next);
  return {
    data: demoGetAdminProductDetail(productId),
    variants: [],
    changes: [],
    inventory_adjustments: [],
  };
}

export function demoListProductImages(productId: string): DemoImageRow[] {
  const saved = demoProductImages.get(productId);
  if (saved) return saved;
  const base = DEMO_PRODUCTS.find((p) => p.id === productId);
  if (!base) return [];
  return (base.gallery || []).map((url, idx) => ({
    id: `demo-img-${productId}-${idx + 1}`,
    product_id: productId,
    variant_id: null,
    src: url,
    original_url: url,
    alt: base.title,
    position: idx + 1,
    mirror_status: "mirrored",
  }));
}

export function demoSaveProductImages(
  productId: string,
  images: Array<{
    id?: string | null;
    src?: string | null;
    original_url?: string | null;
    alt?: string | null;
    variant_id?: string | null;
    position?: number | null;
    mirror_status?: string | null;
  }>,
): DemoImageRow[] | null {
  if (!demoGetAdminProductDetail(productId)) return null;
  const rows: DemoImageRow[] = [];
  for (let i = 0; i < images.length; i++) {
    const src = String(images[i]?.src ?? "").trim();
    if (!src) continue;
    rows.push({
      id: String(images[i]?.id || randomUUID()),
      product_id: productId,
      variant_id: images[i]?.variant_id ? String(images[i].variant_id) : null,
      src,
      original_url: String(images[i]?.original_url || src).trim(),
      alt: images[i]?.alt ? String(images[i].alt) : null,
      position: Number.isFinite(Number(images[i]?.position)) ? Number(images[i].position) : rows.length + 1,
      mirror_status: String(images[i]?.mirror_status || "skipped"),
    });
  }
  demoProductImages.set(productId, rows);
  return rows;
}

export function demoListProductSupplierQuotes(productId: string, variantId?: string | null) {
  const prod = demoGetAdminProductDetail(productId);
  if (!prod) throw new NotFoundError(API_MESSAGES.productNotFound);
  const all = demoProductQuotes.get(productId) ?? [];
  const quotes = variantId === undefined
    ? all
    : all.filter((q) => (variantId === null ? q.variant_id === null : q.variant_id === variantId));
  return {
    product: {
      id: String(prod.id),
      title: String(prod.title ?? ""),
      price: String(prod.price ?? "0.00"),
      barcode: (prod.barcode as string | null) ?? null,
    },
    quotes,
  };
}

export function demoUpsertProductSupplierQuote(productId: string, body: Record<string, unknown>) {
  const prod = demoGetAdminProductDetail(productId);
  if (!prod) throw new NotFoundError(API_MESSAGES.productNotFound);
  const packSize = Math.max(1, Math.floor(Number(body.pack_size ?? 1) || 1));
  const moq = Math.max(1, Math.floor(Number(body.moq ?? 1) || 1));
  const unitPrice = Number(body.unit_price ?? 0);
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw new ValidationError(API_MESSAGES.supplierSkuInvalidPrice);
  }
  const baseUnit = Number((unitPrice / packSize).toFixed(4));
  const list = [...(demoProductQuotes.get(productId) ?? [])];
  const isPreferred = Boolean(body.is_preferred);
  const variantId = body.variant_id ? String(body.variant_id) : null;
  if (isPreferred) {
    for (const q of list) {
      if (q.variant_id === variantId) q.is_preferred = false;
    }
  }
  const row: DemoSupplierQuoteRow = {
    id: body.id ? String(body.id) : randomUUID(),
    supplier_id: String(body.supplier_id),
    supplier_name: "Demo Supplier",
    supplier_code: "SUP-DEMO",
    supplier_is_active: true,
    product_id: productId,
    variant_id: variantId,
    variant_title: null,
    variant_sku: null,
    supplier_sku: body.supplier_sku ? String(body.supplier_sku) : null,
    purchase_unit: body.purchase_unit ? String(body.purchase_unit) : "unit",
    pack_size: packSize,
    moq,
    unit_price: unitPrice.toFixed(2),
    base_unit_price: baseUnit,
    base_unit_cost: (unitPrice / packSize).toFixed(2),
    currency: String(body.currency || "MZN").toUpperCase(),
    lead_time_days: null,
    effective_from: new Date().toISOString(),
    is_preferred: isPreferred,
    is_lowest_price: true,
    is_effective: true,
    is_active: body.is_active !== false,
    notes: body.notes ? String(body.notes) : null,
  };
  list.push(row);
  demoProductQuotes.set(productId, list);
  return row;
}

export function demoSetPreferredSupplierQuote(
  productId: string,
  quoteId: string,
  body: Record<string, unknown>,
) {
  const list = demoProductQuotes.get(productId) ?? [];
  const target = list.find((q) => q.id === quoteId);
  if (!target) throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
  if (body.is_preferred === true) {
    for (const q of list) {
      if (q.variant_id === target.variant_id) q.is_preferred = q.id === quoteId;
    }
  }
  if (body.is_active !== undefined) target.is_active = Boolean(body.is_active);
  return target;
}

// ---------------------------------------------------------------------------
// Demo Mode Stateful Import Session Store (for ShopifyDataBridge <-> TradingWEB E2E)
// ---------------------------------------------------------------------------
const ALLOWED_STRATEGIES: readonly CustomerLinkStrategy[] = [
  "auto_create_user",
  "guest_placeholder",
  "skip_unmatched",
];
const ALLOWED_JOB_TYPES = new Set<ImportJobType>([
  "products",
  "customers",
  "orders",
  "discounts",
  "redirects",
  "validate",
]);

interface DemoImportSessionRecord {
  id: string;
  source: ImportSource;
  source_store: string;
  status: ImportSessionStatus;
  expected_jobs: ImportJobType[];
  customer_link_strategy: CustomerLinkStrategy;
  started_at: string;
  finished_at: string | null;
  jobs: ImportJobSummary[];
}

interface DemoStoredOrder {
  total: number;
  paid: boolean;
  currency: string;
}

const demoImportSessions = new Map<string, DemoImportSessionRecord>();
const demoMappingsByStore = new Map<
  string,
  {
    products: Set<string>;
    variants: Set<string>;
    customers: Set<string>;
    orders: Map<string, DemoStoredOrder>;
  }
>();

function getStoreMappings(source: string, sourceStore: string) {
  const key = `${source}::${sourceStore}`;
  let entry = demoMappingsByStore.get(key);
  if (!entry) {
    entry = {
      products: new Set(),
      variants: new Set(),
      customers: new Set(),
      orders: new Map(),
    };
    demoMappingsByStore.set(key, entry);
  }
  return entry;
}

function buildDemoSessionDetail(rec: DemoImportSessionRecord): ImportSessionDetail {
  const expected: ImportJobType[] = rec.expected_jobs.filter((j) => j !== "validate");
  const latestByType = new Map<ImportJobType, ImportJobSummary>();
  for (const job of rec.jobs) {
    latestByType.set(job.job_type, job);
  }
  const allTypes = new Set<ImportJobType>([...expected, ...rec.jobs.map((j) => j.job_type)]);
  const jobRecs: ImportJobReconciliation[] = [...allTypes].map((jobType) => {
    const latest = latestByType.get(jobType);
    const totalRows = latest?.total_rows ?? 0;
    const successRows = latest?.success_rows ?? 0;
    const status: ImportJobStatus | "missing" = latest ? latest.status : "missing";
    return {
      job_type: jobType,
      expected: expected.includes(jobType),
      present: Boolean(latest),
      status,
      total_rows: totalRows,
      success_rows: successRows,
      failed_rows: latest?.failed_rows ?? 0,
      success_rate: totalRows > 0 ? Math.round((successRows / totalRows) * 1000) / 10 : 0,
    };
  });
  const missingJobs = expected.filter((j) => !latestByType.has(j));
  const storeMap = getStoreMappings(rec.source, rec.source_store);
  let orderTotalAmount = 0;
  let orderPaidAmount = 0;
  const currencies = new Set<string>();
  for (const ord of storeMap.orders.values()) {
    orderTotalAmount += ord.total;
    if (ord.paid) orderPaidAmount += ord.total;
    if (ord.currency) currencies.add(ord.currency);
  }

  const errorCounts = new Map<string, number>();
  let totalErrors = 0;
  for (const [jt, job] of latestByType.entries()) {
    if (jt === "validate") continue;
    for (const err of job.errors ?? []) {
      totalErrors += 1;
      errorCounts.set(err.code, (errorCounts.get(err.code) ?? 0) + 1);
    }
  }
  const hasIncomplete = jobRecs.some((j) => j.expected && j.status !== "completed");
  const mappings = [
    { source_type: "customer", local_table: "users", count: storeMap.customers.size },
    { source_type: "order", local_table: "orders", count: storeMap.orders.size },
    { source_type: "product", local_table: "products", count: storeMap.products.size },
    { source_type: "variant", local_table: "product_variants", count: storeMap.variants.size },
  ].filter((m) => m.count > 0);

  return {
    session_id: rec.id,
    source: rec.source,
    source_store: rec.source_store,
    status: rec.status,
    customer_link_strategy: rec.customer_link_strategy,
    jobs: rec.jobs,
    started_at: rec.started_at,
    finished_at: rec.finished_at,
    reconciliation: {
      expected_jobs: expected,
      missing_jobs: missingJobs,
      jobs: jobRecs,
      mappings,
      order_totals: {
        count: storeMap.orders.size,
        total_amount: Number(orderTotalAmount.toFixed(2)),
        paid_amount: Number(orderPaidAmount.toFixed(2)),
        currency: currencies.size > 0 ? [...currencies].sort()[0] : null,
        currency_count: currencies.size,
      },
      errors_by_code: [...errorCounts.entries()].map(([code, count]) => ({ code, count })),
      total_errors: totalErrors,
      completed: !hasIncomplete && missingJobs.length === 0 && totalErrors === 0,
    },
  };
}

export function demoCreateImportSession(
  input: CreateImportSessionRequest,
): CreateImportSessionResponse {
  if (!input?.source || !input.source_store) {
    throw new ValidationError("source and source_store are required");
  }
  if (!Array.isArray(input.expected_jobs) || input.expected_jobs.length === 0) {
    throw new ValidationError("expected_jobs must include at least 1 job type");
  }
  for (const job of input.expected_jobs) {
    if (!ALLOWED_JOB_TYPES.has(job)) {
      throw new ValidationError(`Unsupported job type: ${String(job)}`);
    }
  }
  const strategy: CustomerLinkStrategy = input.customer_link_strategy ?? "auto_create_user";
  if (!ALLOWED_STRATEGIES.includes(strategy)) {
    throw new ValidationError(`Unsupported customer_link_strategy: ${String(strategy)}`);
  }

  const id = randomUUID();
  const startedAt = new Date().toISOString();
  demoImportSessions.set(id, {
    id,
    source: input.source,
    source_store: input.source_store,
    status: "open",
    expected_jobs: [...input.expected_jobs],
    customer_link_strategy: strategy,
    started_at: startedAt,
    finished_at: null,
    jobs: [],
  });
  return { session_id: id, created_at: startedAt };
}

export function demoListImportSessions(filters: {
  source?: ImportSource;
  source_store?: string;
  status?: ImportSessionStatus;
  page?: number;
  pageSize?: number;
}) {
  const page = Number.isFinite(filters.page) && filters.page && filters.page > 0 ? Math.floor(filters.page) : 1;
  const pageSize =
    Number.isFinite(filters.pageSize) && filters.pageSize && filters.pageSize > 0
      ? Math.min(100, Math.floor(filters.pageSize))
      : 20;
  let all = [...demoImportSessions.values()].reverse();
  if (filters.source) all = all.filter((s) => s.source === filters.source);
  if (filters.source_store) all = all.filter((s) => s.source_store === filters.source_store);
  if (filters.status) all = all.filter((s) => s.status === filters.status);
  const total = all.length;
  const slice = all.slice((page - 1) * pageSize, page * pageSize).map(buildDemoSessionDetail);
  return { data: slice, total, page, pageSize };
}

export function demoGetImportSessionDetail(id: string): ImportSessionDetail {
  const rec = demoImportSessions.get(id);
  if (!rec) throw new NotFoundError(`import session not found: ${id}`);
  return buildDemoSessionDetail(rec);
}

function finalizeDemoJob(
  rec: DemoImportSessionRecord,
  jobType: ImportJobType,
  total: number,
  errors: ImportRecordError[],
): ImportBatchResult {
  const failedIdx = new Set(errors.filter((e) => e.record_index >= 0).map((e) => e.record_index));
  const invalidPayload = errors.some((e) => e.record_index < 0);
  const failed = invalidPayload ? total : failedIdx.size;
  const success = Math.max(0, total - failed);
  const jobStatus: ImportJobStatus = failed === 0 && !invalidPayload ? "completed" : "failed";
  rec.jobs.push({
    id: randomUUID(),
    job_type: jobType,
    status: jobStatus,
    total_rows: total,
    success_rows: success,
    failed_rows: failed,
    errors,
  });

  const expected = rec.expected_jobs.filter((j) => j !== "validate");
  const doneTypes = new Map(rec.jobs.map((j) => [j.job_type, j.status]));
  if ([...doneTypes.values()].some((st) => st === "failed")) {
    rec.status = "failed";
    rec.finished_at = new Date().toISOString();
  } else if (expected.every((j) => doneTypes.get(j) === "completed")) {
    rec.status = "completed";
    rec.finished_at = new Date().toISOString();
  } else {
    rec.status = "running";
  }

  return {
    ok: failed === 0 && !invalidPayload,
    session_id: rec.id,
    job_type: jobType,
    total,
    success,
    failed,
    errors,
  };
}

function requireDemoSession(sessionId: string | null): DemoImportSessionRecord {
  if (!sessionId) throw new ValidationError("session_id query parameter is required");
  const rec = demoImportSessions.get(sessionId);
  if (!rec) throw new ValidationError(`import session not found: ${sessionId}`);
  return rec;
}

export function demoReceiveImportProducts(
  sessionId: string | null,
  envelope: ImportProductsEnvelope,
): ImportBatchResult {
  const rec = requireDemoSession(sessionId);
  const errors = validateProducts(envelope);
  const failedIdx = new Set(errors.map((e) => e.record_index));
  const storeMap = getStoreMappings(rec.source, rec.source_store);
  const records = Array.isArray(envelope?.records) ? envelope.records : [];
  records.forEach((item, idx) => {
    if (failedIdx.has(idx)) return;
    storeMap.products.add(item.source_id);
    for (const v of item.variants ?? []) {
      if (v.source_id) storeMap.variants.add(v.source_id);
    }
  });
  return finalizeDemoJob(rec, "products", records.length, errors);
}

export function demoReceiveImportCustomers(
  sessionId: string | null,
  envelope: ImportCustomersEnvelope,
): ImportBatchResult {
  const rec = requireDemoSession(sessionId);
  const errors = validateCustomers(envelope);
  const failedIdx = new Set(errors.map((e) => e.record_index));
  const storeMap = getStoreMappings(rec.source, rec.source_store);
  const records = Array.isArray(envelope?.records) ? envelope.records : [];
  records.forEach((item, idx) => {
    if (failedIdx.has(idx)) return;
    storeMap.customers.add(item.source_id);
  });
  return finalizeDemoJob(rec, "customers", records.length, errors);
}

export function demoReceiveImportOrders(
  sessionId: string | null,
  envelope: ImportOrdersEnvelope,
): ImportBatchResult {
  const rec = requireDemoSession(sessionId);
  const errors = validateOrders(envelope);
  const failedIdx = new Set(errors.map((e) => e.record_index));
  const storeMap = getStoreMappings(rec.source, rec.source_store);
  const records = Array.isArray(envelope?.records) ? envelope.records : [];
  records.forEach((item, idx) => {
    if (failedIdx.has(idx)) return;
    const fin = String(item.financial_status || "pending").toLowerCase();
    storeMap.orders.set(item.source_id, {
      total: Number(item.total_price || 0) || 0,
      paid: fin === "paid" || fin === "partially_refunded",
      currency: String(item.currency || "USD").toUpperCase(),
    });
  });
  return finalizeDemoJob(rec, "orders", records.length, errors);
}
