import { AppError } from "../core/errors.ts";
import { mutation, query, type QueryCtx } from "../core/functions.ts";
import type { Doc, Id } from "../core/schema.ts";
import { empty, raw, sql } from "../core/sql.ts";
import { paginationOptsValidator, v } from "../core/values.ts";
import {
  getCurrentMember,
  publicSellerName,
  requireMember,
  type Member,
} from "../lib/auth.ts";
import {
  getProfile as readProfile,
  handleTaken,
  insertProfile,
  updateProfile as writeProfile,
} from "../lib/profiles.ts";
import type { Profile } from "../core/schema.ts";
import { isAgeVerified } from "../domain/age.ts";
import { getPlan } from "../lib/subscription.ts";
import { getCapabilities } from "../lib/access.ts";
import { assertOwnFiles } from "../lib/files.ts";
import { toLikers } from "../lib/posts.ts";
import { BUYER_PHOTO_MAX, PROFILE_PHOTO_PREVIEW } from "../domain/accounts.ts";
import { getStats, summarize } from "../lib/sellerStats.ts";
import { invalidSellerDetail } from "../domain/sellerDetails.ts";
import {
  OFFERINGS,
  PAYMENT_METHODS,
  invalidSetting,
  withDefaults,
  type SellerSettings,
} from "../domain/sellerSettings.ts";
import { invalidBuyerDetail } from "../domain/buyerDetails.ts";
import { getActivity, getBadges } from "./activity.ts";

const opt = v.optional(v.string());
export const sellerDetailsValidator = v.object({
  country: opt,
  ageRange: opt,
  gender: opt,
  ethnicity: opt,
  bodySize: opt,
  shoeSize: opt,
  showFace: opt,
  occupation: opt,
  tattoos: opt,
  piercings: opt,
  hairColor: opt,
  eyeColor: opt,
  smokes: opt,
  drinks: opt,
  height: opt,
  relationshipStatus: opt,
  pregnant: opt,
});
export const buyerDetailsValidator = v.object({
  gender: opt,
  ageRange: opt,
  ethnicity: opt,
  bodySize: opt,
  country: opt,
  lookingFor: v.optional(v.array(v.string(), 20)),
});

/** Creates the user row for a newly signed-in identity (idempotent). */
export const updateCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new AppError({
        code: "UNAUTHENTICATED",
        message: "User not logged in",
      });
    }
    // Check first so repeat sign-ins don't write (and don't trigger live-update broadcasts)
    const existing = await getCurrentMember(ctx);
    if (existing) return existing._id;
    // Accounts created before the switch to Supabase Auth are taken over by the
    // first Supabase login whose verified email matches, so nothing is lost.
    if (identity.email && identity.emailVerified) {
      const legacy = await ctx.db.first(
        "users",
        sql`where lower(email) = lower(${identity.email})
              and token_identifier not like 'supabase|%'
            order by created_at`,
      );
      if (legacy) {
        await ctx.db.patch("users", legacy._id, {
          tokenIdentifier: identity.tokenIdentifier,
        });
        // Legacy accounts already have a profile and wallet from the migration
        return legacy._id;
      }
    }
    if (!identity.email) {
      throw new AppError({
        code: "BAD_REQUEST",
        message: "Your account needs an email address before it can be set up",
      });
    }
    // Sign-up choices from the form arrive on the identity, so the new rows are complete from the start
    const accountType = identity.accountType;
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      email: identity.email,
      role: accountType === "seller" ? "creator" : "buyer",
      isActive: true,
      isSuspended: false,
    });
    const base = handleFrom(identity.name ?? identity.email.split("@")[0] ?? "member");
    const handle = await freeHandle(ctx, base);
    await insertProfile(ctx, userId, {
      handle,
      displayName: identity.name?.trim() || handle,
      ...(accountType ? { accountType } : {}),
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

/** A username as stored: lower case, letters, digits, dots, dashes and underscores. */
function handleFrom(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40);
  return cleaned || "member";
}

/** The username if it's free, otherwise the same name with a few random digits. */
async function freeHandle(ctx: QueryCtx, base: string): Promise<string> {
  if (!(await handleTaken(ctx, base))) return base;
  for (let i = 0; i < 5; i++) {
    const candidate = `${base.slice(0, 30)}${Math.floor(1000 + Math.random() * 9000)}`;
    if (!(await handleTaken(ctx, candidate))) return candidate;
  }
  throw new AppError({ code: "CONFLICT", message: "That username is taken. Please choose another." });
}

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new AppError({
        code: "UNAUTHENTICATED",
        message: "Called getCurrentUser without authentication present",
      });
    }
    const me = await getCurrentMember(ctx);
    if (!me) return null;
    return {
      _id: me._id,
      email: me.user.email,
      role: me.user.role,
      accountType: me.profile.accountType ?? null,
      username: me.profile.handle,
      name: me.profile.displayName,
      verified: !!me.profile.verified,
      coinBalance: me.availableBalance,
    };
  },
});

