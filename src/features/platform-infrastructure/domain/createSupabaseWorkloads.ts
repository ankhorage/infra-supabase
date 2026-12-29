import type {
  InfraExecutionContext,
  InfraMailSpec,
  InfraWorkloadScalarValue,
  InfraWorkloadSpec,
  InfraWorkloadValue,
} from '@ankhorage/contracts/infra';
import { SUPABASE_VAULT_MIGRATION_SQL } from '@ankhorage/secrets-supabase-vault/migrations';

import {
  SUPABASE_DATABASE_JWT_SQL,
  SUPABASE_DATABASE_REALTIME_SQL,
  SUPABASE_DATABASE_ROLES_SQL,
  SUPABASE_DATABASE_WEBHOOKS_SQL,
} from '../constants/databaseBootstrap.js';
import { SUPABASE_DATA_RESTORE_WORKLOAD_ID } from '../constants/recovery.js';
import {
  SUPABASE_BOOTSTRAP_CREDENTIAL,
  SUPABASE_ENVOY_CONFIG,
  SUPABASE_ENVOY_CONFIG_WITHOUT_STORAGE,
  SUPABASE_IMAGES,
} from '../constants/supabase.js';
import { createSupabaseAuthWorkload } from './createSupabaseAuthWorkload.js';
import { createSupabaseDatabaseBackupWorkload } from './createSupabaseDatabaseBackupWorkload.js';
import { createSupabaseDatabaseDataRestoreWorkload } from './createSupabaseDatabaseDataRestoreWorkload.js';
import { createSupabaseDatabasePersistence } from './createSupabaseDatabasePersistence.js';
import { createSupabaseDatabaseRestore } from './createSupabaseDatabaseRestore.js';
import { createSupabaseMailWorkload } from './createSupabaseMailWorkload.js';
import { createSupabaseOperationalWorkloads } from './createSupabaseOperationalWorkloads.js';
import { createSupabaseStorageWorkload } from './createSupabaseStorageWorkload.js';

/** PostgREST accepts either the derived verifier set or the plain HMAC secret. */
type RestJwtCredentialKey = 'jwtSecret' | 'postgrestJwtVerificationKeys';

/*** Project the selected Supabase platform into one ordered runtime-neutral workload graph. */
export function createSupabaseWorkloads(
  context: InfraExecutionContext,
  mail?: InfraMailSpec,
  restJwtCredentialKey: RestJwtCredentialKey = 'postgrestJwtVerificationKeys',
): readonly InfraWorkloadSpec[] {
  const baseUrl = context.desired.networking?.publicBaseUrl ?? '';
  const [imgproxy, meta, studio] = createSupabaseOperationalWorkloads(context, baseUrl);
  const ownsObjectStorage = context.desired.objectStorage?.provider === 'supabase';
  const dataRestore = createSupabaseDatabaseDataRestoreWorkload(context, ownsObjectStorage);
  const backup = createSupabaseDatabaseBackupWorkload(context);
  return [
    createDatabaseWorkload(context),
    createSupabaseAuthWorkload(context, baseUrl, mail),
    ...(mail?.transport === 'capture' ? [createSupabaseMailWorkload()] : []),
    createRestWorkload(restJwtCredentialKey),
    createRealtimeWorkload(),
    ...(ownsObjectStorage ? [imgproxy, createSupabaseStorageWorkload(context, baseUrl)] : []),
    ...(dataRestore === undefined ? [] : [dataRestore]),
    ...(backup === undefined ? [] : [backup]),
    meta,
    studio,
    createGatewayWorkload(context, baseUrl, ownsObjectStorage, dataRestore !== undefined),
  ];
}

const SUPABASE_DATABASE_ARGUMENTS = [
  'postgres',
  '-c',
  'config_file=/etc/postgresql/postgresql.conf',
  '-c',
  'log_min_messages=fatal',
] as const;

