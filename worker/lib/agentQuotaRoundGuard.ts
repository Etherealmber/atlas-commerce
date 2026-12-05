/** Per-provider-call bridge. Beta estimates are not strict bounds. */
import type { Env } from '../env';
import type { AgentProviderRoundGuard } from './assist';
import { AgentQuotaUnavailable, withAgentQuotaReservation } from './agentQuotaSupabase';

export function createAgentQuotaRoundGuard(opts: {
  env: Env;
  account: string;
  /** Strict mode requires a provider-enforced bound; beta can use an estimate. */
  maximumForRequest: (request: { model: string; body: string }) => number;
  allowOverrun?: boolean;
  fetcher?: typeof fetch;
}): AgentProviderRoundGuard {
  return async <T>(request: { model: string; body: string }, dispatch: () => Promise<{ value: T; usage: import('./agentQuotaSupabase').ProviderUsage }>): Promise<T> => {
    const maximum = opts.maximumForRequest(request);
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 40000) throw new AgentQuotaUnavailable('configuration');
    const operation = crypto.randomUUID().replaceAll('-', '');
    return withAgentQuotaReservation({ env: opts.env, account: opts.account, operation, maximum, dispatch, allowOverrun: opts.allowOverrun, fetcher: opts.fetcher });
  };
}
