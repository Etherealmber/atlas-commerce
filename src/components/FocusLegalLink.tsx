import { Link, useLocation, type LinkProps } from 'react-router-dom';
import { focusOverlayState } from '../lib/focusOverlay';

/** Keep the original workspace when navigating between legal documents. */
export function FocusLegalLink(props: LinkProps) {
  const location = useLocation();
  const background = (location.state as { backgroundLocation?: unknown } | null)?.backgroundLocation;
  return <Link {...props} state={background ? focusOverlayState(location) : props.state} />;
}
