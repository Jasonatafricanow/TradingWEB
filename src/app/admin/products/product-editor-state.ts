export type SectionLoadState = "idle" | "loading" | "loaded" | "error";

export interface ProductFormData {
  title: string;
  title_en: string;
  title_pt: string;
  description: string;
  description_en: string;
  description_pt: string;
  price: string;
  compare_at_price: string;
  cost_price: string;
  category_id: string;
  type: string;
  status: string;
  publish_status: string;
  scheduled_publish_at: string;
  slug: string;
  duration: string;
  attribute_unit: string;
  delivery_method: string;
  barcode: string;
  vendor: string;
  collection: string;
  tags: string;
  meta_title: string;
  meta_description: string;
  meta_title_pt: string;
  meta_description_pt: string;
  image_key: string;
}

export interface ProductImageItem {
  id?: string;
  src: string;
  original_url: string;
  alt: string;
  variant_id: string;
  position: number;
  mirror_status: string;
}

export interface ProductVariant {
  id?: string;
  title: string;
  sku: string;
  barcode: string;
  price: string;
  compare_at_price: string;
  cost: string;
  stock: string;
  weight: string;
  weight_unit: string;
  option1: string;
  option2: string;
  option3: string;
  is_default: boolean;
  image: string;
}

export interface ProductConflictItem {
  scope: "product" | "variant";
  field: string;
  variant_id?: string;
  variant_label?: string | null;
  expected: string | null;
  current: string | null;
  proposed: string | null;
}

export interface ProductConflictDetails {
  conflicts: ProductConflictItem[];
  latestProduct?: Record<string, unknown>;
  latestVariants?: Array<Record<string, unknown>>;
}

export const DEFAULT_FORM: ProductFormData = {
  title: "",
  title_en: "",
  title_pt: "",
  description: "",
  description_en: "",
  description_pt: "",
  price: "",
  compare_at_price: "",
  cost_price: "",
  category_id: "",
  type: "service",
  status: "active",
  publish_status: "published",
  scheduled_publish_at: "",
  slug: "",
  duration: "",
  attribute_unit: "",
  delivery_method: "online",
  barcode: "",
  vendor: "",
  collection: "",
  tags: "",
  meta_title: "",
  meta_description: "",
  meta_title_pt: "",
  meta_description_pt: "",
  image_key: "",
};

const FORM_DECIMAL_FIELDS = new Set<keyof ProductFormData>(["price", "compare_at_price", "cost_price"]);
const VARIANT_DECIMAL_FIELDS = new Set<keyof ProductVariant>(["price", "compare_at_price", "cost", "weight"]);
const COMPARED_VARIANT_FIELDS: Array<keyof ProductVariant> = [
  "title",
  "sku",
  "barcode",
  "price",
  "compare_at_price",
  "cost",
  "weight",
  "weight_unit",
  "option1",
  "option2",
  "option3",
  "is_default",
  "image",
];

function normalizeField(value: unknown, isDecimal: boolean): string {
  if (value === undefined || value === null) return "";
  const trimmed = String(value).trim();
  if (!trimmed) return "";
  if (isDecimal) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n.toFixed(2);
  }
  return trimmed;
}

export function productToFormData(p: Record<string, unknown>): ProductFormData {
  return {
    title: String(p.title ?? ""),
    title_en: String(p.title_en ?? ""),
    title_pt: String(p.title_pt ?? ""),
    description: String(p.description ?? ""),
    description_en: String(p.description_en ?? ""),
    description_pt: String(p.description_pt ?? ""),
    price: p.price !== undefined && p.price !== null ? String(p.price) : "",
    compare_at_price: p.compare_at_price !== undefined && p.compare_at_price !== null ? String(p.compare_at_price) : "",
    cost_price: p.cost_price !== undefined && p.cost_price !== null ? String(p.cost_price) : "",
    category_id: String(p.category_id ?? ""),
    type: String(p.type ?? "service"),
    status: String(p.status ?? "active"),
    publish_status: String(p.publish_status ?? (p.status === "inactive" ? "draft" : "published")),
    scheduled_publish_at: p.scheduled_publish_at
      ? String(p.scheduled_publish_at).slice(0, 16)
      : "",
    slug: String(p.slug ?? ""),
    duration: String(p.duration ?? ""),
    attribute_unit: String(p.attribute_unit ?? ""),
    delivery_method: String(p.delivery_method ?? "online"),
    barcode: String(p.barcode ?? ""),
    vendor: String(p.vendor ?? ""),
    collection: String(p.collection ?? ""),
    tags: String(p.tags ?? ""),
    meta_title: String(p.meta_title ?? ""),
    meta_description: String(p.meta_description ?? ""),
    meta_title_pt: String(p.meta_title_pt ?? ""),
    meta_description_pt: String(p.meta_description_pt ?? ""),
    image_key: String(p.image_key ?? ""),
  };
}

