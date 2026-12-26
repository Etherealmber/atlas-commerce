import { api, getBase } from '../api';
import { isStrictOfflineMode } from './offlineMode';
import { getUsername } from '../auth';
import {
  enqueueOfflineInventoryOp,
  flushOfflineInventoryOps,
  flushOfflineInventoryOpsLocked,
  listOfflineInventoryOps,
  withOfflineInventoryLock,
  updateCachedProductPlacement,
  updateCachedProductStock,
  isOnline,
  newOperationUuid,
  type OfflineOpSendOutcome,
  type QueuedOfflineInventoryOp,
} from './offlineCatalog';

export function classifyOfflineOpError(err: any): OfflineOpSendOutcome {
  const status = Number(err?.status || 0);
  const code = String(err?.code || err?.body?.code || '');
  const message = String(err?.message || err?.body?.error || 'Erreur lors de la synchronisation.');

  if (status === 409 && (code === 'COUNT_CONFLICT' || code === 'REVISION_CONFLICT')) {
    const body = err?.body || {};
    const current_quantity = Number(body.current_quantity ?? body?.data?.current_quantity ?? 0);
    const current_revision = Number(body.current_revision ?? body?.data?.current_revision ?? 0);
    const product_total = body.product_total ?? body?.data?.product_total;
    return {
      kind: 'conflict',
      current_quantity,
      current_revision,
      product_total: product_total !== undefined ? Number(product_total) : undefined,
      message,
    };
  }

  if ([401, 408, 425, 429].includes(status) || status >= 500 || status <= 0) {
    return { kind: 'retryable_error', message };
  }

  if (status >= 400 && status < 500) {
    return { kind: 'terminal_error', status, code, message };
  }

  return { kind: 'retryable_error', message };
}

async function updateInventoryCache(
  productId: number,
  locationId: number,
  snapshot: { quantity?: unknown; revision?: unknown; productTotal?: unknown },
): Promise<void> {
  const quantity = Number(snapshot.quantity);
  const revision = Number(snapshot.revision);
  const productTotal = Number(snapshot.productTotal);
  const writes: Promise<unknown>[] = [];
  if (Number.isFinite(quantity) && Number.isInteger(revision) && revision >= 0) {
    writes.push(updateCachedProductPlacement(productId, locationId, quantity, revision));
  }
  if (Number.isFinite(productTotal)) writes.push(updateCachedProductStock(productId, productTotal));
  await Promise.allSettled(writes);
}

function normalizedOrigin(value: string): string {
  const fallback = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
  try { return new URL(value || fallback, fallback).origin.toLowerCase(); }
  catch { return ''; }
}

export function offlineQueueIdentityProblemFor(
  op: Pick<QueuedOfflineInventoryOp, 'actor_username' | 'source_api_base'>,
  currentUsername: string,
  currentApiBase: string,
): string | null {
  const sourceUsername = String(op.actor_username || '').trim().toLowerCase();
  const activeUsername = String(currentUsername || '').trim().toLowerCase();
  const rawSourceBase = String(op.source_api_base || '').trim();
  const sourceOrigin = rawSourceBase ? normalizedOrigin(rawSourceBase) : '';
  const activeOrigin = normalizedOrigin(currentApiBase);
  if (!sourceUsername || !sourceOrigin) {
    return 'Ancienne opération sans identité source vérifiable — vérifiez-la puis retirez-la avant de poursuivre.';
  }
  if (sourceUsername !== activeUsername || sourceOrigin !== activeOrigin) {
    return `Cette opération appartient au compte ${op.actor_username} sur un autre contexte serveur. Reconnectez-vous au compte et serveur d’origine, ou retirez-la.`;
  }
  return null;
}

function offlineQueueIdentityProblem(op: QueuedOfflineInventoryOp): string | null {
  return offlineQueueIdentityProblemFor(op, getUsername(), getBase());
}

async function sendQueuedOpViaApi(op: QueuedOfflineInventoryOp): Promise<OfflineOpSendOutcome> {
  const identityProblem = offlineQueueIdentityProblem(op);
  if (identityProblem) return { kind: 'blocked', message: identityProblem };
  try {
    const res = await api.postOfflineInventoryOp(
      {
        operation_id: op.operation_id,
        kind: op.kind,
        product_id: op.product_id,
        location_id: op.location_id,
        quantity_delta: op.quantity_delta,
        counted_quantity: op.counted_quantity,
        observed_quantity: op.observed_quantity,
        observed_revision: op.observed_revision,
        note: op.note,
        client_occurred_at: op.client_occurred_at,
      },
      op.operation_id,
    );
    const data = (res as any)?.data;
    await updateInventoryCache(op.product_id, op.location_id, {
      quantity: data?.new_quantity,
      revision: data?.revision,
      productTotal: data?.product_total,
    });
    return { kind: 'applied', data };
  } catch (err: any) {
    const outcome = classifyOfflineOpError(err);
    if (outcome.kind === 'conflict') {
      await updateInventoryCache(op.product_id, op.location_id, {
        quantity: outcome.current_quantity,
        revision: outcome.current_revision,
        productTotal: outcome.product_total,
      });
    }
    return outcome;
  }
}

