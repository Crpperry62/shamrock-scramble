-- Rooms hold every player's private token and the answers, so browsers get no access at all.
-- Only the "play" Edge Function reads or writes these tables.
create table public.crosspatch_rooms (
  code       text primary key,
  version    integer not null default 1,
  state      jsonb not null,
  updated_at timestamptz not null default now()
);
create index crosspatch_rooms_updated_at on public.crosspatch_rooms (updated_at);

create table public.crosspatch_seen (
  room    text not null references public.crosspatch_rooms (code) on delete cascade,
  player  text not null,
  seen_at timestamptz not null default now(),
  primary key (room, player)
);

alter table public.crosspatch_rooms enable row level security;
alter table public.crosspatch_seen  enable row level security;
revoke all on public.crosspatch_rooms, public.crosspatch_seen from anon, authenticated;
grant select, insert, update, delete on public.crosspatch_rooms, public.crosspatch_seen to service_role;
