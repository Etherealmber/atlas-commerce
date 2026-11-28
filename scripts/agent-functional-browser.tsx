// Isolated browser harness: no real API, credentials, or backend data.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { PhoneAgentMobile } from '../src/mobile/PhoneApp';
import { api } from '../src/api';

const log: { kind: string; version?: string | null }[] = [];
const previous = JSON.parse(sessionStorage.getItem('synthetic-agent-server') || '{}');
let messages: { role: string; text: string }[] = previous.messages || [];
let version: string | null = previous.version || null;
let thread: string = previous.thread || '';
let revision = previous.revision || 0;
const nullMode = new URLSearchParams(location.search).has('unavailable');
localStorage.setItem('stock_auth_user', 'synthetic-browser-user');
(api as any).assistStatus = async () => ({ data: { configured: true, agent_history: nullMode ? null : { storage: 'supabase', version_type: 'string', require_expected_version: true } } });
(api as any).getAgentThread = async (id: string) => ({ data: { messages: id === thread ? messages : [] }, meta: { storage: 'supabase', version: id === thread ? version : null } });
(api as any).putAgentThread = async (id: string, body: any) => {
  log.push({ kind: 'put', version: body.expected_version });
  if (new URLSearchParams(location.search).has('conflict') || body.expected_version !== (id === thread ? version : null)) throw new Error('CAS conflict');
  thread = id; messages = body.messages; revision++; version = `opaque:${revision}`;
  sessionStorage.setItem('synthetic-agent-server', JSON.stringify({ thread, messages, version, revision }));
  return { data: { storage: 'supabase', version } };
};
(api as any).assistChat = async (_text: string, options: any) => {
  log.push({ kind: 'chat' });
  options.onAgentEvent?.('token', { t: 'Synthetic streamed ' });
  return { data: { reply: 'Synthetic streamed answer' } };
};
(window as any).syntheticAgentLog = log;
createRoot(document.getElementById('root')!).render(<PhoneAgentMobile />);
