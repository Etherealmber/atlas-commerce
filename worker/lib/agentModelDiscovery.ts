import { rateLimit } from './security';

export type DiscoveredModel = { id: string; agent: boolean; vision: boolean; tested_at: string };
const KEY = 'agent_model_discovery_v1';
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/;
// Tiny generated red PNG; the test contains no user content.
const RED_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVQokWP4z8BAEmIY1cAwGkr/h2vSAACQ+f8BxdOlvwAAAABJRU5ErkJggg==';
export async function readDiscoveredModels(db: D1Database | undefined): Promise<DiscoveredModel[]> {
  if (!db) return [];
  const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
  if (!row) return [];
  let value: unknown; try { value = JSON.parse(String(row.value)); } catch { throw new Error('Invalid discovered models'); }
  if (!Array.isArray(value) || value.length > 100 || value.some(m => !m || typeof m.id !== 'string' || !ID.test(m.id) || typeof m.agent !== 'boolean' || typeof m.vision !== 'boolean' || typeof m.tested_at !== 'string' || !Number.isFinite(Date.parse(m.tested_at)))) throw new Error('Invalid discovered models');
  return value;
}
async function probe(key: string, model: string, vision: boolean): Promise<boolean | null> {
  const body = vision ? {
    model, max_tokens: 128, temperature: 0,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'What is the color of the image? Reply with one English word.' }, { type: 'image_url', image_url: { url: RED_PIXEL } }] }],
  } : {
    model, max_tokens: 256, temperature: 0,
    tools: [{ type: 'function', function: { name: 'atlas_test', description: 'A test function', parameters: { type: 'object', properties: {}, additionalProperties: false } } }],
    tool_choice: { type: 'function', function: { name: 'atlas_test' } },
    messages: [{ role: 'user', content: 'Call the atlas_test function.' }],
  };
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status === 429 || response.status === 401 || response.status === 403 || response.status >= 500) return null;
    if (!response.ok || !response.body) return false;
    const reader = response.body.getReader(); let size = 0; const chunks: Uint8Array[] = [];
    for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 65536) { await reader.cancel(); return false; } chunks.push(part.value); }
    const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const result = JSON.parse(new TextDecoder().decode(bytes));
    const message = result?.choices?.[0]?.message;
    return vision ? typeof message?.content === 'string' && /\bred\b/i.test(message.content.slice(0, 256)) : Array.isArray(message?.tool_calls) && message.tool_calls.some((call: any) => call?.function?.name === 'atlas_test');
  } catch { return null; }
}

/** Admin refresh or confirmed model failure can trigger bounded synthetic probes. */
export async function discoverModels(env: any, active: string[], known: readonly { id: string }[]): Promise<DiscoveredModel[]> {
  const current = await readDiscoveredModels(env.DB);
  const existing = new Set([...known.map(m => m.id), ...current.filter(m => m.agent || m.vision || Date.now() - Date.parse(m.tested_at) < 86400000).map(m => m.id)]);
  const candidates = active.filter(id => ID.test(id) && !existing.has(id) && !/(whisper|orpheus|prompt.guard|safeguard|moderation|tts|audio)/i.test(id)).slice(0, 2);
  if (!candidates.length) return current;
  // Best-effort global abuse guard; deployment-wide quotas should also be set at Groq.
  const limit = await rateLimit(env.CACHE, 'agent-model-probes', 6, 3600);
  if (!limit.ok) return current;
  for (const id of candidates) {
    const agent = await probe(String(env.GROQ_API_KEY || ''), id, false);
    if (agent === null) break;
    const vision = await probe(String(env.GROQ_API_KEY || ''), id, true);
    if (vision === null) break;
    const item = { id, agent, vision, tested_at: new Date().toISOString() };
    const index = current.findIndex(m => m.id === id);
    if (index < 0 && current.length < 100) current.push(item); else if (index >= 0) current[index] = item;
  }
  // Merge each result using compare-and-swap so simultaneous refreshes cannot
  // remove another request's verified model (or invalidate saved selections).
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
    const latest = await readDiscoveredModels(env.DB);
    for (const item of current) {
      const index = latest.findIndex(m => m.id === item.id);
      if (index < 0 && latest.length < 100) latest.push(item);
      else if (index >= 0 && Date.parse(item.tested_at) > Date.parse(latest[index].tested_at)) latest[index] = item;
    }
    const serialized = JSON.stringify(latest);
    if (row?.value === serialized) return latest;
    const result = row
      ? await env.DB.prepare("UPDATE app_config SET value = ?, updated_at = datetime('now') WHERE key = ? AND value = ?").bind(serialized, KEY, row.value).run()
      : await env.DB.prepare("INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO NOTHING").bind(KEY, serialized).run();
    if (Number(result?.meta?.changes ?? result?.changes ?? 0) === 1) return latest;
  }
  throw new Error('Concurrent model refresh');
}
