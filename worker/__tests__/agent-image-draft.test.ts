import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { deleteAgentImagesDraft, getAgentImageDraft, putAgentImageDraft } from '../../experiments/agent-storage/images';
import { encryptAgentPayload } from '../../experiments/agent-storage/crypto';

const account = 'a'.repeat(64); const other = 'b'.repeat(64);
const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(42)));
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWMQkdP4D8IACV8CsyEAFtAAAAAASUVORK5CYII=';
const fence = { begin: async () => true, finish: async () => true };
function fakeBucket() {
  const objects = new Map<string, string>();
  const bucket = {
    put: vi.fn(async (path: string, value: string) => { objects.set(path, value); return {}; }),
    get: vi.fn(async (path: string) => { const value = objects.get(path); return value === undefined ? null : { size: value.length, text: async () => value }; }),
    list: vi.fn(async ({ prefix, limit }: any) => { const paths = [...objects.keys()].filter(k => k.startsWith(prefix)); return { objects: paths.slice(0, limit).map(path => ({ key: path })), truncated: paths.length > limit }; }),
    delete: vi.fn(async (paths: string | string[]) => { for (const path of Array.isArray(paths) ? paths : [paths]) objects.delete(path); }),
  };
  return { bucket: bucket as any, mock: bucket, objects };
}
describe('isolated Agent image prototype', () => {
  it('encrypts data and binds ciphertext to account, thread and image id', async () => {
    const { bucket, objects } = fakeBucket();
    const id = await putAgentImageDraft(bucket, fence, key, account, 'thread', image);
    const path = `agent-images/v1/${account}/thread/${id}`;
    expect(objects.get(path)).not.toContain('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWMQkdP4D8IACV8CsyEAFtAAAAAASUVORK5CYII=');
    const stored = await getAgentImageDraft(bucket, key, account, 'thread', id);
    expect(stored).toMatch(/^data:image\/webp;base64,/);
    expect(await sharp(Buffer.from(stored!.split(',')[1], 'base64')).metadata()).toMatchObject({format:'webp',width:2,height:1});
    const anotherId = 'f'.repeat(32);
    objects.set(`agent-images/v1/${other}/thread/${id}`, objects.get(path)!);
    objects.set(`agent-images/v1/${account}/other/${id}`, objects.get(path)!);
    objects.set(`agent-images/v1/${account}/thread/${anotherId}`, objects.get(path)!);
    await expect(getAgentImageDraft(bucket, key, other, 'thread', id)).rejects.toThrow();
    await expect(getAgentImageDraft(bucket, key, account, 'other', id)).rejects.toThrow();
    await expect(getAgentImageDraft(bucket, key, account, 'thread', anotherId)).rejects.toThrow();
  });
  it('rejects malformed, oversized and path-traversal inputs without writing', async () => {
    const { bucket, mock } = fakeBucket();
    for (const data of ['data:text/html;base64,YQ==', 'data:image/png;base64,@@', 'data:image/png;base64,' + 'A'.repeat(1_400_000)])
      await expect(putAgentImageDraft(bucket, fence, key, account, 'thread', data)).rejects.toThrow();
    await expect(putAgentImageDraft(bucket, fence, key, account, '../thread', image)).rejects.toThrow();
    expect(mock.put).not.toHaveBeenCalled();
  });
  it('deletes in bounded retryable batches without touching another thread', async () => {
    const { bucket, objects, mock } = fakeBucket();
    for (let n = 0; n < 205; n++) objects.set(`agent-images/v1/${account}/thread/${n}`, 'cipher');
    const otherPath = `agent-images/v1/${account}/thread2/image`; objects.set(otherPath, 'cipher');
    expect(await deleteAgentImagesDraft(bucket, account, 'thread', 2)).toEqual({ complete: false, deleted: 200 });
    mock.delete.mockRejectedValueOnce(new Error('R2 unavailable'));
    await expect(deleteAgentImagesDraft(bucket, account, 'thread')).rejects.toThrow();
    expect(await deleteAgentImagesDraft(bucket, account, 'thread')).toEqual({ complete: true, deleted: 5 });
    expect(objects.has(otherPath)).toBe(true);
    expect(await deleteAgentImagesDraft(bucket, account, 'thread')).toEqual({ complete: true, deleted: 0 });
  });
});

