// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import AccountSecurityPanel from '../components/AccountSecurityPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

it('ignores a pending 2FA read after a successful change from the device retry', async () => {
  let resolveStaleRead!: (result: any) => void;
  const getDevices = vi.spyOn(api, 'getDevices')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ data: [] } as any);
  const get2fa = vi.spyOn(api, 'get2fa')
    .mockResolvedValueOnce({ data: { enabled: false } } as any)
    .mockImplementationOnce(() => new Promise(resolve => { resolveStaleRead = resolve; }));
  const put2fa = vi.spyOn(api, 'put2fa').mockResolvedValue({ data: { enabled: true } } as any);

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(AccountSecurityPanel, { isOwner: true, role: 'owner' })));
  expect(getDevices).toHaveBeenCalledTimes(1);
  expect(get2fa).toHaveBeenCalledTimes(1);

  const retryDevices = [...host.querySelectorAll('button')].find(button => button.textContent === 'Réessayer');
  expect(retryDevices).toBeTruthy();
  await act(async () => {
    retryDevices!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(get2fa).toHaveBeenCalledTimes(2);

  const toggleTwoFa = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('2FA désactivée'));
  expect(toggleTwoFa).toBeTruthy();
  await act(async () => toggleTwoFa!.click());
  expect(put2fa).toHaveBeenCalledWith(true);
  expect([...host!.querySelectorAll('button')].some(button => button.textContent?.includes('2FA activée'))).toBe(true);

  await act(async () => {
    resolveStaleRead({ data: { enabled: false } });
    await Promise.resolve();
  });
  expect([...host.querySelectorAll('button')].some(button => button.textContent?.includes('2FA activée'))).toBe(true);
});