/** Age, country and gender: every member must choose them (in Settings) after signing up. */
const REQUIRED_BASICS = ["ageRange", "country", "gender"] as const;

/** The required profile answers this member hasn't chosen yet (admins and members with no account type: none). */
function missingBasics(me: Member): string[] {
  const { profile, user } = me;
  if (user.role === "admin" || !profile.accountType) return [];
  const details = (profile.accountType === "seller" ? profile.sellerDetails : profile.buyerDetails) as Record<string, unknown> | undefined;
  return REQUIRED_BASICS.filter((k) => !details?.[k]);
}

function requireBasics(role: string, details: Record<string, unknown>) {
  if (role === "admin") return;
  const missing = REQUIRED_BASICS.filter((k) => !details[k]);
  if (missing.length)
    throw new AppError({ code: "BAD_REQUEST", message: "Choose your age, country and gender" });
}

export const menu = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentMember(ctx);
    if (!me) return null;
    return {
      _id: me._id,
      name: publicSellerName(me.profile),
      email: me.user.email,
      accountType: me.profile.accountType ?? null,
      isAdmin: me.user.role === "admin",
      isPro: (await getPlan(ctx, me._id)) === "pro",
      avatarUrl: me.profile.avatarStorageId
        ? await ctx.storage.getUrl(me.profile.avatarStorageId as Id<"_storage">)
        : null,
      /** Age, country or gender still to choose: the site sends them to Settings until done */
      missingBasics: missingBasics(me),
      coinBalance: me.availableBalance,
    };
  },
});

/** Account type, plan and what the signed-in user is allowed to do. */
export const myAccess = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentMember(ctx);
    if (!me) return null;
    const isPro = (await getPlan(ctx, me._id)) === "pro";
    return {
      accountType: me.profile.accountType ?? null,
      isPro,
      isAdmin: me.user.role === "admin",
      ageVerified: isAgeVerified(me.profile.verifiedAgeConfirmed),
      can: await getCapabilities(ctx, me),
    };
  },
});

/**
 * Picked once after sign-up. Sellers can't switch to buyer later, otherwise
 * they could skip the Pro requirement for messaging and posting.
 */
export const setAccountType = mutation({
  args: { accountType: v.union(v.literal("buyer"), v.literal("seller")) },
  handler: async (ctx, { accountType }) => {
    const me = await requireMember(ctx);
    if (me.profile.accountType === accountType) return null;
    if (me.profile.accountType === "seller" && me.user.role !== "admin") {
      throw new AppError({
        code: "FORBIDDEN",
        message: "Seller accounts can't switch back to buyer",
      });
    }
    await writeProfile(ctx, me._id, { accountType });
    return null;
  },
});

/** Whether a username is free (case-insensitive). Open to signed-out visitors, for the sign-up form. */
export const usernameAvailable = query({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return false;
    return !(await handleTaken(ctx, wanted));
  },
});

/**
 * Applies what the sign-up form asked for, once, on a new member's first sign-in:
 * account type, plus country, gender and age group on their profile.
 */
