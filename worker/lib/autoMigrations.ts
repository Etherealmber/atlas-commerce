import { schemaOnceForDb, setAutoMigrationPhase } from './schema';
import { ensureOfflineOpsSchema } from './idempotency';
import { ensureCashShiftSchema } from '../routes/cashShifts';
import { ensureAttendanceTableSchema } from '../routes/attendance';
import { ensurePayrollSchema } from '../routes/payroll';
import { ensureAccountingAccountsSchema } from '../routes/fec';
import { ensureDunningSchema } from '../routes/dunning';
import { ensureDgiSchema } from '../routes/dgi';

/**
 * Automatically applies and upgrades all runtime SQL schemas/migrations added
 * for migrations 0013–0020 (idempotency, placement revisions, cash shifts,
 * attendance, payroll, PCGE chart of accounts, dunning, and DGI clearance).
 *
 * Runs at most once per underlying D1 binding per Worker isolate via
 * `schemaOnceForDb`, so cold-start auto-provisioning requires zero manual
 * `wrangler d1 migrations apply` steps and incurs zero overhead afterward.
 */
export async function ensureAutoSqlMigrations(db: D1Database | null | undefined, waiterLimitMs?: number): Promise<void> {
  if (!db || typeof (db as any).prepare !== 'function') return;
  await schemaOnceForDb(db, 'auto_sql_migrations_0013_0020', async () => {
    setAutoMigrationPhase(db, 'offline');
    await ensureOfflineOpsSchema(db);
    setAutoMigrationPhase(db, 'cash');
    await ensureCashShiftSchema(db);
    setAutoMigrationPhase(db, 'attendance');
    await ensureAttendanceTableSchema(db);
    setAutoMigrationPhase(db, 'payroll');
    await ensurePayrollSchema(db);
    setAutoMigrationPhase(db, 'accounting');
    await ensureAccountingAccountsSchema(db);
    setAutoMigrationPhase(db, 'dunning');
    await ensureDunningSchema(db);
    setAutoMigrationPhase(db, 'dgi');
    await ensureDgiSchema(db);
  }, waiterLimitMs);
}

/** Keep initialization alive after a client disconnect when an execution context
 * is available. The promise is awaited only by its own request, never shared
 * with another request or isolate. Cloudflare bounds waitUntil lifetime. */
export async function runAutoSqlMigrationsForRequest(db: D1Database | null | undefined, context?: { waitUntil(promise: Promise<unknown>): void }, waiterLimitMs?: number): Promise<void> {
  const work = ensureAutoSqlMigrations(db, waiterLimitMs);
  try { context?.waitUntil(work); } catch { /* local/test contexts can lack waitUntil */ }
  await work;
}

/** Only reviewed endpoints that never access the tables rebuilt by these
 * migrations can bypass the global barrier. Agent chat exposes read tools and
 * proposals only; approval and all business mutation routes remain guarded. */
export function requiresAutoSqlMigrations(method: string, path: string): boolean {
  const verb = method.toUpperCase();
  // Login only touches auth-owned tables initialized by the auth handlers. The
  // business schemas below are unrelated, and running every one before a demo
  // login turns each DDL statement into a separate Rivet actor subrequest.
  if (verb === 'POST' && path === '/api/auth/login') return false;
  // Crash intake uses its own report/rate-limit tables, not the tables rebuilt
  // by 0013–0020; allow it to record a migration-busy failure.
  if (verb === 'POST' && path === '/api/crash-reports') return false;
  if (verb === 'POST' && (path === '/api/assist/chat' || path === '/api/assist/chat/stream')) return false;
  if (verb === 'GET' && path === '/api/admin/agent/threads') return false;
  if ((verb === 'GET' || verb === 'PUT' || verb === 'DELETE') && /^\/api\/admin\/agent\/threads\/[^/]+$/.test(path)) return false;
  if (verb !== 'GET') return true;
  return !['/api/products', '/api/clients', '/api/vendors', '/api/invoices', '/api/bills', '/api/dashboard', '/api/reports/aging', '/api/reports/tva', '/api/inventory/reorder', '/api/fiscal/period-lock', '/api/receipts', '/api/expenses', '/api/admin/journal-mode', '/api/admin/audit', '/api/admin/api-log', '/api/admin/journal-buffer-status', '/api/admin/journal-archive', '/api/admin/journal-archive/item'].includes(path);
}
