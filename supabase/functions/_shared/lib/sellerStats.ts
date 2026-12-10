import type { QueryCtx } from "../core/functions.ts";
import type { Id } from "../core/schema.ts";
import { sql } from "../core/sql.ts";

/**
 * A seller's public numbers. Followers, reviews and rating are counted from
 * their tables; sales come from the profile (profiles.total_sales_count).
 */
export type SellerStats = {
  followerCount: number;
  salesCount: number;
  reviewCount: number;
  ratingSum: number;
};

export async function getStats(ctx: QueryCtx, sellerId: Id<"users">): Promise<SellerStats> {
  const [row] = await ctx.db.rows(sql`
    select
      (select count(*)::int from public.follows where seller_id = ${sellerId}::uuid and status = 'accepted') as followers,
      (select count(*)::int from public.reviews where reviewee_id = ${sellerId}::uuid) as reviews,
      (select coalesce(sum(rating), 0)::int from public.reviews where reviewee_id = ${sellerId}::uuid) as rating_sum,
      (select coalesce(total_sales_count, 0)::int from public.profiles where user_id = ${sellerId}::uuid) as sales`);
  return {
    followerCount: Number(row?.followers ?? 0),
    salesCount: Number(row?.sales ?? 0),
    reviewCount: Number(row?.reviews ?? 0),
    ratingSum: Number(row?.rating_sum ?? 0),
  };
}

/** Adds to the seller's completed-sale count on their profile; never below zero. */
export async function bumpSales(ctx: QueryCtx, sellerId: Id<"users">, delta: number) {
  await ctx.db.rows(sql`
    update public.profiles
       set total_sales_count = greatest(0, total_sales_count + ${delta}::int),
           updated_at = now()
     where user_id = ${sellerId}::uuid`);
}

export function summarize(stats: SellerStats) {
  const { reviewCount, ratingSum } = stats;
  return {
    followerCount: stats.followerCount,
    salesCount: stats.salesCount,
    reviewCount,
    rating: reviewCount ? Math.round((ratingSum / reviewCount) * 10) / 10 : null,
  };
}

/** Buyers who messaged the seller or bought paywalled content from them can review. */
export async function canReview(
  ctx: QueryCtx,
  reviewerId: Id<"users">,
  sellerId: Id<"users">,
): Promise<boolean> {
  if (reviewerId === sellerId) return false;
  ctx.db.touch("conversations", "unlocks");
  const found = await ctx.db.scalar(sql`
    select exists (
      select 1 from public.conversations
       where (participant_one_id = ${reviewerId}::uuid and participant_two_id = ${sellerId}::uuid)
          or (participant_one_id = ${sellerId}::uuid and participant_two_id = ${reviewerId}::uuid)
    ) or exists (
      select 1 from public.unlocks
       where buyer_id = ${reviewerId}::uuid and seller_id = ${sellerId}::uuid and status = 'granted'
    )`);
  return found === true || found === "t";
}
