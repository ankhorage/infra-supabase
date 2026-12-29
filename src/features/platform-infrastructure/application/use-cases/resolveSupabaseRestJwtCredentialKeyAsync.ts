import type { InfraExecutionContext, InfraResult } from '@ankhorage/contracts/infra';

import { SUPABASE_BOOTSTRAP_CREDENTIAL } from '../../constants/supabase.js';

/***
 * Select the bootstrap field PostgREST reads. An existing bundle without a derived verifier set and
 * without an operation verifier is used through its JWT secret, so it never has to be rewritten.
 */
export async function resolveSupabaseRestJwtCredentialKeyAsync(
  context: InfraExecutionContext,
): Promise<InfraResult<'jwtSecret' | 'postgrestJwtVerificationKeys'>> {
  const found = await context.credentials.findAsync(SUPABASE_BOOTSTRAP_CREDENTIAL);
  if (!found.ok) return found;
  const usesPlainSecret =
    found.value !== null &&
    found.value.postgrestJwtVerificationKeys === undefined &&
    found.value.operationJwtVerifierJwk === undefined;
  return {
    ok: true,
    value: usesPlainSecret ? 'jwtSecret' : 'postgrestJwtVerificationKeys',
    diagnostics: [],
  };
}
