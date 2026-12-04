import { expect, it } from 'vitest';
import { agentSnapshotImages } from '../../src/lib/agentSnapshotImages';

it('never writes temporary images to Supabase snapshots or their local cache', () => {
  const sanitize = (s: string) => s.startsWith('data:image/') ? s : '';
  const images = ['data:image/png;base64,AAAA', 'invalid'];
  expect(agentSnapshotImages(images, 'supabase', sanitize)).toBeUndefined();
  expect(agentSnapshotImages(images, 'supabase-preview', sanitize)).toBeUndefined();
  expect(agentSnapshotImages(images, 'r2', sanitize)).toEqual([images[0]]);
  expect(agentSnapshotImages(null, 'r2', sanitize)).toBeUndefined();
});
