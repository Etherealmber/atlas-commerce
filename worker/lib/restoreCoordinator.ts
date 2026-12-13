import { createClient } from 'rivetkit/client';
import { rivetConfig, type RivetClientConfig } from './rivetConfig';

type RestoreStatus = 'pending' | 'running' | 'ok' | 'failed';
export type RestoreJobState = {
  id: string;
  status: RestoreStatus;
  message?: string;
  progress?: number;
  safety_key?: string | null;
  safety_sha256?: string;
  restore_scope?: string;
  preserved_tables?: string[];
  unavailable_tables?: string[];
  absent_business_tables?: string[];
  source_key?: string;
  error?: string | null;
  started_at?: string;
  finished_at?: string;
  tables?: string[];
  rows?: number;
  work_key?: string | null;
  table_index?: number;
  table_order?: string[];
  cancel?: boolean;
  start?: boolean;
  commit_started?: boolean;
  commit_payload_hash?: string;
  commit_rows?: number;
  reservation_required?: boolean;
  reservation_expires_at?: number | null;
  restore_mode?: 'atomic' | 'staged';
  safety_exported?: boolean;
  lossy_safety_tables?: string[];
  attempts?: number;
  next_attempt_at?: number | null;
  [key: string]: unknown;
};

export type RestoreJobPatch = Partial<RestoreJobState>;
export type CoordinatorBackupJob = {
  id: string;
  status: 'queued' | 'running' | 'ok' | 'failed';
  force?: boolean;
  skip_backup?: boolean;
  queued_at?: string;
  started_at?: string;
  attempt_started_at?: string;
  finished_at?: string;
  attempts?: number;
  result?: Record<string, unknown>;
  failure_code?: string;
  failure_stage?: string;
  skip_reason?: 'cooldown' | 'unchanged' | null;
  error?: string;
  [key: string]: unknown;
};

type ActionResult<T = unknown> = { ok: boolean; code?: string; data?: T; already_reserved?: boolean; already_started?: boolean };
export type RestoreCoordinatorActor = {
  health: () => Promise<{ ok: boolean; schema?: number }>;
  status: (request?: { restore_id?: string; backup_id?: string }) => Promise<{ restore: RestoreJobState | null; backup: CoordinatorBackupJob | null }>;
  reserveRestore: (job: RestoreJobState) => Promise<ActionResult<RestoreJobState>>;
  updateRestore: (request: { id: string; patch: RestoreJobPatch }) => Promise<ActionResult<RestoreJobState>>;
  startRestore: (request: { id: string; patch?: RestoreJobPatch }) => Promise<ActionResult<RestoreJobState>>;
  cancelRestore: (request: { id: string; message?: string }) => Promise<ActionResult<RestoreJobState>>;
  claimNext: (request?: { now?: number }) => Promise<{
    claimed: boolean;
    kind?: 'restore' | 'backup';
    job?: RestoreJobState | CoordinatorBackupJob;
    lease_token?: string;
    reason?: string;
  }>;
  renewLease: (request: { kind: 'restore' | 'backup'; id: string; lease_token: string }) => Promise<{ ok: boolean }>;
  updateRestoreFromWorker: (request: { id: string; lease_token: string; patch: RestoreJobPatch }) => Promise<ActionResult<RestoreJobState>>;
  retryRestore: (request: { id: string; lease_token: string; patch?: RestoreJobPatch; delay_ms?: number }) => Promise<ActionResult<RestoreJobState>>;
  finishRestore: (request: { id: string; lease_token: string; patch: RestoreJobPatch & { status: 'ok' | 'failed' } }) => Promise<ActionResult<RestoreJobState>>;
  enqueueBackup: (request: { force?: boolean; skip_backup?: boolean }) => Promise<ActionResult<CoordinatorBackupJob> & { already_running?: boolean }>;
  finishBackup: (request: {
    id: string;
    lease_token: string;
    status: 'ok' | 'failed';
    result?: Record<string, unknown>;
    failure_code?: string;
    failure_stage?: string;
    skip_reason?: 'cooldown' | 'unchanged' | null;
  }) => Promise<ActionResult<CoordinatorBackupJob>>;
};

type RestoreCoordinatorClient = {
  restoreCoordinator?: {
    getOrCreate: (key: readonly string[]) => RestoreCoordinatorActor;
  };
};
export type RestoreCoordinatorClientFactory = (config: RivetClientConfig) => RestoreCoordinatorClient;

export const RESTORE_COORDINATOR_KEY = ['atlas-restore-coordinator-v1'] as const;
const defaultClientFactory: RestoreCoordinatorClientFactory = (config) =>
  createClient(config) as unknown as RestoreCoordinatorClient;

export function createRestoreCoordinatorActor(
  env: { RIVET_ENDPOINT?: string; RIVET_TOKEN?: string },
  factory: RestoreCoordinatorClientFactory = defaultClientFactory,
): RestoreCoordinatorActor {
  const config = rivetConfig(env);
  if (!config) throw new Error('RIVET_NOT_CONFIGURED');
  let client: RestoreCoordinatorClient;
  try { client = factory(config); } catch { throw new Error('RIVET_RESTORE_COORDINATOR_UNAVAILABLE'); }
  const actor = client.restoreCoordinator?.getOrCreate(RESTORE_COORDINATOR_KEY);
  if (!actor) throw new Error('RIVET_RESTORE_COORDINATOR_UNAVAILABLE');
  return actor;
}

export async function boundedCoordinatorCall<T>(promise: Promise<T>, timeoutMs = 8_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('RIVET_RESTORE_COORDINATOR_TIMEOUT')), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
