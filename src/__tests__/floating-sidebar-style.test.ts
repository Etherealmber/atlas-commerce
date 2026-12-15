import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/floating-sidebar.css', 'utf8');
const darkCss = readFileSync('src/styles/dark-force.css', 'utf8');
const main = readFileSync('src/main.tsx', 'utf8');

describe('shared floating navigation styling', () => {
  it('loads before the dark theme guard and styles both navigation rails', () => {
    expect(main.indexOf("import './styles/floating-sidebar.css'")).toBeGreaterThan(-1);
    expect(main.indexOf("import './styles/floating-sidebar.css'")).toBeLessThan(main.indexOf("import './styles/dark-force.css'"));
    expect(css).toContain('aside.sidebar.ac-sidebar, aside.atlas-focus-sidebar');
    expect(css).toContain('border-radius: 22px');
    expect(css).toContain('html[data-theme="dark"]');
  });
  it('keeps the collapsed primary rail at reference spacing with a clear active marker', () => {
    expect(darkCss).toContain('width: 64px !important;');
    expect(darkCss).toContain('flex: 0 0 44px !important;');
    expect(darkCss).toContain('gap: 4px !important;');
    expect(darkCss).toContain('inset 3px 0 0 #fafafa !important');
    expect(darkCss).toContain('color: #aeb6c9 !important;');
    expect(darkCss).toContain('color: #e4e4e7 !important;');
    expect(darkCss).toContain('height: 100dvh !important;');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('html[dir="rtl"]');
  });
  it('keeps the desktop primary rail compact and Settings at the bottom', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    const userMenu = readFileSync('src/components/shell/TopbarUserMenu.tsx', 'utf8');
    expect(app).toContain('const sidebarCollapsed = !mobileNavOpen');
    expect(app).not.toContain('setSidebarCollapsed');
    expect(app).toContain('className="sidebar-settings-nav"');
    expect(userMenu).not.toContain('ac-user-dropdown-settings-mobile');
    expect(css).toContain('.ac-user-dropdown-settings-mobile { display: none !important; }');
    expect(css).toContain('inset-inline-start: 72px !important');
  });

  it('centers the separate settings control and keeps it still on hover', () => {
    expect(css).toMatch(/nav\.sidebar-settings-nav:not\(#rail-a\):not\(#rail-b\) \{[^}]*align-items: center !important; justify-content: center !important;/);
    expect(css).toMatch(/nav\.sidebar-settings-nav a:not\(#rail-a\):not\(#rail-b\):hover \{ transform: none !important;/);
  });

});
