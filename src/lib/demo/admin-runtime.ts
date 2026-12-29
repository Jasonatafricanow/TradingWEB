import { randomUUID } from "node:crypto";
import { API_MESSAGES } from "@/lib/api-messages";
import { DEMO_CATEGORIES, type DemoProduct, type DemoVariant } from "@/lib/demo/catalog";
import { DEMO_USER_ID, demoStore, type DemoOrder, type DemoOrderItem } from "@/lib/demo/commerce";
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
  orderId: string;
  total: number;
  paid: boolean;
  currency: string;
}

interface DemoMappedProduct {
  id: string;
  type: "service" | "virtual" | "physical";
  title: string;
}

interface DemoMappedVariant {
  id: string;
  productId: string;
  productType: "service" | "virtual" | "physical";
  sku: string | null;
  title: string;
}

interface DemoStoreMappings {
  products: Record<string, DemoMappedProduct>;
  variants: Record<string, DemoMappedVariant>;
  customers: Record<string, string>;
  orders: Record<string, DemoStoredOrder>;
  orderItems: Record<string, string>;
}

interface DemoAdminRuntimeSlice {
  productImages: Record<string, DemoImageRow[]>;
  productQuotes: Record<string, DemoSupplierQuoteRow[]>;
  importSessions: Record<string, DemoImportSessionRecord>;
  importMappingsByStore: Record<string, DemoStoreMappings>;
}

interface DemoImportBatchOptions {
  append?: boolean;
  offset?: number;
}

function getRuntimeState(): DemoAdminRuntimeSlice {
  const store = demoStore();
  const raw = store.adminRuntime;
  if (!raw.productImages) raw.productImages = {};
  if (!raw.productQuotes) raw.productQuotes = {};
  if (!raw.importSessions) raw.importSessions = {};
  if (!raw.importMappingsByStore) raw.importMappingsByStore = {};
  return raw as unknown as DemoAdminRuntimeSlice;
}

export function demoGetAdminProductDetail(productId: string): Record<string, unknown> | null {
  const store = demoStore();
  const found = store.products.find((p) => p.id === productId);
  if (!found) return null;
  const cat = DEMO_CATEGORIES.find((c) => c.id === found.category_id) ?? found.categories ?? null;
  return {
    ...found,
    categories: cat
      ? { id: cat.id, name: cat.name, name_en: cat.name_en, type: cat.type }
      : null,
  };
}

export function demoUpdateAdminProduct(productId: string, body: Record<string, unknown>) {
  const store = demoStore();
  const idx = store.products.findIndex((p) => p.id === productId);
  if (idx === -1) throw new NotFoundError(API_MESSAGES.productNotFound);

  const current = store.products[idx];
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

  const nextCategoryId = patch.category_id ? String(patch.category_id) : current.category_id;
  const matchedCat = DEMO_CATEGORIES.find((c) => c.id === nextCategoryId) ?? current.categories;
  const updated: DemoProduct = {
    ...current,
    ...(patch as Partial<DemoProduct>),
    category_id: nextCategoryId,
    category_name: matchedCat.name,
    categories: matchedCat,
  };
  store.products[idx] = updated;

  return {
    data: demoGetAdminProductDetail(productId),
    variants: store.variants.filter((v) => v.product_id === productId),
    changes: [],
    inventory_adjustments: [],
  };
}

export function demoListProductImages(productId: string): DemoImageRow[] {
  const runtime = getRuntimeState();
  const saved = runtime.productImages[productId];
  if (saved) return saved;
  const base = demoStore().products.find((p) => p.id === productId);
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
  const store = demoStore();
  const product = store.products.find((p) => p.id === productId);
  if (!product) return null;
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
  getRuntimeState().productImages[productId] = rows;
  if (rows.length > 0) {
    product.image_key = rows[0].src;
    product.gallery = rows.map((r) => r.src);
  }
  return rows;
}

export function demoListProductSupplierQuotes(productId: string, variantId?: string | null) {
  const prod = demoGetAdminProductDetail(productId);
  if (!prod) throw new NotFoundError(API_MESSAGES.productNotFound);
  const all = getRuntimeState().productQuotes[productId] ?? [];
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
  const runtime = getRuntimeState();
  const list = [...(runtime.productQuotes[productId] ?? [])];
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
  runtime.productQuotes[productId] = list;
  return row;
}

