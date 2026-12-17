import type { InfraWorkloadSpec } from '@ankhorage/contracts/infra';

import {
  SUPABASE_IMAGES,
  SUPABASE_MAIL_CAPTURE_PORTS,
  SUPABASE_MAIL_WORKLOAD_ID,
} from '../constants/supabase.js';

/*** Create the local-only mail-capture workload whose web inbox exposes verification messages for inspection. */
export function createSupabaseMailWorkload(): InfraWorkloadSpec {
  return {
    id: SUPABASE_MAIL_WORKLOAD_ID,
    artifact: { kind: 'image', image: SUPABASE_IMAGES.mailCapture },
    ports: {
      smtp: { port: SUPABASE_MAIL_CAPTURE_PORTS.smtp },
      http: {
        port: SUPABASE_MAIL_CAPTURE_PORTS.http,
        publishedPort: SUPABASE_MAIL_CAPTURE_PORTS.http,
      },
    },
    health: { kind: 'http', port: SUPABASE_MAIL_CAPTURE_PORTS.http, path: '/readyz' },
    exposure: 'public',
    replicas: 1,
  };
}
