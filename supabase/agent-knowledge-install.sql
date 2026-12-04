-- AGENT KNOWLEDGE FIRST INSTALL ONLY. Does not import/delete old D1 data.
-- This candidate creates encrypted knowledge storage and RPCs; it does NOT
-- install strict quotas, provision Worker secrets, verify production, or deploy.
-- Run only after backup/review and the read-only readiness check. The transaction
-- refuses existing names to avoid replacing unknown tables, indexes or functions.
-- If this aborts, investigate existing objects; do not drop them to force install.
begin;
do $$
begin
  if not exists (select 1 from pg_roles where rolname='anon') or
     not exists (select 1 from pg_roles where rolname='authenticated') or
     not exists (select 1 from pg_roles where rolname='service_role') then
    raise exception 'Agent knowledge install: required Supabase roles missing';
  end if;
  if to_regclass('public.atlas_agent_knowledge_items') is not null or
     to_regclass('public.atlas_agent_knowledge_items_cursor') is not null or
     exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.proname in ('atlas_agent_knowledge_get','atlas_agent_knowledge_page','atlas_agent_knowledge_put','atlas_agent_knowledge_delete')) then
    raise exception 'Agent knowledge install: existing object requires review; nothing replaced';
  end if;
end $$;

create table if not exists public.atlas_agent_knowledge_items (
  namespace text not null check (length(namespace) between 1 and 128),
  owner_id text not null check (length(owner_id) between 1 and 128),
  item_id text not null check (item_id ~ '^[a-f0-9]{32}$'),
  kind text not null check (kind in ('memory','context','guardrail','tool_pref','doc')),
  ciphertext text not null check (length(ciphertext) between 1 and 250000),
  revision bigint not null default 1 check (revision > 0),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(namespace, owner_id, item_id)
);
-- The cursor is item_id, so index that exact order rather than updated_at.
create index if not exists atlas_agent_knowledge_items_cursor on public.atlas_agent_knowledge_items(namespace,owner_id,kind,item_id collate "C") where deleted_at is null;
alter table public.atlas_agent_knowledge_items enable row level security;
revoke all on table public.atlas_agent_knowledge_items from public, anon, authenticated, service_role;

-- Cursor pagination avoids truncating legacy data; deterministic tie-breaker.
create or replace function public.atlas_agent_knowledge_page(p_namespace text,p_owner text,p_kind text,p_after text,p_limit integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
  if p_namespace is null or length(p_namespace) not between 1 and 128 or p_owner is null or length(p_owner) not between 1 and 128
    or p_kind not in ('memory','context','guardrail','tool_pref','doc') or p_kind is null
    or (p_after is not null and p_after !~ '^[a-f0-9]{32}$') or p_limit is null or p_limit not between 1 and 50 then raise exception 'invalid page'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',item_id,'ciphertext',ciphertext,'version',revision::text,'created_at',created_at,'updated_at',updated_at) order by item_id collate "C"), '[]'::jsonb) into result
    from (select * from public.atlas_agent_knowledge_items where namespace=p_namespace and owner_id=p_owner and kind=p_kind and deleted_at is null and (p_after is null or item_id collate "C">p_after collate "C") order by item_id collate "C" limit p_limit) rows;
  return result;
end $$;

-- Exact lookup for reconciliation after an ambiguous create. Tombstones remain
-- hidden and still prevent creation; callers must not interpret absence as safe
-- to overwrite or retry a provider-independent migration blindly.
create or replace function public.atlas_agent_knowledge_get(p_namespace text,p_owner text,p_kind text,p_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
  if p_namespace is null or length(p_namespace) not between 1 and 128 or p_owner is null or length(p_owner) not between 1 and 128
    or p_kind is null or p_kind not in ('memory','context','guardrail','tool_pref','doc')
    or p_id is null or p_id !~ '^[a-f0-9]{32}$' then raise exception 'invalid item'; end if;
  select jsonb_build_object('id',item_id,'ciphertext',ciphertext,'version',revision::text) into result
    from public.atlas_agent_knowledge_items where namespace=p_namespace and owner_id=p_owner and kind=p_kind and item_id=p_id and deleted_at is null;
  return result;
end $$;

-- Create only when version is null; updates are exact-version CAS and cannot
-- change a record's kind. Unknown outcomes require read/reconciliation.
create or replace function public.atlas_agent_knowledge_put(p_namespace text,p_owner text,p_id text,p_kind text,p_ciphertext text,p_version text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare rev bigint;
begin
  if p_namespace is null or length(p_namespace) not between 1 and 128 or p_owner is null or length(p_owner) not between 1 and 128
    or p_id is null or p_id !~ '^[a-f0-9]{32}$' or p_kind is null or p_kind not in ('memory','context','guardrail','tool_pref','doc')
    or p_ciphertext is null or length(p_ciphertext) not between 1 and 250000
    or (p_version is not null and (length(p_version)>20 or p_version !~ '^[1-9][0-9]*$')) then raise exception 'invalid item'; end if;
  if p_version is null then
    insert into public.atlas_agent_knowledge_items(namespace,owner_id,item_id,kind,ciphertext) values(p_namespace,p_owner,p_id,p_kind,p_ciphertext) on conflict do nothing returning revision into rev;
  else
    update public.atlas_agent_knowledge_items set ciphertext=p_ciphertext,revision=revision+1,updated_at=now()
      where namespace=p_namespace and owner_id=p_owner and item_id=p_id and kind=p_kind and deleted_at is null and revision::text=p_version returning revision into rev;
  end if;
  if rev is null then return jsonb_build_object('ok',false,'conflict',true); end if;
  return jsonb_build_object('ok',true,'version',rev::text);
end $$;

-- Tombstones prevent a delayed create/update from resurrecting a deleted ID.
create or replace function public.atlas_agent_knowledge_delete(p_namespace text,p_owner text,p_id text,p_kind text,p_version text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare removed integer;
begin
  if p_namespace is null or length(p_namespace) not between 1 and 128 or p_owner is null or length(p_owner) not between 1 and 128
    or p_id is null or p_id !~ '^[a-f0-9]{32}$' or p_kind is null or p_kind not in ('memory','context','guardrail','tool_pref','doc') or p_version is null or length(p_version)>20 or p_version !~ '^[1-9][0-9]*$' then raise exception 'invalid item'; end if;
  update public.atlas_agent_knowledge_items set ciphertext='deleted',deleted_at=now(),updated_at=now(),revision=revision+1
    where namespace=p_namespace and owner_id=p_owner and item_id=p_id and kind=p_kind and deleted_at is null and revision::text=p_version;
  get diagnostics removed = row_count;
  if removed=0 then return jsonb_build_object('ok',false,'conflict',true); end if;
  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.atlas_agent_knowledge_get(text,text,text,text) from public,anon,authenticated;
revoke all on function public.atlas_agent_knowledge_page(text,text,text,text,integer) from public,anon,authenticated;
revoke all on function public.atlas_agent_knowledge_put(text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.atlas_agent_knowledge_delete(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.atlas_agent_knowledge_get(text,text,text,text) to service_role;
grant execute on function public.atlas_agent_knowledge_page(text,text,text,text,integer) to service_role;
grant execute on function public.atlas_agent_knowledge_put(text,text,text,text,text,text) to service_role;
grant execute on function public.atlas_agent_knowledge_delete(text,text,text,text,text) to service_role;
commit;