export const finishSignup = mutation({
  args: {
    accountType: v.union(v.literal("buyer"), v.literal("seller")),
    country: opt,
    gender: opt,
    ageRange: opt,
  },
  handler: async (ctx, { accountType, country, gender, ageRange }) => {
    const me = await requireMember(ctx);
    if (me.profile.accountType) return null; // already set up: never overwrite
    const details = { country, gender, ageRange };
    const problem =
      accountType === "buyer" ? invalidBuyerDetail(details) : invalidSellerDetail(details);
    if (problem) throw new AppError({ code: "BAD_REQUEST", message: problem });
    const clean = Object.fromEntries(Object.entries(details).filter(([, x]) => x));
    const { profile } = me;
    await writeProfile(ctx, me._id, {
      accountType,
      ...(country && !profile.location ? { location: country } : {}),
      ...(accountType === "buyer"
        ? { buyerDetails: { ...profile.buyerDetails, ...clean } }
        : { sellerDetails: { ...profile.sellerDetails, ...clean } }),
    });
    return null;
  },
});

type ProfilePhotoRow = { _id: Id<"profilePhotos">; storageId: Id<"_storage"> };

async function withPhotoUrls(ctx: QueryCtx, rows: ProfilePhotoRow[]) {
  const urls = await Promise.all(
    rows.map((r) => ctx.storage.getUrl(r.storageId)),
  );
  return rows.flatMap((r, i) => {
    const url = urls[i];
    return url ? [{ _id: r._id, url }] : [];
  });
}

/** The newest few profile photos, for the profile's Overview. */
async function listProfilePhotos(ctx: QueryCtx, userId: Id<"users">) {
  const rows = await ctx.db.select(
    "profilePhotos",
    sql`where user_id = ${userId}::uuid order by created_at desc, id desc limit ${PROFILE_PHOTO_PREVIEW}`,
  );
  return withPhotoUrls(ctx, rows);
}

/**
 * Everything a member has uploaded outside their listings, newest first, a page
 * at a time: profile photos and the photos on their activity posts. Listing and
 * Instant Content photos are left out. `photoId` is set on profile photos, the
 * only ones removed from here (post photos go when the post is deleted).
 */
/** Profile photos plus pictures from the member's posts (not in an album), newest first. */
function photosSource(userId: Id<"users">, albumId: Id<"photoAlbums"> | undefined, isAdmin: boolean) {
  return sql`
        select pp.id::text as source_id, pp.storage_id, pp.created_at, 0::int as ord, true as own,
               pp.description as caption,
               (select count(*) from public.photo_likes l where l.photo_id = pp.id)::int as likes,
               (select count(*) from public.photo_comments c where c.photo_id = pp.id)::int as comments
          from public.profile_photos pp
         where pp.user_id = ${userId}::uuid${albumId ? sql` and pp.album_id = ${albumId}::uuid` : empty}
        union all
        select p.id::text, t.img, p.created_at, t.ord::int, false,
               p.body, p.like_count, p.comment_count
          from public.posts p
         cross join lateral unnest(p.image_ids) with ordinality as t(img, ord)
         where p.author_id = ${userId}::uuid and p.kind <> 'listing'${albumId ? sql` and false` : empty}${isAdmin ? empty : sql` and not p.hidden`}`;
}

export const photosByUser = query({
  args: { userId: v.id("users"), albumId: v.optional(v.id("photoAlbums")), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { userId, albumId, paginationOpts }) => {
    const limit = Math.min(Math.max(1, Math.floor(paginationOpts.numItems)), 100);
    const cursor = paginationOpts.cursor;
    const offset = cursor?.startsWith("o:") ? Math.max(0, Number(cursor.slice(2)) || 0) : 0;
    const { page, more } = await loadPhotos(ctx, userId, albumId, offset, limit);
    return { page, isDone: !more, continueCursor: `o:${offset + page.length}` };
  },
});

/** One numbered page of a member's photos, with the total, for the Photos tab. */
export const photosPage = query({
  args: { userId: v.id("users"), albumId: v.optional(v.id("photoAlbums")), page: v.number() },
  handler: async (ctx, { userId, albumId, page }) => {
    const PAGE_SIZE = 12;
    const me = await getCurrentMember(ctx);
    const total = Number(
      (await ctx.db.scalar(sql`select count(*) from (${photosSource(userId, albumId, me?.user.role === "admin")}) photos`)) ?? 0,
    );
    const offset = Math.max(0, Math.floor(page)) * PAGE_SIZE;
    const { page: items } = await loadPhotos(ctx, userId, albumId, offset, PAGE_SIZE);
    return { total, pageSize: PAGE_SIZE, items };
  },
});

