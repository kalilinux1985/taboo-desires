import type { QueryCtx } from "../core/functions.ts";
import type { Doc, Id } from "../core/schema.ts";
import { publicSellerName } from "./auth.ts";
import { getAuctionByListing } from "./auctionState.ts";
import { getProfile } from "./profiles.ts";
import { getPlan } from "./subscription.ts";

/** Compact listing shape used by every grid in the app. */
export async function toCard(ctx: QueryCtx, listing: Doc<"listings">) {
  const saleType = listing.saleType ?? "fixed";
  const [imageUrl, seller, auction, sellerPlan] = await Promise.all([
    listing.imageIds[0] ? ctx.storage.getUrl(listing.imageIds[0]) : null,
    getProfile(ctx, listing.sellerId),
    saleType === "auction" ? getAuctionByListing(ctx, listing._id) : null,
    getPlan(ctx, listing.sellerId),
  ]);
  const sellerAvatarUrl = seller?.avatarStorageId
    ? await ctx.storage.getUrl(seller.avatarStorageId as Id<"_storage">)
    : null;
  return {
    _id: listing._id,
    _creationTime: listing._creationTime,
    title: listing.title,
    description: listing.description.slice(0, 200),
    brand: listing.brand,
    size: listing.size,
    condition: listing.condition,
    category: listing.category,
    priceCents: listing.priceCents,
    priceCurrency: listing.priceCurrency ?? "USD",
    priceLocalCents: listing.priceLocalCents ?? listing.priceCents,
    status: listing.status,
    saleType,
    isLocked: !!listing.paywall,
    lockedKinds: [...new Set((listing.paywall?.media ?? []).map((m) => m.kind))],
    lockedPhotoCount: (listing.paywall?.media ?? []).filter((m) => m.kind === "image").length,
    lockedVideoSec: (() => {
      const vid = (listing.paywall?.media ?? []).find((m) => m.kind === "video");
      return vid ? Math.max(0, Math.round(Number(vid.durationSec ?? 0))) : null;
    })(),
    sellerUsername: seller?.handle ?? null,
    auction: auction
      ? {
          endsAt: auction.endsAt,
          bidCount: auction.bidCount,
          status: auction.status,
        }
      : null,
    imageUrl,
    sellerId: listing.sellerId,
    sellerName: seller ? publicSellerName(seller) : "Unknown seller",
    sellerIsPro: sellerPlan === "pro",
    sellerVerified: !!seller?.verified,
    sellerAvatarUrl,
    sellerCountry: seller?.sellerDetails?.country ?? null,
  };
}
