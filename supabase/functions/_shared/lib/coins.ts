// Moving Taboo Coins. Every change goes through here so the balance and the
// ledger always agree; the mutation's transaction makes each move all-or-nothing.

import { AppError } from "../core/errors.ts";
import type { QueryCtx } from "../core/functions.ts";
import type { Doc, Id } from "../core/schema.ts";
import { sql } from "../core/sql.ts";

type Kind = Doc<"coinMovements">["kind"];
type Link = { listingId?: Id<"listings">; orderId?: Id<"orders">; actorId?: Id<"users">; note?: string };

/** Adds (positive) or removes (negative) coins; refuses to go below zero. Returns the new balance. */
export async function moveCoins(ctx: QueryCtx, userId: Id<"users">, delta: number, kind: Kind, link: Link = {}): Promise<number> {
  if (!Number.isInteger(delta) || delta === 0) throw new AppError({ code: "BAD_REQUEST", message: "Invalid coin amount" });
  const rows = await ctx.db.rows(sql`
    update public.wallets set available_balance = available_balance + ${delta}::int, updated_at = now()
     where user_id = ${userId}::uuid and available_balance + ${delta}::int >= 0
     returning available_balance`);
  if (rows.length === 0)
    throw new AppError({ code: "BAD_REQUEST", message: delta < 0 ? "Not enough Taboo Coins" : "Account not found" });
  const balanceAfter = Number(rows[0].available_balance);
  await ctx.db.insert("coinMovements", {
    userId,
    delta,
    balanceAfter,
    kind,
    ...(link.listingId ? { listingId: link.listingId } : {}),
    ...(link.orderId ? { orderId: link.orderId } : {}),
    ...(link.actorId ? { actorId: link.actorId } : {}),
    ...(link.note ? { note: link.note.slice(0, 200) } : {}),
  });
  return balanceAfter;
}

/**
 * A buyer tips a seller. Each ledger row names the other member in actorId,
 * so the coins history can show who the tip went to or came from.
 */
export async function sendCoinTip(ctx: QueryCtx, buyerId: Id<"users">, sellerId: Id<"users">, amount: number) {
  await moveCoins(ctx, buyerId, -amount, "tip", { actorId: sellerId });
  await moveCoins(ctx, sellerId, amount, "tip_received", { actorId: buyerId });
}

/** Buyer pays a seller: both sides in one go. */
export async function payCoins(
  ctx: QueryCtx,
  buyerId: Id<"users">,
  sellerId: Id<"users">,
  amount: number,
  kinds: { buyer: Kind; seller: Kind },
  link: Link,
) {
  await moveCoins(ctx, buyerId, -amount, kinds.buyer, link);
  await moveCoins(ctx, sellerId, amount, kinds.seller, link);
}
