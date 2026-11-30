-- Isolated prototype. Not deployed or wired to a provider. Never grant direct
-- access to clients: account IDs are derived by a trusted Worker.
begin;
create table if not exists public.atlas_agent_quota_periods (
  account_id text not null,
  kind text not null check (kind in ('day', 'week')),
  period_start date not null,
  used bigint not null default 0 check (used >= 0),
  reserved bigint not null default 0 check (reserved >= 0),
  primary key (account_id, kind, period_start)
);
create table if not exists public.atlas_agent_quota_reservations (
  account_id text not null,
  operation_id text not null,
  day_start date not null,
  week_start date not null,
  amount integer not null check (amount between 1 and 40000),
  status text not null default 'reserved' check (status in ('reserved', 'settled')),
  actual integer check (actual between 0 and amount),
  primary key (account_id, operation_id),
  check (operation_id ~ '^[a-f0-9]{32}$')
);
-- Outstanding holds continue to count after UTC rollover until settlement.
create index if not exists atlas_agent_quota_outstanding on public.atlas_agent_quota_reservations(account_id) where status='reserved';
alter table public.atlas_agent_quota_periods enable row level security;
alter table public.atlas_agent_quota_reservations enable row level security;
revoke all on public.atlas_agent_quota_periods, public.atlas_agent_quota_reservations from public, anon, authenticated, service_role;

-- Both windows are locked in the same order. No TTL on reservations: an
-- unknown provider outcome must not accidentally restore spendable quota.
create or replace function public.atlas_agent_quota_reserve(p_account text, p_operation text, p_amount integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare d date;
  w date;
  sampled timestamptz;
  held bigint;
  dayrow public.atlas_agent_quota_periods%rowtype;
  weekrow public.atlas_agent_quota_periods%rowtype;
  prior public.atlas_agent_quota_reservations%rowtype;
begin
  if p_account is null or length(p_account) not between 1 and 200 or p_operation is null
    or p_operation !~ '^[a-f0-9]{32}$' or p_amount is null or p_amount not between 1 and 40000 then raise exception 'invalid reservation'; end if;
  -- Serialize every reservation/settlement for an account, including across
  -- UTC boundaries; sample the clock only after the lock has been acquired.
  perform pg_advisory_xact_lock(hashtextextended('quota-account:' || p_account, 0));
  sampled := clock_timestamp();
  d := (sampled at time zone 'UTC')::date;
  w := date_trunc('week', sampled at time zone 'UTC')::date;
  perform pg_advisory_xact_lock(hashtextextended(p_account || ':' || p_operation, 0));
  select * into prior from public.atlas_agent_quota_reservations where account_id = p_account and operation_id = p_operation;
  if found then
    if prior.amount != p_amount then return jsonb_build_object('ok', false, 'conflict', true); end if;
    return jsonb_build_object('ok', true, 'replayed', true, 'status', prior.status);
  end if;
  insert into public.atlas_agent_quota_periods(account_id, kind, period_start) values (p_account, 'day', d), (p_account, 'week', w) on conflict do nothing;
  select * into dayrow from public.atlas_agent_quota_periods where account_id = p_account and kind = 'day' and period_start = d for update;
  select * into weekrow from public.atlas_agent_quota_periods where account_id = p_account and kind = 'week' and period_start = w for update;
  -- Unresolved dispatches may still be billed in the new day or week. Their
  -- full holds remain chargeable in every future period until resolved.
  select coalesce(sum(amount),0) into held from public.atlas_agent_quota_reservations where account_id=p_account and status='reserved';
  if dayrow.used + held + p_amount > 40000 or weekrow.used + held + p_amount > 200000 then
    return jsonb_build_object('ok', false, 'quota_exceeded', true);
  end if;
  update public.atlas_agent_quota_periods set reserved = reserved + p_amount where account_id = p_account and ((kind = 'day' and period_start = d) or (kind = 'week' and period_start = w));
  insert into public.atlas_agent_quota_reservations(account_id, operation_id, day_start, week_start, amount) values(p_account, p_operation, d, w, p_amount);
  return jsonb_build_object('ok', true, 'replayed', false, 'status', 'reserved');
end $$;

-- Only settle when provider usage is known (zero only for a confirmed unbilled
-- call). Unexpected usage above the reservation fails closed and remains held.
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
  if p_actual > r.amount then return jsonb_build_object('ok', false, 'exceeds_reservation', true); end if;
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
revoke all on function public.atlas_agent_quota_reserve(text,text,integer) from public, anon, authenticated, service_role;
revoke all on function public.atlas_agent_quota_settle(text,text,integer) from public, anon, authenticated, service_role;
-- Internal primitives are called only by security-definer guarded wrappers.
-- Never re-grant them on reapplication: doing so bypasses initialization or
-- atomic usage recording. Applying this draft alone intentionally provides
-- no service-role reservation/settlement entry points.
commit;
