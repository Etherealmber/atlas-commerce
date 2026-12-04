import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('does not mount the removed floating Android download teaser anywhere in the app shell', () => {
  expect(readFileSync('src/App.tsx', 'utf8')).not.toContain('DownloadTeaser');
});

it('keeps the home preview inside its centred grid and enlarges the desktop preview', () => {
  const css = readFileSync('src/components/download-receipt.css', 'utf8');
  expect(css).toMatch(/\.hm-hero-split \.hm-showcase\s*\{\s*width:\s*100%;\s*max-width:\s*none;\s*margin-inline:\s*0/);
  expect(css).toMatch(/\.dl-ed-hero-grid \.dl-ed-visual--desktop\s*\{\s*grid-column:\s*2\s*\/\s*13/);
  expect(css).toMatch(/\.dl-ed-hero-grid > \.atlas-download-receipt\s*\{\s*grid-column:\s*1\s*\/\s*4;[^}]*margin-top:\s*clamp\(170px/s);
});
