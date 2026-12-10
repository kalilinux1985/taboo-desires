import { AppError } from "../core/errors.ts";
import type { QueryCtx } from "../core/functions.ts";
import type { Doc, Id, Profile } from "../core/schema.ts";
import { sql } from "../core/sql.ts";
import { getProfile } from "./profiles.ts";

/** A signed-in member: login row, public profile and wallet balance */
export type Member = {
  _id: Id<"users">;
  user: Doc<"users">;
  profile: Profile;
  /** Taboo Coins available to spend (wallets.available_balance) */
  availableBalance: number;
};

/** Returns the signed-in member, or null if signed out / not synced yet. */
export async function getCurrentMember(ctx: QueryCtx): Promise<Member | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  const user = await ctx.db.first(
    "users",
    sql`where token_identifier = ${identity.tokenIdentifier}`,
  );
  if (!user) return null;
  return await loadMember(ctx, user);
}

/** The signed-in user's id only (no profile or wallet), for cheap checks like heartbeats. */
export async function getCurrentUserId(ctx: QueryCtx): Promise<Id<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  const user = await ctx.db.first(
    "users",
    sql`where token_identifier = ${identity.tokenIdentifier}`,
  );
  return user?._id ?? null;
}

/** Builds the member view for a login row. */
export async function loadMember(ctx: QueryCtx, user: Doc<"users">): Promise<Member | null> {
  const profile = await getProfile(ctx, user._id);
  if (!profile) return null;
  const wallet = await ctx.db.first("wallets", sql`where user_id = ${user._id}::uuid`);
  return {
    _id: user._id,
    user,
    profile,
    availableBalance: wallet?.availableBalance ?? 0,
  };
}

/** Throws unless a signed-in member with a synced profile exists. */
export async function requireMember(ctx: QueryCtx): Promise<Member> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new AppError({
      code: "UNAUTHENTICATED",
      message: "Please sign in first",
    });
  }
  const me = await getCurrentMember(ctx);
  if (!me) {
    throw new AppError({ code: "NOT_FOUND", message: "User not found" });
  }
  return me;
}

/** Any member by id (login row, profile and wallet), or null if they don't exist. */
export async function loadMemberById(ctx: QueryCtx, userId: Id<"users">): Promise<Member | null> {
  const user = await ctx.db.get("users", userId);
  return user ? await loadMember(ctx, user) : null;
}

/** What the email sender needs to reach a member and respect their email settings. */
export function emailRecipient(m: Member) {
  return { _id: m._id, email: m.user.email, settings: m.profile.settings };
}

export function publicSellerName(profile: Profile): string {
  return (
    profile.shopName ||
    profile.displayName ||
    (profile.accountType === "buyer" ? "Anonymous buyer" : "Anonymous seller")
  );
}
