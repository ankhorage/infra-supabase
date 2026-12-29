import { generateKeyPairSync } from 'node:crypto';

import type {
  InfraControlPlaneCredentialRef,
  InfraCredentialPort,
  InfraExecutionContext,
  InfraResult,
} from '@ankhorage/contracts/infra';
import { expect, it } from 'bun:test';

import { resolveSupabaseBootstrapCredentialsAsync } from './features/platform-infrastructure/application/use-cases/resolveSupabaseBootstrapCredentialsAsync.js';
import { createInfraAdapter } from './index.js';

const BOOTSTRAP = { source: 'control-plane', name: 'SUPABASE_BOOTSTRAP' } as const;

it('uses a bundle without a derived verifier set as provided and never rewrites it', async () => {
  for (const environment of ['local', 'preview', 'production'] as const) {
    const credentials = legacyCredentialFixture();
    const store = new MemoryCredentialPort(credentials);
    const adapter = createInfraAdapter();
    const context = { ...createContext(store), environment };
    if (adapter.prepareAsync === undefined) throw new Error('Expected Supabase preparation.');

    expect((await adapter.validateAsync(context)).ok).toBe(true);
    expect((await adapter.prepareAsync(context)).ok).toBe(true);
    expect((await resolveSupabaseBootstrapCredentialsAsync(context)).ok).toBe(true);
    const workloads = await adapter.desiredWorkloadsAsync(context);
    const rest = workloads.ok ? workloads.value.find(({ id }) => id === 'supabase-rest') : null;
    expect(rest?.environment?.PGRST_JWT_SECRET).toEqual({
      kind: 'credential',
      reference: BOOTSTRAP,
      key: 'jwtSecret',
    });
    expect(store.persistCount).toBe(0);
    expect(store.read(BOOTSTRAP)).toEqual(credentials);
  }
});

it('prepares a persisted 0.6.4 bundle with an optional public operation verifier', async () => {
  const credentials = { ...legacyCredentialFixture(), operationJwtVerifierJwk: verifierJwk() };
  const prepared = await prepareLegacyCredentialsAsync(credentials);
  expect(prepared.postgrestJwtVerificationKeys).toContain('operation-signer-2026-12');
  const { postgrestJwtVerificationKeys: _derived, ...preserved } = prepared;
  expect(preserved).toEqual(credentials);
});

/*** Validate a legacy bundle, prepare its derived verifier set, then require it during resolution. */
async function prepareLegacyCredentialsAsync(
  credentials: Readonly<Record<string, string>>,
): Promise<Readonly<Record<string, string>>> {
  const store = new MemoryCredentialPort(credentials);
  const adapter = createInfraAdapter();
  const context = createContext(store);
  if (adapter.prepareAsync === undefined) throw new Error('Expected Supabase preparation.');
  expect((await adapter.validateAsync(context)).ok).toBe(true);
  expect((await resolveSupabaseBootstrapCredentialsAsync(context)).ok).toBe(false);
  expect((await adapter.prepareAsync(context)).ok).toBe(true);
  expect(store.persistCount).toBe(1);
  expect((await resolveSupabaseBootstrapCredentialsAsync(context)).ok).toBe(true);
  const prepared = store.read(BOOTSTRAP);
  if (prepared === null) throw new Error('Expected prepared Supabase bootstrap credentials.');
  return prepared;
}

class MemoryCredentialPort implements InfraCredentialPort {
  private values: Readonly<Record<string, string>>;
  persistCount = 0;

  constructor(values: Readonly<Record<string, string>>) {
    this.values = values;
  }

  findAsync(): Promise<InfraResult<Readonly<Record<string, string>> | null>> {
    return Promise.resolve(success(this.values));
  }

  resolveAsync(): Promise<InfraResult<Readonly<Record<string, string>>>> {
    return Promise.resolve(success(this.values));
  }

  persistAsync(
    _reference: InfraControlPlaneCredentialRef,
    values: Readonly<Record<string, string>>,
  ): Promise<InfraResult<null>> {
    this.persistCount += 1;
    this.values = values;
    return Promise.resolve(success(null));
  }

  read(reference: InfraControlPlaneCredentialRef): Readonly<Record<string, string>> | null {
    return reference.name === BOOTSTRAP.name ? this.values : null;
  }
}

/*** Create one preview context for legacy bootstrap credential preparation. */
function createContext(credentials: InfraCredentialPort): InfraExecutionContext {
  return {
    environment: 'preview',
    projectId: 'supabase-legacy-bootstrap',
    desired: {
      deployment: {
        compute: { provider: 'local' },
        runtime: { provider: 'docker-compose' },
      },
      database: { provider: 'supabase', tier: 'dev' },
      auth: { provider: 'supabase' },
      networking: { publicBaseUrl: 'http://127.0.0.1:54321' },
    },
    credentials,
    secrets: { resolveAsync: () => Promise.resolve(success('')) },
  };
}

/*** Provide a persisted 0.6.4 bootstrap bundle that predates PostgREST verifier-set storage. */
function legacyCredentialFixture(): Readonly<Record<string, string>> {
  return {
    postgresPassword: 'fixture-postgres-password',
    jwtSecret: 'fixture-jwt-secret-that-is-at-least-thirty-two-chars',
    anonKey: 'fixture-anon-key',
    serviceRoleKey: 'fixture-service-role-key',
    realtimeSecretKeyBase: 'r'.repeat(64),
    realtimeDatabaseEncryptionKey: '0123456789abcdef',
    pgMetaCryptoKey: 'fixture-pg-meta-crypto-key-at-least-thirty-two-chars',
  };
}

/*** Generate one valid public ES256 verifier without introducing signing material into test credentials. */
function verifierJwk(): string {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return JSON.stringify({
    ...publicKey.export({ format: 'jwk' }),
    alg: 'ES256',
    kid: 'operation-signer-2026-12',
  });
}

/*** Create one successful Infra result for the in-memory credential boundary. */
function success<T>(value: T): InfraResult<T> {
  return { ok: true, value, diagnostics: [] };
}
