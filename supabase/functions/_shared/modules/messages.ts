import { AppError } from "../core/errors.ts";
import { acceptsNewMessages, dmTipCoins } from "../domain/sellerSettings.ts";
import { mutation, query, type MutationCtx, type QueryCtx } from "../core/functions.ts";
import type { Doc, Id, Profile } from "../core/schema.ts";
import { sql } from "../core/sql.ts";
import { paginationOptsValidator, v } from "../core/values.ts";
import {
  getCurrentMember,
  publicSellerName,
  requireMember,
} from "../lib/auth.ts";
import { assertNotBlocked } from "./blocks.ts";
import { queueEmail, throttleKey } from "../lib/email.ts";
import { requireCapability } from "../lib/access.ts";
import { payCoins, sendCoinTip } from "../lib/coins.ts";
import { getPlan } from "../lib/subscription.ts";
import { getProfile } from "../lib/profiles.ts";
import { orderedPair, withRoles, type ConvoRoles } from "../lib/conversations.ts";
import { loadMemberById, emailRecipient } from "../lib/auth.ts";

const MAX_BODY = 2000;
const INBOX_LIMIT = 50;
/** Largest single tip, in coins */
const MAX_TIP = 1000;

function cleanBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed)
    throw new AppError({ code: "BAD_REQUEST", message: "Message is empty" });
  if (trimmed.length > MAX_BODY)
    throw new AppError({ code: "BAD_REQUEST", message: "Message is too long" });
  return trimmed;
}

/** Loads a conversation and verifies the caller is the buyer or seller in it. */
export async function requireParticipant(
  ctx: QueryCtx,
  conversationId: Id<"conversations">,
) {
  const user = await requireMember(ctx);
  const convo = await ctx.db.get("conversations", conversationId);
  if (!convo)
    throw new AppError({
      code: "NOT_FOUND",
      message: "Conversation not found",
    });
  const roles = await withRoles(ctx, convo);
  if (roles.buyerId !== user._id && roles.sellerId !== user._id)
    throw new AppError({ code: "FORBIDDEN", message: "Not your conversation" });
  return { user, convo: roles, isBuyer: roles.buyerId === user._id };
}

export async function appendMessage(
  ctx: QueryCtx,
  convo: Doc<"conversations"> & ConvoRoles,
  senderId: Id<"users">,
  body: string,
  contractId?: Id<"contracts">,
  tipCoins?: number,
) {
  await assertNotBlocked(ctx, convo.buyerId, convo.sellerId);
  await ctx.db.insert("messages", {
    conversationId: convo._id,
    senderId,
    body,
    ...(contractId ? { contractId } : {}),
    ...(tipCoins ? { tipCoins } : {}),
  });
  const senderIsBuyer = senderId === convo.buyerId;
  await ctx.db.patch("conversations", convo._id, {
    lastMessageAt: new Date(ctx.now()).toISOString(),
    lastMessagePreview: body.slice(0, 120),
    lastSenderId: senderId,
    buyerUnread: !senderIsBuyer,
    sellerUnread: senderIsBuyer,
  });
  // Email the other person (at most once every 6 hours per conversation)
  const [sender, recipient] = await Promise.all([
    getProfile(ctx, senderId),
    loadMemberById(ctx, senderIsBuyer ? convo.sellerId : convo.buyerId),
  ]);
  if (sender && recipient)
    await queueEmail(ctx, {
      to: emailRecipient(recipient),
      kind: "message",
      subject: `New message from ${publicSellerName(sender)}`,
      heading: "You have a new message",
      lines: [`${publicSellerName(sender)} sent you a message on Taboo Desires.`],
      button: { label: "Open messages", path: "/messages" },
      dedupeKey: throttleKey(ctx, "message", recipient._id, convo._id),
    });
}

