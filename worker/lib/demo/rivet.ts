import { createClient } from 'rivetkit/client';
import type { Env } from '../../env';
import { rivetConfig, type RivetClientConfig } from '../rivetConfig';

export type DemoHubActor = {
  status: () => Promise<any>;
  session: () => Promise<any>;
  seeded: (input: { generation: number }) => Promise<any>;
  touch: (input: { generation: number }) => Promise<any>;
  query: (input: { generation: number; statement: unknown }) => Promise<any>;
  batch: (input: { generation: number; statements: unknown[] }) => Promise<any>;
  exec: (input: { generation: number; sql: string }) => Promise<any>;
  ipQuota: (input: { max: number }) => Promise<any>;
  health: () => Promise<any>;
  getLegacyCleanupCursor: () => Promise<any>;
  setLegacyCleanupCursor: (input: { cursor: string | null }) => Promise<any>;
};

export type DemoRivetClient = {
  demoHub: {
    getOrCreate(key: string | string[]): DemoHubActor;
    get(key: string | string[]): DemoHubActor;
  };
};

export type DemoRivetClientFactory = (config: RivetClientConfig) => DemoRivetClient;

const defaultFactory: DemoRivetClientFactory = (config) => createClient(config) as unknown as DemoRivetClient;

export function createDemoRivetClient(
  env: Pick<Env, 'RIVET_ENDPOINT' | 'RIVET_TOKEN'>,
  factory: DemoRivetClientFactory = defaultFactory,
): DemoRivetClient | null {
  const config = rivetConfig(env);
  return config ? factory(config) : null;
}

export function demoHubActor(client: DemoRivetClient, key: string): DemoHubActor {
  return client.demoHub.getOrCreate([key]);
}
