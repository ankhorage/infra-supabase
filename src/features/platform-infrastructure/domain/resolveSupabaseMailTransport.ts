import type {
  InfraExecutionContext,
  InfraMailCredentialRef,
  InfraMailSpec,
  InfraResult,
  InfraSecretReference,
} from '@ankhorage/contracts/infra';

/***
 * Resolve the mail transport that applies to the authored sign-up policy.
 *
 * Only `requireVerification` needs delivery; `autoSignIn` stays independent of any transport.
 * Capture is local-only. SMTP encryption follows GoTrue's port-selected transport semantics, while
 * credentials remain opaque references at the runtime boundary.
 */
export function resolveSupabaseMailTransport(
  context: InfraExecutionContext,
): InfraResult<InfraMailSpec | undefined> {
  if (context.desired.auth?.provider !== 'supabase') return ok(undefined);
  if (context.desired.auth.signUp?.signUpPolicy !== 'requireVerification') return ok(undefined);
  const { mail } = context.desired;
  if (mail === undefined) {
    return failure(
      'supabase-mail-transport-missing',
      'Supabase sign-up policy requireVerification requires an explicit mail transport.',
    );
  }
  if (mail.transport === 'capture') {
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
  mail: Extract<InfraMailSpec, { transport: 'smtp' }>,
): string | undefined {
  if (mail.host.trim() === '') return 'Supabase SMTP host must not be empty.';
  if (!Number.isInteger(mail.port) || mail.port < 1 || mail.port > 65535) {
    return 'Supabase SMTP port must be an integer from 1 to 65535.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(mail.sender.address)) {
    return 'Supabase SMTP sender email must be an email address.';
  }
  if (mail.encryption === 'implicit-tls' && mail.port !== 465) {
    return 'Supabase implicit TLS SMTP requires port 465.';
  }
  if (mail.encryption === 'starttls' && mail.port === 465) {
    return 'Supabase STARTTLS SMTP must not use port 465.';
  }
  return [mail.credentials.username, mail.credentials.password].some(
    (reference) => !isValidCredentialReference(context, reference),
  )
    ? 'Supabase SMTP credentials must be valid execution-bound references.'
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

/*** Check a mail credential reference without resolving or serializing its secret material. */
function isValidCredentialReference(
  context: InfraExecutionContext,
  reference: InfraMailCredentialRef,
): boolean {
  return reference.source === 'secret-store'
    ? isScopedSecret(context, reference)
    : reference.name !== '';
}

/*** Create one successful mail-transport resolution. */
function ok(value: InfraMailSpec | undefined): InfraResult<InfraMailSpec | undefined> {
  return { ok: true, value, diagnostics: [] };
}

/*** Create one sanitized mail-transport failure. */
function failure(code: string, message: string): InfraResult<never> {
  return { ok: false, diagnostics: [{ severity: 'error', code, message }] };
}
