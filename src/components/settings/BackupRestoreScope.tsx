export function isSupportedAbk(bytes: Uint8Array): boolean {
  return bytes.length > 16 && bytes[0] === 0x41 && bytes[1] === 0x42 && bytes[2] === 0x4b && (bytes[3] === 0x31 || bytes[3] === 0x32);
}

export function restoreScopeOption(businessOnly: boolean): { scope?: 'business_preserving_security' } {
  return businessOnly ? { scope: 'business_preserving_security' } : {};
}

export function restoreScopeExplanation(businessOnly: boolean): string {
  return businessOnly
    ? 'Restauration partielle : les données métier présentes dans la sauvegarde seront remplacées. Les comptes, accès, paramètres de sécurité et journaux actuels seront conservés. Les objets R2 ne sont pas restaurés.'
    : 'Restauration complète demandée : elle sera refusée si la sauvegarde contient des comptes ou des données de sécurité ou d’audit. Les objets R2 ne sont pas restaurés.';
}

export default function BackupRestoreScope({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="bk-restore-scope">
      <label htmlFor="bk-business-restore">
        <input id="bk-business-restore" type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />{' '}
        Restaurer uniquement les données métier (comptes et sécurité conservés), depuis R2 ou un fichier
      </label>
      <p>{restoreScopeExplanation(checked)}</p>
    </div>
  );
}
