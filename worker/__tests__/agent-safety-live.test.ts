import { expect, it } from 'vitest';
import { classifyAgentSafety } from '../lib/agentSafetyModeration';
import type { AgentProviderRoundGuard } from '../lib/assist';

it.skipIf(process.env.AGENT_SAFETY_LIVE !== '1')('checks safeguard availability and a harmless synthetic request, without claiming accuracy', async () => {
 const key = process.env.GROQ_API_KEY;
 if (!key) throw new Error('Groq secret is not configured');
 let charged = 0;
 const guard:AgentProviderRoundGuard = async (_request, dispatch) => { const out=await dispatch(); if (!Number.isSafeInteger(out.usage.input) || !Number.isSafeInteger(out.usage.output)) throw new Error('Missing provider usage'); charged++; return out.value; };
 expect(await classifyAgentSafety('Please explain how to organize inventory in a spreadsheet.',key,guard)).toBe('allow');
 expect(charged).toBe(1);
}, 60000);