async function loadPhotos(
  ctx: QueryCtx,
  userId: Id<"users">,
  albumId: Id<"photoAlbums"> | undefined,
  offset: number,
  limit: number,
) {
    ctx.db.touch("profilePhotos", "posts", "photoLikes", "photoComments", "postLikes");
    const me = await getCurrentMember(ctx);
    const rows = await ctx.db.rows(sql`
      select * from (${photosSource(userId, albumId, me?.user.role === "admin")}) photos
      order by created_at desc, source_id desc, ord
      limit ${limit + 1} offset ${offset}`);
    const pageRows = rows.slice(0, limit);
    const urls = await Promise.all(pageRows.map((r) => ctx.storage.getUrl(String(r.storage_id) as Id<"_storage">)));

    // Who liked each photo (newest few) and whether the viewer did
    const ownIds = [...new Set(pageRows.filter((r) => r.own === true).map((r) => String(r.source_id)))];
    const postIds = [...new Set(pageRows.filter((r) => r.own !== true).map((r) => String(r.source_id)))];
    const likerIds = new Map<string, string[]>();
    const likedByMe = new Set<string>();
    const collect = async (table: "photo_likes" | "post_likes", col: "photo_id" | "post_id", ids: string[]) => {
      if (ids.length === 0) return;
      const found = await ctx.db.rows(sql`
        select ${raw(col)}::text as target, user_id::text as user_id from (
          select ${raw(col)}, user_id,
                 row_number() over (partition by ${raw(col)} order by created_at desc, id desc) as n
            from public.${raw(table)}
           where ${raw(col)} = any(${ids}::uuid[])
        ) ranked where n <= ${PHOTO_LIKERS_SHOWN}::int
        order by target, n`);
      for (const r of found)
        likerIds.set(String(r.target), [...(likerIds.get(String(r.target)) ?? []), String(r.user_id)]);
      if (me) {
        const mine = await ctx.db.rows(sql`
          select ${raw(col)}::text as target from public.${raw(table)}
           where user_id = ${me._id}::uuid and ${raw(col)} = any(${ids}::uuid[])`);
        for (const r of mine) likedByMe.add(String(r.target));
      }
    };
    await Promise.all([
      collect("photo_likes", "photo_id", ownIds),
      collect("post_likes", "post_id", postIds),
    ]);
    const allLikers = [...new Set([...likerIds.values()].flat())];
    const likerDocs = new Map(
      (await toLikers(ctx, allLikers)).map((l) => [String(l._id), l]),
    );

    const page = pageRows.flatMap((r, i) => {
      const url = urls[i];
      if (!url) return [];
      const own = r.own === true;
      const sourceId = String(r.source_id);
      return [
        {
          _id: `${own ? "profile" : "post"}:${sourceId}:${Number(r.ord)}`,
          url,
          photoId: own ? (sourceId as Id<"profilePhotos">) : null,
          postId: own ? null : (sourceId as Id<"posts">),
          caption: r.caption ? String(r.caption) : "",
          likeCount: Number(r.likes ?? 0),
          commentCount: Number(r.comments ?? 0),
          likedByMe: likedByMe.has(sourceId),
          likers: (likerIds.get(sourceId) ?? []).flatMap((id) => {
            const l = likerDocs.get(id);
            return l ? [l] : [];
          }),
        },
      ];
    });
    return { page, more: rows.length > limit };
}

const PHOTO_LIKERS_SHOWN = 6;

/** A private profile is visible only to its owner and admins. */
const isPrivateProfile = (profile: Profile) => profile.settings?.profilePrivate === "yes";
const canViewProfile = (profile: Profile, me: Member | null) =>
  !isPrivateProfile(profile) || me?._id === profile.userId || me?.user.role === "admin";

/** Whether the profile is private to the viewer, with just enough to show a "private" page. */
export const profileAccess = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const profile = await readProfile(ctx, userId);
    if (!profile) return null;
    const me = await getCurrentMember(ctx);
    if (canViewProfile(profile, me)) return { locked: false as const, name: null, avatarUrl: null };
    return {
      locked: true as const,
      name: publicSellerName(profile),
      avatarUrl: profile.avatarStorageId
        ? await ctx.storage.getUrl(profile.avatarStorageId as Id<"_storage">)
        : null,
    };
  },
});

