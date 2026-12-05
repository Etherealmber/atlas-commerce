-- BETA OPT-IN UPGRADE; apply only after reviewing the first-install candidate.
-- Admission is approximate. Real provider usage may exceed the reservation or
-- limit; settlement records the entire amount and future calls are refused.
-- Fenced/drained cutover and onboarding are still required. Never run blindly.
begin;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid='public.atlas_agent_quota_reservations'::regclass and conname='atlas_agent_quota_reservations_check' and pg_get_constraintdef(oid) = 'CHECK (((actual >= 0) AND (actual <= amount)))') then
    raise exception 'Unexpected quota schema; beta upgrade aborted';
  end if;
end $$;
alter table public.atlas_agent_quota_reservations drop constraint atlas_agent_quota_reservations_check;
alter table public.atlas_agent_quota_reservations add constraint atlas_agent_quota_reservations_actual_check check (actual between 0 and 20000000);
create or replace function public.atlas_agent_quota_settle(p_account text, p_operation text, p_actual integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare r public.atlas_agent_quota_reservations%rowtype; d date; w date; sampled timestamptz;
begin
  if p_account is null or length(p_account) not between 1 and 200 or p_operation is null or p_operation !~ '^[a-f0-9]{32}$' or p_actual is null or p_actual < 0 then raise exception 'invalid settlement'; end if;
  perform pg_advisory_xact_lock(hashtextextended('quota-account:' || p_account, 0));
  sampled := clock_timestamp();
  d := (sampled at time zone 'UTC')::date;
  w := date_trunc('week', sampled at time zone 'UTC')::date;
  perform pg_advisory_xact_lock(hashtextextended(p_account || ':' || p_operation, 0));
  select * into r from public.atlas_agent_quota_reservations where account_id = p_account and operation_id = p_operation;
  if not found then return jsonb_build_object('ok', false, 'not_found', true); end if;
  if r.status = 'settled' then
    if r.actual = p_actual then return jsonb_build_object('ok', true, 'replayed', true); end if;
    return jsonb_build_object('ok', false, 'conflict', true);
  end if;
  if d < r.day_start or w < r.week_start then raise exception 'quota clock moved backwards'; end if;
  -- If an in-flight dispatch spans a boundary, count the entire known usage in
  -- both its starting and ending periods. This conservatively prevents a call
  -- from consuming unreserved quota after midnight; it is not usage analytics.
  insert into public.atlas_agent_quota_periods(account_id,kind,period_start) values(p_account,'day',d),(p_account,'week',w) on conflict do nothing;
  perform 1 from public.atlas_agent_quota_periods where account_id = p_account and kind = 'day' and period_start = r.day_start for update;
  perform 1 from public.atlas_agent_quota_periods where account_id = p_account and kind = 'week' and period_start = r.week_start for update;
  update public.atlas_agent_quota_periods set reserved = reserved - r.amount, used = used + p_actual where account_id = p_account and ((kind = 'day' and period_start = r.day_start) or (kind = 'week' and period_start = r.week_start));
  update public.atlas_agent_quota_periods set used = used + p_actual where account_id = p_account and ((kind = 'day' and period_start = d and d <> r.day_start) or (kind = 'week' and period_start = w and w <> r.week_start));
  update public.atlas_agent_quota_reservations set status = 'settled', actual = p_actual where account_id = p_account and operation_id = p_operation;
  return jsonb_build_object('ok', true, 'replayed', false);
end $$;
revoke all on function public.atlas_agent_quota_settle(text,text,integer) from public, anon, authenticated, service_role;
commit;
