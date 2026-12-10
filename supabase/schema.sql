-- MTG Deck Doctor — Supabase schema
-- Run this in the Supabase SQL Editor (Dashboard → SQL → New query).
-- Enable Email auth: Authentication → Providers → Email.
-- Set Site URL to your app (localhost or Netlify) under Authentication → URL configuration.

create extension if not exists "pgcrypto";

-- Shared Scryfall card cache (readable/writable by any signed-in user).
create table if not exists public.cards (
  oracle_id text primary key,
  scryfall_id text not null,
  name text not null,
  mana_cost text,
  mana_value double precision not null default 0,
  type_line text not null default '',
  oracle_text text not null default '',
  colors text[] not null default '{}',
  color_identity text[] not null default '{}',
  keywords text[] not null default '{}',
  produced_mana text[] not null default '{}',
  power text,
  toughness text,
  image_uri text,
  set_code text not null default '',
  rarity text not null default '',
  price_usd text,
  price_eur text,
  price_eur_foil text,
  legalities jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.decks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  format text not null default 'commander',
  commander_oracle_ids text[] not null default '{}',
  description text,
  ready boolean not null default false,
  times_brought integer not null default 0 check (times_brought >= 0),
  times_played integer not null default 0 check (times_played >= 0),
  analysis_snapshot jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Existing projects created before analysis caching / play tracking:
alter table public.decks add column if not exists analysis_snapshot jsonb;
alter table public.decks add column if not exists ready boolean not null default false;
alter table public.decks add column if not exists times_brought integer not null default 0;
alter table public.decks add column if not exists times_played integer not null default 0;
-- Price tracking (same as supabase/add-price-tracking.sql):
alter table public.cards add column if not exists price_eur_foil text;
-- Builder popularity (same as supabase/add-card-ranks.sql):
alter table public.cards add column if not exists edhrec_rank integer;
alter table public.cards add column if not exists game_changer boolean;

create index if not exists decks_user_id_idx on public.decks (user_id);

create table if not exists public.deck_cards (
  deck_id uuid not null references public.decks (id) on delete cascade,
  oracle_id text not null,
  quantity integer not null check (quantity > 0),
  primary key (deck_id, oracle_id)
);

create index if not exists deck_cards_oracle_id_idx on public.deck_cards (oracle_id);

create table if not exists public.inventory_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  oracle_id text not null,
  quantity integer not null check (quantity > 0),
  foil_quantity integer not null default 0 check (foil_quantity >= 0),
  purchase_eur numeric(12, 2) check (purchase_eur is null or purchase_eur >= 0),
  primary key (user_id, oracle_id)
);

alter table public.inventory_items
  add column if not exists foil_quantity integer not null default 0 check (foil_quantity >= 0);
alter table public.inventory_items
  add column if not exists purchase_eur numeric(12, 2) check (purchase_eur is null or purchase_eur >= 0);

create table if not exists public.card_allocations (
  user_id uuid not null references auth.users (id) on delete cascade,
  deck_id uuid not null references public.decks (id) on delete cascade,
  oracle_id text not null,
  quantity integer not null check (quantity > 0),
  primary key (user_id, deck_id, oracle_id)
);

-- Deck folders + Archidekt links (same as supabase/add-folders-archidekt.sql):
create table if not exists public.deck_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists deck_folders_user_id_idx on public.deck_folders (user_id);

alter table public.decks
  add column if not exists folder_id uuid references public.deck_folders (id) on delete set null;
alter table public.decks add column if not exists archidekt_id bigint;
alter table public.decks add column if not exists archidekt_updated_at timestamptz;

create unique index if not exists decks_user_archidekt_idx
  on public.decks (user_id, archidekt_id) where archidekt_id is not null;

alter table public.deck_folders enable row level security;

drop policy if exists "deck_folders_owner_all" on public.deck_folders;
create policy "deck_folders_owner_all"
  on public.deck_folders for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

alter table public.cards enable row level security;
alter table public.decks enable row level security;
alter table public.deck_cards enable row level security;
alter table public.inventory_items enable row level security;
alter table public.card_allocations enable row level security;

-- Cards cache: any authenticated user can read/upsert.
drop policy if exists "cards_select_authenticated" on public.cards;
create policy "cards_select_authenticated"
  on public.cards for select to authenticated using (true);

drop policy if exists "cards_insert_authenticated" on public.cards;
create policy "cards_insert_authenticated"
  on public.cards for insert to authenticated with check (true);

drop policy if exists "cards_update_authenticated" on public.cards;
create policy "cards_update_authenticated"
  on public.cards for update to authenticated using (true) with check (true);

-- Decks: owner only.
drop policy if exists "decks_owner_all" on public.decks;
create policy "decks_owner_all"
  on public.decks for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Deck cards: via owning the parent deck.
drop policy if exists "deck_cards_owner_all" on public.deck_cards;
create policy "deck_cards_owner_all"
  on public.deck_cards for all to authenticated
  using (exists (
    select 1 from public.decks d where d.id = deck_id and d.user_id = auth.uid()
  ))
  with check (exists (
    select 1 from public.decks d where d.id = deck_id and d.user_id = auth.uid()
  ));

drop policy if exists "inventory_owner_all" on public.inventory_items;
create policy "inventory_owner_all"
  on public.inventory_items for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "allocations_owner_all" on public.card_allocations;
create policy "allocations_owner_all"
  on public.card_allocations for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