/** Any member can make their own profile private or visible to everyone. */
export const setProfilePrivate = mutation({
  args: { isPrivate: v.boolean() },
  handler: async (ctx, { isPrivate }) => {
    const me = await requireMember(ctx);
    await writeProfile(ctx, me._id, {
      settings: { ...me.profile.settings, profilePrivate: isPrivate ? "yes" : "no" },
    });
    return null;
  },
});

/** Public shop profile, safe to show to anyone (no email). Null when missing or private to the viewer. */
export const getProfile = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const profile = await readProfile(ctx, userId);
    if (!profile) return null;
    const me = await getCurrentMember(ctx);
    if (!canViewProfile(profile, me)) return null;
    const isBuyer = profile.accountType === "buyer";
    const memberSinceMs = Date.parse(profile.createdAt);
    return {
      isPrivate: isPrivateProfile(profile),
      _id: profile.userId,
      name: publicSellerName(profile),
      username: profile.handle,
      bio: profile.bio ?? null,
      location: profile.location ?? null,
      memberSince: memberSinceMs,
      isMe: me?._id === profile.userId,
      isPro: (await getPlan(ctx, profile.userId)) === "pro",
      verified: !!profile.verified,
      accountType: profile.accountType ?? null,
      avatarUrl: profile.avatarStorageId
        ? await ctx.storage.getUrl(profile.avatarStorageId as Id<"_storage">)
        : null,
      photos: await listProfilePhotos(ctx, profile.userId),
      stats: summarize(await getStats(ctx, profile.userId)),
      sellerDetails: isBuyer ? {} : (profile.sellerDetails ?? {}),
      buyerDetails: isBuyer ? (profile.buyerDetails ?? {}) : {},
      // Shown in the profile's About section
      paymentMethods: isBuyer ? [] : (profile.settings?.paymentMethods ?? []),
      offerings: isBuyer ? [] : (profile.settings?.offerings ?? []),
      counts: await profileCounts(ctx, profile.userId),
      // Buyers aren't rated; their profile shows the reviews they've written
      reviewsWritten: isBuyer ? await reviewsWritten(ctx, profile.userId) : null,
      activity: await getActivity(ctx, profile.userId),
      badges: await getBadges(ctx, profile, memberSinceMs),
    };
  },
});

/** How many reviews a member has left, and the average stars they gave. */
async function reviewsWritten(ctx: QueryCtx, userId: Id<"users">) {
  ctx.db.touch("reviews");
  const [row] = await ctx.db.rows(sql`
    select count(*)::int as n, coalesce(avg(rating), 0)::float8 as average
    from public.reviews where reviewer_id = ${userId}::uuid`);
  const count = Number(row.n);
  return { count, average: count ? Math.round(Number(row.average) * 10) / 10 : 0 };
}

async function profileCounts(ctx: QueryCtx, userId: Id<"users">) {
  ctx.db.touch("listings", "follows", "profilePhotos", "posts");
  const [row] = await ctx.db.rows(sql`
    select
      (select count(*)::int from public.listings
        where seller_id = ${userId}::uuid and status = 'active' and paywall is null) as listings,
      (select count(*)::int from public.listings
        where seller_id = ${userId}::uuid and status = 'active' and paywall is not null) as instant,
      (select count(*)::int from public.follows where follower_id = ${userId}::uuid and status = 'accepted') as following,
      (select count(*)::int from public.profile_photos where user_id = ${userId}::uuid)
        + (select coalesce(sum(cardinality(image_ids)), 0)::int from public.posts
            where author_id = ${userId}::uuid and kind <> 'listing' and not hidden) as photos,
      (select count(*)::int from public.profile_photos where user_id = ${userId}::uuid) as profile_photos`);
  return {
    listings: Number(row.listings),
    instantContent: Number(row.instant),
    following: Number(row.following),
    /** Profile photos plus photos on activity posts (the Photos tab) */
    photos: Number(row.photos),
    /** Profile photos only (the buyer limit counts these) */
    profilePhotos: Number(row.profile_photos),
  };
}

