import { useEffect, useRef } from 'react';

/** Native scrollbar proxy for the underlying page; the document remains its scroll owner. */
export default function AgentPageScrollbar({ enabled }: { enabled: boolean }) {
  const rail = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled) return;
    const bar = rail.current, fill = spacer.current;
    if (!bar || !fill) return;
    const media = window.matchMedia('(min-width: 901px)');
    // Scroll events are asynchronous. A temporary boolean around scrollTo does
    // not prevent a later page/rail event from echoing stale positions back.
    let pendingRailTop: number | null = null;
    let pendingPage: { top: number; at: number } | null = null;
    const pageMax = () => Math.max(0, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - window.innerHeight);
    const railMax = () => Math.max(0, bar.scrollHeight - bar.clientHeight);
    const syncFromPage = () => {
      if (!media.matches) return;
      if (pendingPage) {
        if (Math.abs(window.scrollY - pendingPage.top) <= 2) pendingPage = null;
        else if (performance.now() - pendingPage.at < 250) return;
        else pendingPage = null;
      }
      const max = pageMax();
      const top = max ? window.scrollY / max * railMax() : 0;
      if (Math.abs(bar.scrollTop - top) > 1) {
        bar.scrollTop = top;
        pendingRailTop = bar.scrollTop;
      }
    };
    const size = () => {
      const active = media.matches;
      document.documentElement.classList.toggle('atlas-agent-page-rail', active);
      if (!active) { pendingRailTop = null; pendingPage = null; return; }
      const height = pageMax() + window.innerHeight;
      const nextHeight = `${height}px`;
      if (fill.style.height !== nextHeight) fill.style.height = nextHeight;
      const visibility = height > window.innerHeight + 1 ? 'visible' : 'hidden';
      if (bar.style.visibility !== visibility) bar.style.visibility = visibility;
      syncFromPage();
    };
    const syncToPage = () => {
      if (!media.matches) return;
      if (pendingRailTop !== null) {
        const echo = Math.abs(bar.scrollTop - pendingRailTop) <= 1;
        pendingRailTop = null;
        if (echo) return;
      }
      const max = railMax();
      const top = max ? bar.scrollTop / max * pageMax() : 0;
      if (Math.abs(window.scrollY - top) < 2) { pendingPage = null; return; }
      pendingPage = { top, at: performance.now() };
      window.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
    };
    // A new gesture outside the proxy is intentional page input, not an echo.
    const onPageInput = (event: Event) => { if (!(event.target instanceof Node) || !bar.contains(event.target)) pendingPage = null; };
    size();
    window.addEventListener('scroll', syncFromPage, { passive: true });
    window.addEventListener('resize', size);
    window.addEventListener('wheel', onPageInput, { passive: true });
    window.addEventListener('pointerdown', onPageInput, { passive: true });
    window.addEventListener('keydown', onPageInput);
    bar.addEventListener('scroll', syncToPage, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(size);
    observer?.observe(document.documentElement); observer?.observe(document.body);
    return () => {
      document.documentElement.classList.remove('atlas-agent-page-rail');
      window.removeEventListener('scroll', syncFromPage);
      window.removeEventListener('resize', size);
      window.removeEventListener('wheel', onPageInput);
      window.removeEventListener('pointerdown', onPageInput);
      window.removeEventListener('keydown', onPageInput);
      bar.removeEventListener('scroll', syncToPage);
      observer?.disconnect();
    };
  }, [enabled]);
  if (!enabled) return null;
  return <div ref={rail} className="atlas-agent-page-scrollbar" role="region" aria-label="Faire défiler la page" tabIndex={0}><div ref={spacer} /></div>;
}
