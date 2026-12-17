const _localSchemaOnce = new Set<string>();

import { shadowInventoryMovement } from '../lib/rustShadowDiagnostics';
import { scopedKey } from '../lib/dataScope';
import type { AtlasApp } from './types';
import { withInventoryActors } from '../lib/inventory-actors';
import { withMovementCreators } from '../lib/documentCreators';
import { normalizeInventoryRole } from '../lib/inventory-policy';
import {
  buildPlacementGuardedIdempotencyInsertStmt,
  buildPlacementRevisionCasStmt,
  ensureOfflineOpsSchema,
  hashCanonicalPayload,
  resolveAccountIdFromContext,
  scheduleOfflineIdempotencyPurge,
  withIdempotency,
  withReplayedFlag,
  type IdempotentHandlerResult,
} from '../lib/idempotency';
import { ensureStockLocations, getDefaultLocationId } from './inventoryOps';
import { afterBusinessMutation } from '../lib/delete-coord';

async function ensureStockMovementsTable(db: D1Database): Promise<void> {
  if (_localSchemaOnce.has(scopedKey('ensureStockMovementsTable'))) return;
  _localSchemaOnce.add(scopedKey('ensureStockMovementsTable'));
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      type TEXT DEFAULT '',
      quantity REAL DEFAULT 0,
      previous_quantity REAL DEFAULT 0,
      new_quantity REAL DEFAULT 0,
      reason TEXT DEFAULT '',
      reference TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    )
    .run();
}

interface StockRoutesDeps {
  requireFloorStock?: (c: any) => { ok: true; username: string; role: string } | { ok: false; response: Response };
  sessionUserFromHeader?: (authHeader?: string) => { username?: string; role?: string; account_id?: string };
  dispatchWebhook?: (env: any, ctx: any, event: string, payload: any) => Promise<void>;
}

type OfflineOpName = 'receive' | 'issue' | 'count';

interface OfflineOpInput {
  op?: string;
  product_id?: string | number;
  location_id?: string | number;
  quantity?: number;
  counted_on_hand?: number;
  expected_revision?: number;
  idempotency_key?: string;
  client_ts?: string;
  reason?: string;
  reference?: string;
}

interface OfflineOpResult {
  op: string;
  idempotency_key: string;
  status: 'applied' | 'replayed' | 'conflict' | 'rejected';
  http: number;
  revision?: number;
  quantity?: number;
  current_quantity?: number;
  code?: string;
  message: string;
}

interface SingleOfflineOpInput {
  operation_id?: string;
  kind?: string;
  product_id?: number | string;
  location_id?: number | string;
  quantity_delta?: number;
  counted_quantity?: number;
  observed_quantity?: number;
  observed_revision?: number;
  note?: string;
  client_occurred_at?: string;
  device_id?: string;
}

function opCanonicalBody(op: OfflineOpInput) {
  return {
    op: String(op.op || '').trim().toLowerCase(),
    product_id: op.product_id != null ? String(op.product_id).trim() : '',
    location_id: op.location_id != null ? String(op.location_id).trim() : '',
    quantity: op.quantity != null ? Number(op.quantity) : null,
    counted_on_hand: op.counted_on_hand != null ? Number(op.counted_on_hand) : null,
    expected_revision: op.expected_revision != null ? Number(op.expected_revision) : null,
    reason: op.reason != null ? String(op.reason) : '',
    reference: op.reference != null ? String(op.reference) : '',
  };
}