it('fences upload against deletion and retains uncertain writes', async () => {
  const { bucket, mock, objects } = fakeBucket();
  const racing = { begin: vi.fn(async () => true), finish: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true) };
  await expect(putAgentImageDraft(bucket, racing, key, account, 'thread', image)).rejects.toMatchObject({ stage: 'fence_finish' });
  expect(objects.size).toBe(0);
  expect(racing.finish.mock.calls.map((call: any[]) => call[3])).toEqual([false, true]);
  const uncertain = { begin: vi.fn(async () => true), finish: vi.fn(async () => true) };
  mock.put.mockRejectedValueOnce(new Error('unknown PUT outcome'));
  await expect(putAgentImageDraft(bucket, uncertain, key, account, 'thread', image)).rejects.toMatchObject({stage: 'r2_put'});
  expect(uncertain.finish).not.toHaveBeenCalled();
  const denied = { begin: vi.fn(async () => false), finish: vi.fn(async () => true) };
  const puts = mock.put.mock.calls.length;
  await expect(putAgentImageDraft(bucket, denied, key, account, 'thread', image)).rejects.toMatchObject({stage: 'fence_begin'});
  expect(mock.put).toHaveBeenCalledTimes(puts);
});

it('rejects spoofed image signatures before reserving an upload or writing R2', async () => {
  const { bucket, mock } = fakeBucket();
  const guarded = { begin: vi.fn(async () => true), finish: vi.fn(async () => true) };
  const bad = [
    'data:image/png;base64,aGVsbG8=',
    'data:image/jpeg;base64,R0lGODlh',
    'data:image/gif;base64,/9j/',
    'data:image/webp;base64,UklGRgAAAAA=',
  ];
  for (const value of bad) await expect(putAgentImageDraft(bucket, guarded, key, account, 'thread', value)).rejects.toThrow('signature');
  expect(guarded.begin).not.toHaveBeenCalled(); expect(mock.put).not.toHaveBeenCalled();
});

it('checks dimensions and MIME headers before any intent or R2 write', async () => {
  const { bucket, mock } = fakeBucket();
  const guarded = { begin: vi.fn(async () => true), finish: vi.fn(async () => true) };
  const tinyPng=Buffer.from(image.split(',')[1],'base64');
  const huge=Buffer.from(tinyPng); huge.writeUInt32BE(5000,16); huge.writeUInt32BE(5000,20);
  const url=(mime:string, bytes:Buffer) => `data:${mime};base64,${bytes.toString('base64')}`;
  for (const value of [url('image/png',huge),url('image/png',tinyPng.subarray(0,8))]) await expect(putAgentImageDraft(bucket,guarded,key,account,'thread',value)).rejects.toThrow();
  expect(guarded.begin).not.toHaveBeenCalled();expect(mock.put).not.toHaveBeenCalled();
  for (const format of ['png','jpeg','webp'] as const) {
    const data=await sharp({create:{width:3,height:2,channels:3,background:'#369'}}).toFormat(format).toBuffer();
    expect(await putAgentImageDraft(bucket,guarded,key,account,'thread',url(`image/${format}`,data))).toMatch(/^[a-f0-9]{32}$/);
  }
});

it('re-encodes legacy preview objects on read and never returns corrupt or animated legacy bytes', async () => {
  const {bucket,objects}=fakeBucket();const id='c'.repeat(32),path=`agent-images/v1/${account}/thread/${id}`;
  const store=async(value:string)=>objects.set(path,await encryptAgentPayload(key,`${account}:image:${id}`,'thread',value));
  await store(image);
  const sanitized=await getAgentImageDraft(bucket,key,account,'thread',id);expect(sanitized).toMatch(/^data:image\/webp;base64,/);expect(sanitized).not.toBe(image);
  await store('data:image/png;base64,aGVsbG8=');await expect(getAgentImageDraft(bucket,key,account,'thread',id)).rejects.toThrow();
  const gif=await sharp({create:{width:2,height:1,channels:3,background:'#eee'}}).gif().toBuffer();
  await store(`data:image/gif;base64,${gif.toString('base64')}`);await expect(getAgentImageDraft(bucket,key,account,'thread',id)).rejects.toThrow();
});
