// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import AgentPageScrollbar from '../components/agent/AgentPageScrollbar';

it('keeps page scrolling on the document and syncs the dock-side rail in both directions', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  const media = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const pageHeight = vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(2200);
  const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(1000);
  const y = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(600);
  try {
    await act(async () => root.render(createElement(AgentPageScrollbar, { enabled: true })));
    const bar = host.querySelector<HTMLElement>('.atlas-agent-page-scrollbar')!;
    expect(document.documentElement.classList.contains('atlas-agent-page-rail')).toBe(true);
    expect(bar.getAttribute('aria-label')).toBeTruthy();
    expect(bar.firstElementChild?.getAttribute('style')).toContain('2200px');
    Object.defineProperty(bar, 'scrollHeight', { configurable: true, value: 2200 });
    Object.defineProperty(bar, 'clientHeight', { configurable: true, value: 1000 });
    window.dispatchEvent(new Event('scroll'));
    expect(bar.scrollTop).toBe(600);
    bar.scrollTop = 900;
    bar.dispatchEvent(new Event('scroll'));
    expect(scroll).toHaveBeenCalledWith({ top: 900, behavior: 'instant' });
    await act(async () => root.render(createElement(AgentPageScrollbar, { enabled: false })));
    expect(document.documentElement.classList.contains('atlas-agent-page-rail')).toBe(false);
  } finally {
    await act(async () => root.unmount()); host.remove(); media.mockRestore(); scroll.mockRestore(); pageHeight.mockRestore(); height.mockRestore(); y.mockRestore();
  }
});

it('ignores delayed programmatic rail and page events during a drag', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  let pageY = 600;
  const media = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const pageHeight = vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(2200);
  const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(1000);
  const y = vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => pageY);
  try {
    await act(async () => root.render(createElement(AgentPageScrollbar, { enabled: true })));
    const bar = host.querySelector<HTMLElement>('.atlas-agent-page-scrollbar')!;
    Object.defineProperty(bar, 'scrollHeight', { configurable: true, value: 2200 });
    Object.defineProperty(bar, 'clientHeight', { configurable: true, value: 1000 });
    window.dispatchEvent(new Event('scroll'));
    expect(bar.scrollTop).toBe(600);
    bar.dispatchEvent(new Event('scroll')); // asynchronously delivered programmatic rail echo
    expect(scroll).not.toHaveBeenCalled();
    bar.scrollTop = 900;
    bar.dispatchEvent(new Event('scroll'));
    expect(scroll).toHaveBeenCalledWith({ top: 900, behavior: 'instant' });
    window.dispatchEvent(new Event('scroll')); // stale page event while drag scroll is pending
    expect(bar.scrollTop).toBe(900);
    pageY = 900;
    window.dispatchEvent(new Event('scroll'));
    expect(bar.scrollTop).toBe(900);
    pageY = 1000;
    window.dispatchEvent(new Event('scroll'));
    expect(bar.scrollTop).toBe(1000);
  } finally {
    await act(async () => root.unmount()); host.remove(); media.mockRestore(); scroll.mockRestore(); pageHeight.mockRestore(); height.mockRestore(); y.mockRestore();
  }
});
