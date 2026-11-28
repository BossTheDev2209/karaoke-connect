-- Phase 1 UVR worker cache. Browser clients may read job status and paths;
-- the self-hosted worker writes with the Supabase service-role key, which
-- bypasses RLS. Do not expose the service-role key to browser code.

create table if not exists public.karaoke_tracks (
  video_id text primary key check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  status text not null default 'pending',
  instrumental_path text,
  model text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint karaoke_tracks_status_check
    check (status in ('pending', 'processing', 'ready', 'failed')),
  constraint karaoke_tracks_ready_path_check
    check (status <> 'ready' or instrumental_path is not null),
  constraint karaoke_tracks_failed_error_check
    check (status <> 'failed' or error is not null)
);

comment on table public.karaoke_tracks is
  'Device/cloud worker queue and cache for UVR-generated instrumental tracks.';
comment on column public.karaoke_tracks.video_id is
  'YouTube video id. One instrumental artifact is cached per video id.';
comment on column public.karaoke_tracks.instrumental_path is
  'Object path inside the instrumentals Supabase Storage bucket.';

create schema if not exists private;

create or replace function private.set_karaoke_tracks_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_karaoke_tracks_updated_at on public.karaoke_tracks;
create trigger set_karaoke_tracks_updated_at
before update on public.karaoke_tracks
for each row
execute function private.set_karaoke_tracks_updated_at();

alter table public.karaoke_tracks enable row level security;

revoke all on table public.karaoke_tracks from public;
revoke all on table public.karaoke_tracks from anon, authenticated;

grant usage on schema public to anon, authenticated, service_role;
grant select (
  video_id,
  status,
  instrumental_path,
  model,
  created_at,
  updated_at
) on public.karaoke_tracks to anon, authenticated;
grant select, insert, update, delete on public.karaoke_tracks to service_role;

drop policy if exists "karaoke tracks are readable" on public.karaoke_tracks;
create policy "karaoke tracks are readable"
on public.karaoke_tracks
for select
to anon, authenticated
using (true);

-- Public-read MVP bucket. Tradeoff: generated instrumentals are reachable by
-- public URL if the path is known. Later phases can move to signed URLs.
insert into storage.buckets (id, name, public)
values ('instrumentals', 'instrumentals', true)
on conflict (id) do update
set public = excluded.public;