/*** Create persistent Postgres 17 data and custom configuration for safe runtime recreation. */
function createDatabaseWorkload(context: InfraExecutionContext): InfraWorkloadSpec {
  const prod = isSupabaseProductionTier(context);
  const restore = createSupabaseDatabaseRestore(context);
  return {
    id: 'supabase-db',
    artifact: { kind: 'image', image: SUPABASE_IMAGES.database },
    ...(restore.entrypoint === undefined ? {} : { command: restore.entrypoint.command }),
    args: [...(restore.entrypoint?.args ?? []), ...SUPABASE_DATABASE_ARGUMENTS],
    ports: { postgres: { port: 5432 } },
    environment: {
      POSTGRES_DB: literal('postgres'),
      POSTGRES_HOST: literal('/var/run/postgresql'),
      POSTGRES_PORT: literal('5432'),
      PGPORT: literal('5432'),
      PGDATABASE: literal('postgres'),
      POSTGRES_PASSWORD: credential('postgresPassword'),
      PGPASSWORD: credential('postgresPassword'),
      JWT_SECRET: credential('jwtSecret'),
      JWT_EXP: literal('3600'),
      ...restore.environment,
    },
    files: createDatabaseBootstrapFiles(context, restore.files),
    health: createDatabaseHealth(Object.keys(restore.files).length > 0),
    persistence: createSupabaseDatabasePersistence(prod),
    exposure: 'internal',
    replicas: 1,
  };
}

/*** Compose database bootstrap SQL, including selected provider-owned migrations. */
function createDatabaseBootstrapFiles(
  context: InfraExecutionContext,
  restoreFiles: NonNullable<InfraWorkloadSpec['files']>,
): NonNullable<InfraWorkloadSpec['files']> {
  return {
    '/docker-entrypoint-initdb.d/init-scripts/98-webhooks.sql': literal(
      SUPABASE_DATABASE_WEBHOOKS_SQL,
    ),
    '/docker-entrypoint-initdb.d/init-scripts/99-roles.sql': literal(SUPABASE_DATABASE_ROLES_SQL),
    '/docker-entrypoint-initdb.d/init-scripts/99-jwt.sql': literal(SUPABASE_DATABASE_JWT_SQL),
    '/docker-entrypoint-initdb.d/migrations/99-realtime.sql': literal(
      SUPABASE_DATABASE_REALTIME_SQL,
    ),
    ...(context.desired.secretStore?.provider === 'supabase-vault'
      ? {
          '/docker-entrypoint-initdb.d/migrations/99-ankhorage-supabase-vault.sql': literal(
            SUPABASE_VAULT_MIGRATION_SQL,
          ),
        }
      : {}),
    ...restoreFiles,
  };
}

/*** Keep the database alive while a configured first-boot restore waits for off-host backup data. */
function createDatabaseHealth(restoreEnabled: boolean): NonNullable<InfraWorkloadSpec['health']> {
  return {
    kind: 'command',
    command: ['pg_isready', '-U', 'postgres', '-h', 'localhost'],
    intervalSeconds: 10,
    timeoutSeconds: 5,
    failureThreshold: restoreEnabled ? 60 : 3,
  };
}

/*** Create the PostgREST Data API workload. */
function createRestWorkload(jwtCredentialKey: RestJwtCredentialKey): InfraWorkloadSpec {
  return {
    id: 'supabase-rest',
    artifact: { kind: 'image', image: SUPABASE_IMAGES.rest },
    command: ['postgrest'],
    ports: { http: { port: 3000 } },
    environment: {
      PGRST_DB_URI: databaseUrl('authenticator'),
      PGRST_DB_SCHEMAS: literal('public,storage,graphql_public'),
      PGRST_DB_MAX_ROWS: literal('1000'),
      PGRST_DB_EXTRA_SEARCH_PATH: literal('public'),
      PGRST_DB_ANON_ROLE: literal('anon'),
      PGRST_ADMIN_SERVER_PORT: literal('3001'),
      PGRST_ADMIN_SERVER_HOST: literal('localhost'),
      PGRST_JWT_SECRET: credential(jwtCredentialKey),
      PGRST_DB_USE_LEGACY_GUCS: literal('false'),
      PGRST_APP_SETTINGS_JWT_SECRET: credential('jwtSecret'),
      PGRST_APP_SETTINGS_JWT_EXP: literal('3600'),
    },
    health: { kind: 'command', command: ['postgrest', '--ready'] },
    exposure: 'internal',
    replicas: 1,
    dependsOn: { 'supabase-db': true },
  };
}

