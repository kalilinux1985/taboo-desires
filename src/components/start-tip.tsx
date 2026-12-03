"use client";

import { useQuery } from "@/lib/backend/react.tsx";
import { api } from "@/lib/backend/api.ts";
import type { Id } from "@/lib/backend/types.ts";

/** Coins the buyer must tip to start a new conversation with this seller (0 once they're already talking). */
export function useStartTip(
  target: { sellerId: Id<"users"> } | { listingId: Id<"listings"> },
  enabled: boolean,
): number {
  const data = useQuery(api.messages.tipRequirement, enabled ? target : "skip");
  return data?.coins ?? 0;
}

/** Tells the buyer about the tip before they send. */
export function StartTipNotice({ coins }: { coins: number }) {
  if (!coins) return null;
  return (
    <p className="rounded-[5px] border border-violet-600/60 bg-[#202227] p-3 text-sm text-white">
      This seller asks for a {coins}-coin tip to start a conversation. The coins are charged when you send, and the seller keeps them.
    </p>
  );
}
