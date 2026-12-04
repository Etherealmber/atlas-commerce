// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AvatarImage } from '../components/ui/AvatarImage';

vi.mock('../auth', () => ({ getAvatarUrl: () => '', sanitizeAvatarUrl: (s: string) => s }));
vi.mock('../lib/avatarCache', () => ({ avatarObjectUrl: vi.fn(), dropAvatar: vi.fn(), peekAvatarObjectUrl: vi.fn() }));

describe('default profile avatar', () => {
  it('uses a local, scalable inline SVG when the account has no photo', () => {
    const html = renderToStaticMarkup(createElement(AvatarImage, { className: 'avatar' }));
    expect(html).toContain('<svg');
    expect(html).toContain('class="avatar"');
    expect(html).not.toContain('<img');
  });
});
