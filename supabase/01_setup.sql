-- SHIFT MATCH database (Supabase). Paste all of this into Supabase > SQL Editor > Run. Safe to run again.
--
-- How it works
--  * Every phone signs in on its own, without a password (Supabase "anonymous sign-ins").
--  * A GROUP is a set of friends. Joining takes the group's 6-letter code (create_group / join_group below).
--  * People and shifts belong to a group. Only phones that joined that group can see or change them (row level security).
--  * Each phone remembers which person it is (group_members.person_id), so notifications are only for that person's shifts.
--  * Reading schedule pictures goes through the read-schedule Edge Function, which keeps the Groq key secret and allows
--    each phone READS_PER_DAY pictures a day (read_quota_take below).

-- ------------------------------------------------------------------ tables
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 40),
  code text not null unique check (code ~ '^[A-Z2-9]{6}$'),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create table if not exists public.people (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  color smallint not null default 0 check (color between 0 and 7),
  created_at timestamptz not null default now(),
  unique (id, group_id)
);
create unique index if not exists people_group_name on public.people (group_id, lower(btrim(name)));

create table if not exists public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null default auth.uid(),
  person_id uuid,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id),
  -- "I am this person" must be someone in the same group; removing that person just clears it
  constraint group_members_person foreign key (person_id, group_id) references public.people (id, group_id) on delete set null (person_id)
);

create table if not exists public.shifts (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  person_id uuid not null,
  day date not null,
  start_t text not null default '' check (start_t = '' or start_t ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_t text not null default '' check (end_t = '' or end_t ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  note text not null default '' check (char_length(note) <= 80),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint shifts_both_times check ((start_t = '') = (end_t = '')),
  constraint shifts_person foreign key (person_id, group_id) references public.people (id, group_id) on delete cascade
);
create index if not exists shifts_group_day on public.shifts (group_id, day);
create index if not exists shifts_person_day on public.shifts (person_id, day);

create table if not exists public.read_quota (
  user_id uuid not null,
  day date not null,
  used int not null default 0,
  primary key (user_id, day)
);

-- ------------------------------------------------------------------ who's in which group
create or replace function public.is_member(g uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.group_members m where m.group_id = g and m.user_id = auth.uid())
$$;

create or replace function public.touch_shift() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
drop trigger if exists shifts_touch on public.shifts;
create trigger shifts_touch before insert or update on public.shifts for each row execute function public.touch_shift();

-- ------------------------------------------------------------------ rules (row level security)
alter table public.groups enable row level security;
alter table public.people enable row level security;
alter table public.group_members enable row level security;
alter table public.shifts enable row level security;
alter table public.read_quota enable row level security;   -- no policies: only the functions below touch it

drop policy if exists groups_read on public.groups;
create policy groups_read on public.groups for select to authenticated using (public.is_member(id));
drop policy if exists groups_rename on public.groups;
create policy groups_rename on public.groups for update to authenticated using (public.is_member(id)) with check (public.is_member(id));

drop policy if exists people_all on public.people;
create policy people_all on public.people for all to authenticated using (public.is_member(group_id)) with check (public.is_member(group_id));

drop policy if exists shifts_all on public.shifts;
create policy shifts_all on public.shifts for all to authenticated using (public.is_member(group_id)) with check (public.is_member(group_id));

-- members: see who's in your groups; change or leave only your own membership (joining goes through join_group)
drop policy if exists members_read on public.group_members;
create policy members_read on public.group_members for select to authenticated using (public.is_member(group_id));
drop policy if exists members_update_self on public.group_members;
create policy members_update_self on public.group_members for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists members_leave on public.group_members;
create policy members_leave on public.group_members for delete to authenticated using (user_id = auth.uid());

revoke all on public.groups, public.people, public.group_members, public.shifts, public.read_quota from anon;
-- column rules: a group can only be renamed, and a membership can only change "which person I am"
revoke all on public.groups, public.group_members, public.read_quota from authenticated;
grant select, update (name) on public.groups to authenticated;
grant select, insert, update, delete on public.people, public.shifts to authenticated;
grant select, delete on public.group_members to authenticated;
grant update (person_id) on public.group_members to authenticated;

-- ------------------------------------------------------------------ start / join a group
create or replace function public.create_group(p_name text) returns public.groups
language plpgsql security definer set search_path = public as $$
declare
  g public.groups;
  c text;
  abc constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- no 0/O or 1/I, so codes are easy to read out
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 40 then raise exception 'Give the group a name (up to 40 letters).'; end if;
  if (select count(*) from public.groups where created_by = auth.uid()) >= 10 then raise exception 'You''ve made too many groups.'; end if;
  loop
    c := '';
    for i in 1..6 loop c := c || substr(abc, 1 + floor(random() * length(abc))::int, 1); end loop;
    exit when not exists (select 1 from public.groups where code = c);
  end loop;
  insert into public.groups (name, code, created_by) values (btrim(p_name), c, auth.uid()) returning * into g;
  insert into public.group_members (group_id, user_id) values (g.id, auth.uid());
  return g;
end $$;

create or replace function public.join_group(p_code text) returns public.groups
language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  select * into g from public.groups where code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if g.id is null then raise exception 'No group has that code. Check it and try again.'; end if;
  insert into public.group_members (group_id, user_id) values (g.id, auth.uid()) on conflict do nothing;
  return g;
end $$;

-- ------------------------------------------------------------------ picture reads: a daily allowance per phone
create or replace function public.read_quota_take() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  lim constant int := 40;   -- READS_PER_DAY
  n int;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'error', 'Sign in first.'); end if;
  if not exists (select 1 from public.group_members where user_id = auth.uid()) then
    return jsonb_build_object('ok', false, 'error', 'Join a group first.');
  end if;
  insert into public.read_quota (user_id, day, used) values (auth.uid(), current_date, 1)
  on conflict (user_id, day) do update set used = public.read_quota.used + 1
  returning used into n;
  if n > lim then
    update public.read_quota set used = lim where user_id = auth.uid() and day = current_date;
    return jsonb_build_object('ok', false, 'limit_reached', true, 'limit', lim, 'error', 'That''s ' || lim || ' pictures today. Try again tomorrow.');
  end if;
  delete from public.read_quota where day < current_date - 7;
  return jsonb_build_object('ok', true, 'used', n, 'limit', lim);
end $$;

revoke all on function public.create_group(text), public.join_group(text), public.read_quota_take(), public.is_member(uuid) from public, anon;
grant execute on function public.create_group(text), public.join_group(text), public.read_quota_take(), public.is_member(uuid) to authenticated;
