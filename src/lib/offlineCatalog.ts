/**
 * Offline product catalog + action outbox (IndexedDB).
 * Optimized: bulk put without blocking UI, no full clear when possible.
 */

const DB_NAME = 'atlas-commerce-offline';
const DB_VER = 5;
const STORE = 'products';
const OUTBOX = 'outbox';
const META = 'meta';
const LOCATIONS = 'locations';
const PLACEMENTS = 'placements';
const OFFLINE_INV_OPS = 'offline_inv_ops';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('barcode', 'barcode', { unique: false });
        store.createIndex('sku', 'sku', { unique: false });
      }
      if (!db.objectStoreNames.contains(OUTBOX)) {
        db.createObjectStore(OUTBOX, { keyPath: 'local_id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(META)) {
        db.createObjectStore(META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(LOCATIONS)) {
        db.createObjectStore(LOCATIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(PLACEMENTS)) {
        const placements = db.createObjectStore(PLACEMENTS, { keyPath: 'key' });
        placements.createIndex('product_id', 'product_id', { unique: false });
      }
      if (!db.objectStoreNames.contains(OFFLINE_INV_OPS)) {
        const s = db.createObjectStore(OFFLINE_INV_OPS, { keyPath: 'seq', autoIncrement: true });
        s.createIndex('operation_id', 'operation_id', { unique: true });
      }
    };
  });
  return dbPromise;
}

function mapProduct(p: any) {
  return {
    id: p.id,
    name: p.name,
    sku: p.sku || '',
    barcode: p.barcode || '',
    price: Number(p.price ?? p.unit_price ?? 0),
    stock_quantity: Number(p.stock_quantity ?? p.stock ?? 0),
    track_inventory: p.track_inventory,
    low_stock_threshold: p.low_stock_threshold ?? p.min_stock,
    category: p.category,
    unit: p.unit,
    parent_id: p.parent_id || null,
    variant_label: p.variant_label || '',
    tax_rate: p.tax_rate,
    cached_at: Date.now(),
  };
}

/** Upsert the catalog rows returned by the API without assuming the response is complete. */
export async function cacheProducts(products: any[]): Promise<number> {
  const snapshot = Array.isArray(products) ? products : [];
  if (snapshot.length === 0) return 0;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    let n = 0;
    for (const p of snapshot) {
      if (!p?.id) continue;
      store.put(mapProduct(p));
      n++;
    }
    tx.oncomplete = () => resolve(n);
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateCachedProductStock(productId: number, stockQuantity: number): Promise<void> {
  if (!Number.isInteger(productId) || productId <= 0 || !Number.isFinite(stockQuantity)) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const req = store.get(productId);
    req.onsuccess = () => {
      if (req.result) store.put({ ...req.result, stock_quantity: stockQuantity, cached_at: Date.now() });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}


export async function lookupOffline(code: string): Promise<any | null> {
  const needle = code.trim();
  if (!needle) return null;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const req = store.index('barcode').getAll(needle);
    req.onsuccess = () => {
      const byBc = (req.result || []).filter((p: any) => p.barcode === needle);
      if (byBc.length) {
        resolve(byBc[0]);
        return;
      }
      const all = store.getAll();
      all.onsuccess = () => {
        const found = (all.result || []).find(
          (p: any) => String(p.sku || '').toLowerCase() === needle.toLowerCase()
        );
        resolve(found || null);
      };
      all.onerror = () => reject(all.error);
    };
    req.onerror = () => reject(req.error);
  });
}


async function enqueueOutbox(payload: {
  type: string;
  title: string;
  detail?: string;
  barcode?: string;
  product_id?: number;
  meta?: Record<string, unknown>;
}): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readwrite');
    tx.objectStore(OUTBOX).add({ ...payload, created_at: new Date().toISOString() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function countOutbox(): Promise<number> {
  const db = await openDb();
  return await new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readonly');
    const req = tx.objectStore(OUTBOX).count();
    req.onsuccess = () => resolve(Number(req.result || 0));
    req.onerror = () => reject(req.error);
  });
}

