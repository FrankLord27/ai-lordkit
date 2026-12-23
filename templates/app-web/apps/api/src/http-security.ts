import { isIP } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

export type TrustedProxyConfiguration = false | string[];

export function parseTrustedProxy(value: string): TrustedProxyConfiguration {
  if (value === 'false') return false;
  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.length === 0 || entries.some((entry) => entry.length === 0)) {
    throw new Error('TRUSTED_PROXY debe ser false o una lista explícita de IP/CIDR.');
  }
  for (const entry of entries) {
    const [address, prefix, ...extra] = entry.split('/');
    if (!address) {
      throw new Error('TRUSTED_PROXY solo admite IP y rangos CIDR explícitos.');
    }
    const version = isIP(address);
    if (version === 0 || extra.length > 0) {
      throw new Error('TRUSTED_PROXY solo admite IP y rangos CIDR explícitos.');
    }
    if (prefix !== undefined) {
      const maximum = version === 4 ? 32 : 128;
      if (!/^\d+$/.test(prefix) || Number(prefix) > maximum) {
        throw new Error('TRUSTED_PROXY contiene una máscara CIDR inválida.');
      }
    }
  }
  return entries;
}

export function configureHttpSecurity(
  app: NestExpressApplication,
  environment: string,
  webOrigin: string,
  trustedProxy: TrustedProxyConfiguration,
): void {
  app.set('trust proxy', trustedProxy);
  app.use(helmet());
  // This route-specific policy replaces Helmet's default for API and Swagger responses.
  app.use((request: Request, response: Response, next: NextFunction) => {
    const isDocs = environment !== 'production' && request.path.startsWith('/docs');
    response.setHeader(
      'Content-Security-Policy',
      isDocs
        ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
        : "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    next();
  });
  app.enableCors({
    origin: (origin, callback) => callback(null, origin === webOrigin),
    credentials: true,
    methods: ['GET', 'POST'],
    allowedHeaders: ['content-type'],
  });
}
