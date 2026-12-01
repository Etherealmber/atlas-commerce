-- LOCAL DESIGN / TEST ONLY. Do not install or enable in production yet.
-- Requires agent-preparation.sql and agent-rpc-draft.sql. This draft adds no
-- client access. The Worker must compute p_request_hash as a server-keyed HMAC
-- of a canonical account/thread/expected-version/snapshot, NOT a plaintext or
-- unkeyed digest supplied by clients. Each operation uses a random 128-bit ID.
-- A transaction inserts the receipt and applies the CAS snapshot atomically.
-- Receipts contain no messages, title, or ciphertext. Retention, abuse limits,
-- key rotation, distributed/live tests and the Worker contract are unresolved.

create table if not exists public.atlas_agent_write_receipts (
  account_id text not null,
  thread_id text not null,
  operation_id text not null check (operation_id ~ '^[a-f0-9]{32}$'),
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  applied_version text,
  created_at timestamptz not null default now(),
  primary key (account_id, thread_id, operation_id)
);
alter table public.atlas_agent_write_receipts enable row level security;
revoke all on table public.atlas_agent_write_receipts from public, anon, authenticated, service_role;

create or replace function public.atlas_agent_put_with_receipt(
  p_account text, p_thread text, p_operation_id text, p_request_hash text,
  p_payload text, p_expected_version text, p_summary text
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare existing_hash text; existing_version text; applied jsonb; current_version text;
begin
  if p_account is null or length(p_account) not between 1 and 200 or p_thread is null or length(p_thread) not between 1 and 80
    or p_operation_id is null or p_operation_id !~ '^[a-f0-9]{32}$'
    or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$' then raise exception 'invalid input'; end if;
  -- Unique reservation serializes the same operation across concurrent calls;
  -- failures roll back this insert in the same transaction.
  insert into public.atlas_agent_write_receipts(account_id, thread_id, operation_id, request_hash)
    values(p_account, p_thread, p_operation_id, p_request_hash) on conflict do nothing;
  if not found then
    select request_hash, applied_version into existing_hash, existing_version
      from public.atlas_agent_write_receipts where account_id = p_account and thread_id = p_thread and operation_id = p_operation_id;
    if existing_hash <> p_request_hash or existing_version is null then return jsonb_build_object('ok', false, 'conflict', true); end if;
    select revision::text into current_version from public.atlas_agent_conversations
      where account_id = p_account and thread_id = p_thread and deleted_at is null and last_activity_at > now() - interval '30 days';
    if current_version is null then return jsonb_build_object('ok', false, 'conflict', true); end if;
    return jsonb_build_object('ok', true, 'operation_id', p_operation_id, 'version', existing_version, 'current_version', current_version, 'replayed', true);
  end if;
  applied := public.atlas_agent_put(p_account, p_thread, p_payload, p_expected_version, p_summary);
  if applied->>'ok' is distinct from 'true' then
    delete from public.atlas_agent_write_receipts where account_id = p_account and thread_id = p_thread and operation_id = p_operation_id;
    return jsonb_build_object('ok', false, 'conflict', true);
  end if;
  update public.atlas_agent_write_receipts set applied_version = applied->>'version'
    where account_id = p_account and thread_id = p_thread and operation_id = p_operation_id;
  return jsonb_build_object('ok', true, 'operation_id', p_operation_id, 'version', applied->>'version', 'current_version', applied->>'version', 'replayed', false);
end $$;

-- A receipt is evidence of this operation, not that its version is still current.
-- Never disclose a receipt for an expired or tombstoned parent.
create or replace function public.atlas_agent_get_write_receipt(p_account text, p_thread text, p_operation_id text)
returns jsonb language sql security definer set search_path = pg_catalog as $$
  select jsonb_build_object('operation_id', r.operation_id, 'version', r.applied_version, 'current_version', c.revision::text)
    from public.atlas_agent_write_receipts r join public.atlas_agent_conversations c
      on c.account_id = r.account_id and c.thread_id = r.thread_id
    where r.account_id = p_account and r.thread_id = p_thread and r.operation_id = p_operation_id
      and r.applied_version is not null and c.deleted_at is null and c.last_activity_at > now() - interval '30 days';
$$;
revoke all on function public.atlas_agent_put_with_receipt(text,text,text,text,text,text,text) from public, anon, authenticated;
revoke all on function public.atlas_agent_get_write_receipt(text,text,text) from public, anon, authenticated;
grant execute on function public.atlas_agent_put_with_receipt(text,text,text,text,text,text,text) to service_role;
grant execute on function public.atlas_agent_get_write_receipt(text,text,text) to service_role;
