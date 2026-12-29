import { createHmac, randomBytes } from 'node:crypto';

import type { InfraExecutionContext, InfraResult } from '@ankhorage/contracts/infra';

import type { SupabaseBootstrapCredentials } from '../../../../types/supabase.js';
import { SUPABASE_BOOTSTRAP_CREDENTIAL } from '../../constants/supabase.js';
import { validateSupabaseBootstrapCredentials } from '../../utils/validateSupabaseBootstrapCredentials.js';
import { resolveSupabaseBootstrapCredentialsAsync } from './resolveSupabaseBootstrapCredentialsAsync.js';

const SUPABASE_JWT_LIFETIME_SECONDS = 5 * 365 * 24 * 60 * 60;

/***
 * Provision one missing local bootstrap bundle while reusing every valid existing credential. An
 * existing bundle is written back only when a configured operation verifier is not yet part of its
 * PostgREST verifier set.
 */
export async function prepareSupabaseBootstrapCredentialsAsync(
  context: InfraExecutionContext,
): Promise<InfraResult<null>> {
  const found = await context.credentials.findAsync(SUPABASE_BOOTSTRAP_CREDENTIAL);
  if (!found.ok) return found;
  if (found.value !== null) {
    const existing = validateSupabaseBootstrapCredentials(found.value);
    if (!existing.ok) return existing;
    if (existing.value.operationJwtVerifierJwk === undefined) return success();
    const prepared = prepareSupabaseBootstrapCredentials(found.value);
    if (!prepared.ok) return prepared;
    if (prepared.value.postgrestJwtVerificationKeys === found.value.postgrestJwtVerificationKeys) {
      return success();
    }
    const persisted = await context.credentials.persistAsync(SUPABASE_BOOTSTRAP_CREDENTIAL, {
      ...found.value,
      ...prepared.value,
    });
    return persisted.ok ? success() : persisted;
  }
  if (context.environment !== 'local') {
    const required = await resolveSupabaseBootstrapCredentialsAsync(context);
    return required.ok ? success() : required;
  }
  const generated = generateSupabaseBootstrapCredentials();
  const persisted = await context.credentials.persistAsync(SUPABASE_BOOTSTRAP_CREDENTIAL, {
    ...generated,
  });
  if (!persisted.ok) return persisted;
  const resolved = await resolveSupabaseBootstrapCredentialsAsync(context);
  return resolved.ok ? success() : resolved;
}

/*** Generate one cryptographically random provider-owned Supabase bootstrap bundle. */
function generateSupabaseBootstrapCredentials(): SupabaseBootstrapCredentials {
  const issuedAt = Math.floor(Date.now() / 1000);
  const jwtSecret = randomBytes(30).toString('base64');
  return {
    postgresPassword: randomBytes(24).toString('hex'),
    jwtSecret,
    postgrestJwtVerificationKeys: createPostgrestJwtVerificationKeys(jwtSecret),
    anonKey: signSupabaseJwt(jwtSecret, 'anon', issuedAt),
    serviceRoleKey: signSupabaseJwt(jwtSecret, 'service_role', issuedAt),
    realtimeSecretKeyBase: randomBytes(48).toString('base64'),
    realtimeDatabaseEncryptionKey: randomBytes(8).toString('hex'),
    pgMetaCryptoKey: randomBytes(24).toString('base64'),
  };
}

/*** Derive PostgREST's complete verifier set from the provider JWT secret and an optional public signer key. */
function prepareSupabaseBootstrapCredentials(
  values: Readonly<Record<string, string>>,
): InfraResult<SupabaseBootstrapCredentials> {
  const existing = validateSupabaseBootstrapCredentials(values);
  if (!existing.ok) return existing;
  const postgrestJwtVerificationKeys = createPostgrestJwtVerificationKeys(
    existing.value.jwtSecret,
    existing.value.operationJwtVerifierJwk,
  );
  return validateSupabaseBootstrapCredentials(
    { ...existing.value, postgrestJwtVerificationKeys },
    true,
  );
}

/*** Create PostgREST's JWK set without placing signing authority in the provider. */
function createPostgrestJwtVerificationKeys(
  jwtSecret: string,
  operationJwtVerifierJwk?: string,
): string {
  const operationKey = parseOperationJwtVerifierJwk(operationJwtVerifierJwk);
  return JSON.stringify({
    keys: [
      { alg: 'HS256', k: Buffer.from(jwtSecret, 'utf8').toString('base64url'), kty: 'oct' },
      ...(operationKey === undefined ? [] : [operationKey]),
    ],
  });
}

/*** Parse the JWK that the validated bootstrap bundle permits preparation to embed. */
function parseOperationJwtVerifierJwk(
  value: string | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (value === undefined) return undefined;
  const parsed: unknown = JSON.parse(value);
  return isRecord(parsed) ? parsed : undefined;
}

/*** Narrow parsed JSON to an operation-verifier object before it enters the JWK set. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/*** Sign one legacy Supabase HS256 API token from the generated JWT secret. */
function signSupabaseJwt(secret: string, role: 'anon' | 'service_role', issuedAt: number): string {
  const header = encodeJwtPart({ alg: 'HS256', typ: 'JWT' });
  const payload = encodeJwtPart({
    role,
    iss: 'supabase',
    iat: issuedAt,
    exp: issuedAt + SUPABASE_JWT_LIFETIME_SECONDS,
  });
  const signingInput = `${header}.${payload}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

/*** Serialize one JWT object using unpadded base64url encoding. */
function encodeJwtPart(value: Readonly<Record<string, string | number>>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/*** Return one successful preparation result without exposing credential values. */
function success(): InfraResult<null> {
  return { ok: true, value: null, diagnostics: [] };
}
