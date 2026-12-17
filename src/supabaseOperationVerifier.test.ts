import type {
  InfraControlPlaneCredentialRef,
  InfraCredentialPort,
  InfraExecutionContext,
  InfraResult,
} from '@ankhorage/contracts/infra';
import { expect, it } from 'bun:test';

import { createInfraAdapter } from './index.js';

const BOOTSTRAP = { source: 'control-plane', name: 'SUPABASE_BOOTSTRAP' } as const;

it('rejects malformed, symmetric, unsupported and incompatible public operation JWKs before persistence', async () => {
  for (const operationJwtVerifierJwk of invalidVerifiers()) {
    const credentials = new RejectingCredentialPort({
      ...validCredentialFixture(),
      operationJwtVerifierJwk,
    });
    const adapter = createInfraAdapter();
    const context = createContext(credentials);

    expect((await adapter.validateAsync(context)).ok).toBe(false);
    if (adapter.prepareAsync === undefined) throw new Error('Expected Supabase preparation.');
    expect((await adapter.prepareAsync(context)).ok).toBe(false);
    expect(credentials.persistCount).toBe(0);
  }
});

class RejectingCredentialPort implements InfraCredentialPort {
  readonly values: Readonly<Record<string, string>>;
  persistCount = 0;

  constructor(values: Readonly<Record<string, string>>) {
    this.values = values;
  }

  findAsync(
    reference: InfraControlPlaneCredentialRef,
  ): Promise<InfraResult<Readonly<Record<string, string>> | null>> {
    return Promise.resolve(
      reference.name === BOOTSTRAP.name ? success(this.values) : success(null),
    );
  }

  resolveAsync(
    reference: InfraControlPlaneCredentialRef,
  ): Promise<InfraResult<Readonly<Record<string, string>>>> {
    return Promise.resolve(reference.name === BOOTSTRAP.name ? success(this.values) : missing());
  }

  persistAsync(): Promise<InfraResult<null>> {
    this.persistCount += 1;
    return Promise.resolve(success(null));
  }
}

function createContext(credentials: InfraCredentialPort): InfraExecutionContext {
  return {
    projectId: 'sample',
    environment: 'preview',
    desired: {
      deployment: { compute: { provider: 'local' }, runtime: { provider: 'docker-compose' } },
      database: { provider: 'supabase', tier: 'dev' },
      auth: { provider: 'supabase' },
      networking: { publicBaseUrl: 'http://127.0.0.1:54321' },
    },
    credentials,
    secrets: { resolveAsync: () => Promise.resolve(success('')) },
  };
}

function invalidVerifiers(): readonly string[] {
  return [
    JSON.stringify({
      alg: 'ES256',
      crv: 'P-256',
      kid: 'malformed-public-key',
      kty: 'EC',
      x: 'not-a-p-256-coordinate',
      y: 'also-not-a-p-256-coordinate',
    }),
    JSON.stringify({ alg: 'HS256', k: 'symmetric-key', kid: 'symmetric-key', kty: 'oct' }),
    JSON.stringify({
      alg: 'PS256',
      e: 'AQAB',
      kid: 'unsupported-algorithm',
      kty: 'RSA',
      n: 'a-valid-rsa-modulus-is-not-needed-after-algorithm-rejection',
    }),
    JSON.stringify({
      alg: 'ES256',
      crv: 'Ed25519',
      kid: 'incompatible-curve',
      kty: 'OKP',
      x: '11qYAYLef1v6FZ0u3Y_DqB7gS1Lyrlb6eH8cNO1Pm18',
    }),
  ];
}

function validCredentialFixture(): Readonly<Record<string, string>> {
  const jwtSecret = 'fixture-jwt-secret-that-is-at-least-thirty-two-chars';
  return {
    postgresPassword: 'fixture-postgres-password',
    jwtSecret,
    postgrestJwtVerificationKeys: JSON.stringify({
      keys: [{ alg: 'HS256', k: Buffer.from(jwtSecret, 'utf8').toString('base64url'), kty: 'oct' }],
    }),
    anonKey: 'fixture-anon-key',
    serviceRoleKey: 'fixture-service-role-key',
    realtimeSecretKeyBase: 'r'.repeat(64),
    realtimeDatabaseEncryptionKey: '0123456789abcdef',
    pgMetaCryptoKey: 'fixture-pg-meta-crypto-key-at-least-thirty-two-chars',
  };
}

function missing(): InfraResult<never> {
  return { ok: false, diagnostics: [] };
}

function success<T>(value: T): InfraResult<T> {
  return { ok: true, value, diagnostics: [] };
}
