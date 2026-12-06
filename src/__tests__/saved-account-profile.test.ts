// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { getDisplayName, listSavedAccounts, setProfileCache, setToken } from '../auth';

describe('saved account identity isolation', () => {
  beforeEach(() => { localStorage.clear(); });
  it('does not assign the previous profile to a new account and updates the correct name', () => {
    setToken('alice-token', undefined, 'alice', 'user');
    setProfileCache({ display_name: 'Alice', avatar_url: 'https://example.com/alice.png' });
    setToken('bob-token', undefined, 'bob', 'admin');
    expect(getDisplayName()).not.toBe('Alice');
    const bob = listSavedAccounts().find(a => a.username === 'bob')!;
    expect(bob.display_name).toBe('bob');
    expect(bob.avatar_url).toBe('');
    setProfileCache({ display_name: 'Bob' });
    expect(listSavedAccounts().find(a => a.username === 'bob')?.display_name).toBe('Bob');
    expect(listSavedAccounts().find(a => a.username === 'alice')?.display_name).toBe('Alice');
  });
  it('ignores malformed saved entries', () => {
    localStorage.setItem('atlas_saved_accounts', JSON.stringify([{ username: 5, token: 'x' }, { username: 'alice', token: {} }]));
    expect(listSavedAccounts()).toEqual([]);
  });
});
