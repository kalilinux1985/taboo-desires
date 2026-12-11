alter type public.order_status add value if not exists 'awaiting_address';
alter type public.order_status add value if not exists 'ready_to_ship';
alter type public.order_status add value if not exists 'label_created';
alter type public.order_status add value if not exists 'cancelled';
