-- Isolated prototype. Requires agent-quota-reservations-draft.sql first.
-- Do not apply to a live system: legacy dispatch must first be stopped and
-- all in-flight calls drained; a stale snapshot can otherwise reset usage.
begin;
create table if not exists public.atlas_agent_quota_initializations (
  account_id text primary key,
  day_start date not null,
  week_start date not null,
  daily_used bigint not null check (daily_used >= 0),
  weekly_used bigint not null check (weekly_used >= 0)
);
alter table public.atlas_agent_quota_initializations enable row level security;
revoke all on public.atlas_agent_quota_initializations from public, anon, authenticated, service_role;

-- Only a trusted operator may supply a snapshot after old writers are fenced.
-- Exact replays are idempotent. Never overwrite existing quota or a previous seed.
create or replace function public.atlas_agent_quota_initialize(p_account text, p_day date, p_week date, p_daily bigint, p_weekly bigint)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare old public.atlas_agent_quota_initializations%rowtype;
  d date := (now() at time zone 'UTC')::date;
  w date := date_trunc('week', now() at time zone 'UTC')::date;
begin
  if p_account is null or length(p_account) not between 1 and 200 or p_day is null or p_week is null
     or p_daily is null or p_weekly is null or p_daily < 0 or p_weekly < 0 then raise exception 'invalid initialization'; end if;
  perform pg_advisory_xact_lock(hashtextextended('quota-initialization:' || p_account, 0));
  select * into old from public.atlas_agent_quota_initializations where account_id=p_account;
  if found then
    if old.day_start = p_day and old.week_start = p_week and old.daily_used = p_daily and old.weekly_used = p_weekly then
      return jsonb_build_object('ok',true,'replayed',true);
    end if;
    return jsonb_build_object('ok',false,'conflict',true);
  end if;
  if p_day != d or p_week != w then return jsonb_build_object('ok',false,'stale_snapshot',true); end if;
  if exists(select 1 from public.atlas_agent_quota_periods where account_id=p_account)
    or exists(select 1 from public.atlas_agent_quota_reservations where account_id=p_account) then
    return jsonb_build_object('ok',false,'conflict',true);
  end if;
  insert into public.atlas_agent_quota_periods(account_id,kind,period_start,used) values (p_account,'day',d,p_daily), (p_account,'week',w,p_weekly);
  insert into public.atlas_agent_quota_initializations values (p_account,d,w,p_daily,p_weekly);
  return jsonb_build_object('ok',true,'replayed',false);
end $$;

-- New reservations cannot bypass initialization through this entry point.
create or replace function public.atlas_agent_quota_reserve_initialized(p_account text, p_operation text, p_amount integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_account is null or length(p_account) not between 1 and 200 then raise exception 'invalid account'; end if;
  perform pg_advisory_xact_lock(hashtextextended('quota-initialization:' || p_account, 0));
  if not exists(select 1 from public.atlas_agent_quota_initializations where account_id=p_account) then
    return jsonb_build_object('ok',false,'not_initialized',true);
  end if;
  return public.atlas_agent_quota_reserve(p_account,p_operation,p_amount);
end $$;
revoke all on function public.atlas_agent_quota_initialize(text,date,date,bigint,bigint) from public, anon, authenticated;
revoke all on function public.atlas_agent_quota_reserve_initialized(text,text,integer) from public, anon, authenticated;
grant execute on function public.atlas_agent_quota_initialize(text,date,date,bigint,bigint) to service_role;
grant execute on function public.atlas_agent_quota_reserve_initialized(text,text,integer) to service_role;
-- Prevent the service role from bypassing the initialization wrapper.
revoke execute on function public.atlas_agent_quota_reserve(text,text,integer) from service_role;
commit;
