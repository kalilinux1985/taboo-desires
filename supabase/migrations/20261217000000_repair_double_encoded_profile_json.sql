-- Some profile JSON was stored as a JSON string holding the object (double-encoded).
-- The settings form then spread that string into character keys ("0", "1", ...), which
-- the backend rejects. Unwrap those values back into objects. Idempotent: rows that are
-- already objects are not touched.
update public.profiles
   set seller_details = (seller_details #>> '{}')::jsonb
 where jsonb_typeof(seller_details) = 'string';

update public.profiles
   set buyer_details = (buyer_details #>> '{}')::jsonb
 where jsonb_typeof(buyer_details) = 'string';

update public.profiles
   set settings = (settings #>> '{}')::jsonb
 where jsonb_typeof(settings) = 'string';
