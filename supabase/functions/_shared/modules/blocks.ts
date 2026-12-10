// Blocking: a member stops another from following or messaging them.

import { AppError } from "../core/errors.ts";
import { mutation, query, type QueryCtx } from "../core/functions.ts";
import type { Id } from "../core/schema.ts";
import { sql } from "../core/sql.ts";
import { v } from "../core/values.ts";
import { getCurrentMember, requireMember } from "../lib/auth.ts";

/** Throws if either member has blocked the other. */
export async function assertNotBlocked(ctx: QueryCtx, a: Id<"users">, b: Id<"users">) {
  const hit = await ctx.db.first(
    "blocks",
    sql`where (blocker_id = ${a}::uuid and blocked_id = ${b}::uuid)
           or (blocker_id = ${b}::uuid and blocked_id = ${a}::uuid)`,
  );
  if (hit)
    throw new AppError({
      code: "FORBIDDEN",
      message: "You can't do this with a member who is blocked",
    });
}

/** Whether the signed-in user has blocked this member. */
export const isBlocked = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const me = await getCurrentMember(ctx);
    if (!me) return false;
    return !!(await ctx.db.first(
      "blocks",
      sql`where blocker_id = ${me._id}::uuid and blocked_id = ${userId}::uuid`,
    ));
  },
});

/** Block or unblock a member. Blocking also removes any follow either way. */
export const toggle = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const me = await requireMember(ctx);
    if (me._id === userId)
      throw new AppError({ code: "BAD_REQUEST", message: "You can't block yourself" });
    if (!(await ctx.db.get("users", userId)))
      throw new AppError({ code: "NOT_FOUND", message: "Member not found" });
    const existing = await ctx.db.first(
      "blocks",
      sql`where blocker_id = ${me._id}::uuid and blocked_id = ${userId}::uuid`,
    );
    if (existing) {
      await ctx.db.delete("blocks", existing._id);
      return false;
    }
    await ctx.db.insert("blocks", { blockerId: me._id, blockedId: userId });
    // Drop follows both ways, keeping follower counts right
    for (const [follower, followed] of [
      [me._id, userId],
      [userId, me._id],
    ] as const) {
      const f = await ctx.db.first(
        "follows",
        sql`where follower_id = ${follower}::uuid and seller_id = ${followed}::uuid`,
      );
      if (!f) continue;
      await ctx.db.delete("follows", f._id);
    }
    return true;
  },
});

/** Members the signed-in user has blocked, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentMember(ctx);
    if (!me) return [];
    const rows = await ctx.db.rows(sql`
      select p.user_id as id, coalesce(nullif(p.shop_name, ''), p.display_name, 'Member') as display_name,
             p.avatar_storage_id
        from public.blocks b
        join public.profiles p on p.user_id = b.blocked_id
       where b.blocker_id = ${me._id}::uuid
       order by b.created_at desc
       limit 200`);
    return await Promise.all(
      rows.map(async (r) => ({
        _id: r.id as Id<"users">,
        name: r.display_name as string,
        avatarUrl: r.avatar_storage_id
          ? await ctx.storage.getUrl(r.avatar_storage_id as Id<"_storage">)
          : null,
      })),
    );
  },
});