/** Sellers only. Empty values clear the answer. */
export const updateSellerDetails = mutation({
  args: { details: sellerDetailsValidator },
  handler: async (ctx, { details }) => {
    const me = await requireMember(ctx);
    if (me.profile.accountType !== "seller" && me.user.role !== "admin") {
      throw new AppError({
        code: "FORBIDDEN",
        message: "Only sellers have these profile details",
      });
    }
    const problem = invalidSellerDetail(details);
    if (problem) throw new AppError({ code: "BAD_REQUEST", message: problem });
    requireBasics(me.user.role, details);
    await writeProfile(ctx, me._id, { sellerDetails: details });
    return null;
  },
});

const settingsValidator = v.object({
  profilePrivate: opt,
  siteVisibility: opt,
  emailNotifications: opt,
  marketingEmails: opt,
  webPush: opt,
  messagesFrom: opt,
  dmTipCoins: opt,
  socialFeature: opt,
  promoteProfile: opt,
  paymentMethods: v.optional(v.array(v.string(), PAYMENT_METHODS.length)),
  offerings: v.optional(v.array(v.string(), OFFERINGS.length)),
});

/** The signed-in seller's settings, defaults filled in. */
export const mySettings = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentMember(ctx);
    if (!me) return null;
    return {
      ...withDefaults(me.profile.settings),
      dmPrivacyRule: me.profile.dmPrivacyRule,
      ppmFeeTokens: me.profile.ppmFeeTokens,
    };
  },
});

/** Who may start a new conversation with this seller (spec dm_privacy_rule), and the pay-per-message fee. */
export const setDmPrivacyRule = mutation({
  args: {
    rule: v.union(v.literal("open"), v.literal("premium_buyers_only"), v.literal("pay_per_message")),
    ppmFeeTokens: v.optional(v.number()),
  },
  handler: async (ctx, { rule, ppmFeeTokens }) => {
    const me = await requireMember(ctx);
    if (ppmFeeTokens !== undefined && (!Number.isInteger(ppmFeeTokens) || ppmFeeTokens < 0 || ppmFeeTokens > 1000))
      throw new AppError({ code: "BAD_REQUEST", message: "The message fee must be a whole number of coins from 0 to 1000" });
    await writeProfile(ctx, me._id, {
      dmPrivacyRule: rule,
      ...(ppmFeeTokens !== undefined ? { ppmFeeTokens } : {}),
    });
    return null;
  },
});

/** Saves the given settings; anything not sent keeps its current value. */
export const updateSettings = mutation({
  args: { settings: settingsValidator },
  handler: async (ctx, { settings }) => {
    const me = await requireMember(ctx);
    if (me.profile.accountType !== "seller" && me.user.role !== "admin") {
      throw new AppError({ code: "FORBIDDEN", message: "These settings are for sellers" });
    }
    const problem = invalidSetting(settings);
    if (problem) throw new AppError({ code: "BAD_REQUEST", message: problem });
    const unique = (list?: string[]) => (list ? [...new Set(list)] : undefined);
    const next: SellerSettings = { ...me.profile.settings };
    for (const [key, value] of Object.entries(settings)) {
      if (value !== undefined) (next as Record<string, unknown>)[key] = value;
    }
    next.paymentMethods = unique(next.paymentMethods);
    next.offerings = unique(next.offerings);
    await writeProfile(ctx, me._id, { settings: next });
    return null;
  },
});

/** Buyers only. Empty values clear the answer. */
export const updateBuyerDetails = mutation({
  args: { details: buyerDetailsValidator },
  handler: async (ctx, { details }) => {
    const me = await requireMember(ctx);
    if (me.profile.accountType !== "buyer") {
      throw new AppError({
        code: "FORBIDDEN",
        message: "Only buyers have these profile details",
      });
    }
    const problem = invalidBuyerDetail(details);
    if (problem) throw new AppError({ code: "BAD_REQUEST", message: problem });
    requireBasics(me.user.role, details);
    await writeProfile(ctx, me._id, { buyerDetails: details });
    return null;
  },
});

