import { isDemoToken } from '../lib/demoSession';
import { getToken } from '../auth';
import './demo-welcome-option.css';

export default function DemoWelcomeOption({ selected, onChange, busy, error }: { selected: boolean; onChange: (value: boolean) => void; busy: boolean; error: string }) {
  if (!getToken() || isDemoToken(getToken())) return null;
  return <div className="demo-welcome-option">
    <label><input type="checkbox" checked={selected} disabled={busy} onChange={e => onChange(e.target.checked)} /> <span><strong>Essayer le mode démo · remise à zéro après 15 min d’inactivité</strong><small>Facultatif et désactivé par défaut. Vous utiliserez des données fictives isolées. Une nouvelle session peut commencer immédiatement après la remise à zéro, sous réserve des limites quotidiennes par adresse IP : 8 nouvelles sessions et 120 connexions de démo.</small></span></label>
    {error && <p role="alert">{error}</p>}
  </div>;
}
