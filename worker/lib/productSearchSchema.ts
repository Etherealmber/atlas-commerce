/** Exact DDL shared by search-index initialization and restore validation. */
export const PRODUCTS_FTS_TABLE_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(
          name, sku, barcode, category, variant_label,
          content='products', content_rowid='id'
        )`;
export const PRODUCTS_FTS_INSERT_SQL = `CREATE TRIGGER IF NOT EXISTS products_fts_ai AFTER INSERT ON products BEGIN
          INSERT INTO products_fts(rowid, name, sku, barcode, category, variant_label)
          VALUES (new.id, new.name, new.sku, new.barcode, new.category, new.variant_label);
        END`;
export const PRODUCTS_FTS_DELETE_SQL = `CREATE TRIGGER IF NOT EXISTS products_fts_ad AFTER DELETE ON products BEGIN
          INSERT INTO products_fts(products_fts, rowid, name, sku, barcode, category, variant_label)
          VALUES ('delete', old.id, old.name, old.sku, old.barcode, old.category, old.variant_label);
        END`;
export const PRODUCTS_FTS_UPDATE_SQL = `CREATE TRIGGER IF NOT EXISTS products_fts_au AFTER UPDATE ON products BEGIN
          INSERT INTO products_fts(products_fts, rowid, name, sku, barcode, category, variant_label)
          VALUES ('delete', old.id, old.name, old.sku, old.barcode, old.category, old.variant_label);
          INSERT INTO products_fts(rowid, name, sku, barcode, category, variant_label)
          VALUES (new.id, new.name, new.sku, new.barcode, new.category, new.variant_label);
        END`;
