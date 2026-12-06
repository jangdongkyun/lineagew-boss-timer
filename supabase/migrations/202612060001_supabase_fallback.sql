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

-- Stable mapping from Firebase document IDs to Supabase UUIDs.
create table if not exists public.botam_firebase_boss_map (
  firebase_boss_id text primary key,
  supabase_boss_id uuid not null references public.bosses(id) on delete cascade,
  synced_at timestamptz not null default now()
);
alter table public.botam_firebase_boss_map enable row level security;
grant select on public.botam_firebase_boss_map to anon, authenticated;
drop policy if exists botam_public_boss_map_read on public.botam_firebase_boss_map;
create policy botam_public_boss_map_read on public.botam_firebase_boss_map
  for select to anon, authenticated using (true);

-- Public cut writes from the Firebase-primary app are mirrored through this
-- narrowly scoped RPC. Callers cannot choose arbitrary Supabase boss IDs.
create or replace function public.botam_mirror_firebase_cut(
  p_firebase_boss_id text,
  p_cut_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $fn$
declare
  mapped_boss_id uuid;
begin
  select m.supabase_boss_id into mapped_boss_id
  from public.botam_firebase_boss_map m
  join public.bosses b on b.id = m.supabase_boss_id
  where m.firebase_boss_id = p_firebase_boss_id and b.is_active = true;

  if mapped_boss_id is null then
    raise exception 'Firebase 보스 ID 매핑을 찾을 수 없습니다.';
  end if;

  insert into public.botam_live_cuts (boss_id, cut_at, cut_input_at, updated_at)
  values (mapped_boss_id, p_cut_at, now(), now())
  on conflict (boss_id) do update set
    cut_at = excluded.cut_at,
    cut_input_at = excluded.cut_input_at,
    updated_at = excluded.updated_at;

  return true;
end;
$fn$;
revoke all on function public.botam_mirror_firebase_cut(text, timestamptz) from public;
grant execute on function public.botam_mirror_firebase_cut(text, timestamptz) to anon, authenticated;

-- Admin-only one-shot/maintenance sync for boss definitions and Firebase IDs.
create or replace function public.botam_sync_firebase_bosses(p_bosses jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  item jsonb;
  mapped_id uuid;
  affected integer := 0;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자만 보스 데이터를 동기화할 수 있습니다.';
  end if;
  if jsonb_typeof(p_bosses) <> 'array' or jsonb_array_length(p_bosses) > 250 then
    raise exception '보스 데이터가 올바르지 않습니다.';
  end if;

  update public.bosses set is_active = false, updated_at = now();

  for item in select value from jsonb_array_elements(p_bosses)
  loop
    if nullif(trim(item->>'firebase_boss_id'), '') is null
       or nullif(trim(item->>'name'), '') is null then
      raise exception '보스 ID 또는 이름이 비어 있습니다.';
    end if;

    insert into public.bosses (
      name, aliases, respawn_hours, base_respawn_hours, respawn_multiplier,
      initial_spawn_at, timer_reset_at, is_active, updated_at
    ) values (
      left(trim(item->>'name'), 80),
      coalesce(array(select jsonb_array_elements_text(coalesce(item->'aliases','[]'::jsonb))), '{}'),
      (item->>'respawn_hours')::numeric,
      nullif(item->>'base_respawn_hours','')::numeric,
      coalesce(nullif(item->>'respawn_multiplier','')::numeric, 1),
      nullif(item->>'initial_spawn_at','')::timestamptz,
      nullif(item->>'timer_reset_at','')::timestamptz,
      coalesce((item->>'is_active')::boolean, true),
      now()
    )
    on conflict (name) do update set
      aliases = excluded.aliases,
      respawn_hours = excluded.respawn_hours,
      base_respawn_hours = excluded.base_respawn_hours,
      respawn_multiplier = excluded.respawn_multiplier,
      initial_spawn_at = excluded.initial_spawn_at,
      timer_reset_at = excluded.timer_reset_at,
      is_active = excluded.is_active,
      updated_at = now()
    returning id into mapped_id;

    insert into public.botam_firebase_boss_map(firebase_boss_id, supabase_boss_id, synced_at)
    values (item->>'firebase_boss_id', mapped_id, now())
    on conflict (firebase_boss_id) do update set
      supabase_boss_id = excluded.supabase_boss_id,
      synced_at = excluded.synced_at;

    affected := affected + 1;
  end loop;
  return affected;
end;
$fn$;
revoke all on function public.botam_sync_firebase_bosses(jsonb) from public, anon;
grant execute on function public.botam_sync_firebase_bosses(jsonb) to authenticated;

create or replace function public.botam_replace_live_cuts(p_cuts jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  item jsonb;
  mapped_boss_id uuid;
  affected integer := 0;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자만 컷 데이터를 초기 동기화할 수 있습니다.';
  end if;
  if jsonb_typeof(p_cuts) <> 'array' or jsonb_array_length(p_cuts) > 250 then
    raise exception '컷 데이터가 올바르지 않습니다.';
  end if;

  delete from public.botam_live_cuts;
  for item in select value from jsonb_array_elements(p_cuts) as cuts(value)
  loop
    select m.supabase_boss_id into mapped_boss_id
    from public.botam_firebase_boss_map m
    join public.bosses b on b.id = m.supabase_boss_id
    where m.firebase_boss_id = item->>'firebase_boss_id' and b.is_active = true;

    if mapped_boss_id is null then
      raise exception 'Firebase 보스 ID 매핑을 찾을 수 없습니다: %', item->>'firebase_boss_id';
    end if;

    insert into public.botam_live_cuts (boss_id, cut_at, cut_input_at, updated_at)
    values (
      mapped_boss_id,
      (item->>'cut_at')::timestamptz,
      coalesce(nullif(item->>'cut_input_at','')::timestamptz, (item->>'cut_at')::timestamptz),
      now()
    );
    affected := affected + 1;
  end loop;
  return affected;
end;
$fn$;
revoke all on function public.botam_replace_live_cuts(jsonb) from public, anon;
grant execute on function public.botam_replace_live_cuts(jsonb) to authenticated;

create or replace function public.botam_sync_fixed_schedule(p_schedule jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자만 고정보스 시간표를 동기화할 수 있습니다.';
  end if;
  if jsonb_typeof(p_schedule) <> 'array' or jsonb_array_length(p_schedule) > 200 then
    raise exception '고정보스 시간표가 올바르지 않습니다.';
  end if;
  insert into public.fixed_boss_schedule(id, schedule, updated_at, updated_by)
  values (1, p_schedule, now(), auth.uid())
  on conflict (id) do update set
    schedule = excluded.schedule,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;
  return true;
end;
$fn$;
revoke all on function public.botam_sync_fixed_schedule(jsonb) from public, anon;
grant execute on function public.botam_sync_fixed_schedule(jsonb) to authenticated;


create or replace function public.botam_update_firebase_cut(
  p_firebase_boss_id text,
  p_cut_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $fn$
declare mapped_boss_id uuid;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자만 컷 시각을 수정할 수 있습니다.';
  end if;
  select supabase_boss_id into mapped_boss_id
  from public.botam_firebase_boss_map
  where firebase_boss_id = p_firebase_boss_id;
  if mapped_boss_id is null then raise exception '보스 ID 매핑을 찾을 수 없습니다.'; end if;
  update public.botam_live_cuts
  set cut_at = p_cut_at, cut_input_at = now(), updated_at = now()
  where boss_id = mapped_boss_id;
  if not found then
    insert into public.botam_live_cuts(boss_id,cut_at,cut_input_at,updated_at)
    values(mapped_boss_id,p_cut_at,now(),now());
  end if;
  return true;
end;
$fn$;
revoke all on function public.botam_update_firebase_cut(text,timestamptz) from public, anon;
grant execute on function public.botam_update_firebase_cut(text,timestamptz) to authenticated;

create or replace function public.botam_upsert_firebase_boss(p_boss jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $fn$
declare
  fb_id text;
  mapped_id uuid;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자만 보스를 저장할 수 있습니다.';
  end if;
  fb_id := nullif(trim(p_boss->>'firebase_boss_id'),'');
  if fb_id is null or nullif(trim(p_boss->>'name'),'') is null then
    raise exception '보스 ID 또는 이름이 없습니다.';
  end if;
  select supabase_boss_id into mapped_id from public.botam_firebase_boss_map where firebase_boss_id=fb_id;
  if mapped_id is null then
    insert into public.bosses(name,aliases,respawn_hours,base_respawn_hours,respawn_multiplier,initial_spawn_at,is_active,updated_at)
    values(left(trim(p_boss->>'name'),80),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_boss->'aliases','[]'::jsonb))),'{}'),
      (p_boss->>'respawn_hours')::numeric,
      nullif(p_boss->>'base_respawn_hours','')::numeric,
      coalesce(nullif(p_boss->>'respawn_multiplier','')::numeric,1),
      nullif(p_boss->>'initial_spawn_at','')::timestamptz,
      coalesce((p_boss->>'is_active')::boolean,true),now())
    returning id into mapped_id;
    insert into public.botam_firebase_boss_map(firebase_boss_id,supabase_boss_id) values(fb_id,mapped_id);
  else
    update public.bosses set
      name=left(trim(p_boss->>'name'),80),
      aliases=coalesce(array(select jsonb_array_elements_text(coalesce(p_boss->'aliases','[]'::jsonb))),'{}'),
      respawn_hours=(p_boss->>'respawn_hours')::numeric,
      base_respawn_hours=nullif(p_boss->>'base_respawn_hours','')::numeric,
      respawn_multiplier=coalesce(nullif(p_boss->>'respawn_multiplier','')::numeric,1),
      initial_spawn_at=nullif(p_boss->>'initial_spawn_at','')::timestamptz,
      is_active=coalesce((p_boss->>'is_active')::boolean,true),updated_at=now()
    where id=mapped_id;
  end if;
  return fb_id;
end;
$fn$;
revoke all on function public.botam_upsert_firebase_boss(jsonb) from public, anon;
grant execute on function public.botam_upsert_firebase_boss(jsonb) to authenticated;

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
do $
declare t text;
begin
  foreach t in array array[
    'botam_live_cuts',
    'bosses',
    'fixed_boss_schedule',
    'weekly_loot_schedule',
    'profiles',
    'user_alert_settings'
  ] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end
$;

create index if not exists botam_live_cuts_cut_at_idx
  on public.botam_live_cuts (cut_at desc);