async function summarize(
  ctx: QueryCtx,
  convo: Doc<"conversations"> & ConvoRoles,
  me: Id<"users">,
) {
  const isBuyer = convo.buyerId === me;
  const [listing, other] = await Promise.all([
    convo.listingId ? ctx.db.get("listings", convo.listingId) : null,
    getProfile(ctx, isBuyer ? convo.sellerId : convo.buyerId),
  ]);
  const [imageUrl, avatarUrl] = await Promise.all([
    listing?.imageIds[0] ? ctx.storage.getUrl(listing.imageIds[0]) : null,
    other?.avatarStorageId ? ctx.storage.getUrl(other.avatarStorageId) : null,
  ]);
  return {
    _id: convo._id,
    role: isBuyer ? ("buyer" as const) : ("seller" as const),
    lastMessageAt: convo.lastMessageAt,
    lastMessagePreview: convo.lastMessagePreview,
    lastFromMe: convo.lastSenderId === me,
    unread: isBuyer ? convo.buyerUnread : convo.sellerUnread,
    other: {
      _id: other?.userId ?? null,
      name: other ? publicSellerName(other) : "Deleted user",
      avatarUrl,
    },
    listing: listing
      ? {
          _id: listing._id,
          title: listing.title,
          priceCents: listing.priceCents,
          status: listing.status,
          imageUrl,
        }
      : null,
  };
}

/**
 * Sellers can ask for a coin tip before a new conversation starts. The buyer must confirm the
 * exact amount (so a seller can't raise it between the buyer seeing it and sending). Returns the coins paid.
 */
async function collectStartTip(
  ctx: MutationCtx,
  sellerId: Id<"users">,
  buyerId: Id<"users">,
  confirmed: number | undefined,
): Promise<number> {
  const seller = await getProfile(ctx, sellerId);
  const owed = dmTipCoins(seller?.settings);
  if (owed === 0) return 0;
  if (confirmed !== owed)
    throw new AppError({
      code: "BAD_REQUEST",
      message: `This seller asks for a ${owed}-coin tip to start a conversation`,
    });
  await sendCoinTip(ctx, buyerId, sellerId, owed);
  return owed;
}

/** Starts (or continues) a conversation with the seller of a listing. */
/** Sellers can turn off new conversations; buyers already talking to them can still write. */
async function assertSellerAcceptsBuyer(
  ctx: MutationCtx,
  sellerId: Id<"users">,
  buyerId: Id<"users">,
) {
  const seller = await getProfile(ctx, sellerId);
  if (acceptsNewMessages(seller?.settings)) {
    await assertDmRule(ctx, seller, buyerId);
    return;
  }
  const talking = await ctx.db.first(
    "conversations",
    sql`where ((participant_one_id = ${sellerId}::uuid and participant_two_id = ${buyerId}::uuid) or (participant_one_id = ${buyerId}::uuid and participant_two_id = ${sellerId}::uuid))`,
  );
  if (!talking)
    throw new AppError({
      code: "FORBIDDEN",
      message: "This seller isn't accepting new messages right now",
    });
}

/**
 * The seller's dm_privacy_rule, checked when a new conversation starts.
 * pay_per_message charges the seller's fee once, when the conversation starts.
 */
async function assertDmRule(ctx: MutationCtx, seller: Profile | null, buyerId: Id<"users">) {
  const rule = seller?.dmPrivacyRule ?? "open";
  if (rule === "open") return;
  if (rule === "premium_buyers_only") {
    if ((await getPlan(ctx, buyerId)) !== "pro")
      throw new AppError({ code: "FORBIDDEN", message: "This seller only messages members with Premium" });
    return;
  }
  const fee = seller?.ppmFeeTokens ?? 0;
  if (fee > 0)
    await payCoins(ctx, buyerId, seller!.userId, fee, { buyer: "tip", seller: "tip_received" }, {});
}

export const start = mutation({
  args: { listingId: v.id("listings"), body: v.string(), tip: v.optional(v.number()) },
  handler: async (ctx, { listingId, body, tip }) => {
    // Starting a conversation about a listing is shopping; sellers only reply
    await requireCapability(ctx, "message");
    const user = await requireCapability(ctx, "buy");
    const text = cleanBody(body);
    const listing = await ctx.db.get("listings", listingId);
    if (!listing)
      throw new AppError({ code: "NOT_FOUND", message: "Listing not found" });
    if (listing.sellerId === user._id)
      throw new AppError({
        code: "BAD_REQUEST",
        message: "This is your own listing",
      });

    const existing = await ctx.db.first(
      "conversations",
      sql`where listing_id = ${listingId}::uuid and (participant_one_id = ${user._id}::uuid or participant_two_id = ${user._id}::uuid)`,
    );
    if (!existing) await assertSellerAcceptsBuyer(ctx, listing.sellerId, user._id);
    const paid = existing ? 0 : await collectStartTip(ctx, listing.sellerId, user._id, tip);
    const convo =
      existing ??
      (await ctx.db.get(
        "conversations",
        await ctx.db.insert("conversations", {
          listingId,
          ...orderedPair(user._id, listing.sellerId),
          lastMessageAt: new Date(ctx.now()).toISOString(),
          lastMessagePreview: "",
          lastSenderId: user._id,
          buyerUnread: false,
          sellerUnread: true,
        }),
      ));
    if (!convo)
      throw new AppError({
        code: "NOT_FOUND",
        message: "Conversation missing",
      });

    await appendMessage(ctx, await withRoles(ctx, convo), user._id, text, undefined, paid || undefined);
    return convo._id;
  },
});

