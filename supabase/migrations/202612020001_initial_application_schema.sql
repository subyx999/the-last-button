do $$
begin
  if exists (
    select 1
    from storage.buckets
    where id = 'profile-media'
      and (
        name is distinct from 'profile-media'
        or public is distinct from true
        or file_size_limit is distinct from 2097152
        or allowed_mime_types is distinct from array['image/webp']::text[]
      )
  ) then
    raise exception 'Existing profile-media bucket settings differ from the expected public WebP configuration; review them manually.';
  end if;
end;
$$;

create table if not exists public.watchlist (
  user_id uuid not null references auth.users (id) on delete cascade,
  movie_id bigint not null,
  movie_data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, movie_id)
);

alter table public.watchlist enable row level security;

drop policy if exists "Users can read their own watchlist" on public.watchlist;
create policy "Users can read their own watchlist"
  on public.watchlist for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add to their own watchlist" on public.watchlist;
create policy "Users can add to their own watchlist"
  on public.watchlist for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own watchlist" on public.watchlist;
create policy "Users can update their own watchlist"
  on public.watchlist for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can remove from their own watchlist" on public.watchlist;
create policy "Users can remove from their own watchlist"
  on public.watchlist for delete
  using ((select auth.uid()) = user_id);

create table if not exists public.watched_movies (
  user_id uuid not null references auth.users (id) on delete cascade,
  movie_id bigint not null,
  movie_data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, movie_id)
);

alter table public.watched_movies enable row level security;

drop policy if exists "Users can read their own watched movies" on public.watched_movies;
create policy "Users can read their own watched movies"
  on public.watched_movies for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add their own watched movies" on public.watched_movies;
create policy "Users can add their own watched movies"
  on public.watched_movies for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own watched movies" on public.watched_movies;
create policy "Users can update their own watched movies"
  on public.watched_movies for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can remove their own watched movies" on public.watched_movies;
create policy "Users can remove their own watched movies"
  on public.watched_movies for delete
  using ((select auth.uid()) = user_id);

create table if not exists public.liked_movies (
  user_id uuid not null references auth.users (id) on delete cascade,
  movie_id bigint not null,
  movie_data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, movie_id)
);

alter table public.liked_movies enable row level security;

drop policy if exists "Users can read their own liked movies" on public.liked_movies;
create policy "Users can read their own liked movies"
  on public.liked_movies for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add their own liked movies" on public.liked_movies;
create policy "Users can add their own liked movies"
  on public.liked_movies for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own liked movies" on public.liked_movies;
create policy "Users can update their own liked movies"
  on public.liked_movies for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can remove their own liked movies" on public.liked_movies;
create policy "Users can remove their own liked movies"
  on public.liked_movies for delete
  using ((select auth.uid()) = user_id);

create table if not exists public.daily_movie_watches (
  user_id uuid not null references auth.users (id) on delete cascade,
  watched_date date not null,
  movie_id bigint not null,
  created_at timestamptz not null default now(),
  primary key (user_id, watched_date)
);

alter table public.daily_movie_watches enable row level security;

drop policy if exists "Users can read their own daily movie streak" on public.daily_movie_watches;
create policy "Users can read their own daily movie streak"
  on public.daily_movie_watches for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add to their own daily movie streak" on public.daily_movie_watches;
create policy "Users can add to their own daily movie streak"
  on public.daily_movie_watches for insert
  with check ((select auth.uid()) = user_id);

create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  profile_data jsonb not null default '{"avatar":"","banner":"","favorites":[]}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users can read their own profile" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own profile" on public.profiles;
create policy "Users can create their own profile"
  on public.profiles for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-media', 'profile-media', true, 2097152, array['image/webp'])
on conflict (id) do nothing;

create table if not exists public.account_storage_deletion_blocks (
  user_id uuid primary key,
  created_at timestamptz not null default now(),
  cursor_path text,
  lease_token uuid,
  lease_expires_at timestamptz
);

alter table public.account_storage_deletion_blocks
  add column if not exists cursor_path text;
alter table public.account_storage_deletion_blocks
  add column if not exists lease_token uuid;
alter table public.account_storage_deletion_blocks
  add column if not exists lease_expires_at timestamptz;
update public.account_storage_deletion_blocks
set cursor_path = user_id::text
where cursor_path is null;
alter table public.account_storage_deletion_blocks
  alter column cursor_path set not null;

alter table public.account_storage_deletion_blocks enable row level security;
revoke all on table public.account_storage_deletion_blocks from public, anon, authenticated;
grant select, insert, update, delete on table public.account_storage_deletion_blocks to service_role;
comment on table public.account_storage_deletion_blocks is
  'Persistent UUID tombstones and resumable cursors prevent profile-media writes during account deletion.';

create or replace function public.account_storage_write_allowed()
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    return false;
  end if;

  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(current_user_id::text, 0)
  );

  return not exists (
    select 1
    from public.account_storage_deletion_blocks as blocked
    where blocked.user_id = current_user_id
  );
end;
$$;

