/** Per-provider-call bridge; do not enable until certified bounds and cutover exist. */
import type { Env } from '../env';
import type { AgentProviderRoundGuard } from './assist';
import { AgentQuotaUnavailable, withAgentQuotaReservation } from './agentQuotaSupabase';

export function createAgentQuotaRoundGuard(opts: {
  env: Env;
  account: string;
  /** Must return a provider-enforced bound for *all* input plus output tokens. */
  maximumForRequest: (request: { model: string; body: string }) => number;
  fetcher?: typeof fetch;
}): AgentProviderRoundGuard {
  return async <T>(request: { model: string; body: string }, dispatch: () => Promise<{ value: T; usage: import('./agentQuotaSupabase').ProviderUsage }>): Promise<T> => {
    const maximum = opts.maximumForRequest(request);
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 40000) throw new AgentQuotaUnavailable('configuration');
    const operation = crypto.randomUUID().replaceAll('-', '');
    return withAgentQuotaReservation({ env: opts.env, account: opts.account, operation, maximum, dispatch, fetcher: opts.fetcher });
  };
}
