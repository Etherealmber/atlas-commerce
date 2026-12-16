import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/floating-sidebar.css', 'utf8');
const darkCss = readFileSync('src/styles/dark-force.css', 'utf8');
const main = readFileSync('src/main.tsx', 'utf8');

function extractRuleBlock(stylesheet: string, selector: string): string {
  const start = stylesheet.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Missing CSS selector: ${selector}`);
  const openBrace = stylesheet.indexOf('{', start);
  let depth = 0;
  for (let index = openBrace; index < stylesheet.length; index += 1) {
    if (stylesheet[index] === '{') depth += 1;
    if (stylesheet[index] === '}') {
      depth -= 1;
      if (depth === 0) return stylesheet.slice(start, index + 1);
    }
  }
  throw new Error(`Unclosed CSS rule for selector: ${selector}`);
}

describe('shared floating navigation styling', () => {
  it('loads before the dark theme guard and styles both navigation rails', () => {
    expect(main.indexOf("import './styles/floating-sidebar.css'")).toBeGreaterThan(-1);
    expect(main.indexOf("import './styles/floating-sidebar.css'")).toBeLessThan(main.indexOf("import './styles/dark-force.css'"));
    expect(css).toContain('aside.sidebar.ac-sidebar, aside.atlas-focus-sidebar');
    expect(css).toContain('border-radius: 22px');
    expect(css).toContain('html[data-theme="dark"]');
  });
  it('keeps the collapsed primary rail at reference spacing with a clear active marker', () => {
    const railSelector = 'html body #root .layout.sidebar-collapsed > aside.sidebar.ac-sidebar.is-collapsed:not(#rail-a):not(#rail-b)';
    const railRule = extractRuleBlock(darkCss, railSelector);
    const primaryNavRule = extractRuleBlock(darkCss, `${railSelector} > nav:not(.sidebar-settings-nav):not(#rail-a):not(#rail-b)`);
    const navLinkRule = extractRuleBlock(darkCss, `${railSelector} > nav:not(#rail-a):not(#rail-b) a:not(#rail-a):not(#rail-b)`);
    const lightActiveRule = extractRuleBlock(darkCss, `${railSelector} > nav:not(#rail-a):not(#rail-b) a:not(#rail-a):not(#rail-b).active`);
    const darkRailSelector = 'html[data-theme="dark"] body #root .layout.sidebar-collapsed > aside.sidebar.ac-sidebar.is-collapsed:not(#rail-a):not(#rail-b)';
    const darkIdleIconRule = extractRuleBlock(darkCss, `${darkRailSelector} > nav:not(#rail-a):not(#rail-b) a:not(#rail-a):not(#rail-b):not(.active) .nav-ico`);
    const darkActiveIconRule = extractRuleBlock(darkCss, `${darkRailSelector} > nav:not(#rail-a):not(#rail-b) a:not(#rail-a):not(#rail-b).active .nav-ico`);

    expect(railRule).toContain('width: 64px !important;');
    expect(railRule).toContain('height: 100dvh !important;');
    expect(primaryNavRule).toContain('gap: 4px !important;');
    expect(navLinkRule).toContain('flex: 0 0 40px !important;');
    expect(navLinkRule).toContain('border-radius: 50% !important;');
    expect(lightActiveRule).toContain('box-shadow: inset 0 0 0 1px rgba(100, 116, 139, .2) !important;');
    expect(darkIdleIconRule).toContain('color: #aeb6c9 !important;');
    expect(darkActiveIconRule).toContain('color: #e4e4e7 !important;');
    // The final primary rule is more specific than the generic rail-link rule.
    // The Settings rule is less specific than that generic rule, so all three
    // must agree on the geometry; unrelated declarations cannot satisfy this.
    const primaryLink = extractRuleBlock(darkCss, `${railSelector} > nav:not(.sidebar-settings-nav):not(#rail-a):not(#rail-b) a:not(#rail-a):not(#rail-b)`);
    const settingsLink = extractRuleBlock(darkCss, `${railSelector} > nav.sidebar-settings-nav a:not(#rail-a):not(#rail-b)`);
    for (const rule of [navLinkRule, primaryLink, settingsLink]) {
      expect(rule).toContain('flex: 0 0 40px !important;');
      expect(rule).toContain('width: 40px !important;');
      expect(rule).toContain('height: 40px !important;');
      expect(rule).toContain('border-radius: 50% !important;');
    }
    const finalPrimaryNav = extractRuleBlock(darkCss.slice(darkCss.lastIndexOf('.atlas-quick-actions-menu { font-family:')), `${railSelector} > nav:not(.sidebar-settings-nav):not(#rail-a):not(#rail-b)`);
    expect(finalPrimaryNav).toContain('padding: 6px !important;');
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
