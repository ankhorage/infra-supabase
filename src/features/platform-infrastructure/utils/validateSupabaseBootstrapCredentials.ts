import { createPublicKey } from 'node:crypto';

import type { InfraResult } from '@ankhorage/contracts/infra';

import type { SupabaseBootstrapCredentials } from '../../../types/supabase.js';

type UnpreparedSupabaseBootstrapCredentials = Omit<
  SupabaseBootstrapCredentials,
  'postgrestJwtVerificationKeys'
> & {
  readonly postgrestJwtVerificationKeys?: string;
};

/*** Validate the provider-owned Supabase bootstrap bundle without exposing privileged values. */
export function validateSupabaseBootstrapCredentials(
  values: Readonly<Record<string, string>>,
  requirePreparedVerifier: true,
): InfraResult<SupabaseBootstrapCredentials>;
export function validateSupabaseBootstrapCredentials(
  values: Readonly<Record<string, string>>,
  requirePreparedVerifier?: false,
): InfraResult<UnpreparedSupabaseBootstrapCredentials>;
export function validateSupabaseBootstrapCredentials(
  values: Readonly<Record<string, string>>,
  requirePreparedVerifier = false,
): InfraResult<UnpreparedSupabaseBootstrapCredentials> {
  const credentials = readCredentials(values, requirePreparedVerifier);
  if (!credentials.ok) return credentials;
  if (credentials.value.jwtSecret.length < 32) return weakCredential('jwtSecret', 32);
  if (credentials.value.realtimeSecretKeyBase.length < 64) {
    return weakCredential('realtimeSecretKeyBase', 64);
  }
  if (credentials.value.realtimeDatabaseEncryptionKey.length !== 16) {
    return exactLengthCredential('realtimeDatabaseEncryptionKey', 16);
  }
  if (credentials.value.pgMetaCryptoKey.length < 32) return weakCredential('pgMetaCryptoKey', 32);
  if (
    !isPostgrestJwkSet(
      credentials.value.postgrestJwtVerificationKeys,
      credentials.value.jwtSecret,
      credentials.value.operationJwtVerifierJwk,
      requirePreparedVerifier,
    )
  ) {
    return invalidCredential('postgrestJwtVerificationKeys');
  }
  if (!isPublicOperationJwk(credentials.value.operationJwtVerifierJwk)) {
    return invalidCredential('operationJwtVerifierJwk');
  }
  return credentials;
}

/*** Read every required field without using dynamic access to privileged values. */
function readCredentials(
  values: Readonly<Record<string, string>>,
  requirePreparedVerifier: boolean,
): InfraResult<UnpreparedSupabaseBootstrapCredentials> {
  const {
    postgresPassword,
    jwtSecret,
    postgrestJwtVerificationKeys,
    anonKey,
    serviceRoleKey,
    realtimeSecretKeyBase,
    realtimeDatabaseEncryptionKey,
    pgMetaCryptoKey,
    operationJwtVerifierJwk,
  } = values;
  if (!postgresPassword) return missingCredential('postgresPassword');
  if (!jwtSecret) return missingCredential('jwtSecret');
  if (requirePreparedVerifier && !postgrestJwtVerificationKeys) {
    return missingCredential('postgrestJwtVerificationKeys');
  }
  if (!anonKey) return missingCredential('anonKey');
  if (!serviceRoleKey) return missingCredential('serviceRoleKey');
  if (!realtimeSecretKeyBase) return missingCredential('realtimeSecretKeyBase');
  if (!realtimeDatabaseEncryptionKey) {
    return missingCredential('realtimeDatabaseEncryptionKey');
  }
  if (!pgMetaCryptoKey) return missingCredential('pgMetaCryptoKey');
  return {
    ok: true,
    value: {
      postgresPassword,
      jwtSecret,
      ...(postgrestJwtVerificationKeys === undefined ? {} : { postgrestJwtVerificationKeys }),
      anonKey,
      serviceRoleKey,
      realtimeSecretKeyBase,
      realtimeDatabaseEncryptionKey,
      pgMetaCryptoKey,
      ...(operationJwtVerifierJwk === undefined ? {} : { operationJwtVerifierJwk }),
    },
    diagnostics: [],
  };
}

/*** Verify that PostgREST retains the exact internal HMAC verifier while accepting only a public optional signer key. */
function isPostgrestJwkSet(
  value: string | undefined,
  jwtSecret: string,
  operationJwtVerifierJwk: string | undefined,
  requirePreparedVerifier: boolean,
): boolean {
  if (value === undefined) return !requirePreparedVerifier;
  const keys = readPostgrestJwkSet(value);
  if (keys === undefined) return false;
  const [legacyKey, operationKey] = keys;
  if (legacyKey === undefined || !isLegacyPostgrestKey(legacyKey, jwtSecret)) return false;
  if (operationJwtVerifierJwk === undefined) return operationKey === undefined;
  if (operationKey === undefined) return !requirePreparedVerifier;
  return isExpectedOperationKey(operationKey, operationJwtVerifierJwk);
}

/*** Parse the one- or two-key verifier set shape accepted by PostgREST. */
function readPostgrestJwkSet(
  value: string,
): readonly Readonly<Record<string, unknown>>[] | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const { keys } = parsed as Readonly<Record<string, unknown>>;
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > 2 || !keys.every(isRecord)) {
      return undefined;
    }
    return keys;
  } catch {
    return undefined;
  }
}

/*** Match PostgREST's legacy HMAC verifier to the bootstrap JWT secret. */
function isLegacyPostgrestKey(
  value: Readonly<Record<string, unknown>>,
  jwtSecret: string,
): boolean {
  return (
    value.kty === 'oct' &&
    value.alg === 'HS256' &&
    value.k === Buffer.from(jwtSecret, 'utf8').toString('base64url')
  );
}

