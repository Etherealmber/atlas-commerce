import { expect, it, vi } from 'vitest';
import { preparePreviewImageExport } from '../lib/agentPreviewImageExport';
const a = 'a'.repeat(32), b = 'b'.repeat(32);
const snapshot = { data: { messages: [] }, meta: { storage: 'supabase-preview', version: 'opaque:v1' } };
const data = { data: { data_url: 'data:image/png;base64,aGVsbG8=' } };
const client = () => ({ getAgentThread: vi.fn(async () => snapshot), getAgentPreviewImage: vi.fn(async () => data) });

it('prepares bounded preview images only after both snapshot checks and authorized reads', async () => {
  const api = client();
  expect(await preparePreviewImageExport(api, 'thread', 'opaque:v1', [a, b], () => true)).toEqual({ images: [{ id: a, data_url: data.data.data_url }, { id: b, data_url: data.data.data_url }] });
  expect(api.getAgentThread).toHaveBeenCalledTimes(2);
  expect(api.getAgentPreviewImage.mock.calls).toEqual([['thread', a], ['thread', b]]);
});

it('refuses invalid selections, production storage and malformed image content', async () => {
  const api = client();
  for (const [thread, ids] of [['../', [a]], ['thread', [a, a]], ['thread', [a, '../']], ['thread', Array.from({ length: 11 }, (_, i) => i.toString(16).padStart(32, '0'))]] as Array<[string, string[]]>) {
    await expect(preparePreviewImageExport(api, thread, 'v1', ids, () => true)).rejects.toThrow();
  }
  expect(api.getAgentThread).not.toHaveBeenCalled();
  api.getAgentThread.mockResolvedValueOnce({ ...snapshot, meta: { storage: 'supabase', version: 'opaque:v1' } });
  await expect(preparePreviewImageExport(api, 'thread', 'opaque:v1', [a], () => true)).rejects.toThrow('conversation a changé');
  expect(api.getAgentPreviewImage).not.toHaveBeenCalled();
  api.getAgentPreviewImage.mockResolvedValueOnce({ data: { data_url: 'data:image/png;base64,AB==' } });
  await expect(preparePreviewImageExport(api, 'thread', 'opaque:v1', [a], () => true)).rejects.toThrow('Image invalide');
});

it('does not produce a partial export on failed image, session change, or concurrent snapshot edit', async () => {
  const api = client();
  api.getAgentPreviewImage.mockResolvedValueOnce(data).mockRejectedValueOnce(new Error('offline'));
  await expect(preparePreviewImageExport(api, 'thread', 'opaque:v1', [a, b], () => true)).rejects.toThrow('offline');
  const changed = client(); changed.getAgentThread.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({ ...snapshot, meta: { storage: 'supabase-preview', version: 'opaque:v2' } });
  await expect(preparePreviewImageExport(changed, 'thread', 'opaque:v1', [a], () => true)).rejects.toThrow('conversation a changé');
  const session = client(); let current = true;
  session.getAgentPreviewImage.mockImplementationOnce(async () => { current = false; return data; });
  await expect(preparePreviewImageExport(session, 'thread', 'opaque:v1', [a, b], () => current)).rejects.toThrow('session a changé');
  expect(session.getAgentPreviewImage).toHaveBeenCalledTimes(1);
});

it('extracts bounded explicit image references without including internal fields', async () => {
  const { collectPreviewImageReferences } = await import('../lib/agentPreviewImageExport');
  expect(collectPreviewImageReferences([{ role: 'user', text: 'Question', image_refs: [a, b, a], internal: 'secret' }])).toEqual({ messages: [{ role: 'user', text: 'Question', image_refs: [a, b, a] }], ids: [a, b] });
  expect(() => collectPreviewImageReferences([{ role: 'user', text: 'Question' }])).toThrow('Aucune image');
  expect(() => collectPreviewImageReferences([{ role: 'user', text: 'Question', image_refs: ['../'] }])).toThrow('invalides');
});

it('exports production references only when the expected storage mode matches', async () => {
  const api = client();
  api.getAgentThread.mockResolvedValue({ ...snapshot, meta: { storage: 'supabase', version: 'opaque:v1' } });
  expect(await preparePreviewImageExport(api, 'thread', 'opaque:v1', [a], () => true, 'supabase')).toEqual({ images: [{ id: a, data_url: data.data.data_url }] });
});
