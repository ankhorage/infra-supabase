import type {
  InfraEnvironmentSpec,
  InfraExecutionContext,
  InfraMailSmtpSpec,
  InfraResult,
  InfraSecretReference,
} from '@ankhorage/contracts/infra';
import { expect, it } from 'bun:test';

import { createInfraAdapter } from './features/platform-infrastructure/composition/createInfraAdapter.js';
import { resolveSupabaseMailTransport } from './features/platform-infrastructure/domain/resolveSupabaseMailTransport.js';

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
const smtp: InfraMailSmtpSpec = {
  transport: 'smtp',
  host: 'smtp.example.test',
  port: 587,
  encryption: 'starttls',
  sender: { address: 'auth@example.test', name: 'Sample' },
  credentials: { username: secret('username'), password: secret('password') },
};

it('adds an inspectable capture workload and projects it into GoTrue locally', async () => {
  const result = await createInfraAdapter().desiredWorkloadsAsync(
    createContext('local', 'requireVerification', { transport: 'capture' }),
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
  const result = await createInfraAdapter().desiredWorkloadsAsync(
    createContext('production', 'requireVerification', smtp),
  );
  if (result.ok !== true) throw new Error('expected workloads');
  expect(result.value.some(({ id }) => id === 'supabase-mail')).toBe(false);
  const env = result.value.find(({ id }) => id === 'supabase-auth')?.environment;
  expect(env?.GOTRUE_SMTP_USER).toEqual({ kind: 'secret', reference: secret('username') });
  expect(env?.GOTRUE_SMTP_PASS).toEqual({ kind: 'secret', reference: secret('password') });
  expect(env?.GOTRUE_SMTP_HOST).toEqual({ kind: 'literal', value: 'smtp.example.test' });
  expect(env?.GOTRUE_SMTP_PORT).toEqual({ kind: 'literal', value: '587' });
  expect(JSON.stringify(result.value)).not.toContain('"password":"');
});

it('projects control-plane SMTP credentials as keyed runtime references', async () => {
  const result = await createInfraAdapter().desiredWorkloadsAsync(
    createContext('production', 'requireVerification', {
      ...smtp,
      encryption: 'implicit-tls',
      port: 465,
      credentials: {
        username: { name: 'SMTP_USERNAME', source: 'control-plane' },
        password: { name: 'SMTP_PASSWORD', source: 'control-plane' },
      },
    }),
  );
  if (result.ok !== true) throw new Error('expected workloads');
  const env = result.value.find(({ id }) => id === 'supabase-auth')?.environment;
  expect(env?.GOTRUE_SMTP_USER).toEqual({
    kind: 'credential',
    reference: { name: 'SMTP_USERNAME', source: 'control-plane' },
    key: 'username',
  });
  expect(env?.GOTRUE_SMTP_PASS).toEqual({
    kind: 'credential',
    reference: { name: 'SMTP_PASSWORD', source: 'control-plane' },
    key: 'password',
  });
});

it('keeps autoSignIn independent of mail transport', async () => {
  for (const policy of ['autoSignIn', undefined] as const) {
    const result = await createInfraAdapter().desiredWorkloadsAsync(
      createContext('local', policy, { transport: 'capture' }),
    );
    if (result.ok !== true) throw new Error('expected workloads');
    expect(result.value.some(({ id }) => id === 'supabase-mail')).toBe(false);
    const env = result.value.find(({ id }) => id === 'supabase-auth')?.environment;
    expect(Object.keys(env ?? {}).some((key) => key.startsWith('GOTRUE_SMTP_'))).toBe(false);
  }
});

it('requires an explicit transport for requireVerification', async () => {
  const context = createContext('production', 'requireVerification');
  const result = resolveSupabaseMailTransport(context);
  expect(result.ok).toBe(false);
  expect(result.diagnostics[0]?.code).toBe('supabase-mail-transport-missing');
  const planned = await createInfraAdapter().desiredWorkloadsAsync(context);
  expect(planned.ok).toBe(false);
});

it('allows capture only in the local environment', async () => {
  const local = createContext('local', 'requireVerification', { transport: 'capture' });
  expect(resolveSupabaseMailTransport(local).ok).toBe(true);
  for (const environment of ['production', 'preview'] as const) {
    const context = createContext(environment, 'requireVerification', { transport: 'capture' });
    const resolved = resolveSupabaseMailTransport(context);
    expect(resolved.ok).toBe(false);
    expect(resolved.diagnostics[0]?.code).toBe('supabase-mail-capture-local-only');
    expect((await createInfraAdapter().desiredWorkloadsAsync(context)).ok).toBe(false);
    expect((await createInfraAdapter().validateAsync(context)).ok).toBe(false);
  }
});

it('rejects malformed, foreign or mismatched SMTP and accepts valid SMTP', () => {
  const prod = createContext('production', 'requireVerification');
  const invalid = [
    { ...smtp, host: ' ' },
    { ...smtp, port: 0 },
    { ...smtp, sender: { address: 'nope' } },
    { ...smtp, credentials: { ...smtp.credentials, password: secret('password', 'local') } },
    { ...smtp, encryption: 'implicit-tls' as const },
    { ...smtp, encryption: 'starttls' as const, port: 465 },
  ];
  for (const mail of invalid) {
    const context = { ...prod, desired: { ...prod.desired, mail } };
    expect(resolveSupabaseMailTransport(context).diagnostics[0]?.code).toBe(
      'supabase-mail-smtp-invalid',
    );
  }
  expect(
    resolveSupabaseMailTransport({ ...prod, desired: { ...prod.desired, mail: smtp } }).ok,
  ).toBe(true);
});

/*** Create one workload-generation context for the given environment and sign-up policy. */
function createContext(
  environment: 'local' | 'production' | 'preview',
  signUpPolicy?: 'autoSignIn' | 'requireVerification',
  mail?: InfraEnvironmentSpec['mail'],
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
    ...(mail === undefined ? {} : { mail }),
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
