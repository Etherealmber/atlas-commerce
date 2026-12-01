// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { clearDemoAgentCache, demoAgentPrefix } from '../lib/demoAgentCache';

it('isolates local demo conversations by fingerprint and generation, and clears expired data', () => {
  localStorage.clear(); sessionStorage.clear();
  const token = (fp: string, gen: number, exp: number) => `atlasdemo.${fp.repeat(32)}.${gen}.${exp}.${'a'.repeat(40)}~secret`;
  const a = demoAgentPrefix(token('a', 1, 1900000000000))!;
  const b = demoAgentPrefix(token('b', 1, 1900000000000))!;
  const old = demoAgentPrefix(token('a', 2, 1800000000000))!;
  expect(a).not.toBe(b);
  expect(a).not.toContain('secret');
  localStorage.setItem(`${a}messages:x`, 'a');
  localStorage.setItem(`${b}messages:x`, 'b');
  localStorage.setItem(`${old}messages:x`, 'old');
  localStorage.setItem('real-user', 'keep');
  clearDemoAgentCache(token('a', 1, 1900000000000), 1850000000000);
  expect(localStorage.getItem(`${a}messages:x`)).toBeNull();
  expect(localStorage.getItem(`${old}messages:x`)).toBeNull();
  expect(localStorage.getItem(`${b}messages:x`)).toBe('b');
  expect(localStorage.getItem('real-user')).toBe('keep');
});
