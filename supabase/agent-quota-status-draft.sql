-- Isolated prototype: requires quota reservation and cutover draft schemas.
-- Read-only and service-role only. Not deployed or wired to Settings.
begin;
create or replace function public.atlas_agent_quota_status(p_account text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare d date := (now() at time zone 'UTC')::date;
  w date := date_trunc('week', now() at time zone 'UTC')::date;
  day_used bigint; day_reserved bigint; week_used bigint; week_reserved bigint;
begin
  if p_account is null or length(p_account) not between 1 and 200 then raise exception 'invalid account'; end if;
  if not exists(select 1 from public.atlas_agent_quota_initializations where account_id=p_account) then
    return jsonb_build_object('ok',false,'not_initialized',true);
  end if;
  -- One statement gives both counters a single PostgreSQL snapshot.
  select max(used) filter (where kind='day'), max(reserved) filter (where kind='day'),
         max(used) filter (where kind='week'), max(reserved) filter (where kind='week')
    into day_used,day_reserved,week_used,week_reserved
    from public.atlas_agent_quota_periods where account_id=p_account and
      ((kind='day' and period_start=d) or (kind='week' and period_start=w));
  return jsonb_build_object('ok',true,'daily_used',coalesce(day_used,0),'daily_reserved',coalesce(day_reserved,0),
    'weekly_used',coalesce(week_used,0),'weekly_reserved',coalesce(week_reserved,0),
    'daily_limit',40000,'weekly_limit',200000,'day_start',d,'week_start',w,
    'daily_resets_at',((d+1)::timestamp at time zone 'UTC'), 'weekly_resets_at',((w+7)::timestamp at time zone 'UTC'));
end $$;
revoke all on function public.atlas_agent_quota_status(text) from public,anon,authenticated;
grant execute on function public.atlas_agent_quota_status(text) to service_role;
commit;
