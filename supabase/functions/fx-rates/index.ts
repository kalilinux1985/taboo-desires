// Refreshes the daily exchange rates for listing prices. A schedule calls it once a day.
//
//   POST /functions/v1/fx-rates
//
// Rates come from the European Central Bank via Frankfurter (no key needed), stored as
// USD per one unit of each currency in fx_rates. Listings lock the rate they were saved with.
// SUPABASE_DB_URL is provided by Supabase. The gateway JWT check stays on: the schedule
// sends the public anon key.

import postgres from "npm:postgres@3.4.5";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  prepare: false,
  max: 1,
  idle_timeout: 20,
  connect_timeout: 10,
});

const CURRENCIES = ["GBP", "EUR", "CAD", "AUD"] as const;
const SOURCE = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=" + CURRENCIES.join(",");

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  try {
    const res = await fetch(SOURCE, { headers: { Accept: "application/json" } });
    if (!res.ok) return json({ error: "rate source unavailable", status: res.status }, 502);
    const body = (await res.json()) as { rates?: Record<string, number> };

    // rates[X] = units of X per 1 USD, so USD per unit of X is 1 / rate
    const usdPerUnit: Record<string, number> = {};
    for (const c of CURRENCIES) {
      const perUsd = body.rates?.[c];
      if (!perUsd || !Number.isFinite(perUsd) || perUsd <= 0)
        return json({ error: `missing rate for ${c}` }, 502);
      usdPerUnit[c] = perUsd;
    }

    for (const c of CURRENCIES) {
      const micros = Math.round(1_000_000 / usdPerUnit[c]);
      await db`
        insert into public.fx_rates (currency, usd_per_unit_micros, fetched_at)
        values (${c}, ${micros}, now())
        on conflict (currency) do update
          set usd_per_unit_micros = excluded.usd_per_unit_micros, fetched_at = excluded.fetched_at`;
    }
    return json({ ok: true, updated: CURRENCIES.length });
  } catch (err) {
    console.error("fx-rates failed", err);
    return json({ error: "update failed" }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
