import { useState } from 'react';
import { ChevronDown, LockKeyhole } from 'lucide-react';
import './ModelComingSoon.css';

/** Model switching is not implemented; this control never changes a request. */
export default function ModelComingSoon() {
  const [open, setOpen] = useState(false);
  return <span className="model-coming-soon" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
    <button type="button" className="model-coming-soon__button" aria-label="Choix du modèle : bientôt disponible" aria-disabled="true" aria-expanded={open} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen(true)}>
      Modèle <ChevronDown size={12} aria-hidden="true" />
    </button>
    {open && <span className="model-coming-soon__bubble" role="tooltip"><LockKeyhole size={13} aria-hidden="true" /> Bientôt disponible</span>}
  </span>;
}
