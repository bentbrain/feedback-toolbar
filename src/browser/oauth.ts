import type { User } from '../shared/models.js';
import { publicUserSchema } from './lib/schemas.js';
import { number, origin, parser, record, string, url } from './lib/validate.js';
import type { Parser } from './lib/validate.js';

export interface DeviceConnection {
  device_code: string;
  user_code: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
  clientId: string;
}

export interface Connection {
  token: string;
  refreshToken: string;
  clientId: string;
  expiresAt: number;
  user?: User | undefined;
}

export const deviceConnectionSchema: Parser<DeviceConnection> = parser((input) => {
  const data = record(input);
  return {
    device_code: string(data.device_code),
    user_code: string(data.user_code),
    verification_uri_complete: url(data.verification_uri_complete),
    expires_in: number(data.expires_in),
    interval: number(data.interval),
    clientId: string(data.clientId),
  };
});

export const connectionSchema: Parser<Connection> = parser((input) => {
  const data = record(input);
  return {
    token: string(data.token),
    refreshToken: string(data.refreshToken),
    clientId: string(data.clientId),
    expiresAt: number(data.expiresAt),
    ...(data.user !== undefined ? { user: publicUserSchema.parse(data.user) } : {}),
  };
});

const oauthResponseSchema = parser((input) => {
  const data = record(input);
  return {
    access_token: string(data.access_token),
    refresh_token: string(data.refresh_token),
    expires_in: number(data.expires_in),
    ...(data.user !== undefined ? { user: publicUserSchema.parse(data.user) } : {}),
  };
});

const oauthErrorSchema = parser((input) => {
  const data = record(input);
  return {
    error: string(data.error),
    ...(data.error_description !== undefined
      ? { error_description: string(data.error_description) }
      : {}),
  };
});

export class ConnectionError extends Error {
  constructor(
    message: string,
    readonly terminal: boolean,
  ) {
    super(message);
    this.name = 'ConnectionError';
  }
}

export async function exchangeConnection(
  server: string,
  clientId: string,
  grant: { deviceCode: string } | { refreshToken: string },
) {
  const target = origin(server);
  const response = await fetch(`${target}/api/auth/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    body: new URLSearchParams({
      client_id: clientId,
      resource: `${target}/api`,
      ...('deviceCode' in grant
        ? {
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            device_code: grant.deviceCode,
          }
        : { grant_type: 'refresh_token', refresh_token: grant.refreshToken }),
    }),
  });
  const data: unknown = await response.json();
  if (response.status === 429) return { pending: true, slowDown: true };
  if (!response.ok) {
    const error = oauthErrorSchema.safeParse(data);
    if (error.success && ['authorization_pending', 'slow_down'].includes(error.data.error))
      return { pending: true, slowDown: error.data.error === 'slow_down' };
    throw new ConnectionError(
      error.success
        ? (error.data.error_description ?? error.data.error)
        : 'Connection failed. Try again.',
      [400, 401, 403].includes(response.status) &&
        (!error.success || !['server_error', 'temporarily_unavailable'].includes(error.data.error)),
    );
  }
  const result = oauthResponseSchema.parse(data);
  return {
    pending: false,
    connection: connectionSchema.parse({
      token: result.access_token,
      refreshToken: result.refresh_token,
      clientId,
      expiresAt: Date.now() + result.expires_in * 1000,
      ...(result.user ? { user: result.user } : {}),
    }),
  };
}

export async function revokeConnection(server: string, clientId: string, refreshToken: string) {
  const target = origin(server);
  const response = await fetch(`${target}/api/auth/oauth2/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    body: new URLSearchParams({
      client_id: clientId,
      token: refreshToken,
      token_type_hint: 'refresh_token',
    }),
  });
  if (!response.ok) throw new Error('Connection could not be revoked. Try again.');
}
