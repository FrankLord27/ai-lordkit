import type { CookieOptions, Request, Response } from 'express';
import { sessionLimits } from './session-limits.js';

export function cookieSettings(environment: string): {
  access: { name: string; options: CookieOptions };
  refresh: { name: string; options: CookieOptions };
  device: { name: string; options: CookieOptions };
  mfa: { name: string; options: CookieOptions };
} {
  const production = environment === 'production';
  const commonOptions: CookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    secure: production,
    path: '/',
  };

  return {
    access: {
      name: production ? '__Host-session' : 'session',
      options: commonOptions,
    },
    refresh: {
      name: production ? '__Host-refresh' : 'refresh',
      options: commonOptions,
    },
    device: {
      name: production ? '__Host-device' : 'device',
      options: commonOptions,
    },
    mfa: {
      name: production ? '__Host-mfa' : 'mfa',
      options: commonOptions,
    },
  };
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  deviceToken: string;
}

export function setSessionCookies(
  response: Response,
  cookies: ReturnType<typeof cookieSettings>,
  tokens: SessionTokens,
): void {
  response.cookie(cookies.device.name, tokens.deviceToken, {
    ...cookies.device.options,
    maxAge: sessionLimits.deviceTtlSeconds * 1000,
  });
  response.cookie(cookies.access.name, tokens.accessToken, {
    ...cookies.access.options,
    maxAge: sessionLimits.accessTtlSeconds * 1000,
  });
  response.cookie(cookies.refresh.name, tokens.refreshToken, {
    ...cookies.refresh.options,
    maxAge: sessionLimits.idleTtlSeconds * 1000,
  });
}

export function readCookie(request: Request, name: string): string | null {
  const values = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));
  if (!values || values.length !== 1 || !values[0]) return null;
  return values[0];
}