revoke all on function public.account_storage_write_allowed() from public, anon, authenticated, service_role;
grant execute on function public.account_storage_write_allowed() to authenticated;

create or replace function public.begin_account_storage_deletion(target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if target_user_id is null then
    raise exception 'A verified user ID is required.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(target_user_id::text, 0)
  );

  insert into public.account_storage_deletion_blocks (user_id, cursor_path)
  values (target_user_id, target_user_id::text)
  on conflict (user_id) do nothing;
end;
$$;

revoke all on function public.begin_account_storage_deletion(uuid) from public, anon, authenticated, service_role;
grant execute on function public.begin_account_storage_deletion(uuid) to service_role;

create or replace function public.begin_account_storage_deletion(
  target_user_id uuid,
  target_lease_token uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored_cursor_path text;
  stored_lease_expires_at timestamptz;
  lease_acquired boolean := false;
begin
  if target_user_id is null or target_lease_token is null then
    raise exception 'A verified user ID and lease token are required.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(target_user_id::text, 0)
  );

  insert into public.account_storage_deletion_blocks (user_id, cursor_path)
  values (target_user_id, target_user_id::text)
  on conflict (user_id) do nothing;

  update public.account_storage_deletion_blocks as deletion
  set lease_token = target_lease_token,
      lease_expires_at = pg_catalog.clock_timestamp() + interval '90 seconds'
  where deletion.user_id = target_user_id
    and (
      deletion.lease_token is null
      or deletion.lease_expires_at <= pg_catalog.clock_timestamp()
      or deletion.lease_token = target_lease_token
    )
  returning deletion.cursor_path, deletion.lease_expires_at
  into stored_cursor_path, stored_lease_expires_at;

  lease_acquired := found;
  if not lease_acquired then
    select deletion.cursor_path, deletion.lease_expires_at
    into stored_cursor_path, stored_lease_expires_at
    from public.account_storage_deletion_blocks as deletion
    where deletion.user_id = target_user_id;
  end if;

  return jsonb_build_object(
    'acquired', lease_acquired,
    'cursor_path', stored_cursor_path,
    'retry_after_ms', case
      when lease_acquired then 0
      when stored_lease_expires_at is null then 1000
      else least(
        5000,
        greatest(
          500,
          ceil(extract(epoch from (stored_lease_expires_at - pg_catalog.clock_timestamp())) * 1000)::integer
        )
      )
    end
  );
end;
$$;

revoke all on function public.begin_account_storage_deletion(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.begin_account_storage_deletion(uuid, uuid) to service_role;

create or replace function public.advance_account_storage_deletion(
  target_user_id uuid,
  target_lease_token uuid,
  next_cursor_path text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if target_user_id is null or target_lease_token is null or next_cursor_path is null then
    raise exception 'A verified user ID, lease token, and cursor are required.';
  end if;

  if next_cursor_path <> target_user_id::text
    and (
      pg_catalog.left(next_cursor_path, pg_catalog.length(target_user_id::text) + 1)
        <> (target_user_id::text || '/')
      or next_cursor_path like '%//%'
      or next_cursor_path like '%/./%'
      or next_cursor_path like '%/../%'
      or pg_catalog.right(next_cursor_path, 1) = '/'
      or pg_catalog.right(next_cursor_path, 2) in ('/.', '/..')
      or pg_catalog.strpos(next_cursor_path, pg_catalog.chr(92)) > 0
    ) then
    raise exception 'Storage deletion cursor is outside the target user prefix.';
  end if;

  update public.account_storage_deletion_blocks as deletion
  set cursor_path = next_cursor_path,
      lease_expires_at = pg_catalog.clock_timestamp() + interval '90 seconds'
  where deletion.user_id = target_user_id
    and deletion.lease_token = target_lease_token
    and deletion.lease_expires_at > pg_catalog.clock_timestamp();

  return found;
end;
$$;

revoke all on function public.advance_account_storage_deletion(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.advance_account_storage_deletion(uuid, uuid, text) to service_role;

create or replace function public.release_account_storage_deletion(
  target_user_id uuid,
  target_lease_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if target_user_id is null or target_lease_token is null then
    raise exception 'A verified user ID and lease token are required.';
  end if;

  update public.account_storage_deletion_blocks as deletion
  set lease_token = null,
      lease_expires_at = null
  where deletion.user_id = target_user_id
    and deletion.lease_token = target_lease_token;

  return found;
end;
$$;

revoke all on function public.release_account_storage_deletion(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.release_account_storage_deletion(uuid, uuid) to service_role;

drop policy if exists "Profile images are publicly readable" on storage.objects;

drop policy if exists "Users can upload their own profile images" on storage.objects;
create policy "Users can upload their own profile images"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.account_storage_write_allowed())
  );

drop policy if exists "Users can update their own profile images" on storage.objects;
create policy "Users can update their own profile images"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.account_storage_write_allowed())
  )
  with check (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.account_storage_write_allowed())
  );

drop policy if exists "Users can delete their own profile images" on storage.objects;
create policy "Users can delete their own profile images"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
