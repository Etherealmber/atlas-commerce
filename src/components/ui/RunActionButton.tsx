import { useEffect, useRef, useState, type ComponentType } from 'react';
import { BadgeCheck, LoaderCircle, Zap } from 'lucide-react';
import { uiToast } from '../AppDialogs';

type RunActionButtonProps = {
  idleLabel?: string;
  doneLabel?: string;
  /** Return false when the operation reports its own failure. */
  onRun: () => Promise<boolean | void>;
  className?: string;
  size?: 'xs' | 'sm' | 'md';
  icon?: ComponentType<{ size?: number; strokeWidth?: number; 'aria-hidden'?: boolean }>;
};

/** One stable, intrinsically sized button: no clipped labels or simulated cancellation. */
export function RunActionButton({ idleLabel = 'Lancer', doneLabel = 'Terminé', onRun, className = '', size = 'sm', icon: IdleIcon = Zap }: RunActionButtonProps) {
  const [status, setStatus] = useState<'idle' | 'running' | 'done'>('idle');
  const running = useRef(false);
  const mounted = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; window.clearTimeout(timer.current); };
  }, []);

  const start = async () => {
    if (running.current || status === 'done') return;
    running.current = true;
    setStatus('running');
    try {
      const result = await onRun();
      if (!mounted.current) return;
      if (result === false) { setStatus('idle'); return; }
      setStatus('done');
      timer.current = window.setTimeout(() => setStatus('idle'), 2200);
    } catch {
      if (mounted.current) { setStatus('idle'); uiToast('Export impossible. Réessayez.', 'error'); }
    } finally { running.current = false; }
  };

  const iconSize = size === 'xs' ? 15 : size === 'sm' ? 16 : 22;
  const label = status === 'running' ? 'Export en cours…' : status === 'done' ? doneLabel : idleLabel;
  return <div className={`ac-run-action ${className}`.trim() }>
    <button type="button" className={`secondary ac-run-action-btn ac-run-action-btn--${size}`} onClick={() => void start()} aria-disabled={status !== 'idle'} aria-busy={status === 'running'}>
      {status === 'running' ? <LoaderCircle className="ac-run-action-spinner" size={iconSize} aria-hidden="true" /> : status === 'done' ? <BadgeCheck size={iconSize} aria-hidden="true" /> : <IdleIcon size={iconSize} strokeWidth={2.2} aria-hidden={true} />}
      <span>{label}</span>
    </button>
    <span className="sr-only" role="status">{status === 'idle' ? '' : label}</span>
  </div>;
}
