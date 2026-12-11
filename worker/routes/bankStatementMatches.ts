import type { AtlasApp } from './types';
import { schemaOnceForDb } from '../lib/schema';
import { hashCanonicalPayload } from '../lib/idempotency';
import { afterBusinessMutation } from '../lib/delete-coord';
import { normalizeInventoryRole, roleCanSeeFinancial } from '../lib/inventory-policy';

type Deps = {
  authFailReason: (auth: string | undefined, env: any, db: D1Database, ip: string, fingerprint?: string) => Promise<string>;
  clientIp: (c: any) => string;
  sessionUserFromHeader: (auth: string | undefined) => { username?: string; role?: string };
  ensureExpenseTypeColumn: (db: D1Database) => Promise<void>;
};

export async function ensureBankStatementMatchSchema(db: D1Database) {
  await schemaOnceForDb(db, 'bank_statement_matches_v2', async () => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS bank_statement_matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, statement_hash TEXT NOT NULL, row_index INTEGER NOT NULL,
      expense_id INTEGER NOT NULL UNIQUE, statement_date TEXT NOT NULL, cents INTEGER NOT NULL,
      currency TEXT NOT NULL, description_hash TEXT NOT NULL, ledger_created_at TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      operation_id TEXT NOT NULL UNIQUE, UNIQUE(statement_hash, row_index)
    )`).run();
    const columns = await db.prepare(`PRAGMA table_info(bank_statement_matches)`).all();
    if (!(columns.results || []).some((column: any) => column.name === 'ledger_payment_method')) {
      try { await db.prepare(`ALTER TABLE bank_statement_matches ADD COLUMN ledger_payment_method TEXT`).run(); }
      catch (error) { if (!/duplicate column name/i.test(String((error as Error)?.message || error))) throw error; }
    }
    await db.prepare(`CREATE TABLE IF NOT EXISTS bank_statement_match_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE,
      action TEXT NOT NULL, match_id INTEGER NOT NULL, expense_id INTEGER NOT NULL,
      statement_hash TEXT NOT NULL, row_index INTEGER NOT NULL, actor TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`).run();
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
function validDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function registerBankStatementMatchRoutes(app: AtlasApp, deps: Deps) {
  async function gate(c: any): Promise<{ username: string } | Response> {
    const auth = c.req.header('Authorization');
    const reason = await deps.authFailReason(auth, c.env, c.env.DB, deps.clientIp(c), c.req.header('X-Device-Fingerprint') || undefined);
    if (reason !== 'ok') return c.json({ success: false, code: 'UNAUTHORIZED', error: 'Session invalide.' }, 401);
    const session = deps.sessionUserFromHeader(auth);
    if (!session.username || !roleCanSeeFinancial(normalizeInventoryRole(session.role))) return c.json({ success: false, code: 'FORBIDDEN_ROLE', error: 'Accès réservé owner/admin.' }, 403);
    return { username: session.username };
  }
  app.get('/api/bank/statement-matches', async c => {
    const user = await gate(c); if (user instanceof Response) return user;
    const hash = c.req.query('statement') || '';
    if (!HASH.test(hash)) return c.json({ success: false, code: 'INVALID_STATEMENT', error: 'Relevé invalide.' }, 400);
    await deps.ensureExpenseTypeColumn(c.env.DB); await ensureBankStatementMatchSchema(c.env.DB);
    const { results } = await c.env.DB.prepare(`SELECT m.id, m.row_index, m.expense_id, m.statement_date, m.cents, m.currency, m.created_at,
      COALESCE(e.description, '') AS current_description, m.description_hash AS description_hash,
      CASE WHEN e.id IS NOT NULL AND COALESCE(e.created_at, '') = m.ledger_created_at
        AND m.ledger_payment_method IS NOT NULL AND COALESCE(e.payment_method, '') = m.ledger_payment_method
        AND substr(e.expense_date, 1, 10) = m.statement_date
        AND e.amount > 0 AND e.amount = round(e.amount, 2)
        AND lower(trim(COALESCE(e.payment_method, ''), char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))) IN ('bank', 'virement', 'transfer')
        AND COALESCE(e.entry_type, 'expense') IN ('income', 'owner_contrib', 'expense', 'owner_draw')
        AND CAST(round(e.amount * 100) AS INTEGER) * CASE WHEN e.entry_type IN ('income', 'owner_contrib') THEN 1 ELSE -1 END = m.cents
        AND upper(COALESCE((SELECT currency FROM company_settings WHERE id = 1), 'MAD')) = m.currency
      THEN 0 ELSE 1 END AS stale
      FROM bank_statement_matches m LEFT JOIN expenses e ON e.id = m.expense_id
      WHERE m.statement_hash = ? ORDER BY m.row_index LIMIT 500`).bind(hash).all();
    c.header('Cache-Control', 'no-store');
    const matches = await Promise.all((results || []).map(async (raw: any) => {
      const { current_description, description_hash, ...row } = raw;
      const descriptionHash = await hashCanonicalPayload({ description: String(current_description) });
      return { ...row, stale: row.stale || descriptionHash !== description_hash ? 1 : 0 };
    }));
    return c.json({ success: true, data: matches });
  });
  app.post('/api/bank/statement-matches', async c => {
    const user = await gate(c); if (user instanceof Response) return user;
    const b = await c.req.json().catch(() => null);
    if (!b || typeof b.statement_hash !== 'string' || !HASH.test(b.statement_hash) ||
      !Number.isSafeInteger(b.row_index) || b.row_index < 0 || b.row_index >= 500 ||
      !Number.isSafeInteger(b.expense_id) || b.expense_id < 1 ||
      !Number.isSafeInteger(b.cents) || b.cents === 0 || Math.abs(b.cents) > 1_000_000_000_000 ||
      !validDate(b.date) || typeof b.currency !== 'string' || !/^[A-Z]{3}$/.test(b.currency) ||
      typeof b.operation_id !== 'string' || !UUID.test(b.operation_id)) {
      return c.json({ success: false, code: 'INVALID_MATCH', error: 'Rapprochement invalide.' }, 400);
    }
    await deps.ensureExpenseTypeColumn(c.env.DB); await ensureBankStatementMatchSchema(c.env.DB);
    const actor = await hashCanonicalPayload({ username: user.username, operationId: b.operation_id });
    const expense = await c.env.DB.prepare(`SELECT COALESCE(description, '') AS description FROM expenses WHERE id = ?`).bind(b.expense_id).first() as { description: string } | null;
    const description = String(expense?.description ?? '');
    const descriptionHash = await hashCanonicalPayload({ description });
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`INSERT OR IGNORE INTO bank_statement_matches
          (statement_hash, row_index, expense_id, statement_date, cents, currency, description_hash, ledger_created_at, ledger_payment_method, created_by, operation_id)
          SELECT ?, ?, e.id, ?, ?, ?, ?, COALESCE(e.created_at, ''), COALESCE(e.payment_method, ''), ?, ? FROM expenses e
          WHERE e.id = ? AND substr(e.expense_date, 1, 10) = ? AND e.amount > 0 AND e.amount = round(e.amount, 2)
            AND NOT EXISTS (SELECT 1 FROM bank_statement_match_events WHERE operation_id = ?)
            AND COALESCE(e.description, '') = ?
            AND lower(trim(COALESCE(e.payment_method, ''), char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))) IN ('bank', 'virement', 'transfer')
            AND COALESCE(e.entry_type, 'expense') IN ('income', 'owner_contrib', 'expense', 'owner_draw')
            AND CAST(round(e.amount * 100) AS INTEGER) * CASE WHEN e.entry_type IN ('income', 'owner_contrib') THEN 1 ELSE -1 END = ?
            AND upper(COALESCE((SELECT currency FROM company_settings WHERE id = 1), 'MAD')) = ?`)
          .bind(b.statement_hash, b.row_index, b.date, b.cents, b.currency, descriptionHash, actor, b.operation_id, b.expense_id, b.date, b.operation_id, description, b.cents, b.currency),
        c.env.DB.prepare(`INSERT OR IGNORE INTO bank_statement_match_events (operation_id, action, match_id, expense_id, statement_hash, row_index, actor)
          SELECT operation_id, 'match', id, expense_id, statement_hash, row_index, created_by FROM bank_statement_matches WHERE operation_id = ?`).bind(b.operation_id),
      ]);
    } catch { return c.json({ success: false, code: 'MATCH_FAILED', error: 'Enregistrement impossible. Réessayez avec le même identifiant.' }, 500); }
    const saved = await c.env.DB.prepare(`SELECT id, statement_hash, row_index, expense_id, statement_date, cents, currency, created_by FROM bank_statement_matches WHERE operation_id = ?`).bind(b.operation_id).first() as any;
    if (saved && saved.statement_hash === b.statement_hash && saved.row_index === b.row_index && saved.expense_id === b.expense_id && saved.statement_date === b.date && saved.cents === b.cents && saved.currency === b.currency && saved.created_by === actor) {
      await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB, c.env);
      return c.json({ success: true, data: { id: saved.id } });
    }
    return c.json({ success: false, code: 'MATCH_CONFLICT', error: 'L’écriture ou la ligne est déjà rapprochée, ou ne correspond plus. Actualisez et vérifiez.' }, 409);
  });
  app.delete('/api/bank/statement-matches/:id', async c => {
    const user = await gate(c); if (user instanceof Response) return user;
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id <= 0) return c.json({ success: false, error: 'Rapprochement invalide.' }, 400);
    await ensureBankStatementMatchSchema(c.env.DB);
    const operationId = crypto.randomUUID();
    const actor = await hashCanonicalPayload({ username: user.username, operationId });
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO bank_statement_match_events (operation_id, action, match_id, expense_id, statement_hash, row_index, actor)
          SELECT ?, 'unmatch', id, expense_id, statement_hash, row_index, ? FROM bank_statement_matches WHERE id = ?`).bind(operationId, actor, id),
        c.env.DB.prepare(`DELETE FROM bank_statement_matches WHERE id = ?`).bind(id),
      ]);
    } catch {
      return c.json({ success: false, code: 'UNMATCH_FAILED', error: 'Résultat indéterminé. Actualisez les associations avant de continuer.' }, 500);
    }
    await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB, c.env);
    return c.json({ success: true, message: 'Rapprochement retiré ; aucune écriture n’a été modifiée.' });
  });
}
