-- Prototype only. Apply AFTER both agent-usage-draft.sql and
-- agent-quota-reservations-draft.sql in an isolated test database. Not wired.
begin;
-- A successful provider call's reservation and usage event commit together.
-- Errors roll the whole transaction back, leaving the reservation held.
create or replace function public.atlas_agent_quota_settle_usage(
  p_account text, p_operation text, p_model text,
  p_input integer, p_output integer, p_cached integer
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare settled jsonb; recorded jsonb; total bigint;
begin
  if p_input is null or p_output is null or p_input < 0 or p_output < 0 then
    raise exception 'invalid usage';
  end if;
  total := p_input::bigint + p_output::bigint;
  if total > 2147483647 then raise exception 'invalid usage'; end if;
  settled := public.atlas_agent_quota_settle(p_account, p_operation, total::integer);
  if settled->>'ok' != 'true' then return settled; end if;
  recorded := public.atlas_agent_usage_record(p_account, p_operation, p_model, p_input, p_output, p_cached);
  if recorded->>'ok' != 'true' then raise exception 'usage conflict'; end if;
  return jsonb_build_object('ok', true, 'replayed', (settled->>'replayed')::boolean);
end $$;
revoke all on function public.atlas_agent_quota_settle_usage(text,text,text,integer,integer,integer) from public, anon, authenticated;
grant execute on function public.atlas_agent_quota_settle_usage(text,text,text,integer,integer,integer) to service_role;
commit;