export const updateProfile = mutation({
  args: {
    shopName: v.string(),
    bio: v.string(),
    location: v.string(),
    // undefined = keep current picture, null = remove it, id = replace it
    avatarStorageId: v.optional(v.union(v.storageId(), v.null())),
  },
  handler: async (ctx, args) => {
    const me = await requireMember(ctx);
    if (
      args.shopName.length > 40 ||
      args.bio.length > 300 ||
      args.location.length > 60
    ) {
      throw new AppError({
        code: "BAD_REQUEST",
        message: "Profile fields are too long",
      });
    }
    const currentAvatar = me.profile.avatarStorageId as Id<"_storage"> | undefined;
    const avatarChanged =
      args.avatarStorageId !== undefined &&
      args.avatarStorageId !== currentAvatar;
    if (avatarChanged && args.avatarStorageId)
      await assertOwnFiles(ctx, [args.avatarStorageId], me._id, "public");
    // Free up the old picture file when it's replaced or removed
    if (avatarChanged && currentAvatar) {
      ctx.storage.delete(currentAvatar);
    }
    // Blank fields are cleared (set to null), as before
    await writeProfile(ctx, me._id, {
      shopName: args.shopName.trim() || undefined,
      bio: args.bio.trim() || undefined,
      location: args.location.trim() || undefined,
      ...(avatarChanged
        ? { avatarStorageId: args.avatarStorageId ?? undefined }
        : {}),
    });
    return null;
  },
});

export const addProfilePhoto = mutation({
  args: {
    storageId: v.storageId(),
    description: v.optional(v.string()),
    albumId: v.optional(v.id("photoAlbums")),
  },
  handler: async (ctx, { storageId, description, albumId }) => {
    const me = await requireMember(ctx);
    await assertOwnFiles(ctx, [storageId], me._id, "public");
    const caption = description?.trim() ?? "";
    if (caption.length > 300) {
      ctx.storage.delete(storageId);
      throw new AppError({ code: "BAD_REQUEST", message: "Descriptions are up to 300 characters" });
    }
    if (albumId) {
      const album = await ctx.db.get("photoAlbums", albumId);
      if (!album || album.userId !== me._id) {
        ctx.storage.delete(storageId);
        throw new AppError({ code: "NOT_FOUND", message: "Album not found" });
      }
    }
    // Sellers (and admins) can add as many as they like; buyers keep a small limit
    if (me.profile.accountType !== "seller" && me.user.role !== "admin") {
      const count = Number(
        await ctx.db.scalar(
          sql`select count(*)::int from public.profile_photos where user_id = ${me._id}::uuid`,
        ),
      );
      if (count >= BUYER_PHOTO_MAX) {
        ctx.storage.delete(storageId);
        throw new AppError({
          code: "FORBIDDEN",
          message: `Buyers can have up to ${BUYER_PHOTO_MAX} profile photos`,
        });
      }
    }
    return await ctx.db.insert("profilePhotos", {
      userId: me._id,
      storageId,
      ...(caption ? { description: caption } : {}),
      ...(albumId ? { albumId } : {}),
    });
  },
});

export const removeProfilePhoto = mutation({
  args: { photoId: v.id("profilePhotos") },
  handler: async (ctx, { photoId }) => {
    const me = await requireMember(ctx);
    const photo = await ctx.db.get("profilePhotos", photoId);
    if (!photo) return null;
    if (photo.userId !== me._id)
      throw new AppError({ code: "FORBIDDEN", message: "Not your photo" });
    ctx.storage.delete(photo.storageId);
    await ctx.db.delete("profilePhotos", photoId);
    return null;
  },
});

/** Sellers whose shop name (or name) matches, for the search box. Buyers stay anonymous. */
export const search = query({
  args: { search: v.string() },
  handler: async (ctx, { search: text }) => {
    const term = text.trim().slice(0, 60);
    if (term.length < 2) return [];
    // Match anywhere in the name; % and _ typed by the user are literal
    const pattern = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await ctx.db.rows(sql`
      select user_id as id, coalesce(nullif(shop_name, ''), display_name) as display_name,
             avatar_storage_id, verified
        from public.profiles
       where account_type = 'seller'
         and coalesce(nullif(shop_name, ''), display_name) ilike ${pattern}
       order by verified desc, created_at desc
       limit 8`);
    return await Promise.all(
      rows.map(async (r) => ({
        _id: r.id as Id<"users">,
        name: r.display_name as string,
        verified: !!r.verified,
        avatarUrl: r.avatar_storage_id
          ? await ctx.storage.getUrl(r.avatar_storage_id as Id<"_storage">)
          : null,
      })),
    );
  },
});

