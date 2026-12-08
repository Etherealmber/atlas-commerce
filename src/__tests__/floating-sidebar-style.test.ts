import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/floating-sidebar.css', 'utf8');
const main = readFileSync('src/main.tsx', 'utf8');

describe('shared floating navigation styling', () => {
  it('loads before the dark theme guard and styles both navigation rails', () => {
    expect(main.indexOf("import './styles/floating-sidebar.css'")).toBeGreaterThan(-1);
    expect(main.indexOf("import './styles/floating-sidebar.css'")).toBeLessThan(main.indexOf("import './styles/dark-force.css'"));
    expect(css).toContain('aside.sidebar.ac-sidebar, aside.atlas-focus-sidebar');
    expect(css).toContain('border-radius: 22px');
    expect(css).toContain('html[data-theme="dark"]');
  });
  it('keeps collapsed navigation and reduced motion usable', () => {
    expect(css).toContain('width: 56px');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('html[dir="rtl"]');
  });
});
