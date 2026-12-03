// Stamps the buyer's username, small and faint in the bottom-left corner, onto the photos of an
// Instant Content unlock. Only sellers who turned on "Watermark photos I sell"
// get stamped copies: the unlock is flagged at grant time (unlocks.watermarked)
// and each photo's copy is recorded in unlocks.watermark_copies. The buyer only
// ever sees the copy, so a leaked photo can be traced back to the buyer.
//
// Called three ways, all safe to repeat:
//   - by the buyer's browser right after an unlock: { "listingId": "..." }
//   - by an every-minute sweep (pg_cron) of all granted unlocks: {}
//
// Videos are not stamped. Re-encoding them needs a video tool this function doesn't have.
//
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_DB_URL are provided by Supabase.

import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import postgres from "npm:postgres@3.4.5";
import { stamp, MAX_PIXELS } from "./stamp.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, idle_timeout: 20, connect_timeout: 10 });

/** Photos stamped per call, so one run stays inside the function's time limit */
const PER_RUN = 25;
/** Locked originals and their copies both live in the private bucket */
const PRIVATE = "private-media";

type Copy = { copy?: string; failed?: boolean };
type Candidate = {
  id: string;
  username: string;
  media: { storageId: string; kind: string }[];
  copies: Record<string, Copy>;
};

/** Stamps one locked photo and records its copy on the unlock. Returns false if it couldn't. */
async function stampOne(c: Candidate, storageId: string): Promise<boolean> {
  const slash = storageId.indexOf("/");
  const bucket = storageId.slice(0, slash);
  const name = storageId.slice(slash + 1);
  try {
    const { data, error } = await admin.storage.from(bucket).download(name);
    if (error || !data) throw error ?? new Error("original missing");
    const stamped = await stamp(new Uint8Array(await data.arrayBuffer()), c.username);

    const copyName = `watermarks/${c.id}/${crypto.randomUUID()}.jpg`;
    const { error: upErr } = await admin.storage.from(PRIVATE).upload(copyName, stamped, {
      contentType: "image/jpeg",
      upsert: false,
    });
    if (upErr) throw upErr;
    const copy = `${PRIVATE}/${copyName}`;

    // Only the first writer wins if two runs stamp the same photo at once
    const saved = await db`
      update public.unlocks
         set watermark_copies = watermark_copies || jsonb_build_object(${storageId}::text, ${JSON.stringify({ copy })}::jsonb)
       where id = ${c.id}::uuid and not (watermark_copies ? ${storageId}::text)`;
    if (saved.count === 0) await admin.storage.from(PRIVATE).remove([copyName]);
    return true;
  } catch (e) {
    console.error("watermark failed", c.id, storageId, e);
    await db`
      update public.unlocks
         set watermark_copies = watermark_copies || jsonb_build_object(${storageId}::text, ${JSON.stringify({ failed: true })}::jsonb)
       where id = ${c.id}::uuid and not (watermark_copies ? ${storageId}::text)`;
    return false;
  }
}

async function run(listingId: string | null) {
  const rows = (await db`
    select u.id, coalesce(b.username, 'member') as username, l.paywall -> 'media' as media, u.watermark_copies as copies
      from public.unlocks u
      join public.listings l on l.id = u.listing_id
      join public.users b on b.id = u.buyer_id
     where u.watermarked and u.status = 'granted'
       and u.granted_at > now() - interval '24 hours'
       and l.paywall is not null
       and (${listingId}::uuid is null or u.listing_id = ${listingId}::uuid)
       and exists (
         select 1 from jsonb_array_elements(l.paywall -> 'media') m
          where m ->> 'kind' = 'image' and not (u.watermark_copies ? (m ->> 'storageId')))
     order by u.granted_at
     limit 10`) as unknown as Candidate[];

  let stamped = 0;
  let failed = 0;
  for (const row of rows) {
    const media = row.media ?? [];
    const copies = row.copies ?? {};
    for (const m of media) {
      if (stamped + failed >= PER_RUN) return { stamped, failed };
      if (m.kind !== "image" || !m.storageId.startsWith(`${PRIVATE}/`)) continue;
      if (m.storageId in copies) continue;
      if (await stampOne({ ...row, copies }, m.storageId)) stamped++;
      else failed++;
    }
  }
  return { stamped, failed };
}

// The browser calls this right after an unlock. Any site may ask: the function only ever stamps granted photos.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return new Response(null, { status: 405, headers: CORS });
  let body: { listingId?: string } = {};
  try {
    const text = await req.text();
    if (text) body = JSON.parse(text);
  } catch {
    return new Response("bad json", { status: 400, headers: CORS });
  }
  const listingId = body.listingId ?? null;
  if (listingId !== null && !/^[0-9a-f-]{36}$/i.test(listingId)) return new Response("bad listing", { status: 400, headers: CORS });
  try {
    return Response.json(await run(listingId), { headers: CORS });
  } catch (e) {
    console.error("watermark run failed", e);
    return Response.json({ error: "run failed" }, { status: 500, headers: CORS });
  }
});