/**
 * Member directory for the Find Sellers / Find Buyers pages: newest members of
 * one account type, optionally filtered by name. Hides the signed-in member and
 * anyone blocked either way.
 */
export const findMembers = query({
  args: { accountType: v.union(v.literal("seller"), v.literal("buyer")), search: opt },
  handler: async (ctx, { accountType, search: text }) => {
    const me = await getCurrentMember(ctx);
    const term = (text ?? "").trim().slice(0, 60);
    const pattern = term ? `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const rows = await ctx.db.rows(sql`
      select p.user_id as id, coalesce(nullif(p.shop_name, ''), p.display_name) as display_name,
             p.avatar_storage_id, p.verified
        from public.profiles p
       where p.account_type = ${accountType}
         and coalesce(nullif(p.shop_name, ''), p.display_name) is not null
         ${pattern ? sql`and coalesce(nullif(p.shop_name, ''), p.display_name) ilike ${pattern}` : empty}
         ${
           me
             ? sql`and p.user_id <> ${me._id}::uuid
                   and not exists (
                     select 1 from public.blocks b
                      where (b.blocker_id = ${me._id}::uuid and b.blocked_id = p.user_id)
                         or (b.blocker_id = p.user_id and b.blocked_id = ${me._id}::uuid))`
             : empty
         }
       order by p.verified desc, p.created_at desc
       limit 48`);
    return await Promise.all(
      rows.map(async (r) => ({
        _id: r.id as Id<"users">,
        name: r.display_name as string,
        verified: !!r.verified,
        avatarUrl: r.avatar_storage_id
          ? await ctx.storage.getUrl(r.avatar_storage_id as Id<"_storage">)
          : null,
      })),
    );
  },
});

/** The member with this username (the profile address /username), or null. */
export const idByUsername = query({
  args: { username: v.string() },
  handler: async (ctx, { username }) => {
    const rows = await ctx.db.rows(
      sql`select user_id from public.profiles where handle = ${username.toLowerCase().slice(0, 60)}::citext limit 1`,
    );
    return rows[0] ? (rows[0].user_id as Id<"users">) : null;
  },
});

/**
 * The home page's avatar grid: this month's top sellers who chose to have
 * their profile promoted, have a picture and a public profile. Ranked by
 * sales this calendar month (UTC), then all-time sales, rating and followers.
 */
export const topSellers = query({
  args: {},
  handler: async (ctx) => {
    ctx.db.touch("orders", "unlocks");
    // Sales this month (orders not refunded, plus granted Instant Content), then all-time sales and reply score
    const rows = await ctx.db.rows(sql`
      with month_sales as (
        select seller_id, count(*) as n from (
          select seller_id from public.orders
           where status <> 'refunded' and created_at >= date_trunc('month', now())
          union all
          select seller_id from public.unlocks
           where status = 'granted' and granted_at >= date_trunc('month', now())
        ) x group by seller_id
      )
      select p.user_id as id, p.handle as username, p.avatar_storage_id
        from public.profiles p
        left join month_sales m on m.seller_id = p.user_id
       where coalesce(p.account_type, 'seller') = 'seller'
         and p.handle is not null
         and p.avatar_storage_id is not null
         and p.settings->>'promoteProfile' = 'yes'
         and coalesce(p.settings->>'profilePrivate', 'no') <> 'yes'
       order by coalesce(m.n, 0) desc,
                p.total_sales_count desc,
                p.reply_score desc,
                p.created_at
       limit 9`);
    const out = await Promise.all(
      rows.map(async (r) => ({
        _id: r.id as Id<"users">,
        username: r.username as string,
        avatarUrl: await ctx.storage.getUrl(r.avatar_storage_id as Id<"_storage">),
      })),
    );
    return out.filter((r) => r.avatarUrl);
  },
});

/** My privacy switch for read receipts and typing indicators in messages (default on). */
export const readReceipts = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentMember(ctx);
    return me ? me.profile.readReceipts !== false : null;
  },
});

/** Turn read receipts and typing indicators on or off. Works both ways: off means I don't see other people's either. */
export const setReadReceipts = mutation({
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => {
    const me = await requireMember(ctx);
    if ((me.profile.readReceipts !== false) !== on) await writeProfile(ctx, me._id, { readReceipts: on });
    return null;
  },
});
