// @vitest-environment happy-dom
import { act,createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect,it } from 'vitest';
import ModelComingSoon from '../components/ui/ModelComingSoon';

it('explains model selection is coming without selecting or submitting anything',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div');document.body.appendChild(host);const root=createRoot(host);
 try {
  await act(async()=>root.render(createElement(ModelComingSoon)));
  const button=host.querySelector('button')!;
  expect(button.getAttribute('type')).toBe('button');expect(button.getAttribute('aria-disabled')).toBe('true');
  await act(async()=>button.click());expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('Bientôt disponible');
 } finally {await act(async()=>root.unmount());host.remove();}
});
