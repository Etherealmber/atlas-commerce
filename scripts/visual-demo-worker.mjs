// Generate a strictly local, disposable Worker configuration for visual review.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
mkdirSync('.arena', { recursive: true });
const config = {
  name: 'atlas-visual-demo', main: resolve('worker/index.ts'),
  compatibility_date: '2026-11-19', compatibility_flags: ['nodejs_compat'],
  // A local .dev.vars file must supply the server-only RIVET_TOKEN secret.
  vars: { ENVIRONMENT: 'development', TURNSTILE_SITE_KEY: '', RIVET_ENDPOINT: 'https://haytamhgghts02-api.onrivet.dev' },
  d1_databases: [{ binding: 'DB', database_name: 'visual-demo-local', database_id: 'visual-demo-local', migrations_dir: resolve('migrations') }],
  kv_namespaces: [{ binding: 'CACHE', id: 'visual-demo-local' }],
  r2_buckets: [{ binding: 'IMAGES', bucket_name: 'visual-demo-local' }],
};
writeFileSync('.arena/visual-worker.json', JSON.stringify(config, null, 2));
