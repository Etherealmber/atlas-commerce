import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('shows route loading immediately and keeps page content visible across query changes', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const transition = readFileSync('src/components/PageTransition.tsx', 'utf8');
  const fallback = app.slice(app.indexOf('function DelayedRouteSkeleton'), app.indexOf('function AtlasAgentDesktopFallback'));
  expect(fallback).toContain('<PageSkeleton variant={variant} />');
  expect(fallback).not.toContain('setTimeout');
  expect(transition).toContain('key={location.pathname}');
  expect(transition).toContain('initial={false}');
  expect(transition).not.toContain('opacity: 0');
});
