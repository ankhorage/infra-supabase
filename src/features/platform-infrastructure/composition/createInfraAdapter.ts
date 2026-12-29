import type { InfraExecutionContext, InfraServiceAdapter } from '@ankhorage/contracts/infra';

import { infraAdapterDescriptor } from '../../../constants/infra.js';
import type { SupabaseAdapterOptions } from '../../../types/supabase.js';
import { createFetchSupabaseControlPlane } from '../adapters/outbound/createFetchSupabaseControlPlane.js';
import { destroySupabaseAsync } from '../application/use-cases/destroySupabaseAsync.js';
import { getSupabaseStatusAsync } from '../application/use-cases/getSupabaseStatusAsync.js';
import { planSupabase } from '../application/use-cases/planSupabase.js';
import { prepareSupabaseBootstrapCredentialsAsync } from '../application/use-cases/prepareSupabaseBootstrapCredentialsAsync.js';
import { reconcileSupabaseAsync } from '../application/use-cases/reconcileSupabaseAsync.js';
import { resolveSupabaseRestJwtCredentialKeyAsync } from '../application/use-cases/resolveSupabaseRestJwtCredentialKeyAsync.js';
import { validateSupabaseAsync } from '../application/use-cases/validateSupabaseAsync.js';
import { createSupabaseWorkloads } from '../domain/createSupabaseWorkloads.js';
import { resolveSupabaseDesiredState } from '../domain/resolveSupabaseDesiredState.js';
import { resolveSupabaseMailTransport } from '../domain/resolveSupabaseMailTransport.js';

/***
 * Create the canonical runtime-neutral Supabase platform adapter.
 *
 * The provider contributes portable workloads and reconciles Supabase-owned API resources after
 * the selected runtime is ready. Resolved bootstrap secrets never cross the execution boundary.
 *
 * @readme
 */
export function createInfraAdapter(options: SupabaseAdapterOptions = {}): InfraServiceAdapter {
  const controlPlane = options.controlPlane ?? createFetchSupabaseControlPlane();
  // Workload projection stays credential-free: it reuses what validation saw for the same context.
  const restJwtKeys = new WeakMap<
    InfraExecutionContext,
    'jwtSecret' | 'postgrestJwtVerificationKeys'
  >();
  return {
    descriptor: infraAdapterDescriptor,
    validateAsync: async (context) => {
      const validated = await validateSupabaseAsync(context);
      if (!validated.ok) return validated;
      const restKey = await resolveSupabaseRestJwtCredentialKeyAsync(context);
      if (!restKey.ok) return restKey;
      restJwtKeys.set(context, restKey.value);
      return validated;
    },
    planAsync: (context) => Promise.resolve(planSupabase(context)),
    prepareAsync: (context) => prepareSupabaseBootstrapCredentialsAsync(context),
    desiredWorkloadsAsync: (context) => {
      const desired = resolveSupabaseDesiredState(context);
      if (!desired.ok) return Promise.resolve(desired);
      const mail = resolveSupabaseMailTransport(context);
      if (!mail.ok) return Promise.resolve(mail);
      return Promise.resolve({
        ok: true,
        value: createSupabaseWorkloads(context, mail.value, restJwtKeys.get(context)),
        diagnostics: [],
      });
    },
    reconcileAsync: (context, runtimeOutputs) =>
      reconcileSupabaseAsync(controlPlane, context, runtimeOutputs),
    statusAsync: (context) => getSupabaseStatusAsync(controlPlane, context),
    destroyAsync: (context, request) => destroySupabaseAsync(controlPlane, context, request),
  };
}
