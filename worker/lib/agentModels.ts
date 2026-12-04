import { DEFAULT_AGENT_MODEL } from './assist';

/** Models are reviewed for the operations Atlas uses; a provider listing alone does not prove compatibility. */
export const MODEL_POLICY = [
  { id: DEFAULT_AGENT_MODEL, agent: true, vision: true },
  { id: 'openai/gpt-oss-20b', agent: true, vision: false },
  { id: 'openai/gpt-oss-120b', agent: true, vision: false },
] as const;
export type ModelSelections = { agent: string; identity: string; invoice: string };
export const DEFAULT_MODELS: ModelSelections = { agent: DEFAULT_AGENT_MODEL, identity: DEFAULT_AGENT_MODEL, invoice: DEFAULT_AGENT_MODEL };
const KEY = 'agent_models_v1';

export function validModels(value: unknown): value is ModelSelections {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).sort().join(',') !== 'agent,identity,invoice') return false;
  return MODEL_POLICY.some(m => m.id === v.agent && m.agent) &&
    MODEL_POLICY.some(m => m.id === v.identity && m.vision) && MODEL_POLICY.some(m => m.id === v.invoice && m.vision);
}
export function isVisionModel(model: string): boolean { return MODEL_POLICY.some(m => m.id === model && m.vision); }
export async function readModelSelections(db: D1Database | undefined): Promise<ModelSelections> {
  // DB-less unit fixtures retain the historical default; deployed Workers have D1.
  if (!db) return { ...DEFAULT_MODELS };
  const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
  if (!row) return { ...DEFAULT_MODELS };
  let value: unknown;
  try { value = JSON.parse(String(row.value)); } catch { throw new Error('Invalid model configuration'); }
  if (!validModels(value)) throw new Error('Invalid model configuration');
  return value;
}
export async function writeModelSelections(db: D1Database, value: ModelSelections): Promise<void> {
  if (!validModels(value)) throw new Error('Invalid model configuration');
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
