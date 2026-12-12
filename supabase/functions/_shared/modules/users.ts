import { AppError } from "../core/errors.ts";
import { mutation, query, type QueryCtx } from "../core/functions.ts";
import type { Id } from "../core/schema.ts";
import { sql } from "../core/sql.ts";
import { v } from "../core/values.ts";
import { getCurrentMember, requireMember } from "../lib/auth.ts";
import {
  getProfile as readProfile,
  handleTaken,
  insertProfile,
  updateProfile as writeProfile,
} from "../lib/profiles.ts";

const DM_RULES = ["open", "premium_buyers_only", "pay_per_message"] as const;
const HANDLE_PATTERN = /^[a-z0-9._-]{3,30}$/;

/** A handle as stored: lower case, letters, digits, dots, dashes and underscores. */
function handleFrom(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 30);
  return cleaned.length >= 3 ? cleaned : "member";
}

/** The handle if it's free, otherwise the same handle with a few random digits. */
async function freeHandle(ctx: QueryCtx, base: string): Promise<string> {
  if (!(await handleTaken(ctx, base))) return base;
  for (let i = 0; i < 5; i++) {
    const candidate = `${base.slice(0, 24)}${Math.floor(1000 + Math.random() * 9000)}`;
    if (!(await handleTaken(ctx, candidate))) return candidate;
  }
  throw new AppError({ code: "CONFLICT", message: "That username is taken. Please choose another." });
}

function assertHandle(handle: string): void {
  if (!HANDLE_PATTERN.test(handle)) {
    throw new AppError({
      code: "BAD_REQUEST",
      message: "Usernames use 3 to 30 letters, numbers, dots, dashes or underscores",
    });
  }
}

/**
 * Creates the user, profile and wallet rows the first time a Supabase Auth identity signs in.
 * Idempotent: repeat sign-ins return the existing user without writing.
 */
export const updateCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new AppError({ code: "UNAUTHENTICATED", message: "User not logged in" });
    }
    const existing = await getCurrentMember(ctx);
    if (existing) return existing._id;
    if (!identity.email) {
      throw new AppError({
        code: "BAD_REQUEST",
        message: "Your account needs an email address before it can be set up",
      });
    }
    // The sign-up form's choice (seller or buyer) decides the user role: seller = creator
    const role = identity.accountType === "seller" ? "creator" : "buyer";
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      email: identity.email,
      role,
      isActive: true,
      isSuspended: false,
    });
    const handle = await freeHandle(ctx, handleFrom(identity.name ?? identity.email.split("@")[0] ?? "member"));
    await insertProfile(ctx, userId, {
      handle,
      displayName: identity.name?.trim() || handle,
    });
    await ctx.db.insert("wallets", {
      userId,
      availableBalance: 0,
      pendingEscrowBalance: 0,
      lifetimeEarnings: 0,
    });
    return userId;
  },
});

/** The signed-in member's account, profile and wallet balance. */
export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new AppError({ code: "UNAUTHENTICATED", message: "Called getCurrentUser without authentication present" });
    }
    const me = await getCurrentMember(ctx);
    if (!me) return null;
    return {
      _id: me._id,
      email: me.user.email,
      role: me.user.role,
      isActive: me.user.isActive,
      isSuspended: me.user.isSuspended,
      availableBalance: me.availableBalance,
      profile: me.profile,
    };
  },
});

/** The signed-in member's profile (for the edit form). */
export const myProfile = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireMember(ctx);
    return me.profile;
  },
});

/** Whether a handle is free. The member's own handle counts as free. */
export const usernameAvailable = query({
  args: { handle: v.string() },
  handler: async (ctx, { handle }) => {
    const clean = handle.trim().toLowerCase();
    if (!HANDLE_PATTERN.test(clean)) return { available: false };
    const me = await getCurrentMember(ctx);
    return { available: !(await handleTaken(ctx, clean, me?._id)) };
  },
});

/** A public profile by handle. */
export const getProfile = query({
  args: { handle: v.string() },
  handler: async (ctx, { handle }) => {
    const rows = await ctx.db.rows(
      sql`select p.*, u.role from public.profiles p join public.users u on u.id = p.user_id
          where p.handle = ${handle.trim().toLowerCase()}::citext limit 1`,
    );
    const row = rows[0] as (Record<string, unknown> & { role: string }) | undefined;
    if (!row) return null;
    const profile = await readProfile(ctx, String(row.user_id));
    if (!profile) return null;
    return { profile, role: row.role };
  },
});

