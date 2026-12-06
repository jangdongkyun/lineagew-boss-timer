-- Supabase fallback schema for the Firebase-style single-server timer.
-- Review and apply only when the fallback build is ready for staged testing.
-- Existing legacy cut_records/history/activity tables are intentionally untouched.

create table if not exists public.botam_live_cuts (
  boss_id uuid primary key references public.bosses(id) on delete restrict,
  cut_at timestamptz not null,
  cut_input_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.botam_live_cuts enable row level security;

grant usage on schema public to anon, authenticated;
grant select on public.bosses, public.fixed_boss_schedule, public.weekly_loot_schedule to anon, authenticated;
grant select, insert, update on public.botam_live_cuts to anon, authenticated;

drop policy if exists botam_public_boss_read on public.bosses;
create policy botam_public_boss_read
  on public.bosses for select to anon using (true);

drop policy if exists botam_public_fixed_schedule_read on public.fixed_boss_schedule;
create policy botam_public_fixed_schedule_read
  on public.fixed_boss_schedule for select to anon using (true);

drop policy if exists botam_public_weekly_schedule_read on public.weekly_loot_schedule;
create policy botam_public_weekly_schedule_read
  on public.weekly_loot_schedule for select to anon using (true);

drop policy if exists botam_live_cuts_public_read on public.botam_live_cuts;
create policy botam_live_cuts_public_read
  on public.botam_live_cuts for select to anon, authenticated using (true);

drop policy if exists botam_live_cuts_public_insert on public.botam_live_cuts;
create policy botam_live_cuts_public_insert
  on public.botam_live_cuts for insert to anon, authenticated
  with check (
    exists (
      select 1 from public.bosses b
      where b.id = boss_id and b.is_active = true
    )
  );

drop policy if exists botam_live_cuts_public_update on public.botam_live_cuts;
create policy botam_live_cuts_public_update
  on public.botam_live_cuts for update to anon, authenticated
  using (true)
  with check (
    exists (
      select 1 from public.bosses b
      where b.id = boss_id and b.is_active = true
    )
  );

-- Atomic replacement prevents a partially emptied weekly schedule if a write fails.
create or replace function public.botam_replace_weekly_loot_schedule(p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자만 시간표를 변경할 수 있습니다.';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 200 then
    raise exception '시간표 항목이 올바르지 않습니다.';
  end if;

  delete from public.weekly_loot_schedule;
  insert into public.weekly_loot_schedule
    (day_of_week, boss_name, spawn_time, sort_order, updated_at)
  select
    (item->>'day_of_week')::integer,
    left(trim(item->>'boss_name'), 80),
    (item->>'spawn_time')::time,
    coalesce((item->>'sort_order')::integer, 0),
    now()
  from jsonb_array_elements(p_rows) as rows(item);

  get diagnostics affected = row_count;
  return affected;
end;
$$;

revoke all on function public.botam_replace_weekly_loot_schedule(jsonb) from public, anon;
grant execute on function public.botam_replace_weekly_loot_schedule(jsonb) to authenticated;

-- Realtime is event-driven. No cron, polling loop, or per-second database reads.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'botam_live_cuts'
  ) then
    alter publication supabase_realtime add table public.botam_live_cuts;
  end if;
end
$$;

create index if not exists botam_live_cuts_cut_at_idx
  on public.botam_live_cuts (cut_at desc);
