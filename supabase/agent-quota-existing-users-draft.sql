-- NOT READY FOR PRODUCTION. Requires quota reservation, cutover and status
-- drafts. Before using, ALL old quota writers must be permanently fenced and
-- their in-flight provider calls drained. This function cannot prove that.
-- Existing users start at the full limits for the current UTC periods instead
-- of assuming zero prior usage. It can therefore deny service until Monday.
begin;
create or replace function public.atlas_agent_quota_ensure_existing(p_account text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare d date := (now() at time zone 'UTC')::date;
  w date := date_trunc('week', now() at time zone 'UTC')::date;
begin
  if p_account is null or p_account !~ '^deployment:[a-f0-9]{32}:user:[1-9][0-9]*$' or length(p_account)>200 then
    raise exception 'invalid account';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('quota-initialization:' || p_account, 0));
  if exists(select 1 from public.atlas_agent_quota_initializations where account_id=p_account) then
    return jsonb_build_object('ok',true,'created',false);
  end if;
  if exists(select 1 from public.atlas_agent_quota_periods where account_id=p_account) or
     exists(select 1 from public.atlas_agent_quota_reservations where account_id=p_account) then
    return jsonb_build_object('ok',false,'conflict',true);
  end if;
  insert into public.atlas_agent_quota_periods(account_id,kind,period_start,used) values(p_account,'day',d,40000),(p_account,'week',w,200000);
  insert into public.atlas_agent_quota_initializations values(p_account,d,w,40000,200000);
  return jsonb_build_object('ok',true,'created',true);
end $$;
revoke all on function public.atlas_agent_quota_ensure_existing(text) from public,anon,authenticated;
grant execute on function public.atlas_agent_quota_ensure_existing(text) to service_role;
commit;
