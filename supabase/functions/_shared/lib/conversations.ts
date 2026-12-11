import type { QueryCtx } from "../core/functions.ts";
import type { Doc, Id } from "../core/schema.ts";
import { getProfile } from "./profiles.ts";

/**
 * The spec's conversations table stores two participants, not buyer and seller.
 * Roles are worked out per conversation: the seller is the participant with a seller
 * account. If both or neither have one, the listing's seller decides. If that is not
 * possible either, the participant who started the chat (participant one) is the buyer.
 */
export async function rolesIn(
  ctx: QueryCtx,
  convo: Pick<Doc<"conversations">, "participantOneId" | "participantTwoId" | "listingId">,
): Promise<{ buyerId: Id<"users">; sellerId: Id<"users"> }> {
  const { participantOneId: one, participantTwoId: two } = convo;
  const [p1, p2] = await Promise.all([getProfile(ctx, one), getProfile(ctx, two)]);
  const oneSells = p1?.accountType === "seller";
  const twoSells = p2?.accountType === "seller";
  if (oneSells !== twoSells) return oneSells ? { sellerId: one, buyerId: two } : { sellerId: two, buyerId: one };
  if (convo.listingId) {
    const listing = await ctx.db.get("listings", convo.listingId);
    if (listing) return listing.sellerId === one ? { sellerId: one, buyerId: two } : { sellerId: two, buyerId: one };
  }
  return { buyerId: one, sellerId: two };
}

export type ConvoRoles = { buyerId: Id<"users">; sellerId: Id<"users"> };

/** The conversation row with buyerId and sellerId worked out, so callers can keep using them */
export async function withRoles<T extends Doc<"conversations">>(ctx: QueryCtx, convo: T): Promise<T & ConvoRoles> {
  return { ...convo, ...(await rolesIn(ctx, convo)) };
}

/** The live table requires participant_one_id < participant_two_id, so the pair is stored in id order. */
export function orderedPair(a: Id<"users">, b: Id<"users">) {
  return a < b
    ? { participantOneId: a, participantTwoId: b }
    : { participantOneId: b, participantTwoId: a };
}
