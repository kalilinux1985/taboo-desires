// Currencies a seller can price a listing in. Prices are stored in USD cents;
// the seller's amount and the rate used are kept alongside.
export const CURRENCIES = ["USD", "GBP", "EUR", "CAD", "AUD"] as const;
export type Currency = (typeof CURRENCIES)[number];

/** USD per one unit of USD, scaled by 1e6 (integer storage) */
export const USD_RATE_MICROS = 1_000_000;

/** A rate older than this is refused, so a failed daily job can't price listings on stale data */
export const FX_MAX_AGE_MS = 4 * 24 * 3600_000;
