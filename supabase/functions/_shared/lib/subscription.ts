import { AppError } from "../core/errors.ts";
import type { QueryCtx } from "../core/functions.ts";
import type { Doc, Id } from "../core/schema.ts";
import { sql } from "../core/sql.ts";
import { requireMember, type Member } from "./auth.ts";
import { isProActive, type PlanId } from "../domain/plans.ts";

export async function getSubscription(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<Doc<"premiumSubscriptions"> | null> {
  return await ctx.db.first(
    "premiumSubscriptions",
    sql`where user_id = ${userId}::uuid`,
  );
}

export async function getPlan(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<PlanId> {
  return isProActive(await getSubscription(ctx, userId), ctx.now())
    ? "pro"
    : "free";
}

export async function requireAdmin(ctx: QueryCtx): Promise<Member> {
  const me = await requireMember(ctx);
  if (me.user.role !== "admin")
    throw new AppError({ code: "FORBIDDEN", message: "Admins only" });
  return me;
}
