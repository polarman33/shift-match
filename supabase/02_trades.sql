-- SHIFT MATCH: shift trades (version 2.1). Paste all of this into Supabase > SQL Editor > Run, after 01_setup.sql.
-- Safe to run again.
--
-- Three kinds of trade, all in one table:
--   swap      I offer my shift (shift_id) for someone's shift (other_shift_id). They accept or decline.
--   giveaway  I put my shift (shift_id) up for grabs. The first person to take it gets it.
--   pickup    I ask someone for their shift (shift_id). They accept (it becomes mine) or decline.
--
-- How it stays correct
--  * Phones can only READ trades. Every change goes through the functions below, which work out who you are from your
--    own sign-in (group_members.person_id), never from what the phone sends.
--  * Accepting or taking moves the shift(s) in the same transaction as closing the trade: both happen, or neither.
--  * The shifts involved are locked first, so two people taking the same shift at the same moment can't both get it:
--    the second one is told it's gone. Locks are always taken shifts-first, in id order, so two trades never deadlock.
--  * Nobody ends up double-booked: taking a shift that overlaps one you already work is refused.
--  * When a shift is moved, edited or deleted, every other open trade involving it closes itself ("expired"), so
--    nobody can accept something that no longer matches.
--  * Shifts more than a day in the past can't be traded.

create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  kind text not null check (kind in ('swap', 'giveaway', 'pickup')),
  status text not null default 'open' check (status in ('open', 'done', 'declined', 'cancelled', 'expired')),
  from_person uuid not null,     -- who made it
  to_person uuid,                -- who has to answer it (swap / pickup); empty for a giveaway (anyone can take it)
  shift_id uuid references public.shifts (id) on delete set null,         -- swap/giveaway: my shift; pickup: the shift I want
  other_shift_id uuid references public.shifts (id) on delete set null,   -- swap: the shift I want in return
  -- what the shifts were when the trade was made, so it still reads right after they change or go
  s_day date not null, s_start text not null default '', s_end text not null default '',
  o_day date, o_start text not null default '', o_end text not null default '',
  note text not null default '' check (char_length(note) <= 120),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid,                -- the person who accepted, declined, took or cancelled it
  reason text not null default '',
  constraint trades_from foreign key (from_person, group_id) references public.people (id, group_id) on delete cascade,
  constraint trades_to foreign key (to_person, group_id) references public.people (id, group_id) on delete cascade,
  constraint trades_shape check (
    (kind = 'giveaway' and to_person is null and other_shift_id is null and o_day is null) or
    (kind = 'pickup' and to_person is not null and other_shift_id is null and o_day is null) or
    (kind = 'swap' and to_person is not null and o_day is not null))
);
create index if not exists trades_group_day on public.trades (group_id, s_day);
create index if not exists trades_shift on public.trades (shift_id) where status = 'open';
create index if not exists trades_other on public.trades (other_shift_id) where status = 'open';

alter table public.trades enable row level security;
drop policy if exists trades_read on public.trades;
create policy trades_read on public.trades for select to authenticated using (public.is_member(group_id));
revoke all on public.trades from anon, authenticated;
grant select on public.trades to authenticated;