/** Looks up a user id from a handle. */
export const idByUsername = query({
  args: { handle: v.string() },
  handler: async (ctx, { handle }) => {
    const rows = await ctx.db.rows(
      sql`select user_id from public.profiles where handle = ${handle.trim().toLowerCase()}::citext limit 1`,
    );
    return rows[0] ? (String(rows[0].user_id) as Id<"users">) : null;
  },
});

/** Edits the signed-in member's profile. avatarUrl is the object path inside the avatars bucket: "<user id>/<file>". */
export const updateProfile = mutation({
  args: {
    handle: v.optional(v.string()),
    displayName: v.optional(v.string()),
    bio: v.optional(v.string()),
    avatarUrl: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { handle, displayName, bio, avatarUrl }) => {
    const me = await requireMember(ctx);
    const fields: Parameters<typeof writeProfile>[2] = {};
    if (handle !== undefined) {
      const clean = handle.trim().toLowerCase();
      assertHandle(clean);
      if (clean !== me.profile.handle && (await handleTaken(ctx, clean, me._id))) {
        throw new AppError({ code: "CONFLICT", message: "That username is taken. Please choose another." });
      }
      fields.handle = clean;
    }
    if (displayName !== undefined) {
      const name = displayName.trim();
      if (!name || name.length > 100) {
        throw new AppError({ code: "BAD_REQUEST", message: "Display name must be 1 to 100 characters" });
      }
      fields.displayName = name;
    }
    if (bio !== undefined) {
      if (bio.length > 2000) throw new AppError({ code: "BAD_REQUEST", message: "Bio is too long" });
      fields.bio = bio;
    }
    if (avatarUrl !== undefined) {
      if (avatarUrl !== null && !avatarUrl.startsWith(`${me._id}/`)) {
        throw new AppError({ code: "FORBIDDEN", message: "That avatar isn't yours" });
      }
      fields.avatarUrl = avatarUrl ?? undefined;
    }
    await writeProfile(ctx, me._id, fields);
    return null;
  },
});

/** Who may message the member, and the fee for pay-per-message (0 to 1000 tokens). */
export const setDmPrivacyRule = mutation({
  args: {
    rule: v.union(...DM_RULES.map((r) => v.literal(r))),
    ppmFeeTokens: v.optional(v.number()),
  },
  handler: async (ctx, { rule, ppmFeeTokens }) => {
    const me = await requireMember(ctx);
    const fee = ppmFeeTokens ?? me.profile.ppmFeeTokens;
    if (!Number.isInteger(fee) || fee < 0 || fee > 1000) {
      throw new AppError({ code: "BAD_REQUEST", message: "The message fee must be a whole number from 0 to 1000" });
    }
    await writeProfile(ctx, me._id, { dmPrivacyRule: rule, ppmFeeTokens: fee });
    return null;
  },
});

/** Searches profiles by handle or display name. */
export const search = query({
  args: { term: v.string() },
  handler: async (ctx, { term }) => {
    const like = `%${term.trim().toLowerCase()}%`;
    return ctx.db.rows(
      sql`select p.user_id, p.handle, p.display_name, p.avatar_url, u.role
          from public.profiles p join public.users u on u.id = p.user_id
          where u.is_active and not u.is_suspended
            and (lower(p.handle::text) like ${like} or lower(p.display_name) like ${like})
          order by p.handle limit 20`,
    );
  },
});

/** Sellers (role creator) ranked by reply score, then sales volume. */
export const topSellers = query({
  args: {},
  handler: async (ctx) => {
    return ctx.db.rows(
      sql`select p.user_id, p.handle, p.display_name, p.avatar_url, p.reply_score, p.total_sales_volume_tokens
          from public.profiles p join public.users u on u.id = p.user_id
          where u.role = 'creator' and u.is_active and not u.is_suspended
          order by p.reply_score desc, p.total_sales_volume_tokens desc limit 20`,
    );
  },
});
