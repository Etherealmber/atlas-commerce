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
    let syncing = false;
    const size = () => {
      const active = media.matches;
      document.documentElement.classList.toggle('atlas-agent-page-rail', active);
      if (!active) return;
      const height = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, window.innerHeight);
      fill.style.height = `${height}px`;
      bar.style.visibility = height > window.innerHeight + 1 ? 'visible' : 'hidden';
      syncFromPage();
    };
    const syncFromPage = () => {
      if (!media.matches || syncing) return;
      const pageMax = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const barMax = Math.max(0, bar.scrollHeight - bar.clientHeight);
      const top = pageMax ? window.scrollY / pageMax * barMax : 0;
      if (Math.abs(bar.scrollTop - top) > 1) bar.scrollTop = top;
    };
    const syncToPage = () => {
      if (!media.matches) return;
      const pageMax = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const barMax = Math.max(0, bar.scrollHeight - bar.clientHeight);
      const top = barMax ? bar.scrollTop / barMax * pageMax : 0;
      if (Math.abs(window.scrollY - top) < 2) return;
      syncing = true;
      window.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
      syncing = false;
    };
    size();
    window.addEventListener('scroll', syncFromPage, { passive: true });
    window.addEventListener('resize', size);
    bar.addEventListener('scroll', syncToPage, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(size);
    observer?.observe(document.documentElement); observer?.observe(document.body);
    return () => {
      document.documentElement.classList.remove('atlas-agent-page-rail');
      window.removeEventListener('scroll', syncFromPage);
      window.removeEventListener('resize', size);
      bar.removeEventListener('scroll', syncToPage);
      observer?.disconnect();
    };
  }, [enabled]);
  if (!enabled) return null;
  return <div ref={rail} className="atlas-agent-page-scrollbar" role="region" aria-label="Faire défiler la page" tabIndex={0}><div ref={spacer} /></div>;
}