/*** Match the configured public verifier with the JWK embedded in PostgREST's verifier set. */
function isExpectedOperationKey(
  operationKey: Readonly<Record<string, unknown>>,
  operationJwtVerifierJwk: string,
): boolean {
  try {
    const configured: unknown = JSON.parse(operationJwtVerifierJwk);
    return (
      isRecord(configured) &&
      isPublicOperationJwk(JSON.stringify(operationKey)) &&
      JSON.stringify(operationKey) === JSON.stringify(configured)
    );
  } catch {
    return false;
  }
}

/*** Accept one asymmetric public JWK and reject private or symmetric operation signing material. */
function isPublicOperationJwk(value: string | undefined): boolean {
  if (value === undefined) return true;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isRecord(parsed)) return false;
    if (typeof parsed.kid !== 'string' || parsed.kid.length === 0) return false;
    if (parsed.use !== undefined && parsed.use !== 'sig') return false;
    if (!isVerificationKeyUsage(parsed.key_ops)) return false;
    if (['d', 'k', 'p', 'q', 'dp', 'dq', 'qi', 'oth'].some((key) => key in parsed)) {
      return false;
    }
    return isSupportedPublicOperationJwk(parsed);
  } catch {
    return false;
  }
}

/*** Require optional JWK key operations to be limited to public verification. */
function isVerificationKeyUsage(value: unknown): boolean {
  return (
    value === undefined || (Array.isArray(value) && value.length === 1 && value[0] === 'verify')
  );
}

/*** Validate PostgREST-supported asymmetric algorithm and public-key parameter combinations. */
function isSupportedPublicOperationJwk(value: Readonly<Record<string, unknown>>): boolean {
  if (value.kty === 'RSA' && isRsaAlgorithm(value.alg)) return isRsaPublicJwk(value);
  if (value.kty === 'EC' && isEcAlgorithm(value.alg, value.crv)) return isEcPublicJwk(value);
  if (value.kty === 'OKP' && value.alg === 'EdDSA' && isEdCurve(value.crv)) {
    return isOkpPublicJwk(value);
  }
  return false;
}

/*** Limit RSA verifier algorithms to PostgREST's supported signature family. */
function isRsaAlgorithm(value: unknown): value is 'RS256' | 'RS384' | 'RS512' {
  return value === 'RS256' || value === 'RS384' || value === 'RS512';
}

/*** Match each ECDSA JWT algorithm to its required named curve. */
function isEcAlgorithm(value: unknown, curve: unknown): boolean {
  return (
    (value === 'ES256' && curve === 'P-256') ||
    (value === 'ES384' && curve === 'P-384') ||
    (value === 'ES512' && curve === 'P-521')
  );
}

/*** Limit EdDSA verifier curves to the PostgREST-supported public key types. */
function isEdCurve(value: unknown): value is 'Ed25519' | 'Ed448' {
  return value === 'Ed25519' || value === 'Ed448';
}

/*** Validate an RSA public JWK with Node's native key-material parser. */
function isRsaPublicJwk(value: Readonly<Record<string, unknown>>): boolean {
  if (!isNonEmptyString(value.n) || !isNonEmptyString(value.e)) return false;
  return acceptsPublicJwk({ kty: 'RSA', n: value.n, e: value.e });
}

/*** Validate an ECDSA public JWK with Node's native key-material parser. */
function isEcPublicJwk(value: Readonly<Record<string, unknown>>): boolean {
  if (!isNonEmptyString(value.crv) || !isNonEmptyString(value.x) || !isNonEmptyString(value.y)) {
    return false;
  }
  return acceptsPublicJwk({ kty: 'EC', crv: value.crv, x: value.x, y: value.y });
}

/*** Validate an Edwards-curve public JWK with Node's native key-material parser. */
function isOkpPublicJwk(value: Readonly<Record<string, unknown>>): boolean {
  if (!isNonEmptyString(value.crv) || !isNonEmptyString(value.x)) return false;
  return acceptsPublicJwk({ kty: 'OKP', crv: value.crv, x: value.x });
}

/*** Reject malformed public JWK encodings before they reach persisted credentials. */
function acceptsPublicJwk(key: Readonly<Record<string, string>>): boolean {
  try {
    createPublicKey({ key, format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

/*** Require present JWK parameter values to be non-empty strings. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/*** Narrow unknown JSON values to read-only object records. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/*** Report one missing credential field without exposing any credential values. */
function missingCredential(key: string): InfraResult<never> {
  return failure(
    'supabase-credential-missing',
    `Supabase bootstrap credential field ${key} is required.`,
  );
}

/*** Report one credential whose minimum length is not satisfied. */
function weakCredential(key: string, minimum: number): InfraResult<never> {
  return failure(
    'supabase-credential-invalid',
    `Supabase bootstrap credential field ${key} must contain at least ${minimum} characters.`,
  );
}

/*** Report one credential whose exact length is not satisfied. */
function exactLengthCredential(key: string, length: number): InfraResult<never> {
  return failure(
    'supabase-credential-invalid',
    `Supabase bootstrap credential field ${key} must contain exactly ${length} characters.`,
  );
}

/*** Report a malformed verifier credential without including sensitive verifier material. */
function invalidCredential(key: string): InfraResult<never> {
  return failure(
    'supabase-credential-invalid',
    `Supabase bootstrap credential field ${key} is invalid.`,
  );
}

/*** Create one sanitized bootstrap-credential failure. */
function failure(code: string, message: string): InfraResult<never> {
  return { ok: false, diagnostics: [{ severity: 'error', code, message }] };
}