async function listOutbox(): Promise<any[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(OUTBOX, 'readonly').objectStore(OUTBOX).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function removeOutboxItem(localId: number): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readwrite');
    tx.objectStore(OUTBOX).delete(localId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function flushOutbox(
  postFn: (item: any) => Promise<boolean>
): Promise<{ sent: number; failed: number }> {
  const items = await listOutbox();
  let sent = 0;
  let failed = 0;
  for (const item of items) {
    try {
      if (await postFn(item)) {
        await removeOutboxItem(item.local_id);
        sent++;
      } else failed++;
    } catch {
      failed++;
    }
  }
  return { sent, failed };
}

import { isStrictOfflineMode } from './offlineMode';

export { isOnline } from './networkStatus';



/** Request Background Sync so offline scans flush when connectivity returns */
async function requestBackgroundSync(tag = 'atlas-outbox-sync'): Promise<boolean> {
  if (isStrictOfflineMode()) return false;
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
    const reg = await navigator.serviceWorker.ready;
    // Background Sync API (Chrome/Android). iOS Safari ignores — online event still works.
    if ('sync' in reg) {
      await (reg as any).sync.register(tag);
      return true;
    }
  } catch {
    /* unsupported or permission */
  }
  return false;
}

/** Enqueue + ask browser to sync when back online */
export async function enqueueOutboxAndSync(payload: {
  type: string;
  title: string;
  detail?: string;
  barcode?: string;
  product_id?: number;
  meta?: Record<string, unknown>;
}): Promise<void> {
  await enqueueOutbox(payload);
  await requestBackgroundSync('atlas-outbox-sync');
}

/** Cache warehouse list for offline selection */
export async function cacheLocations(locations: any[]): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCATIONS, 'readwrite');
    const store = tx.objectStore(LOCATIONS);
    store.clear();
    let n = 0;
    for (const l of locations || []) {
      if (!l?.id) continue;
      store.put({
        id: l.id,
        code: l.code,
        name: l.name,
        is_default: !!l.is_default,
        total_units: Number(l.total_units || 0),
        cached_at: Date.now(),
      });
      n++;
    }
    tx.oncomplete = () => resolve(n);
    tx.onerror = () => reject(tx.error);
  });
}

export async function cacheProductPlacements(productId: number, placements: any[]): Promise<number> {
  if (!Number.isInteger(productId) || productId <= 0) return 0;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PLACEMENTS, 'readwrite');
    const store = tx.objectStore(PLACEMENTS);
    let count = 0;
    for (const placement of Array.isArray(placements) ? placements : []) {
      const locationId = Number(placement?.location_id ?? placement?.id);
      const rawQuantity = placement?.quantity;
      const rawRevision = placement?.revision;
      if (rawQuantity == null || rawRevision == null || rawQuantity === '' || rawRevision === '') continue;
      const quantity = Number(rawQuantity);
      const revision = Number(rawRevision);
      if (!Number.isInteger(locationId) || locationId <= 0 || !Number.isFinite(quantity) || !Number.isInteger(revision) || revision < 0) continue;
      store.put({
        key: `${productId}:${locationId}`,
        product_id: productId,
        location_id: locationId,
        id: locationId,
        code: String(placement?.code || ''),
        name: String(placement?.name || `Emplacement ${locationId}`),
        is_default: !!placement?.is_default,
        quantity,
        revision,
        cached_at: Date.now(),
      });
      count++;
    }
    tx.oncomplete = () => resolve(count);
    tx.onerror = () => reject(tx.error);
  });
}

export async function listCachedProductPlacements(productId: number): Promise<any[]> {
  if (!Number.isInteger(productId) || productId <= 0) return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(PLACEMENTS, 'readonly').objectStore(PLACEMENTS).index('product_id').getAll(productId);
    req.onsuccess = () => resolve((req.result || []).sort((a: any, b: any) => Number(b.is_default) - Number(a.is_default)));
    req.onerror = () => reject(req.error);
  });
}