function parseStrictIntId(v: unknown): number | null {
  if (typeof v === 'number') {
    return Number.isInteger(v) && v > 0 ? v : null;
  }
  if (typeof v === 'string') {
    const t = v.trim();
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

/** Stock read APIs (movements) + offline-operations contract. */
export function registerStockReadRoutes(app: AtlasApp, deps?: StockRoutesDeps): void {
  app.get('/api/products/:id/movements', async (c) => {
    await ensureStockMovementsTable(c.env.DB);
    const id = c.req.param('id');
    const full = c.req.query('full') === '1' || c.req.query('all') === '1';
    const limit = Math.min(full ? 2000 : 200, Math.max(1, Number(c.req.query('limit') || (full ? 500 : 50))));
    const offset = Math.max(0, Number(c.req.query('offset') || 0));
    const windowSql = full ? '' : `AND datetime(created_at) >= datetime('now', '-90 days')`;
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM stock_movements
       WHERE product_id = ?
         ${windowSql}
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
      .bind(id, limit, offset)
      .all();
    return c.json({
      success: true,
      data: (await withMovementCreators(c.env.DB, (results || []) as any[])).map((row: any) => withInventoryActors(row)),
      meta: {
        product_id: Number(id),
        limit,
        offset,
        count: results?.length || 0,
        window: full ? 'all' : '90d',
      },
    });
  });

  app.get('/api/stock/movements', async (c) => {
    await ensureStockMovementsTable(c.env.DB);
    const productId = c.req.query('product_id');
    const type = c.req.query('type');
    const q = String(c.req.query('q') || '').trim();
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)));
    const offset = Math.max(0, Number(c.req.query('offset') || 0));
    const clauses: string[] = [];
    const binds: any[] = [];
    if (productId) {
      clauses.push('product_id = ?');
      binds.push(productId);
    }
    if (type) {
      clauses.push('type = ?');
      binds.push(type);
    }
    if (q) {
      clauses.push('(reason LIKE ? OR reference LIKE ?)');
      binds.push(`%${q}%`, `%${q}%`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM stock_movements ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
      .bind(...binds, limit, offset)
      .all();
    return c.json({
      success: true,
      data: (await withMovementCreators(c.env.DB, (results || []) as any[])).map((row: any) => withInventoryActors(row)),
      meta: { limit, offset, count: results?.length || 0 },
    });
  });

  app.post('/api/inventory/offline-operations', async (c) => {
    const session = deps?.sessionUserFromHeader?.(c.req.header('Authorization')) || {};
    const gate = deps?.requireFloorStock
      ? deps.requireFloorStock(c)
      : { ok: true as const, username: session.username || 'user', role: normalizeInventoryRole(session.role || 'user') };
    if (!gate.ok) return gate.response;

    // Enforce stock-role policy from inventory-policy.ts: 'user' operator cannot mutate inventory directly
    const normalizedRole = normalizeInventoryRole(gate.role);
    if (!['owner', 'admin', 'secretaire', 'stock'].includes(normalizedRole)) {
      return c.json({ success: false, code: 'FORBIDDEN_ROLE', error: 'Rôle insuffisant pour cette opération.' }, 403);
    }

    const accountId = resolveAccountIdFromContext(c, (session as any)?.account_id);
    const rawBody = (await c.req.json().catch(() => null)) as any;

    if (!rawBody || typeof rawBody !== 'object') {
      return c.json({ success: false, code: 'QTY_INVALID', error: 'Corps JSON requis.' }, 400);
    }

    // ------------------------------------------------------------------
    // Mode A (Android PR #127 single-operation contract):
    // body has no `operations` array -> requires Idempotency-Key header
    // ------------------------------------------------------------------
    if (!Array.isArray(rawBody.operations)) {
      const body = rawBody as SingleOfflineOpInput;
      const deviceId = String(c.req.header('X-Device-Id') || body.device_id || 'android').trim().slice(0, 128) || 'android';

      let webhookEvent: { event: string; payload: any } | null = null;
      const resp = await withIdempotency(c, {
        kind: 'offline-operation',
        accountId,
        deviceId,
        payload: body,
        handler: async ({ key, requestHash }) => {
          const opId = String(body.operation_id || '').trim();
          if (!opId || opId !== key) {
            return {
              status: 400,
              persist: false,
              body: {
                success: false,
                code: 'OPERATION_ID_MISMATCH',
                error: 'operation_id doit correspondre à l’en-tête Idempotency-Key.',
              },
            };
          }

          const kind = String(body.kind || '').trim().toLowerCase() as OfflineOpName;
          if (kind !== 'receive' && kind !== 'issue' && kind !== 'count') {
            return {
              status: 400,
              persist: false,
              body: {
                success: false,
                code: 'QTY_INVALID',
                error: 'kind doit être receive, issue ou count.',
              },
            };
          }

          const db = c.env.DB;
          await ensureStockLocations(db);
          await ensureOfflineOpsSchema(db);

          // Integer location_id ONLY (never `code`)
          const locId = parseStrictIntId(body.location_id);
          if (!locId) {
            return {
              status: 404,
              persist: false,
              body: {
                success: false,
                code: 'LOCATION_NOT_FOUND',
                error: 'Emplacement introuvable (location_id entier obligatoire).',
              },
            };
          }

          const locRow = (await db
            .prepare(`SELECT * FROM stock_locations WHERE id = ?`)
            .bind(locId)
            .first()) as any;
          if (
            !locRow ||
            Number(locRow.is_active ?? 1) !== 1 ||
            (locRow.account_id && String(locRow.account_id) !== 'default' && String(locRow.account_id) !== accountId)
          ) {
            return {
              status: 404,
              persist: false,
              body: {
                success: false,
                code: 'LOCATION_NOT_FOUND',
                error: 'Emplacement introuvable ou inactif.',
              },
            };
          }

          const prodId = parseStrictIntId(body.product_id);
          if (!prodId) {
            return {
              status: 404,
              persist: false,
              body: {
                success: false,
                code: 'PRODUCT_NOT_FOUND',
                error: 'Produit introuvable.',
              },
            };
          }
          const prodRow = (await db
            .prepare(`SELECT id, name, COALESCE(stock_quantity, 0) AS stock_quantity, COALESCE(track_inventory, 1) AS track_inventory FROM products WHERE id = ?`)
            .bind(prodId)
            .first()) as any;
          if (!prodRow) {
            return {
              status: 404,
              persist: false,
              body: {
                success: false,
                code: 'PRODUCT_NOT_FOUND',
                error: 'Produit introuvable.',
              },
            };
          }

          // Check negative stock policy on company_settings if column exists
          let allowNegative = false;
          try {
            const cfg = (await db.prepare(`SELECT * FROM company_settings WHERE id = 1`).first()) as any;
            allowNegative = Number(cfg?.allow_negative_stock || 0) === 1;
          } catch {
            allowNegative = false;
          }

          // Read the placement revision before any quantity snapshots. The CAS below
          // will reject the operation if inventory changes while these reads run.
          const revRow = (await db
            .prepare(`SELECT revision FROM stock_location_revisions WHERE product_id = ? AND location_id = ?`)
            .bind(prodId, locId)
            .first()) as { revision: number } | null;
          const currentRev = revRow ? Number(revRow.revision) : 0;

          // Seed unallocated product stock onto default location if product has no placement rows yet
          const locCountRow = (await db
            .prepare(`SELECT COUNT(*) AS c FROM stock_location_qty WHERE product_id = ?`)
            .bind(prodId)
            .first()) as { c: number } | null;
          let seededDefaultQty = 0;
          let seededLocId = 0;
          if (!Number(locCountRow?.c || 0) && Number(prodRow.stock_quantity || 0) > 0) {
            seededLocId = (await getDefaultLocationId(db)) || locId;
            seededDefaultQty = Number(prodRow.stock_quantity || 0);
          }

          const qtyRow = (await db
            .prepare(`SELECT quantity FROM stock_location_qty WHERE location_id = ? AND product_id = ?`)
            .bind(locId, prodId)
            .first()) as { quantity: number } | null;
          const prevLocQty = qtyRow ? Number(qtyRow.quantity || 0) : seededLocId === locId ? seededDefaultQty : 0;

          const sumRow = (await db
            .prepare(`SELECT COALESCE(SUM(quantity), 0) AS s FROM stock_location_qty WHERE product_id = ?`)
            .bind(prodId)
            .first()) as { s: number } | null;
          const currentPlacementSum = Number(locCountRow?.c || 0) > 0 ? Number(sumRow?.s || 0) : Number(prodRow.stock_quantity || 0);

          let delta = 0;
          let newLocQty = prevLocQty;
          let movementType = 'adjustment';
          let shadowQuantity = 0;
          let shadowObserved = 0;
          const noteText = String(body.note || '').trim().slice(0, 200);
          let reason = noteText;

          if (kind === 'receive') {
            const qDelta = Number(body.quantity_delta);
            shadowQuantity = qDelta;
            if (!Number.isFinite(qDelta) || qDelta <= 0) {
              shadowInventoryMovement(c.env, { previous: prevLocQty, revision: currentRev, allowNegative, kind: 0, quantity: qDelta, observed: 0 }, { status: 1 });
              return {
                status: 400,
                persist: false,
                body: { success: false, code: 'QTY_INVALID', error: 'quantity_delta doit être > 0.' },
              };
            }
            delta = qDelta;
            newLocQty = prevLocQty + delta;
            movementType = 'in';
            reason = reason || `Réception hors-ligne (${locRow.name})`;
          } else if (kind === 'issue') {
            const qDelta = Number(body.quantity_delta);
            shadowQuantity = qDelta;
            if (!Number.isFinite(qDelta) || qDelta <= 0) {
              shadowInventoryMovement(c.env, { previous: prevLocQty, revision: currentRev, allowNegative, kind: 1, quantity: qDelta, observed: 0 }, { status: 1 });
              return {
                status: 400,
                persist: false,
                body: { success: false, code: 'QTY_INVALID', error: 'quantity_delta doit être > 0.' },
              };
            }
            if (!allowNegative && prevLocQty - qDelta < -1e-9) {
              shadowInventoryMovement(c.env, { previous: prevLocQty, revision: currentRev, allowNegative, kind: 1, quantity: qDelta, observed: 0 }, { status: 2 });
              return {
                status: 400,
                persist: false,
                body: {
                  success: false,
                  code: 'QTY_INVALID',
                  error: `Stock insuffisant sur ${locRow.name} (disponible : ${prevLocQty}, demandé : ${qDelta}).`,
                },
              };
            }
            delta = -qDelta;
            newLocQty = allowNegative ? prevLocQty + delta : Math.max(0, prevLocQty + delta);
            movementType = 'out';
            reason = reason || `Sortie hors-ligne (${locRow.name})`;
          } else {
            const counted = Number(body.counted_quantity);
            shadowQuantity = counted;
            if (!Number.isFinite(counted) || counted < 0) {
              shadowInventoryMovement(c.env, { previous: prevLocQty, revision: currentRev, allowNegative, kind: 2, quantity: counted, observed: 0 }, { status: 1 });
              return {
                status: 400,
                persist: false,
                body: { success: false, code: 'QTY_INVALID', error: 'counted_quantity doit être >= 0.' },
              };
            }
            const obsRev = body.observed_revision === undefined || body.observed_revision === null
              ? NaN
              : Number(body.observed_revision);
            if (!Number.isInteger(obsRev) || obsRev < 0) {
              return {
                status: 400,
                persist: false,
                body: { success: false, code: 'QTY_INVALID', error: 'observed_revision entier requis.' },
              };
            }
            shadowObserved = obsRev;
            if (obsRev !== currentRev) {
              shadowInventoryMovement(c.env, { previous: prevLocQty, revision: currentRev, allowNegative, kind: 2, quantity: counted, observed: obsRev }, { status: 3 });
              return {
                status: 409,
                persist: false,
                body: {
                  success: false,
                  code: 'COUNT_CONFLICT',
                  current_quantity: prevLocQty,
                  current_revision: currentRev,
                  product_total: currentPlacementSum,
                  data: {
                    current_quantity: prevLocQty,
                    current_revision: currentRev,
                    product_total: currentPlacementSum,
                  },
                  error: `Conflit de révision : observée ${obsRev}, actuelle ${currentRev}.`,
                },
              };
            }
            delta = counted - prevLocQty;
            newLocQty = counted;
            movementType = 'cycle-count';
            reason = reason || `Comptage hors-ligne ${prevLocQty}→${counted} (${locRow.name})`;
          }

          shadowInventoryMovement(c.env, { previous: prevLocQty, revision: currentRev, allowNegative, kind: kind === 'receive' ? 0 : kind === 'issue' ? 1 : 2, quantity: shadowQuantity, observed: shadowObserved }, { status: 0, delta, quantity: newLocQty });

          const newProductTotal = allowNegative
            ? currentPlacementSum + delta
            : Math.max(0, currentPlacementSum + delta);
          const nextRev = currentRev + 1;
          const appliedAt = new Date().toISOString();
          const clientOccurredAt = String(body.client_occurred_at || appliedAt).slice(0, 64);
          const mutationToken = crypto.randomUUID();
          const casGuard = `EXISTS (
            SELECT 1 FROM stock_location_revisions
            WHERE product_id = ? AND location_id = ? AND revision = ? AND last_mutation_token = ?
          )`;
          const guardParams = [prodId, locId, nextRev, mutationToken];
          const stmts: D1PreparedStatement[] = [
            buildPlacementRevisionCasStmt(db, {
              productId: prodId,
              locationId: locId,
              expectedRevision: currentRev,
              mutationToken,
              accountId,
              idempotencyKey: key,
            }),
          ];

          if (seededDefaultQty > 0 && seededLocId > 0) {
            stmts.push(
              db.prepare(
                `INSERT OR IGNORE INTO stock_location_qty (location_id, product_id, quantity)
                 SELECT ?, ?, ? WHERE ${casGuard}`,
              ).bind(seededLocId, prodId, seededDefaultQty, ...guardParams),
            );
          }
          stmts.push(
            db.prepare(
              `INSERT INTO stock_location_qty (location_id, product_id, quantity)
               SELECT ?, ?, ? WHERE ${casGuard}
               ON CONFLICT(location_id, product_id) DO UPDATE SET quantity = excluded.quantity`,
            ).bind(locId, prodId, newLocQty, ...guardParams),
            db.prepare(
              `UPDATE products SET stock_quantity = (
                 SELECT COALESCE(SUM(quantity), 0) FROM stock_location_qty WHERE product_id = ?
               ), updated_at = datetime('now')
               WHERE id = ? AND ${casGuard}`,
            ).bind(prodId, prodId, ...guardParams),
          );

          const responseData = {
            operation_id: opId,
            kind,
            product_id: prodId,
            location_id: locId,
            previous_quantity: prevLocQty,
            new_quantity: newLocQty,
            product_total: newProductTotal,
            movement_id: 0,
            revision: nextRev,
            applied_at: appliedAt,
            replayed: false,
          };
          const responseBody = { success: true, data: responseData };
          const responseJson = JSON.stringify(responseBody);

          stmts.push(
            db.prepare(
              `INSERT INTO stock_movements (product_id, type, quantity, previous_quantity, new_quantity, reason, reference, created_by, location_id, device_id, client_ts, client_occurred_at)
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${casGuard}`,
            ).bind(
              prodId,
              movementType,
              delta,
              prevLocQty,
              newLocQty,
              reason,
              `offline:${opId}`,
              gate.username || 'user',
              String(locId),
              deviceId,
              clientOccurredAt,
              clientOccurredAt,
              ...guardParams,
            ),
            buildPlacementGuardedIdempotencyInsertStmt(db, {
              key,
              accountId,
              deviceId,
              kind: 'offline-operation',
              op: 'offline-operation',
              requestHash,
              status: 200,
              responseJson,
              createdAt: appliedAt,
              productId: prodId,
              locationId: locId,
              revision: nextRev,
              mutationToken,
              productTotalProductId: prodId,
            }),
          );
          stmts.push(
            db.prepare(
              `UPDATE offline_idempotency
               SET response = json_set(response, '$.data.movement_id', COALESCE((
                 SELECT MAX(id) FROM stock_movements
                 WHERE product_id = ? AND type = ? AND reference = ? AND location_id = ? AND device_id = ? AND client_occurred_at = ?
               ), 0))
               WHERE account_id = ? AND key = ? AND ${casGuard}`,
            ).bind(
              prodId,
              movementType,
              `offline:${opId}`,
              String(locId),
              deviceId,
              clientOccurredAt,
              accountId,
              key,
              ...guardParams,
            ),
          );

          webhookEvent = {
            event: kind === 'receive' ? 'stock.receive' : kind === 'count' ? 'stock.count' : 'stock.issue',
            payload: {
              product_id: prodId,
              location_id: locId,
              quantity: kind === 'count' ? newLocQty : delta,
              by: gate.username,
              operation_id: opId,
            },
          };

          return {
            status: 200,
            persist: false,
            body: responseBody,
            statements: stmts,
            afterBatch: async (batchResults) => {
              if (Number(batchResults[0]?.meta?.changes || 0) === 1) {
                const stored = (await db.prepare(
                  `SELECT status, response FROM offline_idempotency WHERE account_id = ? AND key = ?`,
                ).bind(accountId, key).first()) as { status: number; response: string } | null;
                if (stored) {
                  return new Response(stored.response, {
                    status: Number(stored.status || 200),
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                  });
                }
                return new Response(JSON.stringify({
                  success: false,
                  code: 'IDEMPOTENCY_PERSIST_FAILED',
                  error: 'Le mouvement a été appliqué, mais son reçu idempotent est indisponible.',
                }), { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
              }

              const concurrent = (await db.prepare(
                `SELECT request_hash, status, response FROM offline_idempotency WHERE account_id = ? AND key = ?`,
              ).bind(accountId, key).first()) as { request_hash: string; status: number; response: string } | null;
              if (concurrent) {
                if (concurrent.request_hash !== requestHash) {
                  return new Response(JSON.stringify({
                    success: false,
                    code: 'IDEMPOTENCY_KEY_REUSED',
                    error: 'Clé d’idempotence déjà utilisée avec une charge différente.',
                  }), { status: 409, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
                }
                return new Response(withReplayedFlag(concurrent.response), {
                  status: Number(concurrent.status || 200),
                  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Idempotent-Replay': 'true' },
                });
              }

              const [qtyRowNow, revisionRowNow, totalRowNow] = await Promise.all([
                db.prepare(`SELECT quantity FROM stock_location_qty WHERE product_id = ? AND location_id = ?`).bind(prodId, locId).first(),
                db.prepare(`SELECT revision FROM stock_location_revisions WHERE product_id = ? AND location_id = ?`).bind(prodId, locId).first(),
                db.prepare(`SELECT stock_quantity FROM products WHERE id = ?`).bind(prodId).first(),
              ]) as [any, any, any];
              const currentQuantity = Number(qtyRowNow?.quantity || 0);
              const actualRevision = Number(revisionRowNow?.revision || 0);
              const productTotal = Number(totalRowNow?.stock_quantity || 0);
              const conflictCode = kind === 'count' ? 'COUNT_CONFLICT' : 'REVISION_CONFLICT';
              const conflictBody = {
                success: false,
                code: conflictCode,
                current_quantity: currentQuantity,
                current_revision: actualRevision,
                product_total: productTotal,
                data: {
                  current_quantity: currentQuantity,
                  current_revision: actualRevision,
                  product_total: productTotal,
                },
                error: `Conflit de révision : observée ${currentRev}, actuelle ${actualRevision}.`,
              };
              return new Response(JSON.stringify(conflictBody), {
                status: 409,
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
              });
            },
          };
        },
      });

      if (resp.status === 200 && !resp.headers.get('Idempotent-Replay')) {
        await afterBusinessMutation(c.env.CACHE, c.env);
        if (webhookEvent && deps?.dispatchWebhook) {
          let execCtx: any;
          try { execCtx = c.executionCtx; } catch { execCtx = undefined; }
          await deps.dispatchWebhook(c.env, execCtx, (webhookEvent as any).event, (webhookEvent as any).payload);
        }
      }
      return resp;
    }

    // ------------------------------------------------------------------
    // Mode B (Batch operations array compatibility mode)
    // ------------------------------------------------------------------
    if (rawBody.operations.length > 200) {
      return c.json(
        {
          success: false,
          code: 'TOO_MANY_OPERATIONS',
          error: 'Maximum 200 opérations par lot.',
        },
        400,
      );
    }

    const executeBatch = async (): Promise<IdempotentHandlerResult> => {
      const db = c.env.DB;
      await ensureStockLocations(db);
      await ensureOfflineOpsSchema(db);

      const batchDeviceId = String(rawBody.device_id || 'unknown').trim().slice(0, 128) || 'unknown';
      const batchClientTs = String(rawBody.client_ts || new Date().toISOString()).slice(0, 64);
      const results: OfflineOpResult[] = [];
      let anyApplied = false;

      for (const item of rawBody.operations || []) {
        const opName = String(item?.op || '').trim().toLowerCase() as OfflineOpName;
        const idemKey = String(item?.idempotency_key || '').trim();
        const opClientTs = String(item?.client_ts || batchClientTs).slice(0, 64);

        if (!idemKey) {
          results.push({
            op: opName || 'unknown',
            idempotency_key: '',
            status: 'rejected',
            http: 400,
            code: 'MISSING_IDEMPOTENCY_KEY',
            message: 'Clé idempotency_key obligatoire pour chaque opération.',
          });
          continue;
        }

        if (opName !== 'receive' && opName !== 'issue' && opName !== 'count') {
          results.push({
            op: opName || 'unknown',
            idempotency_key: idemKey,
            status: 'rejected',
            http: 400,
            code: 'INVALID_OP',
            message: 'Opération non supportée (attendu : receive, issue ou count).',
          });
          continue;
        }

        const canonical = opCanonicalBody(item);
        const opHash = await hashCanonicalPayload(canonical);

        const existingIdem = (await db
          .prepare(`SELECT request_hash, status, response FROM offline_idempotency WHERE account_id = ? AND key = ?`)
          .bind(accountId, idemKey)
          .first()) as { request_hash: string; status: number; response: string } | null;

        if (existingIdem) {
          if (existingIdem.request_hash !== opHash) {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'rejected',
              http: 409,
              code: 'IDEMPOTENCY_KEY_REUSED',
              message: 'Clé d’idempotence déjà utilisée avec un contenu différent.',
            });
            continue;
          }
          try {
            const stored = JSON.parse(existingIdem.response) as OfflineOpResult;
            results.push({
              ...stored,
              status: 'replayed',
              http: 200,
            });
          } catch {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'replayed',
              http: 200,
              message: 'Opération déjà appliquée (rejouée).',
            });
          }
          continue;
        }

        const rawLocId = canonical.location_id;
        if (!rawLocId) {
          results.push({
            op: opName,
            idempotency_key: idemKey,
            status: 'rejected',
            http: 400,
            code: 'LOCATION_REQUIRED',
            message: 'Emplacement (location_id) obligatoire.',
          });
          continue;
        }
        const locNum = parseStrictIntId(rawLocId);
        const locRow = (locNum
          ? await db
              .prepare(`SELECT id, code, name, COALESCE(is_active, 1) AS is_active FROM stock_locations WHERE id = ?`)
              .bind(locNum)
              .first()
          : null) as { id: number; code: string; name: string; is_active: number } | null;

        if (!locRow || Number(locRow.is_active ?? 1) !== 1) {
          results.push({
            op: opName,
            idempotency_key: idemKey,
            status: 'rejected',
            http: 404,
            code: 'INVALID_LOCATION',
            message: 'Emplacement inconnu ou inactif.',
          });
          continue;
        }

        const prodIdNum = Number(canonical.product_id);
        if (!canonical.product_id || !Number.isInteger(prodIdNum) || prodIdNum <= 0) {
          results.push({
            op: opName,
            idempotency_key: idemKey,
            status: 'rejected',
            http: 400,
            code: 'INVALID_PRODUCT',
            message: 'Produit (product_id) invalide.',
          });
          continue;
        }

        const prodRow = (await db
          .prepare(`SELECT id, name, COALESCE(stock_quantity, 0) AS stock_quantity, COALESCE(track_inventory, 1) AS track_inventory FROM products WHERE id = ?`)
          .bind(prodIdNum)
          .first()) as { id: number; name: string; stock_quantity: number; track_inventory: number } | null;

        if (!prodRow) {
          results.push({
            op: opName,
            idempotency_key: idemKey,
            status: 'rejected',
            http: 404,
            code: 'PRODUCT_NOT_FOUND',
            message: 'Produit introuvable.',
          });
          continue;
        }

        const locIdNum = Number(locRow.id);
        const locIdText = String(locIdNum);
        const revRow = (await db
          .prepare(`SELECT revision FROM stock_location_revisions WHERE product_id = ? AND location_id = ?`)
          .bind(prodIdNum, locIdNum)
          .first()) as { revision: number } | null;
        const currentRev = revRow ? Number(revRow.revision) : 0;

        const locCountRow = (await db
          .prepare(`SELECT COUNT(*) AS c FROM stock_location_qty WHERE product_id = ?`)
          .bind(prodIdNum)
          .first()) as { c: number } | null;
        let seededDefaultQty = 0;
        let seededLocId = 0;
        if (!Number(locCountRow?.c || 0) && Number(prodRow.stock_quantity || 0) > 0) {
          seededLocId = (await getDefaultLocationId(db)) || locIdNum;
          seededDefaultQty = Number(prodRow.stock_quantity || 0);
        }

        const qtyRow = (await db
          .prepare(`SELECT quantity FROM stock_location_qty WHERE location_id = ? AND product_id = ?`)
          .bind(locIdNum, prodIdNum)
          .first()) as { quantity: number } | null;
        const prevLocQty = qtyRow ? Number(qtyRow.quantity || 0) : seededLocId === locIdNum ? seededDefaultQty : 0;

        let delta = 0;
        let nextLocQty = prevLocQty;
        let movementType = 'adjustment';
        let movementReason = canonical.reason || '';

        if (opName === 'receive') {
          const qty = Number(canonical.quantity);
          if (!Number.isFinite(qty) || qty <= 0) {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'rejected',
              http: 400,
              code: 'INVALID_QUANTITY',
              message: 'La quantité reçue doit être strictement positive.',
            });
            continue;
          }
          delta = qty;
          nextLocQty = prevLocQty + delta;
          movementType = 'in';
          movementReason = movementReason || `Réception hors-ligne (${locRow.name})`;
        } else if (opName === 'issue') {
          const qty = Number(canonical.quantity);
          if (!Number.isFinite(qty) || qty <= 0) {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'rejected',
              http: 400,
              code: 'INVALID_QUANTITY',
              message: 'La quantité sortie doit être strictement positive.',
            });
            continue;
          }
          if (prevLocQty - qty < -1e-9) {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'rejected',
              http: 422,
              revision: currentRev,
              current_quantity: prevLocQty,
              code: 'INSUFFICIENT_STOCK',
              message: `Stock insuffisant sur ${locRow.name} (disponible : ${prevLocQty}, demandé : ${qty}).`,
            });
            continue;
          }
          delta = -qty;
          nextLocQty = Math.max(0, prevLocQty + delta);
          movementType = 'out';
          movementReason = movementReason || `Sortie hors-ligne (${locRow.name})`;
        } else {
          const counted = Number(canonical.counted_on_hand);
          const expectedRev = Number(canonical.expected_revision);
          if (!Number.isFinite(counted) || counted < 0) {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'rejected',
              http: 400,
              code: 'INVALID_QUANTITY',
              message: 'La quantité comptée (counted_on_hand) doit être ≥ 0.',
            });
            continue;
          }
          if (!Number.isInteger(expectedRev) || expectedRev < 0) {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'rejected',
              http: 400,
              code: 'INVALID_REVISION',
              message: 'Révision attendue (expected_revision) invalide.',
            });
            continue;
          }
          if (expectedRev !== currentRev) {
            results.push({
              op: opName,
              idempotency_key: idemKey,
              status: 'conflict',
              http: 409,
              revision: currentRev,
              quantity: prevLocQty,
              current_quantity: prevLocQty,
              code: 'REVISION_CONFLICT',
              message: `Conflit de révision : attendu ${expectedRev}, révision actuelle ${currentRev} (quantité ${prevLocQty}).`,
            });
            continue;
          }
          delta = counted - prevLocQty;
          nextLocQty = counted;
          movementType = 'cycle-count';
          movementReason = movementReason || `Comptage hors-ligne ${prevLocQty}→${counted} (${locRow.name})`;
        }

        const nextRev = currentRev + 1;
        const nowIso = new Date().toISOString();
        const mutationToken = crypto.randomUUID();
        const opResult: OfflineOpResult = {
          op: opName,
          idempotency_key: idemKey,
          status: 'applied',
          http: 200,
          revision: nextRev,
          quantity: nextLocQty,
          message: 'Opération appliquée.',
        };
        const casGuard = `EXISTS (
          SELECT 1 FROM stock_location_revisions
          WHERE product_id = ? AND location_id = ? AND revision = ? AND last_mutation_token = ?
        )`;
        const guardParams = [prodIdNum, locIdNum, nextRev, mutationToken];
        const stmts: D1PreparedStatement[] = [
          buildPlacementRevisionCasStmt(db, {
            productId: prodIdNum,
            locationId: locIdNum,
            expectedRevision: currentRev,
            mutationToken,
            accountId,
            idempotencyKey: idemKey,
          }),
        ];
        if (seededDefaultQty > 0 && seededLocId > 0) {
          stmts.push(
            db.prepare(
              `INSERT OR IGNORE INTO stock_location_qty (location_id, product_id, quantity)
               SELECT ?, ?, ? WHERE ${casGuard}`,
            ).bind(seededLocId, prodIdNum, seededDefaultQty, ...guardParams),
          );
        }
        stmts.push(
          db.prepare(
            `INSERT INTO stock_location_qty (location_id, product_id, quantity)
             SELECT ?, ?, ? WHERE ${casGuard}
             ON CONFLICT(location_id, product_id) DO UPDATE SET quantity = excluded.quantity`,
          ).bind(locIdNum, prodIdNum, nextLocQty, ...guardParams),
          db.prepare(
            `UPDATE products SET stock_quantity = (
               SELECT COALESCE(SUM(quantity), 0) FROM stock_location_qty WHERE product_id = ?
             ), updated_at = datetime('now')
             WHERE id = ? AND ${casGuard}`,
          ).bind(prodIdNum, prodIdNum, ...guardParams),
          db.prepare(
            `INSERT INTO stock_movements (product_id, type, quantity, previous_quantity, new_quantity, reason, reference, created_by, location_id, device_id, client_ts, client_occurred_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${casGuard}`,
          ).bind(
            prodIdNum,
            movementType,
            delta,
            prevLocQty,
            nextLocQty,
            movementReason,
            canonical.reference || `offline:${idemKey}`,
            gate.username || 'user',
            locIdText,
            batchDeviceId,
            opClientTs,
            opClientTs,
            ...guardParams,
          ),
          buildPlacementGuardedIdempotencyInsertStmt(db, {
            key: idemKey,
            accountId,
            deviceId: batchDeviceId,
            kind: opName,
            op: opName,
            requestHash: opHash,
            status: 200,
            responseJson: JSON.stringify(opResult),
            createdAt: nowIso,
            productId: prodIdNum,
            locationId: locIdNum,
            revision: nextRev,
            mutationToken,
          }),
        );

        const batchResults = await db.batch(stmts);
        if (Number(batchResults[0]?.meta?.changes || 0) !== 1) {
          const concurrentIdem = (await db
            .prepare(`SELECT request_hash, status, response FROM offline_idempotency WHERE account_id = ? AND key = ?`)
            .bind(accountId, idemKey)
            .first()) as { request_hash: string; status: number; response: string } | null;
          if (concurrentIdem) {
            if (concurrentIdem.request_hash !== opHash) {
              results.push({
                op: opName,
                idempotency_key: idemKey,
                status: 'rejected',
                http: 409,
                code: 'IDEMPOTENCY_KEY_REUSED',
                message: 'Clé d’idempotence déjà utilisée avec un contenu différent.',
              });
              continue;
            }
            try {
              const stored = JSON.parse(concurrentIdem.response) as OfflineOpResult;
              results.push({ ...stored, status: 'replayed', http: 200 });
            } catch {
              results.push({
                op: opName,
                idempotency_key: idemKey,
                status: 'replayed',
                http: 200,
                message: 'Opération déjà appliquée (rejouée).',
              });
            }
            continue;
          }

          const [qtyNow, revisionNow, totalNow] = await Promise.all([
            db.prepare(`SELECT quantity FROM stock_location_qty WHERE product_id = ? AND location_id = ?`).bind(prodIdNum, locIdNum).first(),
            db.prepare(`SELECT revision FROM stock_location_revisions WHERE product_id = ? AND location_id = ?`).bind(prodIdNum, locIdNum).first(),
            db.prepare(`SELECT stock_quantity FROM products WHERE id = ?`).bind(prodIdNum).first(),
          ]) as [any, any, any];
          const currentQuantity = Number(qtyNow?.quantity || 0);
          const actualRevision = Number(revisionNow?.revision || 0);
          results.push({
            op: opName,
            idempotency_key: idemKey,
            status: 'conflict',
            http: 409,
            revision: actualRevision,
            quantity: currentQuantity,
            current_quantity: currentQuantity,
            code: 'REVISION_CONFLICT',
            message: `Conflit de révision : observée ${currentRev}, révision actuelle ${actualRevision} (stock total ${Number(totalNow?.stock_quantity || 0)}).`,
          });
          continue;
        }
        anyApplied = true;
        results.push(opResult);
      }

      if (anyApplied) {
        await afterBusinessMutation(c.env.CACHE, c.env);
      }
      let execCtx: { waitUntil: (p: Promise<unknown>) => void } | undefined;
      try {
        execCtx = c.executionCtx;
      } catch {
        execCtx = undefined;
      }
      scheduleOfflineIdempotencyPurge(execCtx, db);

      return {
        status: 200,
        body: {
          success: true,
          device_id: batchDeviceId,
          data: results,
        },
        persist: true,
      };
    };

    if (c.req.header('Idempotency-Key')) {
      return withIdempotency(c, {
        kind: 'offline-operations-batch',
        accountId,
        deviceId: String(rawBody.device_id || 'unknown'),
        payload: rawBody,
        handler: async () => executeBatch(),
      });
    }

    const res = await executeBatch();
    return c.json(res.body, res.status as any);
  });
}
