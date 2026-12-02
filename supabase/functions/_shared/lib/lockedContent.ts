import { AppError } from "../core/errors.ts";
import type { QueryCtx } from "../core/functions.ts";
import type { Doc, Id, LockedMedia } from "../core/schema.ts";
import { sql } from "../core/sql.ts";
import { LOCKED_MEDIA_MAX } from "../domain/plans.ts";
import { assertOwnFiles } from "./files.ts";

export type { LockedMedia };

export async function getUnlock(
  ctx: QueryCtx,
  listingId: Id<"listings">,
  buyerId: Id<"users">,
) {
  return await ctx.db.first(
    "unlocks",
    sql`where listing_id = ${listingId}::uuid and buyer_id = ${buyerId}::uuid`,
  );
}

/** How long a buyer can view Instant Content after the seller grants access. */
export const UNLOCK_HOURS = 24;

/** When a granted unlock stops working (ms since epoch), or null if it isn't granted. */
export function unlockExpiry(unlock: Doc<"unlocks"> | null): number | null {
  if (unlock?.status !== "granted" || !unlock.grantedAt) return null;
  return new Date(unlock.grantedAt).getTime() + UNLOCK_HOURS * 3_600_000;
}

/**
 * The watermark fields for a grant. Photos are stamped only when the seller had
 * "Watermark photos I sell" on at grant time. Copies made for an earlier grant
 * are kept (same buyer, same photos), and failed attempts are dropped so they retry.
 */
export function grantWatermark(seller: Doc<"users"> | null, previous: Doc<"unlocks"> | null) {
  const watermarked = seller?.settings?.watermarkPhotos === "yes";
  const kept = Object.fromEntries(
    Object.entries(previous?.watermarkCopies ?? {}).filter(([, c]) => c.copy),
  );
  return { watermarked, watermarkCopies: watermarked ? kept : {} };
}

/** Only the seller and buyers with a granted, unexpired unlock may see the original files. */
export async function canViewLocked(
  ctx: QueryCtx,
  listing: Doc<"listings">,
  user: Doc<"users"> | null,
): Promise<boolean> {
  if (!listing.paywall || !user) return false;
  if (listing.sellerId === user._id) return true;
  const expiry = unlockExpiry(await getUnlock(ctx, listing._id, user._id));
  return expiry !== null && expiry > ctx.now();
}

/**
 * Instant Content is either up to LOCKED_MEDIA_MAX photos or a single video.
 * The listing shows one public, unblurred cover (the first photo, or the video's
 * thumbnail); the originals must be private uploads, and the file type must
 * match what the client claims (checked against the type recorded at upload).
 */
export async function validateLockedMedia(
  ctx: QueryCtx,
  sellerId: Id<"users">,
  media: LockedMedia[],
  coverCount: number,
  alreadyAttached: readonly string[] = [],
) {
  const bad = (message: string) =>
    new AppError({ code: "BAD_REQUEST", message });
  if (media.length < 1) throw bad("Add at least one photo or a video");
  const videos = media.filter((m) => m.kind === "video").length;
  if (videos > 1) throw bad("Add only one video");
  if (videos === 1 && media.length > 1)
    throw bad("A video listing holds just the video and its thumbnail");
  if (media.length > LOCKED_MEDIA_MAX)
    throw bad(`Instant Content can hold up to ${LOCKED_MEDIA_MAX} photos`);
  if (coverCount !== 1) throw bad("Add a cover photo");
  await assertOwnFiles(
    ctx,
    media.map((m) => m.storageId),
    sellerId,
    "private",
    alreadyAttached,
  );
  const types = await Promise.all(
    media.map((m) => ctx.storage.getContentType(m.storageId)),
  );
  types.forEach((type, i) => {
    if (type === undefined)
      throw bad("A file is missing. Please upload it again");
    // The type can be absent, so only reject a clear mismatch
    if (type && !type.startsWith(`${media[i].kind}/`))
      throw bad("Unsupported file type");
  });
}
