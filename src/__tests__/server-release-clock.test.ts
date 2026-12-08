import { afterEach, describe, expect, it, vi } from 'vitest';
import { readServerClock } from '../lib/useReleaseNow';

afterEach(() => vi.restoreAllMocks());
describe('Cloudflare release clock', () => {
  it('uses the worker time and advances with a monotonic clock', async () => {
    const perf = vi.spyOn(performance, 'now');
    perf.mockReturnValueOnce(100).mockReturnValueOnce(120).mockReturnValueOnce(220);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: { time: '2026-10-20T12:00:00.000Z' } })));
    const clock = await readServerClock();
    expect(clock().toISOString()).toBe('2026-10-20T12:00:00.110Z');
  });
  it('rejects unavailable or malformed time so the caller can use a fallback', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(new Response(JSON.stringify({ data: { time: 'invalid' } })));
    await expect(readServerClock()).rejects.toThrow('Server clock unavailable');
    await expect(readServerClock()).rejects.toThrow('Invalid server clock');
    expect(fetcher).toHaveBeenCalledWith('/api/health', expect.objectContaining({ cache: 'no-store' }));
  });
});
