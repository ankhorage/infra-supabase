import type {
  InfraEnvironmentSpec,
  InfraExecutionContext,
  InfraResult,
  InfraSecretReference,
} from '@ankhorage/contracts/infra';
import { expect, it } from 'bun:test';

import { createInfraAdapter } from './features/platform-infrastructure/composition/createInfraAdapter.js';
import { resolveSupabaseMailTransport } from './features/platform-infrastructure/domain/resolveSupabaseMailTransport.js';
import type { SupabaseSmtpMailTransport } from './types/supabase.js';

const secret = (
  key: string,
  environment: 'local' | 'production' = 'production',
): InfraSecretReference => ({
  source: 'secret-store',
  projectId: 'sample',
  environment,
  ref: 'smtp',
  key,
});
const smtp: SupabaseSmtpMailTransport = {
  kind: 'smtp',
  host: 'smtp.example.test',
  port: 587,
  senderEmail: 'auth@example.test',
  senderName: 'Sample',
  username: secret('username'),
  password: secret('password'),
};

it('adds an inspectable capture workload and projects it into GoTrue locally', async () => {
  const result = await createInfraAdapter({ mail: { kind: 'capture' } }).desiredWorkloadsAsync(
    createContext('local', 'requireVerification'),
  );
  if (result.ok !== true) throw new Error('expected workloads');
  const auth = result.value.find(({ id }) => id === 'supabase-auth');
  const mail = result.value.find(({ id }) => id === 'supabase-mail');
  expect(mail?.ports?.http).toEqual({ port: 8025, publishedPort: 8025 });
  expect(auth?.dependsOn?.['supabase-mail']).toBe(true);
  expect(auth?.environment?.GOTRUE_SMTP_HOST).toEqual({ kind: 'literal', value: 'supabase-mail' });
  expect(auth?.environment?.GOTRUE_SMTP_PORT).toEqual({ kind: 'literal', value: '1025' });
});

it('projects SMTP through secret references only', async () => {
  const result = await createInfraAdapter({ mail: smtp }).desiredWorkloadsAsync(
    createContext('production', 'requireVerification'),
  );
  if (result.ok !== true) throw new Error('expected workloads');
  expect(result.value.some(({ id }) => id === 'supabase-mail')).toBe(false);
  const env = result.value.find(({ id }) => id === 'supabase-auth')?.environment;
  expect(env?.GOTRUE_SMTP_USER).toEqual({ kind: 'secret', reference: smtp.username });
  expect(env?.GOTRUE_SMTP_PASS).toEqual({ kind: 'secret', reference: smtp.password });
  expect(env?.GOTRUE_SMTP_HOST).toEqual({ kind: 'literal', value: 'smtp.example.test' });
  expect(JSON.stringify(result.value)).not.toContain('"password":"');
});

it('keeps autoSignIn independent of mail transport', async () => {
  for (const policy of ['autoSignIn', undefined] as const) {
    const result = await createInfraAdapter({ mail: { kind: 'capture' } }).desiredWorkloadsAsync(
      createContext('local', policy),
    );
    if (result.ok !== true) throw new Error('expected workloads');
    expect(result.value.some(({ id }) => id === 'supabase-mail')).toBe(false);
    const env = result.value.find(({ id }) => id === 'supabase-auth')?.environment;
    expect(Object.keys(env ?? {}).some((key) => key.startsWith('GOTRUE_SMTP_'))).toBe(false);
  }
});

it('requires an explicit transport for requireVerification', async () => {
  const context = createContext('production', 'requireVerification');
  const result = resolveSupabaseMailTransport(context, undefined);
  expect(result.ok).toBe(false);
  expect(result.diagnostics[0]?.code).toBe('supabase-mail-transport-missing');
  const planned = await createInfraAdapter().desiredWorkloadsAsync(context);
  expect(planned.ok).toBe(false);
});

it('rejects capture outside local and malformed or foreign SMTP configuration', () => {
  const prod = createContext('production', 'requireVerification');
  expect(resolveSupabaseMailTransport(prod, { kind: 'capture' }).diagnostics[0]?.code).toBe(
    'supabase-mail-capture-local-only',
  );
  const invalid = [
    { ...smtp, host: ' ' },
    { ...smtp, port: 0 },
    { ...smtp, senderEmail: 'nope' },
    { ...smtp, password: secret('password', 'local') },
  ];
  for (const mail of invalid) {
    expect(resolveSupabaseMailTransport(prod, mail).diagnostics[0]?.code).toBe(
      'supabase-mail-smtp-invalid',
    );
  }
  expect(resolveSupabaseMailTransport(prod, smtp).ok).toBe(true);
});

/*** Create one workload-generation context for the given environment and sign-up policy. */
function createContext(
  environment: 'local' | 'production',
  signUpPolicy?: 'autoSignIn' | 'requireVerification',
): InfraExecutionContext {
  const desired: InfraEnvironmentSpec = {
    deployment: { compute: { provider: 'local' }, runtime: { provider: 'docker-compose' } },
    database: { provider: 'supabase', tier: 'dev' },
    auth: {
      provider: 'supabase',
      signUp: {
        requiredFields: ['email', 'password'],
        ...(signUpPolicy === undefined ? {} : { signUpPolicy }),
      },
    },
    networking: { publicBaseUrl: 'http://127.0.0.1:54321' },
  };
  return {
    projectId: 'sample',
    environment,
    desired,
    credentials: {
      findAsync: () => success({}),
      resolveAsync: () => success({}),
      persistAsync: () => success(null),
    },
    secrets: { resolveAsync: () => success('') },
  };
}

/*** Create one successful Infra result for fixture ports. */
function success<T>(value: T): Promise<InfraResult<T>> {
  return Promise.resolve({ ok: true, value, diagnostics: [] });
}
