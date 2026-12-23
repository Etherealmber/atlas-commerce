// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProviderHealthPanel from '../components/settings/ProviderHealthPanel';

const { apiMock } = vi.hoisted(() => ({ apiMock: { getProviderHealth: vi.fn() } }));
vi.mock('../api', () => ({ api: apiMock }));

async function mountPanel() {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  await act(async () => root.render(createElement(ProviderHealthPanel)));
  return { host, root };
}

const connectedHealth = {
  success: true,
  data: {
    checked_at: '2026-12-12T04:02:00.000Z',
    cache: {
      backend: 'upstash', wasmReady: true, scope: 'worker_isolate',
      hits: 4, misses: 2, errors: 1, writes: 3, write_errors: 1, skipped_writes: 0,
    },
    rivet: {
      selected: true,
      read_cache_selected: true,
      configured: true,
      connected: true,
      status: 'connected',
      actors: {
        counter: { status: 'healthy', latency_ms: 22, read_rpc: 'pass' },
        journalBuffer: { status: 'healthy', latency_ms: 35, pending_count: 2, oldest_pending: '2026-12-12T04:00:00.000Z', last_failure: null },
        demoHub: { status: 'healthy', latency_ms: 29, read_rpc: 'pass' },
        restoreCoordinator: { status: 'healthy', latency_ms: 41, read_rpc: 'pass', schema: 1 },
        authQr: { status: 'healthy', latency_ms: 32, read_rpc: 'pass', schema: 1 },
        readCache: { status: 'healthy', latency_ms: 27, read_rpc: 'pass', schema: 1 },
      },
    },
    upstash: { selected: true, configured: true, connected: true, status: 'connected', latency_ms: 18 },
  },
};

