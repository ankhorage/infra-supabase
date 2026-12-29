import type { InfraExecutionContext, InfraResult } from '@ankhorage/contracts/infra';

import type { SupabaseBootstrapCredentials } from '../../../../types/supabase.js';
import { SUPABASE_BOOTSTRAP_CREDENTIAL } from '../../constants/supabase.js';
import { validateSupabaseBootstrapCredentials } from '../../utils/validateSupabaseBootstrapCredentials.js';

/*** Resolve and validate the execution-only Supabase bootstrap credential bundle. */
export async function resolveSupabaseBootstrapCredentialsAsync(
  context: InfraExecutionContext,
): Promise<InfraResult<Omit<SupabaseBootstrapCredentials, 'postgrestJwtVerificationKeys'>>> {
  const resolved = await context.credentials.resolveAsync(SUPABASE_BOOTSTRAP_CREDENTIAL);
  if (!resolved.ok) return resolved;
  // Only an operation verifier makes PostgREST depend on the derived verifier set.
  return resolved.value.operationJwtVerifierJwk === undefined
    ? validateSupabaseBootstrapCredentials(resolved.value)
    : validateSupabaseBootstrapCredentials(resolved.value, true);
}