export function demoSetPreferredSupplierQuote(
  productId: string,
  quoteId: string,
  body: Record<string, unknown>,
) {
  const list = getRuntimeState().productQuotes[productId] ?? [];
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
// Demo Mode Unified Import Session Store (inside globalThis.__globaltradeDemoStore)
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

function getStoreMappings(source: string, sourceStore: string): DemoStoreMappings {
  const runtime = getRuntimeState();
  const key = `${source}::${sourceStore}`;
  let entry = runtime.importMappingsByStore[key];
  if (!entry) {
    entry = {
      products: {},
      variants: {},
      customers: {},
      orders: {},
      orderItems: {},
    };
    runtime.importMappingsByStore[key] = entry;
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

  const storedOrders = Object.values(storeMap.orders);
  let orderTotalAmount = 0;
  let orderPaidAmount = 0;
  const currencies = new Set<string>();
  for (const ord of storedOrders) {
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
    { source_type: "customer", local_table: "users", count: Object.keys(storeMap.customers).length },
    { source_type: "order", local_table: "orders", count: storedOrders.length },
    { source_type: "order_item", local_table: "order_items", count: Object.keys(storeMap.orderItems).length },
    { source_type: "product", local_table: "products", count: Object.keys(storeMap.products).length },
    { source_type: "variant", local_table: "product_variants", count: Object.keys(storeMap.variants).length },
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
        count: storedOrders.length,
        total_amount: Number(orderTotalAmount.toFixed(2)),
        paid_amount: Number(orderPaidAmount.toFixed(2)),
        currency: currencies.size > 0 ? [...currencies].sort()[0] : null,
        currency_count: currencies.size,
      },
      errors_by_code: [...errorCounts.entries()]
        .map(([code, count]) => ({ code, count }))
        .sort((a, b) => b.count - a.count),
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
  getRuntimeState().importSessions[id] = {
    id,
    source: input.source,
    source_store: input.source_store,
    status: "open",
    expected_jobs: [...input.expected_jobs],
    customer_link_strategy: strategy,
    started_at: startedAt,
    finished_at: null,
    jobs: [],
  };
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
  let all = Object.values(getRuntimeState().importSessions).reverse();
  if (filters.source) all = all.filter((s) => s.source === filters.source);
  if (filters.source_store) all = all.filter((s) => s.source_store === filters.source_store);
  if (filters.status) all = all.filter((s) => s.status === filters.status);
  const total = all.length;
  const slice = all.slice((page - 1) * pageSize, page * pageSize).map(buildDemoSessionDetail);
  return { data: slice, total, page, pageSize };
}

export function demoGetImportSessionDetail(id: string): ImportSessionDetail {
  const rec = getRuntimeState().importSessions[id];
  if (!rec) throw new NotFoundError(`import session not found: ${id}`);
  return buildDemoSessionDetail(rec);
}

function finalizeDemoJob(
  rec: DemoImportSessionRecord,
  jobType: ImportJobType,
  batchTotal: number,
  rawBatchErrors: ImportRecordError[],
  batchOptions: DemoImportBatchOptions = {},
): ImportBatchResult {
  if (!rec.expected_jobs.includes(jobType)) {
    rec.expected_jobs.push(jobType);
  }
  const offset = Math.max(0, Math.trunc(batchOptions.offset ?? 0));
  const shiftedErrors = rawBatchErrors.map((err) => ({
    ...err,
    record_index: err.record_index >= 0 ? err.record_index + offset : err.record_index,
  }));

  const failedIdx = new Set(shiftedErrors.filter((e) => e.record_index >= 0).map((e) => e.record_index));
  const invalidPayload = shiftedErrors.some((e) => e.record_index < 0);
  const batchFailed = invalidPayload ? batchTotal : failedIdx.size;
  const batchSuccess = Math.max(0, batchTotal - batchFailed);

  let targetJob: ImportJobSummary | undefined;
  if (batchOptions.append) {
    for (let i = rec.jobs.length - 1; i >= 0; i--) {
      if (rec.jobs[i].job_type === jobType) {
        targetJob = rec.jobs[i];
        break;
      }
    }
  }

  if (targetJob) {
    targetJob.total_rows += batchTotal;
    targetJob.success_rows += batchSuccess;
    targetJob.failed_rows += batchFailed;
    targetJob.errors = [...(targetJob.errors ?? []), ...shiftedErrors];
    targetJob.status = targetJob.failed_rows === 0 && !invalidPayload ? "completed" : "failed";
  } else {
    const jobStatus: ImportJobStatus = batchFailed === 0 && !invalidPayload ? "completed" : "failed";
    rec.jobs.push({
      id: randomUUID(),
      job_type: jobType,
      status: jobStatus,
      total_rows: batchTotal,
      success_rows: batchSuccess,
      failed_rows: batchFailed,
      errors: shiftedErrors,
    });
  }

  const expected = rec.expected_jobs.filter((j) => j !== "validate");
  const doneTypes = new Map<ImportJobType, ImportJobStatus>();
  for (const j of rec.jobs) {
    doneTypes.set(j.job_type, j.status);
  }
  if ([...doneTypes.values()].some((st) => st === "failed")) {
    rec.status = "failed";
    rec.finished_at = new Date().toISOString();
  } else if (expected.every((j) => doneTypes.get(j) === "completed")) {
    rec.status = "completed";
    rec.finished_at = new Date().toISOString();
  } else {
    rec.status = "running";
    rec.finished_at = null;
  }

  return {
    ok: batchFailed === 0 && !invalidPayload,
    session_id: rec.id,
    job_type: jobType,
    total: batchTotal,
    success: batchSuccess,
    failed: batchFailed,
    errors: shiftedErrors,
  };
}

function requireDemoSession(sessionId: string | null): DemoImportSessionRecord {
  if (!sessionId) throw new ValidationError("session_id query parameter is required");
  const rec = getRuntimeState().importSessions[sessionId];
  if (!rec) throw new ValidationError(`import session not found: ${sessionId}`);
  return rec;
}

export function demoReceiveImportProducts(
  sessionId: string | null,
  envelope: ImportProductsEnvelope,
  batchOptions: DemoImportBatchOptions = {},
): ImportBatchResult {
  const rec = requireDemoSession(sessionId);
  const errors = validateProducts(envelope);
  const failedIdx = new Set(errors.map((e) => e.record_index));
  const storeMap = getStoreMappings(rec.source, rec.source_store);
  const store = demoStore();
  const defaultCat = DEMO_CATEGORIES.find((c) => c.type === "physical") ?? DEMO_CATEGORIES[0];
  const records = Array.isArray(envelope?.records) ? envelope.records : [];

  records.forEach((item, idx) => {
    if (failedIdx.has(idx)) return;
    const existingMapped = storeMap.products[item.source_id];
    const localProductId = existingMapped?.id ?? `imp-prod-${randomUUID().slice(0, 8)}`;
    const productType =
      item.type === "service" || item.type === "virtual" || item.type === "physical"
        ? item.type
        : "physical";

    const variantPrices = (item.variants ?? [])
      .map((v) => Number(v.price))
      .filter((n) => Number.isFinite(n) && n >= 0);
    const masterPrice = variantPrices.length > 0 ? Math.min(...variantPrices).toFixed(2) : "0.00";
    const totalStock = (item.variants ?? []).reduce(
      (sum, v) => sum + Math.max(0, Number(v.inventory_quantity ?? 0) || 0),
      0,
    );
    const gallery = (item.images ?? []).map((img) => img.url).filter(Boolean);
    const status = item.status === "draft" || item.status === "inactive" ? "inactive" : "active";

    const demoProd: DemoProduct = {
      id: localProductId,
      slug: localProductId,
      title: item.title,
      title_en: item.title,
      title_pt: item.title,
      title_ja: null,
      title_es: null,
      description: item.description || "",
      description_en: item.description || "",
      description_pt: item.description || "",
      description_ja: null,
      description_es: null,
      price: masterPrice,
      compare_at_price: item.compare_at_price ?? null,
      cost_price: "0.00",
      category_id: defaultCat.id,
      category_name: item.category || defaultCat.name,
      type: productType,
      status,
      publish_status: status === "active" ? "published" : "draft",
      duration: null,
      delivery_method: "shipping",
      image_key: gallery[0] || "/images/catalog/laptop-product-1.jpg",
      gallery,
      vendor: item.vendor || "",
      collection: item.collection || "",
      tags: Array.isArray(item.tags) ? item.tags.join(",") : "",
      barcode: item.barcode || "",
      meta_title: item.seo?.meta_title ?? null,
      meta_description: item.seo?.meta_description ?? null,
      stock: totalStock,
      rating: 5,
      review_count: 0,
      sold_count: 0,
      highlights: [],
      highlights_en: [],
      created_at: new Date().toISOString(),
      categories: defaultCat,
    };

    const existingProdIdx = store.products.findIndex((p) => p.id === localProductId);
    if (existingProdIdx >= 0) {
      store.products[existingProdIdx] = demoProd;
    } else {
      store.products.unshift(demoProd);
    }
    storeMap.products[item.source_id] = {
      id: localProductId,
      type: productType,
      title: item.title,
    };

    for (let vIdx = 0; vIdx < (item.variants ?? []).length; vIdx++) {
      const v = item.variants![vIdx];
      if (!v.source_id) continue;
      const existingVar = storeMap.variants[v.source_id];
      const localVariantId = existingVar?.id ?? `imp-var-${randomUUID().slice(0, 8)}`;
      const sku = typeof v.sku === "string" && v.sku.trim() !== "" ? v.sku.trim() : null;
      const title = v.title || sku || `Variant ${vIdx + 1}`;
      const priceStr = Number(v.price || 0).toFixed(2);
      const stockNum = Math.max(0, Number(v.inventory_quantity ?? 0) || 0);

      const demoVar: DemoVariant = {
        id: localVariantId,
        product_id: localProductId,
        title,
        sku: sku || "",
        price: priceStr,
        stock: stockNum,
      };
      const existingVarIdx = store.variants.findIndex((sv) => sv.id === localVariantId);
      if (existingVarIdx >= 0) {
        store.variants[existingVarIdx] = demoVar;
      } else {
        store.variants.push(demoVar);
      }
      storeMap.variants[v.source_id] = {
        id: localVariantId,
        productId: localProductId,
        productType,
        sku,
        title,
      };
    }
  });

  return finalizeDemoJob(rec, "products", records.length, errors, batchOptions);
}

export function demoReceiveImportCustomers(
  sessionId: string | null,
  envelope: ImportCustomersEnvelope,
  batchOptions: DemoImportBatchOptions = {},
): ImportBatchResult {
  const rec = requireDemoSession(sessionId);
  const errors = validateCustomers(envelope);
  const failedIdx = new Set(errors.map((e) => e.record_index));
  const storeMap = getStoreMappings(rec.source, rec.source_store);
  const records = Array.isArray(envelope?.records) ? envelope.records : [];
  records.forEach((item, idx) => {
    if (failedIdx.has(idx)) return;
    if (!storeMap.customers[item.source_id]) {
      storeMap.customers[item.source_id] = `imp-cust-${randomUUID().slice(0, 8)}`;
    }
  });
  return finalizeDemoJob(rec, "customers", records.length, errors, batchOptions);
}

function buildDemoVariantsBySku(storeMap: DemoStoreMappings): Map<string, DemoMappedVariant[]> {
  const bySku = new Map<string, DemoMappedVariant[]>();
  for (const variant of Object.values(storeMap.variants)) {
    if (!variant.sku) continue;
    const list = bySku.get(variant.sku) ?? [];
    if (!list.some((existing) => existing.id === variant.id)) {
      list.push(variant);
    }
    bySku.set(variant.sku, list);
  }
  return bySku;
}

export function demoReceiveImportOrders(
  sessionId: string | null,
  envelope: ImportOrdersEnvelope,
  batchOptions: DemoImportBatchOptions = {},
): ImportBatchResult {
  const rec = requireDemoSession(sessionId);
  const errors: ImportRecordError[] = [...validateOrders(envelope)];
  const failedIdx = new Set(errors.map((e) => e.record_index));
  const storeMap = getStoreMappings(rec.source, rec.source_store);
  const variantsBySku = buildDemoVariantsBySku(storeMap);
  const store = demoStore();
  const records = Array.isArray(envelope?.records) ? envelope.records : [];

  records.forEach((item, idx) => {
    if (failedIdx.has(idx)) return;

    // Customer link check matching OrderReceiverContext strategy
    let resolvedUserId: string | null = item.customer_source_id
      ? (storeMap.customers[item.customer_source_id] ?? null)
      : null;
    if (!resolvedUserId) {
      if (rec.customer_link_strategy === "auto_create_user" && item.email) {
        resolvedUserId = `imp-user-${randomUUID().slice(0, 8)}`;
        if (item.customer_source_id) {
          storeMap.customers[item.customer_source_id] = resolvedUserId;
        }
      } else if (rec.customer_link_strategy === "guest_placeholder") {
        resolvedUserId = DEMO_USER_ID;
      } else {
        failedIdx.add(idx);
        errors.push({
          record_index: idx,
          source_id: item.source_id,
          code: "MISSING_REFERENCE",
          field: "customer_source_id",
          message: `customer ${item.customer_source_id ?? "<missing>"} 尚未导入`,
        });
        return;
      }
    }

    const demoOrderItems: DemoOrderItem[] = [];
    const existingOrder = storeMap.orders[item.source_id];
    const localOrderId = existingOrder?.orderId ?? `imp-ord-${randomUUID().slice(0, 8)}`;

    for (let j = 0; j < item.line_items.length; j++) {
      const li = item.line_items[j];
      const prodSrc = typeof li.product_source_id === "string" ? li.product_source_id.trim() : "";
      const varSrc = typeof li.variant_source_id === "string" ? li.variant_source_id.trim() : "";
      const sku = typeof li.sku === "string" ? li.sku.trim() : "";

      let resolvedProductId = "";
      let resolvedProductType: "service" | "virtual" | "physical" = "physical";
      let resolvedVariantId: string | null = null;

      if (prodSrc) {
        const mappedProd = storeMap.products[prodSrc];
        if (!mappedProd) {
          failedIdx.add(idx);
          errors.push({
            record_index: idx,
            source_id: item.source_id,
            code: "MISSING_REFERENCE",
            field: `line_items[${j}].product_source_id`,
            message: `商品 ${prodSrc} 尚未导入`,
          });
          return;
        }
        resolvedProductId = mappedProd.id;
        resolvedProductType = mappedProd.type;
        if (varSrc) {
          const mappedVar = storeMap.variants[varSrc];
          if (!mappedVar || mappedVar.productId !== resolvedProductId) {
            failedIdx.add(idx);
            errors.push({
              record_index: idx,
              source_id: item.source_id,
              code: "MISSING_REFERENCE",
              field: `line_items[${j}].variant_source_id`,
              message: `商品缺少匹配的变体 ${varSrc}`,
            });
            return;
          }
          resolvedVariantId = mappedVar.id;
        } else if (sku) {
          const skuMatches = (variantsBySku.get(sku) ?? []).filter((v) => v.productId === resolvedProductId);
          if (skuMatches.length === 1) resolvedVariantId = skuMatches[0].id;
        }
      } else if (varSrc) {
        const mappedVar = storeMap.variants[varSrc];
        if (!mappedVar) {
          failedIdx.add(idx);
          errors.push({
            record_index: idx,
            source_id: item.source_id,
            code: "MISSING_REFERENCE",
            field: `line_items[${j}].variant_source_id`,
            message: `变体 ${varSrc} 尚未导入`,
          });
          return;
        }
        resolvedProductId = mappedVar.productId;
        resolvedProductType = mappedVar.productType;
        resolvedVariantId = mappedVar.id;
      } else if (sku) {
        const skuMatches = variantsBySku.get(sku) ?? [];
        if (skuMatches.length === 0) {
          failedIdx.add(idx);
          errors.push({
            record_index: idx,
            source_id: item.source_id,
            code: "MISSING_REFERENCE",
            field: `line_items[${j}].sku`,
            message: `未找到已导入的 SKU "${sku}"，请先导入对应商品变体`,
          });
          return;
        }
        if (skuMatches.length > 1) {
          failedIdx.add(idx);
          errors.push({
            record_index: idx,
            source_id: item.source_id,
            code: "MISSING_REFERENCE",
            field: `line_items[${j}].sku`,
            message: `SKU "${sku}" 匹配到多个变体（${skuMatches.length} 个），无法唯一定位`,
          });
          return;
        }
        resolvedProductId = skuMatches[0].productId;
        resolvedProductType = skuMatches[0].productType;
        resolvedVariantId = skuMatches[0].id;
      } else {
        failedIdx.add(idx);
        errors.push({
          record_index: idx,
          source_id: item.source_id,
          code: "MISSING_REFERENCE",
          field: `line_items[${j}].sku`,
          message: `line_items[${j}] 缺少 product_source_id 与 sku`,
        });
        return;
      }

      const itemLocalId = `${localOrderId}-item-${j + 1}`;
      demoOrderItems.push({
        id: itemLocalId,
        product_id: resolvedProductId,
        variant_id: resolvedVariantId,
        product_title: li.title,
        product_type: resolvedProductType,
        quantity: li.quantity,
        unit_price: Number(li.price || 0).toFixed(2),
        subtotal: (Number(li.price || 0) * li.quantity).toFixed(2),
        sku: sku || null,
        delivery_method: "shipping",
        image_key: null,
      });
    }

    // Clear previous item mappings on order re-import before writing current items
    for (const k of Object.keys(storeMap.orderItems)) {
      if (k.startsWith(`${item.source_id}:item:`)) {
        delete storeMap.orderItems[k];
      }
    }
    demoOrderItems.forEach((oi, j) => {
      storeMap.orderItems[`${item.source_id}:item:${j}`] = oi.id;
    });

    const fin = String(item.financial_status || "pending").toLowerCase();
    const isPaid = fin === "paid" || fin === "partially_refunded";
    const orderStatus =
      fin === "refunded" ? "refunded" : fin === "voided" ? "cancelled" : isPaid ? "paid" : "pending";
    const paymentStatus = fin === "refunded" ? "refunded" : isPaid ? "paid" : "unpaid";
    const shippingCost =
      item.shipping_price !== undefined && item.shipping_price !== null && String(item.shipping_price).trim() !== ""
        ? Number(item.shipping_price).toFixed(2)
        : "0.00";
    const discountAmount =
      item.discount_amount !== undefined && item.discount_amount !== null && String(item.discount_amount).trim() !== ""
        ? Number(item.discount_amount).toFixed(2)
        : "0.00";
    const subtotalAmount =
      item.subtotal_price !== undefined && item.subtotal_price !== null && String(item.subtotal_price).trim() !== ""
        ? Number(item.subtotal_price).toFixed(2)
        : demoOrderItems.reduce((sum, li) => sum + Number(li.subtotal), 0).toFixed(2);
    const totalNum = Number(item.total_price || 0) || 0;
    const createdAt =
      item.created_at && !Number.isNaN(new Date(item.created_at).getTime())
        ? new Date(item.created_at).toISOString()
        : new Date().toISOString();
    const buyerName = [
      item.billing_address?.first_name ?? item.shipping_address?.first_name,
      item.billing_address?.last_name ?? item.shipping_address?.last_name,
    ]
      .filter(Boolean)
      .join(" ")
      .trim();

    const demoOrder: DemoOrder = {
      id: localOrderId,
      order_no: item.order_number,
      user_id: resolvedUserId,
      buyer_email: item.email || "",
      buyer_name: buyerName || item.email || "Shopify Customer",
      buyer_phone: item.billing_address?.phone ?? item.shipping_address?.phone ?? null,
      total_amount: totalNum.toFixed(2),
      subtotal: subtotalAmount,
      discount_amount: discountAmount,
      shipping_cost: shippingCost,
      currency: String(item.currency || "USD").toUpperCase(),
      status: orderStatus,
      payment_method: rec.source,
      payment_status: paymentStatus,
      financial_status: fin,
      coupon_code: item.discount_codes?.[0] ?? null,
      source: rec.source,
      has_refund: fin === "refunded",
      created_at: createdAt,
      paid_at: isPaid ? createdAt : null,
      order_items: demoOrderItems,
      timeline: [{ id: `${localOrderId}-t1`, action: "imported", description: `从 ${rec.source} 迁移导入`, created_at: createdAt }],
    };

    const existingOrdIdx = store.orders.findIndex((o) => o.id === localOrderId);
    if (existingOrdIdx >= 0) {
      store.orders[existingOrdIdx] = demoOrder;
    } else {
      store.orders.unshift(demoOrder);
    }

    storeMap.orders[item.source_id] = {
      orderId: localOrderId,
      total: totalNum,
      paid: isPaid,
      currency: demoOrder.currency,
    };
  });

  return finalizeDemoJob(rec, "orders", records.length, errors, batchOptions);
}