/** Message a seller from their profile: one direct conversation per buyer and seller. */
export const startWithSeller = mutation({
  args: { sellerId: v.id("users"), body: v.string(), tip: v.optional(v.number()) },
  handler: async (ctx, { sellerId, body, tip }) => {
    await requireCapability(ctx, "message");
    const user = await requireCapability(ctx, "buy");
    const text = cleanBody(body);
    if (sellerId === user._id)
      throw new AppError({ code: "BAD_REQUEST", message: "This is your own profile" });
    const seller = await getProfile(ctx, sellerId);
    if (!seller || seller.accountType !== "seller")
      throw new AppError({ code: "NOT_FOUND", message: "Seller not found" });

    const existing = await ctx.db.first(
      "conversations",
      sql`where listing_id is null and ((participant_one_id = ${user._id}::uuid and participant_two_id = ${sellerId}::uuid) or (participant_one_id = ${sellerId}::uuid and participant_two_id = ${user._id}::uuid))`,
    );
    if (!existing) await assertSellerAcceptsBuyer(ctx, sellerId, user._id);
    const paid = existing ? 0 : await collectStartTip(ctx, sellerId, user._id, tip);
    const convo =
      existing ??
      (await ctx.db.get(
        "conversations",
        await ctx.db.insert("conversations", {
          ...orderedPair(user._id, sellerId),
          lastMessageAt: new Date(ctx.now()).toISOString(),
          lastMessagePreview: "",
          lastSenderId: user._id,
          buyerUnread: false,
          sellerUnread: true,
        }),
      ));
    if (!convo)
      throw new AppError({ code: "NOT_FOUND", message: "Conversation missing" });
    await appendMessage(ctx, await withRoles(ctx, convo), user._id, text, undefined, paid || undefined);
    return convo._id;
  },
});

export const send = mutation({
  args: { conversationId: v.id("conversations"), body: v.string() },
  handler: async (ctx, { conversationId, body }) => {
    await requireCapability(ctx, "message");
    const { user, convo } = await requireParticipant(ctx, conversationId);
    await appendMessage(ctx, convo, user._id, cleanBody(body));
    return null;
  },
});

/** A buyer tips the seller in a conversation: the coins move now, and the tip shows in the thread. */
export const sendTip = mutation({
  args: { conversationId: v.id("conversations"), amount: v.number(), note: v.optional(v.string()) },
  handler: async (ctx, { conversationId, amount, note }) => {
    const { user, convo, isBuyer } = await requireParticipant(ctx, conversationId);
    await requireCapability(ctx, "buy");
    if (!isBuyer) throw new AppError({ code: "FORBIDDEN", message: "Only buyers can tip sellers" });
    const coins = Math.trunc(amount);
    if (!Number.isFinite(coins) || coins < 1 || coins > MAX_TIP)
      throw new AppError({ code: "BAD_REQUEST", message: `Tips are 1 to ${MAX_TIP} coins` });
    await sendCoinTip(ctx, user._id, convo.sellerId, coins);
    const text = note?.trim() ? cleanBody(note) : `Sent a ${coins}-coin tip`;
    await appendMessage(ctx, convo, user._id, text, undefined, coins);
    return null;
  },
});

