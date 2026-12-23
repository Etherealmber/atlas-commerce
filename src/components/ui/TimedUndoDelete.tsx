import type { FC, ReactNode, CSSProperties } from 'react';
import { Trash2 } from 'lucide-react';

interface TimedUndoDeleteProps {
  /** Retained for call-site compatibility; deletes are immediate now. */
  initialSeconds?: number;
  deleteLabel?: string;
  undoLabel?: string;
  icon?: ReactNode;
  onConfirm?: () => void;
  onDelete?: () => void;
  className?: string;
  width?: string;
  /** Compact icon control. */
  iconOnly?: boolean;
}

const RED = '#ef4444';

/**
 * Immediate icon-only delete button. Destructive confirmation stays in the
 * existing dialog flow; there is no timer or multi-step armed state.
 */
export const TimedUndoDelete: FC<TimedUndoDeleteProps> = ({
  deleteLabel = 'Supprimer',
  onConfirm,
  onDelete,
  className = '',
  width = '34px',
  iconOnly = false,
}) => {
  const commit = onConfirm || onDelete || (() => {});
  const wrapStyle: CSSProperties = {
    display: 'inline-flex',
    width,
    minWidth: width,
    maxWidth: width,
    flex: `0 0 ${width}`,
    verticalAlign: 'middle',
  };
  const btnStyle: CSSProperties = {
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: 36,
    padding: 0,
    borderRadius: 999,
    border: 'none',
    cursor: 'pointer',
    userSelect: 'none',
    background: RED,
    color: '#ffffff',
    WebkitTextFillColor: '#ffffff',
    boxShadow: 'none',
    outline: 'none',
  };

  return (
    <div
      className={`ac-timed-delete${iconOnly ? ' ac-timed-delete--icon' : ''} ${className}`.trim()}
      style={wrapStyle}
      data-atlas-delete="1"
    >
      <button
        type="button"
        aria-label={deleteLabel}
        title={deleteLabel}
        data-tooltip={deleteLabel}
        className="ac-timed-delete-btn"
        data-atlas-delete-btn="1"
        onClick={commit}
        style={btnStyle}
      >
        <Trash2 size={16} aria-hidden="true" />
      </button>
    </div>
  );
};
