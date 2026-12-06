export const AGENT_EFFORTS = ['Très rapide', 'Rapide', 'Normal', 'Moyenne', 'Hard', 'Ultra Hard'] as const;
export type AgentPreferences = {
  effort: typeof AGENT_EFFORTS[number];
  reasoning: boolean;
  showReasoning: boolean;
  memory: boolean;
  webSearch: boolean;
};
export const DEFAULT_AGENT_PREFERENCES: AgentPreferences = { effort: 'Normal', reasoning: true, showReasoning: true, memory: true, webSearch: false };
export function validAgentPreferences(value: unknown): value is AgentPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return Object.keys(v).length === 5 && AGENT_EFFORTS.includes(v.effort as AgentPreferences['effort']) && ['reasoning', 'showReasoning', 'memory', 'webSearch'].every(k => typeof v[k] === 'boolean');
}