/** What a buyer owes to start a conversation with this seller: 0 once they're already talking. */
export const tipRequirement = query({
  args: { sellerId: v.optional(v.id("users")), listingId: v.optional(v.id("listings")) },
  handler: async (ctx, { sellerId, listingId }) => {
    const listing = listingId ? await ctx.db.get("listings", listingId) : null;
    const sellerRef = listing?.sellerId ?? sellerId;
    const me = await getCurrentMember(ctx);
    if (!me || !sellerRef) return { coins: 0, alreadyTalking: false };
    const seller = await getProfile(ctx, sellerRef);
    if (!seller) return { coins: 0, alreadyTalking: false };
    const talking = await ctx.db.first(
      "conversations",
      listingId
        ? sql`where listing_id = ${listingId}::uuid and (participant_one_id = ${me._id}::uuid or participant_two_id = ${me._id}::uuid)`
        : sql`where listing_id is null and ((participant_one_id = ${me._id}::uuid and participant_two_id = ${seller.userId}::uuid) or (participant_one_id = ${seller.userId}::uuid and participant_two_id = ${me._id}::uuid))`,
    );
    return { coins: talking ? 0 : dmTipCoins(seller.settings), alreadyTalking: !!talking };
  },
});

export const markRead = mutation({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const { convo, isBuyer } = await requireParticipant(ctx, conversationId);
    // Skip the write when already read to avoid needless refreshes
    const readAt = new Date(ctx.now()).toISOString();
    if (isBuyer && convo.buyerUnread)
      await ctx.db.patch("conversations", conversationId, {
        buyerUnread: false,
        buyerReadAt: readAt,
      });
    if (!isBuyer && convo.sellerUnread)
      await ctx.db.patch("conversations", conversationId, {
        sellerUnread: false,
        sellerReadAt: readAt,
      });
    return null;
  },
});

/** Most recent conversations where the user is buyer or seller. */
export const inbox = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentMember(ctx);
    if (!me) return [];
    const convos = await ctx.db.select(
      "conversations",
      sql`where participant_one_id = ${me._id}::uuid or participant_two_id = ${me._id}::uuid
          order by last_message_at desc, id desc limit ${INBOX_LIMIT}`,
    );
    return await Promise.all(convos.map(async (c) => summarize(ctx, await withRoles(ctx, c), me._id)));
  },
});

export const unreadCount = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentMember(ctx);
    if (!me) return 0;
    ctx.db.touch("conversations");
    // Roles are worked out per conversation, so the unread flag is read for my role in each one.
    // Capped at 20 rows: enough for a header badge ("9+")
    const rows = await ctx.db.select(
      "conversations",
      sql`where (participant_one_id = ${me._id}::uuid or participant_two_id = ${me._id}::uuid)
          and (buyer_unread or seller_unread) limit 20`,
    );
    let n = 0;
    for (const c of rows) {
      const convo = await withRoles(ctx, c);
      if (convo.buyerId === me._id ? convo.buyerUnread : convo.sellerUnread) n++;
    }
    return n;
  },
});

export const getConversation = query({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const { user, convo, isBuyer } = await requireParticipant(ctx, conversationId);
    const summary = await summarize(ctx, convo, user._id);
    // When the other person was last online, for the thread header
    const [presence, otherUser] = summary.other._id
      ? await Promise.all([
          ctx.db.first("presence", sql`where user_id = ${summary.other._id}::uuid`),
          getProfile(ctx, summary.other._id),
        ])
      : [null, null];
    // Read receipts and typing only show when both people have them on
    const mine = user.profile.readReceipts !== false;
    const shared = mine && !!otherUser && otherUser.readReceipts !== false;
    return {
      ...summary,
      meId: user._id,
      otherLastSeenAt: presence?.lastSeenAt ?? null,
      /** My read receipts / typing switch */
      receiptsOn: mine,
      /** When the other person last read this conversation; null unless both have receipts on */
      otherReadAt: shared ? ((isBuyer ? convo.sellerReadAt : convo.buyerReadAt) ?? null) : null,
      /** Whether typing indicators can work here (both on) */
      typing: shared,
    };
  },
});

export const listMessages = query({
  args: {
    conversationId: v.id("conversations"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { conversationId, paginationOpts }) => {
    await requireParticipant(ctx, conversationId);
    return await ctx.db.paginate(
      "messages",
      {
        where: sql`conversation_id = ${conversationId}::uuid`,
        order: [{ column: "created_at", cast: "timestamptz" }],
        direction: "desc",
      },
      paginationOpts,
    );
  },
});
