/** Demo objects live in the sandbox SQLite database, not the shared R2 bucket.
 * The Durable Object checks expiry for every query and wipes the database at
 * expiry, including objects written by requests that were already in flight. */
export function demoBucket(db: D1Database): R2Bucket {
  const init = () => db.prepare('CREATE TABLE IF NOT EXISTS demo_objects (key TEXT PRIMARY KEY, body BLOB NOT NULL, etag TEXT NOT NULL, uploaded INTEGER NOT NULL, http_metadata TEXT NOT NULL)').run();
  const metadata = (row: any) => ({ key: row.key, etag: row.etag, httpEtag: `"${row.etag}"`, uploaded: new Date(row.uploaded), size: Number(row.size ?? row.body?.byteLength ?? 0), httpMetadata: row.http_metadata ? JSON.parse(row.http_metadata) : {} });
  const view = {
    async head(key: string) {
      await init();
      const row = await db.prepare('SELECT key, etag, uploaded, http_metadata, length(body) AS size FROM demo_objects WHERE key = ?').bind(key).first<any>();
      return row ? metadata(row) : null;
    },
    async get(key: string) {
      await init();
      const row = await db.prepare('SELECT key, body, etag, uploaded, http_metadata, length(body) AS size FROM demo_objects WHERE key = ?').bind(key).first<any>();
      if (!row) return null;
      const bytes = row.body instanceof ArrayBuffer ? row.body : new Uint8Array(row.body).buffer;
      return { ...metadata(row), arrayBuffer: async () => bytes, text: async () => new TextDecoder().decode(bytes), json: async () => JSON.parse(new TextDecoder().decode(bytes)), body: new Response(bytes).body, bodyUsed: false };
    },
    async put(key: string, value: any, opts?: any) {
      const body = await new Response(value).arrayBuffer();
      if (body.byteLength > 1_600_000 || key.length > 1024) throw new Error('Demo object too large');
      await init();
      const etag = crypto.randomUUID();
      const now = Date.now();
      const httpMetadata = JSON.stringify(opts?.httpMetadata || {});
      const condition = opts?.onlyIf;
      const noneMatch = condition instanceof Headers ? condition.get('If-None-Match') === '*' : condition?.etagDoesNotMatch === '*';
      const match = condition instanceof Headers ? condition.get('If-Match')?.replace(/^"|"$/g, '') : condition?.etagMatches;
      let result;
      if (noneMatch) result = await db.prepare('INSERT OR IGNORE INTO demo_objects (key, body, etag, uploaded, http_metadata) VALUES (?, ?, ?, ?, ?)').bind(key, body, etag, now, httpMetadata).run();
      else if (match) result = await db.prepare('UPDATE demo_objects SET body = ?, etag = ?, uploaded = ?, http_metadata = ? WHERE key = ? AND etag = ?').bind(body, etag, now, httpMetadata, key, match).run();
      else result = await db.prepare('INSERT INTO demo_objects (key, body, etag, uploaded, http_metadata) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, etag = excluded.etag, uploaded = excluded.uploaded, http_metadata = excluded.http_metadata').bind(key, body, etag, now, httpMetadata).run();
      if (!result.meta.changes) return null;
      return metadata({ key, etag, uploaded: now, size: body.byteLength, http_metadata: httpMetadata });
    },
    async delete(keys: string | string[]) {
      await init();
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) await db.prepare('DELETE FROM demo_objects WHERE key = ?').bind(key).run();
    },
    async list(opts: any = {}) {
      await init();
      const prefix = String(opts.prefix || '');
      const limit = Math.min(1000, Math.max(1, Number(opts.limit) || 1000));
      const after = String(opts.cursor || opts.startAfter || '');
      const result = await db.prepare('SELECT key, etag, uploaded, http_metadata, length(body) AS size FROM demo_objects WHERE substr(key, 1, ?) = ? AND key > ? ORDER BY key LIMIT ?').bind(prefix.length, prefix, after, limit + 1).all<any>();
      const rows = result.results || [];
      const truncated = rows.length > limit;
      const objects = rows.slice(0, limit).map(metadata);
      return { objects, truncated, ...(truncated ? { cursor: objects[objects.length - 1].key } : {}), delimitedPrefixes: [] };
    },
  };
  return view as unknown as R2Bucket;
}
