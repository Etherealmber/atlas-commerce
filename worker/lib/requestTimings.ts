import { AsyncLocalStorage } from 'node:async_hooks';

/** Sum of observed binding/RPC wall times, not CPU time or total request time.
 * Parallel calls and D1-over-Rivet calls can overlap; totals are not additive. */
export type RequestTimings = { dbQueryMs: number; dbCalls: number; rivetMs: number; rivetCalls: number };
const timings = new AsyncLocalStorage<RequestTimings>();

export function withRequestTimings<T>(record: RequestTimings, work: () => T): T {
  return timings.run(record, work);
}

async function measure<T>(kind: 'db' | 'rivet', work: () => Promise<T>): Promise<T> {
  const record = timings.getStore();
  if (!record) return work();
  const start = performance.now();
  try { return await work(); }
  finally {
    const elapsed = Math.max(0, performance.now() - start);
    if (kind === 'db') { record.dbCalls++; record.dbQueryMs += elapsed; }
    else { record.rivetCalls++; record.rivetMs += elapsed; }
  }
}

/** Whether the current request opted into the bounded timing instrumentation. */
export function isRequestTimingActive(): boolean { return timings.getStore() !== undefined; }

/** Wrap only a concrete actor/transport RPC, never an entire request. */
export function measureRivetCall<T>(work: () => Promise<T>): Promise<T> { return measure('rivet', work); }

/** A request-local D1 view. Preserve the original statement for batch(), and
 * preserve binding receivers for native Cloudflare objects. */
export function timedD1(db: D1Database): D1Database {
  const originals = new WeakMap<object, object>();
  const wrapStatement = (statement: any): any => {
    const proxy = new Proxy(statement, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        if (prop === 'bind') return (...args: unknown[]) => wrapStatement(value.apply(target, args));
        if (prop === 'first' || prop === 'all' || prop === 'run' || prop === 'raw') {
          return (...args: unknown[]) => measure('db', () => value.apply(target, args));
        }
        return value.bind(target);
      },
    });
    originals.set(proxy, statement);
    return proxy;
  };
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'prepare') return (...args: unknown[]) => wrapStatement(value.apply(target, args));
      if (prop === 'batch') return (statements: object[]) => measure('db', () => value.call(target, statements.map(s => originals.get(s) || s)));
      if (prop === 'exec' || prop === 'dump') return (...args: unknown[]) => measure('db', () => value.apply(target, args));
      return value.bind(target);
    },
  });
}
