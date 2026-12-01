import { expect, it, vi } from 'vitest';
import { uploadPreviewImageReferences } from '../lib/agentPreviewImageUpload';

const cap = { storage: 'supabase-preview', image_api: 'experimental' };
const snapshot = { meta: { storage: 'supabase-preview', version: 'v1', empty: false } };
const image = 'data:image/png;base64,aGVsbG8=';
const first = 'a'.repeat(32), second = 'b'.repeat(32);
function client() { return { getAgentThread: vi.fn(async () => snapshot), uploadAgentPreviewImage: vi.fn(async () => ({ data: { id: first } })) }; }

it('checks the parent before and after bounded uploads and returns only opaque references', async () => {
  const api = client(); api.uploadAgentPreviewImage.mockResolvedValueOnce({ data: { id: first } }).mockResolvedValueOnce({ data: { id: second } });
  expect(await uploadPreviewImageReferences(api, cap, 'thread', 'v1', [image, image], () => true)).toEqual([first, second]);
  expect(api.getAgentThread).toHaveBeenCalledTimes(2);
  expect(api.uploadAgentPreviewImage.mock.calls).toEqual([['thread', image], ['thread', image]]);
});

it('fails closed on invalid capability, input and missing or changed parent', async () => {
  const api = client();
  for (const args of [
    [{ ...cap, image_api: 'unavailable' }, 'thread', 'v1', [image]], [cap, '../', 'v1', [image]], [cap, 'thread', '', [image]],
    [cap, 'thread', 'v1', [image, 'bad']], [cap, 'thread', 'v1', Array(5).fill(image)], [cap, 'thread', 'v1', ['data:image/png;base64,AB==']], [cap, 'thread', 'v1', ['data:image/gif;base64,R0lGODlh']],
  ] as Array<[typeof cap, string, string, string[]]>) await expect(uploadPreviewImageReferences(api, ...args, () => true)).rejects.toThrow();
  expect(api.getAgentThread).not.toHaveBeenCalled(); expect(api.uploadAgentPreviewImage).not.toHaveBeenCalled();
  api.getAgentThread.mockResolvedValueOnce({ meta: { ...snapshot.meta, empty: true } });
  await expect(uploadPreviewImageReferences(api, cap, 'thread', 'v1', [image], () => true)).rejects.toThrow();
  expect(api.uploadAgentPreviewImage).not.toHaveBeenCalled();
  api.getAgentThread.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({ meta: { ...snapshot.meta, version: 'v2' } });
  await expect(uploadPreviewImageReferences(api, cap, 'thread', 'v1', [image], () => true)).rejects.toThrow('conversation a changé');
});

it('stops without returning partial references on session change, invalid receipt or ambiguous upload', async () => {
  let same = true; const api = client();
  api.uploadAgentPreviewImage.mockImplementationOnce(async () => { same = false; return { data: { id: first } }; });
  await expect(uploadPreviewImageReferences(api, cap, 'thread', 'v1', [image, image], () => same)).rejects.toThrow('session a changé');
  expect(api.uploadAgentPreviewImage).toHaveBeenCalledTimes(1);
  const bad = client(); bad.uploadAgentPreviewImage.mockResolvedValueOnce({ data: { id: '../' } });
  await expect(uploadPreviewImageReferences(bad, cap, 'thread', 'v1', [image], () => true)).rejects.toThrow('Confirmation');
  const offline = client(); offline.uploadAgentPreviewImage.mockRejectedValueOnce(new Error('unknown outcome'));
  await expect(uploadPreviewImageReferences(offline, cap, 'thread', 'v1', [image, image], () => true)).rejects.toThrow('unknown outcome');
  expect(offline.uploadAgentPreviewImage).toHaveBeenCalledTimes(1);
});

it('uploads in explicitly negotiated production mode and rejects a mismatched snapshot', async () => {
  const api = client();
  api.getAgentThread.mockResolvedValue({ meta: { storage: 'supabase', version: 'v1', empty: false } });
  expect(await uploadPreviewImageReferences(api, { storage: 'supabase', image_api: 'experimental' }, 'thread', 'v1', [image], () => true)).toEqual([first]);
  await expect(uploadPreviewImageReferences(api, cap, 'thread', 'v1', [image], () => true)).rejects.toThrow();
});
