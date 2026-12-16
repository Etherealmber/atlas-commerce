import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the avatar pencil as the only photo action and gives dialog actions explicit theme contrast', () => {
  const profile = readFileSync('src/components/ui/EditProfile.tsx', 'utf8');
  const css = readFileSync('src/styles/search-profile-polish.css', 'utf8');
  const main = readFileSync('src/main.tsx', 'utf8');
  expect(main.indexOf("import './styles/search-profile-polish.css'")).toBeLessThan(main.indexOf("import './styles/dark-force.css'"));
  expect(profile).toContain('aria-label="Changer la photo de profil"');
  expect(profile).not.toContain('className="secondary ac-edit-profile-change-photo"');
  expect(css).toContain('.ac-edit-profile-actions button.ac-edit-profile-save');
  expect(css).toContain('-webkit-text-fill-color: #18181b !important');
  expect(css).toContain('-webkit-text-fill-color: #fff !important');
  expect(css).toContain('body:has(.gsp[role="dialog"]) button.atlas-agent-fab');
});
