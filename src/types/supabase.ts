import type {
  InfraOwnedResource,
  InfraResult,
  InfraSecretReference,
} from '@ankhorage/contracts/infra';

export interface SupabaseControlPlaneRequest {
  readonly baseUrl: string;
  readonly serviceRoleKey: string;
  readonly signal?: AbortSignal;
}

export interface SupabaseControlPlane {
  healthAsync(request: SupabaseControlPlaneRequest): Promise<InfraResult<null>>;
  listBucketsAsync(request: SupabaseControlPlaneRequest): Promise<InfraResult<readonly string[]>>;
  createBucketAsync(
    request: SupabaseControlPlaneRequest & { readonly bucket: string },
  ): Promise<InfraResult<null>>;
  deleteBucketAsync(
    request: SupabaseControlPlaneRequest & { readonly bucket: string },
  ): Promise<InfraResult<null>>;
}

/** Local-only inspectable mail capture; messages never leave the runtime. */
export interface SupabaseMailCaptureTransport {
  readonly kind: 'capture';
}

/** Explicit SMTP delivery; credentials are secret-store references resolved only by the runtime. */
export interface SupabaseSmtpMailTransport {
  readonly kind: 'smtp';
  readonly host: string;
  readonly port: number;
  readonly senderEmail: string;
  readonly senderName?: string;
  readonly username: InfraSecretReference;
  readonly password: InfraSecretReference;
}

export type SupabaseMailTransport = SupabaseMailCaptureTransport | SupabaseSmtpMailTransport;

export interface SupabaseAdapterOptions {
  readonly controlPlane?: SupabaseControlPlane;
  /** Required whenever the authored sign-up policy is `requireVerification`. */
  readonly mail?: SupabaseMailTransport;
}

export interface SupabaseBootstrapCredentials {
  readonly postgresPassword: string;
  readonly jwtSecret: string;
  readonly postgrestJwtVerificationKeys: string;
  readonly anonKey: string;
  readonly serviceRoleKey: string;
  readonly realtimeSecretKeyBase: string;
  readonly realtimeDatabaseEncryptionKey: string;
  readonly pgMetaCryptoKey: string;
  readonly operationJwtVerifierJwk?: string;
}

export interface SupabaseDesiredState {
  readonly baseUrl: string;
  readonly platform: InfraOwnedResource;
  readonly buckets: readonly InfraOwnedResource[];
}
