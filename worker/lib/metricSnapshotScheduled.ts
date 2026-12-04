import { currentLevels, ensureMetricSnapshots, recordMetricSnapshots, todayUtc } from '../routes/metrics';

/** Daily UTC snapshot independent of visits. Failures do not invent missing data. */
export async function runScheduledMetricSnapshot(db: D1Database, now = new Date()): Promise<void> {
  await ensureMetricSnapshots(db);
  const levels = await currentLevels(db);
  try {
    const [settings, payments, bills, expenses] = await Promise.all([
      db.prepare('SELECT starting_balance FROM company_settings WHERE id = 1').first<any>(),
      db.prepare(`SELECT COALESCE(SUM(p.amount), 0) AS total FROM invoice_payments p INNER JOIN invoices i ON i.id = p.invoice_id WHERE COALESCE(i.status, '') NOT IN ('quote', 'devis', 'cancelled', 'remboursement') AND COALESCE(i.doc_kind, '') != 'remboursement' AND COALESCE(p.note, '') NOT LIKE 'Avoir %'`).first<any>(),
      db.prepare("SELECT COALESCE(SUM(CASE WHEN status IN ('paid', 'partial') THEN amount_paid ELSE 0 END), 0) AS total FROM bills").first<any>(),
      db.prepare(`SELECT COALESCE(SUM(CASE WHEN entry_type = 'income' AND COALESCE(category, '') != 'Encaissement client' THEN amount ELSE 0 END), 0) AS income, COALESCE(SUM(CASE WHEN entry_type = 'owner_contrib' THEN amount ELSE 0 END), 0) AS contrib, COALESCE(SUM(CASE WHEN COALESCE(entry_type, 'expense') = 'expense' THEN amount ELSE 0 END), 0) AS expenses, COALESCE(SUM(CASE WHEN entry_type = 'owner_draw' THEN amount ELSE 0 END), 0) AS draw FROM expenses`).first<any>(),
    ]);
    if (settings && payments && bills && expenses) levels.balance = Number(settings.starting_balance || 0) + Number(payments.total || 0) + Number(expenses.income || 0) + Number(expenses.contrib || 0) - Number(bills.total || 0) - Number(expenses.expenses || 0) - Number(expenses.draw || 0);
  } catch { /* Missing financial inputs must not create a fabricated balance. */ }
  await recordMetricSnapshots(db, todayUtc(now), levels);
}
