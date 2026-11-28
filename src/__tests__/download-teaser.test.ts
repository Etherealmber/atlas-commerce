import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('does not mount the removed floating Android download teaser anywhere in the app shell', () => {
  expect(readFileSync('src/App.tsx', 'utf8')).not.toContain('DownloadTeaser');
});
