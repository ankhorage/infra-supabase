import type {
  InfraExecutionContext,
  InfraResult,
  InfraSecretReference,
} from '@ankhorage/contracts/infra';

import type { SupabaseMailTransport } from '../../../types/supabase.js';

/***
 * Resolve the mail transport that applies to the authored sign-up policy.
 *
 * Only `requireVerification` needs delivery; `autoSignIn` stays independent of any transport.
 * Capture is local-only and SMTP requires explicit, well-formed secret-store references for the
 * current project and environment.
 */
export function resolveSupabaseMailTransport(
  context: InfraExecutionContext,
  mail: SupabaseMailTransport | undefined,
): InfraResult<SupabaseMailTransport | undefined> {
  if (context.desired.auth?.provider !== 'supabase') return ok(undefined);
  if (context.desired.auth.signUp?.signUpPolicy !== 'requireVerification') return ok(undefined);
  if (mail === undefined) {
    return failure(
      'supabase-mail-transport-missing',
      'Supabase sign-up policy requireVerification requires an explicit mail transport option.',
    );
  }
  if (mail.kind === 'capture') {
    return context.environment === 'local'
      ? ok(mail)
      : failure(
          'supabase-mail-capture-local-only',
          'Supabase mail capture is available only in the local environment; configure SMTP instead.',
        );
  }
  const invalid = findInvalidSmtp(context, mail);
  return invalid === undefined ? ok(mail) : failure('supabase-mail-smtp-invalid', invalid);
}

/*** Find the first SMTP configuration problem without echoing configured values. */
function findInvalidSmtp(
  context: InfraExecutionContext,
  mail: Extract<SupabaseMailTransport, { kind: 'smtp' }>,
): string | undefined {
  if (mail.host.trim() === '') return 'Supabase SMTP host must not be empty.';
  if (!Number.isInteger(mail.port) || mail.port < 1 || mail.port > 65535) {
    return 'Supabase SMTP port must be an integer from 1 to 65535.';
  }
  if (!/^[^\s@]+@[^\s@]+$/u.test(mail.senderEmail)) {
    return 'Supabase SMTP sender email must be an email address.';
  }
  const foreign = [mail.username, mail.password].some((ref) => !isScopedSecret(context, ref));
  return foreign
    ? 'Supabase SMTP credentials must be secret-store references for this project and environment.'
    : undefined;
}

/*** Check that a secret reference belongs to the current project and environment. */
function isScopedSecret(context: InfraExecutionContext, ref: InfraSecretReference): boolean {
  return (
    ref.projectId === context.projectId &&
    ref.environment === context.environment &&
    ref.ref !== '' &&
    ref.key !== ''
  );
}

/*** Create one successful mail-transport resolution. */
function ok(
  value: SupabaseMailTransport | undefined,
): InfraResult<SupabaseMailTransport | undefined> {
  return { ok: true, value, diagnostics: [] };
}

/*** Create one sanitized mail-transport failure. */
function failure(code: string, message: string): InfraResult<never> {
  return { ok: false, diagnostics: [{ severity: 'error', code, message }] };
}
