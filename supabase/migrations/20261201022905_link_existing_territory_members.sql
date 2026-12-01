-- Link members added after their Semeia account was created.
create or replace function private.link_existing_territory_member()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  matched_user_id uuid;
  matched_name text;
begin
  select u.id,
         coalesce(nullif(trim(p.name), ''),
                  nullif(trim(u.raw_user_meta_data ->> 'name'), ''),
                  u.email)
    into matched_user_id, matched_name
    from auth.users u
    left join public.profiles p on p.id = u.id
   where lower(u.email) = new.email
   limit 1;

  if found then
    new.user_id := matched_user_id;
    new.display_name := matched_name;
  end if;
  return new;
end;
$$;
revoke all on function private.link_existing_territory_member() from public, anon, authenticated;

create trigger link_existing_territory_member
  before insert on public.territory_members
  for each row execute function private.link_existing_territory_member();

-- Keep the name shown to the group in sync with the account profile.
create or replace function private.sync_territory_member_profile_name()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.territory_members
     set display_name = new.name
   where user_id = new.id;
  return new;
end;
$$;
revoke all on function private.sync_territory_member_profile_name() from public, anon, authenticated;

create trigger sync_territory_member_profile_name
  after update of name on public.profiles
  for each row when (old.name is distinct from new.name)
  execute function private.sync_territory_member_profile_name();

-- Repair existing group rows that were added by e-mail before this trigger existed.
update public.territory_members m
   set user_id = u.id,
       display_name = coalesce(nullif(trim(p.name), ''),
                               nullif(trim(u.raw_user_meta_data ->> 'name'), ''),
                               m.display_name, m.email)
  from auth.users u
  left join public.profiles p on p.id = u.id
 where m.email = lower(u.email)
   and (m.user_id is null or m.user_id = u.id)
   and (m.user_id is null or m.display_name is null);
