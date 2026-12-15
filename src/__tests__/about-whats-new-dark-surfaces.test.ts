import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const darkCss = readFileSync('src/styles/dark-force.css', 'utf8');
const finalSurfaceRules = darkCss.slice(darkCss.lastIndexOf("/* About and What's New use one neutral zinc hierarchy in dark mode:"));

describe('About and What’s New dark surfaces', () => {
  it('keeps page cards and nested rows on a shared neutral zinc scale', () => {
    expect(finalSurfaceRules).toContain('body .about-page :is(.ac-metric, .ac-panel');
    expect(finalSurfaceRules).toContain('body .wn-changelog .wn-release');
    expect(finalSurfaceRules).toContain('background: #18181b !important;');
    expect(finalSurfaceRules).toContain('background: #202024 !important;');
    expect(finalSurfaceRules).toContain('border-left-color: #3f3f46 !important;');
    expect(finalSurfaceRules).toContain('background: #27272a !important;');
  });
});
