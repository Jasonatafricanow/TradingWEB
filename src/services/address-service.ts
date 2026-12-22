import { db } from "@/lib/db"
import { and, eq, desc } from "drizzle-orm"
import { customerAddresses } from "@/storage/database/shared/schema"
import { IS_DEMO_MODE } from "@/config/constants"
import * as demoCommerce from "@/lib/demo/commerce"
import { ValidationError } from "@/lib/errors"

export interface AddressInput {
  label?: string | null
  phone?: string | null
  address_line1: string
  address_line2?: string | null
  city: string
  state?: string | null
  zip?: string | null
  country?: string
  is_default?: boolean
}

export interface AddressUpdateInput {
  label?: string | null
  phone?: string | null
  address_line1?: string
  address_line2?: string | null
  city?: string
  state?: string | null
  zip?: string | null
  country?: string
  is_default?: boolean
}

const ADDRESS_FIELD_MAX_LENGTH = {
  label: 50,
  phone: 50,
  address_line1: 200,
  address_line2: 200,
  city: 100,
  state: 100,
  zip: 20,
  country: 100,
} as const

function parseRequiredString(value: unknown, field: keyof typeof ADDRESS_FIELD_MAX_LENGTH): string {
  if (typeof value !== "string") {
    throw new ValidationError(`${field} must be a string`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new ValidationError(`${field} is required`)
  }
  const max = ADDRESS_FIELD_MAX_LENGTH[field]
  if (trimmed.length > max) {
    throw new ValidationError(`${field} must be at most ${max} characters`)
  }
  return trimmed
}

function parseOptionalNullableString(value: unknown, field: keyof typeof ADDRESS_FIELD_MAX_LENGTH): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== "string") {
    throw new ValidationError(`${field} must be a string`)
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  const max = ADDRESS_FIELD_MAX_LENGTH[field]
  if (trimmed.length > max) {
    throw new ValidationError(`${field} must be at most ${max} characters`)
  }
  return trimmed
}

function parseOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "boolean") {
    throw new ValidationError(`${field} must be a boolean`)
  }
  return value
}

/**
 * Whitelists and validates ONLY user-editable fields for creating a customer address.
 * Never accepts `id`, `user_id`, `created_at`, or any non-whitelisted columns.
 */
export function sanitizeCreateAddressInput(raw: unknown): AddressInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Invalid address payload")
  }
  const body = raw as Record<string, unknown>

  const address_line1 = parseRequiredString(body.address_line1, "address_line1")
  const city = parseRequiredString(body.city, "city")
  const label = parseOptionalNullableString(body.label, "label")
  const phone = parseOptionalNullableString(body.phone, "phone")
  const address_line2 = parseOptionalNullableString(body.address_line2, "address_line2")
  const state = parseOptionalNullableString(body.state, "state")
  const zip = parseOptionalNullableString(body.zip, "zip")
  const parsedCountry = parseOptionalNullableString(body.country, "country")
  const country = parsedCountry ?? "Moz"
  const is_default = parseOptionalBoolean(body.is_default, "is_default") ?? false

  return {
    label,
    phone,
    address_line1,
    address_line2,
    city,
    state,
    zip,
    country,
    is_default,
  }
}

/**
 * Whitelists and validates ONLY user-editable fields for updating a customer address.
 * Never populates `id`, `user_id`, `created_at`, or any non-whitelisted columns.
 */
export function sanitizeUpdateAddressInput(raw: unknown): AddressUpdateInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Invalid address payload")
  }
  const body = raw as Record<string, unknown>
  const updates: AddressUpdateInput = {}

  if (body.label !== undefined) {
    updates.label = parseOptionalNullableString(body.label, "label")
  }
  if (body.phone !== undefined) {
    updates.phone = parseOptionalNullableString(body.phone, "phone")
  }
  if (body.address_line1 !== undefined) {
    updates.address_line1 = parseRequiredString(body.address_line1, "address_line1")
  }
  if (body.address_line2 !== undefined) {
    updates.address_line2 = parseOptionalNullableString(body.address_line2, "address_line2")
  }
  if (body.city !== undefined) {
    updates.city = parseRequiredString(body.city, "city")
  }
  if (body.state !== undefined) {
    updates.state = parseOptionalNullableString(body.state, "state")
  }
  if (body.zip !== undefined) {
    updates.zip = parseOptionalNullableString(body.zip, "zip")
  }
  if (body.country !== undefined) {
    updates.country = parseRequiredString(body.country, "country")
  }
  if (body.is_default !== undefined) {
    updates.is_default = parseOptionalBoolean(body.is_default, "is_default")
  }

  if (Object.keys(updates).length === 0) {
    throw new ValidationError("No valid address fields to update")
  }
  return updates
}

export async function listAddresses(userId: string) {
  if (IS_DEMO_MODE) return { data: demoCommerce.demoListAddresses(userId), error: null }
  try {
    const data = await db.select().from(customerAddresses)
      .where(eq(customerAddresses.user_id, userId))
      .orderBy(desc(customerAddresses.is_default), desc(customerAddresses.created_at))
    return { data: data || [], error: null }
  } catch (error) {
    return { data: [], error }
  }
}

