"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, ImageIcon, ShieldCheck, Star, UserRound } from "lucide-react";
import { useQuery } from "@/lib/backend/react.tsx";
import { api } from "@/lib/backend/api.ts";
import type { Id } from "@/lib/backend/types.ts";
import { cn } from "@/lib/utils.ts";
import { Button } from "@/components/ui/button.tsx";
import { Card } from "@/components/ui/card.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import FavoriteButton from "@/components/favorite-button.tsx";
import type { ListingCardData } from "@/components/listing-card.tsx";
import { CATEGORIES, listingPriceDetail, type Category } from "@/lib/listings.ts";
import { SANS, SERIF } from "../_lib/profile-design.tsx";

/** Compact header of the Shop tab: small picture, name, rating and ID Verified. */
export function ShopHeader({
  name,
  avatarUrl,
  rating,
  reviewCount,
  verified,
  onReviews,
}: {
  name: string;
  avatarUrl: string | null;
  rating: number | null;
  reviewCount: number;
  verified: boolean;
  onReviews: () => void;
}) {
  return (
    <div className="flex items-center gap-[23px]">
      <div className="flex size-[115px] shrink-0 items-center justify-center overflow-hidden rounded-[2px] bg-[#0F0F10]">
        {avatarUrl ? (
          <img src={avatarUrl} alt={name} className="size-full object-cover" />
        ) : (
          <UserRound className="size-[92px] text-white/40" strokeWidth={1.25} />
        )}
      </div>
      <div className="min-w-0">
        <h1 className={cn(SERIF, "truncate text-[22px] leading-tight text-white")}>{name}</h1>
        <p className={cn(SERIF, "mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-white")}>
          <Button variant="plain" size="none" type="button" onClick={onReviews} className="flex cursor-pointer items-center gap-1.5 hover:underline">
            <Star className="size-3.5 text-[#7C3AED]" strokeWidth={1.75} />
            {(rating ?? 0).toFixed(1)} ({reviewCount})
          </Button>
          {verified && (
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="size-3.5 text-[#7C3AED]" strokeWidth={1.75} /> ID Verified
            </span>
          )}
        </p>
      </div>
    </div>
  );
}

/** One shop listing: picture, the seller's avatar over its bottom-left, name, title, description, price, bookmark. */
function ShopCard({ listing }: { listing: ListingCardData }) {
  return (
    <Card className="relative min-w-0 gap-0 overflow-hidden bg-[#0F0F10] py-0 shadow-[0_4px_10px_rgba(0,0,0,0.3)]">
      <Link href={`/listing/${listing._id}`} className="group flex flex-1 cursor-pointer flex-col">
        <div className="relative aspect-[3/2]">
          <div className="absolute inset-0 overflow-hidden bg-[#0F0F10]">
            {listing.imageUrl ? (
              <img src={listing.imageUrl} alt={listing.title} loading="lazy" className="size-full object-cover" />
            ) : (
              <div className="flex size-full items-center justify-center">
                <ImageIcon className="size-[55%] text-white/40" strokeWidth={1.1} />
              </div>
            )}
          </div>
        </div>
        {/* Sits over the bottom-left of the picture and hangs below it */}
        <span className="relative z-10 ml-[22px] -mt-[41px] flex size-[54px] self-start items-center justify-center overflow-hidden rounded-[2px] bg-[#0F0F10]">
          {listing.sellerAvatarUrl ? (
            <img src={listing.sellerAvatarUrl} alt="" className="size-full object-cover" />
          ) : (
            <UserRound className="size-10 text-white/40" strokeWidth={1.5} />
          )}
        </span>
        <div className="flex min-h-[150px] flex-1 flex-col px-[22px] pb-5 pt-3">
          <span className={cn(SERIF, "truncate text-[14px] uppercase tracking-[0.02em] text-[#7C3AED]")}>
            {listing.sellerName}
          </span>
          <h3 className={cn(SERIF, "mt-2.5 truncate text-[16px] text-white group-hover:underline")}>{listing.title}</h3>
          <p className={cn(SERIF, "mt-2 line-clamp-2 text-[12px] leading-[17px] text-white")}>{listing.description}</p>
          <span className={cn(SERIF, "mt-auto pt-4 text-[17px] text-[#7C3AED] tabular-nums")}>
            {listingPriceDetail(listing)}
          </span>
        </div>
      </Link>
      <FavoriteButton
        listingId={listing._id}
        sellerId={listing.sellerId}
        variant="bookmark"
        className="absolute bottom-[20px] right-[22px] text-[#7C3AED] [&_svg]:size-[17px]"
      />
    </Card>
  );
}

