create table public.territory_members (
  email text primary key check (email = lower(email)),
  user_id uuid references auth.users (id) on delete set null unique,
  display_name text,
  is_admin boolean not null default false,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.territories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 120),
  notes text not null default '',
  created_by uuid not null references auth.users (id),
  updated_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index territories_name_lower_unique on public.territories (lower(name));

create table public.territory_photos (
  id uuid primary key default gen_random_uuid(),
  territory_id uuid not null references public.territories (id) on delete cascade,
  slot smallint not null check (slot in (1, 2)),
  object_path text not null unique,
  strokes jsonb not null default '[]'::jsonb check (jsonb_typeof(strokes) = 'array'),
  created_by uuid not null references auth.users (id),
  updated_by uuid references auth.users (id),
  updated_at timestamptz not null default now(),
  unique (territory_id, slot),
  check (object_path like territory_id::text || '/%')
);

alter table public.territory_members enable row level security;
alter table public.territories enable row level security;
alter table public.territory_photos enable row level security;

create or replace function private.is_territory_member()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.territory_members m
    where m.user_id = (select auth.uid())
       or (m.user_id is null and m.email = lower((select auth.jwt() ->> 'email')))
  );
$$;

create or replace function private.is_territory_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.territory_members m
    where m.is_admin and (
      m.user_id = (select auth.uid())
      or (m.user_id is null and m.email = lower((select auth.jwt() ->> 'email')))
    )
  );
$$;

grant usage on schema private to authenticated;
grant execute on function private.is_territory_member() to authenticated;
grant execute on function private.is_territory_admin() to authenticated;

create policy territory_members_read_group on public.territory_members
  for select to authenticated using ((select private.is_territory_member()));
create policy territory_members_invite on public.territory_members
  for insert to authenticated with check (
    (select private.is_territory_admin()) and is_admin = false and invited_by = (select auth.uid())
  );
create policy territory_members_remove on public.territory_members
  for delete to authenticated using (
    (select private.is_territory_admin()) and not is_admin
  );

create policy territories_group_read on public.territories
  for select to authenticated using ((select private.is_territory_member()));
create policy territories_group_insert on public.territories
  for insert to authenticated with check (
    (select private.is_territory_member()) and created_by = (select auth.uid())
  );
create policy territories_group_update on public.territories
  for update to authenticated using ((select private.is_territory_member()))
  with check ((select private.is_territory_member()) and updated_by = (select auth.uid()));
create policy territories_group_delete on public.territories
  for delete to authenticated using ((select private.is_territory_member()));

create policy territory_photos_group_read on public.territory_photos
  for select to authenticated using ((select private.is_territory_member()));
create policy territory_photos_group_insert on public.territory_photos
  for insert to authenticated with check (
    (select private.is_territory_member()) and created_by = (select auth.uid())
  );
create policy territory_photos_group_update on public.territory_photos
  for update to authenticated using ((select private.is_territory_member()))
  with check ((select private.is_territory_member()) and updated_by = (select auth.uid()));
create policy territory_photos_group_delete on public.territory_photos
  for delete to authenticated using ((select private.is_territory_member()));

grant select, insert, delete on public.territory_members to authenticated;
grant select, insert, update, delete on public.territories to authenticated;
grant select, insert, update, delete on public.territory_photos to authenticated;

create or replace function private.sync_territory_member()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.territory_members
     set user_id = new.id,
         display_name = coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), new.email)
   where email = lower(new.email) and user_id is null;
  return new;
end;
$$;
revoke all on function private.sync_territory_member() from public, anon, authenticated;
create trigger on_auth_user_created_territory_access
  after insert on auth.users for each row execute function private.sync_territory_member();

create or replace function private.stamp_territory_editor()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_by := (select auth.uid());
  new.updated_at := now();
  return new;
end;
$$;
create trigger stamp_territory_editor before update on public.territories
  for each row execute function private.stamp_territory_editor();
create trigger stamp_territory_photo_editor before update on public.territory_photos
  for each row execute function private.stamp_territory_editor();

insert into public.territory_members (email, user_id, display_name, is_admin)
select 'adrielpereira.dev@gmail.com', u.id,
       coalesce(p.name, 'Adriel Pereira'), true
from auth.users u
left join public.profiles p on p.id = u.id
where lower(u.email) = 'adrielpereira.dev@gmail.com'
on conflict (email) do update set
  user_id = coalesce(public.territory_members.user_id, excluded.user_id),
  display_name = coalesce(public.territory_members.display_name, excluded.display_name),
  is_admin = true;

insert into public.territory_members (email, display_name, is_admin)
values ('adrielpereira.dev@gmail.com', 'Adriel Pereira', true)
on conflict (email) do update set is_admin = true;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('territory-maps', 'territory-maps', false, 15728640, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = 15728640,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

create policy territory_map_objects_read on storage.objects
  for select to authenticated using (
    bucket_id = 'territory-maps' and (select private.is_territory_member())
  );
create policy territory_map_objects_insert on storage.objects
  for insert to authenticated with check (
    bucket_id = 'territory-maps' and (select private.is_territory_member())
    and exists (select 1 from public.territory_photos p where p.object_path = name)
  );
create policy territory_map_objects_delete on storage.objects
  for delete to authenticated using (
    bucket_id = 'territory-maps' and (select private.is_territory_member())
    and exists (select 1 from public.territory_photos p where p.object_path = name)
  );

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'territories') then
      execute 'alter publication supabase_realtime add table public.territories';
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'territory_photos') then
      execute 'alter publication supabase_realtime add table public.territory_photos';
    end if;
  end if;
end $$;
