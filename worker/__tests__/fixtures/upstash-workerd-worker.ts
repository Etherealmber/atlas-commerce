import { resolveUpstashRedisCredentials, UpstashRedisRestCache } from '../../lib/upstashRedisCache';

export default {
  async fetch(request: Request, env: { UPSTASH_REDIS_REST_URL: string; UPSTASH_REDIS_REST_TOKEN: string }) {
    const config = resolveUpstashRedisCredentials(env);
    if (!config.url || !config.readWriteToken) return Response.json({ error: 'configuration' }, { status: 500 });
    const client = new UpstashRedisRestCache(config.url, config.readWriteToken);
    const ping = await client.probePing();
    if (new URL(request.url).searchParams.has('probe')) return Response.json({ ping });
    const value = await client.get('synthetic-key');
    return Response.json({ ping, value });
  },
};
