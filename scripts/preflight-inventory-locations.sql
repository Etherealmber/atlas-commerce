-- Read-only preflight for migration 0028. Run against a disposable copy or an
-- approved staging binding, never production without an approved change plan.
-- If stock_locations already exists, both is_active and is_default must exist
-- before 0028: CREATE TABLE IF NOT EXISTS will not upgrade a legacy table and
-- its index creation otherwise fails. Stop and plan a reviewed legacy upgrade.
-- Missing sales_location_id or purchase_location_id indicates company_settings
-- still requires its compatibility upgrade; 0028 does not add these columns.
-- Before release inspect active default locations and business settings on the
-- approved staging copy. Receipts without an explicit location need an active
-- default; they return INVALID_LOCATION rather than creating one. Inspect with
-- SELECT id, code, name, is_active, is_default FROM stock_locations WHERE
-- COALESCE(is_active,1)=1 AND COALESCE(is_default,0)=1; only after confirming
-- that the table and columns exist. This preflight deliberately does not mutate.
SELECT
  (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='stock_locations') AS locations_table_present,
  (SELECT COUNT(*) FROM pragma_table_info('stock_locations') WHERE name='is_active') AS has_is_active,
  (SELECT COUNT(*) FROM pragma_table_info('stock_locations') WHERE name='is_default') AS has_is_default,
  (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='stock_location_qty') AS quantities_table_present,
  (SELECT COUNT(*) FROM pragma_table_info('company_settings') WHERE name='sales_location_id') AS has_sales_location_id,
  (SELECT COUNT(*) FROM pragma_table_info('company_settings') WHERE name='purchase_location_id') AS has_purchase_location_id;
