import type { CookieOptions } from 'express';
import type { Request } from 'express';

export function cookieSettings(environment: string): {
  access: { name: string; options: CookieOptions };
  refresh: { name: string; options: CookieOptions };
  device: { name: string; options: CookieOptions };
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
  };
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
