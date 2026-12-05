-- NOT READY FOR PRODUCTION: depends on quota drafts and a fenced cutover.
-- Only a trusted Worker that has just created an inactive D1 user may call
-- this. It never resets an initialized account or adopts orphaned counters.
-- This does not enforce provider limits or exempt admin calls by itself.
begin;
create or replace function public.atlas_agent_quota_ensure_new(p_account text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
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
  insert into public.atlas_agent_quota_periods(account_id,kind,period_start,used) values(p_account,'day',d,0),(p_account,'week',w,0);
  insert into public.atlas_agent_quota_initializations values(p_account,d,w,0,0);
  return jsonb_build_object('ok',true,'created',true);
end $$;
revoke all on function public.atlas_agent_quota_ensure_new(text) from public,anon,authenticated;
grant execute on function public.atlas_agent_quota_ensure_new(text) to service_role;
commit;
