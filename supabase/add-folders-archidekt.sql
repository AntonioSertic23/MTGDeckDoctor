-- MTG Deck Doctor — deck folders and Archidekt sync links.
-- Run once in the Supabase SQL Editor. Safe to re-run.
-- Until it runs, the app keeps working without folders, and synced decks
-- are not remembered as linked to Archidekt.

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

-- Make PostgREST pick up the new table and columns right away.
notify pgrst, 'reload schema';
