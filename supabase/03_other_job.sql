-- SHIFT MATCH: a second job (version 2.2). Paste all of this into Supabase > SQL Editor > Run, after 02_trades.sql.
-- Safe to run again.
--
--  * people.job2: the name of someone's other job (like "Best Buy"); empty = they only work the group's job.
--  * shifts.job2: true = this shift is at their other job. Those shifts show on the calendar (greyed) so friends know
--    they're busy, but they don't count as working together, aren't in pay estimates, and can't be traded.
--    They still count as "already working then": nobody can take a group shift that overlaps one (shift_clash).

alter table public.people add column if not exists job2 text not null default '';
alter table public.shifts add column if not exists job2 boolean not null default false;
do $$ begin
  alter table public.people add constraint people_job2_len check (char_length(job2) <= 30);
exception when duplicate_object then null; end $$;

-- ------------------------------------------------------------------ other-job shifts can't be traded
create or replace function public.trades_main_job_only() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.shifts where id in (new.shift_id, new.other_shift_id) and job2) then
    raise exception 'Shifts at another job can''t be traded.';
  end if;
  return new;
end $$;
drop trigger if exists trades_main_job_only on public.trades;
create trigger trades_main_job_only before insert on public.trades for each row execute function public.trades_main_job_only();

-- a shift moved to the other job closes its open trades (same as any other change to the shift)
create or replace function public.shifts_close_trades() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    update public.trades set status = 'expired', closed_at = now(), reason = 'The shift was deleted.'
      where status = 'open' and (shift_id = old.id or other_shift_id = old.id);
    return old;
  end if;
  if (new.person_id, new.day, new.start_t, new.end_t, new.job2) is distinct from (old.person_id, old.day, old.start_t, old.end_t, old.job2) then
    update public.trades set status = 'expired', closed_at = now(),
      reason = case when new.person_id <> old.person_id then 'That shift went to someone else.' else 'The shift was changed.' end
      where status = 'open' and (shift_id = old.id or other_shift_id = old.id);
  end if;
  return new;
end $$;

revoke all on function public.trades_main_job_only() from public, anon, authenticated;
