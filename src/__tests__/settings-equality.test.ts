import { describe, expect, it } from 'vitest';
import { settingsEqual } from '../lib/settingsEqual';

describe('settings snapshot equality', () => {
  it('returns to clean when a field changes and is restored to its saved number', () => {
    const saved = { invoice_limit: 1, company: { enabled: true } };
    const changed = { ...saved, invoice_limit: 12 };
    expect(settingsEqual(changed, saved)).toBe(false);

    const restored = { ...changed, invoice_limit: '1' };
    expect(settingsEqual(restored, saved)).toBe(true);
  });

  it('compares nested settings independent of object key order', () => {
    expect(settingsEqual(
      { company: { name: 'Atlas', tax: 20 }, flags: [1, 0] },
      { flags: [1, 0], company: { tax: 20, name: 'Atlas' } },
    )).toBe(true);
  });

  it('detects different, missing, and reordered array values', () => {
    expect(settingsEqual({ tax: 20 }, { tax: 21 })).toBe(false);
    expect(settingsEqual({ tax: 20, currency: 'MAD' }, { tax: 20 })).toBe(false);
    expect(settingsEqual({ flags: [1, 0] }, { flags: [0, 1] })).toBe(false);
  });
});
