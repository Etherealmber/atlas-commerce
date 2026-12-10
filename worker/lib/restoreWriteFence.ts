/**
 * Durable admission and drain primitive for a future site-wide restore fence.
 * This is not a global lock until every writer participates, including work
 * that outlives an HTTP request. Never expire permits on a timer: a slow or
 * disconnected writer may still be mutating external storage.
 */
type Fence = { owner: string | null; permits: string[] };
const KEY = 'restore_write_fence_v1';
const MAX_PERMITS = 2000;
const OWNER = /^[a-zA-Z0-9_-]{1,128}$/;
const TOKEN = /^[a-f0-9-]{36}$/;

export async function handleRestoreWriteFence(state: DurableObjectState, request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method !== 'POST' && !(request.method === 'GET' && path === '/write-fence/status')) return Response.json({ success: false }, { status: 405 });
  const body = request.method === 'POST' ? await request.json().catch(() => null) as { owner?: unknown; permit?: unknown } | null : null;
  try {
    return await state.blockConcurrencyWhile(async () => {
      const stored = await state.storage.get<unknown>(KEY);
      const value: Fence = stored === undefined ? { owner: null, permits: [] } : stored as Fence;
      if (!value || (value.owner !== null && (typeof value.owner !== 'string' || !OWNER.test(value.owner))) || !Array.isArray(value.permits) || value.permits.length > MAX_PERMITS || value.permits.some(x => typeof x !== 'string' || !TOKEN.test(x)) || new Set(value.permits).size !== value.permits.length) throw new Error('invalid fence state');
      if (path === '/write-fence/status') return Response.json({ success: true, closed: value.owner !== null, active: value.permits.length });
      if (path === '/write-fence/enter') {
        if (value.owner !== null) return Response.json({ success: false, code: 'RESTORE_FENCE_CLOSED' }, { status: 503 });
        if (value.permits.length >= MAX_PERMITS) return Response.json({ success: false, code: 'RESTORE_FENCE_CAPACITY' }, { status: 503 });
        const permit = crypto.randomUUID();
        await state.storage.put(KEY, { ...value, permits: [...value.permits, permit] });
        return Response.json({ success: true, permit });
      }
      if (path === '/write-fence/leave') {
        const permit = body?.permit;
        if (typeof permit !== 'string' || !TOKEN.test(permit) || !value.permits.includes(permit)) return Response.json({ success: false, code: 'RESTORE_FENCE_PERMIT_INVALID' }, { status: 409 });
        await state.storage.put(KEY, { ...value, permits: value.permits.filter(x => x !== permit) });
        return Response.json({ success: true });
      }
      if (path === '/write-fence/begin') {
        const owner = body?.owner;
        if (typeof owner !== 'string' || !OWNER.test(owner)) return Response.json({ success: false, code: 'RESTORE_FENCE_OWNER_INVALID' }, { status: 400 });
        if (value.owner !== null && value.owner !== owner) return Response.json({ success: false, code: 'RESTORE_FENCE_BUSY' }, { status: 409 });
        if (value.owner === null) await state.storage.put(KEY, { ...value, owner });
        return Response.json({ success: true, drained: value.permits.length === 0, active: value.permits.length });
      }
      if (path === '/write-fence/end') {
        if (typeof body?.owner !== 'string' || value.owner === null || body.owner !== value.owner) return Response.json({ success: false, code: 'RESTORE_FENCE_OWNER_INVALID' }, { status: 409 });
        if (value.permits.length) return Response.json({ success: false, code: 'RESTORE_FENCE_NOT_DRAINED' }, { status: 409 });
        await state.storage.put(KEY, { ...value, owner: null });
        return Response.json({ success: true });
      }
      return Response.json({ success: false }, { status: 404 });
    });
  } catch {
    // An unknown durable state must never admit a writer or release the fence.
    return Response.json({ success: false, code: 'RESTORE_FENCE_UNAVAILABLE' }, { status: 503 });
  }
}
