import { AppError } from "../core/errors.ts";
import type { QueryCtx } from "../core/functions.ts";
import { sql } from "../core/sql.ts";
import { FX_MAX_AGE_MS, USD_RATE_MICROS, type Currency } from "../domain/currency.ts";

/** What a listing stores about its price: USD for everything downstream, plus what the seller typed */
export type StoredPrice = {
  priceCents: number;
  currency: Currency;
  localCents: number;
  rateMicros: number;
};

/** Prices a seller's amount in USD at today's stored rate. Refuses a missing or stale rate. */
export async function quotePrice(
  ctx: QueryCtx,
  currency: Currency,
  localCents: number,
): Promise<StoredPrice> {
  if (currency === "USD")
    return { priceCents: localCents, currency, localCents, rateMicros: USD_RATE_MICROS };
  const row = await ctx.db.first("fxRates", sql`where currency = ${currency}`);
  if (!row || ctx.now() - Date.parse(row.fetchedAt) > FX_MAX_AGE_MS)
    throw new AppError({
      code: "CONFLICT",
      message: `Exchange rates for ${currency} aren't available right now. Try again shortly or price in USD.`,
    });
  return {
    priceCents: Math.round((localCents * row.usdPerUnitMicros) / USD_RATE_MICROS),
    currency,
    localCents,
    rateMicros: row.usdPerUnitMicros,
  };
}
