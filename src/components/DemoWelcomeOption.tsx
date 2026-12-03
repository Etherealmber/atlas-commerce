import { isDemoToken } from '../lib/demoSession';
import { getToken } from '../auth';
import './demo-welcome-option.css';

export default function DemoWelcomeOption({ selected, onChange, busy, error }: { selected: boolean; onChange: (value: boolean) => void; busy: boolean; error: string }) {
  if (!getToken() || isDemoToken(getToken())) return null;
  return <div className="demo-welcome-option">
    <label><input type="checkbox" checked={selected} disabled={busy} onChange={e => onChange(e.target.checked)} /> <span><strong>Essayer le mode démo · 60 minutes</strong><small>Facultatif et désactivé par défaut. Vous utiliserez des données fictives isolées. Vous pourrez quitter la démo ; le retour à votre compte nécessite une session toujours valide. Une heure par appareil toutes les 24 heures.</small></span></label>
    {error && <p role="alert">{error}</p>}
  </div>;
}