/** The Shop tab body: title, sort filter, "Showing x-y of n", the 3-column grid and Previous / Next. */
export function ShopTab({ sellerId, total: allCount, isMe }: { sellerId: Id<"users">; total: number; isMe: boolean }) {
  const [category, setCategory] = useState<Category | "all">("all");
  const [page, setPage] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const data = useQuery(api.listings.shopPage, {
    sellerId,
    page,
    category: category === "all" ? undefined : category,
  });
  useEffect(() => setPage(0), [category]);

  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? 20;
  const from = total === 0 ? 0 : page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const go = (next: number) => {
    setPage(next);
    top.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div ref={top} className="flex flex-col gap-[22px]">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 className={cn(SANS, "flex flex-wrap items-baseline gap-x-2.5 leading-tight")}>
            <span className="text-[22px] text-white">Shop</span>
            <span className="text-[20px] tracking-[0.02em] text-[#7C3AED]">
              {allCount} {allCount === 1 ? "Listing" : "Listings"}
            </span>
          </h2>
          <span className="h-0.5 w-[60px] bg-[#7C3AED]" />
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-[445px]">
          <Label htmlFor="shop-sort" className={cn(SANS, "text-[16px] uppercase tracking-[0.02em] text-white")}>
            Sort by:
          </Label>
          <Select value={category} onValueChange={(v) => setCategory(v as Category | "all")}>
            <SelectTrigger
              id="shop-sort"
              aria-label="Filter by category"
              className={cn(SERIF, "h-[38px] w-full cursor-pointer rounded-[2px] border-2 border-[#7C3AED] bg-[#0F0F10] px-3 text-[15px] text-white")}
            >
              <SelectValue placeholder="Filter By Category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {CATEGORIES.map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <p className={cn(SERIF, "text-[15px] text-white")}>
        {data === undefined
          ? "Loading listings…"
          : total === 0
            ? "No listings to show."
            : `Showing ${from}-${to} of ${total} Listings.`}
      </p>

      {data === undefined ? (
        <div className="grid gap-[13px] sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-[370px] w-full rounded-[2px]" />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className={cn(SERIF, "flex flex-col items-center gap-3 py-16 text-center text-white")}>
          <p>{category === "all" ? "Nothing for sale" : "No listings in this category."}</p>
          {isMe && category === "all" && (
            <Button asChild size="sm" className="cursor-pointer">
              <Link href="/sell">List an item</Link>
            </Button>
          )}
        </div>
      ) : (
        <div className="grid gap-[13px] sm:grid-cols-2 lg:grid-cols-3">
          {data.items.map((l) => (
            <ShopCard key={l._id} listing={l} />
          ))}
        </div>
      )}

      <div className="mt-[27px] grid grid-cols-2 overflow-hidden rounded-[2px] border-2 border-[#7C3AED]">
        <Button
          type="button"
          variant="ghost"
          disabled={page === 0}
          onClick={() => go(Math.max(0, page - 1))}
          className={cn(SANS, "h-[58px] cursor-pointer gap-3 rounded-none border-r-2 border-[#7C3AED] text-[19px] uppercase tracking-[0.02em] text-white hover:bg-[#7C3AED]/20")}
        >
          <ChevronLeft className="size-5 text-[#7C3AED]" /> Previous
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={(page + 1) * pageSize >= total}
          onClick={() => go(page + 1)}
          className={cn(SANS, "h-[58px] cursor-pointer gap-3 rounded-none text-[19px] uppercase tracking-[0.02em] text-white hover:bg-[#7C3AED]/20")}
        >
          Next <ChevronRight className="size-5 text-[#7C3AED]" />
        </Button>
      </div>
    </div>
  );
}
