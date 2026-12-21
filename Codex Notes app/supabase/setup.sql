-- ════════════════════════════════════════════════════════════════════════════
-- Harshita's Gift — Supabase schema, Row Level Security and private storage
-- Run once in: Supabase dashboard → SQL Editor → New query → paste → Run.
-- Safe to re-run (idempotent). Uses only the public client key + RLS; no secrets needed in the app.
-- ════════════════════════════════════════════════════════════════════════════

-- 1. One generic, per-record table. kind: task | goal | item (checklist item) | note | att (photo/audio metadata)
create table if not exists public.records (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null check (char_length(id) between 1 and 100),
  kind       text        not null check (kind in ('task', 'goal', 'item', 'note', 'att')),
  data       jsonb       not null default '{}'::jsonb check (pg_column_size(data) < 65536),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),   -- logical time of the edit (set by the device)
  deleted    boolean     not null default false,   -- soft delete (tombstone) so deletions sync to other devices
  synced_at  timestamptz not null default clock_timestamp(),  -- server time of last write; used as the pull cursor
  primary key (user_id, id)
);

create index if not exists records_user_synced_idx on public.records (user_id, synced_at);
create index if not exists records_user_kind_idx   on public.records (user_id, kind) where not deleted;

-- 2. Guard trigger: a stale offline copy can never overwrite newer cloud data.
create or replace function public.records_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_id <> old.user_id or new.kind <> old.kind then
      raise exception 'user_id and kind are immutable';
    end if;
    if new.updated_at < old.updated_at then
      return null;                        -- keep the newer server row; the client re-reads it and adopts it
    end if;
    new.created_at := old.created_at;
  end if;
  new.synced_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists records_guard on public.records;
create trigger records_guard
  before insert or update on public.records
  for each row execute function public.records_guard();

-- 3. Row Level Security: each signed-in user can read/write only their own rows. No DELETE policy:
--    the app never hard-deletes (it writes tombstones), so deletes via the API are refused.
alter table public.records enable row level security;

drop policy if exists records_select_own on public.records;
drop policy if exists records_insert_own on public.records;
drop policy if exists records_update_own on public.records;

create policy records_select_own on public.records for select to authenticated
  using (user_id = (select auth.uid()));
create policy records_insert_own on public.records for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy records_update_own on public.records for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Defence in depth: the anonymous (signed-out) role gets no access at all.
revoke all on public.records from anon;

-- 4. Private storage bucket for photos and audio notes (path: <user id>/<attachment id>)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'attachments', 'attachments', false, 15728640,   -- 15 MB per file
  array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif',
        'audio/webm','audio/mp4','audio/mpeg','audio/ogg','audio/aac','audio/x-m4a','audio/wav']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists attachments_select_own on storage.objects;
drop policy if exists attachments_insert_own on storage.objects;
drop policy if exists attachments_update_own on storage.objects;
drop policy if exists attachments_delete_own on storage.objects;

create policy attachments_select_own on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy attachments_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy attachments_update_own on storage.objects for update to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy attachments_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text);
