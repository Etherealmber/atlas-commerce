-- Isolated prototype only: not installed or wired to production quota enforcement.
-- p_account is a trusted, deployment-scoped account ID supplied by the Worker.
-- Never grant direct table access to browsers. No prompts or image data stored.
begin;
create table if not exists public.atlas_agent_usage_events (
  account_id text not null check (length(account_id) between 1 and 200),
  operation_id text not null check (operation_id ~ '^[a-f0-9]{32}$'),
  model text not null check (length(model) between 1 and 120),
  input_tokens integer not null check (input_tokens between 0 and 10000000),
  output_tokens integer not null check (output_tokens between 0 and 10000000),
  cached_tokens integer check (cached_tokens between 0 and input_tokens),
  occurred_at timestamptz not null default now(),
  primary key (account_id, operation_id)
);
create index if not exists atlas_agent_usage_events_account_time on public.atlas_agent_usage_events(account_id, occurred_at desc);
alter table public.atlas_agent_usage_events enable row level security;
revoke all on table public.atlas_agent_usage_events from public, anon, authenticated, service_role;

-- A retry with the same operation and same facts is idempotent. Different
-- facts under the same ID are a conflict, never an additional charge.
create or replace function public.atlas_agent_usage_record(p_account text, p_operation text, p_model text, p_input integer, p_output integer, p_cached integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare previous public.atlas_agent_usage_events%rowtype; inserted boolean;
begin
  if p_account is null or length(p_account) not between 1 and 200 or p_operation is null or p_operation !~ '^[a-f0-9]{32}$'
    or p_model is null or length(p_model) not between 1 and 120 or p_input is null or p_output is null
    or p_input not between 0 and 10000000 or p_output not between 0 and 10000000
    or (p_cached is not null and (p_cached < 0 or p_cached > p_input)) then raise exception 'invalid usage'; end if;
  insert into public.atlas_agent_usage_events(account_id, operation_id, model, input_tokens, output_tokens, cached_tokens)
    values(p_account, p_operation, p_model, p_input, p_output, p_cached)
    on conflict do nothing returning true into inserted;
  if inserted then return jsonb_build_object('ok', true, 'replayed', false); end if;
  select * into previous from public.atlas_agent_usage_events where account_id = p_account and operation_id = p_operation;
  if previous.model is distinct from p_model or previous.input_tokens is distinct from p_input
    or previous.output_tokens is distinct from p_output or previous.cached_tokens is distinct from p_cached then
    return jsonb_build_object('ok', false, 'conflict', true);
  end if;
  return jsonb_build_object('ok', true, 'replayed', true);
end $$;

-- Rolling last 30 days, grouped by UTC date and model. Fetch one extra
-- group so the Worker can reject incomplete reports rather than hiding rows.
-- Nullable cached usage and cached_unknown_calls preserve missing metrics.
create or replace function public.atlas_agent_usage_summary(p_account text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare result jsonb;
begin
  if p_account is null or length(p_account) not between 1 and 200 then raise exception 'invalid account'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('day', day, 'model', model, 'calls', calls,
    'input_tokens', input_tokens, 'output_tokens', output_tokens, 'cached_tokens', cached_tokens,
    'cached_unknown_calls', cached_unknown_calls) order by day desc, model), '[]'::jsonb) into result
  from (
    select (occurred_at at time zone 'UTC')::date as day, model, count(*) as calls,
      sum(input_tokens) as input_tokens, sum(output_tokens) as output_tokens,
      sum(cached_tokens) as cached_tokens, count(*) filter (where cached_tokens is null) as cached_unknown_calls
    from public.atlas_agent_usage_events where account_id = p_account and occurred_at >= now() - interval '30 days'
    group by 1, 2 order by 1 desc, 2 limit 121
  ) grouped;
  return result;
end $$;
-- Isolated administrator report: trusted Worker must verify the caller's
-- current admin/owner role and supply its own deployment namespace. A 121st
-- group signals overflow; callers must not display an incomplete report.
create or replace function public.atlas_agent_usage_admin_summary(p_namespace text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare result jsonb; prefix text;
begin
  if p_namespace is null or p_namespace !~ '^[a-f0-9]{32}$' then raise exception 'invalid namespace'; end if;
  prefix := 'deployment:' || p_namespace || ':';
  select coalesce(jsonb_agg(jsonb_build_object('account',account, 'day',day, 'model',model, 'calls',calls,
    'input_tokens',input_tokens, 'output_tokens',output_tokens, 'cached_tokens',cached_tokens,
    'cached_unknown_calls',cached_unknown_calls) order by day desc,account,model),'[]'::jsonb) into result
  from (
    select substr(account_id,length(prefix)+1) as account,(occurred_at at time zone 'UTC')::date as day,model,count(*) as calls,
      sum(input_tokens) as input_tokens,sum(output_tokens) as output_tokens,sum(cached_tokens) as cached_tokens,
      count(*) filter (where cached_tokens is null) as cached_unknown_calls
    from public.atlas_agent_usage_events
    where left(account_id,length(prefix))=prefix and substr(account_id,length(prefix)+1) ~ '^(owner|user:[1-9][0-9]*)$'
      and occurred_at >= now() - interval '30 days'
    group by 1,2,3 order by 2 desc,1,3 limit 121
  ) grouped;
  return result;
end $$;
revoke all on function public.atlas_agent_usage_admin_summary(text) from public, anon, authenticated;
grant execute on function public.atlas_agent_usage_admin_summary(text) to service_role;
revoke all on function public.atlas_agent_usage_record(text,text,text,integer,integer,integer) from public, anon, authenticated, service_role;
revoke all on function public.atlas_agent_usage_summary(text) from public, anon, authenticated;
-- Internal only: the atomic quota settlement wrapper records provider usage.
grant execute on function public.atlas_agent_usage_summary(text) to service_role;
commit;