export async function executeOrQueueOfflineInventoryOp(input: {
  kind: 'receive' | 'issue' | 'count';
  product_id: number;
  location_id: number;
  quantity_delta?: number;
  counted_quantity?: number;
  observed_quantity?: number;
  observed_revision?: number;
  note?: string;
  product_name?: string;
  location_name?: string;
}): Promise<
  | { state: 'applied'; data: any }
  | { state: 'queued'; operation_id: string }
  | { state: 'conflict'; current_quantity: number; current_revision: number; product_total?: number; message: string }
> {
  return withOfflineInventoryLock(async () => {
  const operation_id = newOperationUuid();
  const client_occurred_at = new Date().toISOString();
  const durableInput = {
    ...input,
    actor_username: getUsername().trim().toLowerCase(),
    source_api_base: getBase() || (typeof window !== 'undefined' ? window.location.origin : ''),
  };
  const hasPlacementSnapshot = Number.isFinite(input.observed_quantity)
    && Number.isInteger(input.observed_revision)
    && Number(input.observed_revision) >= 0;

  // Drain older rows first while holding the same origin-wide lock used by replay.
  // If the head cannot be applied, this operation must join the tail, not overtake it.
  const strictOffline = isStrictOfflineMode();
  if (!strictOffline && isOnline()) await flushOfflineInventoryOpsLocked(sendQueuedOpViaApi);
  const hasEarlierRows = (await listOfflineInventoryOps()).length > 0;
  if (strictOffline || !isOnline() || hasEarlierRows) {
    if (!hasPlacementSnapshot) throw new Error('Stock/révision non mis en cache pour ce produit. Reconnectez-vous avant le mouvement.');
    await enqueueOfflineInventoryOp({
      ...durableInput,
      operation_id,
      client_occurred_at,
    });
    return { state: 'queued', operation_id };
  }

  try {
    const res = await api.postOfflineInventoryOp(
      {
        operation_id,
        kind: input.kind,
        product_id: input.product_id,
        location_id: input.location_id,
        quantity_delta: input.quantity_delta,
        counted_quantity: input.counted_quantity,
        observed_quantity: input.observed_quantity,
        observed_revision: input.observed_revision,
        note: input.note,
        client_occurred_at,
      },
      operation_id,
    );
    const data = (res as any)?.data;
    await updateInventoryCache(input.product_id, input.location_id, {
      quantity: data?.new_quantity,
      revision: data?.revision,
      productTotal: data?.product_total,
    });
    return { state: 'applied', data };
  } catch (err: any) {
    const outcome = classifyOfflineOpError(err);
    if (outcome.kind === 'conflict') {
      await updateInventoryCache(input.product_id, input.location_id, {
        quantity: outcome.current_quantity,
        revision: outcome.current_revision,
        productTotal: outcome.product_total,
      });
      return {
        state: 'conflict',
        current_quantity: outcome.current_quantity,
        current_revision: outcome.current_revision,
        product_total: outcome.product_total,
        message: outcome.message,
      };
    }
    if (outcome.kind === 'terminal_error') {
      throw new Error(outcome.message, { cause: err });
    }
    // 5xx or transient network error -> queue in IndexedDB with SAME operation_id for FIFO retry
    if (!hasPlacementSnapshot) throw new Error('Impossible de mettre en file : le stock/révision de cet emplacement n’a pas été mis en cache.', { cause: err });
    await enqueueOfflineInventoryOp({
      ...durableInput,
      operation_id,
      client_occurred_at,
    });
    return { state: 'queued', operation_id };
  }
  });
}

export async function replayOfflineInventoryQueue() {
  if (isStrictOfflineMode()) {
    const rows = await listOfflineInventoryOps();
    return {
      applied: 0,
      conflicts: rows.filter((row) => row.status === 'conflict').length,
      failed: rows.filter((row) => row.status === 'failed').length,
      blocked: rows.filter((row) => row.status === 'blocked').length,
      remaining: rows.filter((row) => row.status === 'pending').length,
    };
  }
  return flushOfflineInventoryOps(sendQueuedOpViaApi);
}