export async function updateCachedProductPlacement(
  productId: number,
  locationId: number,
  quantity: number,
  revision: number,
): Promise<void> {
  if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(locationId) || locationId <= 0) return;
  if (!Number.isFinite(quantity) || !Number.isInteger(revision) || revision < 0) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([PLACEMENTS, LOCATIONS], 'readwrite');
    const placements = tx.objectStore(PLACEMENTS);
    const existingReq = placements.get(`${productId}:${locationId}`);
    const locationReq = tx.objectStore(LOCATIONS).get(locationId);
    let existing: any;
    let location: any;
    let haveExisting = false;
    let haveLocation = false;
    const save = () => {
      if (!haveExisting || !haveLocation || (!existing && !location)) return;
      placements.put({
        ...existing,
        key: `${productId}:${locationId}`,
        product_id: productId,
        location_id: locationId,
        id: locationId,
        code: existing?.code || location?.code || '',
        name: existing?.name || location?.name || `Emplacement ${locationId}`,
        is_default: existing?.is_default ?? !!location?.is_default,
        quantity,
        revision,
        cached_at: Date.now(),
      });
    };
    existingReq.onsuccess = () => { existing = existingReq.result; haveExisting = true; save(); };
    locationReq.onsuccess = () => { location = locationReq.result; haveLocation = true; save(); };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listCachedLocations(): Promise<any[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(LOCATIONS, 'readonly').objectStore(LOCATIONS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}



export interface QueuedOfflineInventoryOp {
  seq?: number;
  operation_id: string;
  kind: 'receive' | 'issue' | 'count';
  product_id: number;
  location_id: number;
  quantity_delta?: number;
  counted_quantity?: number;
  observed_quantity?: number;
  observed_revision?: number;
  note?: string;
  client_occurred_at: string;
  product_name?: string;
  location_name?: string;
  status: 'pending' | 'conflict' | 'failed' | 'blocked';
  actor_username?: string;
  source_api_base?: string;
  conflict?: { current_quantity: number; current_revision: number; product_total?: number };
  error_message?: string;
}

export function newOperationUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function enqueueOfflineInventoryOp(
  op: Omit<QueuedOfflineInventoryOp, 'seq' | 'status'>,
): Promise<QueuedOfflineInventoryOp> {
  const item: QueuedOfflineInventoryOp = { ...op, status: 'pending' };
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(OFFLINE_INV_OPS, 'readwrite');
    tx.objectStore(OFFLINE_INV_OPS).add(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  void requestBackgroundSync('atlas-offline-inv-ops');
  return item;
}

export async function listOfflineInventoryOps(): Promise<QueuedOfflineInventoryOp[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(OFFLINE_INV_OPS, 'readonly').objectStore(OFFLINE_INV_OPS).getAll();
    req.onsuccess = () => {
      const rows = (req.result || []) as QueuedOfflineInventoryOp[];
      rows.sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function countOfflineInventoryOps(): Promise<{ pending: number; conflicts: number; failed: number; blocked: number; total: number }> {
  const rows = await listOfflineInventoryOps();
  const pending = rows.filter((r) => r.status === 'pending').length;
  const conflicts = rows.filter((r) => r.status === 'conflict').length;
  const failed = rows.filter((r) => r.status === 'failed').length;
  const blocked = rows.filter((r) => r.status === 'blocked').length;
  return { pending, conflicts, failed, blocked, total: rows.length };
}

async function removeOfflineInventoryOpBySeq(seq: number): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_INV_OPS, 'readwrite');
    tx.objectStore(OFFLINE_INV_OPS).delete(seq);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function discardOfflineInventoryOp(seq: number): Promise<void> {
  if (!Number.isInteger(seq) || seq <= 0) return;
  await withOfflineInventoryLock(() => removeOfflineInventoryOpBySeq(seq));
}

async function updateOfflineInventoryOp(item: QueuedOfflineInventoryOp): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_INV_OPS, 'readwrite');
    tx.objectStore(OFFLINE_INV_OPS).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export type OfflineOpSendOutcome =
  | { kind: 'applied'; data: any }
  | { kind: 'conflict'; current_quantity: number; current_revision: number; product_total?: number; message: string }
  | { kind: 'terminal_error'; status: number; code?: string; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'retryable_error'; message: string };

/** Pure queue driver; callbacks let tests exercise replay without a browser IndexedDB. */
export async function flushOfflineInventoryRows(
  rows: QueuedOfflineInventoryOp[],
  sender: (op: QueuedOfflineInventoryOp) => Promise<OfflineOpSendOutcome>,
  persist: {
    remove: (seq: number) => Promise<void>;
    update: (op: QueuedOfflineInventoryOp) => Promise<void>;
  },
): Promise<{ applied: number; conflicts: number; failed: number; blocked: number; remaining: number }> {
  let applied = 0;
  let conflicts = 0;
  let failed = 0;
  let blocked = 0;
  let remaining = 0;
  const pendingFrom = (index: number) => rows.slice(index).filter((row) => row.status === 'pending').length;

  for (let index = 0; index < rows.length; index++) {
    const item = rows[index];
    if (item.status === 'conflict') {
      conflicts++;
      remaining = pendingFrom(index + 1);
      break;
    }
    if (item.status === 'failed') {
      failed++;
      remaining = pendingFrom(index + 1);
      break;
    }
    if (item.status !== 'pending' && item.status !== 'blocked') continue;
    if (item.seq == null) {
      remaining = pendingFrom(index);
      break;
    }

    let outcome: OfflineOpSendOutcome;
    try {
      outcome = await sender(item);
    } catch (error) {
      outcome = {
        kind: 'retryable_error',
        message: error instanceof Error ? error.message : 'Erreur de synchronisation.',
      };
    }

    if (outcome.kind === 'applied') {
      await persist.remove(item.seq);
      applied++;
    } else if (outcome.kind === 'conflict') {
      await persist.update({
        ...item,
        status: 'conflict',
        conflict: {
          current_quantity: outcome.current_quantity,
          current_revision: outcome.current_revision,
          product_total: outcome.product_total,
        },
        error_message: outcome.message,
      });
      conflicts++;
      remaining = pendingFrom(index + 1);
      break;
    } else if (outcome.kind === 'terminal_error') {
      await persist.update({ ...item, status: 'failed', error_message: outcome.message });
      failed++;
      remaining = pendingFrom(index + 1);
      break;
    } else if (outcome.kind === 'blocked') {
      await persist.update({ ...item, status: 'blocked', error_message: outcome.message });
      blocked++;
      remaining = pendingFrom(index + 1);
      break;
    } else {
      // Keep this operation and all later ones pending with the same IDs; the
      // next attempt must not overtake an uncertain earlier write.
      if (item.status === 'blocked') {
        await persist.update({ ...item, status: 'pending', error_message: outcome.message });
      }
      remaining = pendingFrom(index) + (item.status === 'blocked' ? 1 : 0);
      break;
    }
  }

  return { applied, conflicts, failed, blocked, remaining };
}

/** A browser-managed, origin-wide lock. Without Web Locks, fail closed rather
 * than rely on expiring localStorage leases that can overlap a stalled tab. */
export async function withOfflineInventoryLock<T>(work: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks?.request) {
    throw new Error('Synchronisation stock indisponible : verrou inter-onglets non pris en charge.');
  }
  return navigator.locks.request('atlas-offline-inventory-mutations', { mode: 'exclusive' }, work);
}

/** Caller must hold the inventory lock. */
export async function flushOfflineInventoryOpsLocked(
  sender: (op: QueuedOfflineInventoryOp) => Promise<OfflineOpSendOutcome>,
): Promise<{ applied: number; conflicts: number; failed: number; blocked: number; remaining: number }> {
  const rows = await listOfflineInventoryOps();
  return flushOfflineInventoryRows(rows, sender, {
    remove: removeOfflineInventoryOpBySeq,
    update: updateOfflineInventoryOp,
  });
}

export function flushOfflineInventoryOps(
  sender: (op: QueuedOfflineInventoryOp) => Promise<OfflineOpSendOutcome>,
): Promise<{ applied: number; conflicts: number; failed: number; blocked: number; remaining: number }> {
  return withOfflineInventoryLock(() => flushOfflineInventoryOpsLocked(sender));
}
