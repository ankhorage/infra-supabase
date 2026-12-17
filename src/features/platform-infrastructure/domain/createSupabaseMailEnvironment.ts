import type { InfraWorkloadScalarValue, InfraWorkloadValue } from '@ankhorage/contracts/infra';

import type { SupabaseMailTransport } from '../../../types/supabase.js';
import { SUPABASE_MAIL_CAPTURE_PORTS, SUPABASE_MAIL_WORKLOAD_ID } from '../constants/supabase.js';

const CAPTURE_SENDER = 'no-reply@supabase.local';

/*** Project the selected mail transport into the GoTrue SMTP environment; secrets stay references. */
export function createSupabaseMailEnvironment(
  transport: SupabaseMailTransport,
): Readonly<Record<string, InfraWorkloadValue>> {
  if (transport.kind === 'capture') {
    return {
      GOTRUE_SMTP_HOST: literal(SUPABASE_MAIL_WORKLOAD_ID),
      GOTRUE_SMTP_PORT: literal(String(SUPABASE_MAIL_CAPTURE_PORTS.smtp)),
      GOTRUE_SMTP_ADMIN_EMAIL: literal(CAPTURE_SENDER),
    };
  }
  return {
    GOTRUE_SMTP_HOST: literal(transport.host),
    GOTRUE_SMTP_PORT: literal(String(transport.port)),
    GOTRUE_SMTP_ADMIN_EMAIL: literal(transport.senderEmail),
    ...(transport.senderName === undefined
      ? {}
      : { GOTRUE_SMTP_SENDER_NAME: literal(transport.senderName) }),
    GOTRUE_SMTP_USER: { kind: 'secret', reference: transport.username },
    GOTRUE_SMTP_PASS: { kind: 'secret', reference: transport.password },
  };
}

/*** Create one literal mail environment value. */
function literal(value: string): InfraWorkloadScalarValue {
  return { kind: 'literal', value };
}
