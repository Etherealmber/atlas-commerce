import type { ReactNode } from 'react';
import { AtlasLockup } from './brand/AtlasLockup';
import './download-receipt.css';

type ReceiptFact = { label: string; value: string };

/** A decorative receipt frame around the page's real actions and release metadata. */
export default function DownloadReceipt({ children, facts, edition }: { children: ReactNode; facts: ReceiptFact[]; edition: string }) {
  return <div className="atlas-download-receipt">
    <div className="atlas-download-receipt-head">
      <span className="atlas-download-receipt-logo"><AtlasLockup markOnly height={30} play="none" label="" /></span>
      <div><strong>Atlas Commerce</strong><span>Open source · {edition}</span></div>
      <span className="atlas-download-receipt-number" aria-hidden="true">AC / 01</span>
    </div>
    <div className="atlas-download-receipt-content">{children}</div>
    <dl className="atlas-download-receipt-facts">{facts.map(fact => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>
    <div className="atlas-download-receipt-footer" aria-hidden="true"><div className="atlas-download-receipt-bars" /><span>ATLAS COMMERCE · {edition.toUpperCase()}</span></div>
  </div>;
}
