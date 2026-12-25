-- lyric_timings: when the lyrics start in a video, set by whoever synced it last, used by every room.
-- A timing only fits the lyrics it was tapped on, so those are part of the key.
create table if not exists public.lyric_timings (
  video_id text not null check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  lyrics_key text not null check (lyrics_key ~ '^[0-9]{1,5}:[0-9]{1,5}\.[0-9]:[0-9]{1,5}\.[0-9]$'),
  offset_sec numeric(4, 1) not null check (offset_sec between -120 and 120),
  updated_at timestamptz not null default now(),
  primary key (video_id, lyrics_key)
);

alter table public.lyric_timings enable row level security;

-- No auth in this app: anyone can set a timing, the last one wins, and nobody can delete.
-- The checks above keep rows tiny and free of text people typed.
revoke all on table public.lyric_timings from public, anon, authenticated;
grant select, insert, update on table public.lyric_timings to anon, authenticated;

create policy "lyric_timings anon read"   on public.lyric_timings for select to anon, authenticated using (true);
create policy "lyric_timings anon write"  on public.lyric_timings for insert to anon, authenticated with check (true);
create policy "lyric_timings anon update" on public.lyric_timings for update to anon, authenticated using (true) with check (true);