export function mapApiVariantsToForm(rows: Array<Record<string, unknown>>): ProductVariant[] {
  return rows.map((v) => ({
    id: v.id ? String(v.id) : undefined,
    title: String(v.title || ""),
    sku: String(v.sku || ""),
    barcode: String(v.barcode || ""),
    price: v.price !== undefined && v.price !== null ? String(v.price) : "",
    compare_at_price: v.compare_at_price !== undefined && v.compare_at_price !== null ? String(v.compare_at_price) : "",
    cost: v.cost !== undefined && v.cost !== null ? String(v.cost) : "",
    stock: String(v.stock ?? "0"),
    weight: v.weight !== undefined && v.weight !== null ? String(v.weight) : "",
    weight_unit: String(v.weight_unit || "kg"),
    option1: String(v.option1 || ""),
    option2: String(v.option2 || ""),
    option3: String(v.option3 || ""),
    is_default: Boolean(v.is_default),
    image: String(v.image || ""),
  }));
}

export function mapApiImagesToForm(rows: Array<Record<string, unknown>>): ProductImageItem[] {
  return rows.map((image, index) => ({
    id: image.id ? String(image.id) : undefined,
    src: String(image.src || ""),
    original_url: String(image.original_url || image.src || ""),
    alt: String(image.alt || ""),
    variant_id: String(image.variant_id || ""),
    position: Number(image.position || index + 1),
    mirror_status: String(image.mirror_status || "skipped"),
  }));
}

export function diffProductFormFields(
  initialForm: ProductFormData,
  currentForm: ProductFormData,
  options: { excludePrice?: boolean } = {},
): {
  changedFields: Partial<ProductFormData>;
  expectedFields: Partial<ProductFormData>;
} {
  const changedFields: Partial<ProductFormData> = {};
  const expectedFields: Partial<ProductFormData> = {};
  const keys = Object.keys(DEFAULT_FORM) as Array<keyof ProductFormData>;

  for (const key of keys) {
    if (options.excludePrice && key === "price") continue;
    const isDec = FORM_DECIMAL_FIELDS.has(key);
    const prev = normalizeField(initialForm[key], isDec);
    const next = normalizeField(currentForm[key], isDec);
    if (prev !== next) {
      changedFields[key] = currentForm[key];
      expectedFields[key] = initialForm[key];
    }
  }

  return { changedFields, expectedFields };
}

function variantSnapshotSignature(v: ProductVariant): string {
  return JSON.stringify({
    id: v.id || null,
    title: normalizeField(v.title, false),
    sku: normalizeField(v.sku, false),
    barcode: normalizeField(v.barcode, false),
    price: normalizeField(v.price, true),
    compare_at_price: normalizeField(v.compare_at_price, true),
    cost: normalizeField(v.cost, true),
    weight: normalizeField(v.weight, true),
    weight_unit: normalizeField(v.weight_unit || "kg", false),
    option1: normalizeField(v.option1, false),
    option2: normalizeField(v.option2, false),
    option3: normalizeField(v.option3, false),
    is_default: Boolean(v.is_default),
    image: normalizeField(v.image, false),
  });
}

export function buildVariantDiff(
  initialVariants: ProductVariant[],
  initialHasVariants: boolean,
  currentVariants: ProductVariant[],
  currentHasVariants: boolean,
): {
  changed: boolean;
  payload?: ProductVariant[];
  expectedVariants?: Array<Record<string, unknown>>;
} {
  const effectiveCurrent = currentHasVariants ? currentVariants : [];
  if (!currentHasVariants && !initialHasVariants && initialVariants.length === 0) {
    return { changed: false };
  }

  const sameLength = initialVariants.length === effectiveCurrent.length;
  const sameRows =
    sameLength &&
    initialVariants.every((v, index) => variantSnapshotSignature(v) === variantSnapshotSignature(effectiveCurrent[index]));

  if (sameRows && initialHasVariants === currentHasVariants) {
    return { changed: false };
  }

  const currentById = new Map(
    effectiveCurrent.filter((v): v is ProductVariant & { id: string } => Boolean(v.id)).map((v) => [v.id, v]),
  );

  const expectedVariants: Array<Record<string, unknown>> = [];
  for (const initial of initialVariants) {
    if (!initial.id) continue;
    const current = currentById.get(initial.id);
    if (!current) {
      expectedVariants.push({ id: initial.id, title: initial.title, price: initial.price });
      continue;
    }

    const diffEntry: Record<string, unknown> = { id: initial.id };
    let hasFieldChange = false;
    for (const field of COMPARED_VARIANT_FIELDS) {
      if (field === "is_default") {
        if (Boolean(initial.is_default) !== Boolean(current.is_default)) {
          diffEntry[field] = Boolean(initial.is_default);
          hasFieldChange = true;
        }
        continue;
      }
      const isDec = VARIANT_DECIMAL_FIELDS.has(field);
      if (normalizeField(initial[field], isDec) !== normalizeField(current[field], isDec)) {
        diffEntry[field] = initial[field];
        hasFieldChange = true;
      }
    }
    if (hasFieldChange) {
      expectedVariants.push(diffEntry);
    }
  }

  return {
    changed: true,
    payload: effectiveCurrent,
    expectedVariants,
  };
}

