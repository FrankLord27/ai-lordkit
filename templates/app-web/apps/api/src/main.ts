import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureHttpSecurity } from './http-security.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);
  configureHttpSecurity(
    app,
    config.getOrThrow<string>('NODE_ENV'),
    config.getOrThrow<string>('WEB_ORIGIN'),
    config.getOrThrow<false | string[]>('TRUSTED_PROXY'),
  );

  if (config.getOrThrow<string>('NODE_ENV') !== 'production') {
    const documentConfig = new DocumentBuilder()
      .setTitle('App API')
      .setVersion('1.0')
      .addTag('auth')
      .addCookieAuth('session')
      .build();
    const document = SwaggerModule.createDocument(app, documentConfig);
    SwaggerModule.setup('docs', app, cleanupOpenApiDoc(document));
  }

  const port = config.getOrThrow<number>('PORT');
  const host = config.getOrThrow<string>('HOST');
  try {
    await app.listen(port, host);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EADDRINUSE')) throw error;
    Logger.error(
      `El puerto ${port} de la API está ocupado por otro programa. Ciérralo o cambia PORT en .env.`,
      'Bootstrap',
    );
    await app.close();
    process.exitCode = 1;
    return;
  }
  Logger.log(`API listening on http://${host}:${port}`, 'Bootstrap');
}

await bootstrap();