/*** Create the Realtime workload without runtime-specific networking assumptions. */
function createRealtimeWorkload(): InfraWorkloadSpec {
  return {
    id: 'supabase-realtime',
    artifact: { kind: 'image', image: SUPABASE_IMAGES.realtime },
    ports: { http: { port: 4000 } },
    environment: {
      PORT: literal('4000'),
      DB_HOST: literal('supabase-db'),
      DB_PORT: literal('5432'),
      DB_USER: literal('supabase_admin'),
      DB_PASSWORD: credential('postgresPassword'),
      DB_NAME: literal('postgres'),
      DB_AFTER_CONNECT_QUERY: literal('SET search_path TO _realtime'),
      DB_ENC_KEY: credential('realtimeDatabaseEncryptionKey'),
      API_JWT_SECRET: credential('jwtSecret'),
      ANON_KEY: credential('anonKey'),
      SECRET_KEY_BASE: credential('realtimeSecretKeyBase'),
      METRICS_JWT_SECRET: credential('jwtSecret'),
      ERL_AFLAGS: literal('-proto_dist inet_tcp'),
      DNS_NODES: literal("''"),
      RLIMIT_NOFILE: literal('10000'),
      APP_NAME: literal('realtime'),
      SEED_SELF_HOST: literal('true'),
      RUN_JANITOR: literal('true'),
      DISABLE_HEALTHCHECK_LOGGING: literal('true'),
    },
    health: {
      kind: 'command',
      command: [
        'sh',
        '-c',
        'curl -sSfL --head -o /dev/null -H "Authorization: Bearer `printenv ANON_KEY`" http://localhost:4000/api/tenants/realtime-dev/health',
      ],
      intervalSeconds: 30,
      timeoutSeconds: 5,
      failureThreshold: 3,
    },
    exposure: 'internal',
    replicas: 1,
    dependsOn: { 'supabase-db': true },
  };
}

/*** Create the current Envoy gateway with portable service-DNS routes. */
function createGatewayWorkload(
  context: InfraExecutionContext,
  baseUrl: string,
  ownsObjectStorage: boolean,
  recoveryEnabled: boolean,
): InfraWorkloadSpec {
  const publishedPort = resolveLocalPublishedPort(context, baseUrl);
  return {
    id: 'supabase-gateway',
    artifact: { kind: 'image', image: SUPABASE_IMAGES.gateway },
    command: ['envoy'],
    args: ['-c', '/etc/envoy/envoy.yaml'],
    ports: {
      http: {
        port: 8000,
        ...(publishedPort === undefined ? {} : { publishedPort }),
      },
    },
    files: {
      '/etc/envoy/envoy.yaml': literal(
        ownsObjectStorage ? SUPABASE_ENVOY_CONFIG : SUPABASE_ENVOY_CONFIG_WITHOUT_STORAGE,
      ),
    },
    health: {
      kind: 'command',
      command: ['timeout', '1', 'bash', '-c', '</dev/tcp/127.0.0.1/8000'],
      intervalSeconds: 10,
      timeoutSeconds: 5,
      failureThreshold: 3,
    },
    exposure: 'public',
    replicas: 1,
    dependsOn: {
      'supabase-auth': true,
      'supabase-rest': true,
      'supabase-realtime': true,
      ...(ownsObjectStorage ? { 'supabase-storage': true } : {}),
      ...(recoveryEnabled ? { [SUPABASE_DATA_RESTORE_WORKLOAD_ID]: true } : {}),
    },
  };
}

/*** Decide whether the selected Supabase database tier requires production persistence policy. */
function isSupabaseProductionTier(context: InfraExecutionContext): boolean {
  return (
    context.desired.database?.provider === 'supabase' && context.desired.database.tier === 'prod'
  );
}

/*** Resolve an exact plain-HTTP listener only for the local runtime boundary. */
function resolveLocalPublishedPort(
  context: InfraExecutionContext,
  baseUrl: string,
): number | undefined {
  if (context.environment !== 'local') return undefined;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:') return undefined;
    return url.port === '' ? 80 : Number(url.port);
  } catch {
    return undefined;
  }
}

/*** Create one literal workload value. */
function literal(value: string): InfraWorkloadScalarValue {
  return { kind: 'literal', value };
}

/*** Create one execution-only control-plane credential field reference. */
function credential(key: string): InfraWorkloadScalarValue {
  return { kind: 'credential', reference: SUPABASE_BOOTSTRAP_CREDENTIAL, key };
}

/*** Create one password-bearing Postgres URL materialized only by the selected runtime. */
function databaseUrl(user: string): InfraWorkloadValue {
  return {
    kind: 'template',
    segments: [
      literal(`postgres://${user}:`),
      credential('postgresPassword'),
      literal('@supabase-db:5432/postgres'),
    ],
  };
}