describe('read-only provider health in Settings', () => {
  beforeEach(() => {
    apiMock.getProviderHealth.mockReset();
    apiMock.getProviderHealth.mockResolvedValue(connectedHealth);
  });

  it('keeps cache, queue and configuration unknown while the health request is pending', async () => {
    let resolve!: (value: any) => void;
    apiMock.getProviderHealth.mockReturnValueOnce(new Promise(result => { resolve = result; }));
    const { host, root } = await mountPanel();
    try {
      expect(host.textContent).toContain('Vérification du cache partagé…');
      expect(host.textContent).toContain('Vérification de la configuration…');
      expect(host.textContent).not.toContain('0 événement(s) en attente');
      expect(host.textContent).not.toContain('Cache non sélectionné');
      expect(host.textContent).not.toContain('Configuration incomplète');
      expect(host.textContent).not.toMatch(/Hits0|Misses0/);
      await act(async () => resolve(connectedHealth));
      expect(host.textContent).toContain('2 événement(s) en attente');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows unavailable provider states after a failed first request instead of pending or zero metrics', async () => {
    apiMock.getProviderHealth.mockRejectedValueOnce(new Error('private provider detail'));
    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('Statut indisponible');
      expect(host.textContent).toContain('cache partagé n’a pas pu être chargé');
      expect(host.textContent).toContain('statut des fournisseurs est momentanément indisponible');
      expect(host.textContent).not.toContain('0 événement(s) en attente');
      expect(host.textContent).not.toMatch(/Hits0|Misses0|Écritures OK0/);
      expect(host.textContent).not.toContain('private provider detail');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows real Rivet Actor status and Upstash PING without a synthetic write probe', async () => {
    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(apiMock.getProviderHealth).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain('Rivet & Upstash');
      expect(host.textContent).toContain('Actor counter');
      expect(host.textContent).toContain('Actor journalBuffer');
      expect(host.textContent).toContain('Actor demoHub');
      expect(host.textContent).toContain('Actor restoreCoordinator');
      expect(host.textContent).toContain('Actor authQr');
      expect(host.textContent).toContain('Actor readCache');
      expect(host.textContent).toContain('Cache Rivet sélectionné pour les lectures partagées.');
      expect(host.textContent).toContain('6/6 sondes OK');
      expect(host.textContent).toContain('Schéma 1');
      expect(host.querySelector('.database-health__cluster')?.classList.contains('database-health__cluster--success')).toBe(true);
      expect(host.querySelector('.database-health__upstash')?.classList.contains('database-health__upstash--success')).toBe(true);
      expect(host.textContent).toContain('2 événement(s) en attente');
      expect(host.textContent).toContain('Upstash Redis');
      expect(host.textContent).toContain('PING 18 ms');
      expect(host.textContent).toContain('Activité locale · Upstash · hit 4 · miss 2 · erreurs 1');
      expect(host.textContent).toContain('écritures fournisseur réussies 3');
      expect(host.textContent).toContain('Compteurs de cet isolate Worker uniquement');
      expect(host.textContent).toContain('ProtocoleWASMRust/WASM actif');
      expect(host.textContent).toContain('Protocole actif : Rust/WASM.');
      expect(host.textContent).not.toContain('enveloppe synthétique');
      expect(host.textContent).not.toContain('Tester JournalBuffer');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows the readCache actor unavailable before it is deployed and reports that Rivet reads are off', async () => {
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        rivet: {
          ...connectedHealth.data.rivet,
          status: 'partial',
          read_cache_selected: false,
          actors: {
            ...connectedHealth.data.rivet.actors,
            readCache: { status: 'unavailable', latency_ms: 14, read_rpc: 'fail' },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('Actor readCache');
      expect(host.textContent).toContain('5/6 sondes OK');
      expect(host.textContent).toContain('Cache Rivet non sélectionné ; lectures via Upstash.');
      expect(host.textContent).not.toContain('6/6 sondes OK');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('indicates the TypeScript/JSON protocol when Upstash is selected without WASM', async () => {
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        cache: { ...connectedHealth.data.cache, wasmReady: false },
      },
    });
    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('ProtocoleJSONrepli TypeScript/JSON');
      expect(host.textContent).toContain('Protocole actif : TypeScript/JSON (repli).');
      expect(host.textContent).toContain('PING 18 ms');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows sanitized shared-cache operation failures independently of a successful PING', async () => {
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        cache: {
          ...connectedHealth.data.cache,
          last_failure: {
            operation: 'cache_write',
            category: 'auth_rejected',
            at: '2026-12-12T04:03:00.000Z',
            diagnostic: {
              stage: 'upstash_http', httpStatus: 401, credentialSource: 'worker_env', reason: 'auth_rejected',
            },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('PING 18 ms');
      expect(host.querySelector('.database-health__upstash')?.classList.contains('database-health__upstash--error')).toBe(true);
      expect((host.querySelector('.database-health__details') as HTMLDetailsElement)?.open).toBe(true);
      expect(host.textContent).toContain('Échec du cache · Identifiants refusés');
      expect(host.textContent).toContain('Dernier échec Upstash : écriture du cache');
      expect(host.textContent).toContain('Identifiants refusés');
      expect(host.textContent).toContain('HTTP 401');
      expect(host.textContent).not.toContain('test-only-upstash');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('renders safe per-token Upstash diagnostics and HTTP details', async () => {
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        upstash: {
          selected: true,
          configured: true,
          connected: false,
          status: 'network_error',
          failure_category: 'network_error',
          latency_ms: 0,
          credential_source: 'worker_env',
          diagnostic: {
            stage: 'fetch', httpStatus: null, credentialSource: 'worker_env', reason: 'fetch_rejected', errorName: 'TypeError',
            fetchMessage: 'Fetch failed for https://private.example/cache?token=private-secret using Bearer upstream-secret',
          },
          probes: {
            read_write: {
              configured: true, attempted: true, connected: false, status: 'network_error',
              failure_category: 'network_error', latency_ms: 0,
              diagnostic: {
                stage: 'fetch', httpStatus: null, credentialSource: 'worker_env', reason: 'fetch_rejected', errorName: 'TypeError',
                fetchMessage: 'Fetch failed for https://private.example/cache?token=private-secret using Bearer upstream-secret',
              },
            },
            read_only: {
              configured: true, attempted: true, connected: true, status: 'connected',
              failure_category: null, latency_ms: 9,
              diagnostic: { stage: null, httpStatus: 200, credentialSource: 'worker_env', reason: null },
            },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.querySelector('.database-health__upstash')?.classList.contains('database-health__upstash--error')).toBe(true);
      expect(host.textContent).toContain('configuration lecture/écriture complète');
      expect(host.textContent).toContain('PING non confirmé');
      expect(host.textContent).toContain('lecture/écriture — Erreur réseau');
      expect(host.textContent).toContain('lecture seule — PING réussi · 9 ms');
      expect(host.textContent).toContain('appel fetch HTTPS');
      expect(host.textContent).toContain('fetch() rejeté avant réponse HTTP');
      expect(host.textContent).toContain('classe fetch : TypeError');
      expect(host.textContent).not.toContain('Fetch failed for');
      expect(host.textContent).toContain('source : liaison Worker');
      expect(host.textContent).not.toContain('private.example');
      expect(host.textContent).not.toContain('private-secret');
      expect(host.textContent).not.toContain('upstream-secret');
      expect(host.textContent).not.toContain('test-only-upstash');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('renders only byte length and invalid position for malformed bearer-token configuration', async () => {
    const invalidDiagnostic = {
      stage: 'configuration', httpStatus: null, credentialSource: 'worker_env',
      reason: 'invalid_token_header_chars', tokenByteLength: 9, invalidCharacterPosition: 3,
    };
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        upstash: {
          selected: true, configured: false, connected: false, status: 'not_configured',
          failure_category: null, latency_ms: null, credential_source: 'worker_env', readTokenMode: 'unavailable',
          diagnostic: invalidDiagnostic,
          probes: {
            read_write: {
              configured: false, attempted: false, connected: null, status: 'not_configured',
              failure_category: null, latency_ms: null, diagnostic: invalidDiagnostic,
            },
            read_only: {
              configured: false, attempted: false, connected: null, status: 'not_configured',
              failure_category: null, latency_ms: null, diagnostic: invalidDiagnostic,
            },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('caractères non autorisés dans l’en-tête HTTP');
      expect(host.textContent).toContain('9 octet(s)');
      expect(host.textContent).toContain('offset octet 3 (base 0)');
      expect(host.textContent).not.toContain('secret-token');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('distinguishes invalid HTTP JSON, stored-cache JSON, and generic Redis command failures', async () => {
    const httpJsonDiagnostic = {
      stage: 'response', httpStatus: 200, credentialSource: 'worker_env', reason: 'json_parse_failed',
    };
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        cache: {
          ...connectedHealth.data.cache,
          last_failure: {
            operation: 'cache_read', category: 'invalid_response', at: '2026-12-12T04:04:00.000Z',
            diagnostic: {
              stage: 'response', httpStatus: null, credentialSource: 'worker_env', reason: 'cache_value_json_invalid',
            },
          },
        },
        upstash: {
          selected: true, configured: true, connected: false, status: 'invalid_response',
          failure_category: 'invalid_response', latency_ms: 2, credential_source: 'worker_env',
          diagnostic: httpJsonDiagnostic,
          probes: {
            read_write: {
              configured: true, attempted: true, connected: false, status: 'invalid_response',
              failure_category: 'invalid_response', latency_ms: 2, diagnostic: httpJsonDiagnostic,
            },
            read_only: {
              configured: true, attempted: true, connected: false, status: 'command_error',
              failure_category: 'command_error', latency_ms: 3,
              diagnostic: {
                stage: 'response', httpStatus: 200, credentialSource: 'worker_env', reason: 'redis_command_error',
              },
            },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('corps HTTP non JSON');
      expect(host.textContent).toContain('JSON du cache stocké invalide');
      expect(host.textContent).toContain('commande Redis refusée');
      expect(host.textContent).not.toContain('commande PING refusée par Redis');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('renders allowlisted network causes without exposing provider error details', async () => {
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        upstash: {
          selected: true,
          configured: true,
          connected: false,
          status: 'network_error',
          failure_category: 'network_error',
          latency_ms: 3,
          credential_source: 'worker_env',
          diagnostic: { stage: 'fetch', httpStatus: null, credentialSource: 'worker_env', reason: 'connection_refused' },
          probes: {
            read_write: {
              configured: true, attempted: true, connected: false, status: 'network_error',
              failure_category: 'network_error', latency_ms: 3,
              diagnostic: { stage: 'fetch', httpStatus: null, credentialSource: 'worker_env', reason: 'connection_refused' },
            },
            read_only: {
              configured: true, attempted: true, connected: false, status: 'network_error',
              failure_category: 'network_error', latency_ms: 3,
              diagnostic: { stage: 'fetch', httpStatus: null, credentialSource: 'worker_env', reason: 'connection_refused' },
            },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('connexion refusée par le point Upstash');
      expect(host.textContent).not.toContain('TypeError');
      expect(host.textContent).not.toContain('test-only-upstash');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows a healthy read probe and a non-error note when it reuses the read/write token', async () => {
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        upstash: {
          ...connectedHealth.data.upstash,
          readTokenMode: 'fallback_rw',
          probes: {
            read_write: {
              configured: true, attempted: true, connected: true, status: 'connected',
              failure_category: null, latency_ms: 12,
              diagnostic: { stage: null, httpStatus: 200, credentialSource: 'worker_env', reason: null },
            },
            read_only: {
              configured: true, attempted: true, connected: true, status: 'connected',
              failure_category: null, latency_ms: 12,
              diagnostic: { stage: null, httpStatus: 200, credentialSource: 'worker_env', reason: null },
            },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('Connecté');
      expect(host.textContent).toContain('lecture seule — PING réussi · 12 ms');
      expect(host.textContent).toContain('Mode de lecture : repli sur le jeton lecture/écriture');
      expect(host.textContent).toContain('jeton lecture seule absent ou vide');
      expect(host.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows upstream HTTP status codes without exposing provider response bodies', async () => {
    apiMock.getProviderHealth.mockResolvedValue({
      ...connectedHealth,
      data: {
        ...connectedHealth.data,
        upstash: {
          selected: true, configured: true, connected: false, status: 'http_error',
          failure_category: 'http_error', latency_ms: 14, credential_source: 'worker_env',
          diagnostic: {
            stage: 'upstash_http', httpStatus: 503, credentialSource: 'worker_env', reason: 'upstream_http_error',
          },
          probes: {
            read_write: {
              configured: true, attempted: true, connected: false, status: 'http_error',
              failure_category: 'http_error', latency_ms: 14,
              diagnostic: { stage: 'upstash_http', httpStatus: 503, credentialSource: 'worker_env', reason: 'upstream_http_error' },
            },
            read_only: {
              configured: false, attempted: false, connected: null, status: 'not_configured',
              failure_category: null, latency_ms: null,
              diagnostic: { stage: 'configuration', httpStatus: null, credentialSource: 'none', reason: 'token_missing' },
            },
          },
        },
      },
    });

    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(host.textContent).toContain('HTTP 503');
      expect(host.textContent).toContain('réponse HTTP en erreur');
      expect(host.textContent).not.toContain('error body');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('keeps Provider Health on a distinct owner-only Integrations / System Health route', () => {
    const settingsSource = readFileSync(resolvePath(process.cwd(), 'src/pages/Settings.tsx'), 'utf8');
    const databaseStart = settingsSource.indexOf("{activeTab === 'database' && adminSettings");
    const providerHealthStart = settingsSource.indexOf("{activeTab === 'provider-health' && canViewProviderHealth");
    const profileStart = settingsSource.indexOf("{activeTab === 'profile' &&", providerHealthStart);
    const integrationsStart = settingsSource.indexOf("{activeTab === 'integrations' &&");
    const adminStart = settingsSource.indexOf("{activeTab === 'admin' &&");
    const databaseSection = settingsSource.slice(databaseStart, providerHealthStart);
    const providerHealthSection = settingsSource.slice(providerHealthStart, profileStart);
    const integrationsSection = settingsSource.slice(integrationsStart, adminStart);

    expect(databaseStart).toBeGreaterThan(-1);
    expect(providerHealthStart).toBeGreaterThan(databaseStart);
    expect(profileStart).toBeGreaterThan(providerHealthStart);
    expect(settingsSource).toContain("const canViewProviderHealth = getRole() === 'owner';");
    expect(settingsSource).toContain("'provider-health', 'app'");
    expect(settingsSource).toContain("'provider-health': 'Intégrations / santé système'");
    expect(databaseSection).toContain('<DatabaseHealth');
    expect(databaseSection).not.toContain('ProviderHealthPanel');
    expect(providerHealthSection).toContain('<ProviderHealthPanel />');
    expect(integrationsSection).toContain('<IntegrationsPanel />');
    expect(integrationsSection).not.toContain('ProviderHealthPanel');

    const iconFor = (tabId: string) => settingsSource.match(new RegExp(`id: '${tabId}'[^\\n]*icon: '([^']+)'`))?.[1];
    const adminTabIcons = ['database', 'integrations', 'provider-health'].map(iconFor);
    expect(adminTabIcons.every(Boolean)).toBe(true);
    expect(new Set(adminTabIcons).size).toBe(3);
  });
});
