-- MTG Deck Doctor — card popularity (EDHREC rank) and the Game Changer flag.
-- Used by the deck builder to prefer well-played cards and respect power level.
-- Run once in the Supabase SQL Editor. Safe to re-run. Until it runs, the
-- builder still works, just without popularity.

alter table public.cards add column if not exists edhrec_rank integer;
alter table public.cards add column if not exists game_changer boolean;

-- Make PostgREST pick up the new columns right away.
notify pgrst, 'reload schema';
