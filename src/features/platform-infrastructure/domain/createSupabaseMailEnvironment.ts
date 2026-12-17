import type {
  InfraMailCredentialRef,
  InfraMailSpec,
  InfraWorkloadScalarValue,
  InfraWorkloadValue,
} from '@ankhorage/contracts/infra';

import { SUPABASE_MAIL_CAPTURE_PORTS, SUPABASE_MAIL_WORKLOAD_ID } from '../constants/supabase.js';

const CAPTURE_SENDER = 'no-reply@supabase.local';

/*** Project the selected mail transport into the GoTrue SMTP environment; secrets stay references. */
export function createSupabaseMailEnvironment(
  transport: InfraMailSpec,
): Readonly<Record<string, InfraWorkloadValue>> {
  if (transport.transport === 'capture') {
    return {
      GOTRUE_SMTP_HOST: literal(SUPABASE_MAIL_WORKLOAD_ID),
      GOTRUE_SMTP_PORT: literal(String(SUPABASE_MAIL_CAPTURE_PORTS.smtp)),
      GOTRUE_SMTP_ADMIN_EMAIL: literal(CAPTURE_SENDER),
    };
  }
  return {
    GOTRUE_SMTP_HOST: literal(transport.host),
    GOTRUE_SMTP_PORT: literal(String(transport.port)),
    GOTRUE_SMTP_ADMIN_EMAIL: literal(transport.sender.address),
    ...(transport.sender.name === undefined
      ? {}
      : { GOTRUE_SMTP_SENDER_NAME: literal(transport.sender.name) }),
    GOTRUE_SMTP_USER: credentialValue(transport.credentials.username, 'username'),
    GOTRUE_SMTP_PASS: credentialValue(transport.credentials.password, 'password'),
  };
}

/*** Create one literal mail environment value. */
function literal(value: string): InfraWorkloadScalarValue {
  return { kind: 'literal', value };
}

/*** Keep mail credentials as execution-bound references in the workload graph. */
function credentialValue(
  reference: InfraMailCredentialRef,
  key: 'password' | 'username',
): InfraWorkloadScalarValue {
  return reference.source === 'secret-store'
    ? { kind: 'secret', reference }
    : { kind: 'credential', reference, key };
}
