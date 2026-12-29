-- Run once in the intended project. Safe to rerun to allow updated workout plans; existing records are retained.
begin;
create table if not exists public.dodik_workouts (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  completed_at timestamptz not null,
  plan_id text not null check (plan_id in ('w1', 'w2', 'home')),
  exercises jsonb not null check (
    case when jsonb_typeof(exercises) = 'array'
      then jsonb_array_length(exercises) between 4 and 6 and octet_length(exercises::text) <= 8192
      else false end
  ),
  primary key (user_id, id)
);
-- Existing deployments used a four-exercise-only constraint. Replace it in place.
alter table public.dodik_workouts drop constraint if exists dodik_workouts_exercises_check;
alter table public.dodik_workouts add constraint dodik_workouts_exercises_check check (
  case when jsonb_typeof(exercises) = 'array'
    then jsonb_array_length(exercises) between 4 and 6 and octet_length(exercises::text) <= 8192
    else false end
);
alter table public.dodik_workouts enable row level security;
revoke all on public.dodik_workouts from public, anon, authenticated;
grant select, insert on public.dodik_workouts to authenticated;
drop policy if exists dodik_read_own on public.dodik_workouts;
create policy dodik_read_own on public.dodik_workouts for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists dodik_insert_own on public.dodik_workouts;
create policy dodik_insert_own on public.dodik_workouts for insert to authenticated
  with check ((select auth.uid()) = user_id);
commit;
