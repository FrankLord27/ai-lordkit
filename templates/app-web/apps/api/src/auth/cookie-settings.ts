import type { CookieOptions } from 'express';
import type { Request } from 'express';

const accessTtlMilliseconds = 15 * 60 * 1000;
const refreshTtlMilliseconds = 7 * 24 * 60 * 60 * 1000;

export function cookieSettings(environment: string): {
  access: { name: string; options: CookieOptions };
  refresh: { name: string; options: CookieOptions };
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
      options: { ...commonOptions, maxAge: accessTtlMilliseconds },
    },
    refresh: {
      name: production ? '__Host-refresh' : 'refresh',
      options: { ...commonOptions, maxAge: refreshTtlMilliseconds },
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