-- ------------------------------------------------------------------ helpers
-- which person this phone is in a group (null = hasn't picked)
create or replace function public.my_person(g uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select person_id from public.group_members where group_id = g and user_id = auth.uid()
$$;

-- a shift as a time range ('' times = not known); a shift ending at or before its start ends the next day
create or replace function public.shift_range(d date, s text, e text) returns tsrange
language sql immutable as $$
  select case when s = '' or e = '' then null
    else tsrange(d + s::time, d + e::time + case when e::time <= s::time then interval '1 day' else interval '0' end, '[)') end
$$;

-- would this person be double-booked by working (d, s, e)? returns a short description of the clash, or null.
-- p_skip: shifts to leave out (the ones they're giving away in the same trade)
create or replace function public.shift_clash(p_person uuid, d date, s text, e text, p_skip uuid[]) returns text
language sql stable security definer set search_path = public as $$
  select to_char(x.day, 'Dy Mon FMDD') || case when x.start_t = '' then '' else ' ' || x.start_t || '–' || x.end_t end
  from public.shifts x
  where x.person_id = p_person and x.day between d - 1 and d + 1 and not (x.id = any (coalesce(p_skip, '{}')))
    and (
      (public.shift_range(d, s, e) is not null and public.shift_range(x.day, x.start_t, x.end_t) is not null
        and public.shift_range(d, s, e) && public.shift_range(x.day, x.start_t, x.end_t))
      or ((s = '' or x.start_t = '') and x.day = d))
  order by x.day, x.start_t limit 1
$$;

create or replace function public.person_name(p uuid) returns text
language sql stable security definer set search_path = public as $$ select name from public.people where id = p $$;

-- closes a trade that can't go ahead any more, and returns it (so the phone can say why)
create or replace function public.trade_expire(t public.trades, why text) returns public.trades
language plpgsql security definer set search_path = public as $$
declare r public.trades;
begin
  update public.trades set status = 'expired', closed_at = now(), reason = why where id = t.id returning * into r;
  return r;
end $$;

-- ------------------------------------------------------------------ when a shift changes, its open trades close
create or replace function public.shifts_close_trades() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    update public.trades set status = 'expired', closed_at = now(), reason = 'The shift was deleted.'
      where status = 'open' and (shift_id = old.id or other_shift_id = old.id);
    return old;
  end if;
  if (new.person_id, new.day, new.start_t, new.end_t) is distinct from (old.person_id, old.day, old.start_t, old.end_t) then
    update public.trades set status = 'expired', closed_at = now(),
      reason = case when new.person_id <> old.person_id then 'That shift went to someone else.' else 'The shift was changed.' end
      where status = 'open' and (shift_id = old.id or other_shift_id = old.id);
  end if;
  return new;
end $$;
-- BEFORE DELETE: has to run before the shift's id is cleared out of trades
drop trigger if exists shifts_close_trades_del on public.shifts;
create trigger shifts_close_trades_del before delete on public.shifts for each row execute function public.shifts_close_trades();
drop trigger if exists shifts_close_trades_upd on public.shifts;
create trigger shifts_close_trades_upd after update on public.shifts for each row execute function public.shifts_close_trades();

-- ------------------------------------------------------------------ make a trade
create or replace function public.trade_create(p_kind text, p_shift uuid, p_other uuid default null, p_note text default '')
returns public.trades
language plpgsql security definer set search_path = public as $$
declare
  s public.shifts; o public.shifts; me uuid; t public.trades; why text;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if p_kind not in ('swap', 'giveaway', 'pickup') then raise exception 'Unknown kind of trade.'; end if;
  -- lock the shift(s) first, in id order (same order everywhere, so nothing deadlocks)
  perform 1 from public.shifts where id in (p_shift, p_other) order by id for update;
  select * into s from public.shifts where id = p_shift;
  if s.id is null or not public.is_member(s.group_id) then raise exception 'That shift isn''t in your group any more. Refresh and try again.'; end if;
  me := public.my_person(s.group_id);
  if me is null then raise exception 'Pick who you are first (Settings > This phone is).'; end if;
  if s.day < current_date - 1 then raise exception 'That shift is already over.'; end if;

  if p_kind in ('swap', 'giveaway') and s.person_id <> me then raise exception 'You can only offer your own shifts.'; end if;
  if p_kind = 'pickup' and s.person_id = me then raise exception 'That''s already your shift.'; end if;
  if p_kind = 'swap' then
    select * into o from public.shifts where id = p_other;
    if o.id is null or o.group_id <> s.group_id then raise exception 'Pick the shift you want in return.'; end if;
    if o.person_id = me then raise exception 'Pick someone else''s shift to swap with.'; end if;
    if o.day < current_date - 1 then raise exception 'That shift is already over.'; end if;
  elsif p_other is not null then
    raise exception 'Only a swap has a second shift.';
  end if;

  -- no asking twice for the same thing
  if exists (select 1 from public.trades x where x.status = 'open' and x.kind = p_kind and x.shift_id = s.id
             and x.other_shift_id is not distinct from o.id and (p_kind = 'giveaway' or x.from_person = me)) then
    raise exception '%', case when p_kind = 'giveaway' then 'That shift is already up for grabs.' else 'You already asked for this. It''s waiting for an answer.' end;
  end if;

  -- warn now rather than at the end: the person asking for a shift mustn't already be working then
  if p_kind = 'pickup' then
    why := public.shift_clash(me, s.day, s.start_t, s.end_t, null);
    if why is not null then raise exception 'You already work then (%).', why; end if;
  elsif p_kind = 'swap' then
    why := public.shift_clash(me, o.day, o.start_t, o.end_t, array[s.id]);
    if why is not null then raise exception 'You already work then (%).', why; end if;
  end if;

  insert into public.trades (group_id, kind, from_person, to_person, shift_id, other_shift_id, s_day, s_start, s_end, o_day, o_start, o_end, note)
  values (s.group_id, p_kind, me,
          case p_kind when 'swap' then o.person_id when 'pickup' then s.person_id end,
          s.id, o.id, s.day, s.start_t, s.end_t, o.day, coalesce(o.start_t, ''), coalesce(o.end_t, ''),
          left(btrim(coalesce(p_note, '')), 120))
  returning * into t;
  return t;
end $$;

-- ------------------------------------------------------------------ answer a swap or a pickup request
create or replace function public.trade_answer(p_trade uuid, p_accept boolean) returns public.trades
language plpgsql security definer set search_path = public as $$
declare
  t public.trades; s public.shifts; o public.shifts; me uuid; why text;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  select * into t from public.trades where id = p_trade;
  if t.id is null or not public.is_member(t.group_id) then raise exception 'That request is gone. Refresh and try again.'; end if;
  -- shifts first, then the trade (see the note at the top)
  perform 1 from public.shifts where id in (t.shift_id, t.other_shift_id) order by id for update;
  select * into t from public.trades where id = p_trade for update;
  if t.status <> 'open' then return t; end if;   -- already answered/closed: the phone shows what happened
  if t.kind = 'giveaway' then raise exception 'Up-for-grabs shifts are taken, not answered.'; end if;
  me := public.my_person(t.group_id);
  if me is null or me <> t.to_person then raise exception 'Only % can answer this.', public.person_name(t.to_person); end if;

  if not p_accept then
    update public.trades set status = 'declined', closed_at = now(), closed_by = me where id = t.id returning * into t;
    return t;
  end if;

  select * into s from public.shifts where id = t.shift_id;
  if t.kind = 'pickup' then
    -- my shift goes to the person who asked
    if s.id is null then return public.trade_expire(t, 'The shift was deleted.'); end if;
    if s.person_id <> me then return public.trade_expire(t, 'That shift isn''t yours any more.'); end if;
    if s.day < current_date - 1 then return public.trade_expire(t, 'That shift is over.'); end if;
    why := public.shift_clash(t.from_person, s.day, s.start_t, s.end_t, array[s.id]);
    if why is not null then raise exception '% already works then (%), so they can''t take it.', public.person_name(t.from_person), why; end if;
    update public.trades set status = 'done', closed_at = now(), closed_by = me where id = t.id returning * into t;
    update public.shifts set person_id = t.from_person where id = s.id;
  else
    -- swap: their shift (s) comes to me, my shift (o) goes to them
    select * into o from public.shifts where id = t.other_shift_id;
    if s.id is null or o.id is null then return public.trade_expire(t, 'One of the shifts was deleted.'); end if;
    if s.person_id <> t.from_person or o.person_id <> me then return public.trade_expire(t, 'One of the shifts went to someone else.'); end if;
    if s.day < current_date - 1 or o.day < current_date - 1 then return public.trade_expire(t, 'One of the shifts is over.'); end if;
    why := public.shift_clash(me, s.day, s.start_t, s.end_t, array[o.id, s.id]);
    if why is not null then raise exception 'You already work then (%).', why; end if;
    why := public.shift_clash(t.from_person, o.day, o.start_t, o.end_t, array[s.id, o.id]);
    if why is not null then raise exception '% already works then (%), so the swap can''t happen.', public.person_name(t.from_person), why; end if;
    update public.trades set status = 'done', closed_at = now(), closed_by = me where id = t.id returning * into t;
    update public.shifts set person_id = me where id = s.id;
    update public.shifts set person_id = t.from_person where id = o.id;
  end if;
  return t;
end $$;

-- ------------------------------------------------------------------ take a shift that's up for grabs
create or replace function public.trade_take(p_trade uuid) returns public.trades
language plpgsql security definer set search_path = public as $$
declare
  t public.trades; s public.shifts; me uuid; why text;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  select * into t from public.trades where id = p_trade;
  if t.id is null or not public.is_member(t.group_id) then raise exception 'That shift is gone. Refresh and try again.'; end if;
  perform 1 from public.shifts where id = t.shift_id for update;
  select * into t from public.trades where id = p_trade for update;
  if t.status <> 'open' then return t; end if;   -- someone got there first (or it was cancelled)
  if t.kind <> 'giveaway' then raise exception 'That shift isn''t up for grabs.'; end if;
  me := public.my_person(t.group_id);
  if me is null then raise exception 'Pick who you are first (Settings > This phone is).'; end if;
  if me = t.from_person then raise exception 'That''s your own shift. Cancel it instead.'; end if;
  select * into s from public.shifts where id = t.shift_id;
  if s.id is null then return public.trade_expire(t, 'The shift was deleted.'); end if;
  if s.person_id <> t.from_person then return public.trade_expire(t, 'That shift went to someone else.'); end if;
  if s.day < current_date - 1 then return public.trade_expire(t, 'That shift is over.'); end if;
  why := public.shift_clash(me, s.day, s.start_t, s.end_t, array[s.id]);
  if why is not null then raise exception 'You already work then (%).', why; end if;
  update public.trades set status = 'done', closed_at = now(), closed_by = me where id = t.id returning * into t;
  update public.shifts set person_id = me where id = s.id;
  return t;
end $$;

-- ------------------------------------------------------------------ take back your own request / post
create or replace function public.trade_cancel(p_trade uuid) returns public.trades
language plpgsql security definer set search_path = public as $$
declare t public.trades; me uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  select * into t from public.trades where id = p_trade for update;
  if t.id is null or not public.is_member(t.group_id) then raise exception 'That request is gone. Refresh and try again.'; end if;
  if t.status <> 'open' then return t; end if;
  me := public.my_person(t.group_id);
  if me is null or me <> t.from_person then raise exception 'Only % can cancel this.', public.person_name(t.from_person); end if;
  update public.trades set status = 'cancelled', closed_at = now(), closed_by = me where id = t.id returning * into t;
  return t;
end $$;

revoke all on function public.my_person(uuid), public.shift_range(date, text, text), public.shift_clash(uuid, date, text, text, uuid[]),
  public.person_name(uuid), public.trade_expire(public.trades, text), public.shifts_close_trades(),
  public.trade_create(text, uuid, uuid, text), public.trade_answer(uuid, boolean), public.trade_take(uuid), public.trade_cancel(uuid)
  from public, anon, authenticated;
grant execute on function public.trade_create(text, uuid, uuid, text), public.trade_answer(uuid, boolean), public.trade_take(uuid),
  public.trade_cancel(uuid) to authenticated;
