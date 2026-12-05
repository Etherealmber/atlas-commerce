// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AgentClarification } from '../components/agent/AgentClarification';

it('keeps choice radios accessible and supports a custom answer', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host); const submit = vi.fn();
  try {
    await act(async () => root.render(createElement(AgentClarification, { question: { question: 'Quelle page ?', options: ['Factures', 'Devis'] }, disabled: false, onSubmit: submit })));
    const radios = host.querySelectorAll<HTMLInputElement>('input[type=radio]');
    expect(radios).toHaveLength(3);
    expect(new Set([...radios].map(radio => radio.name)).size).toBe(1);
    await act(async () => radios[2].click());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Autre réponse"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, 'Stock'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(submit).toHaveBeenCalledWith('Quelle page ?\nMa réponse : Stock');
    expect(submit).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('keeps radios circular and text selectors out of fixed-width icon rules', () => {
  const controls = readFileSync('src/styles/controls.css', 'utf8');
  const radios = controls.slice(controls.indexOf('/* Compact radio choices'), controls.indexOf('html body .ph-setting-toggle', controls.indexOf('/* Compact radio choices')));
  expect(radios).toContain('width: 18px !important');
  expect(radios).toContain('height: 18px !important');
  expect(radios).toContain('radial-gradient(circle');
  expect(radios).toContain(':focus-visible');
  expect(radios).not.toContain('border: 6px');
  const app = readFileSync('src/App.css', 'utf8');
  const iconReset = app.slice(app.indexOf('/* Reset global .content button paint on PromptBar controls */'), app.indexOf('html body .atlas-agent-foot .prompt-bar button.prompt-bar__tool:hover'));
  expect(iconReset).not.toContain('prompt-bar__pick');
  const css = readFileSync('src/styles/atlas-agent-workspace.css', 'utf8');
  expect(css).toMatch(/button\.prompt-bar__pick[^{}]*\{[^}]*width: max-content !important;[^}]*max-width: none !important;[^}]*white-space: nowrap/s);
  expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*button\.prompt-bar__pick[^{}]*\{[^}]*min-height: 44px !important/s);
});
