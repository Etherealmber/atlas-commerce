import { useState, type ReactNode } from 'react';
import ImageLightbox from './ui/ImageLightbox';

/** Opens the screenshot actually painted for the current site theme. */
export default function ZoomScreenshot({ children, label, className = '' }: { children: ReactNode; label: string; className?: string }) {
  const [src, setSrc] = useState('');
  return <>
    <button type="button" className={`ghost atlas-screenshot-zoom ${className}`} aria-label={`Agrandir : ${label}`} onClick={event => {
      const theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const root = event.currentTarget;
      const image = root.querySelector<HTMLImageElement>(`.theme-shot-img--${theme}`) || root.querySelector<HTMLImageElement>('img');
      if (image?.src) setSrc(image.src);
    }}>{children}</button>
    {src && <ImageLightbox src={src} name={label} onClose={() => setSrc('')} />}
  </>;
}
