import type { QueryCtx } from "../core/functions.ts";
import type { Id, Profile } from "../core/schema.ts";
import { raw, sql, join, type Sql } from "../core/sql.ts";

/**
 * Profiles are keyed by user_id (spec: profiles), so they're read and written here
 * instead of through the generic table helpers.
 */

type ColumnKind = "text" | "uuid" | "int" | "bigint" | "bool" | "json" | "ts" | "numeric";

/** Profile field -> column and how the value is sent to Postgres */
const COLUMNS: { [K in keyof Profile]-?: { column: string; kind: ColumnKind } } = {
  userId: { column: "user_id", kind: "uuid" },
  handle: { column: "handle", kind: "text" },
  displayName: { column: "display_name", kind: "text" },
  bio: { column: "bio", kind: "text" },
  avatarUrl: { column: "avatar_url", kind: "text" },
  bannerUrl: { column: "banner_url", kind: "text" },
  dmPrivacyRule: { column: "dm_privacy_rule", kind: "text" },
  ppmFeeTokens: { column: "ppm_fee_tokens", kind: "int" },
  replyScore: { column: "reply_score", kind: "numeric" },
  responseTimeMinutes: { column: "response_time_minutes", kind: "int" },
  verifiedAgeConfirmed: { column: "verified_age_confirmed", kind: "bool" },
  totalSalesCount: { column: "total_sales_count", kind: "int" },
  totalSalesVolumeTokens: { column: "total_sales_volume_tokens", kind: "bigint" },
  createdAt: { column: "created_at", kind: "ts" },
  updatedAt: { column: "updated_at", kind: "ts" },
  shopName: { column: "shop_name", kind: "text" },
  location: { column: "location", kind: "text" },
  accountType: { column: "account_type", kind: "text" },
  verified: { column: "verified", kind: "bool" },
  avatarStorageId: { column: "avatar_storage_id", kind: "text" },
  sellerDetails: { column: "seller_details", kind: "json" },
  buyerDetails: { column: "buyer_details", kind: "json" },
  settings: { column: "settings", kind: "json" },
  notificationsSeenAt: { column: "notifications_seen_at", kind: "ts" },
  pushCheckedAt: { column: "push_checked_at", kind: "ts" },
  readReceipts: { column: "read_receipts", kind: "bool" },
};

const CAST: Record<ColumnKind, string> = {
  text: "text",
  uuid: "uuid",
  int: "integer",
  bigint: "bigint",
  bool: "boolean",
  json: "jsonb",
  ts: "timestamptz",
  numeric: "numeric",
};

const FIELDS = Object.keys(COLUMNS) as (keyof Profile)[];

function fromRow(row: Record<string, unknown>): Profile {
  const out: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const { column, kind } = COLUMNS[field];
    let value = row[column];
    if (value === null || value === undefined) continue;
    if (kind === "numeric") value = Number(value);
    if (kind === "bigint") value = Number(value);
    if (kind === "ts" && value instanceof Date) value = value.toISOString();
    // Some rows hold JSON as a string (double-encoded); decode so callers always get an object
    if (kind === "json" && typeof value === "string") value = JSON.parse(value);
    out[field] = value;
  }
  return out as unknown as Profile;
}

function toDb(kind: ColumnKind, value: unknown): unknown {
  if (value === undefined) return null;
  if (kind === "json") return value === null ? null : JSON.stringify(value);
  return value;
}

export async function getProfile(ctx: QueryCtx, userId: string): Promise<Profile | null> {
  const rows = await ctx.db.rows(
    sql`select * from public.profiles where user_id = ${userId}::uuid limit 1`,
  );
  return rows[0] ? fromRow(rows[0]) : null;
}

/** Updates the given profile fields. A field set to undefined is cleared (set to null). */
export async function updateProfile(
  ctx: QueryCtx,
  userId: string,
  fields: Partial<Omit<Profile, "userId" | "createdAt">>,
): Promise<void> {
  const keys = Object.keys(fields) as (keyof typeof fields & keyof Profile)[];
  if (keys.length === 0) return;
  const sets: Sql[] = keys.map((field) => {
    const { column, kind } = COLUMNS[field];
    const value = toDb(kind, (fields as Record<string, unknown>)[field]);
    return sql`${raw(column)} = ${value}::${raw(CAST[kind])}`;
  });
  await ctx.db.rows(
    sql`update public.profiles set ${join(sets)}, updated_at = now() where user_id = ${userId}::uuid`,
  );
}

/** Creates the profile row for a new user. The handle must be unique (case-insensitive). */
export async function insertProfile(
  ctx: QueryCtx,
  userId: string,
  fields: Partial<Omit<Profile, "userId" | "createdAt" | "updatedAt">> & { handle: string; displayName: string },
): Promise<void> {
  const keys = (Object.keys(fields) as (keyof Profile)[]).filter(
    (k) => (fields as Record<string, unknown>)[k] !== undefined,
  );
  const cols = [raw("user_id"), ...keys.map((k) => raw(COLUMNS[k].column))];
  const vals = [
    sql`${userId}::uuid`,
    ...keys.map((k) => {
      const { kind } = COLUMNS[k];
      return sql`${toDb(kind, (fields as Record<string, unknown>)[k])}::${raw(CAST[kind])}`;
    }),
  ];
  await ctx.db.rows(
    sql`insert into public.profiles (${join(cols)}) values (${join(vals)})`,
  );
}

export async function handleTaken(ctx: QueryCtx, handle: string, exceptUserId?: string): Promise<boolean> {
  const rows = await ctx.db.rows(
    sql`select 1 from public.profiles where handle = ${handle.toLowerCase()}::citext
        ${exceptUserId ? sql`and user_id <> ${exceptUserId}::uuid` : sql``} limit 1`,
  );
  return rows.length > 0;
}
