import { discoverModels, readDiscoveredModels } from './agentModelDiscovery';
import { DEFAULT_AGENT_MODEL } from './assist';

/** Models are reviewed for the operations Atlas uses; a provider listing alone does not prove compatibility. */
export const MODEL_POLICY = [
  { id: DEFAULT_AGENT_MODEL, agent: true, vision: true },
  { id: 'openai/gpt-oss-20b', agent: true, vision: false },
  { id: 'openai/gpt-oss-120b', agent: true, vision: false },
] as const;
export type ModelSelections = { agent: string; agent_vision: string; identity: string; invoice: string; description: string };
export const DEFAULT_MODELS: ModelSelections = { agent: 'openai/gpt-oss-20b', agent_vision: DEFAULT_AGENT_MODEL, identity: DEFAULT_AGENT_MODEL, invoice: DEFAULT_AGENT_MODEL, description: 'openai/gpt-oss-20b' };
const KEY = 'agent_models_v1';

export function validModels(value: unknown, discovered: readonly { id: string; agent: boolean; vision: boolean }[] = []): value is ModelSelections {
  const policy: readonly { id: string; agent: boolean; vision: boolean }[] = [...MODEL_POLICY, ...discovered];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).sort().join(',') !== 'agent,agent_vision,description,identity,invoice') return false;
  return policy.some(m => m.id === v.agent && m.agent) && policy.some(m => m.id === v.description && m.agent) &&
    policy.some(m => m.id === v.agent_vision && m.vision) &&
    policy.some(m => m.id === v.identity && m.vision) && policy.some(m => m.id === v.invoice && m.vision);
}
export function isVisionModel(model: string): boolean { return MODEL_POLICY.some(m => m.id === model && m.vision); }
/** Preserve legacy text/OCR choices; legacy Agent vision was the Agent model
 * when it supported images, otherwise use the established Qwen vision default. */
function upgradeLegacyModels(value: unknown, discovered: readonly { id: string; agent: boolean; vision: boolean }[]): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(',');
  if (keys === 'agent,identity,invoice') {
    const vision = [...MODEL_POLICY, ...discovered].some(m => m.id === v.agent && m.vision) ? v.agent : DEFAULT_AGENT_MODEL;
    return { ...v, agent_vision: vision, description: v.agent };
  }
  if (keys === 'agent,agent_vision,identity,invoice') return { ...v, description: v.agent };
  return value;
}
export async function readModelSelections(db: D1Database | undefined): Promise<ModelSelections> {
  // DB-less unit fixtures retain the historical default; deployed Workers have D1.
  if (!db) return { ...DEFAULT_MODELS };
  const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
  if (!row) return { ...DEFAULT_MODELS };
  let value: unknown;
  try { value = JSON.parse(String(row.value)); } catch { throw new Error('Invalid model configuration'); }
  const discovered = await readDiscoveredModels(db);
  value = upgradeLegacyModels(value, discovered);
  if (!validModels(value, discovered)) throw new Error('Invalid model configuration');
  return value;
}
export async function writeModelSelections(db: D1Database, value: ModelSelections): Promise<void> {
  if (!validModels(value, await readDiscoveredModels(db))) throw new Error('Invalid model configuration');
  await db.prepare("INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(KEY, JSON.stringify(value)).run();
}

export async function readModelSettingsBody(request: Request): Promise<unknown> {
  if (!request.body) throw new Error('Missing body');
  const reader = request.body.getReader(); let size = 0; const chunks: Uint8Array[] = [];
  while (true) {
    const part = await reader.read(); if (part.done) break;
    size += part.value.byteLength;
    if (size > 1024) { await reader.cancel(); throw new Error('Body too large'); }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** A successful list is an availability snapshot, not a guarantee of capability or future service. */
export async function fetchActiveGroqModels(key: string): Promise<string[]> {
  if (!key) throw new Error('Provider unavailable');
  const res = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000), redirect: 'manual' });
  if (!res.ok || !res.body) throw new Error('Provider unavailable');
  const reader = res.body.getReader(); let size = 0; const chunks: Uint8Array[] = [];
  while (true) {
    const part = await reader.read(); if (part.done) break;
    size += part.value.byteLength;
    if (size > 262144) { await reader.cancel(); throw new Error('Provider response too large'); }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(data?.data) || data.data.length > 1000) throw new Error('Invalid provider response');
  return data.data.flatMap((item: any) => typeof item?.id === 'string' && item.id.length <= 120 && item.active !== false ? [item.id] : []);
}

/** Replace only selections absent from a successful provider snapshot, without overwriting concurrent admin edits. */
export async function reconcileModelSelections(db: D1Database, active: string[], discovered: readonly { id: string; agent: boolean; vision: boolean }[]): Promise<ModelSelections> {
  const current = await readModelSelections(db);
  const policy: readonly { id: string; agent: boolean; vision: boolean }[] = [...MODEL_POLICY, ...discovered];
  const next = { ...current };
  for (const kind of ['agent', 'agent_vision', 'identity', 'invoice', 'description'] as const) {
    if (active.includes(current[kind])) continue;
    const replacement = policy.find(m => active.includes(m.id) && (kind === 'agent' || kind === 'description' ? m.agent : m.vision));
    if (replacement) next[kind] = replacement.id;
  }
  if (JSON.stringify(next) === JSON.stringify(current)) return current;
  // Re-read and compare-and-swap; never overwrite an administrator's concurrent selection.
  const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
  if (!row) {
    await db.prepare("INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO NOTHING").bind(KEY, JSON.stringify(next)).run();
  } else if (JSON.stringify(upgradeLegacyModels(JSON.parse(String(row.value)), discovered)) === JSON.stringify(current)) {
    await db.prepare("UPDATE app_config SET value = ?, updated_at = datetime('now') WHERE key = ? AND value = ?").bind(JSON.stringify(next), KEY, row.value).run();
  }
  return readModelSelections(db);
}

/** Only explicit provider model-unavailable errors trigger a fresh catalog check. */
export async function recoverUnavailableModels(env: any, rejectedModel: string): Promise<ModelSelections | null> {
  try {
    const active = (await fetchActiveGroqModels(String(env.GROQ_API_KEY || '').trim())).filter(id => id !== rejectedModel);
    const discovered = await discoverModels(env, active, MODEL_POLICY);
    return await reconcileModelSelections(env.DB, active, discovered);
  } catch { return null; }
}
