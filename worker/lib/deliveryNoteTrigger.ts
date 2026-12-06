/** Reviewed invoice cleanup trigger; its effects are limited to these two tables. */
export const DELIVERY_NOTE_CLEANUP_TRIGGER_SQL = `CREATE TRIGGER IF NOT EXISTS delivery_notes_invoice_delete AFTER DELETE ON invoices BEGIN
    DELETE FROM delivery_note_items WHERE delivery_note_id IN (SELECT id FROM delivery_notes WHERE invoice_id = OLD.id);
    DELETE FROM delivery_notes WHERE invoice_id = OLD.id;
  END`;

// Migration 0024 creates the same trigger with two-space indentation. SQLite
// retains that formatting in sqlite_master, so recognize both exact sources.
export const DELIVERY_NOTE_CLEANUP_MIGRATION_SQL = `CREATE TRIGGER IF NOT EXISTS delivery_notes_invoice_delete AFTER DELETE ON invoices BEGIN
  DELETE FROM delivery_note_items WHERE delivery_note_id IN (SELECT id FROM delivery_notes WHERE invoice_id = OLD.id);
  DELETE FROM delivery_notes WHERE invoice_id = OLD.id;
END`;
