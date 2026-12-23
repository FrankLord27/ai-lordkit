import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

export function configureHttpSecurity(
  app: NestExpressApplication,
  environment: string,
  webOrigin: string,
  trustedProxy: string,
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
