import { describe, expect, it } from 'vitest';
import { classifyOfflineOpError, offlineQueueIdentityProblemFor } from '../lib/offlineInventoryClient';
import { flushOfflineInventoryRows, type QueuedOfflineInventoryOp } from '../lib/offlineCatalog';

describe('Part 3 — web offline inventory error classification & conflict handling', () => {
  it('classifies 409 COUNT_CONFLICT as a visible conflict (never retryable)', () => {
    const outcome = classifyOfflineOpError({
      status: 409,
      code: 'COUNT_CONFLICT',
      message: 'Conflit de révision',
      body: {
        code: 'COUNT_CONFLICT',
        current_quantity: 17,
        current_revision: 4,
        product_total: 22,
      },
    });
    expect(outcome).toEqual({
      kind: 'conflict',
      current_quantity: 17,
      current_revision: 4,
      product_total: 22,
      message: 'Conflit de révision',
    });
  });

  it('classifies other 4xx errors as terminal (not retried) and 5xx/network as retryable', () => {
    const term = classifyOfflineOpError({
      status: 400,
      code: 'QTY_INVALID',
      message: 'Quantité invalide',
    });
    expect(term).toEqual({
      kind: 'terminal_error',
      status: 400,
      code: 'QTY_INVALID',
      message: 'Quantité invalide',
    });

    const retry = classifyOfflineOpError({
      status: 503,
      message: 'Service indisponible',
    });
    expect(retry.kind).toBe('retryable_error');

    const rateLimited = classifyOfflineOpError({ status: 429, code: 'RATE_LIMITED', message: 'Réessayez plus tard' });
    expect(rateLimited.kind).toBe('retryable_error');
    const authExpired = classifyOfflineOpError({ status: 401, code: 'UNAUTHORIZED', message: 'Session expirée' });
    expect(authExpired.kind).toBe('retryable_error');
    const revisionConflict = classifyOfflineOpError({
      status: 409,
      code: 'REVISION_CONFLICT',
      body: { current_quantity: 8, current_revision: 6, product_total: 14 },
    });
    expect(revisionConflict).toMatchObject({ kind: 'conflict', current_quantity: 8, current_revision: 6, product_total: 14 });

    const net = classifyOfflineOpError(new Error('Pas de connexion réseau'));
    expect(net.kind).toBe('retryable_error');
  });
});

describe('offline inventory queue ownership binding', () => {
  const source = { actor_username: 'Alice', source_api_base: 'https://stock.example.test/' };

  it('allows only the originating user and API origin to replay', () => {
    expect(offlineQueueIdentityProblemFor(source, 'alice', 'https://stock.example.test')).toBeNull();
    expect(offlineQueueIdentityProblemFor(source, 'bob', 'https://stock.example.test')).toContain('compte Alice');
    expect(offlineQueueIdentityProblemFor(source, 'alice', 'https://other.example.test')).toContain('serveur');
  });

  it('blocks legacy queue rows without source metadata', () => {
    expect(offlineQueueIdentityProblemFor({}, 'alice', 'https://stock.example.test')).toContain('sans identité source');
  });
});

describe('offline inventory FIFO flush without IndexedDB', () => {
  const operation = (seq: number, status: QueuedOfflineInventoryOp['status'] = 'pending'): QueuedOfflineInventoryOp => ({
    seq,
    operation_id: `operation-${seq}`,
    kind: 'receive',
    product_id: 10,
    location_id: 1,
    quantity_delta: 2,
    client_occurred_at: '2026-12-11T00:00:00.000Z',
    status,
  });

  it('stops on a conflict and counts every later pending operation', async () => {
    const sent: number[] = [];
    const updated: QueuedOfflineInventoryOp[] = [];
    const result = await flushOfflineInventoryRows(
      [operation(1), operation(2), operation(3)],
      async (item) => {
        sent.push(item.seq!);
        return { kind: 'conflict', current_quantity: 5, current_revision: 7, message: 'Révision modifiée' };
      },
      { remove: async () => {}, update: async (item) => { updated.push(item); } },
    );
    expect(result).toEqual({ applied: 0, conflicts: 1, failed: 0, blocked: 0, remaining: 2 });
    expect(sent).toEqual([1]);
    expect(updated[0]).toMatchObject({ status: 'conflict', conflict: { current_quantity: 5, current_revision: 7 } });
  });

  it('catches thrown senders and preserves every unsent operation for retry', async () => {
    const sent: number[] = [];
    const result = await flushOfflineInventoryRows(
      [operation(1), operation(2), operation(3)],
      async (item) => { sent.push(item.seq!); throw new Error('network timeout'); },
      { remove: async () => {}, update: async () => {} },
    );
    expect(result).toEqual({ applied: 0, conflicts: 0, failed: 0, blocked: 0, remaining: 3 });
    expect(sent).toEqual([1]);
  });

  it('does not let operations after a terminal failure overtake it', async () => {
    const sent: number[] = [];
    const updated: QueuedOfflineInventoryOp[] = [];
    const result = await flushOfflineInventoryRows(
      [operation(1), operation(2), operation(3)],
      async (item) => {
        sent.push(item.seq!);
        return { kind: 'terminal_error', status: 400, code: 'QTY_INVALID', message: 'Quantité invalide' };
      },
      { remove: async () => {}, update: async (item) => { updated.push(item); } },
    );
    expect(result).toEqual({ applied: 0, conflicts: 0, failed: 1, blocked: 0, remaining: 2 });
    expect(sent).toEqual([1]);
    expect(updated[0]).toMatchObject({ status: 'failed', error_message: 'Quantité invalide' });
  });

  it('blocks a queue on an identity mismatch, then can resume it under its original context', async () => {
    const sent: number[] = [];
    const updated: QueuedOfflineInventoryOp[] = [];
    const blocked = operation(1, 'blocked');
    const later = operation(2);
    const blockedResult = await flushOfflineInventoryRows(
      [blocked, later],
      async (item) => { sent.push(item.seq!); return { kind: 'blocked', message: 'Compte ou serveur différent' }; },
      { remove: async () => {}, update: async (item) => { updated.push(item); } },
    );
    expect(blockedResult).toEqual({ applied: 0, conflicts: 0, failed: 0, blocked: 1, remaining: 1 });
    expect(sent).toEqual([1]);
    expect(updated[0]).toMatchObject({ status: 'blocked', error_message: 'Compte ou serveur différent' });

    const removed: number[] = [];
    const resumed = await flushOfflineInventoryRows(
      [updated[0], later],
      async (item) => { sent.push(item.seq!); return { kind: 'applied', data: {} }; },
      { remove: async (seq) => { removed.push(seq); }, update: async (item) => { updated.push(item); } },
    );
    expect(resumed).toEqual({ applied: 2, conflicts: 0, failed: 0, blocked: 0, remaining: 0 });
    expect(sent).toEqual([1, 1, 2]);
    expect(removed).toEqual([1, 2]);
  });
});