function normalizedImagesSignature(images: ProductImageItem[]): string {
  return JSON.stringify(
    images
      .filter((img) => img.src.trim())
      .map((img, index) => ({
        id: img.id || null,
        src: img.src.trim(),
        original_url: (img.original_url || img.src).trim(),
        alt: img.alt.trim(),
        variant_id: img.variant_id.trim(),
        position: index + 1,
        mirror_status: img.mirror_status || "skipped",
      })),
  );
}

export function hasImagesChanged(initialImages: ProductImageItem[], currentImages: ProductImageItem[]): boolean {
  return normalizedImagesSignature(initialImages) !== normalizedImagesSignature(currentImages);
}

export interface ProductStockAdjustmentPayload {
  variant_id?: string | null;
  warehouse_id?: string | null;
  store_id?: string | null;
  target_stock: number;
  note?: string | null;
  idempotency_key?: string | null;
}

export function buildProductSaveRequest(params: {
  initialForm: ProductFormData;
  currentForm: ProductFormData;
  variantsLoadState: SectionLoadState;
  initialVariants: ProductVariant[];
  initialHasVariants: boolean;
  currentVariants: ProductVariant[];
  currentHasVariants: boolean;
  imagesLoadState: SectionLoadState;
  initialImages: ProductImageItem[];
  currentImages: ProductImageItem[];
  stockAdjustments?: ProductStockAdjustmentPayload[];
  forceOverwrite?: boolean;
}) {
  const variantsLoaded = params.variantsLoadState === "loaded";
  const imagesLoaded = params.imagesLoadState === "loaded";

  const variantDiff = variantsLoaded
    ? buildVariantDiff(
        params.initialVariants,
        params.initialHasVariants,
        params.currentVariants,
        params.currentHasVariants,
      )
    : { changed: false };

  const activeVariantsWillBeSaved = variantsLoaded && params.currentHasVariants && params.currentVariants.length > 0;
  const { changedFields, expectedFields } = diffProductFormFields(params.initialForm, params.currentForm, {
    excludePrice: activeVariantsWillBeSaved,
  });

  const stockAdjustments = params.stockAdjustments ?? [];
  const hasProductOrVariantSave = Object.keys(changedFields).length > 0 || variantDiff.changed || stockAdjustments.length > 0;
  const imagesSaveNeeded = imagesLoaded && hasImagesChanged(params.initialImages, params.currentImages);

  const productBody: Record<string, unknown> = { ...changedFields };
  if (Object.keys(expectedFields).length > 0) {
    productBody.expected_fields = expectedFields;
  }
  if (variantDiff.changed) {
    productBody.variants = variantDiff.payload ?? [];
    if (variantDiff.expectedVariants && variantDiff.expectedVariants.length > 0) {
      productBody.expected_variants = variantDiff.expectedVariants;
    }
  }
  if (stockAdjustments.length > 0) {
    productBody.stock_adjustments = stockAdjustments;
  }
  if (params.forceOverwrite) {
    productBody.force_overwrite = true;
  }

  return {
    hasProductOrVariantSave,
    imagesSaveNeeded,
    productBody,
  };
}

export function mapCatalogViewForQuery(granularity: "product" | "sku", view: string): string {
  if (granularity === "sku" && view === "out_of_stock") {
    return "variant_out_of_stock";
  }
  return view;
}

export function parseAdminProductsUrlParams(searchQuery: string): {
  view?: string;
  search?: string;
  granularity?: "product" | "sku";
  type?: string;
  status?: string;
  edit?: string;
} {
  const params = new URLSearchParams(searchQuery);
  const rawGranularity = params.get("granularity");
  const granularity = rawGranularity === "sku" || rawGranularity === "product" ? rawGranularity : undefined;
  return {
    view: params.get("view")?.trim() || undefined,
    search: params.get("search")?.trim() || undefined,
    granularity,
    type: params.get("type")?.trim() || undefined,
    status: params.get("status")?.trim() || undefined,
    edit: params.get("edit")?.trim() || undefined,
  };
}

export function extractApiErrorMessage(json: unknown, fallback: string): string {
  if (!json || typeof json !== "object") return fallback;
  const err = (json as { error?: unknown }).error;
  if (typeof err === "string" && err.trim()) return err;
  if (err && typeof err === "object") {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

export function extractProductConflict(json: unknown): ProductConflictDetails | null {
  if (!json || typeof json !== "object") return null;
  const err = (json as { error?: unknown }).error;
  if (!err || typeof err !== "object") return null;
  const errObj = err as { code?: unknown; details?: unknown };
  if (errObj.code !== "PRODUCT_CONFLICT" || !errObj.details || typeof errObj.details !== "object") {
    return null;
  }
  const details = errObj.details as ProductConflictDetails;
  return Array.isArray(details.conflicts) && details.conflicts.length > 0 ? details : null;
}