export async function createAddress(userId: string, input: AddressInput) {
  const clean = sanitizeCreateAddressInput(input)
  if (IS_DEMO_MODE) {
    return demoCommerce.demoSaveAddress(userId, {
      label: clean.label ?? undefined,
      phone: clean.phone ?? undefined,
      address_line1: clean.address_line1,
      address_line2: clean.address_line2 ?? undefined,
      city: clean.city,
      state: clean.state ?? undefined,
      zip: clean.zip ?? undefined,
      country: clean.country,
      is_default: clean.is_default,
    }) as never
  }
  try {
    if (clean.is_default) {
      await db.update(customerAddresses).set({ is_default: false }).where(eq(customerAddresses.user_id, userId))
    }
    const id = crypto.randomUUID()
    await db.insert(customerAddresses).values({
      id,
      user_id: userId,
      label: clean.label ?? null,
      phone: clean.phone ?? null,
      address_line1: clean.address_line1,
      address_line2: clean.address_line2 ?? null,
      city: clean.city,
      state: clean.state ?? null,
      zip: clean.zip ?? null,
      country: clean.country ?? "Moz",
      is_default: clean.is_default ?? false,
    })
    const [data] = await db.select().from(customerAddresses).where(eq(customerAddresses.id, id)).limit(1)
    return data
  } catch (error) {
    throw error
  }
}

export async function updateAddress(addressId: string, userId: string, input: Partial<AddressInput>) {
  if (typeof addressId !== "string" || !addressId.trim() || addressId.trim().length > 64) {
    throw new ValidationError("id is required")
  }
  const normalizedId = addressId.trim()
  const clean = sanitizeUpdateAddressInput(input)
  if (IS_DEMO_MODE) {
    return demoCommerce.demoSaveAddress(userId, {
      id: normalizedId,
      ...(clean.label !== undefined ? { label: clean.label ?? undefined } : {}),
      ...(clean.phone !== undefined ? { phone: clean.phone ?? undefined } : {}),
      ...(clean.address_line1 !== undefined ? { address_line1: clean.address_line1 } : {}),
      ...(clean.address_line2 !== undefined ? { address_line2: clean.address_line2 ?? undefined } : {}),
      ...(clean.city !== undefined ? { city: clean.city } : {}),
      ...(clean.state !== undefined ? { state: clean.state ?? undefined } : {}),
      ...(clean.zip !== undefined ? { zip: clean.zip ?? undefined } : {}),
      ...(clean.country !== undefined ? { country: clean.country } : {}),
      ...(clean.is_default !== undefined ? { is_default: clean.is_default } : {}),
    }) as never
  }
  try {
    const [existing] = await db.select({ id: customerAddresses.id }).from(customerAddresses).where(
      and(eq(customerAddresses.id, normalizedId), eq(customerAddresses.user_id, userId))
    ).limit(1)
    if (!existing) return null

    if (clean.is_default) {
      await db.update(customerAddresses).set({ is_default: false }).where(eq(customerAddresses.user_id, userId))
    }

    const whitelistedSet: Partial<typeof customerAddresses.$inferInsert> = {}
    if (clean.label !== undefined) whitelistedSet.label = clean.label
    if (clean.phone !== undefined) whitelistedSet.phone = clean.phone
    if (clean.address_line1 !== undefined) whitelistedSet.address_line1 = clean.address_line1
    if (clean.address_line2 !== undefined) whitelistedSet.address_line2 = clean.address_line2
    if (clean.city !== undefined) whitelistedSet.city = clean.city
    if (clean.state !== undefined) whitelistedSet.state = clean.state
    if (clean.zip !== undefined) whitelistedSet.zip = clean.zip
    if (clean.country !== undefined) whitelistedSet.country = clean.country
    if (clean.is_default !== undefined) whitelistedSet.is_default = clean.is_default

    await db.update(customerAddresses).set(whitelistedSet).where(
      and(eq(customerAddresses.id, normalizedId), eq(customerAddresses.user_id, userId))
    )
    const [data] = await db.select().from(customerAddresses).where(
      and(eq(customerAddresses.id, normalizedId), eq(customerAddresses.user_id, userId))
    ).limit(1)
    return data
  } catch (error) {
    throw error
  }
}

export async function deleteAddress(addressId: string, userId: string) {
  if (typeof addressId !== "string" || !addressId.trim() || addressId.trim().length > 64) {
    throw new ValidationError("id is required")
  }
  const normalizedId = addressId.trim()
  if (IS_DEMO_MODE) { demoCommerce.demoDeleteAddress(userId, normalizedId); return }
  try {
    await db.delete(customerAddresses).where(
      and(eq(customerAddresses.id, normalizedId), eq(customerAddresses.user_id, userId))
    )
  } catch (error) {
    throw error
  }
}
